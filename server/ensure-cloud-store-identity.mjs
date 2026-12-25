import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import pg from 'pg';
import 'dotenv/config';

const { Client } = pg;
const migrationDir = fileURLToPath(new URL('../database/migrations/', import.meta.url));
const projectRoot = fileURLToPath(new URL('../', import.meta.url));
const initialMigrationRunner = fileURLToPath(new URL('./migrate.mjs', import.meta.url));
const requiredMigrations = [
  '038_sync_outbox.sql',
  '039_multi_device_push_tokens.sql',
  '040_sync_inbox.sql',
  '041_mobile_bootstrap_write_barrier.sql',
  '042_sync_outbox_relay_sequence.sql',
  '043_cloud_store_identity.sql',
  '044_return_settlement_split.sql',
  '045_preserve_existing_cloud_store_binding.sql',
  '046_temporary_password_reset.sql'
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

async function readDatabaseState() {
  const result = await client.query(`
    SELECT current_schema() AS current_schema,
           to_regclass('public.schema_migrations') IS NOT NULL AS has_migrations,
           to_regclass('public.users') IS NOT NULL AS has_users,
           to_regclass('public.returns') IS NOT NULL AS has_returns,
           (SELECT count(*)::int FROM pg_tables WHERE schemaname='public') AS public_table_count
  `);
  return result.rows[0];
}

await client.connect();
try {
  let state = await readDatabaseState();

  // A genuinely empty database is the only state in which the complete
  // historical schema may be initialized automatically. Existing or
  // partially initialized databases must never be replayed as fresh installs.
  if (!state.has_migrations && Number(state.public_table_count) === 0) {
    console.log('Empty PostgreSQL database detected; applying the complete initial schema once...');
    try {
      const output = execFileSync(process.execPath, [initialMigrationRunner], {
        cwd: projectRoot,
        env: process.env,
        encoding: 'utf8',
        timeout: 180000,
        windowsHide: true
      });
      if (output?.trim()) console.log(output.trim());
    } catch (error) {
      const detail = [error?.message, error?.stdout, error?.stderr].filter(Boolean).join('\n').slice(0, 6000);
      throw new Error('تعذر إنشاء مخطط قاعدة البيانات الجديدة. لم يتم تشغيل API. ' + detail, { cause: error });
    }
    state = await readDatabaseState();
  }

  if (state.current_schema !== 'public' || !state.has_migrations || !state.has_users || !state.has_returns) {
    throw new Error('قاعدة البيانات ليست فارغة بالكامل ولا تطابق بنية PayZina المتوقعة؛ أوقف التحديث دون تغيير.');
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
      ) AS has_return_settlement,
      EXISTS (
        SELECT 1 FROM information_schema.columns
         WHERE table_schema='public' AND table_name='users' AND column_name='must_change_password'
      ) AS has_temporary_password_flag,
      EXISTS (
        SELECT 1 FROM information_schema.columns
         WHERE table_schema='public' AND table_name='users' AND column_name='temporary_password_expires_at'
      ) AS has_temporary_password_expiry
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

  console.log('Forward database migrations 038-046 completed and validated.');
} finally {
  await client.end();
}
