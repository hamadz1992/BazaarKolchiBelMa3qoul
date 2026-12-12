# BazaarKolchi multi-store rollout — implementation notes

Status: implementation changes are staged on feature branches. No production Supabase migration or Edge Function deployment has been applied; customer Windows databases have not been migrated.

## Target model

- One shared Supabase project; one `store_id` per independently operated Windows installation/store.
- Each Windows installation keeps its own operational PostgreSQL database. Supabase stores relay metadata, per-store account mirrors, per-store snapshots, and immutable sync envelopes; it is not a replacement for the local operational database.
- A fixed, unique store name is the human-entered Android selector. The server normalizes it and resolves it to a server-owned `store_id`. It is not a credential and never authorizes access by itself.
- First Windows bootstrap registers the store once. Android cannot create stores.
- Each cloud account is scoped by `(store_id, source_user_id)`; usernames are unique only within a store.
- A device must be approved before a session is issued. Pending/rejected devices receive no access or refresh token. The exact local `admin` account ID is the owner authority; role text such as “مدير” is not sufficient.

## Confirmed current implementation

- Edge Function `mobile-sync-relay` is ACTIVE, version 25.
- `cloud_store_config` is a singleton table with one row, store ID `52bf9e80-9781-4e82-95b0-e9d19d673dc6`.
- `cloud_accounts` has global primary key `source_user_id` and global unique constraint on `username`; it has no `store_id`.
- `cloud_sessions` already carries `store_id` and `device_id`, but its account FK is only `source_user_id`.
- `cloud_store_snapshots`, `sync_events`, `sync_store_sequences`, and `sync_store_bootstrap_barriers` carry per-store identifiers.
- `cloud_sync_state` is still a singleton, and the Windows relay currently obtains the store by querying `cloud_store_config.singleton=true`.
- Edge Function login currently queries `cloud_accounts` by username before resolving the singleton store. `sync_accounts` upserts by source user ID and deactivates every account not in the incoming list. These behaviors are unsafe for multiple stores.
- `me` and the shared authenticated-session helper currently do not check device approval.
- Device push tokens are already store/device scoped. The active FCM token row identifies an existing phone that must be grandfathered as approved during rollout.
- RLS is enabled on relay tables and no public policies were found; service-role Edge Function access is the current data path.

## Existing production data that must be preserved

- Current store: `52bf9e80-9781-4e82-95b0-e9d19d673dc6`.
- Current mirrored accounts: `admin` and `hama`. Keep their source user IDs and password hashes.
- Existing FCM device ID: `4f8c2ea1-cfe0-4fd4-8ef4-c1fe8fed74c4`. It must be migrated to approved status without requiring the user to re-pair the phone.
- Current store has a cloud snapshot and relay sequence through 19.
- There is also a historical second store ID `716e03fe-7e9f-4719-8160-f61923cbdf59` with three relay events (including a sale event). It has no store-config row or snapshot. Do not delete, reassign, or merge these events. Preserve it as an explicitly identified legacy/archived tenant until its origin is verified.
- Current session query showed no unrevoked, unexpired sessions at audit time; the active FCM registration still exists.

## Local Windows identity migration added

File: `database/migrations/034_cloud_store_identity.sql`.

This additive migration creates a singleton `cloud_store_identity` record with a generated installation UUID and optional registered store binding. It does not modify operational business tables. A trigger prevents changing the installation UUID at any time and prevents rebinding a registered store identity. The migration has been committed to the feature branch but has not been run against any customer database.

## Implementation changes staged on feature branches

### Windows repository
- Added `server/cloud-account-sync.mjs` logic to register the local installation against the fixed store name before account sync, then attach the store name and installation UUID to signed relay requests.
- Added owner-only API endpoints for listing and deciding device activation requests.
- Added a Windows home-screen entry and `CloudDevicesView.jsx` for pending/approved/rejected devices, refresh, approve, reject, and revoke actions.
- Added the local identity migration `database/migrations/034_cloud_store_identity.sql`.

### Android repository
- Added the fixed store-name field to the login screen and remember the selected name locally.
- Login requests now include `storeName`.
- Added Arabic handling for `DEVICE_PENDING`, `DEVICE_REJECTED`, and `STORE_NOT_FOUND`; these paths do not save tokens or schedule sync.

### Supabase source staged in Windows repository
- Added `supabase/migrations/202612120001_multi_store_relay.sql` to create the tenant registry, scope cloud accounts by store, retarget tenant foreign keys, create device approval records, grandfather the existing active FCM phone, and migrate the Windows relay cursor to a per-store table.
- Added `supabase/functions/mobile-sync-relay/index.ts` with store registration, store-scoped account sync/login/sessions, approval checks, owner-only device management, and per-store Windows event cursors.
- These files are source-only. They have not been applied or deployed to production.

## Required schema direction (draft; not yet executable)

1. Replace singleton store configuration with a tenant registry (for example `cloud_stores`) containing immutable UUID, normalized unique store key/name, display name, lifecycle status, owner source user ID, and timestamps. Migrate the existing singleton store row to this registry without changing its UUID.
2. Add `store_id` to `cloud_accounts`; migrate existing account rows to the current store. Replace global username uniqueness with unique `(store_id, lower(username))`; use composite key/FKs so sessions and push tokens cannot reference an account from another tenant.
3. Convert sessions, push tokens, snapshots, events, sequence allocator, and bootstrap barrier FKs to the tenant registry. Keep every existing row's store ID unchanged.
4. Replace singleton Windows cursor `cloud_sync_state` with a per-store cursor keyed by `store_id`. A single global cursor would let one Windows installation acknowledge another store's events.
5. Add `cloud_devices` keyed by `(store_id, device_id)`, with account association, pending/approved/rejected status, platform/app metadata, first/last seen, decision actor/time, and rejection metadata. Existing active FCM device is backfilled approved.
6. Scope login throttling by normalized store key + username and IP. Do not let one store's failed logins block another store.
7. Retain service-role-only access for tenant registry, device approvals, sessions, and relay envelopes. All tenant resolution and authorization occur in the Edge Function after validating Windows HMAC or mobile session.

## Required Edge Function changes

- Windows bootstrap/register action: HMAC-authenticated, idempotently create/find a store by normalized fixed name and bind the Windows installation identity. It must never silently create a second store for the same name or installation.
- `sync_accounts`: require the registered store identity; upsert only that store's accounts; deactivate/revoke only accounts in that store. Preserve globally unique source IDs by composite tenant identity or validate they are not reused across stores.
- `begin_snapshot`, `pull_windows_events`, `ack_windows_events`, `complete_snapshot`, and `abort_snapshot`: derive/validate store from the signed Windows installation, never from an untrusted client-supplied `store_id`.
- Android login: accept fixed store name + username/password + device ID; resolve store first; query account by store + username; create/update a pending device request; do not create a session until approved.
- Refresh, `me`, bootstrap, append, and pull must re-check device approval and account/store membership on every request.
- Owner-only device list/approve/reject endpoints must authenticate the Windows signed request and compare its authenticated source user ID to the store's exact owner ID.
- Rejection revokes all sessions for that store/device and disables its push token. Re-approval is an explicit owner action.
- Ensure every query filters by `store_id`; never trust Android's arbitrary store UUID.

## Windows application work

- Persist an immutable local installation UUID in the local database/settings migration; do not derive it from a mutable display name or machine hostname.
- Add a one-time store identity setup/registration flow before cloud sync. The store name is fixed after registration; changing the display name must not change the key.
- Include the registered installation identity in every signed cloud relay operation.
- Add an owner-only device management view showing pending/approved/rejected devices and explicit approve/reject actions.
- Resolve owner by the local `admin` user ID stored during registration, not by role membership alone.

## Android application work

- Add a store-name field to login and send it with username/password/device ID.
- Handle `DEVICE_PENDING` and `DEVICE_REJECTED` as terminal login states with clear Arabic messaging. Do not persist tokens or schedule relay sync in either state.
- Persist the returned server-issued `storeId` only after successful approved login. Never use a user-entered store ID.
- Preserve existing FCM registration and real-sale notification behavior; no test-notification UI is part of this work.

## Rollout and verification gates

1. Build a reversible schema migration and test it against a schema/data clone, including the historical orphan tenant.
2. Verify tenant uniqueness, composite FKs, RLS, owner-only device actions, and no cross-tenant reads/writes.
3. Backfill current store/accounts/device while preserving IDs, snapshot payload, relay sequences, push token, and event payloads.
4. Deploy compatible Edge Function only after Windows and Android clients support the new protocol; use explicit protocol/version negotiation to avoid locking out existing clients.
5. Test two stores with identical usernames (including `admin`), two snapshots, concurrent event sequences, offline outbox replay, duplicate operation IDs, device pending/approve/reject/revoke/re-approve, and FCM isolation.
6. Do not publish an installer/APK release or apply production migrations as part of this draft.

## Kira reference

Kira's useful concepts are shop-scoped data, explicit shop creation, per-shop account/device records, and offline queues. BazaarKolchi must implement these concepts within its existing relay architecture; copying Kira's app code or using its separate Supabase project is not appropriate.
