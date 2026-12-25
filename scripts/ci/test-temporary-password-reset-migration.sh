#!/usr/bin/env bash
set -euo pipefail

: "${DATABASE_URL:?DATABASE_URL is required}"

psql "$DATABASE_URL" -v ON_ERROR_STOP=1 <<'SQL'
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
END
$$;

CREATE TABLE public.cloud_stores (
  store_id uuid PRIMARY KEY,
  installation_id uuid NOT NULL,
  status text NOT NULL
);
SQL

psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/migrations/20261226120000_cloud_temporary_password_resets.sql

psql "$DATABASE_URL" -v ON_ERROR_STOP=1 <<'SQL'
INSERT INTO public.cloud_stores(store_id,installation_id,status,password_reset_key_fingerprint)
VALUES ('10000000-0000-4000-8000-000000000001',
        '20000000-0000-4000-8000-000000000002','active',repeat('a',64));

DO $$
DECLARE
  rls_enabled boolean;
  claim_allowed boolean;
  anon_allowed boolean;
  claimed_count integer;
BEGIN
  SELECT c.relrowsecurity INTO rls_enabled
  FROM pg_class c
  WHERE c.oid='public.cloud_password_reset_requests'::regclass;
  IF rls_enabled IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'password reset queue RLS is not enabled';
  END IF;

  SELECT has_function_privilege('service_role',
    'public.claim_cloud_password_reset_requests(uuid,uuid,text,integer)','EXECUTE')
    INTO claim_allowed;
  SELECT has_function_privilege('anon',
    'public.claim_cloud_password_reset_requests(uuid,uuid,text,integer)','EXECUTE')
    INTO anon_allowed;
  IF claim_allowed IS DISTINCT FROM true OR anon_allowed IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'password reset RPC grants are not restricted';
  END IF;

  SELECT count(*) INTO claimed_count
  FROM public.claim_cloud_password_reset_requests(
    '10000000-0000-4000-8000-000000000001',
    '20000000-0000-4000-8000-000000000002',
    repeat('a',64),3
  );
  IF claimed_count <> 0 THEN
    RAISE EXCEPTION 'empty password reset queue unexpectedly returned rows';
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname='public' AND indexname='cloud_password_reset_one_active_idx'
  ) THEN
    RAISE EXCEPTION 'one-active-request uniqueness index is missing';
  END IF;
END
$$;

SELECT 'PASS: temporary password reset migration, RLS, grants, and claim RPC verified.' AS result;
SQL
