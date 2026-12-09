# Supabase Operational Mirror — Security and Data Mapping

Status: design contract only. This document does not create operational tables, deploy functions, or transfer data.

## Authority and staffing scope

- Windows PostgreSQL remains the canonical writer for business and financial records.
- Supabase is the cloud mirror and relay layer, not a second accounting authority.
- Android stores writes first in durable local storage and a durable operation queue.
- Current staffing scope is one local application user. Do not create an employee table, employee-management workflow, or Supabase Auth account for local staff in this phase.
- Preserve only the minimum local actor UUID attribution required by existing business foreign keys/history. Do not replicate local credentials or treat local roles/permissions as cloud authorization.
- Authentication, device identity, and operational actor attribution are separate concerns.

## Trust boundaries and authorization

- Put mirror tables in a dedicated non-public schema named `app`, separate from `public.sync_events` and relay RPC objects.
- Enable and FORCE RLS on every exposed mirror table.
- Default to no direct `anon` or `authenticated` table access. Revoke default schema/table/sequence privileges from PUBLIC, anon, and authenticated; grant only minimum required privileges to reviewed server-side functions.
- Every query/RPC must be store-scoped. A caller must not read or mutate another store by changing a store_id parameter.
- Never ship a service-role key or relay signing secret in Android.
- CORS is not authorization. The feature branch implements issuer/audience validation, 15-minute access expiry, store/device binding, a hashed single-use 30-day refresh secret, atomic rotation, a two-minute idempotent replay window, and Android Keystore storage/renewal while Windows is offline. Device revocation and deployment remain operational release gates.
- RLS tests must cover unauthenticated, authenticated, cross-store, and service-role execution contexts.

## Initial operational allow-list

Preserve source UUIDs and foreign-key relationships:

| Domain | Tables |
|---|---|
| Catalog | categories, units, products, product_barcodes |
| Customer ledger | customers, customer_payments, customer_payment_allocations |
| Sales and finance | sales, sale_items, payments, sale_revisions, returns, return_items, expenses |
| Inventory | stock_movements |
| Suppliers | suppliers, supplier_debts, supplier_payments |
| Cash | cash_sessions, cash_movements |
| Store configuration | store_settings, print_settings |
| Actor attribution | minimized projection only if required to resolve existing local user UUID references; no employee accounts |
| Audit | audit_logs only after retention, minimization, and privacy rules are approved |

This is an allow-list proposal. Generate final DDL from the complete current schema and approve each column individually. A table being allow-listed does not mean all its columns are safe to copy.

## Explicit exclusions / separate lifecycle

Do not copy these local records as operational mirror rows:

- users.password_hash or any password/reset/authentication secret;
- auth_sessions and token_hash values;
- auth_login_attempts and client IP/security telemetry;
- sync_outbox, sync_inbox, sync_relay_cursors, sync_events (the relay has its own cloud event contract);
- store_sync_identity (local installation identity is not a cloud tenant credential);
- mobile_push_tokens (device tokens need a separate narrowly scoped registration/rotation lifecycle);
- schema_migrations and migration_runs;
- local roles/permissions as cloud authorization grants.

Do not create employee identities in Supabase Auth. Do not reuse local password hashes as Supabase Auth credentials. Device authorization must be independent from employee/user management.

## Data types and source invariants

The inspected source schema uses UUID identifiers, timestamp with time zone, numeric(14,2) financial amounts, numeric(14,3) quantities, and JSONB settings/revision payloads. product_barcodes.id is bigint/sequence-backed. Preserve exact source precision, nullability, defaults, and identity semantics.

Preserve and test:
- sales subtotal/discount/total and allowed status invariants;
- sale item quantity, unit price, purchase price, and line total constraints;
- payment and customer-payment allocation relationships;
- return/return-item quantities and refund totals;
- stock_movements as a ledger, not a mutable stock balance substitute;
- supplier debt/payment status and amount rules;
- cash session and cash movement rules;
- uniqueness of primary product barcodes across products and product_barcodes aliases.

The source contains a duplicate/equivalent sale_items line_total nonnegative CHECK constraint. The mirror should implement one equivalent check after confirming the exact current DDL. Do not modify the Windows source as part of this work.

## Index review

Preserve indexes required for query patterns, uniqueness, idempotency, and partial predicates. The schema export reveals equivalent/redundant index candidates, including:
- auth_sessions(expires_at): idx_auth_sessions_expires_at and idx_auth_sessions_expiry;
- return_items(sale_item_id): idx_return_items_sale_item and idx_return_items_sale_item_id;
- sale_items(sale_id): idx_sale_items_sale and idx_sale_items_sale_id.

These are review candidates, not authorization to drop source indexes. The unique partial indexes on legacy_id fields, customer_payments.source_sale_id, the default customer flag, and the single open cash session encode important business rules and must not be lost.

## Snapshot and import contract

1. Produce a consistent PostgreSQL snapshot at a recorded source high-water mark while writes are coordinated.
2. Export only approved tables and columns. Exclude secrets and authentication/session data.
3. Use deterministic source IDs and import parents before children in FK dependency order.
4. Record snapshot_id, schema_version, source high-water mark, per-table row counts, chunk checkpoints, and deterministic checksums.
5. Make each chunk resumable and idempotent. Never TRUNCATE destination tables to retry.
6. Validate per-table counts, FK orphan counts, unique constraints, financial totals, invoice/payment/return invariants, stock ledger totals, and checksums.
7. Run a second dry run and require zero inserts/updates/deletes.
8. Keep client access read-only during bootstrap. Production import requires separate explicit approval after staging evidence is reviewed.

## Required staging gates

- Generate DDL from the complete current schema and compare every column, type, nullability, default, PK, unique/check constraint, FK action, index, sequence, and trigger behavior.
- Implement source trigger invariants explicitly; pg_dump schema export does not automatically migrate business behavior into a new schema.
- Test RLS and cross-store isolation.
- Test duplicate operation replay, out-of-order events, process restarts, partial chunk retry, and interrupted bootstrap.
- Verify sales, payments, returns, customer allocations, inventory, supplier ledger, and cash invariants against the canonical Windows database.
- Complete a full isolated restore test of the Windows backup.
- Do not claim the mirror is live until the Windows worker, Edge Function, Android durable queue, offline credential renewal, Windows-offline tests, multi-device tests, and restore tests pass.

## Verified source baseline (2026-12-09)

- 39 public tables, 48 declared foreign keys, 6 trigger events (4 trigger objects), and 3 sequences.
- Local source RLS is disabled on all 39 tables and there are no local policies. This describes the local database schema; it does not establish internet exposure.
- Trigger behavior includes updated_at maintenance for expenses/sales and cross-table barcode uniqueness enforcement for products/product_barcodes.
- Four functions were observed: two barcode uniqueness functions, sync outbox enqueue, and updated_at maintenance.
- The local audit covered 13 critical tables and reported zero failures/warnings.
- The code now uses 15-minute access JWTs and 30-day device refresh credentials, but the new refresh migration and Edge Function are not deployed. Until staging tests pass, offline renewal is not active in the linked Supabase project.

## Non-goals

- No employee-management system or employee Supabase Auth accounts in this phase.
- No APK build.
- No production data upload in this phase.
- No destructive schema/data changes to the Windows source database.
- No claim that a full operational mirror or Android cloud sync is currently live.


## Device refresh implementation (committed, not deployed)

The feature branch adds `public.mobile_relay_devices` with client-denied RLS, a SHA-256 refresh-token digest, fixed store/device/user/permission scope, expiry, and revocation state. A SECURITY DEFINER RPC rotates the digest atomically and allows a two-minute idempotent replay only when the deterministic next digest matches. The Edge Function derives the next secret using the server-only signing secret; Android stores the raw secret only in device-bound Keystore ciphertext. The Windows API provisions the digest on authenticated token issuance. Disposable PostgreSQL CI has applied the migration and exercised rotation, lost-response replay, wrong-digest rejection, expiry, revocation, and grants. The linked Supabase project has not received this migration or Edge Function update.

## Initial repository foundation (not deployed)

The branch now contains `supabase/migrations/20261209000200_app_mirror_foundation.sql`, which establishes the isolated `app` namespace and a minimal `app.mirror_bootstrap_runs` metadata table. The table stores snapshot identifiers, schema version, source high-water mark, per-table counts/checksums, status, and timestamps; it does not store operational row payloads.

The companion `supabase/tests/app_mirror_security.sql` asserts that anon/authenticated have no schema or table access, RLS and FORCE RLS are enabled, no policies accidentally grant access, and service_role has only the required server-side metadata privileges.

Neither file has been applied to Supabase or executed in staging yet. This is a committed migration/test scaffold, not a claim that the operational mirror is deployed. Do not add business tables until the complete source DDL is reconciled and reviewed.
