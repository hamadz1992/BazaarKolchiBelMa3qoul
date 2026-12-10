import crypto from 'node:crypto';
import { query } from './db.mjs';
import { listProducts } from './products.mjs';
import { listCustomers, listDebtors } from './customers.mjs';
import { listSales } from './sales.mjs';
import { listExpenses } from './expenses.mjs';
import { listMovements } from './inventory.mjs';
import { listCategories, listUnits } from './catalog.mjs';
import { getSettings } from './settings.mjs';

const CLOUD_FUNCTION = '/functions/v1/mobile-sync-relay';
function cloudConfig() {
  const baseUrl = String(process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const secret = String(process.env.BAZAAR_CLOUD_SYNC_SECRET || '');
  return baseUrl && secret ? { baseUrl, secret } : null;
}
async function signedCloudRequest(action, extra = {}) {
  const config = cloudConfig();
  if (!config) return { skipped: true, reason: 'Cloud sync environment is not configured' };
  const body = JSON.stringify({ action, ...extra });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = crypto.createHmac('sha256', config.secret).update(timestamp + '.' + body, 'utf8').digest('hex');
  const response = await fetch(config.baseUrl + CLOUD_FUNCTION, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Bazaar-Timestamp': timestamp, 'X-Bazaar-Signature': signature },
    body,
    signal: AbortSignal.timeout(45000)
  });
  const responseText = await response.text();
  if (!response.ok) throw new Error('Cloud ' + action + ' failed (' + response.status + '): ' + responseText.slice(0, 300));
  const envelope = JSON.parse(responseText || '{}');
  if (!envelope?.ok) throw new Error('Cloud ' + action + ' returned an unsuccessful response.');
  return envelope.data || {};
}

export async function syncCloudAccounts() {
  if (!cloudConfig()) return { skipped: true, reason: 'Cloud sync environment is not configured' };
  const result = await query(
    "SELECT u.id AS source_user_id,u.username,u.name AS display_name,u.password_hash,u.active," +
    "COALESCE((SELECT jsonb_agg(r.name ORDER BY r.name) FROM user_roles ur JOIN roles r ON r.id=ur.role_id WHERE ur.user_id=u.id),'[]'::jsonb) AS roles," +
    "COALESCE((SELECT jsonb_agg(x.code ORDER BY x.code) FROM (SELECT DISTINCT p.code FROM user_roles ur JOIN role_permissions rp ON rp.role_id=ur.role_id JOIN permissions p ON p.id=rp.permission_id WHERE ur.user_id=u.id) x),'[]'::jsonb) AS permissions," +
    "COALESCE(u.updated_at,now()) AS source_updated_at FROM users u WHERE u.password_hash IS NOT NULL ORDER BY u.id"
  );
  const accounts = result.rows.map(row => ({
    source_user_id: row.source_user_id, username: row.username, display_name: row.display_name,
    password_hash: row.password_hash, active: row.active, roles: row.roles, permissions: row.permissions,
    source_updated_at: new Date(row.source_updated_at).toISOString()
  }));
  return signedCloudRequest('sync_accounts', { accounts });
}

export async function syncCloudStoreSnapshot() {
  const begun = await signedCloudRequest('begin_snapshot');
  if (begun.skipped) return begun;
  const token = String(begun.bootstrapToken || '');
  const storeId = String(begun.storeId || '');
  if (!token || !storeId) throw new Error('Cloud snapshot barrier response is incomplete.');
  try {
    const [serverTime, products, customers, sales, debtors, expenses, returns, customerPayments,
      inventoryMovements, categories, units, settings] = await Promise.all([
      query('SELECT now() AS server_time').then(r => r.rows[0]?.server_time || new Date().toISOString()),
      listProducts({ search: '', active: true }),
      listCustomers(''),
      listSales({ limit: 500, includeCancelled: true }),
      listDebtors(),
      listExpenses(null, null),
      query("SELECT r.*,COALESCE((SELECT jsonb_agg(to_jsonb(ri) ORDER BY ri.id) FROM return_items ri WHERE ri.return_id=r.id),'[]'::jsonb) AS items FROM returns r ORDER BY r.created_at DESC LIMIT 2000").then(r => r.rows),
      query("SELECT cp.*,COALESCE((SELECT jsonb_agg(to_jsonb(a) ORDER BY a.sale_id) FROM customer_payment_allocations a WHERE a.customer_payment_id=cp.id),'[]'::jsonb) AS allocations FROM customer_payments cp ORDER BY cp.created_at DESC LIMIT 2000").then(r => r.rows),
      listMovements(2000),
      listCategories(),
      listUnits(),
      getSettings()
    ]);
    const snapshot = {
      serverTime: new Date(serverTime).toISOString(), since: null, fullSyncRequired: false,
      products, customers, sales, debtors, expenses, favorites: [],
      returns, customerPayments, inventoryMovements, categories, units, settings
    };
    const completed = await signedCloudRequest('complete_snapshot', { bootstrapToken: token, storeId, snapshot });
    return { synced: true, storeId, relaySequence: Number(completed.relaySequence || 0),
      counts: { products: products.length, customers: customers.length, sales: sales.length, expenses: expenses.length } };
  } catch (error) {
    try { await signedCloudRequest('abort_snapshot', { bootstrapToken: token, storeId }); } catch { }
    throw error;
  }
}
