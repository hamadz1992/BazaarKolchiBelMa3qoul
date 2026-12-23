import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { qrMatrix } from '../src/qr.js';

const edge = fs.readFileSync('supabase/functions/payzina-sync-relay/index.ts', 'utf8');
const desktopSync = fs.readFileSync('server/cloud-account-sync.mjs', 'utf8');
const migration = fs.readFileSync('supabase/migrations/202612150001_mobile_pairing_codes.sql', 'utf8');
const atomicMigration = fs.readFileSync('supabase/migrations/20261223171500_atomic_mobile_pairing_redemption.sql', 'utf8');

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
  assert.match(edge, /pair-redemption-v1:/);
  assert.match(atomicMigration, /'outcome', 'replayed'/);
  assert.match(atomicMigration, /v_pair\.redemption_response_ciphertext/);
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
