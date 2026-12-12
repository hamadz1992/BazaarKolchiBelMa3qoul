-- Keep tenant-key normalization independent of caller-controlled schemas.
ALTER FUNCTION public.normalize_cloud_store_key(text)
  SET search_path = pg_catalog;

-- This event-trigger helper is not an application RPC. Its privileges are not
-- required by the event-trigger mechanism and must not be exposed through PostgREST.
REVOKE ALL ON FUNCTION public.rls_auto_enable()
  FROM PUBLIC, anon, authenticated;
