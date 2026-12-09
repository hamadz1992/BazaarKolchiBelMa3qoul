# Supabase mobile relay

Supabase is a **relay and cursor service**, not the operational database.
The Windows PostgreSQL database remains authoritative for products, stock,
customers, sales, payments, returns, expenses and reports. The migrations in
this directory create only the append-only relay log, per-store sequence
allocator and short-lived bootstrap barrier.

## Project

- Project ref: `sfkexloenuyjkofkrktl`
- Edge Function: `mobile-sync-relay`
- Function URL: `https://sfkexloenuyjkofkrktl.supabase.co/functions/v1/mobile-sync-relay`

## Local configuration

The repository's `supabase/config.toml` is linked to this project ref.
Install the Supabase CLI, authenticate with an account that has project
migration/deploy permissions, then inspect the linked target before applying
anything:

```sh
supabase login
supabase projects list
supabase db push --dry-run
```

Review the migration plan. When it contains only the relay migrations from
this directory, apply them:

```sh
supabase db push
supabase functions deploy mobile-sync-relay
```

Do not run `supabase db pull` against an unreviewed production schema and do
not import a Windows PostgreSQL dump into this project.

## Shared relay signing secret

Generate a fresh random secret on a trusted machine (do not put the value in
Git, source code, Android assets, or a Vite `VITE_*` variable):

```sh
node -e "console.log(require('node:crypto').randomBytes(48).toString('base64url'))"
```

Set the **same generated value** in both places:

1. Supabase Edge Function secret named `SUPABASE_MOBILE_RELAY_JWT_SECRET`.
2. Windows server environment variable `SUPABASE_MOBILE_RELAY_JWT_SECRET`.

Supabase already provides `SUPABASE_URL` and
`SUPABASE_SERVICE_ROLE_KEY` to Edge Functions. The Windows server uses
`SUPABASE_URL` and `SUPABASE_SECRET_KEY` (the server-side service-role
secret). Never use either service-role key in Android or browser code.

After setting the Edge Function secret, deploy/redeploy the function and
restart the Windows application after updating its local environment.

## Safety checks before enabling live sync

- Confirm the remote project ref is exactly `sfkexloenuyjkofkrktl`.
- Review `supabase db push --dry-run`; never apply unrelated migrations.
- Confirm the three relay tables have RLS enabled and no anon/authenticated
  table grants.
- Confirm `mobile-sync-relay` has JWT verification disabled at the platform
  layer because it verifies the separately scoped HS256 relay token itself.
- Confirm the shared signing secret is at least 32 bytes and identical on
  Windows and Supabase.
- Run the relay token, event contract, bootstrap barrier and inbound/outbound
  idempotency tests before enabling devices.
- Start with a non-production/test store and verify a complete round trip.

The relay token is currently short-lived (maximum 24 hours). Android must
refresh it while Windows is reachable; unattended syncing cannot continue
indefinitely after token expiry while the Windows PC is offline. Do not treat
this as solved by the relay deployment alone.

## Data boundary

Only immutable sync event envelopes and relay metadata are stored here.
No bulk product/customer/sales database dump, operational PostgreSQL schema,
or production backup belongs in this Supabase project.
