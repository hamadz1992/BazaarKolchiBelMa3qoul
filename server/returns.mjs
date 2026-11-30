import { withTransaction, withOptionalTransaction } from './db.mjs';
import {rebalanceCustomerPaymentsTx} from './customers.mjs';
import {logAuditTx} from './audit.mjs';
export async function createReturn(saleId,items,reason,userId,client=null){const work=async c=>{const sale=await c.query(`SELECT * FROM sales WHERE id=$1 FOR UPDATE`,[saleId]);if(!sale.rows[0]){const e=new Error('الفاتورة غير موجودة.');e.statusCode=404;throw e;}if(sale.rows[0].status==='cancelled'){const e=new Error('لا يمكن إرجاع فاتورة ملغاة.');e.statusCode=409;throw e;}const saleRow=sale.rows[0];
const saleSubtotal=Number(saleRow.subtotal||0);
const saleTotal=Number(saleRow.total||0);
const discountFactor=saleSubtotal>0?Math.max(0,Math.min(1,saleTotal/saleSubtotal)):0;
let total=0;const normalized=[];for(const x of (items||[])){const si=await c.query(`SELECT * FROM sale_items WHERE id=$1 AND sale_id=$2 FOR UPDATE`,[x.saleItemId,saleId]);if(!si.rows[0])continue;if(si.rows[0].item_type!=='product')continue;const returned=await c.query(`SELECT COALESCE(SUM(quantity),0) q FROM return_items WHERE sale_item_id=$1`,[x.saleItemId]);const already=Number(returned.rows[0].q||0);const qty=Number(x.quantity);if(qty<=0||already+qty>Number(si.rows[0].quantity)){const e=new Error('كمية المرتجع أكبر من الكمية المباعة.');e.statusCode=409;throw e;}const grossLine=Number(si.rows[0].unit_price)*qty;const refundLine=Number((grossLine*discountFactor).toFixed(2));total+=refundLine;normalized.push({si:si.rows[0],qty,grossLine,refundLine});}
total=Number(total.toFixed(2));
if(!normalized.length){const e=new Error('يجب تحديد كمية مرتجعة صالحة.');e.statusCode=400;throw e;}
const ret=await c.query(`INSERT INTO returns(sale_id,customer_id,user_id,reason,total) VALUES($1,$2,$3,$4,$5) RETURNING *`,[saleId,saleRow.customer_id,userId,reason||null,total]);
for(const x of normalized){await c.query(`INSERT INTO return_items(return_id,sale_item_id,product_id,quantity,unit_price,line_total,refund_total) VALUES($1,$2,$3,$4,$5,$6,$7)`,[ret.rows[0].id,x.si.id,x.si.product_id,x.qty,x.si.unit_price,x.grossLine,x.refundLine]);await c.query(`UPDATE products SET current_stock=current_stock+$1,updated_at=now() WHERE id=$2`,[x.qty,x.si.product_id]);await c.query(`INSERT INTO stock_movements(product_id,type,quantity,reference_type,reference_id,note,user_id) VALUES($1,'RETURN',$2,'return',$3,$4,$5)`,[x.si.product_id,x.qty,ret.rows[0].id,reason||'مرتجع',userId]);}
const all=await c.query(`SELECT si.quantity,COALESCE((SELECT SUM(ri.quantity) FROM return_items ri WHERE ri.sale_item_id=si.id),0) returned FROM sale_items si WHERE si.sale_id=$1 AND si.item_type='product'`,[saleId]);const complete=all.rows.length && all.rows.every(x=>Number(x.returned)>=Number(x.quantity));await c.query(`UPDATE sales SET status=$2 WHERE id=$1`,[saleId,complete?'returned':'partially_returned']);

if(sale.rows[0].customer_id) await rebalanceCustomerPaymentsTx(c,sale.rows[0].customer_id);

await logAuditTx(c,{userId,action:'SALE_RETURN',entityType:'return',entityId:ret.rows[0].id,payload:{sale_id:saleId,total,reason:reason||null}});
return ret.rows[0];}; return withOptionalTransaction(client,work);}
