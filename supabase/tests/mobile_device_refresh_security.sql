-- Run after applying 20261209000300_mobile_device_refresh.sql in staging.
-- Device refresh secrets are represented only by SHA-256 digests. Client roles
-- cannot enumerate or mutate device credentials; only service_role can rotate.
DO $$
DECLARE
  v_rls BOOLEAN;
  v_force_rls BOOLEAN;
  v_policy_count BIGINT;
BEGIN
  SELECT c.relrowsecurity,c.relforcerowsecurity
    INTO v_rls,v_force_rls
  FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname='public' AND c.relname='mobile_relay_devices';

  IF NOT COALESCE(v_rls,FALSE) OR NOT COALESCE(v_force_rls,FALSE) THEN
    RAISE EXCEPTION 'mobile_relay_devices must enforce RLS';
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
