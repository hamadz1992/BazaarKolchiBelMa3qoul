# Supabase Operational Mirror — implementation plan

## Goal

Create a cloud mirror of the shop's operational data while keeping the Windows PostgreSQL database authoritative. Android must keep a durable local database and continue core POS workflows offline. Supabase is the cloud availability/mirror layer and relay, not a new independent authority for financial truth.

## Verified Windows baseline (2026-12-09)

The operator ran `npm run db:audit` locally. The read-only audit reported PASS, FAIL=0, WARN=0, with these row counts:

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

This audit checks 13 required tables only. It is not a complete inventory/count of every table in the database and does not prove that a cloud copy exists.

## Current cloud state

The four migrations under `supabase/migrations/` have been applied to the linked Supabase project. They create the relay event log, per-store relay sequence allocator, mobile bootstrap barrier, and privilege hardening. They do not create the operational mirror or upload business rows.

## Data-domain inventory to map

The source schema is assembled by `database/migrations/001_initial_schema.sql` through `037_sync_outbox_relay_sequence.sql`. The mirror design must explicitly map, at minimum:

- Catalog: categories, units, products, product_barcodes.
- Customer ledger: customers, customer_payments, customer_payment_allocations.
- Sales and finance: sales, sale_items, payments, sale_revisions, returns, return_items, expenses.
- Inventory: stock_movements.
- Supplier ledger: suppliers, supplier_debts, supplier_payments.
- Cash and store configuration: cash_sessions, cash_movements, store_settings, print_settings, and any current store-level settings.
- Audit history: audit_logs, subject to a documented retention/privacy policy.

Do not blindly copy every local infrastructure table. The following require separate treatment and must not be copied as operational mirror rows: password hashes, auth_sessions, login-attempt records, local sync_outbox/inbox/cursors, store installation identity, and device push tokens. User/role metadata needs a deliberate identity mapping; never reuse local password hashes as Supabase Auth credentials.

## Required architecture

1. Put mirror tables in a dedicated non-public schema (planned name: `app`) to keep them separate from `public.sync_events` and the relay RPC.
2. Enable RLS and deny direct anon/authenticated access by default. Access must go through authenticated server-side APIs or narrowly scoped policies; never expose a service-role key to Android.
3. Keep Windows PostgreSQL as the primary writer for business records. A Windows worker publishes committed, idempotent changes to the mirror and relay.
4. Android writes to a durable local queue with stable device and operation IDs. Cloud-available operations must remain safe when Windows is offline; financial operations require an explicit canonicalization/conflict policy before they can be accepted as final.
5. Sales, payments, returns, allocations, and stock movements are append-only business facts. Corrections use explicit revisions/compensating events; do not use blind last-write-wins.
6. Build a versioned initial snapshot protocol with a consistent high-water mark, chunked import, resumable checkpoints, and per-table counts/checksums.
7. Treat cloud-to-Windows reconciliation as a separate authenticated inbox process. Do not let a cloud mirror write directly into local financial tables without validation and transactional idempotency.
8. Implement device credential renewal that works when Windows is offline; the existing relay JWT lifetime is capped at 24 hours and is not sufficient for indefinite background sync by itself.

## Data migration safety gates

- Create an encrypted, restorable backup of Windows PostgreSQL before any export/import.
- Use a staging schema/project first; never import into the production mirror on the first attempt.
- Export only an allow-listed set of columns/tables. Exclude secrets and authentication/session data.
- Use deterministic IDs and preserve foreign-key relationships.
- Make imports resumable and idempotent; never truncate destination tables as a retry strategy.
- Compare row counts for every included table, FK orphans, financial totals, inventory totals, invoice/payment/return invariants, and checksums before cutover.
- Verify a second dry run produces zero inserts/updates.
- Production import requires an explicit final confirmation after the staging report is reviewed.

## Release gates

Do not claim the cloud mirror is live until schema migrations, staging import, reconciliation, RLS review, Edge Function deployment, Windows worker tests, Android durable offline queue, credential renewal, Windows-offline tests, multi-device tests, and restore tests all pass.

Do not build an APK as part of this work unless separately requested.
