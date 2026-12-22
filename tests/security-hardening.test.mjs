import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(process.cwd());
const main = fs.readFileSync(path.join(root, 'electron', 'main.cjs'), 'utf8');
const preload = fs.readFileSync(path.join(root, 'electron', 'preload.cjs'), 'utf8');
const apiClient = fs.readFileSync(path.join(root, 'src', 'api-client.js'), 'utf8');
const renderer = fs.readFileSync(path.join(root, 'src', 'main.jsx'), 'utf8');
const auth = fs.readFileSync(path.join(root, 'server', 'auth.mjs'), 'utf8');
const http = fs.readFileSync(path.join(root, 'server', 'http.mjs'), 'utf8');
const server = fs.readFileSync(path.join(root, 'server', 'index.mjs'), 'utf8');
const syncMigration = fs.readFileSync(path.join(root, 'database', 'migrations', '003_auth_sync.sql'), 'utf8');
const financialMigration = fs.readFileSync(path.join(root, 'database', 'migrations', '017_financial_audit_hardening.sql'), 'utf8');
const expenses = fs.readFileSync(path.join(root, 'server', 'expenses.mjs'), 'utf8');
const cloudSync = fs.readFileSync(path.join(root, 'server', 'cloud-account-sync.mjs'), 'utf8');
const sync = fs.readFileSync(path.join(root, 'server', 'sync.mjs'), 'utf8');
const relayFunction = fs.readFileSync(path.join(root, 'supabase', 'functions', 'payzina-sync-relay', 'index.ts'), 'utf8');

test('Electron main and POS windows are sandboxed', () => {
  assert.match(main, /contextIsolation:\s*true/);
  assert.match(main, /nodeIntegration:\s*false/);
  assert.match(main, /sandbox:\s*true/);
});

test('Electron bearer tokens are stored with OS-backed encryption, not renderer localStorage', () => {
  assert.match(main, /safeStorage\.encryptString/);
  assert.match(main, /safeStorage\.decryptString/);
  assert.match(main, /auth-token\.enc/);
  assert.match(main, /!event\.senderFrame\s*\|\|\s*event\.senderFrame !== sender\.mainFrame/);
  assert.match(preload, /getAuthToken: \(\) => ipcRenderer\.invoke\('desktop:get-auth-token'\)/);
  assert.match(apiClient, /const token = await readAuthToken\(\)/);
  assert.match(apiClient, /await window\.desktopAPI\.setAuthToken\(data\.token\)/);
  assert.match(apiClient, /if \(window\.desktopAPI\?\.setAuthToken\)[\s\S]*?else \{\s*localStorage\.setItem\(TOKEN_KEY, data\.token\)/);
  assert.match(renderer, /localStorage\.removeItem\('bazaar_api_token'\)/);
});

test('production Electron CSP is strict and does not allow eval', () => {
  assert.match(main, /installProductionCSP/);
  assert.match(main, /script-src 'self'/);
  assert.doesNotMatch(main, /script-src[^\n]*unsafe-eval/);
  assert.match(main, /object-src 'none'/);
});

test('HomeCard does not receive key through props spread', () => {
  const ui = fs.readFileSync(path.join(root, 'src/main.jsx'), 'utf8');
  assert.match(ui, /homeCards\.map\(\(\{key:cardKey,\.\.\.card\}\)=>/);
  assert.doesNotMatch(ui, /HomeCard key=\{card\.key\} \{\.\.\.card\}/);
});

test('password policy accepts 4 to 15 digits only', () => {
  assert.match(auth, /\^\\d\{4,15\}\$/);
  assert.match(auth, /4.*15|15.*4/);
});

test('HTTP responses carry a request correlation id', () => {
  assert.match(http, /X-Request-ID/);
  assert.match(http, /ensureRequestId/);
  assert.match(http, /requestIdOf/);
  assert.match(server, /ensureRequestId\(req\)/);
  assert.match(server, /\[\$\{req\.requestId\}\]/);
});

test('HTTP security headers are present', () => {
  for (const header of ['X-Content-Type-Options', 'X-Frame-Options', 'Referrer-Policy', 'Permissions-Policy']) assert.match(http, new RegExp(`['\"]${header}['\"]`));
});

test('API authentication and sync idempotency hooks remain present', () => {
  assert.match(server, /requireAuth\(req\)/);
  assert.match(syncMigration, /UNIQUE\(device_id, operation_id\)/);
  assert.match(server, /operationId/);
});


test('sync uses an atomic transaction and PostgreSQL operation lock', async () => {
  const sync = fs.readFileSync(path.join(root, 'server/sync.mjs'), 'utf8');
  assert.match(sync, /withTransaction/);
  assert.match(sync, /pg_advisory_xact_lock/);
  assert.match(sync, /['\"]processing['\"]/);
  assert.match(sync, /status='applied'/);
});

test('cash-register permissions are retired while sync result persistence remains', async () => {
  const migration = fs.readFileSync(path.join(root, 'database/migrations/015_integrity_hardening.sql'), 'utf8');
  assert.match(fs.readFileSync(path.join(root, 'database/migrations/020_remove_cash_register.sql'), 'utf8'), /DELETE FROM permissions/);
  assert.match(migration, /sync_events ADD COLUMN IF NOT EXISTS user_id/);
  assert.match(migration, /sync_events ADD COLUMN IF NOT EXISTS result/);
  assert.match(migration, /sync_events ADD COLUMN IF NOT EXISTS applied_at/);
});

test('admin password is bootstrap-only after the account exists', async () => {
  const auth = fs.readFileSync(path.join(root, 'server/auth.mjs'), 'utf8');
  assert.match(auth, /if \(!userId\) \{\s*validateStrongPassword\(ADMIN_PASSWORD/);
  assert.match(auth, /ADMIN_PASSWORD is a bootstrap secret only/);
  assert.doesNotMatch(auth, /verifyPassword\(ADMIN_PASSWORD, currentHash\)/);
});

test('mobile bootstrap is permission-scoped and includes supplemental operational ledgers', () => {
  assert.match(server, /getUserPermissions\(u\.id\)/);
  assert.match(server, /can\('products\.view'\)\?listProducts\(\{search:'',includeInactive:true\}\)/);
  assert.match(server, /can\('customers\.view'\)\?query\('SELECT \* FROM customers/);
  assert.match(server, /can\('sales\.view'\)\?query\([\s\S]*?FROM sales/);
  assert.match(server, /can\('reports\.view'\)\?listDebtors/);
  assert.match(server, /can\('expenses\.view'\)\?query\('SELECT \* FROM expenses/);
  for (const field of ['returns','customerPayments','inventoryMovements','payments','cashSessions','cashMovements','suppliers','supplierDebts','supplierPayments','saleRevisions','productBarcodes']) {
    assert.match(server, new RegExp('\\b' + field + '\\b'));
  }
});

test('sale settlement is shared by create and update and tracked by source sale', () => {
  const sales = fs.readFileSync(path.join(root, 'server/sales.mjs'), 'utf8');
  const migration = fs.readFileSync(path.join(root, 'database/migrations/016_financial_integrity.sql'), 'utf8');
  assert.match(sales, /calculateCustomerSettlementTx/);
  assert.match(sales, /applyCustomerSettlementTx/);
  assert.match(sales, /removeSaleGeneratedCustomerPaymentTx/);
  assert.match(sales, /source_sale_id/);
  assert.match(migration, /source_sale_id UUID REFERENCES sales\(id\)/);
  assert.match(migration, /uq_customer_payments_source_sale/);
});

test('login failure accounting is serialized per username', () => {
  assert.match(auth, /pg_advisory_xact_lock\(hashtext\(\$1\)\)/);
  assert.match(auth, /recordLoginFailure[\s\S]*withTransaction/);
});


test('financial records are cancellation-based and revision-audited', () => {
  assert.match(financialMigration, /expenses ADD COLUMN IF NOT EXISTS status/);
  assert.match(financialMigration, /CREATE TABLE IF NOT EXISTS sale_revisions/);
  assert.match(financialMigration, /sales_discount_not_over_subtotal/);
  assert.match(expenses, /UPDATE expenses SET status='cancelled'/);
  assert.match(expenses, /EXPENSE_CANCELLED/);
});

test('CORS does not implicitly trust null or private LAN origins', () => {
  assert.match(server, /if \(!origin\) return false/);
  assert.match(server, /return corsOrigins\.has\(origin\)/);
  assert.doesNotMatch(server, /origin === 'null'\) return true/);
  assert.doesNotMatch(server, /a === 10 \|\|/);
});


test('deeper financial constraints and active-expense reporting are enforced', () => {
  const migration = fs.readFileSync(path.join(root, 'database/migrations/018_deeper_financial_constraints.sql'), 'utf8');
  const reports = fs.readFileSync(path.join(root, 'server/reports.mjs'), 'utf8');
  assert.match(migration, /products_current_stock_nonnegative/);
  assert.match(migration, /sales_total_matches_components/);
  assert.match(migration, /cash_sessions_opening_nonnegative/);
  assert.match(reports, /let expensesWhere = "WHERE e\.status='active'"/);
});

test('sale revision snapshot is written after the new line items exist', () => {
  const sales = fs.readFileSync(path.join(root, 'server/sales.mjs'), 'utf8');
  const itemsPos = sales.indexOf('const newItems=(await client.query(`SELECT * FROM sale_items');
  const revisionPos = sales.indexOf('INSERT INTO sale_revisions');
  assert.ok(itemsPos >= 0 && revisionPos >= 0 && itemsPos < revisionPos);
});

test('returns persist discounted refund values and reports consume them', () => {
  const returns = fs.readFileSync(path.join(root, 'server/returns.mjs'), 'utf8');
  const reports = fs.readFileSync(path.join(root, 'server/reports.mjs'), 'utf8');
  const migration = fs.readFileSync(path.join(root, 'database/migrations/019_reconciliation_and_return_pricing.sql'), 'utf8');
  assert.match(returns, /refund_total/);
  assert.match(returns, /discountFactor/);
  assert.match(reports, /COALESCE\(ri\.refund_total,\s*ri\.line_total\s*\*\s*CASE WHEN s\.subtotal > 0 THEN s\.total \/ s\.subtotal ELSE 1 END\)/);
  assert.match(migration, /return_items ADD COLUMN IF NOT EXISTS refund_total/);
});



test('handler initializes request ids before routing', () => {
  const server = fs.readFileSync(path.join(root, 'server', 'index.mjs'), 'utf8');
  assert.match(server, /ensureRequestId\(req\);\s*return runWithRequestContext\([\s\S]*?applyCors\(req,res\)/);
  assert.match(server, /console\.error\(\`\[api\]\[\$\{req\.requestId\}\]/);
});


test('Supabase relay updates are normalized into authorized Windows product and customer updates', () => {
  assert.match(cloudSync, /event\.event_type === 'product\.updated' \? 'product_update'/);
  assert.match(cloudSync, /event\.event_type === 'customer\.updated' \? 'customer_update'/);
  assert.match(cloudSync, /products\.update/);
  assert.match(cloudSync, /customers\.update/);
  assert.match(sync, /product_update: 'products\.update'/);
  assert.match(sync, /customer_update: 'customers\.update'/);
  assert.match(sync, /updateProduct\(payload\.id, payload, userId, client\)/);
  assert.match(sync, /updateCustomer\(payload\.id, payload, userId, client\)/);
});

test('Windows desktop polls relay events every 5 seconds and reconciles snapshots every 30 seconds', () => {
  assert.match(server, /syncCloudEventsFromRelay\(\)/);
  assert.match(server, /syncCloudStoreSnapshot\(\)/);
  assert.match(server, /setInterval\(\(\)=>\{void runCloudSync\(\);\},5\*1000\)/);
  assert.match(server, /syncCloudEventsFromRelay\(\);[\s\S]*?syncCloudAccounts\(\);[\s\S]*?syncCloudStoreSnapshot\(\{skipUnchanged:true\}\)/);
  assert.match(server, /if\(cloudSyncBusy\)return/);
  assert.doesNotMatch(server, /5\*60\*1000/);
});


test('cloud snapshots include every local product and validate the independent catalogue count', () => {
  const productsModule = fs.readFileSync(path.join(root, 'server', 'products.mjs'), 'utf8');
  assert.match(productsModule, /includeInactive=false/);
  assert.match(productsModule, /if\(!includeInactive&&active!==undefined\)/);
  assert.match(cloudSync, /listProducts\(\{ search: '', includeInactive: true \}, client\)/);
  assert.match(cloudSync, /listProducts\(\{ search: '', includeInactive: true \}, client\)/);
  assert.match(cloudSync, /SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY/);
  assert.match(cloudSync, /const independentCountResult = await run\([\s\S]*?\(SELECT count\(\*\)::int FROM products\) AS products/);
  assert.match(cloudSync, /const productCount = Number\(independentCounts\.products \?\? -1\)/);
  assert.match(cloudSync, /products\.length !== productCount/);
  assert.match(cloudSync, /const recordCounts = \{/);
  assert.match(cloudSync, /products: products\.length/);
  assert.match(cloudSync, /saleItems: saleItems\.length/);
  assert.match(cloudSync, /supplierDebts: supplierDebts\.length/);
  assert.match(relayFunction, /requiredSnapshotArrays/);
  assert.match(relayFunction, /expectedCounts/);
  assert.match(relayFunction, /actual\)/);
  assert.match(relayFunction, /products: can\("products\.view"\) \? snapshot\.products : undefined/);
});

test('supplier ledger writes are authenticated, idempotent relay events and apply transactionally on Windows', () => {
  assert.match(relayFunction, /supplier\.debt\.created/);
  assert.match(relayFunction, /supplier\.payment\.created/);
  assert.match(relayFunction, /appendSupplierOperation/);
  assert.match(cloudSync, /entityType === 'supplier_debt'/);
  assert.match(cloudSync, /entityType === 'supplier_payment'/);
  assert.match(sync, /INSERT INTO supplier_debts/);
  assert.match(sync, /INSERT INTO supplier_payments/);
  assert.match(sync, /قيمة التسديد أكبر من الدين المتبقي/);
});

test('mobile cloud bootstrap uses an explicit permission-scoped allowlist and never leaks other users favorites', () => {
  assert.match(relayFunction, /const ownFavoriteRows = can\("products\.view"\) && Array\.isArray\(snapshot\.favoriteProducts\)/);
  assert.match(relayFunction, /const ownFavorites = ownFavoriteRows/);
  assert.match(relayFunction, /String\(row\.user_id\) === String\(session\.accountId\)/);
  assert.match(relayFunction, /favorites: ownFavorites/);
  assert.doesNotMatch(relayFunction, /const data = \{\s*\.\.\.snapshot/);
  assert.doesNotMatch(relayFunction, /favoriteProducts:\s*snapshot\.favoriteProducts/);
});

test('mobile relay login failures do not log password or hash diagnostics', () => {
  assert.doesNotMatch(relayFunction, /console\.(?:log|warn|error)\([^\n]*(?:passwordMatches|passwordCodePointClasses|scryptRuntime|password_hash)/);
  assert.doesNotMatch(relayFunction, /scryptRuntimeSelfTest|scryptRuntimeTestActual|passwordCodePointClasses/);
  assert.match(relayFunction, /return json\(401,\s*\{\s*ok:\s*false,\s*error:\s*"اسم المستخدم أو كلمة المرور غير صحيحة\."\s*\}\);/);
});


test('an unchanged store snapshot is not uploaded again until it expires', async () => {
  const { createUploadTracker, snapshotFingerprint, SNAPSHOT_MAX_AGE_MS } = await import('../server/snapshot-change.mjs');
  const base = { serverTime: '2026-01-01T00:00:00Z', products: [{ id: 1, current_stock: 5 }] };
  const first = snapshotFingerprint('store', base);
  assert.equal(snapshotFingerprint('store', { ...base, serverTime: '2026-01-02T00:00:00Z' }), first);
  assert.notEqual(snapshotFingerprint('store', { ...base, products: [{ id: 1, current_stock: 4 }] }), first);
  assert.notEqual(snapshotFingerprint('other', base), first);
  const uploads = createUploadTracker();
  assert.equal(uploads.isCurrent(first, 0), false);
  uploads.remember(first, 0);
  assert.equal(uploads.isCurrent(first, 1000), true);
  assert.equal(uploads.isCurrent(first, SNAPSHOT_MAX_AGE_MS), false);
});

test('a product edit with untouched stock keeps the PC stock figure', () => {
  assert.match(fs.readFileSync(new URL('../server/products.mjs', import.meta.url), 'utf8'), /d\.keepStock === true \? undefined : d\.stock/);
  assert.match(fs.readFileSync(new URL('../server/cloud-account-sync.mjs', import.meta.url), 'utf8'), /keepStock: p\.keepStock === true/);
});

test('phone expenses are relayed and applied once under the phone id', () => {
  const read = file => fs.readFileSync(new URL(file, import.meta.url), 'utf8');
  assert.match(read('../supabase/functions/payzina-sync-relay/index.ts'), /expense: \["expense\.created"\]/);
  assert.match(read('../server/cloud-account-sync.mjs'), /expenseId: expense\.id/);
  assert.match(read('../server/expenses.mjs'), /ON CONFLICT\(id\) DO NOTHING/);
});

test('only changed rows travel: PC diff, cloud merge and versions agree', async () => {
  const read = file => fs.readFileSync(path.join(root, file), 'utf8');
  assert.equal(read('server/snapshot-delta.mjs'), read('supabase/functions/payzina-sync-relay/snapshot-delta.js'));
  const { applyChanges, canonical, changesSince, diffSnapshot, trackVersions } = await import('../server/snapshot-delta.mjs');
  const first = { products: [{ id: 'a', current_stock: 5 }, { id: 'b', current_stock: 1 }], sales: [] };
  // The cloud database returns keys in another order; that is not a change.
  assert.deepEqual(diffSnapshot({ products: [{ current_stock: 5, id: 'a' }] }, { products: [{ id: 'a', current_stock: 5 }] }), {});
  const second = { products: [{ id: 'a', current_stock: 4 }, { id: 'c', current_stock: 2 }], sales: [{ id: 's1' }] };
  const changes = diffSnapshot(first, second);
  assert.deepEqual(changes.products.upsert.map(row => row.id), ['a', 'c']);
  assert.deepEqual(changes.products.remove, ['b']);
  const merged = applyChanges(first, changes);
  assert.equal(canonical([merged.products, merged.sales]), canonical([second.products, second.sales]));
  const meta = trackVersions(trackVersions(null, {}, 7), changes, 8);
  const since7 = changesSince(meta, merged.products, 'products', 7);
  assert.deepEqual([since7.upsert.length, since7.remove, since7.count], [2, ['b'], 2]);
  assert.deepEqual(changesSince(meta, merged.products, 'products', 8), { upsert: [], remove: [], count: 2 });
  assert.equal(changesSince(meta, merged.products, 'products', 6), null);
});


test('Windows relay consumer validates the local store and event sequence before applying or acknowledging', () => {
  const cloudSync = fs.readFileSync(new URL('../server/cloud-account-sync.mjs', import.meta.url), 'utf8');
  assert.match(cloudSync, /if \(!cloudConfig\(\)\) return \{ skipped: true/);
  assert.match(cloudSync, /const identity = await readLocalStoreIdentity\(\);[\s\S]*?if \(!identity\.storeId\) throw new Error/);
  assert.match(cloudSync, /String\(event\.store_id \|\| ''\) !== identity\.storeId[\s\S]*?refusing to apply or acknowledge it/);
  assert.match(cloudSync, /const sequence = Number\(event\.sequence\);[\s\S]*?Number\.isSafeInteger\(sequence\)/);
  assert.match(cloudSync, /await applySyncOperation\([\s\S]*?const ack = await signedCloudRequest\('ack_windows_events', \{ sequence \}\)/);
});


test('Windows HMAC requests bind a one-time nonce and reject replay at both Edge Functions', async () => {
  const read = file => fs.readFileSync(new URL('../' + file, import.meta.url), 'utf8');
  const desktop = read('server/cloud-account-sync.mjs');
  const fcmSender = read('server/firebase-notifications.mjs');
  const relay = read('supabase/functions/payzina-sync-relay/index.ts');
  const fcm = read('supabase/functions/payzina-fcm/index.ts');
  const migration = read('supabase/migrations/20261217140728_cloud_request_nonces.sql');

  assert.match(desktop, /randomBytes\(24\)\.toString\('base64url'\)/);
  assert.ok(desktop.includes("timestamp + '.' + nonce + '.' + body"));
  assert.match(desktop, /'X-Bazaar-Nonce': nonce/);
  assert.match(fcmSender, /randomBytes\(24\)\.toString\('base64url'\)/);
  assert.ok(fcmSender.includes("timestamp + '.' + nonce + '.' + body"));
  assert.match(fcmSender, /'X-Bazaar-Nonce': nonce/);

  for (const edge of [relay, fcm]) {
    assert.match(edge, /x-bazaar-nonce/);
    assert.match(edge, /const nonce = req\.headers\.get\("x-bazaar-nonce"\)/);
    assert.ok(edge.includes('timestamp + "." + nonce + "." + rawBody'));
    assert.match(edge, /safeEqualHex\(expected, signature\)/);
    assert.match(edge, /db\.rpc\("consume_cloud_request_nonce"/);
    assert.match(edge, /return !error && data === true/);
  }
  assert.match(migration, /nonce_hash text primary key/);
  assert.match(migration, /on conflict \(nonce_hash\) do nothing/);
  assert.match(migration, /grant execute on function public\.consume_cloud_request_nonce\(text, timestamptz\) to service_role/);
});







test('mobile sync queue persists exponential-backoff retry metadata and retries on app resume', () => {
  const mobile = fs.readFileSync(path.join(root, 'mobile', 'mobile.js'), 'utf8');
  assert.match(mobile, /QUEUE_RETRY_BASE_MS=2000/);
  assert.match(mobile, /QUEUE_RETRY_MAX_MS=15\*60\*1000/);
  assert.match(mobile, /function queueRetryDelay\(attempts\)/);
  assert.match(mobile, /function queueRetryDue\(row,now=Date\.now\(\)\)/);
  assert.match(mobile, /async function recordQueueFailure\(row,error\)/);
  assert.match(mobile, /attempts,lastAttemptAt:[\s\S]*?nextRetryAt:[\s\S]*?lastError:/);
  assert.match(mobile, /allRows\.filter\(row=>queueRetryDue\(row\)\)/);
  assert.match(mobile, /pendingProductIds=new Set\(allRows\.filter/);
  assert.match(mobile, /await recordQueueFailure\(row,e\)/);
  assert.match(mobile, /setInterval\(async\(\)=>\{[\s\S]*?await syncQueue\(true\)/);
  assert.match(mobile, /addEventListener\('visibilitychange',[\s\S]*?await syncQueue\(true\)/);
  assert.match(mobile, /addEventListener\('focus',[\s\S]*?await syncQueue\(true\)/);
  assert.match(mobile, /if\(result\?\.applied\|\|result\?\.duplicate\)\{\s*await completeQueueOperation\(sending\)/);
  assert.match(mobile, /else throw new Error\(result\?\.message\|\|result\?\.error/);
});


test('mobile offline product creates use stable UUIDs and dependent sales wait for product sync', () => {
  const mobile = fs.readFileSync(path.join(root, 'mobile', 'mobile.js'), 'utf8');
  assert.match(mobile, /const uuid=\(\)=>/);
  assert.match(mobile, /const productId=uuid\(\);[\s\S]*?enqueue\('product',\{\.\.\.payload,id:productId\}\)/);
  assert.match(mobile, /pendingProductIds=new Set/);
  assert.match(mobile, /dependencies\.some\(id=>pendingProductIds\.has\(id\)\)/);
  assert.match(mobile, /pendingProductIds\.delete\(String\(row\.payload\.id\)\)/);
  assert.match(mobile, /legacyProductIds/);
});


test('mobile queued operations are bound to the authenticated account and stable store installation', () => {
  const mobile = fs.readFileSync(path.join(root, 'mobile', 'mobile.js'), 'utf8');
  const server = fs.readFileSync(path.join(root, 'server', 'index.mjs'), 'utf8');
  assert.match(mobile, /accountId:String\(scope\.accountId\),installationId:String\(scope\.installationId\),storeId:String\(scope\.storeId\)/);
  assert.match(mobile, /await reconcileQueueScope\(scope\)/);
  assert.match(mobile, /legacy_unscoped_operation/);
  assert.match(mobile, /account_or_store_scope_mismatch/);
  assert.match(mobile, /exportHeldQueue/);
  assert.match(mobile, /heldQueue/);
  assert.match(server, /SELECT installation_id,store_id FROM cloud_store_identity WHERE singleton=true/);
  assert.match(server, /storeIdentity/);
  assert.match(server, /String\(b\.accountId\|\|''\)!==String\(u\.id\)/);
  assert.match(server, /String\(b\.installationId\|\|''\)!==installationId/);
});

test('mobile sync queue separates permanent HTTP rejections from transient failures and exposes operation states', () => {
  const mobile = fs.readFileSync(path.join(root, 'mobile', 'mobile.js'), 'utf8');
  assert.match(mobile, /error\.statusCode=r\.status/);
  assert.match(mobile, /if\(Number\.isInteger\(e\?\.statusCode\)\)throw e/);
  assert.match(mobile, /function queueErrorRetryable\(error\)/);
  assert.match(mobile, /return status===408\|\|status===425\|\|status===429\|\|status>=500/);
  assert.match(mobile, /async function moveQueueToAttention\(row,error\)/);
  assert.match(mobile, /status:'needs_attention'/);
  assert.match(mobile, /async function completeQueueOperation\(row\)/);
  assert.match(mobile, /status:'completed'/);
  assert.match(mobile, /status:'sending'/);
  assert.match(mobile, /await moveQueueToAttention\(row,e\)/);
  assert.match(mobile, /await recordQueueFailure\(row,e\)/);
  assert.match(mobile, /needsAttentionQueue/);
  assert.match(mobile, /completedQueue/);
  assert.match(mobile, /data-retry-queue/);
});

test('mobile sync reports actual queue outcomes and never shows success with remaining or failed operations', () => {
  const mobile = fs.readFileSync(path.join(root, 'mobile', 'mobile.js'), 'utf8');
  const syncStart = mobile.indexOf('async function syncQueue');
  const syncEnd = mobile.indexOf('\nasync function syncNow', syncStart);
  const syncNowStart = syncEnd + 1;
  const syncNowEnd = mobile.indexOf('\nfunction renderAll', syncNowStart);
  assert.ok(syncStart >= 0 && syncEnd > syncStart && syncNowEnd > syncNowStart);
  const sync = mobile.slice(syncStart, syncEnd);
  const syncNow = mobile.slice(syncNowStart, syncNowEnd);
  assert.ok(sync.includes('const summary={succeeded:0,failed:0,attempted:0,remaining:0,needsAttention:0,refreshed:false}'));
  assert.ok(sync.includes('const queueReport=async(blocked=false)=>'));
  assert.ok(sync.includes('Object.assign(summary,snapshot)'));
  assert.ok(sync.includes('return {...summary,pending:summary.remaining,blocked}'));
  assert.ok(sync.includes('summary.succeeded++'));
  assert.ok(sync.includes('summary.failed++'));
  assert.ok(syncNow.includes('const report=await syncQueue(true)'));
  assert.ok(syncNow.includes('report.remaining===0&&report.needsAttention===0&&report.failed===0'));
  assert.ok(syncNow.includes('حالة المزامنة:'));
  assert.ok(!syncNow.includes("setStatus('تم','ok'"));
});

test('mobile sale persistence waits for IndexedDB commit and always releases the submit state', () => {
  const mobile = fs.readFileSync(path.join(root, 'mobile', 'mobile.js'), 'utf8');
  const start = mobile.indexOf('async function createSale(){');
  const end = mobile.indexOf('\nasync function addCustomer', start);
  assert.ok(start >= 0 && end > start, 'createSale boundaries must exist');
  const sale = mobile.slice(start, end);
  assert.ok(mobile.includes("tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error||new Error('تعذر حفظ البيانات محليًا.'));tx.onabort="));
  assert.ok(sale.includes("await enqueue('sale',payload)"));
  assert.ok(sale.indexOf("await enqueue('sale',payload)") < sale.indexOf('cart=[]'));
  assert.ok(sale.includes('تعذر حفظ البيع محليًا؛ لم تُفرغ السلة.'));
  assert.ok(sale.includes('finally{'));
  assert.ok(sale.includes('saleSubmitting=false;'));
  assert.ok(sale.includes('if(confirmBtn)confirmBtn.disabled=false;'));
  assert.ok(sale.includes('const report=await syncQueue(true)'));
  assert.ok(sale.includes('حُفظ البيع محليًا، لكن المزامنة غير مكتملة.'));
});

test('Windows relay falls back to the legacy HMAC when a stored installation key does not match', () => {
  const start = relayFunction.indexOf('async function verifyWindowsSignature');
  const end = relayFunction.indexOf('\\nasync function attemptBlocked', start);
  assert.ok(start >= 0 && end > start, 'Windows signature verifier boundaries must exist');
  const verifier = relayFunction.slice(start, end);
  assert.match(verifier, /if \(safeEqualHex\(expected, signature\)\) \{/);
  assert.match(verifier, /const legacyExpected = createHmac\("sha256", syncSecret\)/);
  assert.match(verifier, /if \(!safeEqualHex\(legacyExpected, signature\)\) return reject\("installation_signature_mismatch", action\)/);
  assert.match(verifier, /if \(!await consumeWindowsNonce\(nonce\)\) return reject\("nonce_rejected", action\)/);
  assert.doesNotMatch(verifier, /if \(!safeEqualHex\(expected, signature\)\) return reject\("installation_signature_mismatch"/);
});
