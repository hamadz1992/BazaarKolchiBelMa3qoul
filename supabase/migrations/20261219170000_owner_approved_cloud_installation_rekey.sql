BEGIN;

CREATE TABLE IF NOT EXISTS public.cloud_installation_rekey_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES public.cloud_stores(store_id),
  installation_id uuid NOT NULL,
  owner_source_user_id uuid NOT NULL,
  code_hash text NOT NULL UNIQUE CHECK (code_hash ~ '^[0-9a-f]{64}$'),
  secret_ciphertext text NOT NULL CHECK (secret_ciphertext ~ '^[A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{22}[.][A-Za-z0-9_-]{58}$'),
  requester_ip_hash text NOT NULL CHECK (requester_ip_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  CONSTRAINT cloud_installation_rekey_expiry_check CHECK (expires_at > created_at)
);

CREATE INDEX IF NOT EXISTS cloud_installation_rekey_ip_created_idx
  ON public.cloud_installation_rekey_requests (requester_ip_hash, created_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS cloud_installation_rekey_one_pending_per_installation_idx
  ON public.cloud_installation_rekey_requests (installation_id)
  WHERE used_at IS NULL;

ALTER TABLE public.cloud_installation_rekey_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.cloud_installation_rekey_requests FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.cloud_installation_rekey_requests TO service_role;

CREATE TABLE IF NOT EXISTS public.cloud_installation_rekey_approval_attempts (
  ip_hash text PRIMARY KEY CHECK (ip_hash ~ '^[0-9a-f]{64}
  p_store_id uuid,
  p_installation_id uuid,
  p_owner_source_user_id uuid,
  p_secret_ciphertext text,
  p_code_hash text,
  p_requester_ip_hash text,
  p_expires_at timestamptz
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_count integer;
BEGIN
  IF p_store_id IS NULL OR p_installation_id IS NULL OR p_owner_source_user_id IS NULL
     OR p_secret_ciphertext IS NULL OR p_code_hash IS NULL OR p_requester_ip_hash IS NULL OR p_expires_at IS NULL
     OR p_secret_ciphertext !~ '^[A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{22}[.][A-Za-z0-9_-]{58}$'
     OR p_code_hash !~ '^[0-9a-f]{64}$'
     OR p_requester_ip_hash !~ '^[0-9a-f]{64}$'
     OR p_expires_at <= now()
     OR p_expires_at > now() + interval '10 minutes' THEN
    RETURN 'invalid';
  END IF;

  PERFORM 1
  FROM public.cloud_stores
  WHERE store_id = p_store_id
    AND installation_id = p_installation_id
    AND owner_source_user_id = p_owner_source_user_id
    AND status = 'active'
  FOR UPDATE;
  IF NOT FOUND THEN RETURN 'identity_mismatch'; END IF;

  PERFORM 1
  FROM public.cloud_installation_credentials
  WHERE store_id = p_store_id
    AND installation_id = p_installation_id
    AND revoked_at IS NULL;
  IF NOT FOUND THEN RETURN 'credential_missing'; END IF;

  SELECT count(*) INTO v_count
  FROM public.cloud_installation_rekey_requests
  WHERE requester_ip_hash = p_requester_ip_hash
    AND created_at > now() - interval '1 hour';
  IF v_count >= 5 THEN RETURN 'rate_limited'; END IF;

  DELETE FROM public.cloud_installation_rekey_requests
  WHERE installation_id = p_installation_id AND used_at IS NULL;

  DELETE FROM public.cloud_installation_rekey_requests
  WHERE created_at < now() - interval '1 day';

  INSERT INTO public.cloud_installation_rekey_requests (
    store_id, installation_id, owner_source_user_id,
    code_hash, secret_ciphertext, requester_ip_hash, expires_at
  ) VALUES (
    p_store_id, p_installation_id, p_owner_source_user_id,
    p_code_hash, p_secret_ciphertext, p_requester_ip_hash, p_expires_at
  );

  RETURN 'created';
END;
$$;

CREATE OR REPLACE FUNCTION public.approve_cloud_installation_rekey(
  p_code_hash text,
  p_store_id uuid,
  p_owner_source_user_id uuid,
  p_device_id text,
  p_approver_ip_hash text
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_request public.cloud_installation_rekey_requests%ROWTYPE;
  v_attempt_count integer;
BEGIN
  IF p_approver_ip_hash IS NULL OR p_approver_ip_hash !~ '^[0-9a-f]{64}$'
     OR p_code_hash IS NULL OR p_code_hash !~ '^[0-9a-f]{64}$'
     OR p_store_id IS NULL OR p_owner_source_user_id IS NULL
     OR length(coalesce(p_device_id, '')) NOT BETWEEN 8 AND 120 THEN
    RETURN 'invalid';
  END IF;

  INSERT INTO public.cloud_installation_rekey_approval_attempts AS attempts
    (ip_hash, window_started_at, attempt_count, updated_at)
  VALUES (p_approver_ip_hash, now(), 1, now())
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

  IF v_attempt_count > 10 THEN RETURN 'rate_limited'; END IF;

  SELECT * INTO v_request
  FROM public.cloud_installation_rekey_requests
  WHERE code_hash = p_code_hash
    AND store_id = p_store_id
    AND owner_source_user_id = p_owner_source_user_id
    AND used_at IS NULL
    AND expires_at > now()
  FOR UPDATE;
  IF NOT FOUND THEN RETURN 'invalid_or_expired'; END IF;

  PERFORM 1
  FROM public.cloud_stores
  WHERE store_id = v_request.store_id
    AND installation_id = v_request.installation_id
    AND owner_source_user_id = p_owner_source_user_id
    AND status = 'active'
  FOR UPDATE;
  IF NOT FOUND THEN RETURN 'identity_mismatch'; END IF;

  PERFORM 1
  FROM public.cloud_devices
  WHERE store_id = p_store_id
    AND device_id = p_device_id
    AND source_user_id = p_owner_source_user_id
    AND status = 'approved';
  IF NOT FOUND THEN RETURN 'not_owner_device'; END IF;

  UPDATE public.cloud_installation_credentials
  SET secret_ciphertext = v_request.secret_ciphertext
  WHERE store_id = v_request.store_id
    AND installation_id = v_request.installation_id
    AND revoked_at IS NULL;
  IF NOT FOUND THEN RETURN 'credential_missing'; END IF;

  UPDATE public.cloud_installation_rekey_requests
  SET used_at = now()
  WHERE id = v_request.id AND used_at IS NULL;
  IF NOT FOUND THEN RETURN 'invalid_or_expired'; END IF;

  DELETE FROM public.cloud_installation_rekey_requests
  WHERE installation_id = v_request.installation_id
    AND used_at IS NULL;

  RETURN 'approved';
END;
$$;

REVOKE ALL ON FUNCTION public.create_cloud_installation_rekey_request(uuid, uuid, uuid, text, text, text, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.approve_cloud_installation_rekey(text, uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_cloud_installation_rekey_request(uuid, uuid, uuid, text, text, text, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.approve_cloud_installation_rekey(text, uuid, uuid, text, text) TO service_role;

COMMIT;
),
  window_started_at timestamptz NOT NULL DEFAULT now(),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.cloud_installation_rekey_approval_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.cloud_installation_rekey_approval_attempts FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.cloud_installation_rekey_approval_attempts TO service_role;

CREATE OR REPLACE FUNCTION public.create_cloud_installation_rekey_request(
  p_store_id uuid,
  p_installation_id uuid,
  p_owner_source_user_id uuid,
  p_secret_ciphertext text,
  p_code_hash text,
  p_requester_ip_hash text,
  p_expires_at timestamptz
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_count integer;
BEGIN
  IF p_store_id IS NULL OR p_installation_id IS NULL OR p_owner_source_user_id IS NULL
     OR p_secret_ciphertext IS NULL OR p_code_hash IS NULL OR p_requester_ip_hash IS NULL OR p_expires_at IS NULL
     OR p_secret_ciphertext !~ '^[A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{22}[.][A-Za-z0-9_-]{58}$'
     OR p_code_hash !~ '^[0-9a-f]{64}$'
     OR p_requester_ip_hash !~ '^[0-9a-f]{64}$'
     OR p_expires_at <= now()
     OR p_expires_at > now() + interval '10 minutes' THEN
    RETURN 'invalid';
  END IF;

  PERFORM 1
  FROM public.cloud_stores
  WHERE store_id = p_store_id
    AND installation_id = p_installation_id
    AND owner_source_user_id = p_owner_source_user_id
    AND status = 'active'
  FOR UPDATE;
  IF NOT FOUND THEN RETURN 'identity_mismatch'; END IF;

  PERFORM 1
  FROM public.cloud_installation_credentials
  WHERE store_id = p_store_id
    AND installation_id = p_installation_id
    AND revoked_at IS NULL;
  IF NOT FOUND THEN RETURN 'credential_missing'; END IF;

  SELECT count(*) INTO v_count
  FROM public.cloud_installation_rekey_requests
  WHERE requester_ip_hash = p_requester_ip_hash
    AND created_at > now() - interval '1 hour';
  IF v_count >= 5 THEN RETURN 'rate_limited'; END IF;

  DELETE FROM public.cloud_installation_rekey_requests
  WHERE installation_id = p_installation_id AND used_at IS NULL;

  DELETE FROM public.cloud_installation_rekey_requests
  WHERE created_at < now() - interval '1 day';

  INSERT INTO public.cloud_installation_rekey_requests (
    store_id, installation_id, owner_source_user_id,
    code_hash, secret_ciphertext, requester_ip_hash, expires_at
  ) VALUES (
    p_store_id, p_installation_id, p_owner_source_user_id,
    p_code_hash, p_secret_ciphertext, p_requester_ip_hash, p_expires_at
  );

  RETURN 'created';
END;
$$;

CREATE OR REPLACE FUNCTION public.approve_cloud_installation_rekey(
  p_code_hash text,
  p_store_id uuid,
  p_owner_source_user_id uuid,
  p_device_id text
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_request public.cloud_installation_rekey_requests%ROWTYPE;
BEGIN
  IF p_code_hash !~ '^[0-9a-f]{64}$' OR p_store_id IS NULL
     OR p_owner_source_user_id IS NULL OR length(coalesce(p_device_id, '')) NOT BETWEEN 8 AND 120 THEN
    RETURN 'invalid';
  END IF;

  SELECT * INTO v_request
  FROM public.cloud_installation_rekey_requests
  WHERE code_hash = p_code_hash
    AND store_id = p_store_id
    AND owner_source_user_id = p_owner_source_user_id
    AND used_at IS NULL
    AND expires_at > now()
  FOR UPDATE;
  IF NOT FOUND THEN RETURN 'invalid_or_expired'; END IF;

  PERFORM 1
  FROM public.cloud_stores
  WHERE store_id = v_request.store_id
    AND installation_id = v_request.installation_id
    AND owner_source_user_id = p_owner_source_user_id
    AND status = 'active'
  FOR UPDATE;
  IF NOT FOUND THEN RETURN 'identity_mismatch'; END IF;

  PERFORM 1
  FROM public.cloud_devices
  WHERE store_id = p_store_id
    AND device_id = p_device_id
    AND source_user_id = p_owner_source_user_id
    AND status = 'approved';
  IF NOT FOUND THEN RETURN 'not_owner_device'; END IF;

  UPDATE public.cloud_installation_credentials
  SET secret_ciphertext = v_request.secret_ciphertext
  WHERE store_id = v_request.store_id
    AND installation_id = v_request.installation_id
    AND revoked_at IS NULL;
  IF NOT FOUND THEN RETURN 'credential_missing'; END IF;

  UPDATE public.cloud_installation_rekey_requests
  SET used_at = now()
  WHERE id = v_request.id AND used_at IS NULL;
  IF NOT FOUND THEN RETURN 'invalid_or_expired'; END IF;

  DELETE FROM public.cloud_installation_rekey_requests
  WHERE installation_id = v_request.installation_id
    AND used_at IS NULL;

  RETURN 'approved';
END;
$$;

REVOKE ALL ON FUNCTION public.create_cloud_installation_rekey_request(uuid, uuid, uuid, text, text, text, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.approve_cloud_installation_rekey(text, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_cloud_installation_rekey_request(uuid, uuid, uuid, text, text, text, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.approve_cloud_installation_rekey(text, uuid, uuid, text) TO service_role;

COMMIT;
 THEN RETURN 'invalid'; END IF;

  INSERT INTO public.cloud_installation_rekey_approval_attempts AS attempts
    (ip_hash, window_started_at, attempt_count, updated_at)
  VALUES (p_approver_ip_hash, now(), 1, now())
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

  IF v_attempt_count > 10 THEN RETURN 'rate_limited'; END IF;

  IF p_code_hash IS NULL OR p_code_hash !~ '^[0-9a-f]{64}$' OR p_store_id IS NULL
     OR p_owner_source_user_id IS NULL OR length(coalesce(p_device_id, '')) NOT BETWEEN 8 AND 120 THEN
    RETURN 'invalid';
  END IF;

  SELECT * INTO v_request
  FROM public.cloud_installation_rekey_requests
  WHERE code_hash = p_code_hash
    AND store_id = p_store_id
    AND owner_source_user_id = p_owner_source_user_id
    AND used_at IS NULL
    AND expires_at > now()
  FOR UPDATE;
  IF NOT FOUND THEN RETURN 'invalid_or_expired'; END IF;

  PERFORM 1
  FROM public.cloud_stores
  WHERE store_id = v_request.store_id
    AND installation_id = v_request.installation_id
    AND owner_source_user_id = p_owner_source_user_id
    AND status = 'active'
  FOR UPDATE;
  IF NOT FOUND THEN RETURN 'identity_mismatch'; END IF;

  PERFORM 1
  FROM public.cloud_devices
  WHERE store_id = p_store_id
    AND device_id = p_device_id
    AND source_user_id = p_owner_source_user_id
    AND status = 'approved';
  IF NOT FOUND THEN RETURN 'not_owner_device'; END IF;

  UPDATE public.cloud_installation_credentials
  SET secret_ciphertext = v_request.secret_ciphertext
  WHERE store_id = v_request.store_id
    AND installation_id = v_request.installation_id
    AND revoked_at IS NULL;
  IF NOT FOUND THEN RETURN 'credential_missing'; END IF;

  UPDATE public.cloud_installation_rekey_requests
  SET used_at = now()
  WHERE id = v_request.id AND used_at IS NULL;
  IF NOT FOUND THEN RETURN 'invalid_or_expired'; END IF;

  DELETE FROM public.cloud_installation_rekey_requests
  WHERE installation_id = v_request.installation_id
    AND used_at IS NULL;

  RETURN 'approved';
END;
$$;

REVOKE ALL ON FUNCTION public.create_cloud_installation_rekey_request(uuid, uuid, uuid, text, text, text, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.approve_cloud_installation_rekey(text, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_cloud_installation_rekey_request(uuid, uuid, uuid, text, text, text, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.approve_cloud_installation_rekey(text, uuid, uuid, text) TO service_role;

COMMIT;
),
  window_started_at timestamptz NOT NULL DEFAULT now(),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.cloud_installation_rekey_approval_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.cloud_installation_rekey_approval_attempts FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.cloud_installation_rekey_approval_attempts TO service_role;

CREATE OR REPLACE FUNCTION public.create_cloud_installation_rekey_request(
  p_store_id uuid,
  p_installation_id uuid,
  p_owner_source_user_id uuid,
  p_secret_ciphertext text,
  p_code_hash text,
  p_requester_ip_hash text,
  p_expires_at timestamptz
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_count integer;
BEGIN
  IF p_store_id IS NULL OR p_installation_id IS NULL OR p_owner_source_user_id IS NULL
     OR p_secret_ciphertext IS NULL OR p_code_hash IS NULL OR p_requester_ip_hash IS NULL OR p_expires_at IS NULL
     OR p_secret_ciphertext !~ '^[A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{22}[.][A-Za-z0-9_-]{58}$'
     OR p_code_hash !~ '^[0-9a-f]{64}$'
     OR p_requester_ip_hash !~ '^[0-9a-f]{64}$'
     OR p_expires_at <= now()
     OR p_expires_at > now() + interval '10 minutes' THEN
    RETURN 'invalid';
  END IF;

  PERFORM 1
  FROM public.cloud_stores
  WHERE store_id = p_store_id
    AND installation_id = p_installation_id
    AND owner_source_user_id = p_owner_source_user_id
    AND status = 'active'
  FOR UPDATE;
  IF NOT FOUND THEN RETURN 'identity_mismatch'; END IF;

  PERFORM 1
  FROM public.cloud_installation_credentials
  WHERE store_id = p_store_id
    AND installation_id = p_installation_id
    AND revoked_at IS NULL;
  IF NOT FOUND THEN RETURN 'credential_missing'; END IF;

  SELECT count(*) INTO v_count
  FROM public.cloud_installation_rekey_requests
  WHERE requester_ip_hash = p_requester_ip_hash
    AND created_at > now() - interval '1 hour';
  IF v_count >= 5 THEN RETURN 'rate_limited'; END IF;

  DELETE FROM public.cloud_installation_rekey_requests
  WHERE installation_id = p_installation_id AND used_at IS NULL;

  DELETE FROM public.cloud_installation_rekey_requests
  WHERE created_at < now() - interval '1 day';

  INSERT INTO public.cloud_installation_rekey_requests (
    store_id, installation_id, owner_source_user_id,
    code_hash, secret_ciphertext, requester_ip_hash, expires_at
  ) VALUES (
    p_store_id, p_installation_id, p_owner_source_user_id,
    p_code_hash, p_secret_ciphertext, p_requester_ip_hash, p_expires_at
  );

  RETURN 'created';
END;
$$;

CREATE OR REPLACE FUNCTION public.approve_cloud_installation_rekey(
  p_code_hash text,
  p_store_id uuid,
  p_owner_source_user_id uuid,
  p_device_id text
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_request public.cloud_installation_rekey_requests%ROWTYPE;
BEGIN
  IF p_code_hash !~ '^[0-9a-f]{64}$' OR p_store_id IS NULL
     OR p_owner_source_user_id IS NULL OR length(coalesce(p_device_id, '')) NOT BETWEEN 8 AND 120 THEN
    RETURN 'invalid';
  END IF;

  SELECT * INTO v_request
  FROM public.cloud_installation_rekey_requests
  WHERE code_hash = p_code_hash
    AND store_id = p_store_id
    AND owner_source_user_id = p_owner_source_user_id
    AND used_at IS NULL
    AND expires_at > now()
  FOR UPDATE;
  IF NOT FOUND THEN RETURN 'invalid_or_expired'; END IF;

  PERFORM 1
  FROM public.cloud_stores
  WHERE store_id = v_request.store_id
    AND installation_id = v_request.installation_id
    AND owner_source_user_id = p_owner_source_user_id
    AND status = 'active'
  FOR UPDATE;
  IF NOT FOUND THEN RETURN 'identity_mismatch'; END IF;

  PERFORM 1
  FROM public.cloud_devices
  WHERE store_id = p_store_id
    AND device_id = p_device_id
    AND source_user_id = p_owner_source_user_id
    AND status = 'approved';
  IF NOT FOUND THEN RETURN 'not_owner_device'; END IF;

  UPDATE public.cloud_installation_credentials
  SET secret_ciphertext = v_request.secret_ciphertext
  WHERE store_id = v_request.store_id
    AND installation_id = v_request.installation_id
    AND revoked_at IS NULL;
  IF NOT FOUND THEN RETURN 'credential_missing'; END IF;

  UPDATE public.cloud_installation_rekey_requests
  SET used_at = now()
  WHERE id = v_request.id AND used_at IS NULL;
  IF NOT FOUND THEN RETURN 'invalid_or_expired'; END IF;

  DELETE FROM public.cloud_installation_rekey_requests
  WHERE installation_id = v_request.installation_id
    AND used_at IS NULL;

  RETURN 'approved';
END;
$$;

REVOKE ALL ON FUNCTION public.create_cloud_installation_rekey_request(uuid, uuid, uuid, text, text, text, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.approve_cloud_installation_rekey(text, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_cloud_installation_rekey_request(uuid, uuid, uuid, text, text, text, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.approve_cloud_installation_rekey(text, uuid, uuid, text) TO service_role;

COMMIT;
