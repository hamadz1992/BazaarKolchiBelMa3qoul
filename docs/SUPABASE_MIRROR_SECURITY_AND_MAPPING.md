# Supabase Operational Mirror — Security and Data Mapping

Status: design contract only. This document does not create tables, deploy functions, or transfer data.

## Authority and trust boundaries

- The Windows PostgreSQL database remains the canonical writer for business and financial records.
- Supabase stores a per-store operational mirror and the mobile relay log. It is an availability/synchronization layer, not a second accounting authority.
- Android writes first to durable local storage and a durable operation queue. The UI must not report a financial operation as canonically accepted until the defined server/Windows acceptance state is reached.
- Every operation carries stable store_id, device_id, operation_id, entity identity, schema version, and (where applicable) aggregate version. Enforce uniqueness at the server boundary.
- Financial facts (sales, payments, returns, allocations, stock movements, supplier payments/debts, cash movements) are append-only or revisioned. Corrections use explicit compensating/revision events; never blind last-write-wins.
- Cloud-to-Windows writes enter an authenticated inbox and pass business validation plus transactional idempotency. Never write cloud payloads directly into local financial tables.

## Proposed schema boundary

- Keep mirror data in a dedicated schema named `app`, separate from `public.sync_events` and relay RPC objects.
- Enable and FORCE RLS on every exposed mirror table. Default to no direct `anon` or `authenticated` table access. Grant access only through narrowly scoped, reviewed server-side functions or explicit per-store policies.
- Revoke default schema/table/sequence privileges from `PUBLIC`, `anon`, and `authenticated`; grant only the minimum required to the server-side service role. Never ship a service-role key or relay signing secret in the Android package.
- Verify that every query and RPC is store-scoped. A caller must not be able to change or infer another store's data by altering a store_id parameter.
- CORS is not an authorization mechanism. Relay tokens require expiry, issuer/audience checks, device/store binding, revocation/rotation, and a renewal path that works while Windows is offline.

## Initial mirror allow-list

Mirror business data and preserve source UUIDs and foreign-key relationships:

| Domain | Tables |
|---|---|
| Catalog | categories, units, products, product_barcodes |
| Customer ledger | customers, customer_payments, customer_payment_allocations |
| Sales and finance | sales, sale_items, payments, sale_revisions, returns, return_items, expenses |
| Inventory | stock_movements |
| Suppliers | suppliers, supplier_debts, supplier_payments |
| Cash | cash_sessions, cash_movements |
| Store configuration | store_settings, print_settings |
| User attribution | a deliberately minimized user identity projection only; preserve source user UUIDs needed by business foreign keys |
| Audit | audit_logs only after retention, minimization, and privacy rules are specified |

The table list is an allow-list proposal, not proof that every listed table has already been mapped to its final current column definition. Build the actual mirror DDL from the complete current schema (all migrations through the latest version), not from the initial migration alone.

## Explicit exclusions / separate treatment

Do not copy these local security, installation, or transport records as operational mirror rows:

- users.password_hash and any password/reset/authentication secret;
- auth_sessions and token_hash values;
- auth_login_attempts and client IP/security telemetry;
- sync_outbox, sync_inbox, sync_relay_cursors, sync_events (the relay has its own cloud event contract);
- store_sync_identity (local installation identity is not a cloud tenant credential);
- mobile_push_tokens (device tokens require a separate narrowly scoped registration/rotation lifecycle);
- schema_migrations and migration_runs (local deployment bookkeeping);
- user authentication credentials. Do not reuse local password hashes as Supabase Auth credentials.

Roles, permissions, and user-role assignments must not be trusted merely because they came from a local row. Define the cloud actor/device authorization mapping separately and preserve only the minimum attribution identifiers required by business records.

## Snapshot and import contract

1. Produce a consistent PostgreSQL snapshot at a recorded source high-water mark while writes are coordinated.
2. Export only the approved table/column allow-list. Exclude sensitive columns even if their table is allowed.
3. Use deterministic source IDs and import parents before children in FK dependency order.
4. Chunk large tables; record snapshot_id, schema_version, source high-water mark, per-table row counts, chunk checkpoints, and deterministic checksums.
5. Make each chunk resumable and idempotent. Never TRUNCATE destination tables to retry.
6. Validate every table's row count, FK orphan count, unique constraints, numeric totals, invoice/payment/return invariants, stock ledger totals, and checksums.
7. Run a second dry-run and require zero inserts/updates/deletes.
8. Keep the mirror read-only to clients during import. Production import requires a separate explicit approval after staging evidence is reviewed.

## Required staging gates

- Build a staging-only schema/project and apply DDL generated from the latest complete local migration set.
- Confirm every source column's type, nullability, default, primary key, unique/check constraint, FK action, index, and trigger behavior.
- Reimplement required business invariants explicitly; source triggers are not automatically carried over by data export.
- Test RLS with unauthenticated, ordinary authenticated, cross-store, and service-role contexts.
- Test duplicate operation replay, out-of-order events, process restarts, partial chunk retry, and interrupted bootstrap.
- Compare counts and financial/inventory invariants before considering any production import.
- Do not report the mirror as live until Windows worker, Edge Function, Android durable queue, credential renewal, Windows-offline tests, multi-device tests, and restore tests pass.

## Known source baseline (2026-12-09)

- 39 public tables, 48 declared foreign keys, 6 triggers, 3 sequences.
- Local source RLS is disabled on all 39 tables and there are no local policies. This is a local database security posture observation, not evidence that the local database is internet-exposed.
- Trigger behavior currently includes updated_at maintenance for expenses/sales and cross-table barcode uniqueness enforcement for products/product_barcodes.
- The local audit covered 13 critical tables and reported zero failures/warnings; exact counts for all 39 tables were inventoried separately.
- The existing relay Edge Function validates short-lived device-bound JWTs and relays typed events. Its 24-hour maximum token lifetime is not a durable renewal strategy for Android background sync while Windows is offline.

## Non-goals

- No APK build.
- No production data upload in this phase.
- No destructive schema/data changes to the Windows source database.
- No claim that a full operational mirror or Android cloud sync is currently live.
