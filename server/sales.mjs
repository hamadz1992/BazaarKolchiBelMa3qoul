import { withTransaction, withOptionalTransaction, query } from './db.mjs';
import { rebalanceCustomerPaymentsTx, getCustomerBalanceTx } from './customers.mjs';
import { logAuditTx } from './audit.mjs';

function money(value) {
  return Number(Number(value || 0).toFixed(2));
}


async function enqueueSaleOutboxTx(client, syncContext, {
  saleId,
  eventType,
  sale,
  items,
  revision = null
}) {
  if (!syncContext || syncContext.suppressOutbox === true) return null;

  const deviceId = String(syncContext.deviceId || '').trim();
  const operationId = String(syncContext.operationId || '').trim();

  if (!deviceId || !operationId) {
    throw new Error('Invalid local sync context for sale outbox.');
  }

  // A sale overpayment can create a linked customer payment that settles
  // older debt. Include its stable row identity in the sale event so every
  // device reproduces the same customer ledger and can reverse it on cancel.
  const payments = (await client.query(
    `SELECT * FROM payments WHERE sale_id = $1 ORDER BY id`,
    [saleId]
  )).rows;
  const generatedCustomerPayments = (await client.query(
    `SELECT * FROM customer_payments WHERE source_sale_id = $1 ORDER BY created_at, id`,
    [saleId]
  )).rows;
  const paymentAllocations = generatedCustomerPayments.length
    ? (await client.query(
        `SELECT * FROM customer_payment_allocations
         WHERE customer_payment_id=ANY($1::uuid[])
         ORDER BY customer_payment_id,sale_id`,
        [generatedCustomerPayments.map(row => row.id)]
      )).rows
    : [];

  const result = await client.query(
    `SELECT * FROM enqueue_sync_outbox(
      $1, $2, 'sale', $3, $4, $5::jsonb, $6, NULL
    )`,
    [
      deviceId,
      operationId,
      String(saleId),
      eventType,
      JSON.stringify({ sale, items, payments, generatedCustomerPayments, paymentAllocations, ...(revision ? { revision } : {}) }),
      sale?.user_id || null
    ]
  );

  return result.rows[0] || null;
}


async function calculateCustomerSettlementTx(client, { customerId, isDefaultCustomer, total, paid }) {
  const invoiceRemaining = money(Math.max(0, total - paid));
  const overpayment = money(Math.max(0, paid - total));
  if (!customerId || isDefaultCustomer) {
    return { previousCustomerDebt: 0, invoiceRemaining, overpayment, debtAppliedFromOverpayment: 0, customerDebtRemaining: 0, actualChangeAmount: overpayment };
  }
  await rebalanceCustomerPaymentsTx(client, customerId);
  const previousCustomerDebt = await getCustomerBalanceTx(client, customerId);
  const debtAppliedFromOverpayment = money(Math.min(overpayment, previousCustomerDebt));
  const customerDebtRemaining = money(Math.max(0, previousCustomerDebt - debtAppliedFromOverpayment + invoiceRemaining));
  const actualChangeAmount = money(Math.max(0, overpayment - debtAppliedFromOverpayment));
  return { previousCustomerDebt, invoiceRemaining, overpayment, debtAppliedFromOverpayment, customerDebtRemaining, actualChangeAmount };
}

async function applyCustomerSettlementTx(client, { customerId, isDefaultCustomer, settlement, invoiceNumber, saleId, userId, paymentMethod }) {
  if (!customerId || isDefaultCustomer || settlement.debtAppliedFromOverpayment <= 0) return;
  const paymentRow = (await client.query(`
    INSERT INTO customer_payments(customer_id,amount,note,user_id,source_sale_id)
    VALUES($1,$2,$3,$4,$5)
    RETURNING *`, [customerId, settlement.debtAppliedFromOverpayment, `خصم فائض دفع الفاتورة ${invoiceNumber} من الدين`, userId || null, saleId])).rows[0];
  await rebalanceCustomerPaymentsTx(client, customerId);
  await logAuditTx(client,{userId:userId||null,action:'CUSTOMER_DEBT_REDUCED_FROM_SALE_OVERPAYMENT',entityType:'customer_payment',entityId:paymentRow.id,payload:{customer_id:customerId,sale_id:saleId,amount:settlement.debtAppliedFromOverpayment,invoice_number:invoiceNumber,debt_before:settlement.previousCustomerDebt,debt_after:settlement.customerDebtRemaining}});
}

async function removeSaleGeneratedCustomerPaymentTx(client, saleId) {
  const rows = (await client.query(`SELECT id,customer_id,amount FROM customer_payments WHERE source_sale_id=$1 FOR UPDATE`, [saleId])).rows;
  for (const row of rows) {
    await client.query(`DELETE FROM customer_payments WHERE id=$1`, [row.id]);
  }
  return rows;
}

export async function createSale(payload, client = null) {
  if (!Array.isArray(payload.items) || payload.items.length === 0) {
    const error = new Error('الفاتورة لا تحتوي على عناصر.');
    error.statusCode = 400;
    throw error;
  }

  const work = async (client) => {
    const defaultCustomer = (await client.query('SELECT id,name,is_default FROM customers WHERE is_default=true LIMIT 1')).rows[0] || null;
    const customerResult = payload.customerId
      ? await client.query('SELECT id,name,is_default FROM customers WHERE id = $1 AND active = true', [payload.customerId])
      : payload.customerName && String(payload.customerName).trim() !== 'زبون'
        ? await client.query('SELECT id,name,is_default FROM customers WHERE active=true AND is_default=false AND lower(name)=lower($1) LIMIT 1', [String(payload.customerName).trim()])
        : { rows: defaultCustomer ? [defaultCustomer] : [] };

    const selectedCustomer = customerResult.rows[0] || defaultCustomer;
    const customerId = selectedCustomer?.id || null;
    const isDefaultCustomer = !!selectedCustomer?.is_default;

    const invoiceNumber = payload.invoiceNumber?.trim() ||
      String((await client.query("SELECT nextval('invoice_number_seq') AS n")).rows[0].n).padStart(6, '0');
    let subtotal = 0;
    const normalized = [];
    const requestedProductQuantities = new Map();

    // Pre-aggregate duplicate cart lines and lock products in a deterministic
    // order. Per-line stock checks alone can permit a cart to oversell one SKU.
    for (const raw of payload.items) {
      if (raw.itemType === 'direct_amount' || raw.isDirectAmount === true) continue;
      const productId = String(raw.productId || raw.id || '').trim();
      const quantity = Number(raw.quantity);
      if (!productId || !Number.isFinite(quantity) || quantity <= 0) {
        const error = new Error('عنصر فاتورة غير صالح.');
        error.statusCode = 400;
        throw error;
      }
      requestedProductQuantities.set(
        productId,
        (requestedProductQuantities.get(productId) || 0) + Math.round(quantity * 1000)
      );
    }

    const lockedProducts = new Map();
    for (const [productId, requestedQuantity] of [...requestedProductQuantities.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      const result = await client.query(
        'SELECT id, barcode, name, sale_price, purchase_price, current_stock FROM products WHERE id = $1 AND active = true FOR UPDATE',
        [productId]
      );
      const product = result.rows[0];
      if (!product) {
        const error = new Error('المنتج غير موجود.');
        error.statusCode = 404;
        throw error;
      }
      if (Math.round(Number(product.current_stock) * 1000) < requestedQuantity) {
        const error = new Error(`المخزون غير كافٍ للمنتج: ${product.name}`);
        error.statusCode = 409;
        throw error;
      }
      lockedProducts.set(productId, product);
    }

    for (const raw of payload.items) {
      const quantity = Number(raw.quantity);
      const requestedPrice = money(raw.price ?? raw.unitPrice);
      const unitPrice = requestedPrice;
      if (!Number.isFinite(quantity) || quantity <= 0 || !Number.isFinite(unitPrice) || unitPrice < 0) {
        const error = new Error('عنصر فاتورة غير صالح.');
        error.statusCode = 400;
        throw error;
      }

      const isDirectAmount = raw.itemType === 'direct_amount' || raw.isDirectAmount === true;
      if (isDirectAmount) {
        const lineTotal = money(unitPrice * quantity);
        subtotal += lineTotal;
        normalized.push({ productId: null, name: raw.name || 'مبلغ مباشر', barcode: raw.barcode || null, unitPrice, purchasePrice: 0, quantity, lineTotal, itemType: 'direct_amount' });
        continue;
      }

      const p = lockedProducts.get(String(raw.productId || raw.id || '').trim());
      // The database is authoritative for regular product pricing.
      // Frontend-supplied price is ignored for normal products.
      const authoritativeUnitPrice = money(p.sale_price);
      const lineTotal = money(authoritativeUnitPrice * quantity);
      subtotal += lineTotal;
      normalized.push({ productId: p.id, name: p.name, barcode: p.barcode, unitPrice: authoritativeUnitPrice, purchasePrice: Number(p.purchase_price), quantity, lineTotal, itemType: 'product' });
    }

    const discount = money(payload.discount);
    if (discount < 0 || discount > subtotal) throw Object.assign(new Error('الخصم غير صالح.'), { statusCode: 400 });
    const total = money(subtotal - discount);
    const paid = money(payload.paid ?? total);
    if (paid < 0) throw Object.assign(new Error('المبلغ المدفوع غير صالح.'), { statusCode: 400 });
    if (!isDefaultCustomer && paid < total && !customerId) {
      throw Object.assign(new Error('اختر عميلًا حقيقيًا لتسجيل الدين.'), { statusCode: 400 });
    }
    const settlement = await calculateCustomerSettlementTx(client, { customerId, isDefaultCustomer, total, paid });

    const sale = await client.query(`
      INSERT INTO sales (invoice_number,customer_id,user_id,payment_method,subtotal,discount,total,paid,change_amount,status)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'completed')
      RETURNING *`, [
      invoiceNumber, customerId, payload.userId || null, payload.paymentMethod || 'cash',
      subtotal, discount, total, paid, settlement.actualChangeAmount
    ]);
    const saleRow = sale.rows[0];

    for (const item of normalized) {
      const inserted = await client.query(`
        INSERT INTO sale_items
          (sale_id,product_id,product_name,barcode,unit_price,purchase_price,quantity,line_total,item_type)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
        RETURNING id`, [saleRow.id, item.productId, item.name, item.barcode, item.unitPrice, item.purchasePrice, item.quantity, item.lineTotal, item.itemType]);
      item.saleItemId = inserted.rows[0].id;

      if (item.itemType === 'product') {
        await client.query(`UPDATE products SET current_stock = current_stock - $1, updated_at = now() WHERE id = $2`, [item.quantity, item.productId]);
        await client.query(`
          INSERT INTO stock_movements (product_id,type,quantity,reference_type,reference_id,note,user_id)
          VALUES ($1,'SALE',$2,'sale',$3,'بيع', $4)`, [item.productId, -item.quantity, saleRow.id, payload.userId || null]);
      }
    }

    await client.query(`INSERT INTO payments (sale_id,method,amount,user_id) VALUES ($1,$2,$3,$4)`, [saleRow.id, payload.paymentMethod || 'cash', paid, payload.userId || null]);

    await applyCustomerSettlementTx(client, { customerId, isDefaultCustomer, settlement, invoiceNumber, saleId: saleRow.id, userId: payload.userId, paymentMethod: payload.paymentMethod || 'cash' });


    await logAuditTx(client,{userId:payload.userId||null,action:'SALE_CREATED',entityType:'sale',entityId:saleRow.id,payload:{invoice_number:invoiceNumber,customer_id:customerId,total,paid,overpayment:settlement.overpayment,debt_applied_from_overpayment:settlement.debtAppliedFromOverpayment,customer_total_debt:settlement.customerDebtRemaining}});
    const result = {
      ...saleRow,
      customer_name: isDefaultCustomer ? 'زبون' : (selectedCustomer?.name || null),
      customer_previous_debt: settlement.previousCustomerDebt,
      customer_invoice_debt: settlement.invoiceRemaining,
      customer_debt_paid_from_overpayment: settlement.debtAppliedFromOverpayment,
      customer_total_debt: settlement.customerDebtRemaining,
      items: normalized
    };

    await enqueueSaleOutboxTx(client, payload.syncContext, {
      saleId: saleRow.id,
      eventType: 'sale.created',
      sale: saleRow,
      items: normalized
    });

    return result;
  };
  return withOptionalTransaction(client, work);
}

export async function cancelSale(id, { userId = null, reason = 'إلغاء الفاتورة', syncContext = null } = {}) {
  return withTransaction(async (client) => {
    const sale = await client.query(`SELECT * FROM sales WHERE id = $1 FOR UPDATE`, [id]);
    if (!sale.rows[0]) throw Object.assign(new Error('الفاتورة غير موجودة.'), { statusCode: 404 });
    const row = sale.rows[0];
    if (row.status === 'cancelled') return row;

    const existingReturns = await client.query(
      'SELECT EXISTS(SELECT 1 FROM returns WHERE sale_id=$1) AS has_returns',
      [id]
    );
    if (existingReturns.rows[0]?.has_returns) {
      throw Object.assign(
        new Error('لا يمكن إلغاء فاتورة لها مرتجعات مسجلة.'),
        { statusCode: 409 }
      );
    }

    // A sale-generated customer payment is part of the sale settlement and
    // must be reversed together with the sale itself.
    await removeSaleGeneratedCustomerPaymentTx(client, id);
    const items = await client.query(`SELECT * FROM sale_items WHERE sale_id = $1 FOR UPDATE`, [id]);
    for (const item of items.rows) {
      if (item.item_type !== 'product' || !item.product_id) continue;
      await client.query(`UPDATE products SET current_stock = current_stock + $1, updated_at = now() WHERE id = $2`, [item.quantity, item.product_id]);
      await client.query(`INSERT INTO stock_movements (product_id,type,quantity,reference_type,reference_id,note,user_id) VALUES ($1,'CANCEL',$2,'sale',$3,$4,$5)`, [item.product_id, item.quantity, id, reason, userId]);
    }

    const updated = await client.query(`UPDATE sales SET status='cancelled',cancelled_at=now(),cancelled_by=$2,cancel_reason=$3,updated_at=now() WHERE id=$1 RETURNING *`, [id, userId, reason]);
    if (row.customer_id) await rebalanceCustomerPaymentsTx(client, row.customer_id);
    await logAuditTx(client,{userId,action:'SALE_CANCELLED',entityType:'sale',entityId:id,payload:{invoice_number:row.invoice_number,reason}});

    await enqueueSaleOutboxTx(client, syncContext, {
      saleId: id,
      eventType: 'sale.cancelled',
      sale: updated.rows[0],
      items: items.rows
    });

    return updated.rows[0];
  });
}

export async function listSales({ limit = 100, from = null, to = null, search = '', updatedSince = null, updatedTo = null, includeCancelled = false } = {}) {
  const params = [];
  const where = [];
  if (!includeCancelled) where.push(`s.status <> 'cancelled'`);
  if (from) { params.push(from); where.push(`s.created_at >= $${params.length}`); }
  if (to) { params.push(to); where.push(`s.created_at < $${params.length}`); }
  if (updatedSince) { params.push(updatedSince); where.push(`s.updated_at > $${params.length}`); }
  if (updatedTo) { params.push(updatedTo); where.push(`s.updated_at <= $${params.length}`); }
  const q = String(search || '').trim();
  if (q) {
    params.push(`%${q}%`);
    const n = params.length;
    where.push(`(s.invoice_number ILIKE $${n} OR COALESCE(c.name,'') ILIKE $${n} OR EXISTS (SELECT 1 FROM sale_items si2 WHERE si2.sale_id=s.id AND COALESCE(si2.barcode,'') ILIKE $${n}))`);
  }
  params.push(Math.min(Math.max(Number(limit) || 100, 1), 500));
  const result = await query(`
    WITH sale_base AS (
      SELECT s.*,COALESCE(c.name,'زبون') customer_name,COALESCE(c.is_default,true) customer_is_default,
        COALESCE((SELECT MAX(sr.revision_no) FROM sale_revisions sr WHERE sr.sale_id=s.id),0) AS sync_revision_no,
        GREATEST(s.total-s.paid-COALESCE((SELECT SUM(r.total) FROM returns r WHERE r.sale_id=s.id),0),0) outstanding
      FROM sales s LEFT JOIN customers c ON c.id=s.customer_id
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ),
    customer_payment_totals AS (
      SELECT customer_id,COALESCE(SUM(amount),0) total_paid
      FROM customer_payments GROUP BY customer_id
    )
    SELECT sb.*,
      CASE WHEN sb.customer_id IS NULL OR sb.customer_is_default THEN 0 ELSE GREATEST(
        COALESCE((SELECT SUM(GREATEST(s2.total-s2.paid-COALESCE((SELECT SUM(r2.total) FROM returns r2 WHERE r2.sale_id=s2.id),0),0))
                  FROM sales s2 WHERE s2.customer_id=sb.customer_id AND s2.status<>'cancelled'),0)
        -COALESCE(cpt.total_paid,0),0
      ) END AS customer_total_debt,
      CASE WHEN sb.customer_id IS NULL OR sb.customer_is_default THEN 0 ELSE GREATEST(
        sb.outstanding-
        GREATEST(LEAST(
          COALESCE(cpt.total_paid,0)-COALESCE((SELECT SUM(GREATEST(s2.total-s2.paid-COALESCE((SELECT SUM(r2.total) FROM returns r2 WHERE r2.sale_id=s2.id),0),0))
                                                FROM sales s2
                                                WHERE s2.customer_id=sb.customer_id AND s2.status<>'cancelled'
                                                  AND (s2.created_at<sb.created_at OR (s2.created_at=sb.created_at AND s2.id<sb.id))),0),
          sb.outstanding
        ),0),0
      ) END AS customer_invoice_debt
    FROM sale_base sb
    LEFT JOIN customer_payment_totals cpt ON cpt.customer_id=sb.customer_id
    ORDER BY sb.created_at DESC
    LIMIT $${params.length}
  `, params);
  if (!result.rows.length) return [];
  const saleIds=result.rows.map(r=>r.id);
  const itemRows=(await query(`SELECT id,sale_id,product_id AS product_id,product_name AS name,barcode,unit_price AS price,purchase_price,quantity,line_total,item_type FROM sale_items WHERE sale_id = ANY($1::uuid[]) ORDER BY sale_id,id`, [saleIds])).rows;
  const paymentRows=(await query(`SELECT id,sale_id,method,amount,created_at FROM payments WHERE sale_id=ANY($1::uuid[]) ORDER BY sale_id,id`,[saleIds])).rows;
  const paymentsBySale=new Map();
  for(const payment of paymentRows){
    const key=String(payment.sale_id);
    if(!paymentsBySale.has(key))paymentsBySale.set(key,[]);
    paymentsBySale.get(key).push(payment);
  }
  const itemsBySale=new Map();
  for(const item of itemRows){
    const key=String(item.sale_id);
    if(!itemsBySale.has(key)) itemsBySale.set(key,[]);
    itemsBySale.get(key).push(item);
  }
  return result.rows.map(s => ({
    ...s,
    customer_previous_debt: money(Math.max(0, Number(s.customer_total_debt||0) - Number(s.customer_invoice_debt||0))),
    customer_total_debt: money(s.customer_total_debt||0),
    customer_invoice_debt: money(s.customer_invoice_debt||0),
    items: itemsBySale.get(String(s.id)) || [],
    payments: paymentsBySale.get(String(s.id)) || []
  }));
}

export async function updateSale(id,payload) {
  if (!Array.isArray(payload.items) || !payload.items.length) throw Object.assign(new Error('الفاتورة لا تحتوي على عناصر.'),{statusCode:400});
  return withTransaction(async client=>{
    const existing=(await client.query(`SELECT * FROM sales WHERE id=$1 FOR UPDATE`,[id])).rows[0];
    if(!existing) throw Object.assign(new Error('الفاتورة غير موجودة.'),{statusCode:404});
    if(existing.status==='cancelled') throw Object.assign(new Error('لا يمكن تعديل فاتورة ملغاة.'),{statusCode:409});
    const hasReturns=(await client.query(
      'SELECT EXISTS(SELECT 1 FROM returns WHERE sale_id=$1) AS has_returns',[id]
    )).rows[0]?.has_returns;
    if(hasReturns) throw Object.assign(new Error('لا يمكن تعديل فاتورة لها مرتجعات مسجلة.'),{statusCode:409});

    const defaultCustomer=(await client.query(`SELECT id,name,is_default FROM customers WHERE is_default=true LIMIT 1`)).rows[0]||null;
    const customerResult=payload.customerId
      ? await client.query(`SELECT id,name,is_default FROM customers WHERE id=$1 AND active=true`,[payload.customerId])
      : payload.customerName && String(payload.customerName).trim()!=='زبون'
        ? await client.query(`SELECT id,name,is_default FROM customers WHERE active=true AND is_default=false AND lower(name)=lower($1) LIMIT 1`,[String(payload.customerName).trim()])
        : {rows:defaultCustomer?[defaultCustomer]:[]};
    const selectedCustomer=customerResult.rows[0]||defaultCustomer;
    const customerId=selectedCustomer?.id||null;
    const isDefaultCustomer=!!selectedCustomer?.is_default;
    const oldCustomerId=existing.customer_id;
    const affectedCustomerIds=[...new Set([oldCustomerId,customerId].filter(Boolean).map(String))].sort();
    if(affectedCustomerIds.length){
      await client.query(`SELECT id FROM customers WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE`,[affectedCustomerIds]);
    }
    const beforeCustomerLedgerPayments=affectedCustomerIds.length
      ? (await client.query(`SELECT * FROM customer_payments WHERE customer_id=ANY($1::uuid[]) ORDER BY customer_id,created_at,id LIMIT 20001 FOR UPDATE`,[affectedCustomerIds])).rows
      : [];
    const beforeCustomerLedgerPaymentIds=beforeCustomerLedgerPayments.map(row=>row.id);
    const beforeCustomerLedgerAllocations=beforeCustomerLedgerPaymentIds.length
      ? (await client.query(`SELECT * FROM customer_payment_allocations WHERE customer_payment_id=ANY($1::uuid[]) ORDER BY customer_payment_id,sale_id LIMIT 20001 FOR UPDATE`,[beforeCustomerLedgerPaymentIds])).rows
      : [];
    if(beforeCustomerLedgerPayments.length>20000||beforeCustomerLedgerAllocations.length>20000){
      throw Object.assign(new Error('Affected customer ledger exceeds the safe sale revision snapshot limit.'),{statusCode:413});
    }
    const beforeGeneratedCustomerPayments=beforeCustomerLedgerPayments.filter(row=>String(row.source_sale_id||'')===String(id));
    const beforeGeneratedPaymentIds=new Set(beforeGeneratedCustomerPayments.map(payment=>String(payment.id)));
    const beforePaymentAllocations=beforeCustomerLedgerAllocations.filter(row=>beforeGeneratedPaymentIds.has(String(row.customer_payment_id)));
    const beforePayments=(await client.query(
      `SELECT * FROM payments WHERE sale_id=$1 ORDER BY id FOR UPDATE`, [id]
    )).rows;
    await removeSaleGeneratedCustomerPaymentTx(client, id);
    if (oldCustomerId) await rebalanceCustomerPaymentsTx(client, oldCustomerId);

    const oldItems=(await client.query(`SELECT * FROM sale_items WHERE sale_id=$1 FOR UPDATE`,[id])).rows;
    const nextRevisionNo = Number((await client.query(`SELECT COALESCE(MAX(revision_no),0)+1 AS n FROM sale_revisions WHERE sale_id=$1`,[id])).rows[0].n);

    // Lock the complete old/new SKU set in deterministic order and validate
    // aggregate demand against stock restored from the invoice being edited.
    const oldQuantities=new Map(), requestedQuantities=new Map();
    for(const item of oldItems){
      if(item.item_type!=='product'||!item.product_id)continue;
      const key=String(item.product_id);
      oldQuantities.set(key,(oldQuantities.get(key)||0)+Math.round(Number(item.quantity)*1000));
    }
    for(const raw of payload.items){
      if(raw.itemType==='direct_amount'||raw.isDirectAmount===true)continue;
      const key=String(raw.productId||raw.id||'').trim(), quantity=Number(raw.quantity);
      if(!key||!Number.isFinite(quantity)||quantity<=0)throw Object.assign(new Error('عنصر فاتورة غير صالح.'),{statusCode:400});
      requestedQuantities.set(key,(requestedQuantities.get(key)||0)+Math.round(quantity*1000));
    }
    const productIds=[...new Set([...oldQuantities.keys(),...requestedQuantities.keys()])].sort((a,b)=>a.localeCompare(b));
    const lockedProducts=new Map();
    for(const productId of productIds){
      const pr=(await client.query(`SELECT id,barcode,name,sale_price,purchase_price,current_stock,active FROM products WHERE id=$1 FOR UPDATE`,[productId])).rows[0];
      if(!pr)throw Object.assign(new Error('المنتج غير موجود.'),{statusCode:404});
      const available=Math.round(Number(pr.current_stock)*1000)+(oldQuantities.get(productId)||0);
      if(requestedQuantities.has(productId)&&pr.active!==true)throw Object.assign(new Error(`المنتج غير موجود أو غير نشط: ${pr.name}`),{statusCode:404});
      if(available<(requestedQuantities.get(productId)||0))throw Object.assign(new Error(`المخزون غير كافٍ للمنتج: ${pr.name}`),{statusCode:409});
      lockedProducts.set(productId,pr);
    }
    for(const item of oldItems){
      if(item.item_type==='product'&&item.product_id){
        await client.query(`UPDATE products SET current_stock=current_stock+$1,updated_at=now() WHERE id=$2`,[item.quantity,item.product_id]);
        await client.query(`INSERT INTO stock_movements(product_id,type,quantity,reference_type,reference_id,note,user_id) VALUES($1,'EDIT_RESTORE',$2,'sale',$3,'إرجاع كمية قبل تعديل الفاتورة',$4)`,[item.product_id,item.quantity,id,payload.userId||null]);
      }
    }

    let subtotal=0; const normalized=[];
    for(const raw of payload.items){
      const quantity=Number(raw.quantity); const requestedPrice=money(raw.price??raw.unitPrice);
      if(!Number.isFinite(quantity)||quantity<=0||!Number.isFinite(requestedPrice)||requestedPrice<0) throw Object.assign(new Error('عنصر فاتورة غير صالح.'),{statusCode:400});
      const direct=raw.itemType==='direct_amount'||raw.isDirectAmount===true;
      if(direct){const line=money(requestedPrice*quantity);subtotal+=line;normalized.push({productId:null,name:raw.name||'مبلغ مباشر',barcode:raw.barcode||null,unitPrice:requestedPrice,purchasePrice:0,quantity,lineTotal:line,itemType:'direct_amount'});continue;}
      const pr=lockedProducts.get(String(raw.productId||raw.id||'').trim());
      if(!pr) throw Object.assign(new Error(`المنتج غير موجود: ${raw.name||raw.id}`),{statusCode:404});
      const authoritativeUnitPrice=money(pr.sale_price); const line=money(authoritativeUnitPrice*quantity); subtotal+=line;
      normalized.push({productId:pr.id,name:pr.name,barcode:pr.barcode,unitPrice:authoritativeUnitPrice,purchasePrice:Number(pr.purchase_price),quantity,lineTotal:line,itemType:'product'});
    }
    const discount=money(payload.discount); if(discount<0||discount>subtotal) throw Object.assign(new Error('الخصم غير صالح.'),{statusCode:400});
    const total=money(subtotal-discount); const paid=money(payload.paid??total); if(paid<0) throw Object.assign(new Error('المبلغ المدفوع غير صالح.'),{statusCode:400});

    const paymentMethod=payload.paymentMethod||existing.payment_method;

    await client.query(`DELETE FROM sale_items WHERE sale_id=$1`,[id]);
    await client.query(`DELETE FROM payments WHERE sale_id=$1`,[id]);
    // Update the sale before calculating customer debt so the settlement sees the new invoice.
    const provisional=(await client.query(`UPDATE sales SET customer_id=$2,user_id=$3,payment_method=$4,subtotal=$5,discount=$6,total=$7,paid=$8,change_amount=0,status='completed',updated_at=now() WHERE id=$1 RETURNING *`,[id,customerId,payload.userId||existing.user_id,paymentMethod,subtotal,discount,total,paid])).rows[0];
    const settlement=await calculateCustomerSettlementTx(client,{customerId,isDefaultCustomer,total,paid});
    await client.query(`UPDATE sales SET change_amount=$2 WHERE id=$1 RETURNING *`,[id,settlement.actualChangeAmount]);

    for(const item of normalized){
      const insertedItem=await client.query(`INSERT INTO sale_items(sale_id,product_id,product_name,barcode,unit_price,purchase_price,quantity,line_total,item_type) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,[id,item.productId,item.name,item.barcode,item.unitPrice,item.purchasePrice,item.quantity,item.lineTotal,item.itemType]);
      item.saleItemId=insertedItem.rows[0].id;
      if(item.itemType==='product'){
        await client.query(`UPDATE products SET current_stock=current_stock-$1,updated_at=now() WHERE id=$2`,[item.quantity,item.productId]);
        await client.query(`INSERT INTO stock_movements(product_id,type,quantity,reference_type,reference_id,note,user_id) VALUES($1,'EDIT_SALE',$2,'sale',$3,'تطبيق الكمية الجديدة بعد تعديل الفاتورة',$4)`,[item.productId,-item.quantity,id,payload.userId||null]);
      }
    }
    await client.query(`INSERT INTO payments(sale_id,method,amount,user_id) VALUES($1,$2,$3,$4)`,[id,paymentMethod,paid,payload.userId||existing.user_id]);

    const newItems=(await client.query(`SELECT * FROM sale_items WHERE sale_id=$1 ORDER BY id`,[id])).rows;
    const updated=(await client.query(`SELECT * FROM sales WHERE id=$1`,[id])).rows[0];
    await applyCustomerSettlementTx(client,{customerId,isDefaultCustomer,settlement,invoiceNumber:existing.invoice_number,saleId:id,userId:payload.userId||existing.user_id,paymentMethod});
    if(oldCustomerId&&oldCustomerId!==customerId) await rebalanceCustomerPaymentsTx(client,oldCustomerId);
    if(customerId) await rebalanceCustomerPaymentsTx(client,customerId);
    await logAuditTx(client,{userId:payload.userId||existing.user_id,action:'SALE_UPDATED',entityType:'sale',entityId:id,payload:{invoice_number:existing.invoice_number,old_customer_id:oldCustomerId,new_customer_id:customerId,total,paid,overpayment:settlement.overpayment,debt_applied_from_overpayment:settlement.debtAppliedFromOverpayment,customer_total_debt:settlement.customerDebtRemaining}});
    const result = {
      ...updated,
      customer_name: isDefaultCustomer ? 'زبون' : (selectedCustomer?.name || null),
      customer_previous_debt: settlement.previousCustomerDebt,
      customer_invoice_debt: settlement.invoiceRemaining,
      customer_debt_paid_from_overpayment: settlement.debtAppliedFromOverpayment,
      customer_total_debt: settlement.customerDebtRemaining,
      items: normalized
    };

    const afterCustomerLedgerPayments=affectedCustomerIds.length
      ? (await client.query(`SELECT * FROM customer_payments WHERE customer_id=ANY($1::uuid[]) ORDER BY customer_id,created_at,id LIMIT 20001`,[affectedCustomerIds])).rows
      : [];
    const afterCustomerLedgerPaymentIds=afterCustomerLedgerPayments.map(row=>row.id);
    const afterCustomerLedgerAllocations=afterCustomerLedgerPaymentIds.length
      ? (await client.query(`SELECT * FROM customer_payment_allocations WHERE customer_payment_id=ANY($1::uuid[]) ORDER BY customer_payment_id,sale_id LIMIT 20001`,[afterCustomerLedgerPaymentIds])).rows
      : [];
    if(afterCustomerLedgerPayments.length>20000||afterCustomerLedgerAllocations.length>20000){
      throw Object.assign(new Error('Affected customer ledger exceeds the safe sale revision snapshot limit.'),{statusCode:413});
    }
    const afterGeneratedCustomerPayments=afterCustomerLedgerPayments.filter(row=>String(row.source_sale_id||'')===String(id));
    const afterGeneratedPaymentIds=new Set(afterGeneratedCustomerPayments.map(payment=>String(payment.id)));
    const afterPaymentAllocations=afterCustomerLedgerAllocations.filter(row=>afterGeneratedPaymentIds.has(String(row.customer_payment_id)));
    const afterPayments=(await client.query(
      `SELECT * FROM payments WHERE sale_id=$1 ORDER BY id`, [id]
    )).rows;
    const beforeRevisionSnapshot={
      sale:existing,items:oldItems,payments:beforePayments,
      generatedCustomerPayments:beforeGeneratedCustomerPayments,
      paymentAllocations:beforePaymentAllocations,
      customerLedger:{customerIds:affectedCustomerIds,payments:beforeCustomerLedgerPayments,allocations:beforeCustomerLedgerAllocations}
    };
    const afterRevisionSnapshot={
      sale:updated,items:newItems,payments:afterPayments,
      generatedCustomerPayments:afterGeneratedCustomerPayments,
      paymentAllocations:afterPaymentAllocations,
      customerLedger:{customerIds:affectedCustomerIds,payments:afterCustomerLedgerPayments,allocations:afterCustomerLedgerAllocations}
    };
    await client.query(`INSERT INTO sale_revisions(sale_id,revision_no,changed_by,reason,old_payload,new_payload) VALUES($1,$2,$3,$4,$5::jsonb,$6::jsonb)`,[
      id,nextRevisionNo,payload.userId||existing.user_id,payload.reason||'تعديل الفاتورة',
      JSON.stringify(beforeRevisionSnapshot),JSON.stringify(afterRevisionSnapshot)
    ]);
    await enqueueSaleOutboxTx(client, payload.syncContext, {
      saleId: id,
      eventType: 'sale.updated',
      sale: updated,
      items: normalized,
      revision: {
        contractVersion: 1,
        revisionNo: nextRevisionNo,
        before: beforeRevisionSnapshot,
        after: afterRevisionSnapshot
      }
    });

    return result;
  });
}
