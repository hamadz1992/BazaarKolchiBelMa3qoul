# PayZina Admin

Independent, private web console. This folder is a separate deployable application and is not imported by the Windows or Android clients.

## Local verification

```sh
npm test
```

Run locally with the environment variables below using `npm start`. The app serves its own static UI and API from one Node process.

## Railway configuration (not deployed by this PR)

Create a **new, separate Railway service** from this repository with Root Directory set to `/admin`, build command `npm ci`, and start command `npm start`. Do not connect this folder to the existing PayZina Desktop service.

Set these server-side Railway variables:

- `SUPABASE_URL`
- `SUPABASE_SERVICE_ROLE_KEY` (server only; never a browser variable)
- `PAYZINA_ADMIN_USERNAME`
- `PAYZINA_ADMIN_PASSWORD_HASH`
- `PAYZINA_ADMIN_SESSION_SECRET` (at least 64 characters)
- `PORT` (Railway supplies this)

Generate the password hash locally with `node scripts/hash-password.mjs` from this directory. Use a unique password of at least 14 characters and store the generated hash as a Railway variable. Generate a separate random session secret. Do not put real secrets in this repository or in chat.

## Data and source labels

The console reads only cloud metadata and projections:
- `cloud_stores`, `cloud_devices`, `cloud_accounts`
- `cloud_store_snapshots`, `cloud_store_sync_state`
- `sync_events`, `cloud_mobile_backup_requests`

Product/customer/sales counts are derived from the last cloud snapshot; the detail view also displays a limited summary of the latest 50 invoices from that snapshot. They are explicitly labelled as snapshot counts and are **not** claimed to be live totals in a customer's local PostgreSQL database. This first version does not fetch raw customer, product, sale, or payment records.

## Security boundary

- Login uses a dedicated administrator username plus a scrypt password hash, followed by TOTP from Google Authenticator, Microsoft Authenticator, or another compatible app.
- First successful password login requires one-time Authenticator enrollment before any store/admin data routes are available.
- TOTP secrets are encrypted with AES-256-GCM using a key derived from the server-only session secret; recovery codes are stored as scrypt hashes and consumed once.
- Signed, expiring, HttpOnly, Secure, SameSite=Strict cookies separate the short-lived MFA challenge from the authenticated admin session.
- TOTP time steps cannot be replayed; failed MFA attempts are rate limited and temporarily locked.
- All Supabase requests execute on the server with the service-role key. It is never returned to the browser.
- The only database write introduced by MFA is to the isolated `payzina_admin_mfa` table; it does not read or modify store identities, installations, devices, users, sales, stock, or other operational data.
- The MFA table has RLS enabled and grants Data API access only to the server-side `service_role`; browser roles receive no privileges.
- Existing store APIs remain read-only apart from the pre-existing temporary-password reset request route.
- Do not expose this service publicly until its Railway secrets are configured and the service is reviewed. IP restrictions remain a separate optional hardening measure.

## Scope

No store/customer records, store identities, installations, devices, sales, stock, Edge Functions, Railway service configuration, custom domain, Desktop app, or Android app is changed by this code. The dedicated administrator MFA schema is the only database addition.
