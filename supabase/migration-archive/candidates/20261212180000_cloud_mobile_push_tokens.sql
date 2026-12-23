create table if not exists public.cloud_mobile_push_tokens (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.cloud_store_config(store_id) on delete cascade,
  device_id text not null,
  source_user_id uuid not null references public.cloud_accounts(source_user_id) on delete cascade,
  fcm_token text not null,
  platform text not null default 'android' check (platform = 'android'),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint cloud_mobile_push_tokens_store_device_key unique (store_id, device_id)
);

create index if not exists idx_cloud_mobile_push_tokens_active
  on public.cloud_mobile_push_tokens (store_id, active);

alter table public.cloud_mobile_push_tokens enable row level security;
revoke all on table public.cloud_mobile_push_tokens from public, anon, authenticated;
grant all on table public.cloud_mobile_push_tokens to service_role;
