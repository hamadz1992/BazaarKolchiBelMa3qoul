-- Fix PL/pgSQL output-column ambiguity in the atomic mobile snapshot commit.
-- The RETURNS TABLE output column snapshot_version conflicts with the
-- unqualified cloud_store_snapshots.snapshot_version reference.
CREATE OR REPLACE FUNCTION public.commit_mobile_bootstrap_snapshot(
  p_store_id uuid,
  p_bootstrap_token text,
  p_expected_snapshot_version bigint,
  p_snapshot jsonb
)
RETURNS TABLE(snapshot_version bigint, relay_sequence bigint, completed_at timestamptz)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_sequence bigint;
  v_active_token text;
  v_expires_at timestamptz;
  v_barrier_expected_version bigint;
  v_applied_sequence bigint;
  v_current_version bigint;
  v_next_version bigint;
  v_completed_at timestamptz;
  v_payload jsonb;
BEGIN
  IF p_store_id IS NULL
     OR NULLIF(BTRIM(p_bootstrap_token), '') IS NULL
     OR p_expected_snapshot_version IS NULL
     OR p_expected_snapshot_version < 0
     OR p_snapshot IS NULL
     OR jsonb_typeof(p_snapshot) <> 'object' THEN
    RAISE EXCEPTION 'Invalid mobile snapshot commit arguments';
  END IF;

  SELECT last_sequence INTO v_sequence
  FROM public.sync_store_sequences
  WHERE store_id = p_store_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Relay sequence row is missing';
  END IF;

  SELECT active_token, expires_at, expected_snapshot_version
  INTO v_active_token, v_expires_at, v_barrier_expected_version
  FROM public.sync_store_bootstrap_barriers
  WHERE store_id = p_store_id
  FOR UPDATE;
  IF NOT FOUND
     OR v_active_token IS DISTINCT FROM p_bootstrap_token
     OR v_expires_at IS NULL
     OR v_expires_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'Invalid or expired mobile bootstrap token';
  END IF;

  SELECT last_applied_sequence INTO v_applied_sequence
  FROM public.cloud_store_sync_state
  WHERE store_id = p_store_id
  FOR UPDATE;
  IF COALESCE(v_applied_sequence, 0) <> v_sequence THEN
    RAISE EXCEPTION 'SYNC_EVENTS_NOT_APPLIED: relay high-water %, PC applied %',
      v_sequence, COALESCE(v_applied_sequence, 0);
  END IF;

  SELECT s.snapshot_version INTO v_current_version
  FROM public.cloud_store_snapshots AS s
  WHERE s.store_id = p_store_id
  FOR UPDATE;
  IF NOT FOUND THEN
    v_current_version := 0;
  END IF;

  IF p_expected_snapshot_version <> v_barrier_expected_version THEN
    RAISE EXCEPTION 'BOOTSTRAP_BASE_MISMATCH: token base %, request base %',
      v_barrier_expected_version, p_expected_snapshot_version;
  END IF;

  IF v_current_version <> v_barrier_expected_version THEN
    RAISE EXCEPTION 'STALE_SNAPSHOT_BASE: expected %, current %',
      v_barrier_expected_version, v_current_version
      USING ERRCODE = '40001';
  END IF;

  v_next_version := v_current_version + 1;
  v_completed_at := clock_timestamp();
  v_payload := p_snapshot || jsonb_build_object(
    'relaySnapshot',
    jsonb_build_object(
      'version', 1,
      'complete', true,
      'storeId', p_store_id::text,
      'sequence', v_sequence,
      'createdAt', v_completed_at
    )
  );

  INSERT INTO public.cloud_store_snapshots(store_id, payload, snapshot_version, updated_at)
  VALUES (p_store_id, v_payload, v_next_version, v_completed_at)
  ON CONFLICT (store_id) DO UPDATE SET
    payload = EXCLUDED.payload,
    snapshot_version = EXCLUDED.snapshot_version,
    updated_at = EXCLUDED.updated_at;

  UPDATE public.sync_store_bootstrap_barriers
  SET active_token = NULL,
      completed_at = v_completed_at,
      updated_at = v_completed_at
  WHERE store_id = p_store_id;

  RETURN QUERY SELECT v_next_version, v_sequence, v_completed_at;
END;
$function$;

REVOKE ALL ON FUNCTION public.commit_mobile_bootstrap_snapshot(uuid, text, bigint, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commit_mobile_bootstrap_snapshot(uuid, text, bigint, jsonb) TO service_role;
