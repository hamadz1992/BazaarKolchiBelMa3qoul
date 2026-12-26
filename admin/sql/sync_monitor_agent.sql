-- Proposal migration only. Do not apply to production without separate approval.
-- The existing admin API uses a custom signed session + mandatory TOTP, not Supabase Auth.
-- Therefore browser roles get no privileges; all access is server-mediated after MFA.
begin;

create table if not exists public.ai_office_tasks (
  id uuid primary key default gen_random_uuid(),
  agent_id text not null default 'sync' check (agent_id = 'sync'),
  title text not null check (char_length(title) between 1 and 180),
  instruction text not null check (char_length(instruction) between 3 and 8000),
  priority text not null default 'both' check (priority in ('financial','operational','both')),
  status text not null default 'new'
    check (status in ('new','in_progress','pending_approval','completed','failed')),
  result jsonb check (result is null or jsonb_typeof(result) = 'object'),
  model text,
  error_message text check (error_message is null or char_length(error_message) <= 1000),
  idempotency_key text not null unique check (char_length(idempotency_key) between 16 and 160),
  created_by text not null,
  started_at timestamptz,
  finished_at timestamptz,
  approved_by text,
  approved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (
    (status = 'pending_approval' and result is not null and finished_at is not null and approved_at is null)
    or (status = 'completed' and result is not null and approved_at is not null and approved_by is not null)
    or status in ('new','in_progress','failed')
  )
);

create table if not exists public.ai_office_audit_events (
  id bigint generated always as identity primary key,
  entity_type text not null check (entity_type = 'task'),
  entity_id uuid not null references public.ai_office_tasks(id) on delete restrict,
  event_type text not null check (char_length(event_type) between 1 and 100),
  actor_type text not null check (actor_type in ('admin','agent')),
  actor_id text not null,
  details jsonb not null default '{}'::jsonb check (jsonb_typeof(details) = 'object'),
  created_at timestamptz not null default now()
);

create index if not exists ai_office_tasks_queue_idx
  on public.ai_office_tasks (created_at asc)
  where status = 'new';
create index if not exists ai_office_tasks_status_created_idx
  on public.ai_office_tasks (status, created_at desc);
create index if not exists ai_office_audit_entity_created_idx
  on public.ai_office_audit_events (entity_id, created_at desc);

alter table public.ai_office_tasks enable row level security;
alter table public.ai_office_audit_events enable row level security;
revoke all on table public.ai_office_tasks from anon, authenticated;
revoke all on table public.ai_office_audit_events from anon, authenticated;
grant all on table public.ai_office_tasks to service_role;
grant all on table public.ai_office_audit_events to service_role;
grant usage, select on sequence public.ai_office_audit_events_id_seq to service_role;

commit;
