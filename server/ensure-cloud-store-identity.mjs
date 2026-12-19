import fs from 'node:fs/promises';
import pg from 'pg';
import 'dotenv/config';

const { Client } = pg;
const migrationUrl = new URL('../database/migrations/043_cloud_store_identity.sql', import.meta.url);
const migrationSql = (await fs.readFile(migrationUrl, 'utf8'))
  .replace(/^\s*BEGIN\s*;\s*/i, '')
  .replace(/\s*COMMIT\s*;\s*$/i, '');

if (!process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL غير مضبوط؛ تعذر تطبيق ترحيل هوية تثبيت السحابة.');
}

const client = new Client({
  connectionString: process.env.DATABASE_URL,
  ...(String(process.env.DB_SSL || '').toLowerCase() === 'true'
    ? { ssl: { rejectUnauthorized: true } }
    : {}),
  connectionTimeoutMillis: 10000,
  statement_timeout: 30000,
  query_timeout: 35000
});

await client.connect();
try {
  const context = await client.query(`
    SELECT current_database() AS database_name,
           current_schema() AS current_schema,
           to_regclass('public.schema_migrations') IS NOT NULL AS has_migrations,
           to_regclass('public.users') IS NOT NULL AS has_users,
           to_regclass('public.cloud_store_identity') IS NOT NULL AS has_identity
  `);

  const state = context.rows[0];
  if (state.current_schema !== 'public' || !state.has_migrations || !state.has_users) {
    throw new Error('قاعدة البيانات المحلية لا تطابق المتطلبات المتوقعة؛ أوقف الترحيل دون تغيير.');
  }

  const recorded = await client.query(
    "SELECT 1 FROM public.schema_migrations WHERE version = '043' LIMIT 1"
  );

  if (recorded.rowCount && !state.has_identity) {
    throw new Error('Migration 043 مسجل لكن جدول cloud_store_identity غير موجود؛ يلزم فحص يدوي.');
  }

  const existingIdentity = state.has_identity
    ? await client.query(
        'SELECT installation_id FROM public.cloud_store_identity WHERE singleton = TRUE LIMIT 1'
      )
    : { rows: [] };

  if (recorded.rowCount && existingIdentity.rows[0]?.installation_id) {
    console.log('Cloud installation identity 043 is already ready.');
  } else {
    await client.query('BEGIN');
    try {
      // Idempotent migration 043 only. Other pending migrations are intentionally untouched.
      await client.query(migrationSql);
      await client.query(
        "INSERT INTO public.schema_migrations(version) VALUES ('043') ON CONFLICT (version) DO NOTHING"
      );
      const identity = await client.query(
        'SELECT installation_id FROM public.cloud_store_identity WHERE singleton = TRUE LIMIT 1'
      );
      if (!identity.rows[0]?.installation_id) {
        throw new Error('لم يتم إنشاء سجل هوية التثبيت بعد تطبيق Migration 043.');
      }
      await client.query('COMMIT');
      console.log('Cloud installation identity migration 043 applied successfully.');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    }
  }
} finally {
  await client.end();
}
