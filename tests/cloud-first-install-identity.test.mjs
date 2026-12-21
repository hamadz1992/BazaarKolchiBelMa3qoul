import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const identityRunner = fs.readFileSync(path.join(root, 'server', 'ensure-cloud-store-identity.mjs'), 'utf8');
const identityMigration = fs.readFileSync(path.join(root, 'database', 'migrations', '045_preserve_existing_cloud_store_binding.sql'), 'utf8');

test('a completely empty database receives the full schema before forward cloud migrations', () => {
  assert.match(identityRunner, /!state\.has_migrations\s*&&\s*Number\(state\.public_table_count\)\s*===\s*0/);
  assert.match(identityRunner, /initialMigrationRunner/);
  assert.match(identityRunner, /execFileSync\(process\.execPath, \[initialMigrationRunner\]/);
  assert.match(identityRunner, /state = await readDatabaseState\(\)/);
});

test('a partially initialized or existing database is never treated as a fresh install', () => {
  assert.match(identityRunner, /!state\.has_migrations\s*&&\s*Number\(state\.public_table_count\)\s*===\s*0/);
  assert.match(identityRunner, /قاعدة البيانات ليست فارغة بالكامل/);
  assert.match(identityRunner, /has_users \|\| !state\.has_returns/);
});

test('the forward migration preserves the existing local sync store UUID', () => {
  assert.match(identityMigration, /FROM store_sync_identity ssi/);
  assert.match(identityMigration, /ssi\.store_id/);
  assert.match(identityMigration, /owner_user_id/);
  assert.match(identityMigration, /registration_state <> 'registered'/);
  assert.match(identityMigration, /COALESCE\(cloud_store_identity\.store_id, EXCLUDED\.store_id\)/);
});

test('the cloud identity forward runner includes migration 045', () => {
  assert.match(identityRunner, /045_preserve_existing_cloud_store_binding\.sql/);
  assert.match(identityRunner, /Forward database migrations 038-045 completed/);
});
