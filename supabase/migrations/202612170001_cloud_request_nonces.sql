-- One-time replay protection for HMAC-authenticated Windows requests.
create table if not exists public.cloud_request_nonces (
  nonce_hash text primary key check (nonce_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);

create index if not exists cloud_request_nonces_expires_at_idx
  on public.cloud_request_nonces (expires_at);

alter table public.cloud_request_nonces enable row level security;
revoke all on table public.cloud_request_nonces from anon, authenticated;
grant all on table public.cloud_request_nonces to service_role;

create or replace function public.consume_cloud_request_nonce(
  p_nonce_hash text,
  p_expires_at timestamptz
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  inserted_rows integer;
begin
  if p_nonce_hash !~ '^[0-9a-f]{64}$'
     or p_expires_at <= now()
     or p_expires_at > now() + interval '15 minutes' then
    return false;
  end if;

  delete from public.cloud_request_nonces
  where expires_at <= now();

  insert into public.cloud_request_nonces (nonce_hash, expires_at)
  values (p_nonce_hash, p_expires_at)
  on conflict (nonce_hash) do nothing;

  get diagnostics inserted_rows = row_count;
  return inserted_rows = 1;
end;
$$;

revoke all on function public.consume_cloud_request_nonce(text, timestamptz) from public, anon, authenticated;
grant execute on function public.consume_cloud_request_nonce(text, timestamptz) to service_role;
