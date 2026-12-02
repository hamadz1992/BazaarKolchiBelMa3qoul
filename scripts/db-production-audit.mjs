import 'dotenv/config';
import pg from 'pg';

const url = process.env.DATABASE_URL || '';
if (!url) {
  console.error('[db:audit] DATABASE_URL is missing.');
  process.exit(2);
}

const pool = new pg.Pool({ connectionString: url, max: 1, connectionTimeoutMillis: 5000 });
const failures = [];
const warnings = [];

const q = async (sql, params = []) => (await pool.query(sql, params)).rows;
const check = (name, rows, predicate, level = 'FAIL') => {
  const bad = rows.filter(predicate);
  if (bad.length) (level === 'WARN' ? warnings : failures).push({ name, rows: bad });
  return bad;
};

try {
  const [{ database, user, server_time }] = await q(`SELECT current_database() AS database, current_user AS user, now() AS server_time`);
  console.log(`[db:audit] Connected: ${database} as ${user} at ${server_time}`);
  console.log('[db:audit] READ-ONLY audit: no INSERT/UPDATE/DELETE/DDL is executed.');

  const requiredTables = ['products','customers','sales','sale_items','payments','stock_movements','returns','return_items','expenses','customer_payments','customer_payment_allocations','sale_revisions','audit_logs'];
  const tableRows = await q(`SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_name = ANY($1)`, [requiredTables]);
  const present = new Set(tableRows.map(r => r.table_name));
  for (const t of requiredTables) if (!present.has(t)) failures.push({ name: `required table: ${t}`, rows: [] });

  const counts = [];
  for (const tableName of requiredTables) {
    if (!present.has(tableName)) continue;
    const [{ row_count }] = await q(`SELECT count(*)::bigint AS row_count FROM public.${tableName}`);
    counts.push({ table_name: tableName, row_count });
  }
  console.log('[db:audit] Row counts:');
  for (const r of counts) console.log(`  ${r.table_name}: ${r.row_count}`);

  check('negative product stock', await q(`SELECT id, name, current_stock FROM products WHERE current_stock < 0`), () => true);
  check('negative product prices', await q(`SELECT id, name, purchase_price, sale_price FROM products WHERE purchase_price < 0 OR sale_price < 0`), () => true);
  check('invalid sales totals', await q(`SELECT id, invoice_number, subtotal, discount, total FROM sales WHERE subtotal < 0 OR discount < 0 OR discount > subtotal OR total < 0 OR total <> subtotal - discount`), () => true);
  check('negative sale payments/change', await q(`SELECT id, invoice_number, paid, change_amount FROM sales WHERE paid < 0 OR change_amount < 0`), () => true);
  check('invalid sale items', await q(`SELECT id, sale_id, quantity, unit_price, purchase_price, line_total FROM sale_items WHERE quantity <= 0 OR unit_price < 0 OR purchase_price < 0 OR line_total < 0`), () => true);
  check('invalid returns', await q(`SELECT id, sale_id, total FROM returns WHERE total < 0`), () => true);
  check('invalid return items', await q(`SELECT id, return_id, sale_item_id, quantity, unit_price, line_total FROM return_items WHERE quantity <= 0 OR unit_price < 0 OR line_total < 0`), () => true);
  check('invalid customer payments', await q(`SELECT id, customer_id, amount FROM customer_payments WHERE amount <= 0`), () => true);
  check('duplicate source-sale generated payments', await q(`SELECT source_sale_id, count(*) AS copies FROM customer_payments WHERE source_sale_id IS NOT NULL GROUP BY source_sale_id HAVING count(*) > 1`), () => true);
  check('orphan sale items', await q(`SELECT si.id, si.sale_id FROM sale_items si LEFT JOIN sales s ON s.id=si.sale_id WHERE s.id IS NULL`), () => true);
  check('orphan return items', await q(`SELECT ri.id, ri.return_id FROM return_items ri LEFT JOIN returns r ON r.id=ri.return_id WHERE r.id IS NULL`), () => true);
  check('orphan payment allocations', await q(`SELECT cpa.id, cpa.customer_payment_id, cpa.sale_id FROM customer_payment_allocations cpa LEFT JOIN customer_payments cp ON cp.id=cpa.customer_payment_id LEFT JOIN sales s ON s.id=cpa.sale_id WHERE cp.id IS NULL OR s.id IS NULL`), () => true);
  check('allocation exceeds payment', await q(`SELECT cp.id, cp.amount, COALESCE(sum(cpa.amount),0) allocated FROM customer_payments cp LEFT JOIN customer_payment_allocations cpa ON cpa.customer_payment_id=cp.id GROUP BY cp.id,cp.amount HAVING COALESCE(sum(cpa.amount),0) > cp.amount`), () => true);
  check('negative/invalid stock movements', await q(`SELECT id, product_id, quantity FROM stock_movements WHERE quantity = 0`), () => true);
  check('cancelled sales with cancellation metadata missing', await q(`SELECT id, invoice_number FROM sales WHERE status='cancelled' AND cancelled_at IS NULL`), () => true, 'WARN');
  check('active expenses with cancelled_at', await q(`SELECT id FROM expenses WHERE status='active' AND cancelled_at IS NOT NULL`), () => true, 'WARN');

  const expectedIndexes = [
    ['products','idx_products_updated_at_id'],
    ['customers','idx_customers_updated_at_id'],
    ['audit_logs','idx_audit_logs_request_id'],
  ];
  const idxRows = await q(`SELECT tablename, indexname FROM pg_indexes WHERE schemaname='public'`);
  const idxSet = new Set(idxRows.map(r => `${r.tablename}.${r.indexname}`));
  for (const [table, index] of expectedIndexes) {
    if (!idxSet.has(`${table}.${index}`)) warnings.push({ name: `expected index missing: ${table}.${index}`, rows: [] });
  }

  console.log(`\n[db:audit] FAIL: ${failures.length} | WARN: ${warnings.length}`);
  for (const item of failures) console.log(`FAIL: ${item.name}${item.rows.length ? ` (${item.rows.length} rows)` : ''}`);
  for (const item of warnings) console.log(`WARN: ${item.name}${item.rows.length ? ` (${item.rows.length} rows)` : ''}`);

  if (failures.length) process.exitCode = 1;
  else console.log('[db:audit] PASS: no critical data-integrity violations found.');
} catch (error) {
  console.error('[db:audit] Audit failed:', error.message);
  process.exitCode = 1;
} finally {
  await pool.end().catch(() => {});
}
