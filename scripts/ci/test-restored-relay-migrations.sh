#!/usr/bin/env bash
set -euo pipefail

: "${DATABASE_URL:?DATABASE_URL must point to the isolated CI PostgreSQL service}"

psql "$DATABASE_URL" -v ON_ERROR_STOP=1 <<'SQL'
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;
END
$$;
SQL

for migration in \
  supabase/migrations/202612080001_sync_events.sql \
  supabase/migrations/202612080002_relay_sequence_rpc.sql \
  supabase/migrations/202612080003_mobile_bootstrap_barrier.sql \
  supabase/migrations/20261209000100_mobile_sync_relay.sql
do
  echo "Applying isolated CI migration: $migration"
  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f "$migration"
done

psql "$DATABASE_URL" -v ON_ERROR_STOP=1 <<'SQL'
DO $$
BEGIN
  IF to_regclass('public.sync_events') IS NULL
     OR to_regclass('public.sync_store_sequences') IS NULL
     OR to_regclass('public.sync_store_bootstrap_barriers') IS NULL THEN
    RAISE EXCEPTION 'Expected Relay tables are missing';
  END IF;

  IF to_regprocedure('public.append_sync_event(uuid,character varying,character varying,character varying,character varying,character varying,integer,bigint,jsonb,uuid,timestamp with time zone,text)') IS NULL
     OR to_regprocedure('public.begin_mobile_bootstrap(uuid)') IS NULL
     OR to_regprocedure('public.complete_mobile_bootstrap(uuid,text)') IS NULL
     OR to_regprocedure('public.abort_mobile_bootstrap(uuid,text)') IS NULL THEN
    RAISE EXCEPTION 'Expected Relay RPCs are missing';
  END IF;

  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.sync_events'::regclass)
     OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.sync_store_sequences'::regclass)
     OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.sync_store_bootstrap_barriers'::regclass) THEN
    RAISE EXCEPTION 'RLS is not enabled on every Relay table';
  END IF;

  IF has_table_privilege('anon', 'public.sync_events', 'SELECT')
     OR has_table_privilege('authenticated', 'public.sync_events', 'SELECT') THEN
    RAISE EXCEPTION 'Client roles unexpectedly have SELECT on sync_events';
  END IF;

  IF NOT has_table_privilege('service_role', 'public.sync_events', 'SELECT')
     OR NOT has_table_privilege('service_role', 'public.sync_store_sequences', 'UPDATE')
     OR NOT has_table_privilege('service_role', 'public.sync_store_bootstrap_barriers', 'UPDATE') THEN
    RAISE EXCEPTION 'service_role Relay grants are incomplete';
  END IF;
END
$$;
SQL

echo "PASS: restored Relay migrations applied and verified on isolated PostgreSQL."
