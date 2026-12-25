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

- Login uses a dedicated administrator username plus a scrypt password hash.
- Session is a signed, expiring, HttpOnly, Secure, SameSite=Strict cookie.
- Login attempts are rate limited in-process.
- All Supabase requests execute on the server with the service-role key. It is never returned to the browser.
- API responses are read-only; no insert, update, delete, RPC, pairing, rekey, or device-management routes exist.
- Do not expose this service publicly until its Railway secrets are configured and the service is reviewed. Add MFA/IP restrictions before broad operational use.

## Scope

No Supabase schema, data, Edge Function, Railway service, custom domain, production deployment, Desktop app, Android app, or existing customer store is changed by this code.
