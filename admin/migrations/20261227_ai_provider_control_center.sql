-- AI Engine Control Center: encrypted credentials and isolated agent routing settings.
-- Apply only after a restorable Supabase backup is confirmed.
create table if not exists public.ai_provider_credentials (
  provider_id text primary key check (provider_id in ('anthropic','openai','gemini')),
  encrypted_secret text not null,
  last_four text not null default '',
  auth_status text not null default 'not_tested' check (auth_status in ('not_tested','authenticated','auth_error','unavailable')),
  tested_at timestamptz,
  created_by text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.ai_agent_provider_settings (
  agent_id text primary key check (agent_id in ('bazaar_sync','store_dev_sync','security','issue_detection')),
  primary_provider text check (primary_provider is null or primary_provider in ('anthropic','openai','gemini','ollama')),
  fallback_provider text check (fallback_provider is null or fallback_provider in ('anthropic','openai','gemini','ollama')),
  model text not null default '',
  auto_switch boolean not null default false,
  enabled boolean not null default false,
  created_by text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (fallback_provider is null or primary_provider is null or fallback_provider <> primary_provider)
);

create table if not exists public.ai_provider_usage_events (
  id uuid primary key default gen_random_uuid(),
  provider_id text check (provider_id is null or provider_id in ('anthropic','openai','gemini','ollama')),
  agent_id text check (agent_id is null or agent_id in ('bazaar_sync','store_dev_sync','security','issue_detection')),
  event_type text not null check (event_type in ('credential_saved','credential_removed','connection_test','route_updated','provider_error','task_queued','fallback_selected')),
  classification text,
  status_code integer,
  model text,
  metadata jsonb not null default '{}'::jsonb,
  created_by text not null,
  created_at timestamptz not null default now()
);

insert into public.ai_agent_provider_settings (agent_id, created_by)
values
 ('bazaar_sync','system'),
 ('store_dev_sync','system'),
 ('security','system'),
 ('issue_detection','system')
on conflict (agent_id) do nothing;

alter table public.ai_provider_credentials enable row level security;
alter table public.ai_agent_provider_settings enable row level security;
alter table public.ai_provider_usage_events enable row level security;

revoke all on public.ai_provider_credentials from anon, authenticated;
revoke all on public.ai_agent_provider_settings from anon, authenticated;
revoke all on public.ai_provider_usage_events from anon, authenticated;
grant all on public.ai_provider_credentials to service_role;
grant all on public.ai_agent_provider_settings to service_role;
grant all on public.ai_provider_usage_events to service_role;

drop policy if exists ai_provider_credentials_service_role_only on public.ai_provider_credentials;
create policy ai_provider_credentials_service_role_only on public.ai_provider_credentials
  for all to service_role using (true) with check (true);
drop policy if exists ai_agent_provider_settings_service_role_only on public.ai_agent_provider_settings;
create policy ai_agent_provider_settings_service_role_only on public.ai_agent_provider_settings
  for all to service_role using (true) with check (true);
drop policy if exists ai_provider_usage_events_service_role_only on public.ai_provider_usage_events;
create policy ai_provider_usage_events_service_role_only on public.ai_provider_usage_events
  for all to service_role using (true) with check (true);

create index if not exists ai_provider_usage_events_created_at_idx on public.ai_provider_usage_events (created_at desc);
create index if not exists ai_provider_usage_events_agent_created_idx on public.ai_provider_usage_events (agent_id, created_at desc);
