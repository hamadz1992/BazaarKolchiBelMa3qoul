# Mobile historical bootstrap protocol

## Snapshot contents

`GET /api/mobile/bootstrap` reads the Windows PostgreSQL source of truth in one `REPEATABLE READ, READ ONLY` transaction. It returns products (including inactive rows), customers, sales and stable sale-item IDs, payment rows, returns/items, customer payments and allocations, inventory movements, expenses, categories and units. Sale rows include their payment rows and current `sync_revision_no`.

Each dataset is capped at 20,000 rows. Exceeding a cap returns HTTP 413; the endpoint never marks a truncated snapshot complete. Permission-scoped datasets remain subject to the Bazaar user's permissions.

## Coordinated relay boundary

A full bootstrap cursor is now produced only by the coordinated protocol implemented in `server/supabase-sync-worker.mjs` and `server/mobile-bootstrap-snapshot.mjs`:

1. Read the local outbox sequence, then call `begin_mobile_bootstrap` on Supabase Relay. The RPC locks the store sequence row, waits for in-flight appends, records a random server-only token and returns the relay start sequence.
2. Confirm no local outbox write raced with barrier creation. While the relay barrier is active, un-tokened mobile appends are rejected and must be retried by their clients.
3. Pull all relay events through the returned start sequence into the Windows inbox and apply them in relay order. Any failed, conflicting or unresolved event aborts bootstrap; a partial remote state is never treated as a complete snapshot.
4. Acquire the local PostgreSQL session advisory lock installed by migration `036_mobile_bootstrap_write_barrier.sql`. The snapshot verifies that the local outbox sequence did not change while remote events were being drained, then opens the repeatable-read snapshot and checks that `store_sync_identity.last_sequence` equals the contiguous outbox high-water.
5. Keep the local session lock held after the snapshot transaction commits. Append every unsent local outbox row through that high-water using the relay barrier token. Verify every local sequence through the boundary exists and is confirmed sent.
6. Call `complete_mobile_bootstrap` while the local write lock is still held. It serializes with all relay appends and returns the final relay sequence while releasing the remote append barrier.
7. Only then release the local session lock. New mobile appends and local writes therefore fall strictly after the returned relay cursor.

The Supabase barrier has a 15-minute expiry so a crashed bootstrap cannot block mobile appends indefinitely. An expired or failed barrier is aborted and the endpoint serves a non-cursor snapshot instead.

The mobile client may seed `mobile-relay-cursor` only when `relaySnapshot.complete === true`, the store ID is present, and the returned sequence is a safe integer. The local outbox sequence is never used as the relay cursor.

## Required migrations and rollout state

- `database/migrations/036_mobile_bootstrap_write_barrier.sql` installs BEFORE-row triggers on the 14 replicated local business tables. It has been committed to this feature branch but has **not** been executed on the shop PostgreSQL database.
- `database/migrations/037_sync_outbox_relay_sequence.sql` adds a durable `sync_outbox.relay_sequence` mapping and unique per-store mapping index. It has been committed but has **not** been executed on the shop PostgreSQL database.
- `supabase/migrations/202612080003_mobile_bootstrap_barrier.sql` adds the store-scoped Relay barrier table and `begin_mobile_bootstrap`, `complete_mobile_bootstrap`, `abort_mobile_bootstrap` RPCs, and updates `append_sync_event` to require the bootstrap token while the barrier is active. It has been committed but has **not** been applied to Supabase.
- Apply all three migrations to disposable test databases first. Migrations 036 and 037 are for the local PostgreSQL schema; migration 003 is for the Supabase relay schema. Do not run them against production without the operator's explicit approval and a verified backup.
- If either migration is absent, the coordinated flow fails closed and returns `relaySnapshot.complete: false`. No migration, Edge Function deployment, secret configuration or production change has been performed by this work.

## Sale update revision contract

`sale.updated` now carries `payload.revision` with `contractVersion: 1`, a per-sale `revisionNo`, and before/after snapshots containing:

- Sale header and stable sale-item rows.
- Stable payment rows.
- Sale-generated customer-payment rows and their allocation rows.
- The complete customer ledger for every affected old/new customer, including all customer payments and all allocation rows.

The producer captures both sides in the same PostgreSQL transaction as the invoice edit and outbox append. Editing a sale with any return history is rejected at the source. Each affected customer ledger is capped at 20,000 payment rows and 20,000 allocation rows; exceeding either cap rejects the edit before commit rather than emitting a truncated revision.

Windows inbound processing checks the current header, items, payments, generated settlements and full customer ledger against the before snapshot. It locks the sale, affected customers and products in stable order, applies only the net old-versus-new stock delta, rejects negative stock, replaces payment/settlement rows, rebalances customer allocations, verifies the full after ledger, and records the revision in `sale_revisions`. The entire operation runs in the inbox transaction.

The full customer ledger embedded in `sale.updated` is sensitive financial data. Relay pull therefore exposes this event only when the device token has both `sales.view` and `customers.view`; users with only one permission do not receive this revision event.

Android validates the sale and current customer payment rows inside one IndexedDB transaction, rejects sale revisions with return history or negative stock, validates the authoritative after-ledger payment/allocation rows and their debt bounds, replaces the complete affected customer ledger, and commits the sale, stock, payment and debtor changes together. A mismatch becomes a durable conflict; it is not acknowledged as applied.

## Test coverage and limits

`tests/sync-inbox.integration.test.mjs` now includes PostgreSQL scenarios for a revisioned sale update, payment replacement, debt reallocation, revision recording, negative-stock rejection, strict inbox conflict ordering, and a two-connection check that the local bootstrap session lock blocks a replicated product write until release. It runs through `npm run test:sync` against the isolated `*_test` database created by `scripts/run-sync-tests.mjs`.

Android and Windows source-contract tests were updated to assert the revision and bootstrap contracts. These tests have been committed but were not executed in this environment. No PostgreSQL server/client is available here, so no PostgreSQL integration test, migration execution, Android runtime test or multi-device test is claimed.

The relay cursor must remain unseeded on new devices until all three required migrations are installed and the coordinated protocol has passed disposable PostgreSQL and multi-device integration tests.
