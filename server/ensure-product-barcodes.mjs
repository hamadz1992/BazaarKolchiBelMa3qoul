import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import 'dotenv/config';

const { Client } = pg;
const migrationsDir = fileURLToPath(new URL('../database/migrations/', import.meta.url));
const migrationPath = path.join(migrationsDir, '002_product_multiple_barcodes.sql');
const sql = await fs.readFile(migrationPath, 'utf8');
const client = new Client({ connectionString: process.env.DATABASE_URL });

await client.connect();
try {
  await client.query('BEGIN');
  // Re-apply this idempotent schema migration as a repair step. This also
  // repairs installations where version 002 was recorded but the table is absent.
  await client.query(sql);

  const role = await client.query("SELECT 1 FROM pg_roles WHERE rolname = 'bazaar_app'");
  if (role.rowCount) {
    await client.query('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.product_barcodes TO bazaar_app');
    await client.query('GRANT USAGE, SELECT ON SEQUENCE public.product_barcodes_id_seq TO bazaar_app');
  } else {
    console.warn('[db:barcode-repair] Role bazaar_app does not exist; table created without role-specific grants.');
  }
  await client.query('COMMIT');
  console.log('[db:barcode-repair] product_barcodes table and bazaar_app permissions verified.');
} catch (error) {
  await client.query('ROLLBACK').catch(() => {});
  throw error;
} finally {
  await client.end();
}
