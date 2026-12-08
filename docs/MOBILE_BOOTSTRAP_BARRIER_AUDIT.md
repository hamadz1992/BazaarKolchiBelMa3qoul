# Mobile bootstrap barrier audit

Status: **database write barrier implemented in migration 036 and wired into the snapshot read cut; full relay bootstrap remains disabled pending event-coverage and relay-boundary work**.

Target branch: `feature/supabase-relay-api`

## Findings from the current Windows implementation

1. `database/migrations/011_sync_outbox.sql` allocates a per-store sequence and inserts an outbox row in `enqueue_sync_outbox()`. Its advisory transaction lock is keyed by `device_id:operation_id`; it serializes duplicate operation IDs, not business writes against a bootstrap snapshot.
2. Business mutations are spread across modules and commonly use `withOptionalTransaction(client, work)` or independent `withTransaction()` calls. Examples inspected include stock adjustment, return creation, expense creation/cancellation, and sales/customer/product paths. Their business-row writes occur before the outbox enqueue call in at least some paths.
3. `server/mobile-bootstrap-snapshot.mjs` currently uses a read-only repeatable-read transaction and reads `sync_outbox.MAX(sequence)`. That is a consistent PostgreSQL read cut, but it is not a proof that every business mutation represented in the cut has a committed outbox event included in the boundary.
4. The original `server/supabase-sync-worker.mjs` delivery loop could continue after an earlier event failed, allowing a later local sequence to be appended first. This was corrected on this branch: the worker now selects the earliest unsent rows regardless of retry due-time, stops at the first not-yet-due or non-pending row, and stops the batch on the first delivery failure. This prevents new gaps from being introduced by that loop. It does not repair any out-of-order relay history that may already exist, and multi-process worker exclusion still needs verification.
5. The current bootstrap response correctly reports `relaySnapshot.complete: false` with `relay-barrier-not-established`. Do not change this to true based only on the local outbox maximum or on a repeatable-read snapshot.

## Catalog and Excel event coverage added

- Added `server/sync-outbox-events.mjs` as a reusable transactional typed-event writer.
- Category and unit create/update/deactivate APIs now write their row mutation and corresponding `category.*` / `unit.*` event in the same PostgreSQL transaction.
- Excel import now emits category/unit snapshots, product metadata snapshots (including aliases), and a separate `stock.adjusted` event for each opening-stock or changed-stock movement. Each event receives a distinct operation ID and is committed atomically with the import.
- New Excel products send zero stock in the metadata event when an opening movement follows, preventing mobile from applying the opening quantity twice.
- The Supabase Edge Function now authorizes catalog event types and includes them in the `products.view` pull scope.
- Windows inbound sync now applies category/unit events transactionally. Android IndexedDB now applies the same event families to its cached catalog record and marks the inbox row applied in the same transaction.
- Android changes are on `feature/supabase-mobile-sync`, not the Windows repository branch.

## Implemented on this branch

- Added `database/migrations/036_mobile_bootstrap_write_barrier.sql`.
- The migration creates `mobile_bootstrap_write_barrier()` and BEFORE-row triggers for categories, units, products, product_barcodes, customers, sales, sale_items, payments, stock_movements, returns, return_items, customer_payments, customer_payment_allocations, and expenses.
- Every affected write transaction acquires the same per-store transaction-scoped advisory lock before changing its first covered row and holds it through commit/rollback. This also covers Excel imports and inbound sync application for those tables without relying on their JavaScript call sites.
- `server/mobile-bootstrap-snapshot.mjs` detects the installed trigger function, acquires the matching session-level advisory lock before opening its repeatable-read, read-only transaction, and releases it afterward. If PostgreSQL cannot confirm unlock, the pooled connection is destroyed so a session lock cannot leak into the pool.
- The lock only establishes a consistent local snapshot cut. It is not yet held through relay drain/high-water capture, and it does not prove every mutation has a corresponding outbox event. Therefore `relaySnapshot.complete` remains false.

## Event-coverage gaps found

- `server/catalog.mjs` writes categories and units directly without enqueueing relay events.
- `server/excel.mjs` can create/update categories, units, products, barcodes, and stock movements in one transaction without emitting corresponding typed outbox events.
- `server/sales.mjs` has a revisioned sale update path that emits `sale.updated`, but the Android inbound handler currently retains that event as blocked/conflict pending a safe revisioned handler.
- The trigger migration intentionally covers the historical snapshot's replicated tables. User-specific favorites, print/store settings, suppliers, supplier debts/payments, audit records, and removed cash-register tables are outside this mobile business snapshot and are not trigger-covered.
- Before enabling complete bootstrap, add idempotent typed events for catalog and import mutations (including tombstones/soft-deletes where relevant), and verify every event payload and inbound apply path. Decide explicitly whether supplier data belongs in the mobile scope; it is currently excluded.

## Required barrier design

The barrier must cover *all replicated business-table writes*, not merely the outbox enqueue function:

- Establish one documented per-store advisory-lock key shared by the snapshot path and every replicated business write.
- Acquire the writer lock before the first business-row mutation and hold it through the transaction commit. The preferred enforcement mechanism is a database trigger on every replicated table, calling a shared transaction-scoped lock function; this avoids relying on every JavaScript caller to remember a wrapper. The final table list must be derived from the complete event/write inventory before installing the trigger.
- For bootstrap, acquire the matching session-level advisory lock on a dedicated connection **before** beginning the repeatable-read transaction. Then create the database snapshot and capture the committed local outbox boundary. Keep new business writes blocked until every outbox event at or below that boundary has been durably accepted by the relay and the relay high-water mark is read. Release the lock in a `finally` block. This ordering must be validated against PostgreSQL advisory-lock semantics and connection failure handling in integration tests.
- The outbound worker must preserve local sequence order. It must stop at the first undelivered sequence (including retry/backoff states) rather than appending later events and allowing a relay cursor to pass a gap. A durable relay acknowledgement and exact mapping from local outbox sequence to relay sequence are required.
- If any pre-boundary event is failed, missing, or cannot be verified, bootstrap must fail closed and keep `complete: false`; it must not return a partial snapshot as complete.
- The mobile client may seed its relay cursor only from a verified complete barrier response. Subsequent events must be strictly after that relay boundary.

## Before implementing the migration

Complete and review an inventory of every write path and every event-producing table, including indirect writes (sale stock movements, payment allocations, returns, cancellation, imports, and sync-inbox application). Confirm the deployed local schema and trigger coverage using a disposable test database, not the shop database. Do not run this migration against production or alter Supabase as part of this code change.

## Acceptance tests

- A writer started before the snapshot lock commits its business rows and outbox event before the snapshot cut.
- A writer started while bootstrap holds the lock blocks before changing any replicated row and commits only after the barrier is released.
- Concurrent writers cannot commit a replicated row without its matching outbox event.
- A failed earlier outbox event prevents later local sequences from being appended to the relay.
- Bootstrap does not mark complete while any local outbox sequence at or below its boundary is pending, failed, or unverified.
- Process restart, database connection loss, and relay outage release locks safely and never advance the mobile cursor.
- A newly installed phone receives the complete snapshot and then all events strictly after the verified relay boundary, without gaps or duplicates.

## Explicit non-goals

This audit does not install triggers, execute SQL, modify the local PostgreSQL database, change Supabase, or enable complete bootstrap. The shop's local PostgreSQL database remains the source of truth.

## Remaining financial event gate and contract tests

- `sale.updated` remains explicitly fail-closed in the Windows inbound dispatcher. The current producer snapshot does not include a complete before/after stock delta and customer-payment/allocation settlement contract; applying it as a row overwrite would be unsafe.
- Android continues to retain `sale.updated` as blocked/conflict rather than mutating local sale, stock, or debtor data.
- Added `tests/mobile-relay-event-contract.test.mjs` to assert catalog outbox coverage, per-event operation IDs for Excel imports, relay read-scope mappings, Windows catalog dispatch, the deliberate `sale.updated` fail-closed rule, and the bootstrap `complete:false` gate. It is included in `npm run test:security`.
- These are source-contract tests only. They do not replace PostgreSQL integration tests, Android runtime tests, or multi-device relay tests; none have been run in this environment.

