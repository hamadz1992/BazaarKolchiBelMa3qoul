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
const relayFunction = fs.readFileSync(path.join(root, 'supabase', 'functions', 'mobile-sync-relay', 'index.ts'), 'utf8');
const snapshotValidation = fs.readFileSync(path.join(root, 'supabase', 'functions', 'mobile-sync-relay', 'snapshot-validation.ts'), 'utf8');

test('Electron main and POS windows are sandboxed', () => {
  assert.match(main, /contextIsolation:\s*true/);
  assert.match(main, /nodeIntegration:\s*false/);
  assert.match(main, /sandbox:\s*true/);
});

test('Electron bearer tokens are stored with OS-backed encryption, not renderer localStorage', () => {
  assert.match(main, /safeStorage\.encryptString/);
  assert.match(main, /safeStorage\.decryptString/);
  assert.match(main, /auth-token\.enc/);
  assert.match(main, /event\.senderFrame === event\.sender\.mainFrame/);
  assert.match(preload, /getAuthToken: \(\) => ipcRenderer\.invoke\('desktop:get-auth-token'\)/);
  assert.match(apiClient, /const token=await readAuthToken\(\)/);
  assert.match(apiClient, /await window\.desktopAPI\.setAuthToken\(d\.token\)/);
  assert.match(apiClient, /if\(window\.desktopAPI\?\.setAuthToken\)[\s\S]*?else localStorage\.setItem\(TOKEN_KEY,d\.token\)/);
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
  assert.match(server, /setInterval\(\(\)=>\{void runCloudEventSync\(\);\},5\*1000\)/);
  assert.match(server, /setInterval\(\(\)=>\{void runCloudSnapshotSync\(\);\},30\*1000\)/);
  assert.match(server, /if\(cloudSyncBusy\)return/);
  assert.doesNotMatch(server, /5\*60\*1000/);
});


test('cloud snapshots include every local product and validate the independent catalogue count', () => {
  const productsModule = fs.readFileSync(path.join(root, 'server', 'products.mjs'), 'utf8');
  assert.match(productsModule, /includeInactive=false/);
  assert.match(productsModule, /if\(!includeInactive&&active!==undefined\)/);
  assert.match(cloudSync, /listProducts\(\{ search: '', includeInactive: true \}\)/);
  assert.match(cloudSync, /SELECT count\(\*\)::int AS total FROM products/);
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
  assert.match(relayFunction, /const ownFavorites = can\("products\.view"\) && Array\.isArray\(snapshot\.favoriteProducts\)/);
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


test('cloud store identity supports multiple independent Windows installations without replacing the store identity', () => {
  const migration = fs.readFileSync(path.join(root, 'supabase/migrations/202612130002_cloud_installation_registry.sql'), 'utf8');
  assert.match(migration, /CREATE TABLE IF NOT EXISTS public\.cloud_installations/);
  assert.match(migration, /installation_id uuid PRIMARY KEY/);
  assert.match(migration, /store_id uuid NOT NULL REFERENCES public\.cloud_stores/);
  assert.match(migration, /INSERT INTO public\.cloud_installations[\s\S]*FROM public\.cloud_stores[\s\S]*ON CONFLICT \(installation_id\) DO NOTHING/);
  assert.match(relayFunction, /\.from\("cloud_installations"\)/);
  assert.match(relayFunction, /String\(installation\.store_id\) !== String\(store\.store_id\)/);
  assert.match(relayFunction, /A second Windows installation joins the existing store/);
  assert.doesNotMatch(relayFunction, /update\(\{ installation_id: installationId/);
});

test('device-local cloud credentials are modeled separately from store-wide accounts', () => {
  const migration = fs.readFileSync(path.join(root, 'supabase/migrations/202612130002_cloud_installation_registry.sql'), 'utf8');
  assert.match(migration, /CREATE TABLE IF NOT EXISTS public\.cloud_installation_accounts/);
  assert.match(migration, /PRIMARY KEY \(store_id, installation_id, source_user_id\)/);
  assert.match(migration, /cloud_installation_accounts_username_unique/);
  assert.match(migration, /lower\(username\)/);
  assert.match(migration, /password_hash text NOT NULL/);
  assert.match(migration, /REVOKE ALL[\s\S]*FROM anon, authenticated/);
});


test('Windows account sync is isolated by installation and cannot overwrite another device password', () => {
  const accountSync = relayFunction.slice(relayFunction.indexOf('async function syncAccounts('), relayFunction.indexOf('async function authenticatedSession('));
  assert.match(accountSync, /\.from\("cloud_installations"\)/);
  assert.match(accountSync, /\.eq\("installation_id",installationId\)/);
  assert.match(accountSync, /installation\.store_id\)!==String\(store\.store_id/);
  assert.match(accountSync, /\.from\("cloud_installation_accounts"\)\.upsert\(rows,\{onConflict:"store_id,installation_id,source_user_id"\}\)/);
  assert.match(accountSync, /\.eq\("installation_id",installationId\)\.in\("source_user_id",removedIds\)/);
  assert.match(accountSync, /\.from\("cloud_accounts"\)\.upsert\(bootstrapRows,\{onConflict:"source_user_id",ignoreDuplicates:true\}\)/);
  assert.doesNotMatch(accountSync, /\.from\("cloud_accounts"\)\.update\(/);
  assert.doesNotMatch(accountSync, /\.from\("cloud_sessions"\)/);
});


test('Android login, refresh and password changes use credentials scoped to the same installation', () => {
  const login = relayFunction.slice(relayFunction.indexOf('async function login('), relayFunction.indexOf('async function refresh('));
  const refresh = relayFunction.slice(relayFunction.indexOf('async function refresh('), relayFunction.indexOf('async function me('));
  const auth = relayFunction.slice(relayFunction.indexOf('async function authenticatedSession('), relayFunction.indexOf('async function appendEvent('));
  const changePassword = relayFunction.slice(relayFunction.indexOf('async function changeDevicePassword('), relayFunction.indexOf('async function me('));
  assert.match(login, /\.from\("cloud_installation_accounts"\)/);
  assert.match(login, /\.eq\("installation_id",deviceId\)/);
  assert.match(login, /const account=deviceAccount\|\|bootstrapAccount/);
  assert.match(login, /platform:"android"/);
  assert.match(login, /\.from\("cloud_installation_accounts"\)\.upsert/);
  assert.match(refresh, /\.eq\("installation_id",session\.device_id\)/);
  assert.match(auth, /\.eq\("installation_id",session\.device_id\)/);
  assert.match(changePassword, /\.eq\("installation_id",session\.device_id\)/);
  assert.match(changePassword, /password_hash:hashPassword\(password\)/);
});

test('Android device password accepts only 4 to 15 decimal digits', () => {
  const changePassword = relayFunction.slice(
    relayFunction.indexOf('async function changeDevicePassword('),
    relayFunction.indexOf('async function me(')
  );
  assert.ok(changePassword.includes('if(!/^\\d{4,15}$/.test(password))'));
  assert.doesNotMatch(changePassword, /\\\\d\{4,15\}/);
});


test('Android refresh and authenticated requests require the installation-scoped account; legacy credentials are login-bootstrap only', () => {
  const refresh = relayFunction.slice(relayFunction.indexOf('async function refresh('), relayFunction.indexOf('async function changeDevicePassword('));
  const authenticated = relayFunction.slice(relayFunction.indexOf('async function authenticatedSession('), relayFunction.indexOf('async function appendEvent('));
  const login = relayFunction.slice(relayFunction.indexOf('async function login('), relayFunction.indexOf('async function refresh('));
  assert.match(refresh, /from\("cloud_installation_accounts"\)/);
  assert.doesNotMatch(refresh, /from\("cloud_accounts"\)/);
  assert.match(authenticated, /from\("cloud_installation_accounts"\)/);
  assert.doesNotMatch(authenticated, /from\("cloud_accounts"\)/);
  assert.match(login, /const account=deviceAccount\|\|bootstrapAccount/);
  assert.ok(login.indexOf('knownInstallationError') < login.indexOf('from("cloud_devices")'));
  assert.ok(login.indexOf('deviceStatus!=="approved"') < login.indexOf('if(!knownInstallation){'));
});


test('Windows relay uses a secure per-installation HMAC credential and replay nonce', () => {
  assert.match(cloudSync, /BAZAAR_INSTALLATION_SYNC_SECRET/);
  assert.match(cloudSync, /X-Bazaar-Installation-Signature/);
  assert.match(cloudSync, /X-Bazaar-Bootstrap-Signature/);
  assert.match(cloudSync, /legacyMessage = timestamp \+ '\.' \+ body/);
  assert.match(cloudSync, /X-Bazaar-Nonce/);
  assert.match(cloudSync, /crypto\.createHash\('sha256'\)\.update\(config\.installationSecret/);
  assert.match(main, /safeStorage\.encryptString\(secret\)/);
  assert.match(main, /safeStorage\.decryptString\(fs\.readFileSync\(file\)\)/);
  assert.match(main, /crypto\.randomBytes\(32\)\.toString\('base64url'\)/);
  assert.match(relayFunction, /installation_hmac_key/);
  assert.match(relayFunction, /cloud_installation_request_nonces/);
  assert.match(relayFunction, /Backward compatibility: allow the previous desktop build to keep syncing/);
  assert.match(relayFunction, /timestamp \+ "\." \+ nonce \+ "\." \+ rawBody/);
});


test('full cloud snapshot rejects duplicate identifiers and orphaned business references before saving', () => {
  assert.match(snapshotValidation, /export function validateSnapshotIntegrity\(snapshot: Record<string, unknown>\)/);
  assert.match(snapshotValidation, /مرجع تصنيف أو وحدة غير موجود لسلعة/);
  assert.match(snapshotValidation, /مرجع فاتورة غير موجود في تسديد/);
  assert.match(snapshotValidation, /const payments = ids\("payments", rows\("payments"\)\)/);
  assert.match(snapshotValidation, /باركود مكرر أو مرتبط بسلعة غير موجودة/);
  assert.match(snapshotValidation, /مرجع عنصر فاتورة غير موجود في الإرجاع/);
  assert.match(snapshotValidation, /مرجع مورد غير موجود في دين مورد/);
  assert.match(snapshotValidation, /const requires = \(set: Set<string> \| null, value: unknown\)/);
  assert.match(relayFunction, /const integrityError = validateSnapshotIntegrity\(snapshot\)/);
});
