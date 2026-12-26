create table if not exists public.manager_office_reports (
  id uuid primary key default gen_random_uuid(),
  report_ref text not null unique,
  agent_id text not null check (agent_id in ('bazaar_sync','store_dev_sync','security','issue_detection')),
  agent_name text not null,
  category text not null default 'general',
  source text not null default '',
  title text not null,
  details text not null,
  suggestion text not null default '',
  severity text not null check (severity in ('info','warning','critical')),
  fingerprint text not null,
  duplicate_count integer not null default 1 check (duplicate_count >= 1),
  status text not null default 'pending_manager' check (status in ('pending_manager','approved','rejected','resolved')),
  decision_note text,
  decided_by text,
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists manager_office_reports_created_idx
  on public.manager_office_reports (created_at desc);
create index if not exists manager_office_reports_status_idx
  on public.manager_office_reports (status, severity, created_at desc);
create index if not exists manager_office_reports_fingerprint_idx
  on public.manager_office_reports (fingerprint, status);

alter table public.manager_office_reports enable row level security;
revoke all on table public.manager_office_reports from anon, authenticated;
grant all on table public.manager_office_reports to service_role;
drop policy if exists manager_office_reports_service_role_only on public.manager_office_reports;
create policy manager_office_reports_service_role_only
  on public.manager_office_reports
  for all to service_role
  using (true)
  with check (true);

comment on table public.manager_office_reports is
  'تقارير الوكلاء المجمعة في مكتب مساعد المدير؛ قرارات المدير لا تنفذ إصلاحات تلقائياً.';
