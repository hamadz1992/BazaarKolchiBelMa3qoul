
import crypto from 'node:crypto';
import { query } from './db.mjs';

let cachedDeviceId = null;

export async function getWindowsDeviceId() {
  if (cachedDeviceId) return cachedDeviceId;

  const result = await query(`
    SELECT store_id
    FROM store_sync_identity
    WHERE singleton = TRUE
  `);

  const storeId = result.rows[0]?.store_id;

  if (!storeId) {
    throw new Error('Store sync identity is missing.');
  }

  cachedDeviceId = `windows-${storeId}`;
  return cachedDeviceId;
}

export function createOperationId() {
  return crypto.randomUUID();
}

export async function createLocalSyncContext(operationId = null) {
  return {
    deviceId: await getWindowsDeviceId(),
    operationId: operationId || createOperationId(),
    origin: 'windows',
    suppressOutbox: false
  };
}

export function createIncomingSyncContext(deviceId, operationId) {
  return {
    deviceId: String(deviceId || '').trim(),
    operationId: String(operationId || '').trim(),
    origin: 'remote',
    suppressOutbox: true
  };
}
