# PayZina AI Office — implementation notes

## Current prototype

The office is served by the existing Node.js admin application from `admin/public/`.
It uses the existing administrator session and TOTP verification endpoint. The browser checks `GET /api/me` before keeping the office view open.

Included:
- Arabic RTL isometric office scene with 12 selectable AI employee workstations.
- Employee descriptions, proposed responsibilities, and least-privilege boundaries.
- Camera pan by dragging, zoom by buttons or mouse wheel, and keyboard arrow navigation plus/minus/0 controls.
- Read-only Cloud Relay overview using the existing MFA-protected `/api/stores` and `/api/connections` endpoints, showing store/device counts and recent sync-event freshness.
- Monitoring scope displayed as all stores and departments.
- Priority defaults to both financial and operational.
- Local in-page task drafts, with a delete action.

## 3D scene integration

The office view now loads the pinned Three.js r128 build from cdnjs and renders a real WebGL isometric scene with 12 selectable employee workstations, an executive desk, meeting room, department zones, camera rotation, and zoom. The admin Content-Security-Policy explicitly allowlists only the cdnjs origin for scripts; if that CDN is unavailable or WebGL cannot initialize, the existing CSS isometric office remains as a fallback. The Three.js library is a third-party runtime dependency and should be self-hosted with a verified integrity hash before tightening production supply-chain controls. The 3D layer only selects the existing employee profiles; task drafts remain local and no agent execution or business-data mutation was introduced.

## Task and approval data model (proposal only)

A reviewed SQL proposal is stored at `admin/sql/ai_office_schema_proposal.sql`. It defines task, approval, and append-oriented audit-event tables; status constraints; idempotency keys; payload hashes; expiry timestamps; and indexes for the task queues. RLS is enabled and browser roles (`anon`, `authenticated`) receive no table privileges; only the server-side `service_role` is granted access. The SQL is deliberately **not applied** to Supabase and is not a production migration. Because the existing Node backend accesses Supabase through PostgREST, deployment must also verify that these tables are explicitly exposed/allowlisted in the project's Data API settings; newer Supabase projects no longer automatically expose every new `public` table. This does not justify granting browser roles access.

The approval lifecycle must be implemented with transactional database functions (or an equivalent single transaction) so task status, approval decision, and audit event cannot diverge. Approval must bind to the exact payload hash and expiry, and execution must re-check both immediately before acting. Until those transactional operations and tests exist, no task may be approved or executed through this prototype.

## Sync Monitor agent — branch implementation

The sync monitor is the first bounded server-side agent. Its task lifecycle is:
`new → in_progress → pending_approval → completed`, with `failed` for errors.
A successful model response is never auto-approved: the administrator must explicitly approve it in the office UI. Approval only closes the review workflow; it does not execute a business action.

Tasks and append-only audit events are stored in `public.ai_office_tasks` and `public.ai_office_audit_events`. The proposal SQL is `admin/sql/sync_monitor_agent.sql`; it is not applied to Supabase by this branch. Both tables enable RLS, revoke browser-role privileges, and grant access only to the server-side `service_role`. The current admin app uses its own signed session and mandatory TOTP rather than Supabase Auth, so browser access is intentionally absent instead of relying on `auth.uid()`.

The worker calls only the existing `getStores()` and `getConnections()` data paths corresponding to `GET /api/stores` and `GET /api/connections`. It passes a reduced, read-only summary to the fixed OpenAI Responses API endpoint. The model receives no tools, credentials, arbitrary URL fetch capability, database access, or write APIs. It cannot mutate store, device, sync, sales, stock, or customer data.

Required server-only Railway variable: `OPENAI_API_KEY`. Optional: `OPENAI_MODEL` (defaults to `gpt-4.1-mini`). No key is committed or sent through the browser. The worker starts only when `OPENAI_API_KEY` exists; tasks otherwise remain `new`. New public-schema tables must be explicitly exposed to PostgREST in the Supabase Data API settings if the project has the newer default that keeps new tables unexposed. This exposure does not grant browser-role table privileges.

Before enabling this feature, separately review and apply the SQL proposal, confirm Data API exposure for the service-side PostgREST path, add the Railway variable, and restart/deploy only after a separate approval. None of those production actions is performed by this branch.

## Explicit prototype limitations

- Employee cards describe planned roles; they are not running AI agents.
- Only the sync monitor has a persisted task workflow in this branch; the other 11 employee profiles remain descriptive placeholders.
- Drafts are not sent to a model, stored in Supabase, or executed.
- The Cloud Relay overview is read-only and depends on the latest data available through the existing sync projections; it is not a live connection to the Windows database.
- The sync monitor queue is polled by the admin server when the OpenAI key is configured; no general-purpose task scheduler or business-action executor exists.
- The SQL proposal is committed but not applied; no production schema changes or new business-data endpoints were added.
- No Railway variables were changed and no Railway deployment was performed.

## Approved operating model to preserve

- One principal administrator account; keep MFA mandatory.
- Arabic-only UI.
- Monitor all PayZina stores and business/technical domains.
- Cover both financial and operational priorities.
- Agents may inspect approved read-only projections and propose actions.
- Any change to business data or production configuration requires an explicit administrator approval.
- Never expose the Supabase service-role key to browser code.
- Do not expose the Windows/PostgreSQL database directly to the public internet.
- Show source and freshness timestamps for all cloud snapshot data.

## Next implementation stages

1. Persist agent tasks, issue records, approval requests, and audit events in Supabase after reviewing the proposed schema and RLS design.
2. Add narrow server-side read APIs for cloud snapshots, device status, sync events, and approved business metrics.
3. Implement an approval lifecycle: draft → pending approval → approved/rejected → executed/failed, with payload hash, expiry, idempotency key, actor, and audit trail.
4. Add a model orchestration service with per-agent tools and read-only scopes. No direct database access from agents.
5. Add live status and stale-data indicators based on real sync timestamps.
6. Add automated browser tests and deploy a staging environment on Railway before any production release.
