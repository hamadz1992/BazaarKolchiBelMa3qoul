import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const migration = fs.readFileSync(path.join(root, 'supabase', 'migrations', '20261225210000_cloud_accounts_store_scoped_identity.sql'), 'utf8');
const relay = fs.readFileSync(path.join(root, 'supabase', 'functions', 'payzina-sync-relay', 'index.ts'), 'utf8');

test('cloud account primary identity is scoped to store and all child FKs are rebuilt', () => {
  assert.match(migration, /DROP CONSTRAINT IF EXISTS cloud_accounts_pkey/);
  assert.match(migration, /PRIMARY KEY \(store_id, source_user_id\)/);
  for (const constraint of [
    'cloud_sessions_source_user_id_fkey',
    'cloud_mobile_push_tokens_source_user_id_fkey',
    'cloud_sessions_store_account_fkey',
    'cloud_mobile_push_tokens_store_account_fkey',
    'cloud_devices_store_account_fkey',
    'cloud_pairing_codes_account_fkey'
  ]) assert.match(migration, new RegExp('DROP CONSTRAINT IF EXISTS ' + constraint));
  for (const constraint of [
    'cloud_sessions_store_account_fkey',
    'cloud_mobile_push_tokens_store_account_fkey',
    'cloud_devices_store_account_fkey',
    'cloud_pairing_codes_account_fkey'
  ]) assert.match(migration, new RegExp('ADD CONSTRAINT ' + constraint));
  assert.match(migration, /DROP INDEX IF EXISTS public\\.cloud_accounts_store_source_user_unique/);
  assert.doesNotMatch(migration, /\\b(?:UPDATE|DELETE|INSERT)\\s+(?:INTO\\s+)?public\\./i);
});

test('Windows account sync upserts only within the resolved store tenant', () => {
  const sync = relay.match(/async function syncAccounts\\([\\s\\S]*?\\n\\}/)?.[0] || '';
  assert.ok(sync.length > 0, 'syncAccounts handler must exist');
  assert.match(sync, /\\.select\\("source_user_id"\\)\\.eq\\("store_id",store\\.store_id\\)/);
  assert.match(sync, /\\.eq\\("store_id",store\\.store_id\\)\\.in\\("source_user_id",ids\\)/);
  assert.match(sync, /onConflict:"store_id,source_user_id"/);
  assert.doesNotMatch(sync, /identityCollisions|تعارض في معرّف حساب محلي بين متجرين/);
});

test('account deactivation and session revocation remain limited to the resolved store', () => {
  const sync = relay.match(/async function syncAccounts\\([\\s\\S]*?\\n\\}/)?.[0] || '';
  assert.match(sync, /\\.update\\(\\{active:false[\\s\\S]*?\\.eq\\("store_id",store\\.store_id\\)/);
  assert.match(sync, /\\.update\\(\\{revoked_at:[\\s\\S]*?\\.eq\\("store_id",store\\.store_id\\)/);
});
