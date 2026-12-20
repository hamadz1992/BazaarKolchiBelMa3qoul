// Adds clearly marked demo rows (name or note starts with "payzina") to products,
// customers and expenses, so they are easy to spot and remove later.
//
// Usage (from the project folder, with DATABASE_URL set in .env or the shell):
//   node scripts/seed-payzina-demo.mjs --confirm          add demo rows
//   node scripts/seed-payzina-demo.mjs --remove --confirm remove every demo row
//
// It writes only to products, customers and expenses. It does not touch sales,
// stock movements or the sync tables. Note: the desktop may include these rows
// in its next cloud snapshot, so remove them before relying on cloud data.
import 'dotenv/config';
import pg from 'pg';

const MARK = 'payzina';
const args = new Set(process.argv.slice(2));
const remove = args.has('--remove');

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
  if (remove) {
    const p = await client.query(`DELETE FROM products WHERE name LIKE $1`, [`${MARK}%`]);
    const c = await client.query(`DELETE FROM customers WHERE name LIKE $1`, [`${MARK}%`]);
    const e = await client.query(`DELETE FROM expenses WHERE note LIKE $1`, [`${MARK}%`]);
    console.log(`Removed: products=${p.rowCount}, customers=${c.rowCount}, expenses=${e.rowCount}`);
  } else {
    for (let i = 1; i <= 10; i += 1) {
      const price = 50 + i * 25;
      await client.query(
        `INSERT INTO products (name, purchase_price, sale_price, current_stock, minimum_stock, active)
         VALUES ($1, $2, $3, $4, $5, TRUE)`,
        [`${MARK} منتج ${i}`, price * 0.7, price, 20 + i, 5]
      );
    }
    for (let i = 1; i <= 5; i += 1) {
      await client.query(
        `INSERT INTO customers (name, phone, note, active) VALUES ($1, $2, $3, TRUE)`,
        [`${MARK} عميل ${i}`, `0550000${String(i).padStart(3, '0')}`, `${MARK} تجريبي`]
      );
    }
    for (let i = 1; i <= 5; i += 1) {
      await client.query(
        `INSERT INTO expenses (amount, category, note) VALUES ($1, $2, $3)`,
        [1000 * i, 'تجريبي', `${MARK} مصروف ${i}`]
      );
    }
    console.log('Added: 10 products, 5 customers, 5 expenses (all marked "payzina").');
  }
  await client.query('COMMIT');
} catch (error) {
  await client.query('ROLLBACK');
  console.error('Failed, nothing was changed:', error.message);
  process.exitCode = 1;
} finally {
  await client.end();
}
