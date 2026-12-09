-- Run after applying 20261209000300_mobile_device_refresh.sql in staging.
-- Device refresh secrets are represented only by SHA-256 digests. Client roles
-- cannot enumerate or mutate device credentials; only service_role can rotate.
DO $$
DECLARE
  v_rls BOOLEAN;
  v_policy_count BIGINT;
BEGIN
  SELECT c.relrowsecurity
    INTO v_rls
  FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname='public' AND c.relname='mobile_relay_devices';

  IF NOT COALESCE(v_rls,FALSE) THEN
    RAISE EXCEPTION 'mobile_relay_devices must enable RLS';
  END IF;
  IF has_table_privilege('anon','public.mobile_relay_devices','SELECT')
     OR has_table_privilege('anon','public.mobile_relay_devices','INSERT')
     OR has_table_privilege('authenticated','public.mobile_relay_devices','SELECT')
     OR has_table_privilege('authenticated','public.mobile_relay_devices','UPDATE') THEN
    RAISE EXCEPTION 'Client role can access mobile relay credentials';
  END IF;
  SELECT COUNT(*) INTO v_policy_count FROM pg_policies
   WHERE schemaname='public' AND tablename='mobile_relay_devices';
  IF v_policy_count<>0 THEN RAISE EXCEPTION 'Unexpected mobile relay credential policy'; END IF;
  IF NOT has_table_privilege('service_role','public.mobile_relay_devices','UPDATE')
     OR NOT has_function_privilege('service_role',
       'public.rotate_mobile_relay_refresh_token(uuid,character varying,character varying,character varying)','EXECUTE') THEN
    RAISE EXCEPTION 'service_role lacks device refresh privileges';
  END IF;
END
$$;

SELECT 'PASS: mobile relay refresh credentials are service-role only' AS result;

-- Exercise the actual SECURITY DEFINER RPC: first rotation, lost-response
-- replay, wrong next digest, expiry, and revocation.
DO $$
DECLARE
  v_count BIGINT;
  v_user UUID;
  v_permissions JSONB;
  v_store UUID := '00000000-0000-4000-8000-000000000001';
  v_user_id UUID := '00000000-0000-4000-8000-000000000002';
  v_old VARCHAR(64) := repeat('a',64);
  v_next VARCHAR(64) := repeat('b',64);
  v_wrong VARCHAR(64) := repeat('c',64);
  v_revoked VARCHAR(64) := repeat('d',64);
BEGIN
  INSERT INTO public.mobile_relay_devices(
    store_id,device_id,user_id,permissions,refresh_token_hash,refresh_expires_at
  ) VALUES (
    v_store,'ci-refresh-device',v_user_id,'["products.view"]'::jsonb,v_old,NOW()+INTERVAL '1 day'
  );

  SELECT user_id INTO v_user
  FROM public.rotate_mobile_relay_refresh_token(v_store,'ci-refresh-device',v_old,v_next);
  GET DIAGNOSTICS v_count = ROW_COUNT;
  IF v_count<>1 OR v_user IS DISTINCT FROM v_user_id THEN
    RAISE EXCEPTION 'Initial refresh-token rotation failed';
  END IF;

  SELECT COUNT(*) INTO v_count
  FROM public.rotate_mobile_relay_refresh_token(v_store,'ci-refresh-device',v_old,v_next);
  IF v_count<>1 THEN RAISE EXCEPTION 'Lost-response refresh replay was not idempotent'; END IF;

  SELECT COUNT(*) INTO v_count
  FROM public.rotate_mobile_relay_refresh_token(v_store,'ci-refresh-device',v_old,v_wrong);
  IF v_count<>0 THEN RAISE EXCEPTION 'Refresh replay accepted a different next digest'; END IF;

  UPDATE public.mobile_relay_devices
  SET refresh_expires_at=NOW()-INTERVAL '1 second'
  WHERE store_id=v_store AND device_id='ci-refresh-device';
  SELECT COUNT(*) INTO v_count
  FROM public.rotate_mobile_relay_refresh_token(v_store,'ci-refresh-device',v_next,v_wrong);
  IF v_count<>0 THEN RAISE EXCEPTION 'Expired refresh credential was accepted'; END IF;

  INSERT INTO public.mobile_relay_devices(
    store_id,device_id,user_id,permissions,refresh_token_hash,refresh_expires_at,revoked_at
  ) VALUES (
    v_store,'ci-revoked-device',v_user_id,'[]'::jsonb,v_revoked,NOW()+INTERVAL '1 day',NOW()
  );
  SELECT COUNT(*) INTO v_count
  FROM public.rotate_mobile_relay_refresh_token(v_store,'ci-revoked-device',v_revoked,v_wrong);
  IF v_count<>0 THEN RAISE EXCEPTION 'Revoked refresh credential was accepted'; END IF;

  DELETE FROM public.mobile_relay_devices WHERE store_id=v_store;
END
$$;

SELECT 'PASS: device refresh rotation, replay, expiry and revocation behavior' AS result;
