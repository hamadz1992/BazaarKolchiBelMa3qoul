# Supabase cloud mirror and mobile sync

Supabase has two distinct responsibilities:

1. **Operational cloud mirror** in a dedicated PostgreSQL schema. It mirrors the approved business data from the Windows PostgreSQL primary.
2. **Mobile relay** in the existing `public` schema. The current `public.sync_events`, `sync_store_sequences`, and `sync_store_bootstrap_barriers` tables remain relay infrastructure only.

The Windows PostgreSQL database remains the authoritative primary. The cloud mirror is a synchronized replica, not an independent authority for conflicting edits.

## Project

- Project ref: `sfkexloenuyjkofkrktl`
- Edge Function: `mobile-sync-relay`
- Function URL: `https://sfkexloenuyjkofkrktl.supabase.co/functions/v1/mobile-sync-relay`

## Important schema collision

The Windows application already has a local `public.sync_events` table with a different shape from the Supabase relay table of the same name. Therefore, **do not replay the Windows migrations into Supabase public** and do not use a plain `pg_dump | psql` import.

The operational mirror must use a separate schema (planned: `app`) and an explicit, reviewed schema mapping. Relay tables stay in `public`. Cloud migration files must be idempotent, additive, and tested against a disposable Supabase/PostgreSQL project before production.

## Scope of the cloud mirror

The intended mirror covers business records needed by the POS and mobile client, including catalog, categories, units, customers, inventory and stock movements, sales, sale items, payments, customer ledger and allocations, returns, expenses, cash sessions/movements, and store/print settings.

Authentication secrets, password hashes, session tokens, service-role credentials, local device secrets, and machine-specific configuration are **not copied**. User/role/permission synchronization must be designed separately with least privilege; Supabase service credentials must never be shipped to Android.

## Required rollout

1. Inventory every Windows migration and current production table, columns, constraints, triggers, sequences, and row counts. Do not infer the production schema from the initial migration alone.
2. Create the isolated `app` schema and cloud-side constraints/indexes. Keep the existing relay schema untouched.
3. Add a resumable, checkpointed initial snapshot/export from Windows. Preserve UUIDs and timestamps; load parent tables before dependent rows; validate foreign keys and financial totals.
4. Add an outbox/CDC-based incremental mirror. Each operation must be idempotent and carry store, device, operation, and aggregate-version identity. Never silently overwrite a newer version.
5. Add Android local persistence and a durable pending-operation queue. Android must remain usable offline and retry safely after reconnection.
6. Define conflict policy by entity. Sales, payments, returns, and stock movements are append-only business facts; corrections use explicit compensating/revision events rather than last-write-wins.
7. Test backup/restore, duplicate delivery, out-of-order delivery, interrupted bootstrap, Windows offline, Android offline, and token expiry before enabling production traffic.

## Current deployment status

The four relay migrations have been applied to the linked Supabase project. This does **not** mean the operational mirror exists or that business rows have been uploaded. The Edge Function has not been confirmed deployed and the Android end-to-end sync is not yet enabled.

## Safe local inspection

From the Windows repository root:

```powershell
npm run db:audit
```

Review the output locally. Do not paste passwords, connection strings, access tokens, password hashes, customer personal data, or full production dumps into chat or GitHub issues.

Before any production data transfer, create and verify an encrypted backup. Run the first import as a dry run into a separate staging schema/project, compare table counts and financial invariants, and only then request explicit approval for the production import.

## Relay signing secret

Generate a fresh random secret on a trusted machine (do not put the value in Git, source code, Android assets, or a Vite `VITE_*` variable):

```sh
node -e "console.log(require('node:crypto').randomBytes(48).toString('base64url'))"
```

Set the same value in the Supabase Edge Function secret `SUPABASE_MOBILE_RELAY_JWT_SECRET` and the Windows server environment variable of the same name. Keep `SUPABASE_SERVICE_ROLE_KEY` server-side only.

The implementation now issues short-lived access JWTs (default 15 minutes, maximum 1 hour) and a device-scoped, single-use rotating refresh token (default 30 days, maximum 90 days). Only the SHA-256 refresh-token digest is stored in `public.mobile_relay_devices`; Android encrypts the rotating secret with its device-bound Android Keystore key. The Edge Function can rotate the credential while Windows is offline. This path requires migration `20261209000300_mobile_device_refresh.sql` and the updated Edge Function to be deployed together; neither is confirmed deployed. Do not put a service-role key or shared signing secret in the Android app.
