import { createHmac, randomBytes } from 'node:crypto';
import { query } from './db.mjs';

const FUNCTION_NAME = 'payzina-fcm';

export async function sendSalePush({ saleId, invoiceNumber, total }) {
  try {
    const baseUrl = String(process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
    const secret = String(process.env.BAZAAR_CLOUD_INSTALLATION_SECRET || '');

    if (!baseUrl || !secret) {
      console.warn('[FCM] Supabase FCM is not configured; notification skipped.');
      return { sent: 0, skipped: true };
    }

    const identity = await query('SELECT installation_id FROM cloud_store_identity WHERE singleton=true');
    const installationId = String(identity.rows[0]?.installation_id || '');

    const body = JSON.stringify({
      action: 'sale',
      installationId,
      saleId: String(saleId || ''),
      invoiceNumber: String(invoiceNumber || ''),
      total: Number(total || 0)
    });
    const timestamp = String(Math.floor(Date.now() / 1000));
    const nonce = randomBytes(24).toString('base64url');
    const signature = createHmac('sha256', secret)
      .update(timestamp + '.' + nonce + '.' + body, 'utf8')
      .digest('hex');

    const response = await fetch(`${baseUrl}/functions/v1/${FUNCTION_NAME}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Bazaar-Timestamp': timestamp,
        'X-Bazaar-Nonce': nonce,
        'X-Bazaar-Signature': signature
      },
      body,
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
