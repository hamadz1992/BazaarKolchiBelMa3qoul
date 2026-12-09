# Supabase Operational Mirror — implementation plan

## Goal and authority

Create a cloud mirror of the shop's operational data while keeping the Windows PostgreSQL database authoritative. Android must retain a durable local database and operation queue and continue supported workflows offline. Supabase is the cloud mirror/relay, not an independent accounting authority.

Current staffing scope: one local application user only. There is no employee-management requirement now. Do not create employee accounts, employee tables, or Supabase Auth identities for local staff in this phase. Preserve only the minimum local actor UUID attribution needed by existing business records; authentication remains separate from mirror data.

## Verified Windows baseline (2026-12-09)

The operator ran `npm run db:audit`. The read-only audit reported PASS, FAIL=0, WARN=0 for its 13 critical tables. The broader local inventory contains 39 public tables, 48 declared foreign keys, 6 trigger events (4 trigger objects), and 3 sequences. A schema-only PostgreSQL 18 export was generated at `backups/bazaar_schema_only.sql`; it contains DDL only, not business rows.

Critical-table audit counts:

| Table | Rows |
|---|---:|
| products | 310 |
| customers | 5 |
| sales | 62 |
| sale_items | 137 |
| payments | 62 |
| stock_movements | 175 |
| returns | 19 |
| return_items | 19 |
| expenses | 2 |
| customer_payments | 8 |
| customer_payment_allocations | 11 |
| sale_revisions | 4 |
| audit_logs | 99 |

The audit covers 13 required tables, not all 39. The full table inventory and schema findings are documented in `docs/SUPABASE_SOURCE_SCHEMA_REVIEW.md`. The backup archive was readable by `pg_restore --list`; a full isolated restore test is still required.

## Current cloud state

The four migrations already applied to the linked Supabase project create relay metadata/event structures, per-store sequence allocation, a mobile bootstrap barrier, and privilege hardening. They do not create the operational mirror and do not upload business rows. The Edge Function and end-to-end Android cloud sync are not yet production-ready.

## Operational mirror allow-list

Mirror only approved operational data, preserving source UUIDs and foreign-key relationships:

- Catalog: categories, units, products, product_barcodes.
- Customer ledger: customers, customer_payments, customer_payment_allocations.
- Sales and finance: sales, sale_items, payments, sale_revisions, returns, return_items, expenses.
- Inventory: stock_movements.
- Suppliers: suppliers, supplier_debts, supplier_payments.
- Cash: cash_sessions, cash_movements.
- Store configuration: store_settings, print_settings.
- Actor attribution: only a minimized projection needed to resolve existing local user references; no employee directory or cloud login accounts.
- Audit history: audit_logs only after retention, minimization, and privacy rules are approved.

Never copy local authentication/session secrets or local transport bookkeeping as operational data. Explicit exclusions include password hashes, auth_sessions/token_hash, auth_login_attempts/client IP telemetry, sync_outbox/inbox/cursors/events, store_sync_identity, mobile_push_tokens, schema_migrations, and migration_runs. Roles and permissions are not a cloud authorization source.

## Required architecture

1. Keep mirror tables in a dedicated non-public schema, planned name `app`, separate from `public.sync_events` and relay RPC objects.
2. Enable and FORCE RLS on every exposed mirror table. Default to no direct `anon` or `authenticated` table access. Revoke default schema/table/sequence privileges from PUBLIC/anon/authenticated and grant only the minimum required to reviewed server-side functions.
3. Never ship Supabase service-role credentials or relay signing secrets in Android.
4. Keep Windows PostgreSQL as the canonical writer for business and financial records. A Windows worker publishes committed, idempotent changes to the cloud mirror.
5. Android writes first to durable local storage and a durable operation queue. An operation must carry stable store_id, device_id, operation_id, entity identity, schema version, and applicable aggregate version.
6. Define cloud acceptance and canonicalization states explicitly. A locally queued or cloud-relayed financial operation must not be displayed as canonically accepted until the Windows authority or an approved durable offline authorization protocol confirms it.
7. Treat sales, payments, returns, allocations, stock movements, supplier payments/debts, and cash movements as append-only business facts or explicitly revisioned records. Corrections use compensating/revision events; never blind last-write-wins.
8. Use uniqueness/idempotency constraints at the server boundary. Replayed operations must return the original outcome and must not create duplicate sales, payments, returns, or stock movements.
9. Build a versioned initial snapshot protocol with a consistent high-water mark, chunked import, resumable checkpoints, row counts, deterministic checksums, and FK dependency order.
10. Cloud-to-Windows changes enter an authenticated inbox and pass business validation plus transactional idempotency. Never write cloud payloads directly into local financial tables.
11. Android credential renewal must continue while Windows is offline. The feature branch now implements 15-minute access JWTs, a device-scoped 30-day rotating refresh secret, SHA-256-only server storage, an atomic Supabase rotation RPC, a two-minute idempotent retry window, and native Android Keystore refresh. This is code-complete for credential renewal but is not deployed to Supabase; staging verification and device-revocation operations remain release gates.

## Source schema rules to preserve

- Financial amounts use numeric(14,2); quantities use numeric(14,3).
- Timestamps use timestamp with time zone; identifiers are UUID except documented bigint sequence-backed identifiers such as product_barcodes.id.
- Preserve JSONB revision/settings payload semantics.
- Preserve all required primary/unique/check constraints and FK delete actions after explicit review.
- Preserve cross-table product/barcode uniqueness behavior in the cloud through a concurrency-safe database constraint/trigger or equivalent transactional implementation.
- Preserve business invariants for sales totals/discounts, returns, payments/allocations, inventory ledger, cash sessions, and supplier ledger.
- Review the duplicate sale_items line_total nonnegative check and equivalent/redundant indexes before generating mirror DDL. Do not alter the Windows source schema as part of mirror work.

## Snapshot and import safety gates

- Create an encrypted backup and prove it can be restored into an isolated database before any production export/import.
- Generate mirror DDL from the complete current schema, not from the initial migration alone.
- Use a staging-only schema/project first.
- Export only an approved table/column allow-list; exclude sensitive columns even when a table is allowed.
- Use deterministic IDs and preserve FK relationships; import parents before children.
- Coordinate a consistent snapshot and record snapshot_id, schema_version, source high-water mark, counts, chunk checkpoints, and checksums.
- Make imports resumable and idempotent. Never TRUNCATE destination tables as a retry strategy.
- Compare per-table counts, FK orphans, unique constraints, financial totals, invoice/payment/return invariants, inventory ledger totals, and checksums.
- Run a second dry run and require zero inserts/updates/deletes.
- Production import requires explicit final approval after the staging report is reviewed.

## Required release gates

Before calling the mirror live, pass: schema/constraint/index/trigger review; staging DDL; RLS and cross-store isolation tests; duplicate replay and out-of-order event tests; worker restart and chunk retry tests; interrupted bootstrap recovery; financial and inventory reconciliation; Edge Function deployment review; Windows worker integration; Android durable queue and offline credential renewal; Windows-offline and multi-device tests; backup restore test.

No APK build is included. No production data upload or destructive Windows schema/data change is authorized by this plan.


## Repository implementation progress

- Added `supabase/migrations/20261209000200_app_mirror_foundation.sql`: creates the isolated `app` schema, revokes direct client-role access, sets default privileges to deny, and creates server-side bootstrap-run metadata with RLS and FORCE RLS.
- Added `supabase/tests/app_mirror_security.sql`: staging assertions for schema/table grants, RLS/FORCE RLS, no permissive policies, and the server role's required metadata privileges.
- Added `supabase/migrations/20261209000300_mobile_device_refresh.sql`: a default-deny device credential registry and atomic refresh-token rotation RPC. Raw refresh secrets are never stored in Supabase.
- Added `supabase/tests/mobile_device_refresh_security.sql`: checks client-role isolation and exercises first rotation, idempotent replay after a lost response, wrong-next-token rejection, expiry, and revocation.
- Updated the Windows token issuer and Edge Function to provision and rotate credentials. Android now encrypts access/refresh credentials with Android Keystore and can refresh natively through WebView or WorkManager while Windows is offline.
- GitHub Actions has successfully applied all relay and mirror foundation migrations to disposable PostgreSQL 16, run both SQL security suites, run Windows unit/security/financial/sync integration suites, and build the Windows frontend. Android Node contract tests and Android unit tests also passed without assembling an APK.
- These are repository/CI results only. The new refresh migration and updated Edge Function have not been deployed to the linked Supabase project.
- The operational business tables are deliberately not generated yet: final per-column DDL must be reconciled against the complete schema-only export and reviewed for every FK action, partial unique index, trigger invariant, and sensitive column.
