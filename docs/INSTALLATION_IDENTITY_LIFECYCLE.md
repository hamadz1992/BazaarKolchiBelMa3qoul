# Installation identity lifecycle

Status: reviewed on 2026-12-20 from `main`. Read-only review; no code was changed.

## Intended model

1. A new installation generates its own installation ID (UUID v4) and stores it in `cloud_store_identity`.
2. The installation appears in the admin area as a new, inactive device.
3. The administrator creates the user account and binds it to that installation.
4. After activation, the client signs in and works under that account.

Guarantees:
- Each installation has its own identity, even when store or manager names match.
- The developer machine's identity is never copied to a client.
- Updating the app keeps the installation identity.
- A new installation cannot take over another installation because its details look similar.

## What the code does today

| Guarantee | Status | Where |
|---|---|---|
| Per-installation UUID v4 | Implemented | `cloud_store_identity`, `ensure-cloud-store-identity.mjs` |
| Requests signed with a per-installation secret | Implemented | `cloud_installation_credentials`, relay `installation_signature_mismatch` check |
| A matching store name does not bind an installation | Implemented | `resolveWindowsStore`, `findStoreByName` comments in relay source |
| A confirmed installation is never enrolled again | Implemented | `ensureCloudStoreRegistered` in `cloud-account-sync.mjs` |
| Update keeps the installation identity | Likely, not verified | The updater does not call rekey. Verify with a test before release. |
| Admin creates the account and binds it to a pending installation | Not found | No admin screen or relay action located in this review |

## Risks found

### 1. Legacy login resolves the only active store (medium)

`login()` in `supabase/functions/mobile-sync-relay/index.ts` uses `findLegacySingleStore()` when the request has no store name. That lookup returns a store only if exactly one active store exists.

- Today there are two rows in `cloud_stores`, so the legacy path returns nothing.
- If another store is removed, the path starts working again, and any valid username and PIN can sign in to that store without naming it.
- Login is still protected by username and IP rate limits, and by the account password.

Recommendation: remove the legacy path once all clients send a store name. Until then, add a test that fails when the store count is 1.

### 2. Installation rekey is reachable from the UI (medium)

`POST /api/cloud/installation-rekey` requires `users.manage`. It is called from `src/DiagnosticsPanel.jsx`, which means an administrator can trigger it by a button. A rekey changes the installation's secret and can disconnect the device.

Recommendation: keep the rekey out of routine diagnostics. Put it behind an explicit confirmation step that states its effect.

### 3. Admin binding flow is missing (blocking for the design)

The design depends on an admin step that creates a user for a pending installation. This review did not find that step in the admin UI or relay actions. Without it, a new installation cannot be activated.

## Required tests before release

- A new installation with a store name that matches an existing store does not receive that store's credentials.
- A request without an installation ID and with exactly one active store is rejected.
- An app update keeps the same installation ID.
- A rekey is refused without `users.manage`, and it invalidates the old secret.
- A pending installation cannot sign in until an administrator binds it.

## Open decisions

- Whether to remove the legacy single-store login now or after all clients are updated.
- Where the admin "bind installation" screen lives, and whether it is part of this change.
