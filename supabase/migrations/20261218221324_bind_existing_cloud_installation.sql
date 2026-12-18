-- Atomically bind a known legacy store to a new per-installation credential.
-- The caller must already possess the exact store UUID from its local identity record.
BEGIN;

CREATE OR REPLACE FUNCTION public.bind_existing_cloud_installation(
  p_store_id uuid,
  p_store_key text,
  p_installation_id uuid,
  p_owner_source_user_id uuid,
  p_secret_ciphertext text,
  p_ip_hash text
)
RETURNS TABLE(out_store_id uuid, out_display_name text, out_status text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_attempt_count integer;
  v_store record;
  v_credential record;
BEGIN
  IF p_store_id IS NULL
     OR p_installation_id IS NULL
     OR p_owner_source_user_id IS NULL
     OR p_store_key IS NULL
     OR length(p_store_key) NOT BETWEEN 2 AND 160
     OR p_secret_ciphertext IS NULL
     OR p_secret_ciphertext !~ '^[A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{22}[.][A-Za-z0-9_-]{58}$'
     OR p_ip_hash IS NULL
     OR p_ip_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'INVALID_EXISTING_STORE_BIND_INPUT';
  END IF;

  INSERT INTO public.cloud_install_enrollment_attempts AS attempts
    (ip_hash, window_started_at, attempt_count, updated_at)
  VALUES (p_ip_hash, pg_catalog.now(), 1, pg_catalog.now())
  ON CONFLICT (ip_hash) DO UPDATE
  SET attempt_count = CASE
        WHEN attempts.window_started_at <= pg_catalog.now() - interval '1 hour' THEN 1
        ELSE attempts.attempt_count + 1
      END,
      window_started_at = CASE
        WHEN attempts.window_started_at <= pg_catalog.now() - interval '1 hour' THEN pg_catalog.now()
        ELSE attempts.window_started_at
      END,
      updated_at = pg_catalog.now()
  RETURNING attempt_count INTO v_attempt_count;

  DELETE FROM public.cloud_install_enrollment_attempts
  WHERE window_started_at < pg_catalog.now() - interval '2 days';

  IF v_attempt_count > 8 THEN
    RETURN QUERY SELECT NULL::uuid, NULL::text, 'rate_limited'::text;
    RETURN;
  END IF;

  SELECT s.store_id, s.store_key, s.display_name, s.installation_id,
         s.owner_source_user_id, s.status
    INTO v_store
  FROM public.cloud_stores AS s
  WHERE s.store_id = p_store_id
  FOR UPDATE;

  IF NOT FOUND
     OR v_store.store_key <> p_store_key
     OR v_store.owner_source_user_id IS DISTINCT FROM p_owner_source_user_id
     OR v_store.status <> 'active'
     OR (v_store.installation_id IS NOT NULL AND v_store.installation_id <> p_installation_id)
     OR EXISTS (
       SELECT 1 FROM public.cloud_stores AS other_store
       WHERE other_store.installation_id = p_installation_id
         AND other_store.store_id <> p_store_id
     ) THEN
    RETURN QUERY SELECT NULL::uuid, NULL::text, 'conflict'::text;
    RETURN;
  END IF;

  SELECT c.installation_id, c.store_id, c.revoked_at
    INTO v_credential
  FROM public.cloud_installation_credentials AS c
  WHERE c.installation_id = p_installation_id
     OR c.store_id = p_store_id
  LIMIT 1
  FOR UPDATE;

  IF FOUND THEN
    IF v_credential.installation_id <> p_installation_id
       OR v_credential.store_id <> p_store_id
       OR v_credential.revoked_at IS NOT NULL THEN
      RETURN QUERY SELECT NULL::uuid, NULL::text, 'conflict'::text;
      RETURN;
    END IF;

    UPDATE public.cloud_stores
       SET installation_id = p_installation_id,
           updated_at = pg_catalog.now()
     WHERE store_id = p_store_id
       AND (installation_id IS NULL OR installation_id = p_installation_id);

    RETURN QUERY SELECT p_store_id, v_store.display_name, 'linked'::text;
    RETURN;
  END IF;

  UPDATE public.cloud_stores
     SET installation_id = p_installation_id,
         updated_at = pg_catalog.now()
   WHERE store_id = p_store_id
     AND (installation_id IS NULL OR installation_id = p_installation_id);

  IF NOT FOUND THEN
    RETURN QUERY SELECT NULL::uuid, NULL::text, 'conflict'::text;
    RETURN;
  END IF;

  INSERT INTO public.cloud_installation_credentials (
    installation_id, store_id, secret_ciphertext
  ) VALUES (
    p_installation_id, p_store_id, p_secret_ciphertext
  );

  RETURN QUERY SELECT p_store_id, v_store.display_name, 'linked'::text;
END;
$$;

REVOKE ALL ON FUNCTION public.bind_existing_cloud_installation(uuid, text, uuid, uuid, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bind_existing_cloud_installation(uuid, text, uuid, uuid, text, text)
  TO service_role;

COMMIT;
