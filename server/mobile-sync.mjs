import { query } from './db.mjs';
import { listSales } from './sales.mjs';
import { listDebtors } from './customers.mjs';

function validSince(value){
  if(!value) return null;
  const d=new Date(value);
  return Number.isFinite(d.getTime()) ? d.toISOString() : null;
}

export async function getMobileChanges({ since, limit = 1000, can }) {
  const cursor=validSince(since);
  if(!cursor) return { fullSyncRequired:true, serverTime:new Date().toISOString() };

  const serverTime=(await query(`SELECT now() AS server_time`)).rows[0].server_time;
  const to=serverTime;
  const max=Math.min(Math.max(Number(limit)||1000,50),2000);

  const [products,customers,expenses,sales,paymentChange,returnChange]=await Promise.all([
    can('products.view') ? query(`
      SELECT p.id,p.barcode,p.name,p.category_id,c.name category,p.unit_id,u.name unit,
             p.purchase_price,p.sale_price,p.current_stock,p.minimum_stock,p.active,p.created_at,p.updated_at
      FROM products p
      LEFT JOIN categories c ON c.id=p.category_id
      LEFT JOIN units u ON u.id=p.unit_id
      WHERE p.updated_at>$1 AND p.updated_at<=$2
      ORDER BY p.updated_at,p.id LIMIT $3`,[cursor,to,max]).then(r=>r.rows) : [],
    can('customers.view') ? query(`
      SELECT id,name,phone,address,note,is_default,active,created_at,updated_at
      FROM customers
      WHERE updated_at>$1 AND updated_at<=$2
      ORDER BY updated_at,id LIMIT $3`,[cursor,to,max]).then(r=>r.rows) : [],
    can('expenses.view') ? query(`
      SELECT * FROM expenses
      WHERE updated_at>$1 AND updated_at<=$2
      ORDER BY updated_at,id LIMIT $3`,[cursor,to,max]).then(r=>r.rows) : [],
    can('sales.view') ? listSales({limit:max,updatedSince:cursor,updatedTo:to,includeCancelled:true}) : [],
    can('customers.view') ? query(`SELECT EXISTS(SELECT 1 FROM customer_payments WHERE created_at>$1 AND created_at<=$2) AS changed`,[cursor,to]).then(r=>Boolean(r.rows[0]?.changed)) : false,
    can('customers.view') ? query(`SELECT EXISTS(SELECT 1 FROM returns WHERE created_at>$1 AND created_at<=$2) AS changed`,[cursor,to]).then(r=>Boolean(r.rows[0]?.changed)) : false,
  ]);

  const truncated = [products,customers,expenses,sales].some(rows => Array.isArray(rows) && rows.length >= max);
  const debtorsChanged=Boolean(sales.length||paymentChange||returnChange);
  const debtors=debtorsChanged && can('reports.view') ? await listDebtors() : null;

  return {mode:'incremental',fullSyncRequired:truncated,serverTime:new Date(to).toISOString(),since:cursor,products,customers,sales,expenses,debtors,debtorsChanged};
}
