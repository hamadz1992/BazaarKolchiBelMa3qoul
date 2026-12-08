# Mobile bootstrap barrier audit

Status: **coordinated relay barrier and revisioned sale update handlers are implemented in source; runtime/integration verification and migration rollout remain outstanding**.

Target branches:
- Windows: `feature/supabase-relay-api`
- Android: `feature/supabase-mobile-sync`

## Implemented on Windows

- `database/migrations/036_mobile_bootstrap_write_barrier.sql` creates `mobile_bootstrap_write_barrier()` and BEFORE-row triggers for categories, units, products, product_barcodes, customers, sales, sale_items, payments, stock_movements, returns, return_items, customer_payments, customer_payment_allocations and expenses.
- `database/migrations/037_sync_outbox_relay_sequence.sql` adds durable `sync_outbox.relay_sequence` mappings and a unique per-store index. A complete bootstrap requires this mapping column.
- `server/mobile-bootstrap-snapshot.mjs` acquires the matching session advisory lock before the repeatable-read snapshot. It checks the local identity sequence against the outbox high-water and can keep the session lock through a supplied relay-drain callback.
- `supabase/migrations/202612080003_mobile_bootstrap_barrier.sql` adds a store-scoped Relay barrier, a 15-minute expiry, token-gated `append_sync_event`, and begin/complete/abort RPCs. The sequence row is the shared serialization point for append, begin and complete.
- `server/supabase-sync-worker.mjs` now coordinates: Relay barrier start, inbound drain/apply, local write-race detection, local snapshot, ordered outbox flush through the snapshot high-water, and Relay completion cursor capture while the local lock is still held.
- The worker uses a store-scoped PostgreSQL session advisory lock to exclude multiple Windows processes. Normal operation applies inbound events before outbound events and pauses outbound delivery while any inbox sequence is unresolved. Relay echoes of operations already present in the local outbox are skipped rather than replayed into the source database.
- The worker stores the `sequence` returned by each verified append in `sync_outbox.relay_sequence`; bootstrap replays already-sent rows that lack this mapping and verifies a one-to-one local-to-Relay sequence mapping before completion. If any event cannot be applied or verified, the flow aborts and returns a snapshot with `complete:false`.
- Normal outbox append calls omit the optional bootstrap token so the existing migration-002 append RPC remains compatible until migration 003 is applied.
- The bootstrap endpoint uses this coordinated path. If the Relay migration is absent, the worker is busy, or any check fails, the endpoint falls back to a non-cursor snapshot; Android must not seed a first relay cursor from it.

## Implemented sale update contract

- `server/sales.mjs` emits `contractVersion: 1` revisions with stable before/after sale headers, items, payment rows, sale-generated customer payments, generated-payment allocations, and the complete payment/allocation ledger for every affected old/new customer.
- The source rejects edits after any return exists, avoiding restoration of quantities that have already been returned.
- `server/sync-inbox-processor.mjs` verifies the full before state, enforces revision order, locks sale/customer/product rows, applies net stock deltas only, rejects negative stock, replaces payments and generated settlements, rebalances all affected customer allocations, verifies the full after ledger, and writes the revision record in the same inbox transaction.
- `server/mobile-bootstrap-snapshot.mjs` and `listSales` include stable payment rows and the current sale revision number so Android can validate a revision after bootstrap or incremental refresh.
- `tests/sync-inbox.integration.test.mjs` includes PostgreSQL tests for successful revision application, payment/debt reallocation, negative-stock rollback, strict inbox conflict ordering, and a two-connection assertion that the local advisory bootstrap lock blocks a replicated write until release.

The full customer ledger embedded in `sale.updated` is sensitive financial data. Relay pull therefore exposes this event only when the device token has both `sales.view` and `customers.view`; users with only one permission do not receive this revision event.

## Implemented on Android

- `mobile.js` parses only version-1 sale revisions with complete before/after ledger snapshots.
- The IndexedDB applier checks the current sale, stable items, payment rows, generated customer payments, full customer allocations and revision number before mutating anything.
- It computes net stock deltas, rejects missing products/negative stock/return history, validates the complete authoritative after-ledger payment/allocation snapshot and its debt bounds, replaces all affected customer payment rows, updates the sale and payment stores, adjusts debtor totals by the net ledger delta, and acknowledges the inbox event in the same IndexedDB transaction.
- Sale-created relay events now persist stable payment rows and allocation metadata. Bootstrap and incremental sale snapshots also include payment rows.
- Android source-contract tests assert the new handler and its safety checks. They have not been run on a device or emulator.

## Required rollout sequence

1. Apply `202612080003_mobile_bootstrap_barrier.sql` to a disposable Supabase project/database after migration 002. Confirm the RPC signatures and run `NOTIFY pgrst, 'reload schema'`.
2. Apply local migrations 036 and 037 only to a disposable PostgreSQL test database. Never run it on the shop database as part of this code task.
3. Run `npm run test:sync` with a disposable local `DATABASE_URL`; the runner creates and migrates a sibling `*_test` database. Confirm it is not pointed at a production host.
4. Run Windows security/source tests and Android contract tests, then exercise multi-device bootstrap, append rejection/retry during the barrier, worker restart, outbox failure, inbox conflict, and post-barrier cursor continuity.
5. Only after those checks pass may a new phone seed the relay cursor from `relaySnapshot.complete:true`.

## Not performed

- Neither local migrations 036/037 nor Supabase migration 003 has been executed.
- No Supabase function has been deployed and no secrets have been configured.
- No production or shop PostgreSQL database has been changed.
- No PostgreSQL integration tests, Node test suites, Android runtime tests or multi-device tests have been executed in this environment.
- No PR, merge, or main-branch change was made.

The shop computer's PostgreSQL remains the source of truth; Supabase remains a relay only.
