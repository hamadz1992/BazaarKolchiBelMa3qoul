-- PROPOSAL ONLY — reviewed design, not applied to Supabase.
-- Apply only after explicit administrator approval and a separate migration review.
begin;

create table if not exists public.ai_office_tasks (
  id uuid primary key default gen_random_uuid(),
  agent_id text not null check (agent_id in (
    'ceo','cfo','sales','inventory','procurement','customers',
    'operations','data','marketing','sync','security','support'
  )),
  title text not null check (char_length(title) between 1 and 180),
  instruction text not null check (char_length(instruction) between 1 and 8000),
  priority text not null default 'both'
    check (priority in ('financial','operational','both')),
  monitoring_scope jsonb not null default '{"scope":"all"}'::jsonb
    check (jsonb_typeof(monitoring_scope) = 'object'),
  status text not null default 'draft'
    check (status in ('draft','pending_approval','approved','rejected','executing','executed','failed','cancelled','expired')),
  proposed_action jsonb,
  payload_hash text check (payload_hash is null or payload_hash ~ '^[a-f0-9]{64}$'),
  idempotency_key text not null unique check (char_length(idempotency_key) between 16 and 160),
  created_by text not null,
  assigned_at timestamptz,
  expires_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.ai_office_approvals (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references public.ai_office_tasks(id) on delete restrict,
  status text not null default 'pending'
    check (status in ('pending','approved','rejected','expired')),
  payload_hash text not null check (payload_hash ~ '^[a-f0-9]{64}$'),
  requested_by text not null,
  decided_by text,
  decision_note text check (decision_note is null or char_length(decision_note) <= 2000),
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  decided_at timestamptz,
  unique (task_id, id)
);

create table if not exists public.ai_office_audit_events (
  id bigint generated always as identity primary key,
  entity_type text not null check (entity_type in ('task','approval','agent_run','system')),
  entity_id uuid,
  event_type text not null check (char_length(event_type) between 1 and 100),
  actor_type text not null check (actor_type in ('admin','agent','system')),
  actor_id text not null,
  details jsonb not null default '{}'::jsonb check (jsonb_typeof(details) = 'object'),
  created_at timestamptz not null default now()
);

create index if not exists ai_office_tasks_status_created_idx
  on public.ai_office_tasks (status, created_at desc);
create index if not exists ai_office_tasks_agent_status_idx
  on public.ai_office_tasks (agent_id, status, created_at desc);
create index if not exists ai_office_approvals_pending_expiry_idx
  on public.ai_office_approvals (expires_at)
  where status = 'pending';
create index if not exists ai_office_audit_entity_created_idx
  on public.ai_office_audit_events (entity_type, entity_id, created_at desc);

alter table public.ai_office_tasks enable row level security;
alter table public.ai_office_approvals enable row level security;
alter table public.ai_office_audit_events enable row level security;

-- All access remains server-mediated through the existing MFA-protected admin API.
-- Never grant these tables to browser roles. service_role remains server-only.
revoke all on table public.ai_office_tasks from anon, authenticated;
revoke all on table public.ai_office_approvals from anon, authenticated;
revoke all on table public.ai_office_audit_events from anon, authenticated;
grant all on table public.ai_office_tasks to service_role;
grant all on table public.ai_office_approvals to service_role;
grant all on table public.ai_office_audit_events to service_role;
grant usage, select on sequence public.ai_office_audit_events_id_seq to service_role;

commit;
