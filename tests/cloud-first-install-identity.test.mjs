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


const revokedCredentialRecoveryMigration = fs.readFileSync(
  path.join(root, 'supabase', 'migrations', '20261225120000_recover_revoked_windows_installation_credential.sql'), 'utf8'
);
const relayFunction = fs.readFileSync(
  path.join(root, 'supabase', 'functions', 'payzina-sync-relay', 'index.ts'), 'utf8'
);
const cloudDevicesView = fs.readFileSync(path.join(root, 'src', 'CloudDevicesView.jsx'), 'utf8');
const cloudAccountSync = fs.readFileSync(path.join(root, 'server', 'cloud-account-sync.mjs'), 'utf8');

test('revoked Windows credentials can request rekey without changing the store or installation identity', () => {
  const createFunction = revokedCredentialRecoveryMigration.split('CREATE OR REPLACE FUNCTION public.create_cloud_installation_rekey_request')[1]
    .split('CREATE OR REPLACE FUNCTION public.approve_cloud_installation_rekey')[0];
  assert.match(createFunction, /cloud_stores[\s\S]*installation_id = p_installation_id[\s\S]*owner_source_user_id = p_owner_source_user_id[\s\S]*status = 'active'/);
  assert.match(createFunction, /cloud_installation_credentials[\s\S]*store_id = p_store_id[\s\S]*installation_id = p_installation_id/);
  assert.doesNotMatch(createFunction, /revoked_at\s+IS\s+NULL/i);
});

test('only the active owner phone approval can replace the secret and clear credential revocation', () => {
  const approveFunction = revokedCredentialRecoveryMigration.split('CREATE OR REPLACE FUNCTION public.approve_cloud_installation_rekey')[1];
  assert.match(approveFunction, /cloud_devices[\s\S]*source_user_id = p_owner_source_user_id[\s\S]*status = 'approved'/);
  assert.match(approveFunction, /SET secret_ciphertext = v_request\.secret_ciphertext,\s*revoked_at = NULL/);
  assert.match(approveFunction, /used_at = now\(\)/);
  assert.match(approveFunction, /REVOKE ALL ON FUNCTION public\.approve_cloud_installation_rekey/);
  assert.match(approveFunction, /GRANT EXECUTE ON FUNCTION public\.approve_cloud_installation_rekey[\s\S]*TO service_role/);
});

test('desktop exposes the existing owner-approved rekey request and shows its expiring code', () => {
  assert.match(cloudDevicesView, /api\("\/cloud\/installation-rekey"/);
  assert.match(cloudDevicesView, /\^\\d\{8\}\$/);
  assert.match(cloudDevicesView, /إعدادات.*إعادة اعتماد Windows/);
  assert.match(cloudAccountSync, /export async function requestCloudInstallationRekey/);
  assert.match(cloudAccountSync, /installationSecret: config\.installationSecret/);
});

test('the deployed relay contract already requires owner-phone approval for rekey', () => {
  assert.match(relayFunction, /\/api\/mobile\/installation-rekey\/request/);
  assert.match(relayFunction, /\/api\/mobile\/installation-rekey\/approve/);
  assert.match(relayFunction, /not_owner_device/);
  assert.match(relayFunction, /credential_missing/);
});
