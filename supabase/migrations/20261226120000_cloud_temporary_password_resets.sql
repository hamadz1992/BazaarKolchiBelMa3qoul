BEGIN;

ALTER TABLE public.cloud_stores
  ADD COLUMN IF NOT EXISTS password_reset_public_key text,
  ADD COLUMN IF NOT EXISTS password_reset_key_fingerprint text,
  ADD COLUMN IF NOT EXISTS password_reset_key_updated_at timestamptz;

CREATE TABLE IF NOT EXISTS public.cloud_password_reset_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES public.cloud_stores(store_id) ON DELETE CASCADE,
  source_user_id uuid NOT NULL,
  encrypted_password text NOT NULL,
  key_fingerprint text NOT NULL,
  created_by text NOT NULL,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','processing','completed','failed','expired')),
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  completed_at timestamptz,
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '30 minutes'),
  processed_installation_id uuid,
  error_code text,
  CONSTRAINT cloud_password_reset_expiry_check CHECK (expires_at > created_at),
  CONSTRAINT cloud_password_reset_ciphertext_size CHECK (octet_length(encrypted_password) <= 4096)
);

CREATE INDEX IF NOT EXISTS cloud_password_reset_pending_idx
  ON public.cloud_password_reset_requests(store_id,status,created_at)
  WHERE status IN ('pending','processing');

CREATE UNIQUE INDEX IF NOT EXISTS cloud_password_reset_one_active_idx
  ON public.cloud_password_reset_requests(store_id,source_user_id)
  WHERE status IN ('pending','processing');

ALTER TABLE public.cloud_password_reset_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.cloud_password_reset_requests FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.cloud_password_reset_requests TO service_role;

CREATE OR REPLACE FUNCTION public.claim_cloud_password_reset_requests(
  p_store_id uuid,
  p_installation_id uuid,
  p_key_fingerprint text,
  p_limit integer DEFAULT 3
)
RETURNS TABLE(id uuid, source_user_id uuid, encrypted_password text, key_fingerprint text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_store_id IS NULL OR p_installation_id IS NULL OR
     p_key_fingerprint IS NULL OR length(p_key_fingerprint) <> 64 THEN
    RAISE EXCEPTION 'INVALID_PASSWORD_RESET_CLAIM';
  END IF;

  PERFORM 1 FROM public.cloud_stores
  WHERE store_id = p_store_id
    AND installation_id = p_installation_id
    AND status = 'active'
    AND password_reset_key_fingerprint = p_key_fingerprint
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PASSWORD_RESET_INSTALLATION_MISMATCH'; END IF;

  RETURN QUERY
  WITH selected AS (
    SELECT request.id
    FROM public.cloud_password_reset_requests AS request
    WHERE request.store_id = p_store_id
      AND request.key_fingerprint = p_key_fingerprint
      AND request.expires_at > now()
      AND (
        request.status = 'pending'
        OR (request.status = 'processing' AND request.started_at < now() - interval '10 minutes')
      )
    ORDER BY request.created_at
    LIMIT LEAST(GREATEST(COALESCE(p_limit, 3), 1), 5)
    FOR UPDATE SKIP LOCKED
  )
  UPDATE public.cloud_password_reset_requests AS request
  SET status = 'processing',
      started_at = now(),
      processed_installation_id = p_installation_id
  FROM selected
  WHERE request.id = selected.id
  RETURNING request.id, request.source_user_id, request.encrypted_password, request.key_fingerprint;
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_cloud_password_reset_request(
  p_request_id uuid,
  p_store_id uuid,
  p_installation_id uuid,
  p_key_fingerprint text,
  p_status text,
  p_error_code text DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_request_id IS NULL OR p_store_id IS NULL OR p_installation_id IS NULL OR
     p_key_fingerprint IS NULL OR p_status NOT IN ('completed','failed') OR
     (p_error_code IS NOT NULL AND length(p_error_code) > 80) THEN
    RETURN false;
  END IF;

  PERFORM 1 FROM public.cloud_stores
  WHERE store_id = p_store_id
    AND installation_id = p_installation_id
    AND status = 'active'
    AND password_reset_key_fingerprint = p_key_fingerprint;
  IF NOT FOUND THEN RETURN false; END IF;

  UPDATE public.cloud_password_reset_requests
  SET status = p_status,
      encrypted_password = '',
      error_code = CASE WHEN p_status = 'failed' THEN p_error_code ELSE NULL END,
      completed_at = now()
  WHERE id = p_request_id
    AND store_id = p_store_id
    AND status = 'processing'
    AND processed_installation_id = p_installation_id
    AND key_fingerprint = p_key_fingerprint
    AND expires_at > now();

  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_cloud_password_reset_requests(uuid,uuid,text,integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.complete_cloud_password_reset_request(uuid,uuid,uuid,text,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_cloud_password_reset_requests(uuid,uuid,text,integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_cloud_password_reset_request(uuid,uuid,uuid,text,text,text) TO service_role;

COMMIT;
