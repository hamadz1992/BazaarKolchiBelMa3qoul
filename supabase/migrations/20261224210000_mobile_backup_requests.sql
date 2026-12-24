BEGIN;

CREATE TABLE IF NOT EXISTS public.cloud_mobile_backup_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES public.cloud_stores(store_id) ON DELETE CASCADE,
  device_id varchar(120) NOT NULL,
  requested_by uuid NOT NULL,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','processing','completed','failed')),
  result jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(result) = 'object'),
  error_message varchar(400),
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  completed_at timestamptz,
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '24 hours'),
  processed_installation_id uuid,
  CONSTRAINT cloud_mobile_backup_requests_expiry_check CHECK (expires_at > created_at)
);

CREATE INDEX IF NOT EXISTS cloud_mobile_backup_requests_pending_idx
  ON public.cloud_mobile_backup_requests (store_id, status, created_at)
  WHERE status IN ('pending','processing');
CREATE INDEX IF NOT EXISTS cloud_mobile_backup_requests_device_idx
  ON public.cloud_mobile_backup_requests (store_id, device_id, requested_by, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS cloud_mobile_backup_requests_one_active_idx
  ON public.cloud_mobile_backup_requests (store_id, device_id, requested_by)
  WHERE status IN ('pending','processing');

ALTER TABLE public.cloud_mobile_backup_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.cloud_mobile_backup_requests FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.cloud_mobile_backup_requests TO service_role;

CREATE OR REPLACE FUNCTION public.claim_cloud_mobile_backup_requests(
  p_store_id uuid,
  p_installation_id uuid,
  p_limit integer DEFAULT 3
)
RETURNS TABLE(id uuid, device_id varchar, requested_by uuid, created_at timestamptz)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_store_id IS NULL OR p_installation_id IS NULL THEN
    RAISE EXCEPTION 'INVALID_BACKUP_REQUEST_CLAIM';
  END IF;

  PERFORM 1 FROM public.cloud_stores
  WHERE store_id = p_store_id
    AND installation_id = p_installation_id
    AND status = 'active'
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'BACKUP_INSTALLATION_MISMATCH'; END IF;

  RETURN QUERY
  WITH selected AS (
    SELECT request.id
    FROM public.cloud_mobile_backup_requests AS request
    WHERE request.store_id = p_store_id
      AND request.expires_at > now()
      AND (
        request.status = 'pending'
        OR (request.status = 'processing' AND request.started_at < now() - interval '60 minutes')
      )
    ORDER BY request.created_at
    LIMIT LEAST(GREATEST(COALESCE(p_limit, 3), 1), 10)
    FOR UPDATE SKIP LOCKED
  )
  UPDATE public.cloud_mobile_backup_requests AS request
  SET status = 'processing',
      started_at = now(),
      processed_installation_id = p_installation_id,
      error_message = NULL
  FROM selected
  WHERE request.id = selected.id
  RETURNING request.id, request.device_id, request.requested_by, request.created_at;
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_cloud_mobile_backup_request(
  p_request_id uuid,
  p_store_id uuid,
  p_installation_id uuid,
  p_status text,
  p_result jsonb DEFAULT '{}'::jsonb,
  p_error_message text DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_request_id IS NULL OR p_store_id IS NULL OR p_installation_id IS NULL
     OR p_status IS NULL OR p_status NOT IN ('completed','failed')
     OR p_result IS NULL OR jsonb_typeof(p_result) <> 'object'
     OR octet_length(p_result::text) > 8192
     OR length(coalesce(p_error_message,'')) > 400 THEN
    RETURN false;
  END IF;

  PERFORM 1 FROM public.cloud_stores
  WHERE store_id = p_store_id
    AND installation_id = p_installation_id
    AND status = 'active';
  IF NOT FOUND THEN RETURN false; END IF;

  UPDATE public.cloud_mobile_backup_requests
  SET status = p_status,
      result = CASE WHEN p_status = 'completed' THEN p_result ELSE '{}'::jsonb END,
      error_message = CASE WHEN p_status = 'failed' THEN p_error_message ELSE NULL END,
      completed_at = now()
  WHERE id = p_request_id
    AND store_id = p_store_id
    AND status = 'processing'
    AND processed_installation_id = p_installation_id
    AND expires_at > now();

  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_cloud_mobile_backup_requests(uuid, uuid, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.complete_cloud_mobile_backup_request(uuid, uuid, uuid, text, jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_cloud_mobile_backup_requests(uuid, uuid, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_cloud_mobile_backup_request(uuid, uuid, uuid, text, jsonb, text) TO service_role;

COMMIT;
