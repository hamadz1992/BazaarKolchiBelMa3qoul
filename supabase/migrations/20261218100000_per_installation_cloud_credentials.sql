-- Per-installation credentials for Windows cloud sync.
-- This migration is prepared for review; it is not applied to production here.

BEGIN;

CREATE TABLE IF NOT EXISTS public.cloud_installation_credentials (
  installation_id uuid PRIMARY KEY,
  store_id uuid NOT NULL UNIQUE
    REFERENCES public.cloud_stores(store_id) ON DELETE CASCADE,
  secret_ciphertext text NOT NULL
    CHECK (secret_ciphertext ~ '^[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+,
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz
);

CREATE INDEX IF NOT EXISTS cloud_installation_credentials_store_idx
  ON public.cloud_installation_credentials(store_id);

ALTER TABLE public.cloud_installation_credentials ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.cloud_installation_credentials FROM anon, authenticated;
GRANT ALL ON TABLE public.cloud_installation_credentials TO service_role;

CREATE TABLE IF NOT EXISTS public.cloud_install_enrollment_attempts (
  ip_hash text PRIMARY KEY CHECK (ip_hash ~ '^[0-9a-f]{64}$'),
  window_started_at timestamptz NOT NULL DEFAULT now(),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.cloud_install_enrollment_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.cloud_install_enrollment_attempts FROM anon, authenticated;
GRANT ALL ON TABLE public.cloud_install_enrollment_attempts TO service_role;

DROP FUNCTION IF EXISTS public.enroll_cloud_installation(uuid, text, text, uuid, uuid, text, text);

CREATE FUNCTION public.enroll_cloud_installation(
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
SET search_path = public
AS $$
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
     OR p_secret_ciphertext !~ '^[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+
     OR p_ip_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'INVALID_ENROLLMENT_INPUT';
  END IF;

  INSERT INTO public.cloud_install_enrollment_attempts AS attempts
    (ip_hash, window_started_at, attempt_count, updated_at)
  VALUES (p_ip_hash, now(), 1, now())
  ON CONFLICT (ip_hash) DO UPDATE
  SET attempt_count = CASE
        WHEN attempts.window_started_at <= now() - interval '1 hour'
          THEN 1
        ELSE attempts.attempt_count + 1
      END,
      window_started_at = CASE
        WHEN attempts.window_started_at <= now() - interval '1 hour'
          THEN now()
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

  IF EXISTS (
    SELECT 1 FROM public.cloud_stores s
    WHERE s.store_key = p_store_key OR s.installation_id = p_installation_id
  ) THEN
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
$$;

REVOKE ALL ON FUNCTION public.enroll_cloud_installation(uuid, text, text, uuid, uuid, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enroll_cloud_installation(uuid, text, text, uuid, uuid, text, text)
  TO service_role;

COMMIT;
),
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz
);

CREATE INDEX IF NOT EXISTS cloud_installation_credentials_store_idx
  ON public.cloud_installation_credentials(store_id);

ALTER TABLE public.cloud_installation_credentials ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.cloud_installation_credentials FROM anon, authenticated;
GRANT ALL ON TABLE public.cloud_installation_credentials TO service_role;

CREATE TABLE IF NOT EXISTS public.cloud_install_enrollment_attempts (
  ip_hash text PRIMARY KEY CHECK (ip_hash ~ '^[0-9a-f]{64}$'),
  window_started_at timestamptz NOT NULL DEFAULT now(),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.cloud_install_enrollment_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.cloud_install_enrollment_attempts FROM anon, authenticated;
GRANT ALL ON TABLE public.cloud_install_enrollment_attempts TO service_role;

DROP FUNCTION IF EXISTS public.enroll_cloud_installation(uuid, text, text, uuid, uuid, text, text);

CREATE FUNCTION public.enroll_cloud_installation(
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
SET search_path = public
AS $$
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
     OR p_secret_ciphertext !~ '^[0-9a-f]{64}$'
     OR p_ip_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'INVALID_ENROLLMENT_INPUT';
  END IF;

  INSERT INTO public.cloud_install_enrollment_attempts AS attempts
    (ip_hash, window_started_at, attempt_count, updated_at)
  VALUES (p_ip_hash, now(), 1, now())
  ON CONFLICT (ip_hash) DO UPDATE
  SET attempt_count = CASE
        WHEN attempts.window_started_at <= now() - interval '1 hour'
          THEN 1
        ELSE attempts.attempt_count + 1
      END,
      window_started_at = CASE
        WHEN attempts.window_started_at <= now() - interval '1 hour'
          THEN now()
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

  IF EXISTS (
    SELECT 1 FROM public.cloud_stores s
    WHERE s.store_key = p_store_key OR s.installation_id = p_installation_id
  ) THEN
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
$$;

REVOKE ALL ON FUNCTION public.enroll_cloud_installation(uuid, text, text, uuid, uuid, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enroll_cloud_installation(uuid, text, text, uuid, uuid, text, text)
  TO service_role;

COMMIT;

     OR p_ip_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'INVALID_ENROLLMENT_INPUT';
  END IF;

  INSERT INTO public.cloud_install_enrollment_attempts AS attempts
    (ip_hash, window_started_at, attempt_count, updated_at)
  VALUES (p_ip_hash, now(), 1, now())
  ON CONFLICT (ip_hash) DO UPDATE
  SET attempt_count = CASE
        WHEN attempts.window_started_at <= now() - interval '1 hour'
          THEN 1
        ELSE attempts.attempt_count + 1
      END,
      window_started_at = CASE
        WHEN attempts.window_started_at <= now() - interval '1 hour'
          THEN now()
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

  IF EXISTS (
    SELECT 1 FROM public.cloud_stores s
    WHERE s.store_key = p_store_key OR s.installation_id = p_installation_id
  ) THEN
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
$$;

REVOKE ALL ON FUNCTION public.enroll_cloud_installation(uuid, text, text, uuid, uuid, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enroll_cloud_installation(uuid, text, text, uuid, uuid, text, text)
  TO service_role;

COMMIT;
),
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz
);

CREATE INDEX IF NOT EXISTS cloud_installation_credentials_store_idx
  ON public.cloud_installation_credentials(store_id);

ALTER TABLE public.cloud_installation_credentials ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.cloud_installation_credentials FROM anon, authenticated;
GRANT ALL ON TABLE public.cloud_installation_credentials TO service_role;

CREATE TABLE IF NOT EXISTS public.cloud_install_enrollment_attempts (
  ip_hash text PRIMARY KEY CHECK (ip_hash ~ '^[0-9a-f]{64}$'),
  window_started_at timestamptz NOT NULL DEFAULT now(),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.cloud_install_enrollment_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.cloud_install_enrollment_attempts FROM anon, authenticated;
GRANT ALL ON TABLE public.cloud_install_enrollment_attempts TO service_role;

DROP FUNCTION IF EXISTS public.enroll_cloud_installation(uuid, text, text, uuid, uuid, text, text);

CREATE FUNCTION public.enroll_cloud_installation(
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
SET search_path = public
AS $$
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
     OR p_secret_ciphertext !~ '^[0-9a-f]{64}$'
     OR p_ip_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'INVALID_ENROLLMENT_INPUT';
  END IF;

  INSERT INTO public.cloud_install_enrollment_attempts AS attempts
    (ip_hash, window_started_at, attempt_count, updated_at)
  VALUES (p_ip_hash, now(), 1, now())
  ON CONFLICT (ip_hash) DO UPDATE
  SET attempt_count = CASE
        WHEN attempts.window_started_at <= now() - interval '1 hour'
          THEN 1
        ELSE attempts.attempt_count + 1
      END,
      window_started_at = CASE
        WHEN attempts.window_started_at <= now() - interval '1 hour'
          THEN now()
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

  IF EXISTS (
    SELECT 1 FROM public.cloud_stores s
    WHERE s.store_key = p_store_key OR s.installation_id = p_installation_id
  ) THEN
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
$$;

REVOKE ALL ON FUNCTION public.enroll_cloud_installation(uuid, text, text, uuid, uuid, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enroll_cloud_installation(uuid, text, text, uuid, uuid, text, text)
  TO service_role;

COMMIT;
