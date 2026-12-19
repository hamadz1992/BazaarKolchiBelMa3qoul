import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { latestPhoneSeenAt } from '../server/watchdog-core.mjs';

const relay = readFileSync(new URL('../supabase/functions/mobile-sync-relay/index.ts', import.meta.url), 'utf8');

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
  const migration = readFileSync(new URL('../supabase/migrations/20261219170000_owner_approved_cloud_installation_rekey.sql', import.meta.url), 'utf8');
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

test('rekey request is owner-gated on desktop and requires an eight-digit approval code on mobile', () => {
  const desktop = readFileSync(new URL('../server/cloud-account-sync.mjs', import.meta.url), 'utf8');
  const mobileHtml = readFileSync(new URL('../../BazaarKolchiMobile/app/src/main/assets/mobile/index.html', import.meta.url), 'utf8');
  const mobileJs = readFileSync(new URL('../../BazaarKolchiMobile/app/src/main/assets/mobile/mobile.js', import.meta.url), 'utf8');
  assert.match(desktop, /requestCloudInstallationRekey[\s\S]*ownerUserId[\s\S]*identity\.ownerSourceUserId[\s\S]*installationSecret/);
  assert.match(mobileHtml, /cloudRekeyCode[\s\S]*maxlength="8"/);
  assert.match(mobileJs, /approveCloudInstallationRekey[\s\S]*\/mobile\/installation-rekey\/approve/);
});
