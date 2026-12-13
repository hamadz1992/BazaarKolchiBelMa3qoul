# Central Supabase database migration

## Decision

Supabase PostgreSQL will become the single operational source of truth for the Bazaar store. Windows and Android will use the same store-scoped backend. The Windows application must retain its existing business rules and transactional service layer; Android must call authenticated server endpoints and must not receive a service-role key.

## Tenant identity contract

- `store_id` is the permanent UUID v4 for one store and is created/owned by the cloud service; it must never be regenerated during app updates or device replacement.
- `installation_id` is a separate UUID v4 for one Windows installation. A phone has its own device identity but joins the same `store_id` after owner-approved authentication.
- `user_id` identifies an account, not a store or a device.
- Windows registration, snapshot upload, and relay resolution must reject malformed UUID v4 store/installation identifiers and fail closed on identity mismatch.
- A cloned development database must not be treated as a new customer tenant automatically. Customer onboarding must verify the local backup and identity before any cloud registration or upload.

## Snapshot coverage update (implementation in review)

The Windows snapshot builder now reads the complete operational record sets needed by the initial mobile bootstrap: products (including inactive), customers, sales and sale items (including cancelled sales), sale payments, returns and return items, customer payments and allocations, stock movements, expenses (including cancelled), categories and units (including inactive), product barcode aliases, cash sessions and movements, suppliers and supplier debts/payments, sale revisions, favorites, and store/print/zakat settings. The Edge Function rejects snapshots missing any required array or whose independently declared per-table counts do not match the transmitted arrays. The authenticated mobile bootstrap exposes these fields through an explicit permission-scoped allowlist. Supplier listing and supplier ledgers are readable from the cloud snapshot, and supplier creation/debt/payment operations are queued as authenticated relay events and applied transactionally by the Windows database service.

Release security gate: Windows-to-Edge snapshot uploads currently authenticate with `BAZAAR_CLOUD_SYNC_SECRET` from the machine's environment. This shared signing secret must not be embedded in the installer or APK and must not be copied to every customer machine. Before customer rollout, replace the shared-secret bootstrap with a per-installation credential/key registration flow and verify the customer owner identity. The generated customer `.env` currently does not provision a safe cloud credential automatically.

This is still a versioned JSON bootstrap snapshot, not a normalized operational mirror in Supabase `app` tables and not a complete cloud CRUD API. The Windows application continues to use its local PostgreSQL database for writes; the full write-through and conflict-safe bidirectional synchronization stages remain release blockers.

## Current verified baseline

- Windows currently runs the full operational schema in its own PostgreSQL database through `DATABASE_URL`.
- Supabase currently contains cloud identity, device/session, relay event, and snapshot tables; it does not yet contain the full operational schema.
- Android currently uses the `mobile-sync-relay` Edge Function for cloud bootstrap and relay events, while retaining business records in IndexedDB.
- The existing relay snapshot is not a substitute for the operational relational schema or transactional CRUD API.

## Implementation stages

1. **Connection foundation (started):** Windows PostgreSQL pool supports opt-in TLS using `DB_SSL=true`; default local PostgreSQL behavior is unchanged.
2. **Schema foundation:** port the current operational migrations into a new Supabase migration sequence, review every object and dependency, enable RLS on exposed tables, and keep direct client access denied by default. Preserve financial constraints, audit history, and transaction semantics.
3. **Safe data migration:** take and verify a backup, import the store's existing operational data with stable UUIDs and foreign-key ordering, reconcile row counts and financial totals, and keep the old database intact for rollback. Do not overwrite a non-empty cloud tenant.
4. **Windows cutover:** configure Windows to use the Supabase PostgreSQL connection string with TLS, run read-only integrity checks, then validate all financial and inventory workflows before switching the active installation.
5. **Android API:** add authenticated, store-scoped Edge Function routes for all required reads and writes. Enforce user permissions and idempotency server-side; never expose a Supabase secret/service-role key in Android.
6. **Android thin client:** replace business-data IndexedDB reads/writes with remote API calls and Realtime invalidation/refresh. Keep only non-business preferences and ephemeral UI state locally. Remove old business caches only after verified cloud parity and a rollback window.
7. **Realtime and release:** subscribe to authorized store changes, handle reconnect/replay safely, test concurrent edits and financial transactions, and release only after staging and real-device acceptance.

## Non-negotiable safety gates

- No production schema migration or deployment until the migration has been reviewed and explicitly approved.
- No deletion or truncation of local or cloud business data during migration.
- No automatic merge of conflicting financial records; stop and report conflicts.
- No Android service-role/secret key.
- Online-only behavior must fail closed: disable sale/edit/save actions when the server is unreachable and show a clear connection error.
- Keep backups and the original Windows database unchanged until post-cutover reconciliation is accepted.

## First code change

The Windows database pool now supports opt-in verified TLS. This is only connection preparation; it does not change the configured database, migrate data, deploy Supabase schema, or switch production traffic.
