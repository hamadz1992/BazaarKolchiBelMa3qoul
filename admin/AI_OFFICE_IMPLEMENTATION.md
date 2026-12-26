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
- Persisted Sync Monitor tasks in Supabase, with a database-backed task list and administrator review action.

## 3D scene integration

The office view now loads the pinned Three.js r128 build from cdnjs and renders a real WebGL isometric scene with 12 selectable employee workstations, an executive desk, meeting room, department zones, camera rotation, and zoom. The admin Content-Security-Policy explicitly allowlists only the cdnjs origin for scripts; if that CDN is unavailable or WebGL cannot initialize, the existing CSS isometric office remains as a fallback. The Three.js library is a third-party runtime dependency and should be self-hosted with a verified integrity hash before tightening production supply-chain controls. The 3D layer keeps the 12 employee profiles selectable; the Sync Monitor ring reflects the persisted task state. No business-data mutation is available to the model.

## Task and approval data model (proposal only)

The earlier general schema proposal at `admin/sql/ai_office_schema_proposal.sql` is superseded for this first agent by `admin/sql/sync_monitor_agent.sql`. Do not apply both files. The Sync Monitor SQL is a proposal only and is **not applied** to Supabase. Because the existing Node backend accesses Supabase through PostgREST, deployment must verify that the new table is explicitly exposed/allowlisted in the project's Data API settings; this does not justify granting browser roles access.

## Sync Monitor agent — branch implementation

The sync monitor is the first bounded server-side agent. Its task lifecycle is `new → in_progress → completed` for analysis/report tasks, or `new → in_progress → pending_approval → completed` for tasks classified as sensitive; `failed` records processing errors. Analysis and reports complete automatically. Sensitive tasks pause for administrator approval. Approval records review only; it does not execute a business action.

Tasks, ownership, and approval metadata are stored in `public.ai_office_tasks`. The proposal SQL is `admin/sql/sync_monitor_agent.sql`; it is not applied to Supabase by this branch. The task table enables RLS, revokes browser-role privileges, and grants access only to the server-side `service_role`. The current admin app uses its own signed session and mandatory TOTP rather than Supabase Auth, so browser access is intentionally absent instead of relying on `auth.uid()`.

The worker calls only the existing `getStores()` and `getConnections()` data paths corresponding to `GET /api/stores` and `GET /api/connections`. It passes a reduced, read-only summary to the fixed OpenAI Responses API endpoint. The model receives no tools, credentials, arbitrary URL fetch capability, database access, or write APIs. It cannot mutate store, device, sync, sales, stock, or customer data.

Required server-only Railway variable: `OPENAI_API_KEY`. Optional: `OPENAI_MODEL` (defaults to `gpt-4.1-mini`). No key is committed or sent through the browser. The worker starts only when `OPENAI_API_KEY` exists; tasks otherwise remain `new`. New public-schema tables must be explicitly exposed to PostgREST in the Supabase Data API settings if the project has the newer default that keeps new tables unexposed. This exposure does not grant browser-role table privileges.

Before enabling this feature, separately review and apply the SQL proposal, confirm Data API exposure for the service-side PostgREST path, add the Railway variable, and restart/deploy only after a separate approval. None of those production actions is performed by this branch.

## Explicit prototype limitations

- Only the Sync Monitor is a connected AI agent; the other 11 employee profiles remain descriptive placeholders.
- The worker runs only when the server-only OpenAI key is configured.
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

1. Separately approve and apply the SQL proposal to the intended Supabase project.
2. Confirm PostgREST exposure for server-side access while keeping browser roles unprivileged.
3. Add the OpenAI key as a Railway server-only variable, then separately approve a Railway deployment/restart.
4. Run authenticated end-to-end tests against the deployed task lifecycle.
5. Expand to additional agents only through separate least-privilege designs and approvals.
