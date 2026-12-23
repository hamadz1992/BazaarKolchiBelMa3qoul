-- Store display names are labels, not globally unique identities.
-- Installation IDs and store UUIDs remain unique; no existing store rows are changed.
DROP INDEX IF EXISTS public.cloud_stores_store_key_unique;

CREATE OR REPLACE FUNCTION public.enroll_cloud_installation(
  p_store_id uuid,
  p_store_key text,
  p_display_name text,
  p_installation_id uuid,
  p_owner_source_user_id uuid,
  p_secret_ciphertext text,
  p_ip_hash text
)
RETURNS TABLE(out_store_id uuid, out_display_name text, out_status text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_attempt_count integer;
BEGIN
  IF p_store_id IS NULL
     OR p_installation_id IS NULL
     OR p_owner_source_user_id IS NULL
     OR p_store_key IS NULL
     OR length(p_store_key) NOT BETWEEN 2 AND 160
     OR p_display_name IS NULL
     OR length(btrim(p_display_name)) NOT BETWEEN 2 AND 160
     OR p_secret_ciphertext !~ '^[A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{22}[.][A-Za-z0-9_-]{58}$'
     OR p_ip_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'INVALID_ENROLLMENT_INPUT';
  END IF;

  INSERT INTO public.cloud_install_enrollment_attempts AS attempts
    (ip_hash, window_started_at, attempt_count, updated_at)
  VALUES (p_ip_hash, now(), 1, now())
  ON CONFLICT (ip_hash) DO UPDATE
  SET attempt_count = CASE
        WHEN attempts.window_started_at <= now() - interval '1 hour' THEN 1
        ELSE attempts.attempt_count + 1
      END,
      window_started_at = CASE
        WHEN attempts.window_started_at <= now() - interval '1 hour' THEN now()
        ELSE attempts.window_started_at
      END,
      updated_at = now()
  RETURNING attempt_count INTO v_attempt_count;

  DELETE FROM public.cloud_install_enrollment_attempts
  WHERE window_started_at < now() - interval '2 days';

  IF v_attempt_count > 8 THEN
    RETURN QUERY SELECT NULL::uuid, NULL::text, 'rate_limited'::text;
    RETURN;
  END IF;

  IF EXISTS (SELECT 1 FROM public.cloud_stores s WHERE s.installation_id = p_installation_id) THEN
    RETURN QUERY SELECT NULL::uuid, NULL::text, 'conflict'::text;
    RETURN;
  END IF;

  INSERT INTO public.cloud_stores (
    store_id, store_key, display_name, installation_id,
    owner_source_user_id, status, created_at, updated_at, registered_at
  ) VALUES (
    p_store_id, p_store_key, p_display_name, p_installation_id,
    p_owner_source_user_id, 'active', now(), now(), now()
  );

  INSERT INTO public.cloud_installation_credentials (
    installation_id, store_id, secret_ciphertext
  ) VALUES (
    p_installation_id, p_store_id, p_secret_ciphertext
  );

  INSERT INTO public.cloud_store_sync_state(store_id, last_applied_sequence, updated_at)
  VALUES (p_store_id, 0, now())
  ON CONFLICT (store_id) DO NOTHING;

  RETURN QUERY SELECT p_store_id, p_display_name, 'created'::text;
END;
$function$;
