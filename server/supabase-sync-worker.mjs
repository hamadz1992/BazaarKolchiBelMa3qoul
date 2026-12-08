import { query, withTransaction } from './db.mjs';
import { getWindowsDeviceId } from './sync-identity.mjs';
import { processSyncInbox } from './sync-inbox-processor.mjs';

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
  const request = {
    p_store_id: String(event.store_id),
    p_device_id: event.device_id,
    p_operation_id: event.operation_id,
    p_entity_type: event.entity_type,
    p_entity_id: event.entity_id || null,
    p_event_type: event.event_type,
    p_schema_version: Number(event.schema_version || 1),
    p_aggregate_version: event.aggregate_version == null ? null : String(event.aggregate_version),
    p_payload: event.payload,
    p_actor_user_id: event.actor_user_id || null,
    p_created_at: event.created_at || null
  };
  const inserted = await relayRequest(config, 'rpc/append_sync_event', {
    method: 'POST',
    body: JSON.stringify(request)
  });
  if (!Array.isArray(inserted) || inserted.length !== 1 || !sameEvent(inserted[0], {
    ...request,
    store_id: request.p_store_id,
    device_id: request.p_device_id,
    operation_id: request.p_operation_id,
    entity_type: request.p_entity_type,
    entity_id: request.p_entity_id,
    event_type: request.p_event_type,
    schema_version: request.p_schema_version,
    payload: request.p_payload
  })) {
    throw new Error(`Relay append verification failed for operation ${event.operation_id}`);
  }
}

async function receiveBatch(config) {
  const identity = await query(`SELECT store_id FROM store_sync_identity WHERE singleton=TRUE`);
  const storeId = identity.rows[0]?.store_id;
  if (!storeId) throw new Error('Store sync identity is missing.');
  const ownDeviceId = await getWindowsDeviceId();
  const cursorResult = await query(`SELECT last_sequence FROM sync_relay_cursors WHERE store_id=$1`, [storeId]);
  const cursor = Number(cursorResult.rows[0]?.last_sequence || 0);
  const filters = new URLSearchParams({
    select: 'store_id,device_id,operation_id,sequence,entity_type,entity_id,event_type,schema_version,aggregate_version,payload,actor_user_id,created_at',
    store_id: `eq.${storeId}`,
    sequence: `gt.${cursor}`,
    order: 'sequence.asc',
    limit: String(BATCH_SIZE)
  });
  const events = await relayRequest(config, `sync_events?${filters.toString()}`);
  if (!Array.isArray(events) || events.length === 0) return;

  await withTransaction(async client => {
    let maxSequence = cursor;
    let ignoredTestEvents = 0;
    for (const event of events) {
      const sequence = Number(event.sequence);
      if (!Number.isSafeInteger(sequence) || sequence <= 0) throw new Error('Relay returned an invalid event sequence.');
      maxSequence = Math.max(maxSequence, sequence);
      if (event.device_id === ownDeviceId) continue;
      // Test-only relay markers are not business events and must never enter
      // the durable inbox (where the business dispatcher would conflict).
      // Advance the relay cursor above so these markers cannot block later events.
      if (event.entity_type === 'sync_test' && event.event_type === 'sync.test') {
        ignoredTestEvents++;
        continue;
      }
      await client.query(`
        INSERT INTO sync_inbox(
          store_id,source_device_id,operation_id,sequence,entity_type,entity_id,
          event_type,schema_version,aggregate_version,payload,actor_user_id,source_created_at
        )
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12)
        ON CONFLICT(store_id,source_device_id,operation_id) DO NOTHING
      `, [
        event.store_id,event.device_id,event.operation_id,sequence,event.entity_type,
        event.entity_id,event.event_type,event.schema_version || 1,event.aggregate_version,
        JSON.stringify(event.payload),event.actor_user_id,event.created_at
      ]);
    }
    await client.query(`
      INSERT INTO sync_relay_cursors(store_id,last_sequence,updated_at)
      VALUES($1,$2,now())
      ON CONFLICT(store_id) DO UPDATE SET
        last_sequence=GREATEST(sync_relay_cursors.last_sequence,EXCLUDED.last_sequence),
        updated_at=now()
    `, [storeId,maxSequence]);
    if (ignoredTestEvents) {
      console.info(`[sync-relay] ignored ${ignoredTestEvents} test-only relay event(s).`);
    }
  });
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
      WHERE status <> 'sent'
      ORDER BY sequence
      LIMIT $1
    `, [BATCH_SIZE]);

    for (const event of result.rows) {
      // Never let the relay cursor pass an earlier local sequence. A failed
      // or not-yet-due event blocks every later unsent event for this store.
      if (event.status !== 'pending') {
        console.error(`[sync-relay] outbound queue blocked at sequence ${event.sequence} (status=${event.status}).`);
        break;
      }
      if (new Date(event.next_attempt_at).getTime() > Date.now()) break;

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
        break;
      }
    }
    try {
      await receiveBatch(config);
      const processed = await processSyncInbox(BATCH_SIZE);
      if (processed.applied || processed.conflicts || processed.failed) {
        console.log('[sync-relay] inbound processing:', processed);
      }
    } catch (error) {
      console.error('[sync-relay] inbound receive/process failed:', error?.message || error);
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
