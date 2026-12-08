import { query } from './db.mjs';

const INTERVAL_MS = Math.max(1000, Number(process.env.SUPABASE_SYNC_INTERVAL_MS || 5000));
const BATCH_SIZE = Math.min(500, Math.max(1, Number(process.env.SUPABASE_SYNC_BATCH_SIZE || 100)));

let timer = null;
let running = false;

function relayConfig() {
  const url = String(process.env.SUPABASE_URL || '').trim().replace(/\/$/, '');
  const key = String(process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!url || !key) return null;
  return { url, key };
}

function sameEvent(remote, local) {
  return remote &&
    remote.store_id === String(local.store_id) &&
    remote.device_id === local.device_id &&
    remote.operation_id === local.operation_id &&
    Number(remote.sequence) === Number(local.sequence) &&
    remote.entity_type === local.entity_type &&
    remote.entity_id === (local.entity_id || null) &&
    remote.event_type === local.event_type &&
    Number(remote.schema_version) === Number(local.schema_version || 1) &&
    JSON.stringify(remote.payload) === JSON.stringify(local.payload);
}

async function relayRequest(config, path, options = {}) {
  const response = await fetch(`${config.url}/rest/v1/${path}`, {
    ...options,
    headers: {
      apikey: config.key,
      Authorization: `Bearer ${config.key}`,
      'Content-Type': 'application/json',
      ...(options.headers || {})
    },
    signal: AbortSignal.timeout(15000)
  });
  const body = await response.text();
  if (!response.ok) {
    throw new Error(`Supabase Relay HTTP ${response.status}: ${body.slice(0, 500)}`);
  }
  if (!body) return null;
  try { return JSON.parse(body); } catch { return body; }
}

async function deliver(config, event) {
  const row = {
    store_id: String(event.store_id),
    device_id: event.device_id,
    operation_id: event.operation_id,
    sequence: String(event.sequence),
    entity_type: event.entity_type,
    entity_id: event.entity_id || null,
    event_type: event.event_type,
    schema_version: Number(event.schema_version || 1),
    aggregate_version: event.aggregate_version == null ? null : String(event.aggregate_version),
    payload: event.payload,
    actor_user_id: event.actor_user_id || null,
    created_at: event.created_at
  };
  const conflict = 'store_id,device_id,operation_id';
  await relayRequest(config, `sync_events?on_conflict=${conflict}`, {
    method: 'POST',
    headers: { Prefer: 'resolution=ignore-duplicates,return=minimal' },
    body: JSON.stringify([row])
  });

  const filters = new URLSearchParams({
    select: 'store_id,device_id,operation_id,sequence,entity_type,entity_id,event_type,schema_version,payload',
    store_id: `eq.${row.store_id}`,
    device_id: `eq.${row.device_id}`,
    operation_id: `eq.${row.operation_id}`,
    limit: '1'
  });
  const found = await relayRequest(config, `sync_events?${filters.toString()}`);
  if (!Array.isArray(found) || found.length !== 1 || !sameEvent(found[0], row)) {
    throw new Error(`Relay idempotency mismatch for operation ${event.operation_id}`);
  }
}

async function runBatch() {
  const config = relayConfig();
  if (!config || running) return;
  running = true;
  try {
    const result = await query(`
      SELECT id,store_id,device_id,operation_id,sequence,entity_type,entity_id,
             event_type,schema_version,aggregate_version,payload,actor_user_id,created_at
      FROM sync_outbox
      WHERE status='pending' AND next_attempt_at <= now()
      ORDER BY sequence
      LIMIT $1
    `, [BATCH_SIZE]);

    for (const event of result.rows) {
      try {
        await deliver(config, event);
        await query(`
          UPDATE sync_outbox
          SET status='sent',attempts=attempts+1,sent_at=now(),last_error=NULL
          WHERE id=$1 AND status='pending'
        `, [event.id]);
      } catch (error) {
        const message = String(error?.message || error).slice(0, 2000);
        await query(`
          UPDATE sync_outbox
          SET attempts=attempts+1,
              next_attempt_at=now()+LEAST(3600,POWER(2,LEAST(attempts,10))::integer)*interval '1 second',
              last_error=$2
          WHERE id=$1 AND status='pending'
        `, [event.id, message]);
        console.error(`[sync-relay] delivery failed for ${event.operation_id}: ${message}`);
      }
    }
  } catch (error) {
    console.error('[sync-relay] worker error:', error?.message || error);
  } finally {
    running = false;
  }
}

export function startSupabaseSyncWorker() {
  if (timer) return;
  if (!relayConfig()) {
    console.warn('[sync-relay] disabled: SUPABASE_URL or server secret key is missing.');
    return;
  }
  console.log(`[sync-relay] outbound worker started (interval ${INTERVAL_MS}ms).`);
  void runBatch();
  timer = setInterval(() => { void runBatch(); }, INTERVAL_MS);
  timer.unref?.();
}

export function stopSupabaseSyncWorker() {
  if (timer) clearInterval(timer);
  timer = null;
}
