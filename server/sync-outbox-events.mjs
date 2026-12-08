import { createOperationId } from './sync-identity.mjs';

export async function enqueueLocalSyncEventTx(client, syncContext, {
  entityType, entityId, eventType, payload, userId = null
}) {
  if (!syncContext || syncContext.suppressOutbox === true) return null;
  const deviceId = String(syncContext.deviceId || '').trim();
  const operationId = String(syncContext.operationId || createOperationId()).trim();
  if (!deviceId || !operationId) throw new Error('Invalid local sync context for outbox event.');
  const result = await client.query(
    `SELECT * FROM enqueue_sync_outbox($1,$2,$3,$4,$5,$6::jsonb,$7,NULL)`,
    [deviceId,operationId,entityType,String(entityId),eventType,JSON.stringify(payload),userId||null]
  );
  return result.rows[0] || null;
}
