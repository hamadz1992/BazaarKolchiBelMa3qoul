import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = path => readFile(new URL(path, import.meta.url), 'utf8');

test('Supabase relay uses per-store sequencing and the existing bootstrap barrier schema', async () => {
  const [events, sequence, barrier, hardening, config] = await Promise.all([
    read('../supabase/migrations/202612080001_sync_events.sql'),
    read('../supabase/migrations/202612080002_relay_sequence_rpc.sql'),
    read('../supabase/migrations/202612080003_mobile_bootstrap_barrier.sql'),
    read('../supabase/migrations/20261209000100_mobile_sync_relay.sql'),
    read('../supabase/config.toml')
  ]);
  assert.match(events, /UNIQUE \(store_id, sequence\)/);
  assert.match(sequence, /CREATE TABLE IF NOT EXISTS public\.sync_store_sequences/);
  assert.match(sequence, /p_aggregate_version BIGINT/);
  assert.match(barrier, /p_bootstrap_token TEXT DEFAULT NULL/);
  assert.match(barrier, /BOOTSTRAP_BARRIER_ACTIVE/);
  assert.match(barrier, /CREATE OR REPLACE FUNCTION public\.begin_mobile_bootstrap/);
  assert.match(barrier, /CREATE OR REPLACE FUNCTION public\.complete_mobile_bootstrap/);
  assert.match(hardening, /ALTER TABLE public\.sync_events ENABLE ROW LEVEL SECURITY/);
  assert.match(hardening, /REVOKE ALL ON TABLE public\.sync_events\s+FROM PUBLIC, anon, authenticated/);
  assert.doesNotMatch(hardening, /CREATE TABLE IF NOT EXISTS public\.sync_events/);
  assert.match(config, /project_id = "sfkexloenuyjkofkrktl"/);
});

test('Edge Function and Windows worker use the same protected relay RPC contract', async () => {
  const [edge, worker, token] = await Promise.all([
    read('../supabase/functions/mobile-sync-relay/index.ts'),
    read('../server/supabase-sync-worker.mjs'),
    read('../server/mobile-relay-token.mjs')
  ]);
  for (const field of [
    'p_store_id', 'p_device_id', 'p_operation_id', 'p_entity_type',
    'p_entity_id', 'p_event_type', 'p_schema_version',
    'p_aggregate_version', 'p_payload', 'p_actor_user_id', 'p_created_at'
  ]) {
    assert.ok(edge.includes(field), 'Edge Function missing '+field);
  }
  assert.match(edge, /SUPABASE_MOBILE_RELAY_JWT_SECRET/);
  assert.match(edge, /SUPABASE_SERVICE_ROLE_KEY/);
  assert.match(worker, /p_bootstrap_token:\s*bootstrapToken/);
  assert.match(worker, /rpc\/begin_mobile_bootstrap/);
  assert.match(worker, /rpc\/complete_mobile_bootstrap/);
  assert.match(token, /SUPABASE_MOBILE_RELAY_JWT_SECRET/);
  assert.match(token, /bazaar-mobile-relay/);
});

test('Supabase setup documentation forbids uploading the operational database', async () => {
  const docs = await read('../supabase/README.md');
  assert.match(docs, /Windows PostgreSQL database remains the authoritative primary/);
  assert.match(docs, /do not use a plain `pg_dump \\| psql` import/);
  assert.match(docs, /SUPABASE_MOBILE_RELAY_JWT_SECRET/);
  assert.match(docs, /short-lived access JWT/);
  assert.match(docs, /rotating refresh token/);
});

test('device refresh credentials are hashed, single-use, scoped, and server-role only', async () => {
  const migration = await read('../supabase/migrations/20261209000300_mobile_device_refresh.sql');
  const edge = await read('../supabase/functions/mobile-sync-relay/index.ts');
  const server = await read('../server/index.mjs');
  assert.match(migration, /refresh_token_hash VARCHAR\(64\)/);
  assert.match(migration, /PRIMARY KEY \(store_id, device_id\)/);
  assert.match(migration, /refresh_token_hash\s*=\s*p_current_hash/);
  assert.match(migration, /previous_refresh_valid_until\s*>\s*NOW\(\)/);
  assert.match(migration, /INTERVAL '2 minutes'/);
  assert.match(edge, /deriveNextRefreshToken/);
  assert.match(migration, /revoked_at IS NULL/);
  assert.match(migration, /refresh_expires_at\s*>\s*NOW\(\)/);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.rotate_mobile_relay_refresh_token[\s\S]*TO service_role/);
  assert.match(server, /refresh_token_hash:issued\.refreshTokenHash/);
  assert.match(edge, /rotate_mobile_relay_refresh_token/);
  assert.match(edge, /action === "refresh"/);
});
