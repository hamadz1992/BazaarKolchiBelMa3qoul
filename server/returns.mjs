import { withTransaction, withOptionalTransaction } from './db.mjs';
import {rebalanceCustomerPaymentsTx} from './customers.mjs';
import {logAuditTx} from './audit.mjs';
import {recordCashMovement} from './cash.mjs';
export async function createReturn(saleId,items,reason,userId,client=null,returnId=null,refundMethod=null){const work=async c=>{const sale=await c.query(`SELECT * FROM sales WHERE id=$1 FOR UPDATE`,[saleId]);if(!sale.rows[0]){const e=new Error('الفاتورة غير موجودة.');e.statusCode=404;throw e;}if(sale.rows[0].status==='cancelled'){const e=new Error('لا يمكن إرجاع فاتورة ملغاة.');e.statusCode=409;throw e;}const saleRow=sale.rows[0];
const method=String(refundMethod||'').trim().toLowerCase();
if(!['cash','card','transfer','customer_balance','legacy'].includes(method)) throw Object.assign(new Error('طريقة تسوية المرتجع غير صالحة.'),{statusCode:400});
const saleSubtotal=Number(saleRow.subtotal||0);
const saleTotal=Number(saleRow.total||0);
const discountFactor=saleSubtotal>0?Math.max(0,Math.min(1,saleTotal/saleSubtotal)):0;
let total=0;const normalized=[];const requestedBySaleItem=new Map();if(!Array.isArray(items)||!items.length){const e=new Error('يجب تحديد كمية مرتجعة صالحة.');e.statusCode=400;throw e;}for(const x of items){const saleItemId=String(x?.saleItemId||'').trim();const qty=Number(x?.quantity);if(!saleItemId||!Number.isFinite(qty)||qty<=0){const e=new Error('بيانات عنصر المرتجع غير صالحة.');e.statusCode=400;throw e;}requestedBySaleItem.set(saleItemId,(requestedBySaleItem.get(saleItemId)||0)+qty);}for(const [saleItemId,qty] of requestedBySaleItem){const si=await c.query(`SELECT * FROM sale_items WHERE id=$1 AND sale_id=$2 FOR UPDATE`,[saleItemId,saleId]);if(!si.rows[0]){const e=new Error('أحد عناصر المرتجع لا ينتمي إلى هذه الفاتورة.');e.statusCode=400;throw e;}if(si.rows[0].item_type!=='product'||!si.rows[0].product_id){const e=new Error('لا يمكن إرجاع المبالغ المباشرة أو العناصر غير المرتبطة بمنتج.');e.statusCode=400;throw e;}const returned=await c.query(`SELECT COALESCE(SUM(quantity),0) q FROM return_items WHERE sale_item_id=$1`,[saleItemId]);const already=Number(returned.rows[0].q||0);if(!Number.isFinite(already)||already+qty>Number(si.rows[0].quantity)){const e=new Error('كمية المرتجع أكبر من الكمية المتبقية من المباعة.');e.statusCode=409;throw e;}const grossLine=Number(si.rows[0].unit_price)*qty;const refundLine=Number((grossLine*discountFactor).toFixed(2));total+=refundLine;normalized.push({si:si.rows[0],qty,grossLine,refundLine});}
total=Number(total.toFixed(2));
if(!normalized.length){const e=new Error('يجب تحديد كمية مرتجعة صالحة.');e.statusCode=400;throw e;}
const priorDebtReduction=Number((await c.query(`SELECT COALESCE(SUM(CASE WHEN refund_method IS NULL THEN total ELSE COALESCE(debt_reduction,0) END),0) AS total FROM returns WHERE sale_id=$1`,[saleId])).rows[0]?.total||0);
const customerIsDefault=saleRow.customer_id?Boolean((await c.query('SELECT is_default FROM customers WHERE id=$1',[saleRow.customer_id])).rows[0]?.is_default):true;
const initialDebt=saleRow.customer_id&&!customerIsDefault?Math.max(0,Number(saleRow.total||0)-Number(saleRow.paid||0)):0;
let allocatedPayments=0;
if(saleRow.customer_id&&!customerIsDefault){
  // Refresh FIFO allocations before deciding how much invoice debt still exists.
  await rebalanceCustomerPaymentsTx(c,saleRow.customer_id);
  allocatedPayments=Number((await c.query(`
    SELECT COALESCE(SUM(amount),0) AS total
    FROM customer_payment_allocations
    WHERE sale_id=$1
  `,[saleId])).rows[0]?.total||0);
}
const outstandingBefore=Math.max(0,initialDebt-priorDebtReduction-allocatedPayments);
const debtReduction=method==='legacy'?0:Number(Math.min(total,outstandingBefore).toFixed(2));
const refundAmount=method==='legacy'?total:Number(Math.max(0,total-debtReduction).toFixed(2));
if(method==='customer_balance'&&(!saleRow.customer_id||customerIsDefault||debtReduction+0.009<total)) throw Object.assign(new Error('لا يمكن تحويل هذا المرتجع إلى رصيد عميل؛ لا يوجد دين كافٍ لتخفيضه.'),{statusCode:409});
if(refundAmount>0&&['cash','card','transfer'].includes(method)){
 const paymentRows=(await c.query(`SELECT method,COALESCE(SUM(amount),0) AS amount FROM payments WHERE sale_id=$1 GROUP BY method`,[saleId])).rows;
 const classify=value=>{const v=String(value||'').toLowerCase();if(v.includes('cash')||v.includes('نقد'))return 'cash';if(v.includes('card')||v.includes('بطاق')||v.includes('edahab')||v.includes('ذهبي'))return 'card';if(v.includes('transfer')||v.includes('تحويل')||v.includes('barid')||v.includes('بريد')||v.includes('ccp')||v.includes('bank'))return 'transfer';return 'other';};
 let tenderPaid=paymentRows.filter(row=>classify(row.method)===method).reduce((sum,row)=>sum+Number(row.amount||0),0);
 if(!paymentRows.length&&classify(saleRow.payment_method)===method)tenderPaid=Number(saleRow.paid||0);
 const previouslyRefunded=Number((await c.query(`SELECT COALESCE(SUM(refund_amount),0) AS amount FROM returns WHERE sale_id=$1 AND (refund_method=$2 OR ($2='cash' AND refund_method='legacy'))`,[saleId,method])).rows[0]?.amount||0);
 const availableTender=Math.max(0,tenderPaid-previouslyRefunded);
 if(refundAmount>availableTender+0.009){const labels={cash:'النقدية',card:'البطاقة',transfer:'التحويل'};throw Object.assign(new Error(`مبلغ الرد أكبر من المبلغ المدفوع بهذه الطريقة في الفاتورة (${labels[method]}).`),{statusCode:409});}
}
const methodLabels={cash:'رد نقدي من الصندوق',card:'إرجاع عبر البطاقة',transfer:'إرجاع عبر التحويل',customer_balance:'تخفيض دين العميل',legacy:'رد نقدي مباشر من الصندوق'};
const returnReason=[reason||'مرتجع',`طريقة التسوية: ${methodLabels[method]}`,`المبلغ المعاد: ${refundAmount.toFixed(2)}`,`تخفيض الدين: ${debtReduction.toFixed(2)}`].join(' | ');
const ret=await c.query(`INSERT INTO returns(id,sale_id,customer_id,user_id,reason,total,debt_reduction,refund_amount,refund_method) VALUES(COALESCE($1::uuid,gen_random_uuid()),$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,[returnId||null,saleId,saleRow.customer_id,userId,returnReason,total,debtReduction,refundAmount,method]);
for(const x of normalized){await c.query(`INSERT INTO return_items(return_id,sale_item_id,product_id,quantity,unit_price,line_total,refund_total) VALUES($1,$2,$3,$4,$5,$6,$7)`,[ret.rows[0].id,x.si.id,x.si.product_id,x.qty,x.si.unit_price,x.grossLine,x.refundLine]);await c.query(`UPDATE products SET current_stock=current_stock+$1,updated_at=now() WHERE id=$2`,[x.qty,x.si.product_id]);await c.query(`INSERT INTO stock_movements(product_id,type,quantity,reference_type,reference_id,note,user_id) VALUES($1,'RETURN',$2,'return',$3,$4,$5)`,[x.si.product_id,x.qty,ret.rows[0].id,reason||'مرتجع',userId]);}
const all=await c.query(`SELECT si.quantity,COALESCE((SELECT SUM(ri.quantity) FROM return_items ri WHERE ri.sale_item_id=si.id),0) returned FROM sale_items si WHERE si.sale_id=$1 AND si.item_type='product'`,[saleId]);const complete=all.rows.length && all.rows.every(x=>Number(x.returned)>=Number(x.quantity));await c.query(`UPDATE sales SET status=$2 WHERE id=$1`,[saleId,complete?'returned':'partially_returned']);

if(refundAmount>0&&(method==='cash'||method==='legacy')) await recordCashMovement(c,{type:'RETURN',amount:refundAmount,referenceType:'return',referenceId:ret.rows[0].id,note:`رد نقدي لمرتجع الفاتورة ${saleRow.invoice_number||saleId}`,userId});
if(sale.rows[0].customer_id) await rebalanceCustomerPaymentsTx(c,sale.rows[0].customer_id);

await logAuditTx(c,{userId,action:'SALE_RETURN',entityType:'return',entityId:ret.rows[0].id,payload:{sale_id:saleId,total,reason:reason||null,refund_method:method,refund_amount:refundAmount,debt_reduction:debtReduction}});
return {...ret.rows[0],refund_method:method,refund_amount:refundAmount,debt_reduction:debtReduction};}; return withOptionalTransaction(client,work);}


export async function listReturnableProducts() {
  return withTransaction(async c => {
    const result = await c.query(`
      SELECT
        si.product_id,
        MAX(si.product_name) AS product_name,
        MAX(si.barcode) AS barcode,
        SUM(si.quantity) AS sold_quantity,
        SUM(COALESCE(r.returned_quantity, 0)) AS returned_quantity,
        SUM(si.quantity - COALESCE(r.returned_quantity, 0)) AS remaining_quantity,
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

export async function createProductReturn(productId, quantity, reason, userId) {
  return withTransaction(async c => {
    const requested = Number(quantity);
    if (!productId || !Number.isFinite(requested) || requested <= 0) {
      throw Object.assign(new Error('بيانات المرتجع غير صالحة.'), { statusCode: 400 });
    }

    const items = await c.query(`
      SELECT si.*, s.created_at
      FROM sale_items si
      JOIN sales s ON s.id = si.sale_id
      WHERE si.product_id = $1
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
        'SELECT COALESCE(SUM(quantity), 0) AS quantity FROM return_items WHERE sale_item_id = $1',
        [item.id]
      );
      const available = Number(item.quantity) - Number(returned.rows[0].quantity || 0);
      if (available <= 0) continue;
      const take = Math.min(remaining, available);
      if (!allocations.has(item.sale_id)) allocations.set(item.sale_id, []);
      allocations.get(item.sale_id).push({ saleItemId: item.id, quantity: take });
      remaining -= take;
    }

    if (remaining > 0) {
      throw Object.assign(new Error('الكمية المطلوبة أكبر من الكمية المتاحة للإرجاع خلال آخر 72 ساعة.'), { statusCode: 409 });
    }

    const returns = [];
    let total = 0;
    for (const [saleId, saleItems] of allocations) {
      const result = await createReturn(saleId, saleItems, reason, userId, c, null, 'legacy');
      returns.push(result);
      total += Number(result.total || 0);
    }
    return { productId, quantity: requested, total: Number(total.toFixed(2)), returns };
  });
}
