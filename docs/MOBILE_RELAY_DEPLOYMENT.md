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

The Windows API derives the store from its local `store_sync_identity` row, reads the user's current Bazaar permissions, and signs a token bound to that store, user, device, and permission set. Default lifetime is 12 hours; maximum is 24 hours. The Windows computer must be reachable to issue or refresh the token.

## Edge Function

Deploy `supabase/functions/mobile-sync-relay/index.ts` as `mobile-sync-relay`. The function supports:

- `{"action":"append","event":{...}}`: append one event via the existing idempotent `append_sync_event` RPC.
- `{"action":"pull","after":123,"limit":100}`: fetch the next events for the token's store, excluding the same device, ordered by the relay's monotonic sequence.

Both calls use `Authorization: Bearer <Bazaar relay token>`. The function enforces store/device binding and checks the event permission against the token's Bazaar permission snapshot. It never trusts a caller-provided store or actor identity.

## Current functional boundary

The Windows token endpoint and the Edge Function implement the authenticated relay transport contract. Android has not yet been switched to this transport. Its existing generic IndexedDB queue is not a valid relay event envelope, so it must not be forwarded as-is.

A new phone's first full business snapshot is served by the Windows API using a single PostgreSQL `REPEATABLE READ, READ ONLY` snapshot. It includes historical sales/items, returns/items, customer payments/allocations, stock movements, products, customers, expenses, categories and units. See `docs/MOBILE_BOOTSTRAP_PROTOCOL.md`. The relay pull endpoint remains incremental only. Migration `036_mobile_bootstrap_write_barrier.sql` adds per-store PostgreSQL write triggers for the snapshot's replicated tables, and the Windows snapshot reader acquires the matching advisory lock before its repeatable-read cut. This migration has been committed to the feature branch but has **not** been run against the shop database. The snapshot still deliberately reports `relaySnapshot.complete=false`: relay drain/high-water capture is not yet inside the barrier, and category/unit plus Excel-import writes still lack complete typed outbox event coverage.

## Important rollout constraints

1. Deploy the function and set secrets before enabling Android direct relay calls.
2. Configure the same signing secret on Windows. Do not add a secret to the Android project.
3. A token contains a permission snapshot and remains valid until expiry; role changes/revocation can therefore take up to the token lifetime to take effect. Keep the lifetime short and refresh while the Windows API is reachable.
4. This endpoint transports relay event envelopes only. Android must still construct complete, stable business snapshots and apply inbound events transactionally/idempotently. Do not send the current generic IndexedDB queue payload as an event without a typed event adapter.
5. The Android client must persist `nextCursor` only after every returned event has been durably applied or durably recorded in its inbox. Never advance the cursor on a partial batch.
6. Supabase remains a relay, not the business database or identity provider. No migration or production database change is included here.
