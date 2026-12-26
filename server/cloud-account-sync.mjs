import { latestPhoneSeenAt } from './watchdog-core.mjs';
import { createBackup } from './backup.mjs';
import { pairingUserProblem } from './pairing-guard.mjs';
import crypto from 'node:crypto';
import os from 'node:os';
import { query, withTransaction } from './db.mjs';
import { listProducts } from './products.mjs';
import { listCustomers, listDebtors } from './customers.mjs';
import { listSales } from './sales.mjs';
import { listExpenses } from './expenses.mjs';
import { listMovements } from './inventory.mjs';
import { listCategories, listUnits } from './catalog.mjs';
import { getSettings } from './settings.mjs';
import { applySyncOperation, SYNC_PERMISSIONS } from './sync.mjs';
import { processRelayEventBatch } from './relay-event-processing.mjs';
import { getRelayEventDependencyBlockers } from './relay-event-dependencies.mjs';
import { getUserPermissions } from './auth.mjs';
import { createUploadTracker, snapshotFingerprint } from './snapshot-change.mjs';
import { canonical, diffSnapshot } from './snapshot-delta.mjs';
import { createSnapshotUploadPlan, iterateSnapshotUploadChunks } from './snapshot-chunks.mjs';
import { createCloudCopyCache } from './cloud-copy-cache.mjs';

function isUuidV4(value) {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}
function isUuid(value) {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}
const CLOUD_FUNCTION = '/functions/v1/payzina-sync-relay';
// Registration is an enrollment operation, not a periodic sync operation.
let registrationRetryAfter = 0;
const uploads = createUploadTracker();
// What the cloud holds, as far as this process knows: the base for sending changes only.
let cloudCopy = null;
const cloudCopyCache = createCloudCopyCache();
let cloudCopyLoaded = false;
async function restoreCloudCopy(storeId) {
  if (cloudCopyLoaded && cloudCopy?.storeId === String(storeId)) return cloudCopy;
  cloudCopyLoaded = true;
  const restored = await cloudCopyCache.load(storeId);
  cloudCopy = restored || null;
  return cloudCopy;
}
async function persistCloudCopy(copy) {
  // A successful cloud upload is not enough to claim restart-safe delta sync:
  // the exact comparison base must also be durable on this Windows installation.
  await cloudCopyCache.save(copy);
}
function cloudConfig() {
  const baseUrl = String(process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const legacySecret = String(process.env.PAYZINA_CLOUD_SYNC_SECRET || process.env.BAZAAR_CLOUD_SYNC_SECRET || '');
  const installationSecret = String(process.env.BAZAAR_CLOUD_INSTALLATION_SECRET || '');
  return baseUrl && (legacySecret || installationSecret)
    ? { baseUrl, legacySecret, installationSecret }
    : null;
}
async function readLocalStoreIdentity() {
  const result = await query(`
    SELECT i.installation_id,i.store_key,i.store_name,i.store_id,i.owner_user_id,i.registration_state,
           s.store_name AS configured_store_name,
           (SELECT u.id FROM users u WHERE u.username='admin' LIMIT 1) AS local_admin_id
    FROM cloud_store_identity i CROSS JOIN store_settings s
    WHERE i.singleton=true AND s.id=1
  `);
  const row = result.rows[0];
  if (!row) throw new Error('هوية تثبيت المحل غير مهيأة. شغّل تحديث قاعدة البيانات أولاً.');
  // The registered store_key is the immutable tenant-routing identity.
  // store_name and store_settings.store_name are display/configuration values
  // and may legitimately differ after a later rename. Never derive a
  // registered tenant key from either mutable display value.
  const persistedStoreKey = String(row.store_key || '').normalize('NFKC').trim().replace(/\s+/gu,' ').toLocaleLowerCase('und');
  if (row.registration_state === 'registered' && !persistedStoreKey) {
    throw new Error('هوية المتجر المسجلة لا تحتوي المفتاح المرجعي؛ أوقفنا المزامنة لحماية بيانات المتجر.');
  }
  const configuredStoreName = String(row.store_name || row.configured_store_name || '').normalize('NFKC').trim().replace(/\s+/gu,' ');
  const storeName = persistedStoreKey || configuredStoreName;
  const storeKey = persistedStoreKey || storeName.toLocaleLowerCase('und');
  const ownerSourceUserId = String(row.owner_user_id || row.local_admin_id || '');
  const installationId = String(row.installation_id || '');
  const storeId = row.store_id == null ? null : String(row.store_id);
  if (storeName.length < 2 || !ownerSourceUserId) throw new Error('يجب تحديد اسم المحل والتأكد من وجود حساب admin المحلي.');
  if (!isUuidV4(installationId)) throw new Error('بصمة تثبيت هذا الجهاز غير صالحة. أوقفنا المزامنة لحماية بيانات المتجر.');
  if (storeId && !isUuidV4(storeId)) throw new Error('بصمة المتجر السحابية غير صالحة. أوقفنا المزامنة لمنع ربط البيانات بمتجر آخر.');
  return { installationId, storeName, storeKey, ownerSourceUserId, storeId, registrationState:row.registration_state };
}
async function ensureCloudStoreRegistered() {
  const identity = await readLocalStoreIdentity();
  // Once this installation has a confirmed cloud binding, never enroll it again.
  // Account synchronization and snapshot/event sync continue independently.
  if (identity.storeId && identity.registrationState === 'registered') {
    return { registered:true, storeId:identity.storeId, storeName:identity.storeName, alreadyRegistered:true };
  }
  // A rate-limited enrollment must not be retried on every sync cycle.
  if (Date.now() < registrationRetryAfter) {
    return { skipped:true, reason:'Cloud store enrollment is temporarily rate-limited' };
  }
  const config = cloudConfig();
  const windowsDeviceInfo = {
    hostname: os.hostname().slice(0, 120), platform: process.platform,
    osRelease: os.release().slice(0, 80), architecture: os.arch(), runtime: process.version
  };
  const registrationPayload = {
    storeName:identity.storeName, installationId:identity.installationId,
    ownerSourceUserId:identity.ownerSourceUserId,
    deviceInfo: windowsDeviceInfo,
    deviceFingerprint: crypto.createHash('sha256')
      .update([identity.installationId, windowsDeviceInfo.platform, windowsDeviceInfo.osRelease, windowsDeviceInfo.architecture].join('|'))
      .digest('hex')
  };
  // Enroll the per-installation credential even when the legacy shared secret
  // is still configured. The relay accepts the legacy signature for enrollment,
  // then uses this private credential for subsequent requests.
  if (config?.installationSecret) {
    registrationPayload.installationSecret = config.installationSecret;
    if (identity.storeId) registrationPayload.legacyStoreId = identity.storeId;
  }
  let registered;
  try {
    registered = await signedCloudRequest('register_store', registrationPayload);
    registrationRetryAfter = 0;
  } catch (error) {
    if (/register_store failed \(429\)/.test(String(error?.message || error))) {
      // The server enforces an hourly per-IP enrollment limit. Back off for
      // one hour instead of repeatedly consuming the same limit every cycle.
      registrationRetryAfter = Date.now() + 60 * 60 * 1000;
      return { skipped:true, reason:'Cloud store enrollment is temporarily rate-limited' };
    }
    throw error;
  }
  if (registered.skipped) return registered;
  const storeId = String(registered.storeId || '');
  if (!storeId) throw new Error('خدمة السحابة لم تُرجع معرّف المتجر.');
  await query(`UPDATE cloud_store_identity SET store_key=$1,store_name=$2,store_id=$3,owner_user_id=$4,
    registration_state='registered',registered_at=COALESCE(registered_at,now()),updated_at=now() WHERE singleton=true`,
    [identity.storeKey,identity.storeName,storeId,identity.ownerSourceUserId]);
  return { registered:true,storeId,storeName:identity.storeName };
}
async function signedCloudRequest(action, extra = {}) {
  const config = cloudConfig();
  if (!config) return { skipped: true, reason: 'Cloud sync environment is not configured' };
  const identity = action === 'register_store' ? {} : await readLocalStoreIdentity();
  const body = JSON.stringify({ action, ...(action === 'register_store' ? {} : {
    storeName:identity.storeName, installationId:identity.installationId, ownerSourceUserId:identity.ownerSourceUserId
  }), ...extra });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = crypto.randomBytes(24).toString('base64url');
  // Prefer the installation-bound credential. If this installation has not
  // enrolled it yet, retry a 401 once with the legacy shared secret. Each
  // attempt gets a fresh nonce so a rejected signature cannot poison a retry.
  const signingKeys = [...new Set([config.installationSecret, config.legacySecret].filter(Boolean))];
  let response;
  for (let index = 0; index < signingKeys.length; index += 1) {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const nonce = crypto.randomBytes(24).toString('base64url');
    const signature = crypto.createHmac('sha256', signingKeys[index])
      .update(timestamp + '.' + nonce + '.' + body, 'utf8').digest('hex');
    response = await fetch(config.baseUrl + CLOUD_FUNCTION, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Bazaar-Timestamp': timestamp, 'X-Bazaar-Nonce': nonce, 'X-Bazaar-Signature': signature },
      body,
      signal: AbortSignal.timeout(45000)
    });
    if (response.status !== 401 || index === signingKeys.length - 1) break;
  }
  const responseText = await response.text();
  if (!response.ok) throw new Error('Cloud ' + action + ' failed (' + response.status + '): ' + responseText.slice(0, 300));
  const envelope = JSON.parse(responseText || '{}');
  if (!envelope?.ok) throw new Error('Cloud ' + action + ' returned an unsuccessful response.');
  return envelope.data || {};
}

export async function syncCloudAccounts() {
  if (!cloudConfig()) return { skipped: true, reason: 'Cloud sync environment is not configured' };
  const registration = await ensureCloudStoreRegistered();
  if (registration.skipped) return registration;
  const result = await query(
    "SELECT u.id AS source_user_id,u.username,u.name AS display_name,u.active," +
    "COALESCE((SELECT jsonb_agg(r.name ORDER BY r.name) FROM user_roles ur JOIN roles r ON r.id=ur.role_id WHERE ur.user_id=u.id),'[]'::jsonb) AS roles," +
    "COALESCE((SELECT jsonb_agg(x.code ORDER BY x.code) FROM (SELECT DISTINCT p.code FROM user_roles ur JOIN role_permissions rp ON rp.role_id=ur.role_id JOIN permissions p ON p.id=rp.permission_id WHERE ur.user_id=u.id) x),'[]'::jsonb) AS permissions," +
    "COALESCE(u.updated_at,now()) AS source_updated_at FROM users u WHERE u.password_hash IS NOT NULL ORDER BY u.id"
  );
  const accounts = result.rows.map(row => ({
    source_user_id: row.source_user_id, username: row.username, display_name: row.display_name,
    active: row.active, roles: row.roles, permissions: row.permissions,
    source_updated_at: new Date(row.source_updated_at).toISOString()
  }));
  return signedCloudRequest('sync_accounts', { accounts });
}


export function normalizeRelayOperation(event) {
  const p = event.payload || {};
  const entityType = String(event.entity_type || '');
  if (entityType === 'product') {
    const product = p.product || {};
    if (event.event_type === 'product.deleted') return { entityType: 'product_delete', payload: { id: product.id || event.entity_id } };
    return { entityType: event.event_type === 'product.updated' ? 'product_update' : entityType, payload: {
      id: product.id, name: product.name, barcode: product.barcode,
      barcodes: p.barcodes || [], categoryId: product.category_id, unitId: product.unit_id,
      purchasePrice: product.purchase_price, salePrice: product.sale_price,
      stock: product.current_stock, minimumStock: product.minimum_stock, active: product.active,
      openingStockMovementId: p.openingStockMovement?.id,
      keepStock: p.keepStock === true
    }};
  }
  if (entityType === 'customer') {
    const customer = p.customer || {};
    return { entityType: event.event_type === 'customer.updated' ? 'customer_update' : entityType, payload: {
      id: customer.id, name: customer.name, phone: customer.phone,
      address: customer.address, note: customer.note
    }};
  }
  if (entityType === 'sale') {
    const sale = p.sale || {};
    const items = Array.isArray(p.items) ? p.items : [];
    const paid = Number(sale.paid || 0);
    return { entityType, payload: {
      id: sale.id, invoiceNumber: sale.invoice_number, customerId: sale.customer_id,
      paymentMethod: sale.payment_method || 'cash', discount: Number(sale.discount || 0), paid,
      payments: (Array.isArray(p.payments) ? p.payments : []).map(payment => ({
        id: payment.id, method: payment.method, amount: Number(payment.amount || 0)
      })),
      items: items.map(item => ({
        saleItemId: item.saleItemId, productId: item.productId, name: item.name,
        barcode: item.barcode, unitPrice: item.unitPrice, purchasePrice: item.purchasePrice,
        quantity: item.quantity, itemType: item.itemType
      }))
    }};
  }
  if (entityType === 'settings') {
    if (event.event_type === 'settings.store.updated') {
      return { entityType: 'settings_update', payload: { section: 'store', store: p.store || {} } };
    }
    if (event.event_type === 'settings.stagnant.updated') {
      return { entityType: 'settings_update', payload: { section: 'stagnant', stagnant: p.stagnant || {} } };
    }
    if (event.event_type === 'settings.zakat.updated') {
      return { entityType: 'settings_update', payload: { section: 'zakat', zakat: p.zakat || {} } };
    }
    throw Object.assign(new Error('Unsupported cloud relay settings event.'), { statusCode: 400 });
  }
  if (entityType === 'expense') {
    const expense = p.expense || {};
    if (event.event_type === 'expense.cancelled') return { entityType: 'expense_delete', payload: { id: expense.id || event.entity_id } };
    return { entityType, payload: {
      expenseId: expense.id, amount: expense.amount, category: expense.category,
      note: expense.note, createdAt: expense.created_at
    }};
  }
  if (entityType === 'supplier') {
    const supplier = p.supplier || p;
    return { entityType, payload: { id: supplier.id, name: supplier.name, phone: supplier.phone || null } };
  }
  if (entityType === 'supplier_debt' || entityType === 'supplier_payment') {
    const row = p.debt || p.payment || p;
    return { entityType, payload: {
      id: row.id, supplierId: p.supplierId || row.supplier_id || row.supplierId,
      amount: Number(row.amount || 0), note: row.note || null
    }};
  }
  if (entityType === 'customer_payment') {
    const payment = p.payment || {};
    return { entityType, payload: {
      customerId: p.customerId, paymentId: payment.id, amount: payment.amount, note: payment.note
    }};
  }
  if (entityType === 'return') {
    const ret = p.return || {};
    const refundMethod = String(p.refundMethod || ret.refund_method || '').trim().toLowerCase();
    if (!['cash', 'card', 'transfer', 'customer_balance', 'legacy'].includes(refundMethod)) {
      throw Object.assign(new Error('Cloud relay return is missing a supported refund method.'), { statusCode: 400 });
    }
    return { entityType, payload: {
      returnId: ret.id, saleId: p.saleId || ret.sale_id,
      items: (Array.isArray(p.items) ? p.items : []).map(item => ({
        saleItemId: item.saleItemId, quantity: item.quantity
      })),
      reason: ret.reason || null,
      refundMethod
    }};
  }
  throw new Error('Unsupported cloud relay entity type: ' + entityType);
}

// A process-local RSA keypair keeps temporary credentials decryptable only by
// the currently running Windows installation. A restart rotates the key and
// invalidates any unclaimed encrypted request from the previous process.
const passwordResetKeyPair = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
});
const passwordResetPublicKeyFingerprint = crypto.createHash('sha256')
  .update(passwordResetKeyPair.publicKey, 'utf8').digest('hex');
let passwordResetKeyRegistered = false;
let passwordResetRetryAfter = 0;

export async function processCloudPasswordResetRequests() {
  if (!cloudConfig()) return { skipped:true, reason:'Cloud sync environment is not configured' };
  if (Date.now() < passwordResetRetryAfter) return { skipped:true, reason:'Password reset relay is waiting for retry' };
  if (!passwordResetKeyRegistered) {
    try {
      await signedCloudRequest('register_password_reset_key', {
        publicKey: passwordResetKeyPair.publicKey,
        keyFingerprint: passwordResetPublicKeyFingerprint
      });
      passwordResetKeyRegistered = true;
    } catch (error) {
      passwordResetRetryAfter = Date.now() + 60 * 1000;
      console.warn('[cloud-password-reset] key registration unavailable; ordinary sync continues');
      return { skipped:true, reason:'Password reset key registration unavailable' };
    }
  }
  let pulled;
  try {
    pulled = await signedCloudRequest('pull_password_reset_requests', {
      keyFingerprint: passwordResetPublicKeyFingerprint, limit: 3
    });
    passwordResetRetryAfter = 0;
  } catch (error) {
    passwordResetRetryAfter = Date.now() + 60 * 1000;
    console.warn('[cloud-password-reset] request queue unavailable; ordinary sync continues');
    return { skipped:true, reason:'Password reset queue unavailable' };
  }
  const requests = Array.isArray(pulled) ? pulled : Array.isArray(pulled.requests) ? pulled.requests : [];
  let completed = 0, failed = 0;
  for (const request of requests) {
    const requestId = String(request?.id || '');
    const sourceUserId = String(request?.source_user_id || request?.sourceUserId || '');
    if (!isUuidV4(requestId) || !isUuid(sourceUserId)) continue;
    let status = 'completed', errorCode = null;
    try {
      if (String(request.key_fingerprint || '') !== passwordResetPublicKeyFingerprint) {
        throw Object.assign(new Error('RESET_KEY_MISMATCH'), { code:'RESET_KEY_MISMATCH' });
      }
      const encoded = String(request.encrypted_password || '');
      if (!/^[A-Za-z0-9_-]{300,1200}$/.test(encoded)) {
        throw Object.assign(new Error('RESET_CIPHERTEXT_INVALID'), { code:'RESET_CIPHERTEXT_INVALID' });
      }
      const temporaryPassword = crypto.privateDecrypt({
        key: passwordResetKeyPair.privateKey,
        padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
        oaepHash: 'sha256'
      }, Buffer.from(encoded, 'base64url')).toString('utf8');
      if (!/^\d{4,15}$/.test(temporaryPassword)) {
        throw Object.assign(new Error('RESET_PASSWORD_INVALID'), { code:'RESET_PASSWORD_INVALID' });
      }
      await withTransaction(async client => {
        const target = await client.query(
          'SELECT id FROM users WHERE id=$1 AND active=true FOR UPDATE',
          [sourceUserId]
        );
        if (!target.rows[0]) throw Object.assign(new Error('RESET_ACCOUNT_NOT_FOUND'), { code:'RESET_ACCOUNT_NOT_FOUND' });
        const salt = crypto.randomBytes(16).toString('hex');
        const passwordHash = 'scrypt:' + salt + ':' +
          crypto.scryptSync(temporaryPassword, salt, 64).toString('hex');
        await client.query(
          'UPDATE users SET password_hash=$2,password_changed_at=now() WHERE id=$1',
          [sourceUserId, passwordHash]
        );
        await client.query(
          `INSERT INTO user_password_reset_state(user_id,must_change_password,temporary_password_expires_at,updated_at)
           VALUES($1,true,now()+interval '30 minutes',now())
           ON CONFLICT(user_id) DO UPDATE SET must_change_password=true,
             temporary_password_expires_at=now()+interval '30 minutes',updated_at=now()`,
          [sourceUserId]
        );
        await client.query('DELETE FROM auth_sessions WHERE user_id=$1', [sourceUserId]);
      });
    } catch (error) {
      status = 'failed';
      errorCode = String(error?.code || 'RESET_APPLY_FAILED').slice(0,80);
      console.error('[cloud-password-reset] request failed:', errorCode);
    }
    try {
      await signedCloudRequest('complete_password_reset_request', {
        requestId, keyFingerprint:passwordResetPublicKeyFingerprint, status, errorCode
      });
      if (status === 'completed') completed++; else failed++;
    } catch (error) {
      console.error('[cloud-password-reset] unable to report request result:', error?.message || error);
    }
  }
  return { processed:completed+failed, completed, failed };
}

export async function processMobileBackupRequests() {
  if (!cloudConfig()) return { skipped: true, reason: 'Cloud sync environment is not configured' };
  const pulled = await signedCloudRequest('pull_mobile_backup_requests', { limit: 3 });
  const requests = Array.isArray(pulled) ? pulled : Array.isArray(pulled.requests) ? pulled.requests : [];
  let completed = 0, failed = 0;
  for (const request of requests) {
    const requestId = String(request?.id || '');
    if (!/^[0-9a-f-]{36}$/i.test(requestId)) continue;
    try {
      const backup = await createBackup();
      await signedCloudRequest('complete_mobile_backup_request', {
        requestId,
        status: 'completed',
        result: { fileName: backup.name, size: Number(backup.size), createdAt: backup.createdAt }
      });
      completed++;
    } catch (error) {
      console.error('[cloud-backup] local backup creation failed:', error?.message || error);
      const message = 'تعذر إنشاء النسخة الاحتياطية على الكمبيوتر.';
      try {
        await signedCloudRequest('complete_mobile_backup_request', {
          requestId, status: 'failed', errorMessage: message
        });
      } catch (reportError) {
        console.error('[cloud-backup] unable to report request failure:', reportError?.message || reportError);
      }
      failed++;
    }
  }
  return { processed: completed + failed, completed, failed };
}

export async function syncCloudEventsFromRelay({ throughSequence = null } = {}) {
  if (!cloudConfig()) return { skipped: true, reason: 'Cloud sync environment is not configured' };
  const identity = await readLocalStoreIdentity();
  if (!identity.storeId) throw new Error('Cloud relay pull is blocked until this Windows installation is bound to a store ID.');
  let applied = 0, pages = 0, hasMore = false, lastSequence = 0;
  while (pages < 25) {
    const pulled = await signedCloudRequest('pull_windows_events', { limit: 100, throughSequence });
    if (pulled.skipped) return pulled;
    lastSequence = Math.max(lastSequence, Number(pulled.after || 0));
    const events = Array.isArray(pulled.events) ? pulled.events : [];
    if (!events.length) break;
    const batch = await processRelayEventBatch({
      events,
      storeId: identity.storeId,
      applyEvent: async event => {
        const sequence = Number(event.sequence);
        const deviceId = String(event.device_id || `__invalid_device_${sequence}`).slice(0, 120);
        const operationId = String(event.operation_id || `__invalid_operation_${sequence}`).slice(0, 160);
        const existing = await query(
          'SELECT status,next_attempt_at FROM sync_inbox WHERE store_id=$1 AND source_device_id=$2 AND operation_id=$3',
          [identity.storeId, deviceId, operationId]
        );
        const prior = existing.rows[0];
        if (prior?.status === 'failed' && new Date(prior.next_attempt_at).getTime() > Date.now()) {
          throw Object.assign(new Error('Cloud relay event is waiting for its scheduled retry.'), { code: 'RELAY_RETRY_DEFERRED' });
        }

        const entityType = String(event.entity_type || '__invalid__').slice(0, 80);
        const eventType = String(event.event_type || '__invalid__').slice(0, 80);
        const actorUserId = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(event.actor_user_id || ''))
          ? String(event.actor_user_id) : null;
        const sourceCreatedAt = event.created_at && Number.isFinite(Date.parse(String(event.created_at)))
          ? new Date(String(event.created_at)).toISOString() : null;
        const schemaVersion = Number.isSafeInteger(Number(event.schema_version)) && Number(event.schema_version) > 0
          ? Number(event.schema_version) : 1;
        const aggregateVersion = Number.isSafeInteger(Number(event.aggregate_version)) && Number(event.aggregate_version) >= 0
          ? Number(event.aggregate_version) : null;
        const payloadJson = JSON.stringify(event.payload ?? {});
        await query(`
          INSERT INTO sync_inbox(
            store_id,source_device_id,operation_id,sequence,entity_type,entity_id,event_type,
            schema_version,aggregate_version,payload,actor_user_id,source_created_at,status,next_attempt_at
          ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12,'received',now())
          ON CONFLICT (store_id,source_device_id,operation_id) DO UPDATE SET
            sequence=EXCLUDED.sequence,entity_type=EXCLUDED.entity_type,entity_id=EXCLUDED.entity_id,
            event_type=EXCLUDED.event_type,schema_version=EXCLUDED.schema_version,
            aggregate_version=EXCLUDED.aggregate_version,payload=EXCLUDED.payload,
            actor_user_id=EXCLUDED.actor_user_id,source_created_at=EXCLUDED.source_created_at,
            status='received',next_attempt_at=now(),last_error=NULL
        `, [
          identity.storeId,deviceId,operationId,sequence,entityType,
          event.entity_id == null ? null : String(event.entity_id).slice(0,160),
          eventType,schemaVersion,aggregateVersion,payloadJson,actorUserId,sourceCreatedAt
        ]);

        const unresolvedResult = await query(`
          SELECT sequence,entity_type,entity_id,event_type,payload,status,last_error
          FROM sync_inbox
          WHERE store_id=$1 AND sequence<$2
            AND (status='failed' OR (status='conflict' AND last_error LIKE 'RELAY_DEPENDENCY:%'))
          ORDER BY sequence
        `, [identity.storeId,sequence]);
        const dependencyBlockers = getRelayEventDependencyBlockers(event, unresolvedResult.rows);
        let dependencyBlocker = null;
        for (const candidate of dependencyBlockers) {
          if (candidate.resolvable) {
            const table = ({ product:'products', customer:'customers', supplier:'suppliers' })[candidate.resolverEntityType];
            const exists = table
              ? await query(`SELECT id FROM ${table} WHERE id=$1 LIMIT 1`, [candidate.id])
              : { rows: [] };
            if (!exists.rows[0]) continue;
          }
          dependencyBlocker = candidate;
          break;
        }
        if (dependencyBlocker) {
          const dependencyMessage = `RELAY_DEPENDENCY: waiting for event ${dependencyBlocker.sequence} (${dependencyBlocker.key})`;
          await query(`
            UPDATE sync_inbox SET status='conflict',next_attempt_at=now()+interval '5 seconds',last_error=$4
            WHERE store_id=$1 AND source_device_id=$2 AND operation_id=$3
          `, [identity.storeId,deviceId,operationId,dependencyMessage]);
          throw Object.assign(new Error(dependencyMessage), { code:'RELAY_DEPENDENCY_DEFERRED' });
        }

        const requiredPermission = event.event_type === 'product.deleted' ? 'products.delete'
          : event.event_type === 'product.updated' ? 'products.update'
          : event.event_type === 'customer.updated' ? 'customers.update'
          : event.event_type === 'expense.cancelled' ? 'expenses.delete'
          : entityType === 'settings' ? 'settings.manage' : SYNC_PERMISSIONS[entityType];
        const userId = String(event.actor_user_id || '');
        if (!requiredPermission || !actorUserId || !event.device_id || !event.operation_id) {
          throw new Error('Cloud relay event is missing its actor or operation identity.');
        }
        const actor = await query('SELECT active FROM users WHERE id=$1',[userId]);
        if (!actor.rows[0]?.active) throw new Error('Cloud relay event actor is no longer active.');
        const permissions = await getUserPermissions(userId);
        if (!permissions.has(requiredPermission)) throw new Error('Cloud relay event actor no longer has ' + requiredPermission + '.');
        const normalized = normalizeRelayOperation(event);
        await applySyncOperation({
          deviceId: String(event.device_id), operationId: String(event.operation_id),
          entityType: normalized.entityType, payload: normalized.payload, userId
        });
        await query(`
          UPDATE sync_inbox SET status='applied',attempts=attempts+1,next_attempt_at=now(),
            last_error=NULL,applied_at=now()
          WHERE store_id=$1 AND source_device_id=$2 AND operation_id=$3
        `, [identity.storeId,deviceId,operationId]);
      },
      acknowledgeEvent: sequence => signedCloudRequest('ack_windows_events', { sequence }),
      recordFailure: async (event,error) => {
        const sequence = Number(event?.sequence);
        if (!Number.isSafeInteger(sequence) || sequence <= 0) {
          console.error('[BAZAAR-SYNC-RELAY-EVENT]', JSON.stringify({
            stage:'failure_recording_skipped', reason:'invalid_sequence',
            storeId:identity.storeId, at:new Date().toISOString()
          }));
          return;
        }
        const deviceId = String(event?.device_id || `__invalid_device_${sequence}`).slice(0,120);
        const operationId = String(event?.operation_id || `__invalid_operation_${sequence}`).slice(0,160);
        const entityType = String(event?.entity_type || '__invalid__').slice(0,80);
        const eventType = String(event?.event_type || '__invalid__').slice(0,80);
        const actorUserId = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(event?.actor_user_id || ''))
          ? String(event.actor_user_id) : null;
        const sourceCreatedAt = event?.created_at && Number.isFinite(Date.parse(String(event.created_at)))
          ? new Date(String(event.created_at)).toISOString() : null;
        const schemaVersion = Number.isSafeInteger(Number(event?.schema_version)) && Number(event.schema_version) > 0
          ? Number(event.schema_version) : 1;
        const aggregateVersion = Number.isSafeInteger(Number(event?.aggregate_version)) && Number(event.aggregate_version) >= 0
          ? Number(event.aggregate_version) : null;
        const errorMessage = String(error?.message || error || 'Unknown relay event failure').slice(0,1000);
        await query(`
          INSERT INTO sync_inbox(
            store_id,source_device_id,operation_id,sequence,entity_type,entity_id,event_type,
            schema_version,aggregate_version,payload,actor_user_id,source_created_at,
            status,attempts,next_attempt_at,last_error
          ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12,'failed',1,now()+interval '5 seconds',$13)
          ON CONFLICT (store_id,source_device_id,operation_id) DO UPDATE SET
            sequence=EXCLUDED.sequence,entity_type=EXCLUDED.entity_type,entity_id=EXCLUDED.entity_id,
            event_type=EXCLUDED.event_type,schema_version=EXCLUDED.schema_version,
            aggregate_version=EXCLUDED.aggregate_version,payload=EXCLUDED.payload,
            actor_user_id=EXCLUDED.actor_user_id,source_created_at=EXCLUDED.source_created_at,
            status='failed',attempts=sync_inbox.attempts+1,
            next_attempt_at=now()+make_interval(secs => LEAST(1800, 5 * power(2, LEAST(sync_inbox.attempts,8))::integer)),
            last_error=EXCLUDED.last_error
        `, [
          identity.storeId,deviceId,operationId,sequence,entityType,
          event?.entity_id == null ? null : String(event.entity_id).slice(0,160),
          eventType,schemaVersion,aggregateVersion,JSON.stringify(event?.payload ?? {}),
          actorUserId,sourceCreatedAt,errorMessage
        ]);
      }
    });
    applied += batch.applied;
    lastSequence = Math.max(lastSequence, Number(batch.lastSequence || 0));
    if (batch.blocked) {
      const warning = {
        storeId:identity.storeId,sequence:batch.blocked.sequence,stage:batch.blocked.stage,
        code:batch.blocked.code,locallyApplied:batch.locallyApplied,deferred:batch.deferred,
        lastAcknowledgedSequence:lastSequence,at:new Date().toISOString()
      };
      console.warn('[BAZAAR-SYNC-RELAY-EVENT]', JSON.stringify({ stage:'isolated_gap', ...warning }));
      return {
        applied, locallyApplied:batch.locallyApplied, deferred:batch.deferred,
        pages:pages+1,lastSequence,blocked:batch.blocked
      };
    }
    pages++;
    hasMore = events.length === 100;
    if (!hasMore) break;
  }
  if (hasMore) throw new Error('Cloud relay backlog exceeds 2500 events; snapshot is paused until the backlog is drained.');
  return { applied, pages, lastSequence };
}
async function readSnapshotData() {
  return withTransaction(async client => {
    await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const run = (sql, params) => client.query(sql, params);
    // A pg Client can execute only one query at a time. Keep every read on this
    // transaction connection sequential while preserving the REPEATABLE READ snapshot.
    const serverTime = (await run('SELECT now() AS server_time')).rows[0]?.server_time || new Date().toISOString();
    const independentCountResult = await run(`
      SELECT
        (SELECT count(*)::int FROM products) AS products,
        (SELECT count(*)::int FROM customers) AS customers,
        (SELECT count(*)::int FROM sales) AS sales,
        (SELECT count(*)::int FROM sale_items) AS "saleItems",
        (SELECT count(*)::int FROM payments) AS payments,
        (SELECT count(*)::int FROM returns) AS returns,
        (SELECT count(*)::int FROM return_items) AS "returnItems",
        (SELECT count(*)::int FROM customer_payments) AS "customerPayments",
        (SELECT count(*)::int FROM customer_payment_allocations) AS "customerPaymentAllocations",
        (SELECT count(*)::int FROM stock_movements) AS "inventoryMovements",
        (SELECT count(*)::int FROM expenses) AS expenses,
        (SELECT count(*)::int FROM categories WHERE active=true) AS categories,
        (SELECT count(*)::int FROM units WHERE active=true) AS units,
        (SELECT count(*)::int FROM favorite_products) AS "favoriteProducts",
        (SELECT count(*)::int FROM cash_sessions) AS "cashSessions",
        (SELECT count(*)::int FROM cash_movements) AS "cashMovements",
        (SELECT count(*)::int FROM suppliers) AS suppliers,
        (SELECT count(*)::int FROM supplier_debts) AS "supplierDebts",
        (SELECT count(*)::int FROM supplier_payments) AS "supplierPayments",
        (SELECT count(*)::int FROM sale_revisions) AS "saleRevisions",
        (SELECT count(*)::int FROM product_barcodes) AS "productBarcodes",
        (
          COALESCE((SELECT sum(pg_column_size(t)) FROM products t),0) +
          COALESCE((SELECT sum(pg_column_size(t)) FROM customers t),0) +
          COALESCE((SELECT sum(pg_column_size(t)) FROM sales t),0) +
          COALESCE((SELECT sum(pg_column_size(t)) FROM sale_items t),0) +
          COALESCE((SELECT sum(pg_column_size(t)) FROM payments t),0) +
          COALESCE((SELECT sum(pg_column_size(t)) FROM returns t),0) +
          COALESCE((SELECT sum(pg_column_size(t)) FROM return_items t),0) +
          COALESCE((SELECT sum(pg_column_size(t)) FROM customer_payments t),0) +
          COALESCE((SELECT sum(pg_column_size(t)) FROM customer_payment_allocations t),0) +
          COALESCE((SELECT sum(pg_column_size(t)) FROM stock_movements t),0) +
          COALESCE((SELECT sum(pg_column_size(t)) FROM expenses t),0) +
          COALESCE((SELECT sum(pg_column_size(t)) FROM categories t),0) +
          COALESCE((SELECT sum(pg_column_size(t)) FROM units t),0) +
          COALESCE((SELECT sum(pg_column_size(t)) FROM favorite_products t),0) +
          COALESCE((SELECT sum(pg_column_size(t)) FROM cash_sessions t),0) +
          COALESCE((SELECT sum(pg_column_size(t)) FROM cash_movements t),0) +
          COALESCE((SELECT sum(pg_column_size(t)) FROM suppliers t),0) +
          COALESCE((SELECT sum(pg_column_size(t)) FROM supplier_debts t),0) +
          COALESCE((SELECT sum(pg_column_size(t)) FROM supplier_payments t),0) +
          COALESCE((SELECT sum(pg_column_size(t)) FROM sale_revisions t),0) +
          COALESCE((SELECT sum(pg_column_size(t)) FROM product_barcodes t),0)
        )::bigint AS "estimatedBytes"
    `);
    const independentCounts = independentCountResult.rows[0] || {};
    const estimatedBytes = Number(independentCounts.estimatedBytes ?? 0);
    if (!Number.isSafeInteger(estimatedBytes) || estimatedBytes < 0 || estimatedBytes > 160 * 1024 * 1024) {
      throw new Error('Cloud snapshot source data exceeds the 160 MB preflight safety limit; no upload was started.');
    }
    const products = await listProducts({ search: '', includeInactive: true }, client);
    const productCount = Number(independentCounts.products ?? -1);
    const customers = (await run('SELECT * FROM customers ORDER BY created_at,id')).rows;
    const salesRows = (await run(`SELECT s.*,COALESCE(c.name,'زبون') AS customer_name,COALESCE(c.is_default,true) AS customer_is_default
      FROM sales s LEFT JOIN customers c ON c.id=s.customer_id ORDER BY s.created_at,s.id`)).rows;
    const expenses = (await run('SELECT * FROM expenses ORDER BY created_at,id')).rows;
    const returns = (await run(`SELECT r.*,COALESCE((SELECT jsonb_agg(to_jsonb(ri) ORDER BY ri.id) FROM return_items ri WHERE ri.return_id=r.id),'[]'::jsonb) AS items
      FROM returns r ORDER BY r.created_at,r.id`)).rows;
    const customerPayments = (await run(`SELECT cp.*,COALESCE((SELECT jsonb_agg(to_jsonb(a) ORDER BY a.sale_id) FROM customer_payment_allocations a WHERE a.customer_payment_id=cp.id),'[]'::jsonb) AS allocations
      FROM customer_payments cp ORDER BY cp.created_at,cp.id`)).rows;
    const inventoryMovements = (await run(`SELECT sm.*,p.name AS product_name,p.barcode FROM stock_movements sm
      LEFT JOIN products p ON p.id=sm.product_id ORDER BY sm.created_at,sm.id`)).rows;
    const categories = (await run('SELECT * FROM categories WHERE active=true ORDER BY name,id')).rows;
    const units = (await run('SELECT * FROM units WHERE active=true ORDER BY name,id')).rows;
    const settings = await getSettings(client);
    const favoriteProducts = (await run('SELECT f.user_id,to_jsonb(p) AS product FROM favorite_products f JOIN products p ON p.id=f.product_id ORDER BY f.created_at,f.user_id,f.product_id')).rows;
    const payments = (await run('SELECT * FROM payments ORDER BY created_at,id')).rows;
    const cashSessions = (await run('SELECT * FROM cash_sessions ORDER BY opened_at,id')).rows;
    const cashMovements = (await run('SELECT * FROM cash_movements ORDER BY created_at,id')).rows;
    const suppliers = (await run('SELECT * FROM suppliers ORDER BY created_at,id')).rows;
    const supplierDebts = (await run('SELECT * FROM supplier_debts ORDER BY created_at,id')).rows;
    const supplierPayments = (await run('SELECT * FROM supplier_payments ORDER BY created_at,id')).rows;
    const saleRevisions = (await run('SELECT * FROM sale_revisions ORDER BY changed_at,id')).rows;
    const productBarcodes = (await run('SELECT * FROM product_barcodes ORDER BY product_id,barcode')).rows;

  if (!Number.isSafeInteger(productCount) || productCount < 0 || products.length !== productCount) {
    throw new Error(`Cloud snapshot product count mismatch: fetched ${products.length}, local database has ${productCount}.`);
  }

  const saleIds = salesRows.map(row => row.id);
  const saleItems = saleIds.length
    ? (await run(`SELECT id,sale_id,product_id,product_name AS name,barcode,unit_price AS price,
        purchase_price,quantity,line_total,item_type
      FROM sale_items WHERE sale_id=ANY($1::uuid[]) ORDER BY sale_id,id`, [saleIds])).rows
    : [];
  // Read independent source-table counts in the same REPEATABLE READ transaction.
  // These counts must not be derived from the arrays being uploaded: otherwise a
  // partial SELECT can make its own truncated payload appear complete.
  const actualCounts = {
    products: products.length,
    customers: customers.length,
    sales: salesRows.length,
    saleItems: saleItems.length,
    payments: payments.length,
    returns: returns.length,
    returnItems: returns.reduce((total, row) => total + (Array.isArray(row.items) ? row.items.length : 0), 0),
    customerPayments: customerPayments.length,
    customerPaymentAllocations: customerPayments.reduce((total, row) => total + (Array.isArray(row.allocations) ? row.allocations.length : 0), 0),
    inventoryMovements: inventoryMovements.length,
    expenses: expenses.length,
    categories: categories.length,
    units: units.length,
    favoriteProducts: favoriteProducts.length,
    cashSessions: cashSessions.length,
    cashMovements: cashMovements.length,
    suppliers: suppliers.length,
    supplierDebts: supplierDebts.length,
    supplierPayments: supplierPayments.length,
    saleRevisions: saleRevisions.length,
    productBarcodes: productBarcodes.length
  };
  const countMismatch = Object.entries(actualCounts).find(([field, actual]) =>
    !Number.isSafeInteger(Number(independentCounts[field])) ||
    Number(independentCounts[field]) < 0 ||
    Number(independentCounts[field]) !== actual
  );
  if (countMismatch) {
    const [field, actual] = countMismatch;
    throw new Error(`Cloud snapshot ${field} count mismatch: fetched ${actual}, local database has ${independentCounts[field]}.`);
  }

  const paymentsBySale = new Map();
  for (const payment of payments) {
    const key = String(payment.sale_id);
    if (!paymentsBySale.has(key)) paymentsBySale.set(key, []);
    paymentsBySale.get(key).push(payment);
  }
  const itemsBySale = new Map();
  for (const item of saleItems) {
    const key = String(item.sale_id);
    if (!itemsBySale.has(key)) itemsBySale.set(key, []);
    itemsBySale.get(key).push(item);
  }
  const sales = salesRows.map(sale => ({
    ...sale,
    items: itemsBySale.get(String(sale.id)) || [],
    payments: paymentsBySale.get(String(sale.id)) || []
  }));

  // Send the independently queried counts, including nested child tables.
  const recordCounts = {
    ...Object.fromEntries(Object.entries(independentCounts).filter(([key]) => key !== 'estimatedBytes').map(([key, value]) => [key, Number(value)]))
  };

  return {
    serverTime: new Date(serverTime).toISOString(), since: null, fullSyncRequired: false,
    products, customers, sales, debtors: await listDebtors(client), expenses,
    favorites: [], favoriteProducts, returns, customerPayments, inventoryMovements,
    categories, units, settings, payments, cashSessions, cashMovements, suppliers,
    supplierDebts, supplierPayments, saleRevisions, productBarcodes, recordCounts
  };
  });
}
// Exactly what would go over the wire, so later comparisons are like for like.
const asSent = value => JSON.parse(JSON.stringify(value));

async function uploadChanges(storeId) {
  const drained = await syncCloudEventsFromRelay();
  const snapshot = asSent(await readSnapshotData());
  const previous = cloudCopy.snapshot;
  const changes = diffSnapshot(previous, snapshot);
  const saved = await signedCloudRequest('patch_snapshot', {
    storeId, baseVersion: cloudCopy.version, relaySequence: drained.lastSequence || 0,
    changes, recordCounts: snapshot.recordCounts, serverTime: snapshot.serverTime,
    ...(canonical(previous.settings) === canonical(snapshot.settings) ? {} : { settings: snapshot.settings })
  });
  const snapshotVersion = Number(saved.snapshotVersion);
  if (!Number.isSafeInteger(snapshotVersion) || snapshotVersion <= 0) {
    throw new Error('Cloud patch response is missing a valid snapshotVersion.');
  }
  cloudCopy = { storeId, version: snapshotVersion, snapshot };
  await persistCloudCopy(cloudCopy);
  uploads.remember(snapshotFingerprint(storeId, snapshot));
  return { synced: true, partial: true, storeId, snapshotVersion, hasCloudCopy: true,
    relayBlocked: drained.blocked || null,
    warning: drained.blocked ? 'توجد عملية مزامنة معلّقة؛ تم رفع البيانات المستقلة دون تجاوز مؤشر التأكيد.' : null,
    counts: Object.fromEntries(Object.entries(changes).map(([name, change]) => [name, change.upsert.length + change.remove.length])) };
}

async function uploadSnapshotInChunks(snapshot, { bootstrapToken, storeId, expectedSnapshotVersion }) {
  const plan = createSnapshotUploadPlan(snapshot);
  const deadline = Date.now() + 12 * 60 * 1000;
  let uploadedChunks = 0;
  for (const chunk of iterateSnapshotUploadChunks(snapshot, plan)) {
    if (Date.now() >= deadline) throw new Error('Cloud snapshot upload exceeded its 12-minute safety deadline.');
    await signedCloudRequest('upload_snapshot_chunk', {
      bootstrapToken, storeId, expectedSnapshotVersion, ...chunk
    });
    uploadedChunks++;
  }
  if (uploadedChunks !== plan.totalChunks) throw new Error('Cloud snapshot upload ended before all chunks were sent.');
  return signedCloudRequest('complete_snapshot_chunks', {
    bootstrapToken, storeId, expectedSnapshotVersion,
    manifest: plan.manifest, totalChunks: plan.totalChunks, totalRows: plan.totalRows
  });
}

async function performCloudStoreSnapshotSync({ skipUnchanged = false } = {}) {
  let fullReason = 'periodic_or_forced_full';
  const identity = await readLocalStoreIdentity();
  await restoreCloudCopy(identity.storeId);
  // Checked before the cloud barrier: an unchanged store sends nothing at all.
  if (skipUnchanged && cloudConfig()) {
    if (!identity.storeId) {
      fullReason = 'missing_store_id';
    } else {
      const currentSnapshot = await readSnapshotData();
      const fingerprint = snapshotFingerprint(identity.storeId, currentSnapshot);
      if (uploads.isCurrent(fingerprint)) return { synced: false, unchanged: true };
      // After a process restart the in-memory upload tracker is empty. Compare
      // against the restored durable base before deciding to patch or upload.
      if (cloudCopy?.storeId === identity.storeId &&
          snapshotFingerprint(identity.storeId, cloudCopy.snapshot) === fingerprint) {
        uploads.remember(fingerprint);
        return { synced: false, unchanged: true, hasCloudCopy: true, snapshotVersion: cloudCopy.version };
      }
      // Changed since the last upload: send only the difference. An unchanged
      // but old copy falls through to the periodic full upload.
      if (cloudCopy?.storeId === identity.storeId && !uploads.matches(fingerprint)) {
        try {
          return await uploadChanges(identity.storeId);
        } catch (error) {
          fullReason = 'delta_upload_failed: ' + String(error?.message || error).slice(0, 180);
          console.warn('[BAZAAR-SYNC-MONITOR]', JSON.stringify({
            device: 'computer', stage: 'delta_upload_fallback', reason: fullReason,
            cloudCopyVersion: Number(cloudCopy?.version || 0), at: new Date().toISOString()
          }));
          cloudCopy = null;
        }
      } else if (!cloudCopy || cloudCopy.storeId !== identity.storeId) {
        fullReason = 'cloud_copy_missing_or_store_mismatch';
      } else if (uploads.matches(fingerprint)) {
        fullReason = 'full_refresh_interval_elapsed';
      }
    }
  } else if (!cloudConfig()) {
    fullReason = 'cloud_not_configured';
  }
  const begun = await signedCloudRequest('begin_snapshot');
  if (begun.skipped) return begun;
  const token = String(begun.bootstrapToken || '');
  const startSequence = Number(begun.startSequence || 0);
  const expectedSnapshotVersion = Number(begun.expectedSnapshotVersion || 0);
  const storeId = String(begun.storeId || '');
  if (!token || !storeId) throw new Error('Cloud snapshot barrier response is incomplete.');
  let snapshotCompleted = false;
  try {
    const drained = await syncCloudEventsFromRelay({ throughSequence: startSequence });
    if (drained.blocked) {
      throw new Error(`Full cloud snapshot held at relay event ${drained.blocked.sequence ?? 'unknown'}; refusing to advance the bootstrap barrier across an unresolved event.`);
    }
    const snapshot = await readSnapshotData();
    const completed = await uploadSnapshotInChunks(snapshot, {
      bootstrapToken: token, storeId, expectedSnapshotVersion
    });
    const snapshotVersion = Number(completed.snapshotVersion);
    if (!Number.isSafeInteger(snapshotVersion) || snapshotVersion <= 0) {
      throw new Error('Cloud complete_snapshot response is missing a valid snapshotVersion.');
    }
    snapshotCompleted = true;
    uploads.remember(snapshotFingerprint(storeId, snapshot));
    cloudCopy = { storeId, version: snapshotVersion, snapshot: asSent(snapshot) };
    await persistCloudCopy(cloudCopy);
    return { synced: true, kind: 'full', reason: fullReason, snapshotVersion,
      hasCloudCopy: true, storeId, relaySequence: Number(completed.relaySequence || 0),
      counts: { products: snapshot.products.length, customers: snapshot.customers.length, sales: snapshot.sales.length, expenses: snapshot.expenses.length } };
  } catch (error) {
    // Once complete_snapshot succeeded there is nothing left to abort. If the
    // local comparison cache could not be persisted, force a safe full upload
    // next time instead of retaining an unverified in-memory base.
    if (snapshotCompleted) cloudCopy = null;
    else { try { await signedCloudRequest('abort_snapshot', { bootstrapToken: token, storeId }); } catch { } }
    throw error;
  }
}

let cloudSnapshotSyncInFlight = null;

// Startup reconciliation and the periodic scheduler can overlap. Share one
// in-flight snapshot so only one bootstrap barrier is opened per Windows DB.
export function syncCloudStoreSnapshot(options = {}) {
  if (cloudSnapshotSyncInFlight) return cloudSnapshotSyncInFlight;
  const pending = performCloudStoreSnapshotSync(options);
  cloudSnapshotSyncInFlight = pending.finally(() => {
    cloudSnapshotSyncInFlight = null;
  });
  return cloudSnapshotSyncInFlight;
}

export async function listCloudPairingUsers(ownerUserId) {
  const identity = await readLocalStoreIdentity();
  if (String(ownerUserId || '') !== identity.ownerSourceUserId) {
    throw Object.assign(new Error('عرض مستخدمي ربط الهواتف متاح لحساب المالك فقط.'), { statusCode: 403 });
  }
  return query(`SELECT id,name,username,active FROM users
    WHERE active=true AND password_hash IS NOT NULL
    ORDER BY created_at,id`).then(result => result.rows);
}

export async function listCloudDevices(ownerUserId) {
  const identity = await readLocalStoreIdentity();
  if (String(ownerUserId || '') !== identity.ownerSourceUserId) throw Object.assign(new Error('إدارة أجهزة المحل متاحة لحساب admin المالك فقط.'), { statusCode: 403 });
  if (identity.registrationState !== 'registered') return { registered: false, devices: [] };
  return signedCloudRequest('list_devices', { ownerSourceUserId: identity.ownerSourceUserId });
}
export async function decideCloudDevice(ownerUserId, { deviceId, decision, note = '' } = {}) {
  const identity = await readLocalStoreIdentity();
  if (String(ownerUserId || '') !== identity.ownerSourceUserId) throw Object.assign(new Error('إدارة أجهزة المحل متاحة لحساب admin المالك فقط.'), { statusCode: 403 });
  if (identity.registrationState !== 'registered') throw Object.assign(new Error('يجب تسجيل المتجر سحابياً أولاً.'), { statusCode: 409 });
  if (!deviceId || !['approve','reject','revoke'].includes(decision)) throw Object.assign(new Error('قرار تفعيل الجهاز غير صالح.'), { statusCode: 400 });
  return signedCloudRequest('decide_device', { ownerSourceUserId: identity.ownerSourceUserId, deviceId, decision, note });
}

export async function createCloudPairing(ownerUserId, { sourceUserId, replaceMode, replaceDeviceId } = {}) {
  if (!cloudConfig()) {
    throw Object.assign(new Error('إعداد المزامنة السحابية ناقص. أضف SUPABASE_URL وPAYZINA_CLOUD_SYNC_SECRET إلى ملف إعدادات التطبيق ثم أعد تشغيله.'), { statusCode: 503 });
  }
  const identity = await readLocalStoreIdentity();
  if (String(ownerUserId || '') !== identity.ownerSourceUserId) throw Object.assign(new Error('ربط الهواتف متاح لحساب admin المالك فقط.'), { statusCode: 403 });
  if (identity.registrationState !== 'registered') throw Object.assign(new Error('يجب تسجيل المتجر سحابياً أولاً.'), { statusCode: 409 });
  if (!/^[0-9a-f-]{36}$/i.test(String(sourceUserId || ''))) throw Object.assign(new Error('اختر مستخدماً للربط.'), { statusCode: 400 });
  if (!['none','replace'].includes(String(replaceMode || ''))) throw Object.assign(new Error('حدد جهازاً للاستبدال أو اختر جهازاً جديداً دون استبدال.'), { statusCode: 400 });
  if (replaceMode === 'replace' && !/^[A-Za-z0-9_.:-]{8,120}$/.test(String(replaceDeviceId || ''))) throw Object.assign(new Error('اختر جهازاً قديماً صالحاً للاستبدال.'), { statusCode: 400 });
  if (replaceMode === 'none' && replaceDeviceId) throw Object.assign(new Error('اختيار الاستبدال غير متوافق مع خيار جهاز جديد.'), { statusCode: 400 });
  // Check the chosen user locally first, so the error names the real problem.
  const localUser = (await query('SELECT id,active,password_hash IS NOT NULL AS has_password FROM users WHERE id=$1', [String(sourceUserId)])).rows[0];
  const problem = pairingUserProblem(localUser);
  if (problem) throw Object.assign(new Error(problem), { statusCode: 409 });
  // Pairing must not race the startup/background account sync on a fresh installation.
  // Push the current local users first; the relay validates the selected user against this store.
  const accountSync = await syncCloudAccounts();
  if (accountSync?.skipped || !Number.isFinite(Number(accountSync?.synced)) || Number(accountSync.synced) < 1) {
    throw Object.assign(new Error('لم تكتمل مزامنة حسابات هذا التثبيت إلى السحابة. أعد المحاولة بعد نجاح مزامنة الحسابات.'), { statusCode: 503 });
  }
  return signedCloudRequest('create_pairing', { ownerSourceUserId: identity.ownerSourceUserId, sourceUserId: String(sourceUserId), replaceMode, replaceDeviceId: replaceMode === 'replace' ? String(replaceDeviceId) : null });
}

// Last time an approved Android phone made an authenticated request to the cloud relay.
// Returns null when the cloud is not registered or unreachable, so the watchdog stays silent.
export async function requestCloudInstallationRekey(ownerUserId) {
  const identity = await readLocalStoreIdentity();
  if (String(ownerUserId || '') !== identity.ownerSourceUserId) {
    throw Object.assign(new Error('طلب إعادة اعتماد Windows متاح لحساب admin المالك فقط.'), { statusCode: 403 });
  }
  if (!identity.storeId || identity.registrationState !== 'registered') {
    throw Object.assign(new Error('يجب أن يكون المتجر مسجلاً سحابياً قبل طلب إعادة الاعتماد.'), { statusCode: 409 });
  }
  const config = cloudConfig();
  if (!config?.installationSecret) {
    throw Object.assign(new Error('مفتاح تثبيت Windows المحلي غير متاح في التخزين الآمن.'), { statusCode: 503 });
  }
  const response = await fetch(config.baseUrl + CLOUD_FUNCTION + '/api/mobile/installation-rekey/request', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
    body: JSON.stringify({
      storeId: identity.storeId,
      installationId: identity.installationId,
      ownerSourceUserId: identity.ownerSourceUserId,
      installationSecret: config.installationSecret
    }),
    signal: AbortSignal.timeout(20000)
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || payload?.ok !== true || !payload?.data?.code) {
    throw Object.assign(new Error(payload?.error || 'تعذر إنشاء طلب إعادة اعتماد Windows.'), { statusCode: response.status || 503 });
  }
  return {
    code: String(payload.data.code),
    expiresAt: String(payload.data.expiresAt || ''),
    ttlSeconds: Number(payload.data.ttlSeconds || 300)
  };
}

export async function getPhoneLastSeenAt() {
  const identity = await readLocalStoreIdentity();
  if (identity.registrationState !== 'registered') return null;
  const result = await signedCloudRequest('list_devices', { ownerSourceUserId: identity.ownerSourceUserId });
  const devices = result?.devices ?? result?.data?.devices ?? result?.data ?? [];
  return latestPhoneSeenAt(devices);
}
