
import { withTransaction, withOptionalTransaction } from './db.mjs';
import { rebalanceCustomerPaymentsTx } from './customers.mjs';
import { logAuditTx } from './audit.mjs';

async function enqueueReturnOutboxTx(client, syncContext, {
  entityType = 'return',
  entityId,
  saleId = null,
  eventType,
  returnData,
  returnItems = [],
  userId = null
}) {
  if (!syncContext || syncContext.suppressOutbox === true) {
    return null;
  }

  const deviceId = String(syncContext.deviceId || '').trim();
  const operationId = String(syncContext.operationId || '').trim();

  if (!deviceId || !operationId) {
    throw new Error('Invalid local sync context for return outbox.');
  }

  if (!entityId || !eventType) {
    throw new Error('Invalid return outbox event.');
  }

  const result = await client.query(
    `SELECT * FROM enqueue_sync_outbox(
      $1, $2, $3, $4, $5, $6::jsonb, $7, NULL
    )`,
    [
      deviceId,
      operationId,
      entityType,
      String(entityId),
      eventType,
      JSON.stringify({ saleId, return: returnData, items: returnItems }),
      userId || syncContext.userId || null
    ]
  );

  return result.rows[0] || null;
}

export async function createReturn(
  saleId,
  items,
  reason,
  userId,
  client = null,
  syncContext = null
) {
  const work = async c => {
    const sale = await c.query(
      `SELECT * FROM sales WHERE id = $1 FOR UPDATE`,
      [saleId]
    );

    if (!sale.rows[0]) {
      const e = new Error('الفاتورة غير موجودة.');
      e.statusCode = 404;
      throw e;
    }

    if (sale.rows[0].status === 'cancelled') {
      const e = new Error('لا يمكن إرجاع فاتورة ملغاة.');
      e.statusCode = 409;
      throw e;
    }

    const saleRow = sale.rows[0];
    const saleSubtotal = Number(saleRow.subtotal || 0);
    const saleTotal = Number(saleRow.total || 0);

    const discountFactor = saleSubtotal > 0
      ? Math.max(0, Math.min(1, saleTotal / saleSubtotal))
      : 0;

    let total = 0;
    const normalized = [];
    if(!Array.isArray(items)||items.length===0){
      const e=new Error('يجب تحديد عناصر المرتجع.');e.statusCode=400;throw e;
    }
    const requestedBySaleItem=new Map();
    for(const entry of items){
      if(!entry||!entry.saleItemId){
        const e=new Error('عنصر مرتجع غير صالح.');e.statusCode=400;throw e;
      }
      const key=String(entry.saleItemId);
      const quantity=Number(entry.quantity);
      requestedBySaleItem.set(key,(requestedBySaleItem.get(key)||0)+quantity);
    }

    for (const [saleItemId, qty] of requestedBySaleItem) {
      const x={saleItemId,quantity:qty};
      const si = await c.query(
        `SELECT * FROM sale_items
         WHERE id = $1 AND sale_id = $2
         FOR UPDATE`,
        [x.saleItemId, saleId]
      );

      if (!si.rows[0]) continue;
      if (si.rows[0].item_type !== 'product') continue;

      const returned = await c.query(
        `SELECT COALESCE(SUM(quantity), 0) AS q
         FROM return_items
         WHERE sale_item_id = $1`,
        [x.saleItemId]
      );

      const already = Number(returned.rows[0].q || 0);

      if (!Number.isFinite(qty) || qty <= 0 ||
          already + qty > Number(si.rows[0].quantity)) {
        const e = new Error('كمية المرتجع أكبر من الكمية المباعة.');
        e.statusCode = 409;
        throw e;
      }

      const grossLine = Number(si.rows[0].unit_price) * qty;
      const refundLine = Number(
        (grossLine * discountFactor).toFixed(2)
      );

      total += refundLine;
      normalized.push({
        si: si.rows[0],
        qty,
        grossLine,
        refundLine
      });
    }

    total = Number(total.toFixed(2));

    if (!normalized.length) {
      const e = new Error('يجب تحديد كمية مرتجعة صالحة.');
      e.statusCode = 400;
      throw e;
    }

    const ret = await c.query(
      `INSERT INTO returns(
        sale_id, customer_id, user_id, reason, total
      )
      VALUES($1, $2, $3, $4, $5)
      RETURNING *`,
      [
        saleId,
        saleRow.customer_id,
        userId,
        reason || null,
        total
      ]
    );

    for (const x of normalized) {
      await c.query(
        `INSERT INTO return_items(
          return_id, sale_item_id, product_id,
          quantity, unit_price, line_total, refund_total
        )
        VALUES($1, $2, $3, $4, $5, $6, $7)`,
        [
          ret.rows[0].id,
          x.si.id,
          x.si.product_id,
          x.qty,
          x.si.unit_price,
          x.grossLine,
          x.refundLine
        ]
      );

      await c.query(
        `UPDATE products
         SET current_stock = current_stock + $1,
             updated_at = now()
         WHERE id = $2`,
        [x.qty, x.si.product_id]
      );

      await c.query(
        `INSERT INTO stock_movements(
          product_id, type, quantity,
          reference_type, reference_id, note, user_id
        )
        VALUES($1, 'RETURN', $2, 'return', $3, $4, $5)`,
        [
          x.si.product_id,
          x.qty,
          ret.rows[0].id,
          reason || 'مرتجع',
          userId
        ]
      );
    }

    const all = await c.query(
      `SELECT
        si.quantity,
        COALESCE(
          (SELECT SUM(ri.quantity)
           FROM return_items ri
           WHERE ri.sale_item_id = si.id),
          0
        ) AS returned
       FROM sale_items si
       WHERE si.sale_id = $1 AND si.item_type = 'product'`,
      [saleId]
    );

    const complete = all.rows.length > 0 &&
      all.rows.every(
        x => Number(x.returned) >= Number(x.quantity)
      );

    await c.query(
      `UPDATE sales SET status = $2 WHERE id = $1`,
      [saleId, complete ? 'returned' : 'partially_returned']
    );

    if (saleRow.customer_id) {
      await rebalanceCustomerPaymentsTx(c, saleRow.customer_id);
    }

    await logAuditTx(c, {
      userId,
      action: 'SALE_RETURN',
      entityType: 'return',
      entityId: ret.rows[0].id,
      payload: {
        sale_id: saleId,
        total,
        reason: reason || null
      }
    });

    await enqueueReturnOutboxTx(c, syncContext, {
      entityType: 'return',
      entityId: ret.rows[0].id,
      saleId,
      eventType: 'return.created',
      returnData: ret.rows[0],
      returnItems: normalized.map(x => ({
        saleItemId: x.si.id,
        productId: x.si.product_id,
        quantity: x.qty,
        unitPrice: Number(x.si.unit_price),
        lineTotal: x.grossLine,
        refundTotal: x.refundLine
      })),
      userId
    });

    return ret.rows[0];
  };

  return withOptionalTransaction(client, work);
}

export async function listReturnableProducts() {
  return withTransaction(async c => {
    const result = await c.query(`
      SELECT
        si.product_id,
        MAX(si.product_name) AS product_name,
        MAX(si.barcode) AS barcode,
        SUM(si.quantity) AS sold_quantity,
        SUM(COALESCE(r.returned_quantity, 0)) AS returned_quantity,
        SUM(si.quantity - COALESCE(r.returned_quantity, 0))
          AS remaining_quantity,
        COUNT(DISTINCT s.id) AS invoice_count
      FROM sale_items si
      JOIN sales s ON s.id = si.sale_id
      LEFT JOIN (
        SELECT
          sale_item_id,
          SUM(quantity) AS returned_quantity
        FROM return_items
        GROUP BY sale_item_id
      ) r ON r.sale_item_id = si.id
      WHERE
        si.item_type = 'product'
        AND si.product_id IS NOT NULL
        AND s.status <> 'cancelled'
        AND s.created_at >= NOW() - INTERVAL '72 hours'
      GROUP BY si.product_id
      HAVING SUM(si.quantity - COALESCE(r.returned_quantity, 0)) > 0
      ORDER BY remaining_quantity DESC
    `);

    return result.rows;
  });
}

export async function createProductReturn(
  productId,
  quantity,
  reason,
  userId,
  syncContext = null
) {
  return withTransaction(async c => {
    const requested = Number(quantity);

    if (!productId || !Number.isFinite(requested) || requested <= 0) {
      const e = new Error('بيانات المرتجع غير صالحة.');
      e.statusCode = 400;
      throw e;
    }

    const items = await c.query(`
      SELECT si.*, s.created_at
      FROM sale_items si
      JOIN sales s ON s.id = si.sale_id
      WHERE
        si.product_id = $1
        AND si.item_type = 'product'
        AND s.status <> 'cancelled'
        AND s.created_at >= NOW() - INTERVAL '72 hours'
      ORDER BY s.created_at ASC, si.id ASC
      FOR UPDATE OF s, si
    `, [productId]);

    let remaining = requested;
    const allocations = new Map();

    for (const item of items.rows) {
      if (remaining <= 0) break;

      const returned = await c.query(
        `SELECT COALESCE(SUM(quantity), 0) AS quantity
         FROM return_items
         WHERE sale_item_id = $1`,
        [item.id]
      );

      const alreadyReturned = Number(
        returned.rows[0].quantity || 0
      );

      const available = Number(item.quantity) - alreadyReturned;
      if (available <= 0) continue;

      const take = Math.min(remaining, available);

      if (!allocations.has(item.sale_id)) {
        allocations.set(item.sale_id, []);
      }

      allocations.get(item.sale_id).push({
        saleItemId: item.id,
        quantity: take
      });

      remaining -= take;
    }

    if (remaining > 0) {
      const e = new Error(
        'الكمية المطلوبة أكبر من الكمية المتاحة للإرجاع خلال آخر 72 ساعة.'
      );
      e.statusCode = 409;
      throw e;
    }

    const returns = [];
    let total = 0;

    for (const [saleId, saleItems] of allocations) {
      const result = await createReturn(
        saleId,
        saleItems,
        reason,
        userId,
        c,
        syncContext
          ? { ...syncContext, suppressOutbox: true }
          : null
      );

      const returnItems = (await c.query(
        `SELECT sale_item_id,product_id,quantity,unit_price,line_total,refund_total
         FROM return_items WHERE return_id=$1 ORDER BY id`,
        [result.id]
      )).rows.map(item => ({
        saleItemId: item.sale_item_id,
        productId: item.product_id,
        quantity: Number(item.quantity),
        unitPrice: Number(item.unit_price),
        lineTotal: Number(item.line_total),
        refundTotal: Number(item.refund_total)
      }));
      returns.push({ ...result, items: returnItems });
      total += Number(result.total || 0);
    }

    const result = {
      productId,
      quantity: requested,
      total: Number(total.toFixed(2)),
      returns
    };

    await enqueueReturnOutboxTx(c, syncContext, {
      entityType: 'product',
      entityId: productId,
      saleId: null,
      eventType: 'product.returned',
      returnData: result,
      userId
    });

    return result;
  });
}
