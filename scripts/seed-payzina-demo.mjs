// Adds clearly marked demo data. Every demo row is marked with the word "payzina"
// (in its name, note or invoice number) so it can be removed with --remove.
//
// Usage (from the project folder, DATABASE_URL in .env or the shell):
//   node scripts/seed-payzina-demo.mjs --confirm            add demo data
//   node scripts/seed-payzina-demo.mjs --remove --confirm   remove all demo data
//
// Adds: products, customers, suppliers, expenses, sales (invoices with payments),
// customer debts (unpaid part of an invoice) and supplier debts.
// Product stock is not changed. Run it after the reset, so demo products exist first.
// The desktop may include these rows in its next cloud snapshot: remove them before relying on cloud data.
import 'dotenv/config';
import pg from 'pg';

const MARK = 'payzina';
const args = new Set(process.argv.slice(2));

if (!args.has('--confirm')) {
  console.log('Refusing to run without --confirm.');
  process.exit(1);
}
if (!process.env.DATABASE_URL) {
  console.log('DATABASE_URL is not set.');
  process.exit(1);
}

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
try {
  await client.query('BEGIN');
  if (args.has('--remove')) {
    const demoSales = `SELECT id FROM sales WHERE invoice_number LIKE $1`;
    const pm = await client.query(`DELETE FROM payments WHERE sale_id IN (${demoSales})`, [`${MARK}%`]);
    const si = await client.query(`DELETE FROM sale_items WHERE sale_id IN (${demoSales})`, [`${MARK}%`]);
    const s = await client.query(`DELETE FROM sales WHERE invoice_number LIKE $1`, [`${MARK}%`]);
    const sd = await client.query(`DELETE FROM supplier_debts WHERE note LIKE $1`, [`${MARK}%`]);
    const sp = await client.query(`DELETE FROM suppliers WHERE name LIKE $1`, [`${MARK}%`]);
    const p = await client.query(`DELETE FROM products WHERE name LIKE $1`, [`${MARK}%`]);
    const c = await client.query(`DELETE FROM customers WHERE name LIKE $1`, [`${MARK}%`]);
    const e = await client.query(`DELETE FROM expenses WHERE note LIKE $1`, [`${MARK}%`]);
    console.log(`Removed: sales=${s.rowCount} (items=${si.rowCount}, payments=${pm.rowCount}), supplier_debts=${sd.rowCount}, suppliers=${sp.rowCount}, products=${p.rowCount}, customers=${c.rowCount}, expenses=${e.rowCount}`);
  } else {
    // Products, customers, expenses
    const products = [];
    for (let i = 1; i <= 10; i += 1) {
      const price = 50 + i * 25;
      const r = await client.query(
        `INSERT INTO products (name, purchase_price, sale_price, current_stock, minimum_stock, active)
         VALUES ($1, $2, $3, $4, $5, TRUE) RETURNING id, name, sale_price`,
        [`${MARK} منتج ${i}`, price * 0.7, price, 20 + i, 5]
      );
      products.push(r.rows[0]);
    }
    const customers = [];
    for (let i = 1; i <= 5; i += 1) {
      const r = await client.query(
        `INSERT INTO customers (name, phone, note, active) VALUES ($1, $2, $3, TRUE) RETURNING id`,
        [`${MARK} عميل ${i}`, `0550000${String(i).padStart(3, '0')}`, `${MARK} تجريبي`]
      );
      customers.push(r.rows[0]);
    }
    for (let i = 1; i <= 5; i += 1) {
      await client.query(`INSERT INTO expenses (amount, category, note) VALUES ($1, $2, $3)`, [1000 * i, 'تجريبي', `${MARK} مصروف ${i}`]);
    }
    // Suppliers and supplier debts
    const suppliers = [];
    for (let i = 1; i <= 3; i += 1) {
      const r = await client.query(
        `INSERT INTO suppliers (name, phone, active) VALUES ($1, $2, TRUE) RETURNING id`,
        [`${MARK} مورد ${i}`, `0660000${String(i).padStart(3, '0')}`]
      );
      suppliers.push(r.rows[0]);
    }
    for (let i = 0; i < suppliers.length; i += 1) {
      await client.query(
        `INSERT INTO supplier_debts (supplier_id, amount, note, status) VALUES ($1, $2, $3, 'active')`,
        [suppliers[i].id, 5000 * (i + 1), `${MARK} دين مورد`]
      );
    }
    // Invoices: each has 1-3 products; some are partly unpaid (customer debt)
    const stamp = Date.now().toString(36);
    for (let n = 1; n <= 8; n += 1) {
      const customer = customers[n % customers.length];
      const itemCount = 1 + (n % 3);
      let subtotal = 0;
      const lines = [];
      for (let k = 0; k < itemCount; k += 1) {
        const product = products[(n + k) % products.length];
        const qty = 1 + ((n + k) % 3);
        const lineTotal = Number(product.sale_price) * qty;
        subtotal += lineTotal;
        lines.push({ product, qty, lineTotal });
      }
      const total = subtotal;
      const paid = n % 2 === 0 ? total : Math.round(total / 2);
      const invoiceNumber = `${MARK}-${stamp}-${n}`;
      const sale = await client.query(
        `INSERT INTO sales (invoice_number, customer_id, payment_method, subtotal, discount, total, paid, change_amount, status)
         VALUES ($1, $2, 'cash', $3, 0, $3, $4, 0, 'completed') RETURNING id`,
        [invoiceNumber, customer.id, total, paid]
      );
      for (const line of lines) {
        await client.query(
          `INSERT INTO sale_items (sale_id, product_id, product_name, unit_price, purchase_price, quantity, line_total, item_type)
           VALUES ($1, $2, $3, $4, $5, $6, $7, 'product')`,
          [sale.rows[0].id, line.product.id, line.product.name, line.product.sale_price, Number(line.product.sale_price) * 0.7, line.qty, line.lineTotal]
        );
      }
      if (paid > 0) {
        await client.query(`INSERT INTO payments (sale_id, method, amount) VALUES ($1, 'cash', $2)`, [sale.rows[0].id, paid]);
      }
    }
    console.log(`Added: ${products.length} products, ${customers.length} customers, ${suppliers.length} suppliers, 5 expenses, 8 invoices (some with unpaid debt), ${suppliers.length} supplier debts. All marked "${MARK}".`);
  }
  await client.query('COMMIT');
} catch (error) {
  await client.query('ROLLBACK');
  console.error('Failed, nothing was changed:', error.message);
  process.exitCode = 1;
} finally {
  await client.end();
}
