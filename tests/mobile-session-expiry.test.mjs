import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const migration = fs.readFileSync(
  'supabase/migrations/20261223200000_fix_mobile_pairing_session_expiry.sql',
  'utf8'
);

test('mobile pairing session expiry is calculated by PostgreSQL transaction clock', () => {
  assert.match(migration, /v_session_created_at timestamptz := now\(\)/);
  assert.match(migration, /v_session_created_at \+ interval '15 minutes'/);
  assert.match(migration, /v_session_created_at \+ interval '30 days'/);
  assert.match(migration, /'expiresAt', v_session\.expires_at/);
  assert.match(migration, /'refreshExpiresAt', v_session\.refresh_expires_at/);
});

test('pairing replay returns the persisted session expiry without creating a new session', () => {
  const replayStart = migration.indexOf("IF v_pair.used_at IS NOT NULL THEN");
  const replayEnd = migration.indexOf("IF v_pair.redemption_request_hash IS NOT NULL", replayStart);
  assert.ok(replayStart >= 0 && replayEnd > replayStart);
  const replay = migration.slice(replayStart, replayEnd);
  assert.match(replay, /'outcome', 'replayed'/);
  assert.match(replay, /'expiresAt', v_session\.expires_at/);
  assert.match(replay, /'refreshExpiresAt', v_session\.refresh_expires_at/);
  assert.doesNotMatch(replay, /INSERT INTO public\.cloud_sessions/);
});

test('the atomic redemption contract and service-role-only execute grant are preserved', () => {
  assert.match(migration, /CREATE OR REPLACE FUNCTION public\.redeem_mobile_pairing_atomic/);
  assert.match(migration, /FOR UPDATE/);
  assert.match(migration, /redemption_response_ciphertext/);
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.redeem_mobile_pairing_atomic/);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.redeem_mobile_pairing_atomic/);
});
