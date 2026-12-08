# Mobile historical bootstrap snapshot

## Implemented on `feature/supabase-relay-api`

The unaffiliated full-bootstrap path `GET /api/mobile/bootstrap` now calls
`server/mobile-bootstrap-snapshot.mjs`. It reads the Windows PostgreSQL
business datasets inside one `REPEATABLE READ, READ ONLY` transaction and
returns:

- Products (including inactive product rows/tombstones), customers and expenses.
- All sales and their sale-item rows, with stable sale-item IDs embedded in each sale.
- Return headers and return items, embedded into each return.
- Customer payments and their invoice-allocation rows, embedded into each payment.
- Inventory stock movements, categories and units.
- Store identity, snapshot ID, snapshot time, and a local outbox high-water value.

Each dataset is capped at 20,000 rows per response. If any dataset exceeds the
cap, the endpoint fails with HTTP 413 instead of returning a silently truncated
snapshot. Permission-scoped datasets are empty when the Bazaar user lacks the
corresponding read permission.

## Important: relay completion is intentionally withheld

The response currently includes:

```json
{
  "relaySnapshot": {
    "version": 1,
    "complete": false,
    "storeId": "...",
    "snapshotId": "...",
    "createdAt": "...",
    "reason": "relay-barrier-not-established"
  }
}
```

This is **not** a relay cursor and must not be used to begin incremental pull.
The local outbox sequence is diagnostic only; it is not the Supabase relay
sequence. The worker appends events after a business transaction commits. The database
write barrier now closes the concurrent business-write/snapshot-cut race for
its covered tables, but the snapshot does not yet wait for all pre-cut outbox
events to reach the relay. Therefore the relay's current maximum sequence
cannot safely be used as the bootstrap cursor.

## Sale update revision event contract

The Windows sale-update producer now emits a versioned revision envelope in
`payload.revision` for `sale.updated` events:

- `contractVersion: 1` and a monotonically increasing per-sale `revisionNo`.
- `before` and `after` snapshots each contain the sale header, stable sale-item
  rows, payment rows, sale-generated customer-payment rows, and the customer
  payment-allocation rows for those generated payments.
- The top-level sale and item snapshots remain for compatibility with existing
  relay consumers. The revision envelope is the authoritative change contract.
- The producer captures both sides inside the same PostgreSQL transaction as
  the sale edit and outbox append. If the append fails, the sale edit rolls back.

This is producer-side contract work only. The Windows inbound dispatcher and
Android IndexedDB applier still reject `sale.updated`; they must not be enabled
until they verify the `before` state, calculate the net stock delta under locks,
reject negative stock, replace payment and generated debt-settlement rows
atomically, rebalance allocations, and verify the resulting `after` state.
The recorded allocation rows are evidence for validation; consumers must not
blindly copy stale allocations over a different local customer ledger.

No disposable PostgreSQL integration database was available through the
repository connection, so no database integration test or migration execution
is claimed. Static contract assertions are not a substitute for that test.

## Database write barrier: implemented, not yet a complete relay barrier

Migration `036_mobile_bootstrap_write_barrier.sql` adds a BEFORE-row trigger to
the snapshot's replicated business tables. The trigger acquires a shared
per-store transaction-scoped advisory lock before the first covered row write
and holds it through commit/rollback. This automatically covers direct SQL
writes from API handlers, Excel imports, and inbound sync application for
those tables.

The snapshot reader detects the installed trigger function and acquires the
matching session-level advisory lock **before** opening its repeatable-read,
read-only transaction. This establishes a consistent local database cut with
respect to those covered tables. If unlock cannot be confirmed, the database
connection is destroyed rather than returned to the pool with a session lock.

The migration has been committed to the feature branch but has **not** been
executed against the shop's local PostgreSQL database. Apply it only to a
disposable test database first and validate trigger coverage and lock behavior.

`complete: true` is still prohibited. Remaining work:

1. Verify the new typed category/unit and Excel-import events against the real
   local schema on a disposable PostgreSQL database. Confirm product aliases,
   opening-stock movements, and stock deltas are applied exactly once.
2. Confirm every other snapshot-visible mutation has an event and a safe,
   transactional Android apply handler. In particular, Android currently
   blocks `sale.updated`.
3. Extend the bootstrap barrier to remain held while all outbox rows through
   the captured local boundary are confirmed in the relay, then read the relay
   high-water mark before allowing post-boundary writers to proceed.
4. Persist and verify the exact local-outbox-sequence to relay-sequence
   mapping. Any pending, failed, missing, or unverified event must fail closed.
5. Test concurrent writers, imports, inbound sync, worker retry/order, process
   restart, connection loss, relay outage, and bootstrap resumption on a
   disposable PostgreSQL instance.

## Additional relay-boundary constraint

The current PostgreSQL advisory barrier only serializes writes that pass through
the local Windows PostgreSQL triggers. It does not stop Android devices from
appending events directly to the Supabase relay while a bootstrap is being
prepared. Consequently, even holding the local lock while draining Windows
outbox rows would not by itself prove a globally closed relay boundary.

A correct completion protocol must coordinate both directions: establish a
store-scoped relay barrier (or an equivalent server-issued snapshot epoch),
prevent or epoch-tag concurrent mobile appends during the cut, drain and verify
all local outbox events through the cut, then capture the relay cursor tied to
that epoch. Events from other devices must either be included in the snapshot
or remain strictly after its cursor. Until this is implemented and tested,
`relaySnapshot.complete` must remain false.

The migration and code changes do not alter Supabase, production databases,
secrets, or deployment settings. The relay cursor must remain unseeded until
all of the above conditions are proven.

