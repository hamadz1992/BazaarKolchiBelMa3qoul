-- Durable relay log only. Operational products, sales, customers and stock remain
-- in the Windows PostgreSQL database; this schema stores immutable sync envelopes.
create table if not exists public.sync_events (
  sequence bigint generated always as identity primary key,
  store_id uuid not null,
  device_id text not null check (length(device_id) between 1 and 160),
  operation_id text not null check (length(operation_id) between 1 and 160),
  entity_type text not null check (length(entity_type) between 1 and 80),
  entity_id text,
  event_type text not null check (length(event_type) between 1 and 80),
  schema_version integer not null default 1 check (schema_version > 0),
  aggregate_version text,
  payload jsonb not null check (jsonb_typeof(payload) = 'object'),
  actor_user_id text not null check (length(actor_user_id) between 1 and 160),
  created_at timestamptz not null default now(),
  received_at timestamptz not null default now(),
  constraint sync_events_idempotency_key unique (store_id, device_id, operation_id),
  constraint sync_events_payload_size check (octet_length(payload::text) <= 1000000)
);

create index if not exists sync_events_store_sequence_idx
  on public.sync_events (store_id, sequence);

create index if not exists sync_events_store_type_sequence_idx
  on public.sync_events (store_id, event_type, sequence);

alter table public.sync_events enable row level security;

-- No direct client access. Only the Edge Function's service-role connection
-- can read the relay log or invoke the narrowly-scoped append RPC.
revoke all on table public.sync_events from public, anon, authenticated;
grant select on table public.sync_events to service_role;
grant usage, select on sequence public.sync_events_sequence_seq to service_role;

create or replace function public.append_sync_event(
  p_store_id uuid,
  p_device_id text,
  p_operation_id text,
  p_entity_type text,
  p_entity_id text,
  p_event_type text,
  p_schema_version integer,
  p_aggregate_version text,
  p_payload jsonb,
  p_actor_user_id text,
  p_created_at timestamptz
)
returns setof public.sync_events
language plpgsql
security definer
set search_path = ''
as $$
declare
  inserted_row public.sync_events;
  existing_row public.sync_events;
begin
  if p_store_id is null
     or nullif(btrim(p_device_id), '') is null
     or nullif(btrim(p_operation_id), '') is null
     or nullif(btrim(p_entity_type), '') is null
     or nullif(btrim(p_event_type), '') is null
     or nullif(btrim(p_actor_user_id), '') is null
     or p_schema_version is null or p_schema_version < 1
     or p_payload is null or pg_catalog.jsonb_typeof(p_payload) <> 'object'
     or pg_catalog.octet_length(p_payload::text) > 1000000 then
    raise exception 'Invalid sync event envelope' using errcode = '22023';
  end if;

  insert into public.sync_events (
    store_id, device_id, operation_id, entity_type, entity_id,
    event_type, schema_version, aggregate_version, payload,
    actor_user_id, created_at
  ) values (
    p_store_id, p_device_id, p_operation_id, p_entity_type, p_entity_id,
    p_event_type, p_schema_version, p_aggregate_version, p_payload,
    p_actor_user_id, coalesce(p_created_at, pg_catalog.now())
  )
  on conflict (store_id, device_id, operation_id) do nothing
  returning * into inserted_row;

  if inserted_row.sequence is not null then
    return next inserted_row;
    return;
  end if;

  select * into existing_row
    from public.sync_events
   where store_id = p_store_id
     and device_id = p_device_id
     and operation_id = p_operation_id;

  if existing_row.sequence is null then
    raise exception 'Could not confirm sync event idempotency' using errcode = '40001';
  end if;

  if existing_row.entity_type is distinct from p_entity_type
     or existing_row.entity_id is distinct from p_entity_id
     or existing_row.event_type is distinct from p_event_type
     or existing_row.schema_version is distinct from p_schema_version
     or existing_row.aggregate_version is distinct from p_aggregate_version
     or existing_row.payload is distinct from p_payload
     or existing_row.actor_user_id is distinct from p_actor_user_id then
    raise exception 'Idempotency key reused with different event content' using errcode = '23505';
  end if;

  return next existing_row;
end;
$$;

revoke all on function public.append_sync_event(
  uuid, text, text, text, text, text, integer, text, jsonb, text, timestamptz
) from public, anon, authenticated;
grant execute on function public.append_sync_event(
  uuid, text, text, text, text, text, integer, text, jsonb, text, timestamptz
) to service_role;
