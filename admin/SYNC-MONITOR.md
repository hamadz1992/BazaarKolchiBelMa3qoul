# PayZina Sync Monitor AI

## Runtime configuration
Set `OPENAI_API_KEY` as a Railway service variable for `PayZina-Admin`. The application uses the OpenAI Responses API with `gpt-5.4-mini`, sends `store: false`, and does not expose the key to the browser. Never put the key in source control or chat.

## Database setup
Review and apply `admin/migrations/20261226_sync_monitor_tasks.sql` to the intended Supabase project through the approved migration process. This pull request does not apply the migration.

The table has RLS enabled. Direct `anon` and `authenticated` access is revoked; only the Admin server's service-role REST client can access it. All task endpoints additionally require the PayZina Admin session with MFA verification. The service-role key remains server-only.

## Agent boundary
Only the Sync Monitor is enabled. The worker obtains data from the same server-side readers used by `GET /api/stores` and `GET /api/connections`; it receives a bounded, sanitized projection. It has no browser tools, function calling, arbitrary URL fetch, database credentials, or write-capable operational APIs.

Analytical tasks complete automatically after the report is generated. Requests that appear to involve a side effect are held for approval. Approval/rejection closes the review workflow only; it does not execute a business operation. No operational action is implemented by this agent.

## Task states
`new` → `in_progress` → `completed` for analysis, or `pending_approval` for sensitive requests; failures are `failed`. The worker makes one attempt per task; failed tasks are not automatically retried.
