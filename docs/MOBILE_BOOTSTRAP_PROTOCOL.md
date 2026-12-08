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

## Remaining requirement for `complete: true`

Before enabling new-device relay pull, the write path and snapshot path must
share a per-store transaction barrier. Every business transaction that emits
an outbox event must acquire the same transaction-scoped lock before modifying
business rows and retain it through outbox insertion/commit. Snapshot creation
must acquire that barrier, establish a consistent PostgreSQL snapshot, capture
the local outbox boundary, and hold the barrier until all pre-boundary outbox
events are confirmed delivered to Supabase and the corresponding relay
high-water sequence is read. Post-boundary writes must then be guaranteed to
append after that relay sequence. This must be implemented and tested across
all writers, including imports, sales, returns, payments, stock changes,
customer/product/expense changes, and cancellation.

No Supabase schema, production database, secrets, or deployment settings were
changed by this repository update.
