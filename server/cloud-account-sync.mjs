import crypto from 'node:crypto';
import { query } from './db.mjs';
const CLOUD_FUNCTION = '/functions/v1/mobile-sync-relay';
export async function syncCloudAccounts() {
  const baseUrl = String(process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const secret = String(process.env.BAZAAR_CLOUD_SYNC_SECRET || '');
  if (!baseUrl || !secret) return { skipped: true, reason: 'Cloud sync environment is not configured' };
  const result = await query(
    "SELECT u.id AS source_user_id,u.username,u.name AS display_name,u.password_hash,u.active," +
    "COALESCE((SELECT jsonb_agg(r.name ORDER BY r.name) FROM user_roles ur JOIN roles r ON r.id=ur.role_id WHERE ur.user_id=u.id),'[]'::jsonb) AS roles," +
    "COALESCE((SELECT jsonb_agg(x.code ORDER BY x.code) FROM (SELECT DISTINCT p.code FROM user_roles ur JOIN role_permissions rp ON rp.role_id=ur.role_id JOIN permissions p ON p.id=rp.permission_id WHERE ur.user_id=u.id) x),'[]'::jsonb) AS permissions," +
    "COALESCE(u.updated_at,now()) AS source_updated_at FROM users u WHERE u.password_hash IS NOT NULL ORDER BY u.id"
  );
  const payload = { action: 'sync_accounts', accounts: result.rows.map(row => ({
    source_user_id: row.source_user_id, username: row.username, display_name: row.display_name,
    password_hash: row.password_hash, active: row.active, roles: row.roles, permissions: row.permissions,
    source_updated_at: new Date(row.source_updated_at).toISOString()
  })) };
  const body = JSON.stringify(payload), timestamp = String(Math.floor(Date.now() / 1000));
  const signature = crypto.createHmac('sha256', secret).update(timestamp + '.' + body, 'utf8').digest('hex');
  const response = await fetch(baseUrl + CLOUD_FUNCTION, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Bazaar-Timestamp': timestamp, 'X-Bazaar-Signature': signature },
    body, signal: AbortSignal.timeout(20000)
  });
  const responseText = await response.text();
  if (!response.ok) throw new Error('Cloud account sync failed (' + response.status + '): ' + responseText.slice(0, 300));
  let data; try { data = JSON.parse(responseText); } catch { data = {}; }
  return { synced: Number(data?.data?.synced ?? payload.accounts.length), storeId: data?.data?.storeId || null };
}
