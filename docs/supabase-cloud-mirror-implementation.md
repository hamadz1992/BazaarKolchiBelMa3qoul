# Cloud mirror implementation plan

## Objective

Provide a full business-data mirror in Supabase, reliable Android synchronization, and offline operation on Android, while retaining Windows PostgreSQL as the primary source of truth.

## Confirmed facts

- Supabase project: `sfkexloenuyjkofkrktl`.
- Existing relay migrations are already applied in Supabase: `202612080001`, `202612080002`, `202612080003`, and `20261209000100`.
- Relay tables currently occupy the `public` schema.
- Windows database migrations also define a local `public.sync_events` table with a different structure. Replaying those migrations in Supabase `public` would collide with relay infrastructure.
- Windows application documentation describes PostgreSQL as the operational source of truth and its current mobile/PWA outbox as local-first.

## Target topology

- Windows PostgreSQL: primary writer and authoritative ledger.
- Supabase `app` schema: replicated business-data mirror for cloud reads/bootstrap. No client direct writes to financial tables.
- Supabase `public` schema: existing restricted relay tables and RPCs; do not rename or repurpose them in this rollout.
- Android local database: offline read model plus durable outbox of user operations.
- Windows sync worker: validates and applies incoming Android operations to the primary in ordered, idempotent transactions, then publishes resulting canonical events to the cloud mirror/relay.

## Data policy

Mirror business entities and required relations: catalog, customers, inventory, sales, sale items, payments, customer payments and allocations, returns, expenses, cash sessions and movements, store settings, and other explicitly approved POS tables.

Do not bulk-copy password hashes, auth session tokens, API keys, service-role keys, signing secrets, machine-local configuration, or unnecessary personal data. User identity and permissions require a separate explicit mapping and least-privilege review.

## Conflict and integrity policy

- Preserve source UUIDs and business timestamps.
- Use stable `device_id + operation_id` idempotency keys and per-aggregate versions.
- Sales, payments, returns, cash movements, and stock movements are business facts; corrections must be explicit revisions/compensating events.
- Do not use last-write-wins for financial or inventory entities.
- Stop ordered processing at the first unresolved conflict; expose a repair path rather than skipping it.
- Verify foreign keys, invoice totals, payment totals, return quantities, customer ledger allocations, and stock movement balances after bootstrap.

## Implementation gates

1. Complete schema inventory from all migrations and the actual Windows database. No production export yet.
2. Build and test an isolated `app` schema migration without touching relay tables.
3. Build resumable initial snapshot transfer with checkpointing and row-count/hash reconciliation.
4. Implement incremental Windows-to-cloud mirror and cloud-to-Windows command intake.
5. Implement Android durable local storage, queue, pull cursor, retry, and conflict UI.
6. Add secure device-scoped token renewal that remains valid while Windows is offline; do not embed service-role credentials in Android.
7. Run end-to-end and failure-injection tests in staging.
8. Back up production, request a final explicit go-ahead, then transfer the approved business dataset.

## Not yet done

This document does not create the `app` schema, upload production rows, deploy the Edge Function, or enable Android live sync. Those actions require the reviewed schema, transfer implementation, and validation gates above.
