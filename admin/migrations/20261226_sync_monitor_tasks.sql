-- PayZina AI Office: bounded Sync Monitor task queue.
-- This migration is intentionally committed as a file only; it is NOT applied to production.
create table if not exists public.sync_monitor_tasks (
  id uuid primary key default gen_random_uuid(),
  agent_id text not null default 'sync' check (agent_id = 'sync'),
  task_text text not null check (char_length(btrim(task_text)) between 1 and 2000),
  priority text not null check (priority in ('both', 'financial', 'operational')),
  task_kind text not null check (task_kind in ('analysis', 'sensitive_action')),
  status text not null default 'new'
    check (status in ('new', 'in_progress', 'pending_approval', 'completed', 'failed')),
  approval_status text not null default 'none'
    check (approval_status in ('none', 'pending', 'approved', 'rejected')),
  result jsonb not null default '{}'::jsonb check (jsonb_typeof(result) = 'object'),
  error_message text,
  created_by text not null,
  reviewed_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  started_at timestamptz,
  completed_at timestamptz,
  approved_at timestamptz,
  worker_attempts integer not null default 0 check (worker_attempts between 0 and 1),
  constraint sync_monitor_approval_consistency check (
    (task_kind = 'analysis' and approval_status in ('none', 'approved', 'rejected'))
    or (task_kind = 'sensitive_action' and approval_status in ('pending', 'approved', 'rejected'))
  )
);

create index if not exists sync_monitor_tasks_created_idx
  on public.sync_monitor_tasks (created_at desc);
create index if not exists sync_monitor_tasks_status_idx
  on public.sync_monitor_tasks (status, created_at asc);

alter table public.sync_monitor_tasks enable row level security;
revoke all on table public.sync_monitor_tasks from anon, authenticated;
grant select, insert, update on table public.sync_monitor_tasks to service_role;
drop policy if exists sync_monitor_tasks_service_role_only on public.sync_monitor_tasks;
create policy sync_monitor_tasks_service_role_only
  on public.sync_monitor_tasks
  for all
  to service_role
  using (true)
  with check (true);

comment on table public.sync_monitor_tasks is
  'Admin-session-owned task queue for the read-only PayZina Sync Monitor. Access is server mediated through the PayZina Admin MFA session; no client Supabase access.';
