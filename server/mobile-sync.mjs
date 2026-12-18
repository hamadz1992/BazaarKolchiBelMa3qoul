import { query } from './db.mjs';
import { listSales } from './sales.mjs';
import { listDebtors } from './customers.mjs';
import { getSettings } from './settings.mjs';

function validSince(value){
  if(!value) return null;
  const d=new Date(value);
  return Number.isFinite(d.getTime()) ? d.toISOString() : null;
}

export async function getMobileChanges({ since, limit = 1000, can, userId }) {
  const cursor=validSince(since);
  if(!cursor) return { fullSyncRequired:true, serverTime:new Date().toISOString() };

  const serverTime=(await query(`SELECT now() AS server_time`)).rows[0].server_time;
  const to=serverTime;
  const max=Math.min(Math.max(Number(limit)||1000,50),2000);

  const [products,customers,expenses,sales,categories,units,favorites,productBarcodes,settings,ledgerChange]=await Promise.all([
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
    can('products.view') ? query(`
      SELECT id,name,active FROM categories WHERE active=true ORDER BY name,id LIMIT $1
    `,[max]).then(r=>r.rows) : [],
    can('products.view') ? query(`
      SELECT id,name,symbol,active FROM units WHERE active=true ORDER BY name,id LIMIT $1
    `,[max]).then(r=>r.rows) : [],
    query(`
      SELECT p.* FROM favorite_products f JOIN products p ON p.id=f.product_id
      WHERE f.user_id=$1 AND p.active=true ORDER BY f.created_at DESC LIMIT $2
    `,[userId,max]).then(r=>r.rows),
    can('products.view') ? query(`
      SELECT id,product_id,barcode FROM product_barcodes ORDER BY product_id,barcode LIMIT $1
    `,[max]).then(r=>r.rows) : [],
    (can('settings.view')||can('settings.manage')) ? getSettings() : null,
    query(`
      SELECT EXISTS(
        SELECT 1 FROM audit_logs
        WHERE entity_type IN (
          'return','customer_payment','payment','expense','cash_movement','cash_session',
          'supplier','supplier_debt','supplier_payment','category','unit','favorite',
          'inventory_adjustment','sale_revision','product_barcode'
        )
          AND created_at>$1 AND created_at<=$2
        UNION ALL
        SELECT 1 FROM payments WHERE created_at>$1 AND created_at<=$2
        UNION ALL
        SELECT 1 FROM returns WHERE created_at>$1 AND created_at<=$2
        UNION ALL
        SELECT 1 FROM customer_payments WHERE created_at>$1 AND created_at<=$2
        UNION ALL
        SELECT 1 FROM stock_movements WHERE created_at>$1 AND created_at<=$2
        UNION ALL
        SELECT 1 FROM cash_movements WHERE created_at>$1 AND created_at<=$2
        UNION ALL
        SELECT 1 FROM cash_sessions WHERE opened_at>$1 AND opened_at<=$2
        UNION ALL
        SELECT 1 FROM suppliers WHERE updated_at>$1 AND updated_at<=$2
        UNION ALL
        SELECT 1 FROM cash_sessions WHERE closed_at>$1 AND closed_at<=$2
        UNION ALL
        SELECT 1 FROM supplier_debts WHERE created_at>$1 AND created_at<=$2
        UNION ALL
        SELECT 1 FROM supplier_payments WHERE created_at>$1 AND created_at<=$2
        UNION ALL
        SELECT 1 FROM sale_revisions WHERE changed_at>$1 AND changed_at<=$2
      ) AS changed
    `,[cursor,to]).then(r=>Boolean(r.rows[0]?.changed)),
  ]);

  const truncated = [products,customers,expenses,sales,categories,units,favorites,productBarcodes].some(rows => Array.isArray(rows) && rows.length >= max);
  const debtorsChanged=Boolean(sales.length||ledgerChange);
  const debtors=debtorsChanged && can('reports.view') ? await listDebtors() : null;

  // These supplementary ledgers do not yet expose complete row-level
  // tombstones in this timestamp protocol. Fall back only when one of them
  // actually changed; unchanged polling requests remain incremental.
  const fullSyncRequired=truncated||ledgerChange;
  return {mode:'incremental',fullSyncRequired,serverTime:new Date(to).toISOString(),since:cursor,products,customers,sales,expenses,categories,units,favorites,productBarcodes,settings,debtors,debtorsChanged};
}
