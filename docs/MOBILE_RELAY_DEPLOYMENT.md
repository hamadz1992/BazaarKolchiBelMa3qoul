# Secure Android relay endpoint

This change adds a Supabase Edge Function that accepts a short-lived Bazaar-issued HS256 token. It does not use Supabase Auth and does not expose the service-role key to Android.

## Required secrets

Configure these values in the Windows server environment and Supabase Edge Function secrets:

- `SUPABASE_MOBILE_RELAY_JWT_SECRET`: one random secret with at least 32 UTF-8 bytes. The exact same value must be configured in both environments. Never commit it or put it in the APK.
- Edge Function also requires the Supabase-provided `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`.

Generate a secret locally with Node.js, for example:

```powershell
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```

Set the value as an environment variable on the Windows API process and as a Supabase Edge Function secret. Do not paste it into GitHub, chat, or source files.

## Windows token issuance

After Bazaar login, an authenticated Android client requests:

```http
POST /api/mobile/relay-token
Authorization: Bearer <Bazaar session token>
Content-Type: application/json

{"deviceId":"<stable-device-id>"}
```

The Windows API derives the store from its local `store_sync_identity` row, reads the user's current Bazaar permissions, and signs a token bound to that store, user, device, and permission set. The access JWT defaults to 15 minutes (maximum 1 hour). The endpoint also provisions a random, device-scoped refresh token; Windows stores only its SHA-256 digest in Supabase.

## Edge Function

Deploy `supabase/functions/mobile-sync-relay/index.ts` as `mobile-sync-relay`. The function supports:

- `{"action":"append","event":{...}}`: append one event via the existing idempotent `append_sync_event` RPC.
- `{"action":"pull","after":123,"limit":100}`: fetch the next events for the token's store, excluding the same device, ordered by the relay's monotonic sequence.
- `{"action":"refresh","storeId":"...","deviceId":"...","refreshToken":"..."}`: atomically rotate a single-use device refresh token and issue a new short-lived access JWT. This action does not require Windows or an unexpired access JWT. The refresh token is stored only in Android Keystore; Supabase stores only its SHA-256 hash.

Append and pull use `Authorization: Bearer <Bazaar relay token>`. Refresh is authenticated by the one-time refresh secret and fixed store/device identity. The function enforces store/device binding and checks event permission against the Bazaar permission snapshot. It never trusts caller-supplied store or actor identity for append.

## Device refresh migration

Apply `supabase/migrations/20261209000300_mobile_device_refresh.sql` after the existing relay migrations and before deploying the refreshed Edge Function. The migration creates a default-deny, RLS-enforced device credential table and an atomic compare-and-rotate RPC. The Windows API provisions the refresh-token hash when it issues credentials. Test initial provisioning, successful rotation, replay of the old token, expiry, and revoked-device rejection in staging. The migration and Edge Function update are committed but have not been deployed or verified against the live project.

## Current functional boundary

The Windows token endpoint, Edge Function, Android WebView adapter, and native WorkManager outbox now implement the typed relay transport for the supported event families. Android persists raw inbound relay envelopes before advancing the relay cursor and applies only event types with explicit local handlers. Unsupported, stock-conflicting, or financially incomplete events remain blocked/conflicted; they must not be skipped or force-applied. The native SharedPreferences outbox/inbox and WebView IndexedDB queue/cursor still need a single-source-of-truth reconciliation before production enablement.

A new phone's first full business snapshot is served by the Windows API using a coordinated local PostgreSQL and Supabase Relay barrier. The Windows worker blocks new mobile appends, drains and applies all pre-barrier remote events, takes the local repeatable-read snapshot while holding the local write lock, flushes every local outbox event through the snapshot high-water with a server-only barrier token, then captures the final Relay sequence before releasing the local lock. See `docs/MOBILE_BOOTSTRAP_PROTOCOL.md`.

The coordinated bootstrap path depends on local PostgreSQL migrations `036_mobile_bootstrap_write_barrier.sql` and `037_sync_outbox_relay_sequence.sql`, plus Supabase `202612080003_mobile_bootstrap_barrier.sql`. The linked Supabase project previously received the four relay migrations through `20261209000100_mobile_sync_relay.sql`; this does not prove the local PostgreSQL barrier migrations are installed or that end-to-end bootstrap has passed. Migration 037 stores the exact Relay sequence returned for every local outbox event; the bootstrap flow refuses to complete without a one-to-one mapping. Verify the local migration state and run disposable integration tests before using a first relay cursor; never seed it from an incomplete snapshot. The barrier has a 15-minute expiry so an abandoned barrier cannot permanently block mobile appends.

## Relay bootstrap barrier migration

Apply `supabase/migrations/202612080003_mobile_bootstrap_barrier.sql` only after `202612080001_sync_events.sql` and `202612080002_relay_sequence_rpc.sql` have been applied. Test the migration in a disposable Supabase project first. After applying, refresh the PostgREST schema cache with `NOTIFY pgrst, 'reload schema';`. This migration replaces the append RPC signature with a final optional server-only `p_bootstrap_token` argument and adds the begin/complete/abort barrier RPCs. The Edge Function does not forward a bootstrap token; only the trusted Windows worker uses it while flushing local outbox rows.

Do not execute local migration 036 or the Supabase migration on production as part of this repository change. The current shop database and Supabase project have not been modified.

The full customer ledger embedded in `sale.updated` is sensitive financial data. Relay pull therefore exposes this event only when the device token has both `sales.view` and `customers.view`; users with only one permission do not receive this revision event.

## Important rollout constraints

1. Apply `20261209000300_mobile_device_refresh.sql` in staging, run `supabase/tests/mobile_device_refresh_security.sql`, and deploy the updated Edge Function together. The refresh migration and function change are committed but not deployed.
2. Configure the same signing secret on Windows and the Edge Function. Do not add a secret to the Android project.
3. Access JWTs last 15 minutes by default. Device refresh credentials last 30 days by default (maximum 90 days), are stored only as hashes in Supabase, and are encrypted in Android Keystore. A two-minute deterministic replay window handles lost refresh responses. Device revocation and permission refresh still require explicit operational procedures.
4. The native and WebView queues/cursors are not yet unified. Do not enable production sync until a single durable queue/inbox/cursor owner is selected and tested through app restart, reboot, and simultaneous worker/WebView activity.
5. The Android client persists inbound envelopes before advancing `nextCursor`; event application is transactional per handled event. Unsupported or conflicting events stop ordered application and require reconciliation.
6. Sales, payments, returns, and stock movements must be validated for financial and inventory invariants. No blind last-write-wins or duplicate business facts.
7. Supabase remains a relay, not the business database or identity provider. The operational `app` mirror migration is still a foundation only; no operational tables or production business rows have been loaded.
