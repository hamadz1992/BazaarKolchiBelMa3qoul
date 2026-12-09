-- Run after applying 20261209000200_app_mirror_foundation.sql in staging.
-- Plain PostgreSQL assertions; intentionally fails fast if a client grant or
-- RLS setting is weaker than the mirror's default-deny contract.
DO $$
DECLARE
  v_rls BOOLEAN;
  v_force_rls BOOLEAN;
  v_policy_count BIGINT;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'app') THEN
    RAISE EXCEPTION 'app schema is missing';
  END IF;

  IF has_schema_privilege('anon', 'app', 'USAGE')
     OR has_schema_privilege('authenticated', 'app', 'USAGE') THEN
    RAISE EXCEPTION 'Client role has USAGE on app schema';
  END IF;

  IF has_table_privilege('anon', 'app.mirror_bootstrap_runs', 'SELECT')
     OR has_table_privilege('anon', 'app.mirror_bootstrap_runs', 'INSERT')
     OR has_table_privilege('authenticated', 'app.mirror_bootstrap_runs', 'SELECT')
     OR has_table_privilege('authenticated', 'app.mirror_bootstrap_runs', 'INSERT') THEN
    RAISE EXCEPTION 'Client role has direct access to mirror bootstrap metadata';
  END IF;

  SELECT c.relrowsecurity, c.relforcerowsecurity
    INTO v_rls, v_force_rls
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'app' AND c.relname = 'mirror_bootstrap_runs';

  IF NOT COALESCE(v_rls, FALSE) OR NOT COALESCE(v_force_rls, FALSE) THEN
    RAISE EXCEPTION 'RLS and FORCE RLS must both be enabled';
  END IF;

  SELECT COUNT(*) INTO v_policy_count
  FROM pg_policies
  WHERE schemaname = 'app' AND tablename = 'mirror_bootstrap_runs';

  IF v_policy_count <> 0 THEN
    RAISE EXCEPTION 'Unexpected policy found; this foundation must remain default-deny';
  END IF;

  IF NOT has_schema_privilege('service_role', 'app', 'USAGE')
     OR NOT has_table_privilege('service_role', 'app.mirror_bootstrap_runs', 'SELECT')
     OR NOT has_table_privilege('service_role', 'app.mirror_bootstrap_runs', 'INSERT')
     OR NOT has_table_privilege('service_role', 'app.mirror_bootstrap_runs', 'UPDATE') THEN
    RAISE EXCEPTION 'service_role is missing required server-side metadata privileges';
  END IF;
END
$$;

SELECT 'PASS: app mirror namespace is default-deny and RLS-enforced' AS result;
