import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { qrMatrix } from '../src/qr.js';

const edge = fs.readFileSync('supabase/functions/payzina-sync-relay/index.ts', 'utf8');
const desktopSync = fs.readFileSync('server/cloud-account-sync.mjs', 'utf8');
const migration = fs.readFileSync('supabase/migrations/202612150001_mobile_pairing_codes.sql', 'utf8');
const atomicMigration = fs.readFileSync('supabase/migrations/20261223171500_atomic_mobile_pairing_redemption.sql', 'utf8');
const installationMigration = fs.readFileSync('supabase/migrations/20261223180000_mobile_installation_signing_and_replacement.sql', 'utf8');

test('QR encoder builds a valid version 2 symbol with finder patterns', () => {
  const m = qrMatrix('bazaarpair:12345678');
  assert.equal(m.length, 25);
  for (const [r, c] of [[0, 0], [0, 18], [18, 0]]) {
    assert.ok(m[r][c] && m[r + 6][c + 6] && m[r + 3][c + 3] && !m[r + 1][c + 1]);
  }
  assert.deepEqual(qrMatrix('bazaarpair:12345678'), m);
});

test('pairing codes are hashed, single-use, short-lived and rate limited', () => {
  assert.match(edge, /action === "create_pairing"/);
  assert.match(edge, /action === "redeem_pairing"/);
  assert.match(edge, /PAIRING_TTL_MS = 120000/);
  assert.match(edge, /code_hash: digest\("pair:" \+ code\)/);
  assert.match(edge, /db\.rpc\("redeem_mobile_pairing_atomic"/);
  assert.match(atomicMigration, /CREATE OR REPLACE FUNCTION public\.redeem_mobile_pairing_atomic/);
  assert.match(edge, /attemptBlocked\(keys\[0\]\)/);
  assert.match(edge, /ownerStore\(body, req, rawBody\)/);
  assert.match(migration, /ENABLE ROW LEVEL SECURITY/);
  assert.match(migration, /REVOKE ALL ON TABLE public\.cloud_pairing_codes FROM PUBLIC, anon, authenticated/);
  assert.doesNotMatch(migration, /\bcode text\b/);
});



test('pairing redemption consumes the code, enrolls the device, and creates the session atomically', () => {
  const start = edge.indexOf('async function redeemPairing');
  const end = edge.indexOf('async function refresh', start);
  assert.ok(start >= 0 && end > start);
  const redeem = edge.slice(start, end);
  assert.match(redeem, /p_code_hash: codeHash/);
  assert.match(redeem, /p_request_hash: requestHash/);
  assert.match(redeem, /encryptPairingResponse\(accessToken, refreshToken\)/);
  assert.match(redeem, /result\?\.outcome !== "replayed"/);
  assert.doesNotMatch(redeem, /from\("cloud_pairing_codes"\)/);
  assert.doesNotMatch(redeem, /from\("cloud_devices"\)/);
  assert.doesNotMatch(redeem, /from\("cloud_sessions"\)/);
  assert.match(atomicMigration, /FOR UPDATE/);
  assert.match(atomicMigration, /redemption_response_ciphertext/);
  assert.match(atomicMigration, /redemption_retry_until = now\(\) \+ interval '10 minutes'/);
  assert.match(atomicMigration, /v_pair\.redemption_retry_until <= now\(\)/);
  assert.match(atomicMigration, /redemption_session_id/);
  assert.match(atomicMigration, /REVOKE ALL ON FUNCTION public\.redeem_mobile_pairing_atomic/);
  assert.match(atomicMigration, /GRANT EXECUTE ON FUNCTION public\.redeem_mobile_pairing_atomic/);
});

test('pairing retry returns the first encrypted token pair instead of minting another session', () => {
  assert.match(edge, /function encryptPairingResponse/);
  assert.match(edge, /function decryptPairingResponse/);
  assert.match(edge, /pair-redemption-v2:/);
  assert.match(atomicMigration, /'outcome', 'replayed'/);
  assert.match(atomicMigration, /v_pair\.redemption_response_ciphertext/);
});

test('pairing user selector loads only active local users through an owner-only endpoint', () => {
  assert.match(desktopSync, /export async function listCloudPairingUsers\(ownerUserId\)/);
  const endpoint = desktopSync.slice(desktopSync.indexOf('export async function listCloudPairingUsers'), desktopSync.indexOf('export async function listCloudDevices'));
  assert.match(endpoint, /ownerUserId.*identity\.ownerSourceUserId/);
  assert.match(endpoint, /WHERE active=true AND password_hash IS NOT NULL/);
  const api = fs.readFileSync('server/index.mjs', 'utf8');
  assert.match(api, /GET'&&path==='\/api\/cloud\/pairing\/users'.*requireAuth/);
  const ui = fs.readFileSync('src/CloudDevicesView.jsx', 'utf8');
  assert.match(ui, /api\("\/cloud\/pairing\/users"\)/);
  assert.doesNotMatch(ui, /api\("\/users"\)/);
  assert.match(ui, /تعذر تحميل مستخدمي الربط/);
});

test('desktop synchronizes this installation accounts before creating a phone pairing code', () => {
  const start = desktopSync.indexOf('export async function createCloudPairing');
  const end = desktopSync.indexOf('export async function requestCloudInstallationRekey', start);
  assert.ok(start >= 0 && end > start);
  const pairing = desktopSync.slice(start, end);
  assert.ok(pairing.indexOf('await syncCloudAccounts()') < pairing.indexOf("signedCloudRequest('create_pairing'"));
  assert.match(pairing, /accountSync\?\.skipped/);
});


test('mobile password login is disabled and cloud account sync never uploads password hashes', () => {
  assert.doesNotMatch(edge, /async function login\(/);
  assert.match(edge, /action === "login"\) return json\(410/);
  assert.match(edge, /password_hash:""/);
  const syncStart = desktopSync.indexOf('export async function syncCloudAccounts');
  const syncEnd = desktopSync.indexOf('export function normalizeRelayOperation', syncStart);
  const sync = desktopSync.slice(syncStart, syncEnd);
  assert.doesNotMatch(sync, /password_hash\s*:/);
  assert.doesNotMatch(sync, /u\.password_hash,/);
});


test('mobile logout expires only the access token and leaves refresh sessions reusable', () => {
  const start = edge.indexOf("async function logout(req: Request)");
  const end = edge.indexOf("async function syncAccounts", start);
  const logout = edge.slice(start, end);
  assert.match(logout, /update\(\{ expires_at: new Date\(\)\.toISOString\(\) \}\)/);
  assert.doesNotMatch(logout, /\.update\(\{\s*revoked_at:/);
  assert.match(logout, /Keep the refresh token\/session/);
});


test('new phone enrollment explicitly selects replacement or no replacement', () => {
  const ui = fs.readFileSync('src/CloudDevicesView.jsx', 'utf8');
  assert.match(ui, /جهاز جديد دون استبدال/);
  assert.match(ui, /replaceMode:replaceDeviceId\?\"replace\":\"none\"/);
  assert.match(desktopSync, /replaceMode, replaceDeviceId/);
  assert.match(edge, /replaceMode !== \"none\" && replaceMode !== \"replace\"/);
  assert.match(edge, /replace_device_id: replaceMode === \"replace\"/);
  assert.match(installationMigration, /ADD COLUMN IF NOT EXISTS replace_device_id text/);
});

test('owner-selected replacement revokes only the chosen Android device atomically', () => {
  assert.match(installationMigration, /WHERE store_id = v_store.store_id AND device_id = v_pair.replace_device_id/);
  assert.match(installationMigration, /SET status = 'revoked'/);
  assert.match(installationMigration, /UPDATE public.cloud_sessions SET revoked_at = now\(\)/);
  assert.match(installationMigration, /UPDATE public.cloud_mobile_push_tokens SET active = false/);
  assert.match(installationMigration, /signing_public_key = EXCLUDED.signing_public_key/);
  assert.match(installationMigration, /ADD COLUMN IF NOT EXISTS signing_public_key text/);
});

test('revoked installation identity cannot authenticate requests or refresh sessions', () => {
  assert.match(edge, /async function verifyMobileSignatureUncached/);
  assert.match(edge, /device\?\.status !== \"approved\"/);
  assert.match(edge, /verifyMobileSignature\(req, String\(session.store_id\), String\(session.device_id\)\)/);
  assert.match(edge, /mobileRequestBodyHashes\.get\(req\)/);
  assert.match(edge, /bodyHash/);
  assert.match(edge, /crypto\.subtle\.importKey\("spki"/);
  assert.match(edge, /modulusLength.*2048/);
  assert.match(edge, /DEVICE_SIGNATURE_INVALID/);
});

test('new enrollment leaves unrelated approved devices untouched', () => {
  const replaceStart = installationMigration.indexOf('IF v_pair.replace_device_id IS NOT NULL THEN');
  const firstLock = installationMigration.indexOf('  SELECT * INTO v_device', replaceStart);
  const replaceEnd = installationMigration.indexOf('  SELECT * INTO v_device', firstLock + 1);
  assert.ok(replaceStart >= 0 && firstLock > replaceStart && replaceEnd > firstLock);
  const replacement = installationMigration.slice(replaceStart, replaceEnd);
  assert.match(replacement, /WHERE store_id = v_store\.store_id AND device_id = v_pair\.replace_device_id/);
  assert.match(replacement, /UPDATE public\.cloud_sessions SET revoked_at = now\(\)\s+WHERE store_id = v_store\.store_id AND device_id = v_pair\.replace_device_id/);
  assert.match(replacement, /UPDATE public\.cloud_mobile_push_tokens SET active = false, updated_at = now\(\)\s+WHERE store_id = v_store\.store_id AND device_id = v_pair\.replace_device_id/);
  assert.doesNotMatch(replacement, /UPDATE public\.cloud_devices\s+SET status = 'revoked'\s+WHERE store_id = v_store\.store_id\s*;/);
});


test('push-token registration is also bound to the phone installation signature', () => {
  const fcm = fs.readFileSync('supabase/functions/payzina-fcm/index.ts', 'utf8');
  assert.match(fcm, /verifyMobileSignature\(req, session, String\(device\.signing_public_key\)\)/);
  assert.match(fcm, /consume_cloud_request_nonce/);
  assert.match(fcm, /mobileRequestBodyHashes\.get\(req\)/);
});

test('mobile signature rollout accepts legacy keyless devices only during compatibility and enforces signatures when enabled', () => {
  assert.match(edge, /PAYZINA_MOBILE_SIGNATURE_ENFORCED/);
  assert.match(edge, /!hasAnySignatureHeader && !device\.signing_public_key && !enforceMobileSignatures/);
  assert.match(edge, /device\?\.status !== "approved"/);
  const fcm = fs.readFileSync('supabase/functions/payzina-fcm/index.ts', 'utf8');
  assert.match(fcm, /PAYZINA_MOBILE_SIGNATURE_ENFORCED/);
  assert.match(fcm, /hasAnySignatureHeader \|\| device\.signing_public_key \|\| enforceMobileSignatures/);
  assert.match(fcm, /!device\.signing_public_key \|\|/);
});
