import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { latestPhoneSeenAt } from '../server/watchdog-core.mjs';

const relay = readFileSync(new URL('../supabase/functions/payzina-sync-relay/index.ts', import.meta.url), 'utf8');

test('phone seen time uses only approved android devices and the newest timestamp', () => {
  const devices = [
    { platform: 'android', status: 'approved', last_seen_at: '2026-12-19T10:00:00Z' },
    { platform: 'android', status: 'approved', last_seen_at: '2026-12-19T10:30:00Z' },
    { platform: 'android', status: 'pending', last_seen_at: '2026-12-19T11:00:00Z' },
    { platform: 'android', status: 'rejected', last_seen_at: '2026-12-19T11:00:00Z' },
    { platform: 'windows', status: 'approved', last_seen_at: '2026-12-19T11:30:00Z' },
  ];
  assert.equal(latestPhoneSeenAt(devices), Date.parse('2026-12-19T10:30:00Z'));
  assert.equal(latestPhoneSeenAt([]), null);
});

test('relay touches only the device row, and only after the device is approved', () => {
  const start = relay.indexOf('async function authenticatedSession(');
  const end = relay.indexOf('async function appendEvent(', start);
  const fn = relay.slice(start, end);
  const approvedCheck = fn.indexOf('device?.status!=="approved"');
  const touch = fn.indexOf('last_seen_at:new Date().toISOString()');
  assert.ok(approvedCheck >= 0 && touch > approvedCheck, 'last-seen update must come after the approval check');
  const touchLine = fn.split('\n').find(line => line.includes('last_seen_at:new Date()'));
  assert.match(touchLine, /from\("cloud_devices"\)|db\.from\("cloud_devices"\)/);
  assert.doesNotMatch(touchLine, /sales|sync_events|sale_items/);
});


test('mobile heartbeat endpoint requires an approved authenticated session and updates only device last-seen', () => {
  const start = relay.indexOf('async function mobileHeartbeat(');
  const end = relay.indexOf('async function mobileSettings(', start);
  const fn = relay.slice(start, end);
  assert.ok(start >= 0 && end > start);
  assert.match(fn, /authenticatedSession\(req\)/);
  assert.match(fn, /receivedAt/);
  assert.match(relay, /req\.method === "POST" && requestUrl\.pathname\.endsWith\("\/api\/mobile\/heartbeat"\)/);
  const authStart = relay.indexOf('async function authenticatedSession(');
  const authEnd = relay.indexOf('async function appendEvent(', authStart);
  const auth = relay.slice(authStart, authEnd);
  assert.match(auth, /last_seen_at:new Date\(\)\.toISOString\(\)/);
  assert.match(auth, /device\?\.status!=="approved"[\s\S]*?last_seen_at/);
});


test('Windows installation rekey is approved by the owner device and changes only its encrypted credential', () => {
  const migration = readFileSync(new URL('../supabase/migrations/20261219152222_owner_approved_cloud_installation_rekey.sql', import.meta.url), 'utf8');
  const start = migration.indexOf('CREATE OR REPLACE FUNCTION public.approve_cloud_installation_rekey(');
  const end = migration.indexOf('\n$$;', start);
  const approval = migration.slice(start, end);
  assert.ok(start >= 0 && end > start);
  assert.match(approval, /cloud_stores[\s\S]*owner_source_user_id = p_owner_source_user_id[\s\S]*status = 'active'/);
  assert.match(approval, /cloud_devices[\s\S]*source_user_id = p_owner_source_user_id[\s\S]*status = 'approved'/);
  assert.match(approval, /UPDATE public\.cloud_installation_credentials\s+SET secret_ciphertext = v_request\.secret_ciphertext/);
  assert.doesNotMatch(approval, /UPDATE public\.cloud_sessions|UPDATE public\.cloud_devices|UPDATE public\.cloud_stores|UPDATE public\.cloud_store_snapshots|UPDATE public\.cloud_store_sync_state/);
  assert.match(migration, /approve_cloud_installation_rekey\(text, uuid, uuid, text, text\) TO service_role/);
  assert.match(relay, /async function approveInstallationRekey\(req: Request\)[\s\S]*?authenticatedSession\(req\)[\s\S]*?approve_cloud_installation_rekey/);
  assert.match(relay, /installation-rekey\/request/);
});

test('desktop rekey request requires the local owner and installation credential', () => {
  const desktop = readFileSync(new URL('../server/cloud-account-sync.mjs', import.meta.url), 'utf8');
  const start = desktop.indexOf('export async function requestCloudInstallationRekey(');
  const end = desktop.indexOf('\nexport async function getPhoneLastSeenAt(', start);
  const fn = desktop.slice(start, end);
  assert.ok(start >= 0 && end > start);
  assert.match(fn, /ownerUserId/);
  assert.match(fn, /identity\.ownerSourceUserId/);
  assert.match(fn, /config\.installationSecret/);
  assert.match(fn, /installation-rekey\/request/);
});


test('rekey codes are server-keyed and request/approval locking uses a consistent order', () => {
  const migration = readFileSync(new URL('../supabase/migrations/20261219152222_owner_approved_cloud_installation_rekey.sql', import.meta.url), 'utf8');
  assert.equal((relay.match(/createHmac\("sha256", serviceKey\)\.update\("rekey:" \+ code/g) || []).length, 2);
  const requestStart = migration.indexOf('CREATE OR REPLACE FUNCTION public.create_cloud_installation_rekey_request(');
  const approvalStart = migration.indexOf('CREATE OR REPLACE FUNCTION public.approve_cloud_installation_rekey(');
  const requestFn = migration.slice(requestStart, approvalStart);
  const approvalFn = migration.slice(approvalStart);
  assert.ok(requestStart >= 0 && approvalStart > requestStart);
  assert.match(requestFn, /pg_advisory_xact_lock\(hashtextextended\(p_requester_ip_hash, 0\)\)/);
  const storeLockIndex = approvalFn.search(/FROM public\.cloud_stores[\s\S]*?FOR UPDATE;/);
  const requestLockMatch = approvalFn.match(/FROM public\.cloud_installation_rekey_requests\s+WHERE id = v_request\.id[\s\S]*?FOR UPDATE;/);
  assert.ok(storeLockIndex >= 0 && requestLockMatch);
  assert.ok(requestLockMatch.index > storeLockIndex);
  assert.match(approvalFn, /DELETE FROM public\.cloud_installation_rekey_approval_attempts WHERE updated_at < now\(\) - interval '7 days'/);
});


test('rekey approval locks the active owner account and approved phone row', () => {
  const migration = readFileSync(new URL('../supabase/migrations/20261219152222_owner_approved_cloud_installation_rekey.sql', import.meta.url), 'utf8');
  const start = migration.indexOf('CREATE OR REPLACE FUNCTION public.approve_cloud_installation_rekey(');
  const end = migration.indexOf('\n$$;', start);
  const approval = migration.slice(start, end);
  assert.match(approval, /FROM public\.cloud_accounts[\s\S]*active = true[\s\S]*FOR UPDATE/);
  assert.match(approval, /FROM public\.cloud_devices[\s\S]*status = 'approved'[\s\S]*FOR UPDATE/);
});
