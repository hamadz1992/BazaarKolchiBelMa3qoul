#!/usr/bin/env bash
set -euo pipefail

: "\${DATABASE_URL:?DATABASE_URL must point to the isolated CI PostgreSQL service}"

psql "$DATABASE_URL" -v ON_ERROR_STOP=1 <<'SQL'
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;
END
$$;
CREATE TABLE public.cloud_stores (store_id uuid PRIMARY KEY, display_name text NOT NULL, status text NOT NULL);
CREATE TABLE public.cloud_accounts (
  store_id uuid NOT NULL REFERENCES public.cloud_stores(store_id), source_user_id uuid NOT NULL,
  username text NOT NULL, display_name text NOT NULL, active boolean NOT NULL,
  roles jsonb NOT NULL DEFAULT '[]'::jsonb, permissions jsonb NOT NULL DEFAULT '[]'::jsonb,
  PRIMARY KEY (store_id, source_user_id)
);
CREATE TABLE public.cloud_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), source_user_id uuid NOT NULL, store_id uuid NOT NULL,
  device_id text NOT NULL, access_token_hash text NOT NULL UNIQUE, refresh_token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL, refresh_expires_at timestamptz NOT NULL, revoked_at timestamptz,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (store_id, source_user_id) REFERENCES public.cloud_accounts(store_id, source_user_id)
);
CREATE TABLE public.cloud_devices (
  store_id uuid NOT NULL REFERENCES public.cloud_stores(store_id), device_id text NOT NULL,
  source_user_id uuid NOT NULL, platform text NOT NULL DEFAULT 'android', app_version text,
  status text NOT NULL DEFAULT 'pending', first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(), requested_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz, decided_by uuid, decision_note text, PRIMARY KEY (store_id, device_id),
  FOREIGN KEY (store_id, source_user_id) REFERENCES public.cloud_accounts(store_id, source_user_id)
);
CREATE TABLE public.cloud_mobile_push_tokens (
  store_id uuid NOT NULL, device_id text NOT NULL, source_user_id uuid NOT NULL,
  active boolean NOT NULL DEFAULT true, updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.cloud_pairing_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), store_id uuid NOT NULL REFERENCES public.cloud_stores(store_id) ON DELETE CASCADE,
  source_user_id uuid NOT NULL, code_hash text NOT NULL, created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL,
  used_at timestamptz, used_device_id text,
  FOREIGN KEY (store_id, source_user_id) REFERENCES public.cloud_accounts(store_id, source_user_id) ON DELETE CASCADE
);
INSERT INTO public.cloud_stores(store_id, display_name, status)
VALUES ('10000000-0000-4000-8000-000000000001', 'CI Shop', 'active');
INSERT INTO public.cloud_accounts(store_id, source_user_id, username, display_name, active, roles, permissions)
VALUES ('10000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000002',
        'owner', 'Owner', true, '["admin"]', '["products.view"]');
INSERT INTO public.cloud_pairing_codes(store_id, source_user_id, code_hash, created_by, expires_at)
VALUES ('10000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000002',
        repeat('a', 64), '20000000-0000-4000-8000-000000000002', now() + interval '2 minutes');
SQL

psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/migrations/20261223171500_atomic_mobile_pairing_redemption.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/migrations/20261223180000_mobile_installation_signing_and_replacement.sql

psql "$DATABASE_URL" -v ON_ERROR_STOP=1 <<'SQL'
INSERT INTO public.cloud_devices(store_id, device_id, source_user_id, platform, status, signing_public_key)
VALUES
  ('10000000-0000-4000-8000-000000000001', 'old-phone-0001', '20000000-0000-4000-8000-000000000002', 'android', 'approved', repeat('A', 392)),
  ('10000000-0000-4000-8000-000000000001', 'other-phone-01', '20000000-0000-4000-8000-000000000002', 'android', 'approved', repeat('B', 392));
INSERT INTO public.cloud_sessions(store_id, source_user_id, device_id, access_token_hash, refresh_token_hash, expires_at, refresh_expires_at)
VALUES
  ('10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000002', 'old-phone-0001', repeat('1', 64), repeat('2', 64), now() + interval '15 minutes', now() + interval '30 days'),
  ('10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000002', 'other-phone-01', repeat('3', 64), repeat('4', 64), now() + interval '15 minutes', now() + interval '30 days');
INSERT INTO public.cloud_mobile_push_tokens(store_id, device_id, source_user_id, active)
VALUES
  ('10000000-0000-4000-8000-000000000001', 'old-phone-0001', '20000000-0000-4000-8000-000000000002', true),
  ('10000000-0000-4000-8000-000000000001', 'other-phone-01', '20000000-0000-4000-8000-000000000002', true);
UPDATE public.cloud_pairing_codes SET replace_device_id = 'old-phone-0001' WHERE code_hash = repeat('a', 64);

CREATE FUNCTION public.ci_fail_pairing_session_insert()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'CI_INJECTED_SESSION_FAILURE'; END;
$$;
CREATE TRIGGER ci_fail_pairing_session_insert BEFORE INSERT ON public.cloud_sessions
FOR EACH ROW EXECUTE FUNCTION public.ci_fail_pairing_session_insert();

DO $$
BEGIN
  BEGIN
    PERFORM public.redeem_mobile_pairing_atomic(
      repeat('a', 64), repeat('b', 64), 'new-phone-0001', repeat('C', 392), 'ci',
      repeat('c', 64), repeat('d', 64), now() + interval '15 minutes',
      now() + interval '30 days', 'cipher-first-attempt'
    );
    RAISE EXCEPTION 'CI_EXPECTED_FAILURE_NOT_RAISED';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'CI_EXPECTED_FAILURE_NOT_RAISED' OR SQLERRM <> 'CI_INJECTED_SESSION_FAILURE' THEN RAISE; END IF;
  END;
  IF (SELECT used_at IS NOT NULL FROM public.cloud_pairing_codes WHERE code_hash = repeat('a', 64)) THEN
    RAISE EXCEPTION 'Pairing code was consumed despite a mid-transaction failure';
  END IF;
  IF EXISTS (SELECT 1 FROM public.cloud_devices WHERE device_id = 'new-phone-0001')
     OR EXISTS (SELECT 1 FROM public.cloud_sessions WHERE device_id = 'new-phone-0001') THEN
    RAISE EXCEPTION 'New device or session survived a rolled-back replacement';
  END IF;
  IF (SELECT status FROM public.cloud_devices WHERE device_id = 'old-phone-0001') <> 'approved'
     OR (SELECT revoked_at IS NOT NULL FROM public.cloud_sessions WHERE device_id = 'old-phone-0001')
     OR NOT (SELECT active FROM public.cloud_mobile_push_tokens WHERE device_id = 'old-phone-0001') THEN
    RAISE EXCEPTION 'Old device, session, or push token changed despite rollback';
  END IF;
END;
$$;
DROP TRIGGER ci_fail_pairing_session_insert ON public.cloud_sessions;
DROP FUNCTION public.ci_fail_pairing_session_insert();

DO $$
DECLARE
  first_result jsonb;
  retry_result jsonb;
  mismatched_result jsonb;
  expired_result jsonb;
  new_device_result jsonb;
BEGIN
  first_result := public.redeem_mobile_pairing_atomic(
    repeat('a', 64), repeat('b', 64), 'new-phone-0001', repeat('C', 392), 'ci',
    repeat('c', 64), repeat('d', 64), now() + interval '15 minutes',
    now() + interval '30 days', 'cipher-original'
  );
  IF first_result->>'outcome' <> 'redeemed' OR first_result->>'responseCiphertext' <> 'cipher-original' THEN
    RAISE EXCEPTION 'Selected replacement did not complete';
  END IF;
  IF (SELECT status FROM public.cloud_devices WHERE device_id = 'old-phone-0001') <> 'revoked'
     OR NOT (SELECT revoked_at IS NOT NULL FROM public.cloud_sessions WHERE device_id = 'old-phone-0001')
     OR (SELECT active FROM public.cloud_mobile_push_tokens WHERE device_id = 'old-phone-0001') THEN
    RAISE EXCEPTION 'Selected old phone, sessions, or push tokens were not revoked';
  END IF;
  IF (SELECT signing_public_key FROM public.cloud_devices WHERE device_id = 'new-phone-0001') <> repeat('C', 392) THEN
    RAISE EXCEPTION 'New installation public key was not stored';
  END IF;
  IF (SELECT status FROM public.cloud_devices WHERE device_id = 'old-phone-0001') = 'approved' THEN
    RAISE EXCEPTION 'Revoked installation unexpectedly remains approved';
  END IF;
  IF (SELECT status FROM public.cloud_devices WHERE device_id = 'other-phone-01') <> 'approved'
     OR (SELECT revoked_at IS NOT NULL FROM public.cloud_sessions WHERE device_id = 'other-phone-01')
     OR NOT (SELECT active FROM public.cloud_mobile_push_tokens WHERE device_id = 'other-phone-01') THEN
    RAISE EXCEPTION 'An unrelated phone was affected by replacement';
  END IF;

  UPDATE public.cloud_pairing_codes SET expires_at = now() - interval '1 second' WHERE code_hash = repeat('a', 64);
  retry_result := public.redeem_mobile_pairing_atomic(
    repeat('a', 64), repeat('b', 64), 'new-phone-0001', repeat('C', 392), 'ci',
    repeat('e', 64), repeat('f', 64), now() + interval '15 minutes',
    now() + interval '30 days', 'cipher-from-retry'
  );
  IF retry_result->>'outcome' <> 'replayed' OR retry_result->>'responseCiphertext' <> 'cipher-original' THEN
    RAISE EXCEPTION 'Retry did not return the original committed response';
  END IF;
  mismatched_result := public.redeem_mobile_pairing_atomic(
    repeat('a', 64), repeat('9', 64), 'new-phone-0001', repeat('C', 392), 'ci',
    repeat('1', 64), repeat('2', 64), now() + interval '15 minutes',
    now() + interval '30 days', 'cipher-mismatch'
  );
  IF mismatched_result->>'outcome' <> 'invalid' THEN
    RAISE EXCEPTION 'A different request unexpectedly replayed the consumed code';
  END IF;
  UPDATE public.cloud_pairing_codes SET redemption_retry_until = now() - interval '1 second' WHERE code_hash = repeat('a', 64);
  expired_result := public.redeem_mobile_pairing_atomic(
    repeat('a', 64), repeat('b', 64), 'new-phone-0001', repeat('C', 392), 'ci',
    repeat('1', 64), repeat('2', 64), now() + interval '15 minutes',
    now() + interval '30 days', 'cipher-after-window'
  );
  IF expired_result->>'outcome' <> 'invalid' THEN
    RAISE EXCEPTION 'Pairing replay was accepted after the ten-minute window';
  END IF;

  INSERT INTO public.cloud_pairing_codes(store_id, source_user_id, code_hash, created_by, expires_at)
  VALUES ('10000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000002',
          repeat('f', 64), '20000000-0000-4000-8000-000000000002', now() + interval '2 minutes');
  new_device_result := public.redeem_mobile_pairing_atomic(
    repeat('f', 64), repeat('8', 64), 'new-phone-0002', repeat('D', 392), 'ci',
    repeat('5', 64), repeat('6', 64), now() + interval '15 minutes',
    now() + interval '30 days', 'cipher-no-replacement'
  );
  IF new_device_result->>'outcome' <> 'redeemed' THEN RAISE EXCEPTION 'No-replacement enrollment did not complete'; END IF;
  IF (SELECT status FROM public.cloud_devices WHERE device_id = 'other-phone-01') <> 'approved'
     OR (SELECT revoked_at IS NOT NULL FROM public.cloud_sessions WHERE device_id = 'other-phone-01')
     OR NOT (SELECT active FROM public.cloud_mobile_push_tokens WHERE device_id = 'other-phone-01') THEN
    RAISE EXCEPTION 'No-replacement enrollment affected another phone';
  END IF;
  IF (SELECT count(*) FROM public.cloud_devices WHERE device_id IN ('new-phone-0001','new-phone-0002')) <> 2
     OR (SELECT count(*) FROM public.cloud_sessions WHERE device_id IN ('new-phone-0001','new-phone-0002')) <> 2
     OR (SELECT count(*) FROM public.cloud_pairing_codes WHERE code_hash IN (repeat('a',64),repeat('f',64)) AND used_at IS NOT NULL) <> 2 THEN
    RAISE EXCEPTION 'Pairing created duplicate or incomplete state';
  END IF;
  IF NOT has_function_privilege('service_role',
       'public.redeem_mobile_pairing_atomic(text,text,text,text,text,text,text,timestamp with time zone,timestamp with time zone,text)',
       'EXECUTE')
     OR has_function_privilege('anon',
       'public.redeem_mobile_pairing_atomic(text,text,text,text,text,text,text,timestamp with time zone,timestamp with time zone,text)',
       'EXECUTE') THEN
    RAISE EXCEPTION 'Atomic pairing RPC grants are incorrect';
  END IF;
END;
$$;
SQL

echo "PASS: rollback, selected replacement, revoked identity, no-replacement enrollment, isolation, and retry verified."
