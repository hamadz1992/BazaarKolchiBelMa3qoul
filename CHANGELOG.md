- Fixed Windows cloudflared discovery so missing installations trigger the automatic Quick Tunnel bootstrap instead of spawn ENOENT.
- Remote Quick Tunnel remains optional and does not require a domain or Cloudflare account.

## 0.4.8
- Quick Tunnel now bootstraps the official cloudflared Windows binary automatically when missing.
- No manual PATH setup or separate cloudflared installation is required.

## 0.4.6
- Added one-time Cloudflare named Tunnel setup for permanent HTTPS remote access.
- Desktop auto-starts the configured Tunnel and keeps local/LAN API behavior unchanged.
- Stores remote endpoint metadata under ProgramData for use by the Android client.

## 0.4.5
- Added optional remote access through a persistent Cloudflare Tunnel.
- Desktop starts the tunnel automatically only when `CLOUDFLARE_TUNNEL_TOKEN` is configured.
- LAN/local access remains unchanged.
- No direct public exposure of port 8787 is required for the tunnel mode.
- Added remote setup helper and configuration documentation.

# 0.3.2 — Financial & authorization hardening

- Scoped `/api/mobile/bootstrap` datasets by the authenticated user's permissions.
- Added `customer_payments.source_sale_id` so sale-generated debt settlement payments can be reversed safely.
- Unified customer overpayment/debt settlement logic between sale creation and sale updates.
- Reversed sale-generated customer payments when a sale is edited or cancelled, including their cash movements.
- Made login failure accounting atomic per username with PostgreSQL advisory locking and stale-window reset handling.
- Added regression coverage for permission-scoped bootstrap, settlement invariants, source-sale tracking, and concurrent login throttling.

# 0.3.1 — Integrity hardening

- Made mobile sync idempotency atomic: the operation lock, business write, and sync result now commit in one PostgreSQL transaction.
- Added persisted sync results and `user_id`/`applied_at` metadata for safe retries and auditing.
- Added a PostgreSQL partial unique index enforcing at most one open cash session.
- Added concurrency coverage for identical sync operations and concurrent cash opening.
- Changed `ADMIN_PASSWORD` to bootstrap-only behavior; existing admin passwords are no longer overwritten on server restart.
- Strengthened login throttling with username-level aggregation and audit records for failed logins.
- Added regression checks for the new integrity guarantees.

# 0.3.0

## Production hardening

- Enabled Electron sandboxing for the main and POS windows.
- Strengthened the critical hardening check so it verifies the main BrowserWindow instead of matching any unrelated sandbox configuration.
- Added API security response headers (`nosniff`, frame denial, referrer policy, permissions policy).
- Added static security-hardening tests for Electron isolation, authentication, sync idempotency hooks, and security headers.
- Kept the existing 6-digit password policy unchanged, including the current login lockout behavior.
- Kept Electron at the existing locked `43.2.0` dependency for this hardening build; upgrade separately after dependency/lockfile validation.

## 0.2.14


- إضافة تنبيه السلع الراكدة بعد 60 يومًا دون بيع.
- اقتراح تخفيض تلقائي 10% / 15% / 20% حسب مدة الركود، مع حماية حد أدنى يساوي تكلفة الشراء + 5%.
- إمكانية تطبيق السعر المقترح من لوحة التحكم مع تسجيل العملية في Audit.
- لا تغيير في واجهات أو بروتوكول مزامنة تطبيق الهاتف.

## إصلاح جلسة المصادقة والصندوق
- عند انتهاء Token المحفوظ، يعيد التطبيق إظهار تسجيل الدخول بدل إبقاء الواجهة مفتوحة ثم رفض عمليات الصندوق برسالة «يجب تسجيل الدخول».
- مسح Token القديم من واجهة Electron عند استلام HTTP 401.
- توحيد انتقال التطبيق إلى شاشة تسجيل الدخول عند انتهاء الجلسة.
- لم يتم تغيير كلمة مرور المدير أو بيانات PostgreSQL.

# Mobile update — 2026-08-19

## تطبيق الهاتف
- إعادة بناء واجهة الهاتف لتسجيل الدخول والبيع والعملاء والمخزون والمزيد.
- إضافة IndexedDB محلي لطابور العمليات والبيانات المخزنة للعمل Offline.
- إضافة مزامنة آمنة بالـ `deviceId + operationId` لمنع التكرار.
- إضافة مزامنة للمنتجات والعملاء والمبيعات ودفعات العملاء والمصاريف وحركات الصندوق والمرتجعات وتعديلات المخزون والمفضلة.
- إضافة `/api/mobile/bootstrap` لتحميل لقطة تشغيلية أولية للهاتف.
- تشديد CORS الافتراضي ليشمل خادم الهاتف المحلي.
- إضافة شاشة Online/Offline ومزامنة تلقائية عند عودة الاتصال.
- إضافة Service Worker/PWA cache للتطبيق المحمول.


## 2026-08-19 — Receipt, barcode, and invoice numbering fixes
- Unified receipt preview in POS and printing using the same React preview component.
- Added machine-readable EAN-13 barcode generation for invoice numbers.
- Added PostgreSQL-backed sequential invoice numbering starting from 1 for new invoices when no numeric invoice exists.
- Applied explicit Windows paper sizes for silent printing.

# Changelog

## 1.0.0 — Runtime hardening baseline
- PostgreSQL as the single runtime source of truth.
- Removed destructive invoice-reset migration from production migrations.
- Removed unused legacy import/reset runtime tools.
- Added transaction-safe customer payment rebalance during returns.
- Added historical cash adjustments when no open cash session exists.
- Restricted CORS to an explicit allowlist.
- Added login rate limiting and temporary lockout.
- Added automated critical security checks.
- Added automated financial integration tests.
- Split POS barcode modal into a component and barcode focus into a hook.
- Removed four confirmed unused CSS files.
- Consolidated project documentation into README + docs + changelog.

## 0.2.x — Previous development iterations
See repository history for prior feature patches and prototype notes.

- Updated application password policy to exactly 6 digits.

## Mobile LAN login fix
- Allow PWA origins on private LAN IPv4 addresses using port 4174 for development.
- Show explicit API/network error in mobile login instead of silently failing.

- Fixed desktop POS popup URL handling so the POS window loads correctly in development and packaged mode.


## Invoice receipt polish / barcode fix — 2026-08-22
- Removed duplicate invoice number printed below the barcode in Desktop receipts.
- Removed barcode label and human-readable duplicate text from the barcode area.
- Enlarged Code 128 barcode with quiet zones and crisp rendering for scanner readability on Desktop and Mobile.
- Cleaned up receipt footer/barcode presentation without changing accounting logic.

## 0.2.13 - Security & permissions alignment

- Unified the permissions catalog between PostgreSQL, API authorization, and the Permissions UI.
- Added dedicated permissions for customer payments, expenses, cash operations, backups, settings, and invoice editing.
- Removed operational `bazaar_last_sync` LocalStorage usage; connection-check state is runtime-only.
- Removed unused `pos-tuning.css` so release security checks can pass.
- Electron packaging now explicitly excludes local `.env` files from the application archive.
- The existing administrator password policy/value is intentionally unchanged in this release.

## 0.4.7
- Default remote access now uses Cloudflare Quick Tunnel without requiring a domain or Cloudflare account.
- The generated HTTPS URL is detected and saved to ProgramData\BazaarKolchiBelMa3qoul\remote.json.
- Named Tunnel configuration remains supported when present.

- تم تحديث تصدير Excel إلى صيغة XLSX الحديثة بدل XLS القديمة.

## 0.5.8

- Repair ownership of existing Bazaar application tables, sequences, views, and functions during installation and updates so database migrations can run under `bazaar_app`.
- Run the ownership check during NSIS updates as well as first-time installation.
- Keep PostgreSQL data in place; the repair changes object ownership and grants only, and does not drop or recreate the database.
