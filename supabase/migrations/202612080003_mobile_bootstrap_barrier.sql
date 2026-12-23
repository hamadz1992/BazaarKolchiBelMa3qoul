-- 202612080003_mobile_bootstrap_barrier.sql
-- Store-scoped relay barrier. While active, mobile append requests are held
-- unless they carry the server-only bootstrap token used by the Windows outbox
-- drain. The sequence row is the common serialization point for begin/append/
-- complete, so the returned cursor is a closed relay boundary.

BEGIN;

CREATE TABLE IF NOT EXISTS public.sync_store_bootstrap_barriers (
  store_id UUID PRIMARY KEY,
  active_token TEXT,
  expires_at TIMESTAMPTZ,
  started_sequence BIGINT NOT NULL DEFAULT 0 CHECK (started_sequence >= 0),
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  aborted_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.sync_store_bootstrap_barriers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.sync_store_bootstrap_barriers FROM anon, authenticated;
GRANT ALL ON public.sync_store_bootstrap_barriers TO service_role;

DROP FUNCTION IF EXISTS public.append_sync_event(
  UUID,VARCHAR,VARCHAR,VARCHAR,VARCHAR,VARCHAR,INTEGER,BIGINT,JSONB,UUID,TIMESTAMPTZ
);

CREATE OR REPLACE FUNCTION public.append_sync_event(
  p_store_id UUID,
  p_device_id VARCHAR(120),
  p_operation_id VARCHAR(160),
  p_entity_type VARCHAR(80),
  p_entity_id VARCHAR(160),
  p_event_type VARCHAR(80),
  p_schema_version INTEGER,
  p_aggregate_version BIGINT,
  p_payload JSONB,
  p_actor_user_id UUID,
  p_created_at TIMESTAMPTZ,
  p_bootstrap_token TEXT DEFAULT NULL
)
RETURNS SETOF public.sync_events
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_existing public.sync_events%ROWTYPE;
  v_sequence BIGINT;
  v_active_token TEXT;
  v_expires_at TIMESTAMPTZ;
BEGIN
  IF p_store_id IS NULL
     OR NULLIF(BTRIM(p_device_id), '') IS NULL
     OR NULLIF(BTRIM(p_operation_id), '') IS NULL
     OR NULLIF(BTRIM(p_entity_type), '') IS NULL
     OR NULLIF(BTRIM(p_event_type), '') IS NULL
     OR p_payload IS NULL THEN
    RAISE EXCEPTION 'Invalid sync event';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(
    p_store_id::text || ':' || p_device_id || ':' || p_operation_id, 0
  ));

  SELECT * INTO v_existing
  FROM public.sync_events
  WHERE store_id=p_store_id AND device_id=p_device_id AND operation_id=p_operation_id;

  IF FOUND THEN
    IF v_existing.entity_type<>p_entity_type
       OR v_existing.entity_id IS DISTINCT FROM p_entity_id
       OR v_existing.event_type<>p_event_type
       OR v_existing.schema_version<>COALESCE(p_schema_version,1)
       OR v_existing.aggregate_version IS DISTINCT FROM p_aggregate_version
       OR v_existing.actor_user_id IS DISTINCT FROM p_actor_user_id
       OR v_existing.payload<>p_payload THEN
      RAISE EXCEPTION 'Sync operation id was reused with different content';
    END IF;
    RETURN NEXT v_existing;
    RETURN;
  END IF;

  INSERT INTO public.sync_store_sequences(store_id,last_sequence)
  SELECT p_store_id,COALESCE(MAX(sequence),0)
  FROM public.sync_events WHERE store_id=p_store_id
  ON CONFLICT(store_id) DO NOTHING;

  -- All three RPCs lock the sequence row before inspecting the barrier.
  -- Thus begin waits for in-flight appends, and no un-tokened append can race
  -- between the barrier check and sequence allocation.
  SELECT last_sequence INTO v_sequence
  FROM public.sync_store_sequences
  WHERE store_id=p_store_id
  FOR UPDATE;

  SELECT active_token,expires_at INTO v_active_token,v_expires_at
  FROM public.sync_store_bootstrap_barriers
  WHERE store_id=p_store_id
  FOR UPDATE;

  IF v_active_token IS NOT NULL AND v_expires_at<=NOW() THEN
    UPDATE public.sync_store_bootstrap_barriers
    SET active_token=NULL,aborted_at=NOW(),updated_at=NOW()
    WHERE store_id=p_store_id;
    v_active_token:=NULL;
  END IF;

  IF v_active_token IS NOT NULL
     AND p_bootstrap_token IS DISTINCT FROM v_active_token THEN
    RAISE EXCEPTION 'BOOTSTRAP_BARRIER_ACTIVE';
  END IF;

  v_sequence := v_sequence + 1;
  UPDATE public.sync_store_sequences
  SET last_sequence=v_sequence,updated_at=NOW()
  WHERE store_id=p_store_id;

  INSERT INTO public.sync_events(
    store_id,device_id,operation_id,sequence,entity_type,entity_id,event_type,
    schema_version,aggregate_version,payload,actor_user_id,created_at
  )
  VALUES(
    p_store_id,p_device_id,p_operation_id,v_sequence,p_entity_type,p_entity_id,p_event_type,
    COALESCE(p_schema_version,1),p_aggregate_version,p_payload,p_actor_user_id,COALESCE(p_created_at,NOW())
  )
  RETURNING * INTO v_existing;

  RETURN NEXT v_existing;
END;
$$;

CREATE OR REPLACE FUNCTION public.begin_mobile_bootstrap(
  p_store_id UUID
)
RETURNS TABLE (bootstrap_token TEXT, start_sequence BIGINT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_sequence BIGINT;
  v_active_token TEXT;
  v_expires_at TIMESTAMPTZ;
  v_token TEXT;
BEGIN
  IF p_store_id IS NULL THEN RAISE EXCEPTION 'Store ID is required'; END IF;

  INSERT INTO public.sync_store_sequences(store_id,last_sequence)
  SELECT p_store_id,COALESCE(MAX(sequence),0)
  FROM public.sync_events WHERE store_id=p_store_id
  ON CONFLICT(store_id) DO NOTHING;

  SELECT last_sequence INTO v_sequence
  FROM public.sync_store_sequences
  WHERE store_id=p_store_id
  FOR UPDATE;

  SELECT active_token,expires_at INTO v_active_token,v_expires_at
  FROM public.sync_store_bootstrap_barriers
  WHERE store_id=p_store_id
  FOR UPDATE;

  IF v_active_token IS NOT NULL AND v_expires_at>NOW() THEN
    RAISE EXCEPTION 'A mobile bootstrap barrier is already active for this store';
  END IF;

  v_token := gen_random_uuid()::text;
  INSERT INTO public.sync_store_bootstrap_barriers(
    store_id,active_token,expires_at,started_sequence,started_at,completed_at,aborted_at,updated_at
  )
  VALUES(p_store_id,v_token,NOW()+INTERVAL '15 minutes',v_sequence,NOW(),NULL,NULL,NOW())
  ON CONFLICT(store_id) DO UPDATE SET
    active_token=EXCLUDED.active_token,
    expires_at=EXCLUDED.expires_at,
    started_sequence=EXCLUDED.started_sequence,
    started_at=EXCLUDED.started_at,
    completed_at=NULL,
    aborted_at=NULL,
    updated_at=NOW();

  RETURN QUERY SELECT v_token,v_sequence;
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_mobile_bootstrap(
  p_store_id UUID,
  p_bootstrap_token TEXT
)
RETURNS TABLE (relay_sequence BIGINT, completed_at TIMESTAMPTZ)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_sequence BIGINT;
  v_active_token TEXT;
  v_expires_at TIMESTAMPTZ;
  v_completed_at TIMESTAMPTZ;
BEGIN
  SELECT last_sequence INTO v_sequence
  FROM public.sync_store_sequences
  WHERE store_id=p_store_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Relay sequence row is missing'; END IF;

  SELECT active_token,expires_at INTO v_active_token,v_expires_at
  FROM public.sync_store_bootstrap_barriers
  WHERE store_id=p_store_id
  FOR UPDATE;
  IF v_active_token IS NULL OR v_active_token IS DISTINCT FROM p_bootstrap_token OR v_expires_at<=NOW() THEN
    RAISE EXCEPTION 'Invalid or expired mobile bootstrap token';
  END IF;

  v_completed_at := NOW();
  UPDATE public.sync_store_bootstrap_barriers
  SET active_token=NULL,completed_at=v_completed_at,updated_at=v_completed_at
  WHERE store_id=p_store_id;

  RETURN QUERY SELECT v_sequence,v_completed_at;
END;
$$;

CREATE OR REPLACE FUNCTION public.abort_mobile_bootstrap(
  p_store_id UUID,
  p_bootstrap_token TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_sequence BIGINT;
  v_active_token TEXT;
BEGIN
  SELECT last_sequence INTO v_sequence
  FROM public.sync_store_sequences
  WHERE store_id=p_store_id
  FOR UPDATE;
  IF NOT FOUND THEN RETURN FALSE; END IF;

  SELECT active_token INTO v_active_token
  FROM public.sync_store_bootstrap_barriers
  WHERE store_id=p_store_id
  FOR UPDATE;
  IF v_active_token IS NULL OR v_active_token IS DISTINCT FROM p_bootstrap_token THEN
    RETURN FALSE;
  END IF;

  UPDATE public.sync_store_bootstrap_barriers
  SET active_token=NULL,aborted_at=NOW(),updated_at=NOW()
  WHERE store_id=p_store_id;
  RETURN TRUE;
END;
$$;

REVOKE ALL ON FUNCTION public.append_sync_event(
  UUID,VARCHAR,VARCHAR,VARCHAR,VARCHAR,VARCHAR,INTEGER,BIGINT,JSONB,UUID,TIMESTAMPTZ,TEXT
) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.begin_mobile_bootstrap(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.complete_mobile_bootstrap(UUID,TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.abort_mobile_bootstrap(UUID,TEXT) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.append_sync_event(
  UUID,VARCHAR,VARCHAR,VARCHAR,VARCHAR,VARCHAR,INTEGER,BIGINT,JSONB,UUID,TIMESTAMPTZ,TEXT
) TO service_role;
GRANT EXECUTE ON FUNCTION public.begin_mobile_bootstrap(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_mobile_bootstrap(UUID,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.abort_mobile_bootstrap(UUID,TEXT) TO service_role;

COMMIT;
