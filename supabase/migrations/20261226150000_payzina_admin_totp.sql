-- Isolated credentials for the single PayZina Admin operator.
-- This table is not used by store accounts, installations, or client devices.
create table if not exists public.payzina_admin_mfa (
  username text primary key check (length(username) between 1 and 128),
  secret_ciphertext text,
  pending_secret_ciphertext text,
  recovery_code_hashes jsonb not null default '[]'::jsonb
    check (jsonb_typeof(recovery_code_hashes) = 'array'),
  enabled boolean not null default false,
  last_used_step bigint not null default -1,
  failed_attempts integer not null default 0 check (failed_attempts >= 0),
  locked_until timestamptz,
  updated_at timestamptz not null default now(),
  constraint payzina_admin_mfa_secret_state check (
    (enabled = false) or (secret_ciphertext is not null and pending_secret_ciphertext is null)
  )
);

alter table public.payzina_admin_mfa enable row level security;

-- The Node admin server is the only caller and authenticates with its server-only key.
-- No browser role receives access, and service_role bypasses RLS by design.
revoke all on table public.payzina_admin_mfa from public, anon, authenticated, service_role;
grant select, insert, update on table public.payzina_admin_mfa to service_role;

comment on table public.payzina_admin_mfa is
  'TOTP and one-time recovery credentials for the independent PayZina Admin console only; never store store-user or device credentials here.';
