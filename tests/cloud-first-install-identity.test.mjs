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
  assert.match(identityRunner, /046_temporary_password_reset\.sql/);
  assert.match(identityRunner, /047_temporary_password_state_table\.sql/);
  assert.match(identityRunner, /Forward database migrations 038-047 completed/);
});

const apiServer = fs.readFileSync(path.join(root, 'server', 'index.mjs'), 'utf8');
const appEntry = fs.readFileSync(path.join(root, 'src', 'main.jsx'), 'utf8');
const settingsView = fs.readFileSync(path.join(root, 'src', 'SettingsView.jsx'), 'utf8');

test('first-run setup is shown only to an authenticated unregistered store without a name', () => {
  assert.match(apiServer, /path==='\/api\/setup\/status'/);
  assert.match(apiServer, /await requireAuth\(req\)/);
  assert.match(apiServer, /needsSetup:storeName\.length<2&&row\.registration_state!=='registered'/);
  assert.match(appEntry, /api\('\/setup\/status'\)/);
  assert.match(appEntry, /if\(setup\?\.needsSetup\)setView\('settings'\)/);
});

test('first-run store name is required and saved through the existing settings flow', () => {
  assert.match(settingsView, /firstSetup&&String\(form\.shopName\|\|''\)\.trim\(\)\.length<2/);
  assert.match(settingsView, /إعداد المحل لأول مرة/);
  assert.match(settingsView, /setFirstSetup\(false\)/);
});

const cloudAccountSync = fs.readFileSync(path.join(root, 'server', 'cloud-account-sync.mjs'), 'utf8');
const settingsServer = fs.readFileSync(path.join(root, 'server', 'settings.mjs'), 'utf8');

test('registered relay identity uses the immutable persisted store key, not a renamed display name', () => {
  assert.match(cloudAccountSync, /const persistedStoreKey = String\(row\.store_key \|\| ''\)/);
  assert.match(cloudAccountSync, /row\.registration_state === 'registered' && !persistedStoreKey/);
  assert.match(cloudAccountSync, /const storeName = persistedStoreKey \|\| configuredStoreName/);
  assert.match(cloudAccountSync, /const storeKey = persistedStoreKey \|\| storeName\.toLocaleLowerCase/);
});

test('ordinary store settings updates do not rewrite the immutable cloud registration identity', () => {
  assert.doesNotMatch(settingsServer, /UPDATE\s+cloud_store_identity/i);
  assert.doesNotMatch(settingsServer, /INSERT\s+INTO\s+cloud_store_identity/i);
});

const relayFunction = fs.readFileSync(path.join(root, 'supabase', 'functions', 'payzina-sync-relay', 'index.ts'), 'utf8');

test('Windows relay resolves registered identity by signed installation ID, not mutable store name', () => {
  const resolver = relayFunction.match(/async function resolveWindowsStore\(body: Record<string, unknown>\) \{[\s\S]*?\n\}/)?.[0] || '';
  assert.match(resolver, /isUuidV4\(installationId\)/);
  assert.match(resolver, /\.eq\(["']installation_id["'], installationId\)/);
  assert.match(resolver, /store\.status !== "active"/);
  assert.doesNotMatch(resolver, /normalizeStoreKey\(body\.storeName\)/);
  assert.doesNotMatch(resolver, /store\.store_key !==/);
});

test('Windows identity resolution remains behind per-installation HMAC verification', () => {
  const ownerStore = relayFunction.match(/async function ownerStore\([\s\S]*?\n\}/)?.[0] || '';
  const syncAccounts = relayFunction.match(/async function syncAccounts\([\s\S]*?\n\}/)?.[0] || '';
  assert.ok(ownerStore.indexOf('verifyWindowsSignature(req, rawBody)') < ownerStore.indexOf('resolveWindowsStore(body)'));
  assert.ok(syncAccounts.indexOf('verifyWindowsSignature(req,rawBody)') < syncAccounts.indexOf('resolveWindowsStore(body)'));
});
