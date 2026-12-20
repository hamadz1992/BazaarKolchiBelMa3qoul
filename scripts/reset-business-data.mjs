// Deletes business data (customers, suppliers, products, sales, invoices, debts, expenses, stock)
// and KEEPS the store, users, roles, permissions, settings and cloud identity.
//
// Safety:
//   - Refuses to run without --confirm.
//   - Makes a full backup file first with pg_dump; if the backup fails, nothing is deleted.
//   - All deletes run in one transaction; any error rolls everything back.
//
// Usage (from the project folder, DATABASE_URL set in .env or the shell):
//   node scripts/reset-business-data.mjs --confirm
//   node scripts/reset-business-data.mjs --confirm --skip-backup   (no pg_dump; test data only)
//
// Before running: stop cloud sync on this PC, so an empty state is not pushed to the phone.
import 'dotenv/config';
import pg from 'pg';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

if (!process.argv.includes('--confirm')) {
  console.log('Refusing to run without --confirm.');
  process.exit(1);
}
const url = process.env.DATABASE_URL;
if (!url) {
  console.log('DATABASE_URL is not set.');
  process.exit(1);
}

// Child tables first, so foreign keys never block the deletes.
const DELETE_ORDER = [
  'sale_revisions', 'return_items', 'returns', 'customer_payment_allocations', 'customer_payments',
  'payments', 'sale_items', 'sales', 'stock_movements', 'product_barcodes', 'favorite_products',
  'supplier_payments', 'supplier_debts', 'suppliers', 'expenses', 'products', 'customers'
];

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const backupDir = path.resolve('backups');
fs.mkdirSync(backupDir, { recursive: true });
const backupFile = path.join(backupDir, `before-reset-${stamp}.dump`);

if (process.argv.includes('--skip-backup')) {
  console.log('Skipping pg_dump backup (--skip-backup given). Data will be deleted without a database dump.');
} else {
  try {
    execFileSync('pg_dump', ['--format=custom', '--file', backupFile, url], { stdio: 'inherit' });
    if (!fs.existsSync(backupFile) || fs.statSync(backupFile).size === 0) throw new Error('empty backup');
  } catch (error) {
    console.error('Backup failed. Nothing was deleted.', error.message);
    process.exit(1);
  }
  console.log('Backup saved:', backupFile);
}

const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  await client.query('BEGIN');
  const counts = {};
  for (const table of DELETE_ORDER) {
    const result = await client.query(`DELETE FROM ${table}`);
    counts[table] = result.rowCount;
  }
  await client.query('COMMIT');
  console.log('Deleted:', counts);
} catch (error) {
  await client.query('ROLLBACK');
  console.error('Failed, everything was rolled back:', error.message);
  process.exitCode = 1;
} finally {
  await client.end();
}
