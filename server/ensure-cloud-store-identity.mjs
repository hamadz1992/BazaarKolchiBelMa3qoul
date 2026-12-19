import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import 'dotenv/config';

const { Client } = pg;
const migrationDir = fileURLToPath(new URL('../database/migrations/', import.meta.url));
const requiredMigrations = [
  '038_sync_outbox.sql',
  '039_multi_device_push_tokens.sql',
  '040_sync_inbox.sql',
  '041_mobile_bootstrap_write_barrier.sql',
  '042_sync_outbox_relay_sequence.sql',
  '043_cloud_store_identity.sql',
  '044_return_settlement_split.sql'
];

if (!process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL غير مضبوط؛ تعذر إكمال تحديث قاعدة البيانات المحلية.');
}

const client = new Client({
  connectionString: process.env.DATABASE_URL,
  ...(String(process.env.DB_SSL || '').toLowerCase() === 'true'
    ? { ssl: { rejectUnauthorized: true } }
    : {}),
  connectionTimeoutMillis: 10000,
  statement_timeout: 120000,
  query_timeout: 125000
});

function stripTransaction(sql) {
  return sql
    .replace(/^\s*BEGIN\s*;\s*/i, '')
    .replace(/\s*COMMIT\s*;\s*$/i, '');
}

await client.connect();
try {
  const context = await client.query(`
    SELECT current_schema() AS current_schema,
           to_regclass('public.schema_migrations') IS NOT NULL AS has_migrations,
           to_regclass('public.users') IS NOT NULL AS has_users,
           to_regclass('public.returns') IS NOT NULL AS has_returns
  `);
  const state = context.rows[0];
  if (state.current_schema !== 'public' || !state.has_migrations || !state.has_users || !state.has_returns) {
    throw new Error('قاعدة البيانات لا تطابق بنية Bazaar المتوقعة؛ أوقف التحديث دون تغيير.');
  }

  const versionColumn = await client.query(`
    SELECT 1
      FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = 'schema_migrations'
       AND column_name = 'version'
  `);
  if (!versionColumn.rowCount) {
    throw new Error('جدول schema_migrations لا يحتوي عمود version المتوقع؛ أوقف التحديث دون تغيير.');
  }

  const appliedResult = await client.query('SELECT version FROM public.schema_migrations');
  const applied = new Set(appliedResult.rows.map(row => String(row.version)));

  // Versions 034-037 are deliberately retired historical numbers. Their
  // forward replacements are 038-042; never recreate or replay the retired files.
  for (const name of requiredMigrations) {
    const version = name.slice(0, 3);
    if (applied.has(version)) {
      console.log(`Migration ${version} already recorded; skipping.`);
      continue;
    }

    const sql = stripTransaction(await fs.readFile(path.join(migrationDir, name), 'utf8'));
    console.log(`Applying ${name}...`);
    await client.query('BEGIN');
    try {
      await client.query(sql);
      await client.query(
        'INSERT INTO public.schema_migrations(version) VALUES ($1)',
        [version]
      );
      await client.query('COMMIT');
      applied.add(version);
    } catch (error) {
      await client.query('ROLLBACK');
      throw new Error(`Migration ${name} failed and was rolled back: ${error.message}`, { cause: error });
    }
  }

  const validation = await client.query(`
    SELECT
      to_regclass('public.store_sync_identity') IS NOT NULL AS has_store_sync_identity,
      to_regclass('public.sync_outbox') IS NOT NULL AS has_sync_outbox,
      to_regclass('public.sync_inbox') IS NOT NULL AS has_sync_inbox,
      to_regclass('public.sync_relay_cursors') IS NOT NULL AS has_sync_relay_cursors,
      to_regclass('public.cloud_store_identity') IS NOT NULL AS has_cloud_store_identity,
      EXISTS (
        SELECT 1 FROM information_schema.columns
         WHERE table_schema='public' AND table_name='sync_outbox' AND column_name='relay_sequence'
      ) AS has_relay_sequence,
      EXISTS (
        SELECT 1 FROM information_schema.columns
         WHERE table_schema='public' AND table_name='returns' AND column_name='debt_reduction'
      ) AS has_return_settlement
  `);
  const ready = validation.rows[0];
  if (Object.values(ready).some(value => value !== true)) {
    throw new Error('انتهى تسلسل الترحيلات لكن فشل فحص اكتمال الجداول والأعمدة المطلوبة؛ أوقف تشغيل API.');
  }

  const identity = await client.query(
    'SELECT installation_id FROM public.cloud_store_identity WHERE singleton = TRUE LIMIT 1'
  );
  if (!identity.rows[0]?.installation_id) {
    throw new Error('سجل هوية تثبيت السحابة غير موجود بعد الترحيل.');
  }

  console.log('Forward database migrations 038-044 completed and validated.');
} finally {
  await client.end();
}
