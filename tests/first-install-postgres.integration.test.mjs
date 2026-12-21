import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import pg from 'pg';

const { Client } = pg;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const runner = path.join(root, 'server', 'ensure-cloud-store-identity.mjs');
const databaseUrl = process.env.DATABASE_URL;
const partialDatabaseUrl = process.env.PARTIAL_TEST_DATABASE_URL;

function runIdentityRunner(url) {
  return execFileSync(process.execPath, [runner], {
    cwd: root,
    env: { ...process.env, DATABASE_URL: url },
    encoding: 'utf8',
    timeout: 240000,
    windowsHide: true
  });
}

test('fresh install initializes schema, legacy identity is preserved, and partial databases are left untouched', async () => {
  assert.ok(databaseUrl, 'DATABASE_URL is required');
  assert.ok(partialDatabaseUrl, 'PARTIAL_TEST_DATABASE_URL is required');

  const fresh = new Client({ connectionString: databaseUrl });
  const partial = new Client({ connectionString: partialDatabaseUrl });
  await fresh.connect();
  await partial.connect();

  try {
    const empty = await fresh.query(`
      SELECT COUNT(*)::int AS count
      FROM pg_tables
      WHERE schemaname='public'
    `);
    assert.equal(empty.rows[0].count, 0);

    runIdentityRunner(databaseUrl);

    const initialized = await fresh.query(`
      SELECT
        to_regclass('public.users') IS NOT NULL AS has_users,
        to_regclass('public.returns') IS NOT NULL AS has_returns,
        to_regclass('public.store_sync_identity') IS NOT NULL AS has_sync_identity,
        to_regclass('public.cloud_store_identity') IS NOT NULL AS has_cloud_identity,
        (SELECT COUNT(*)::int FROM schema_migrations WHERE version='045') AS has_045
    `);
    assert.deepEqual(initialized.rows[0], {
      has_users: true,
      has_returns: true,
      has_sync_identity: true,
      has_cloud_identity: true,
      has_045: 1
    });

    const legacyStoreId = randomUUID();
    await fresh.query(
      'UPDATE store_sync_identity SET store_id=$1 WHERE singleton=TRUE',
      [legacyStoreId]
    );
    await fresh.query(`
      INSERT INTO store_settings(
        id,store_name,phone,address,currency,opening_hours,is_open,
        stagnant_days,stagnant_min_profit_percent,stagnant_discount_first,
        stagnant_discount_second,stagnant_discount_third,invoice_footer,updated_at
      ) VALUES(1,$1,NULL,NULL,'DZD',NULL,TRUE,30,5,10,15,20,NULL,now())
      ON CONFLICT(id) DO UPDATE SET store_name=EXCLUDED.store_name,updated_at=now()
    `, ['Integration Store']);
    const before = (await fresh.query(
      'SELECT installation_id FROM cloud_store_identity WHERE singleton=TRUE'
    )).rows[0];
    await fresh.query(`
      UPDATE cloud_store_identity
         SET store_key=NULL, store_name=NULL, store_id=NULL, owner_user_id=NULL,
             registration_state='unregistered', registered_at=NULL
       WHERE singleton=TRUE
    `);
    await fresh.query("DELETE FROM schema_migrations WHERE version='045'");

    runIdentityRunner(databaseUrl);

    const restored = (await fresh.query(`
      SELECT i.installation_id, i.store_key, i.store_name, i.store_id,
             i.registration_state, s.store_id AS sync_store_id
        FROM cloud_store_identity i
        CROSS JOIN store_sync_identity s
       WHERE i.singleton=TRUE AND s.singleton=TRUE
    `)).rows[0];
    assert.equal(String(restored.installation_id), String(before.installation_id));
    assert.equal(restored.store_key, 'integration store');
    assert.equal(restored.store_name, 'Integration Store');
    assert.equal(String(restored.store_id), legacyStoreId);
    assert.equal(String(restored.sync_store_id), legacyStoreId);
    assert.equal(restored.registration_state, 'unregistered');

    await partial.query('CREATE TABLE public.installation_sentinel(id integer PRIMARY KEY)');
    let partialError;
    try {
      runIdentityRunner(partialDatabaseUrl);
    } catch (error) {
      partialError = error;
    }
    assert.ok(partialError, 'partially initialized databases must be rejected');
    assert.match(String(partialError.stderr || partialError.message), /قاعدة البيانات ليست فارغة بالكامل/);
    const untouched = await partial.query(`
      SELECT
        to_regclass('public.installation_sentinel') IS NOT NULL AS sentinel_exists,
        to_regclass('public.schema_migrations') IS NOT NULL AS migrations_created,
        (SELECT COUNT(*)::int FROM pg_tables WHERE schemaname='public') AS table_count
    `);
    assert.equal(untouched.rows[0].sentinel_exists, true);
    assert.equal(untouched.rows[0].migrations_created, false);
    assert.equal(untouched.rows[0].table_count, 1);
  } finally {
    await fresh.end();
    await partial.end();
  }
});
