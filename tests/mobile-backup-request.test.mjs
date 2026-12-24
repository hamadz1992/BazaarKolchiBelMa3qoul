import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = (path) => readFile(new URL('../' + path, import.meta.url), 'utf8');

test('mobile backup requests are private, short-lived and claimed by the registered Windows installation', async () => {
  const migration = await read('supabase/migrations/20261224210000_mobile_backup_requests.sql');
  assert.match(migration, /CREATE TABLE IF NOT EXISTS public\.cloud_mobile_backup_requests/);
  assert.match(migration, /ENABLE ROW LEVEL SECURITY/);
  assert.match(migration, /REVOKE ALL ON TABLE public\.cloud_mobile_backup_requests FROM PUBLIC, anon, authenticated/);
  assert.match(migration, /claim_cloud_mobile_backup_requests/);
  assert.match(migration, /FOR UPDATE SKIP LOCKED/);
  assert.match(migration, /installation_id = p_installation_id/);
  assert.match(migration, /complete_cloud_mobile_backup_request/);
  assert.match(migration, /processed_installation_id = p_installation_id/);
  assert.match(migration, /status IN \('pending','processing'\)/);
});

test('mobile can request and inspect only its own backup jobs with backup.manage permission', async () => {
  const relay = await read('supabase/functions/payzina-sync-relay/index.ts');
  const request = relay.slice(relay.indexOf('async function requestMobileBackup('), relay.indexOf('async function mobilePermissionDenied('));
  const list = relay.slice(relay.indexOf('async function listMobileBackupRequests('), relay.indexOf('async function mobilePermissionDenied('));
  assert.match(request, /authenticatedSession\(req\)/);
  assert.match(request, /includes\("backup\.manage"\)/);
  assert.match(request, /cloud_mobile_backup_requests/);
  assert.match(request, /status.*pending.*processing/);
  assert.match(request, /انتهت مهلة الطلب/);
  assert.match(request, /expires_at/);
  assert.match(list, /eq\("device_id", session\.device_id\)/);
  assert.match(list, /eq\("requested_by", session\.accountId\)/);
  assert.match(relay, /\/api\/mobile\/backup\/request/);
  assert.match(relay, /\/api\/mobile\/backup\/requests/);
});

test('Windows backup request processing requires its installation signature and runs pg_dump only on Windows', async () => {
  const relay = await read('supabase/functions/payzina-sync-relay/index.ts');
  const desktop = await read('server/cloud-account-sync.mjs');
  const server = await read('server/index.mjs');
  const pull = relay.slice(relay.indexOf('async function pullMobileBackupRequests('), relay.indexOf('async function ackWindowsEvents('));
  assert.match(pull, /verifyWindowsSignature\(req, rawBody\)/);
  assert.match(pull, /claim_cloud_mobile_backup_requests/);
  assert.match(pull, /resolveWindowsStore\(body\)/);
  assert.match(relay, /complete_cloud_mobile_backup_request/);
  assert.match(desktop, /export async function processMobileBackupRequests/);
  assert.match(desktop, /await createBackup\(\)/);
  assert.match(desktop, /complete_mobile_backup_request/);
  assert.match(desktop, /fileName: backup\.name, size: Number\(backup\.size\), createdAt: backup\.createdAt/);
  assert.match(server, /processMobileBackupRequests\(\)/);
  assert.doesNotMatch(desktop.slice(desktop.indexOf('export async function processMobileBackupRequests'), desktop.indexOf('export async function syncCloudEventsFromRelay')), /restoreBackup/);
});

test('mobile completion response never exposes the local backup directory or database credentials', async () => {
  const relay = await read('supabase/functions/payzina-sync-relay/index.ts');
  const complete = relay.slice(relay.indexOf('async function completeMobileBackupRequest('), relay.indexOf('async function ackWindowsEvents('));
  assert.match(complete, /fileName, size, createdAt/);
  assert.doesNotMatch(complete, /directory|DATABASE_URL|password|connectionString/);
  assert.match(complete, /errorMessage/);
});
