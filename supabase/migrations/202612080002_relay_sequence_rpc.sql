-- Allocate one authoritative sequence per store inside Supabase Relay.
-- Device-local sequence values are intentionally not used as relay cursors.
BEGIN;

CREATE TABLE IF NOT EXISTS public.sync_store_sequences (
  store_id UUID PRIMARY KEY,
  last_sequence BIGINT NOT NULL DEFAULT 0 CHECK (last_sequence >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.sync_store_sequences ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.sync_store_sequences FROM anon, authenticated;
GRANT ALL ON public.sync_store_sequences TO service_role;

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
  p_created_at TIMESTAMPTZ
)
RETURNS SETOF public.sync_events
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_existing public.sync_events%ROWTYPE;
  v_sequence BIGINT;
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

  UPDATE public.sync_store_sequences
  SET last_sequence=last_sequence+1,updated_at=NOW()
  WHERE store_id=p_store_id
  RETURNING last_sequence INTO v_sequence;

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

REVOKE ALL ON FUNCTION public.append_sync_event(
  UUID,VARCHAR,VARCHAR,VARCHAR,VARCHAR,VARCHAR,INTEGER,BIGINT,JSONB,UUID,TIMESTAMPTZ
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.append_sync_event(
  UUID,VARCHAR,VARCHAR,VARCHAR,VARCHAR,VARCHAR,INTEGER,BIGINT,JSONB,UUID,TIMESTAMPTZ
) TO service_role;

COMMIT;
