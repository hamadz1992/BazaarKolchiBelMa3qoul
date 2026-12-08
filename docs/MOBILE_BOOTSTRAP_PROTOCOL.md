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
sequence. The current outbox worker can append events after a business
transaction commits, and a concurrent transaction can be in flight while the
snapshot is taken. Without a database-enforced write/barrier protocol, taking
the relay's current maximum sequence could skip an event or replay an event
already represented in the snapshot.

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

1. Add typed, idempotent outbox events for catalog category/unit writes and
   Excel import changes (including stock deltas and barcode changes). These
   currently mutate snapshot-visible tables without corresponding events.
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

The migration and code changes do not alter Supabase, production databases,
secrets, or deployment settings. The relay cursor must remain unseeded until
all of the above conditions are proven.

