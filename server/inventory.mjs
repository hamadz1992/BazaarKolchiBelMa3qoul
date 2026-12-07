import { query, withTransaction, withOptionalTransaction } from './db.mjs';
export async function listMovements(limit=500){const r=await query(`SELECT sm.*,p.name AS product_name,p.barcode FROM stock_movements sm JOIN products p ON p.id=sm.product_id ORDER BY sm.created_at DESC LIMIT $1`,[Math.min(Math.max(Number(limit)||500,1),2000)]);return r.rows;}
export async function adjustStock(productId,quantity,type,note,userId,client=null,syncContext=null){const work=async c=>{const q=Number(quantity);if(!Number.isFinite(q)||q===0){const e=new Error('الكمية غير صحيحة.');e.statusCode=400;throw e;}const p=await c.query(`SELECT * FROM products WHERE id=$1 FOR UPDATE`,[productId]);if(!p.rows[0]){const e=new Error('المنتج غير موجود.');e.statusCode=404;throw e;}const next=Number(p.rows[0].current_stock)+q;if(next<0){const e=new Error('لا يمكن أن يصبح المخزون سالبًا.');e.statusCode=409;throw e;}await c.query(`UPDATE products SET current_stock=$1,updated_at=now() WHERE id=$2`,[next,productId]);const r=await c.query(`INSERT INTO stock_movements(product_id,type,quantity,note,user_id) VALUES($1,$2,$3,$4,$5) RETURNING *`,[productId,type|| (q>0?'ADJUSTMENT_IN':'ADJUSTMENT_OUT'),q,note||null,userId]);if (syncContext && syncContext.suppressOutbox !== true) {
const deviceId = String(syncContext.deviceId || '').trim();
const operationId = String(syncContext.operationId || '').trim();
if (!deviceId || !operationId) throw new Error('Invalid local sync context for stock adjustment.');
await c.query(
  `SELECT * FROM enqueue_sync_outbox($1,$2,'stock_movement',$3,'stock.adjusted',$4::jsonb,$5,NULL)`,
  [deviceId,operationId,String(r.rows[0].id),JSON.stringify({movement:r.rows[0],productId,quantity:q,newStock:next}),userId || null]
);
}
return r.rows[0];}; return withOptionalTransaction(client,work);}

// Stocktake: use the live product balance for today so legacy/imported stock
// without movement rows is included. For past dates, rebuild from movements.
export async function listStocktake(asOf) {
  const date = String(asOf || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw Object.assign(new Error('تاريخ الجرد غير صحيح.'), { statusCode: 400 });
  }
  const parsed = new Date(`${date}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
    throw Object.assign(new Error('تاريخ الجرد غير صحيح.'), { statusCode: 400 });
  }

  const todayResult = await query(`SELECT to_char(CURRENT_DATE, 'YYYY-MM-DD') AS today`);
  if (date === todayResult.rows[0]?.today) {
    const current = await query(`
      SELECT p.id, p.name, COALESCE(u.name, '') AS unit,
             p.current_stock::numeric AS quantity,
             p.purchase_price AS "purchasePrice",
             p.sale_price AS "salePrice"
      FROM products p
      LEFT JOIN units u ON u.id = p.unit_id
      WHERE p.active = true AND p.current_stock > 0
      ORDER BY p.name
    `);
    return current.rows.map(row => ({
      ...row,
      quantity: Number(row.quantity || 0),
      purchasePrice: Number(row.purchasePrice || 0),
      salePrice: Number(row.salePrice || 0)
    }));
  }

  const historical = await query(`
    SELECT p.id, p.name, COALESCE(u.name, '') AS unit,
           SUM(sm.quantity)::numeric AS quantity,
           p.purchase_price AS "purchasePrice",
           p.sale_price AS "salePrice"
    FROM products p
    LEFT JOIN units u ON u.id = p.unit_id
    JOIN stock_movements sm ON sm.product_id = p.id
    WHERE p.active = true
      AND p.created_at < ($1::date + INTERVAL '1 day')
      AND sm.created_at < ($1::date + INTERVAL '1 day')
    GROUP BY p.id, p.name, u.name, p.purchase_price, p.sale_price
    HAVING SUM(sm.quantity) > 0
    ORDER BY p.name
  `, [date]);
  return historical.rows.map(row => ({
    ...row,
    quantity: Number(row.quantity || 0),
    purchasePrice: Number(row.purchasePrice || 0),
    salePrice: Number(row.salePrice || 0)
  }));
}
