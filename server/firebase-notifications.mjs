import { createHmac, randomBytes } from 'node:crypto';
import { query } from './db.mjs';

const FUNCTION_NAME = 'payzina-fcm';
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const INSTALLATION_SECRET = /^[A-Za-z0-9_-]{40,128}$/;

async function readRegisteredInstallationId() {
  const result = await query(`
    SELECT installation_id,store_id,registration_state
    FROM cloud_store_identity
    WHERE singleton=true
    LIMIT 1
  `);
  const row = result.rows[0];
  const installationId = String(row?.installation_id || '');
  if (row?.registration_state !== 'registered' || !row?.store_id || !UUID_V4.test(installationId)) {
    throw new Error('Cloud installation identity is not registered; sale notification skipped.');
  }
  return installationId;
}

/**
 * Build the exact signed request expected by the deployed payzina-fcm function.
 * The body carries installationId so the function can resolve this installation's
 * own store and decrypt the matching per-installation credential.
 */
export function buildSalePushRequest({
  installationId, saleId, invoiceNumber, total, secret, timestamp, nonce
}) {
  if (!UUID_V4.test(String(installationId || ''))) {
    throw new TypeError('A valid Windows installation ID is required.');
  }
  if (!INSTALLATION_SECRET.test(String(secret || ''))) {
    throw new TypeError('A valid per-installation cloud secret is required.');
  }
  if (!/^\\d{10}$/.test(String(timestamp || '')) || !/^[A-Za-z0-9_-]{22,128}$/.test(String(nonce || ''))) {
    throw new TypeError('A valid request timestamp and nonce are required.');
  }

  const normalizedTotal = Number(total || 0);
  if (!String(saleId || '').trim() || !Number.isFinite(normalizedTotal) || normalizedTotal < 0) {
    throw new TypeError('Sale notification details are invalid.');
  }

  const body = JSON.stringify({
    action: 'sale',
    installationId: String(installationId),
    saleId: String(saleId),
    invoiceNumber: String(invoiceNumber || '').slice(0, 120),
    total: normalizedTotal
  });
  const signature = createHmac('sha256', secret)
    .update(timestamp + '.' + nonce + '.' + body, 'utf8')
    .digest('hex');

  return {
    body,
    headers: {
      'Content-Type': 'application/json',
      'X-Bazaar-Timestamp': timestamp,
      'X-Bazaar-Nonce': nonce,
      'X-Bazaar-Signature': signature
    }
  };
}

export async function sendSalePush({ saleId, invoiceNumber, total }) {
  try {
    const baseUrl = String(process.env.SUPABASE_URL || '').trim().replace(/\\/+$/, '');
    // The deployed FCM function verifies the per-installation credential.
    // Never fall back to the legacy shared sync secret for notifications.
    const installationSecret = String(process.env.BAZAAR_CLOUD_INSTALLATION_SECRET || '');

    if (!baseUrl || !installationSecret) {
      console.warn('[FCM] Per-installation Supabase FCM credentials are not configured; notification skipped.');
      return { sent: 0, skipped: true };
    }

    const installationId = await readRegisteredInstallationId();
    const timestamp = String(Math.floor(Date.now() / 1000));
    const nonce = randomBytes(24).toString('base64url');
    const request = buildSalePushRequest({
      installationId, saleId, invoiceNumber, total,
      secret: installationSecret, timestamp, nonce
    });

    const response = await fetch(`${baseUrl}/functions/v1/${FUNCTION_NAME}`, {
      method: 'POST',
      headers: request.headers,
      body: request.body,
      signal: AbortSignal.timeout(12000)
    });

    const result = await response.json().catch(() => ({}));
    if (!response.ok || result?.ok !== true) {
      throw new Error(`Supabase FCM request failed (${response.status}): ${String(result?.error || 'unknown error').slice(0, 180)}`);
    }

    return result.data || { sent: 0 };
  } catch (error) {
    console.error('[FCM] Sale notification failed:', error?.message || error);
    return { sent: 0, error: true };
  }
}
