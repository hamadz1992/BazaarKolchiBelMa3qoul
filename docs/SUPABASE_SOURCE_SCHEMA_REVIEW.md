# Windows PostgreSQL Source Schema Review

Date inspected: 2026-12-09
Source: schema-only export from the live Windows PostgreSQL 18.6 database, public schema. No row data is included in the export.

## Scope and verified inventory

- 39 public tables.
- 48 declared foreign keys.
- 4 trigger objects (6 trigger events).
- 4 functions.
- 3 sequences.
- 372 constraints were reported by the architecture audit.
- 302 columns across the 39 tables.
- Local RLS is disabled on all 39 source tables; no policies were found.
- The read-only `npm run db:audit` reported PASS, FAIL=0, WARN=0 for its 13 critical tables.

This document records observations for mirror design. It is not a migration script and does not authorize source database changes.

## Core data types

- Identifiers are UUID in the business schema, with sequence-backed bigint identifiers where present (including product_barcodes.id).
- Financial amounts use numeric(14,2).
- Product, sale, and return quantities use numeric(14,3).
- Timestamps use timestamp with time zone.
- Settings and sale revision payloads use JSONB.
- Settings percentages use numeric(6,2).

Mirror DDL must preserve precision, timezone semantics, nullability, defaults, and foreign-key actions.

## Functions and triggers

Observed functions:
1. enforce_alias_barcode_uniqueness(): prevents a product_barcodes barcode from conflicting with a primary products.barcode.
2. enforce_product_barcode_uniqueness(): prevents a products.barcode from conflicting with an alias barcode assigned to another product.
3. enqueue_sync_outbox(...): records an idempotent local outbox event with store/device/operation/entity metadata and aggregate version.
4. touch_updated_at(): updates NEW.updated_at on update.

Observed trigger objects:
- product_barcodes_primary_conflict: BEFORE INSERT OR UPDATE OF barcode on product_barcodes.
- products_barcode_alias_conflict: BEFORE INSERT OR UPDATE OF barcode on products.
- trg_expenses_touch_updated_at: BEFORE UPDATE on expenses.
- trg_sales_touch_updated_at: BEFORE UPDATE on sales.

The two barcode triggers enforce a cross-table uniqueness invariant. A plain UNIQUE constraint on each individual table is not sufficient to preserve that invariant in the mirror. Implement it concurrency-safely and test concurrent writes.

## Important constraints and business invariants

- Products: nonnegative stock/minimum stock/purchase price/sale price.
- Sale items: item type restricted to product/direct_amount; positive quantity; nonnegative unit/purchase prices and line total.
- Sales: nonnegative monetary fields, discount not above subtotal, total equals subtotal minus discount, constrained status values.
- Returns and return items: positive returned quantity and nonnegative refund/return totals.
- Payments and customer payment allocations: positive allocation/payment amounts where specified and valid sale/customer references.
- Stock movements: quantity is nonzero; preserve as a ledger.
- Supplier debts/payments: positive amounts and active/cancelled status.
- Cash movements/balances: nonnegative amount/balance rules and one-open-session unique partial index.
- Sync transport tables have their own sequence/status/attempt constraints but are excluded from operational mirror replication.

The schema export contains two equivalent sale_items line_total nonnegative CHECK constraints with different generated names. The mirror should create one equivalent constraint; do not alter the source table as part of this task.

## Unique and partial unique rules to preserve

- Primary keys on all tables.
- Unique products.barcode and product_barcodes.barcode, plus cross-table conflict prevention.
- Unique sales.invoice_number.
- Unique users.username, roles.name, permissions.code, categories.name, units.name, and auth_sessions.token_hash (auth table excluded from mirror).
- Unique sale_revisions(sale_id, revision_no).
- Unique customer_payment_allocations(customer_payment_id, sale_id).
- Unique sync_events(device_id, operation_id), and store/sequence and store/device/operation uniqueness on relay transport tables.
- Partial unique indexes: customer_payments(source_sale_id) where not null; customers(legacy_id), expenses(legacy_id), products(legacy_id), sales(legacy_id), stock_movements(legacy_id) where not null; customers(is_default) where true; cash_sessions(status) where status='open'.

Transport and authentication uniqueness constraints belong to their respective separate subsystems and must not be copied indiscriminately into the operational mirror.

## Index redundancy candidates

The schema export shows equivalent index definitions that may be redundant:
- auth_sessions.expires_at: idx_auth_sessions_expires_at and idx_auth_sessions_expiry.
- return_items.sale_item_id: idx_return_items_sale_item and idx_return_items_sale_item_id.
- sale_items.sale_id: idx_sale_items_sale and idx_sale_items_sale_id.

These are candidates for performance review only. Do not drop or rename indexes in the Windows source database without query-plan evidence and a separately approved migration. Retain all unique/partial unique indexes that encode business invariants.

Other indexes support common product/customer lookup, chronological sales and returns, stock ledger access, supplier ledgers, cash session activity, and pending relay event scans. The mirror should retain only indexes justified by its query workload while preserving all uniqueness guarantees.

## Sensitive tables and columns

Do not mirror:
- users.password_hash;
- auth_sessions/token_hash;
- auth_login_attempts and client IP/security telemetry;
- local sync_outbox, sync_inbox, sync_relay_cursors, sync_events;
- store_sync_identity;
- mobile_push_tokens;
- schema_migrations and migration_runs;
- local authentication/role grants as cloud authorization.

Current staffing scope is one local user. No employee directory or employee Supabase Auth accounts are required. If business rows require a user reference, retain only a minimized actor projection or stable source UUID without credentials.

## Operational mirror design implications

- Use a dedicated app schema with RLS and FORCE RLS.
- Default-deny direct client access and keep service credentials server-side.
- Keep Windows PostgreSQL canonical for business/financial writes.
- Use idempotent operation IDs and transactional inbox reconciliation.
- Use append-only/compensating events or explicit revisions for financial corrections, never blind last-write-wins.
- Bootstrap with a consistent snapshot, high-water mark, FK-ordered chunks, checkpoints, row counts, and checksums.
- Never use TRUNCATE as an import retry strategy.
- No production import until staging RLS, duplicate replay, interrupted import, financial reconciliation, and restore tests pass.

## Backup status

A custom-format PostgreSQL backup archive was created and `pg_restore --list` successfully read its table of contents. A full restore into an isolated database has not yet been verified and remains a release gate.
