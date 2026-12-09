import { query, withTransaction, pool } from './db.mjs';
import { getWindowsDeviceId } from './sync-identity.mjs';
import { processSyncInbox } from './sync-inbox-processor.mjs';
import { createMobileBootstrapSnapshot } from './mobile-bootstrap-snapshot.mjs';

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


async function acquireWorkerLock(storeId) {
  const client=await pool.connect();
  const key='bazaar-supabase-sync-worker:'+String(storeId);
  try{
    const result=await client.query('SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS locked',[key]);
    if(!result.rows[0]?.locked){client.release();return null;}
    return {client,key};
  }catch(error){
    client.release(true);
    throw error;
  }
}

async function releaseWorkerLock(lock) {
  if(!lock?.client)return;
  try{
    const result=await lock.client.query('SELECT pg_advisory_unlock(hashtextextended($1,0)) AS unlocked',[lock.key]);
    if(!result.rows[0]?.unlocked)throw new Error('Worker advisory lock release was not confirmed.');
    lock.client.release();
  }catch(error){
    lock.client.release(true);
    throw error;
  }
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

async function deliver(config, event, bootstrapToken = null) {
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
    p_created_at: event.created_at || null,
    ...(bootstrapToken ? { p_bootstrap_token: bootstrapToken } : {})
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
  return inserted[0];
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
      const locallyApplied = await client.query(
        'SELECT 1 FROM sync_outbox WHERE store_id=$1 AND device_id=$2 AND operation_id=$3 LIMIT 1',
        [storeId,event.device_id,event.operation_id]
      );
      // API operations already committed in this same local PostgreSQL
      // transaction have an outbox row and must not be replayed back into the
      // source database from the relay.
      if (locallyApplied.rowCount) continue;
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


async function drainRelayThrough(config, storeId, targetSequence) {
  const target=Number(targetSequence);
  if(!Number.isSafeInteger(target)||target<0)throw new Error('Invalid relay barrier start sequence.');
  for(let attempt=0;attempt<10000;attempt++){
    const cursorResult=await query('SELECT last_sequence FROM sync_relay_cursors WHERE store_id=$1',[storeId]);
    const cursor=Number(cursorResult.rows[0]?.last_sequence||0);
    if(cursor<target){
      await receiveBatch(config);
      const afterResult=await query('SELECT last_sequence FROM sync_relay_cursors WHERE store_id=$1',[storeId]);
      const after=Number(afterResult.rows[0]?.last_sequence||0);
      if(after<=cursor)throw new Error('Relay inbound cursor did not advance to the bootstrap barrier.');
    }
    await query("UPDATE sync_inbox SET next_attempt_at=now() WHERE store_id=$1 AND sequence<=$2 AND status='failed'",[storeId,target]);
    const processed=await processSyncInbox(BATCH_SIZE);
    if(processed.conflicts||processed.failed)throw new Error('Pre-bootstrap relay events could not all be applied; conflicts='+processed.conflicts+', failed='+processed.failed+'.');
    const currentCursor=await query('SELECT last_sequence FROM sync_relay_cursors WHERE store_id=$1',[storeId]);
    const current=Number(currentCursor.rows[0]?.last_sequence||0);
    const unresolved=await query("SELECT COUNT(*)::bigint AS count,COUNT(*) FILTER (WHERE status='conflict')::bigint AS conflicts FROM sync_inbox WHERE store_id=$1 AND sequence<=$2 AND status<>'applied'",[storeId,target]);
    if(Number(unresolved.rows[0]?.conflicts||0)>0)throw new Error('A pre-bootstrap remote event is already in conflict.');
    const pendingCount=Number(unresolved.rows[0]?.count||0);
    if(current>=target&&pendingCount===0)return;
    if(current>=target&&processed.applied===0&&pendingCount>0)throw new Error('Pre-bootstrap inbox contains events that cannot be applied.');
  }
  throw new Error('Relay inbound drain exceeded its safety iteration limit.');
}

async function flushOutboxThrough(config, storeId, highWater, bootstrapToken) {
  const target=String(highWater);
  const mappingCheck=await query(
    "SELECT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='sync_outbox' AND column_name='relay_sequence') AS enabled"
  );
  if(!mappingCheck.rows[0]?.enabled)throw new Error('Local relay sequence mapping migration is not installed.');
  let lastSequence='0';
  for(let batch=0;batch<10000;batch++){
    const rows=await query(
      "SELECT id,store_id,device_id,operation_id,sequence,entity_type,entity_id,event_type,schema_version,aggregate_version,payload,actor_user_id,created_at,status,relay_sequence FROM sync_outbox WHERE store_id=$1 AND sequence<=$2 AND sequence>$3 AND (status<>'sent' OR relay_sequence IS NULL) ORDER BY sequence LIMIT $4",
      [storeId,target,lastSequence,BATCH_SIZE]
    );
    if(!rows.rows.length)break;
    for(const event of rows.rows){
      try{
        const relayed=await deliver(config,event,bootstrapToken);
        const relaySequence=String(relayed.sequence||'');
        if(!/^[1-9][0-9]*$/.test(relaySequence))throw new Error('Relay returned an invalid sequence for local outbox event.');
        await query("UPDATE sync_outbox SET status='sent',relay_sequence=$2::bigint,attempts=attempts+1,sent_at=COALESCE(sent_at,now()),last_error=NULL WHERE id=$1",[event.id,relaySequence]);
        lastSequence=String(event.sequence);
      }catch(error){
        const message=String(error?.message||error).slice(0,2000);
        await query("UPDATE sync_outbox SET status='pending',attempts=attempts+1,next_attempt_at=now(),last_error=$2 WHERE id=$1",[event.id,message]);
        throw new Error('Could not relay local outbox sequence '+event.sequence+': '+message);
      }
    }
    if(rows.rows.length<BATCH_SIZE)break;
  }
  const verification=await query(
    "SELECT COUNT(*)::bigint AS row_count,COALESCE(MAX(sequence),0)::bigint AS max_sequence,COUNT(*) FILTER (WHERE status<>'sent' OR relay_sequence IS NULL)::bigint AS unresolved,COUNT(DISTINCT relay_sequence)::bigint AS mapped_count FROM sync_outbox WHERE store_id=$1 AND sequence<=$2",
    [storeId,target]
  );
  const rowCount=Number(verification.rows[0]?.row_count||0);
  const maxSequence=String(verification.rows[0]?.max_sequence||'0');
  const unresolved=Number(verification.rows[0]?.unresolved||0);
  const mappedCount=Number(verification.rows[0]?.mapped_count||0);
  if(maxSequence!==target||rowCount!==Number(target)||unresolved!==0||mappedCount!==rowCount){
    throw new Error('Local outbox is not contiguous, fully relayed and mapped through sequence '+target+'.');
  }
}

async function flushLocalOutboxToQuiescence(config,storeId) {
  for(let attempt=0;attempt<8;attempt++){
    const before=await query('SELECT last_sequence FROM store_sync_identity WHERE singleton=TRUE');
    const highWater=String(before.rows[0]?.last_sequence||'0');
    await flushOutboxThrough(config,storeId,highWater,null);
    const after=await query('SELECT last_sequence FROM store_sync_identity WHERE singleton=TRUE');
    const stable=String(after.rows[0]?.last_sequence||'0');
    if(stable===highWater)return stable;
  }
  throw new Error('Local writes did not quiesce long enough to establish the bootstrap relay barrier.');
}

export async function createCoordinatedMobileBootstrapSnapshot({can}) {
  const config=relayConfig();
  if(!config||running)return createMobileBootstrapSnapshot({can});
  running=true;
  let barrier=null;
  let workerLock=null;
  try{
    const identityBefore=await query('SELECT store_id,last_sequence FROM store_sync_identity WHERE singleton=TRUE');
    const storeId=identityBefore.rows[0]?.store_id;
    if(!storeId)throw new Error('Local store sync identity is missing.');
    workerLock=await acquireWorkerLock(storeId);
    if(!workerLock)throw new Error('Another Windows process currently owns the Supabase sync worker lock.');
    const localSequenceBefore=await flushLocalOutboxToQuiescence(config,String(storeId));
    const begun=await relayRequest(config,'rpc/begin_mobile_bootstrap',{method:'POST',body:JSON.stringify({p_store_id:storeId})});
    if(!Array.isArray(begun)||begun.length!==1||!begun[0].bootstrap_token)throw new Error('Relay did not establish a bootstrap barrier.');
    barrier={storeId:String(storeId),token:String(begun[0].bootstrap_token)};
    const identityAfter=await query('SELECT last_sequence FROM store_sync_identity WHERE singleton=TRUE');
    const expectedLocalSequence=String(identityAfter.rows[0]?.last_sequence||'0');
    if(expectedLocalSequence!==localSequenceBefore)throw new Error('Local writes raced with relay barrier creation; retry bootstrap.');
    await drainRelayThrough(config,barrier.storeId,begun[0].start_sequence);
    const snapshot=await createMobileBootstrapSnapshot({
      can,
      requireBarrier:true,
      expectedLocalOutboxSequence:expectedLocalSequence,
      onSnapshotReady:async ({snapshotId,createdAt,storeId:snapshotStoreId,localOutboxHighWater})=>{
        if(String(snapshotStoreId)!==barrier.storeId)throw new Error('Local store identity changed during bootstrap.');
        await flushOutboxThrough(config,barrier.storeId,localOutboxHighWater,barrier.token);
        const completed=await relayRequest(config,'rpc/complete_mobile_bootstrap',{
          method:'POST',body:JSON.stringify({p_store_id:barrier.storeId,p_bootstrap_token:barrier.token})
        });
        if(!Array.isArray(completed)||completed.length!==1)throw new Error('Relay did not confirm bootstrap completion.');
        const sequence=Number(completed[0].relay_sequence);
        if(!Number.isSafeInteger(sequence)||sequence<0)throw new Error('Relay returned an unsafe bootstrap cursor.');
        const completedStoreId=barrier.storeId;
        barrier=null;
        return {version:1,complete:true,storeId:completedStoreId,snapshotId,
          createdAt:new Date(createdAt).toISOString(),sequence};
      }
    });
    return snapshot;
  }catch(error){
    if(barrier){
      try{await relayRequest(config,'rpc/abort_mobile_bootstrap',{method:'POST',
        body:JSON.stringify({p_store_id:barrier.storeId,p_bootstrap_token:barrier.token})});}catch{}
    }
    console.warn('[sync-relay] coordinated bootstrap unavailable; serving a non-cursor snapshot:',error?.message||error);
    return createMobileBootstrapSnapshot({can});
  }finally{
    try{await releaseWorkerLock(workerLock);}catch(error){console.error('[sync-relay] bootstrap worker lock release failed:',error?.message||error);}
    running=false;
  }
}

async function runBatch() {
  const config=relayConfig();
  if(!config||running)return;
  running=true;
  let workerLock=null;
  try{
    const identity=await query('SELECT store_id FROM store_sync_identity WHERE singleton=TRUE');
    const storeId=identity.rows[0]?.store_id;
    if(!storeId)return;
    workerLock=await acquireWorkerLock(storeId);
    if(!workerLock)return;
    let inboundBlocked=false;
    try{
      await receiveBatch(config);
      const processed=await processSyncInbox(BATCH_SIZE);
      if(processed.applied||processed.conflicts||processed.failed){
        console.log('[sync-relay] inbound processing:',processed);
      }
      const unresolved=await query(
        "SELECT COUNT(*)::bigint AS count FROM sync_inbox WHERE store_id=$1 AND status IN ('received','failed','conflict')",
        [storeId]
      );
      inboundBlocked=Number(unresolved.rows[0]?.count||0)>0;
    }catch(error){
      inboundBlocked=true;
      console.error('[sync-relay] inbound receive/process failed; outbound paused:',error?.message||error);
    }
    if(inboundBlocked){
      console.error('[sync-relay] outbound paused until the inbound sequence is fully applied.');
      return;
    }

    const result=await query("SELECT id,store_id,device_id,operation_id,sequence,entity_type,entity_id,\n             event_type,schema_version,aggregate_version,payload,actor_user_id,created_at,\n             status,next_attempt_at FROM sync_outbox WHERE store_id=$1 AND status <> 'sent' ORDER BY sequence LIMIT $2",[storeId,BATCH_SIZE]);

    for(const event of result.rows){
      if(event.status!=='pending'){
        console.error('[sync-relay] outbound queue blocked at sequence '+event.sequence+' (status='+event.status+').');
        break;
      }
      if(new Date(event.next_attempt_at).getTime()>Date.now())break;
      try{
        const relayed=await deliver(config,event);
        const mapping=await query("SELECT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='sync_outbox' AND column_name='relay_sequence') AS enabled");
        if(mapping.rows[0]?.enabled){
          await query("UPDATE sync_outbox SET status='sent',relay_sequence=$2::bigint,attempts=attempts+1,sent_at=now(),last_error=NULL WHERE id=$1 AND status='pending'",[event.id,String(relayed.sequence)]);
        }else{
          await query("UPDATE sync_outbox SET status='sent',attempts=attempts+1,sent_at=now(),last_error=NULL WHERE id=$1 AND status='pending'",[event.id]);
        }
      }catch(error){
        const message=String(error?.message||error).slice(0,2000);
        await query("UPDATE sync_outbox SET attempts=attempts+1,next_attempt_at=now()+LEAST(3600,POWER(2,LEAST(attempts,10))::integer)*interval '1 second',last_error=$2 WHERE id=$1 AND status='pending'",[event.id,message]);
        console.error('[sync-relay] delivery failed for '+event.operation_id+': '+message);
        break;
      }
    }
  }catch(error){
    console.error('[sync-relay] worker error:',error?.message||error);
  }finally{
    try{await releaseWorkerLock(workerLock);}catch(error){console.error('[sync-relay] worker lock release failed:',error?.message||error);}
    running=false;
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
