-- Supabase is a relay only. PostgreSQL on the shop computer remains authoritative.
BEGIN;

CREATE TABLE IF NOT EXISTS public.sync_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id UUID NOT NULL,
  device_id VARCHAR(120) NOT NULL,
  operation_id VARCHAR(160) NOT NULL,
  sequence BIGINT NOT NULL CHECK (sequence > 0),
  entity_type VARCHAR(80) NOT NULL,
  entity_id VARCHAR(160),
  event_type VARCHAR(80) NOT NULL,
  schema_version INTEGER NOT NULL DEFAULT 1 CHECK (schema_version > 0),
  aggregate_version BIGINT,
  payload JSONB NOT NULL,
  actor_user_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT sync_events_operation_unique
    UNIQUE (store_id, device_id, operation_id),
  CONSTRAINT sync_events_sequence_unique
    UNIQUE (store_id, sequence)
);

CREATE INDEX IF NOT EXISTS idx_sync_events_store_sequence
  ON public.sync_events (store_id, sequence);

CREATE INDEX IF NOT EXISTS idx_sync_events_store_entity
  ON public.sync_events (store_id, entity_type, entity_id);

ALTER TABLE public.sync_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.sync_events FROM anon, authenticated;
GRANT ALL ON TABLE public.sync_events TO service_role;

COMMIT;
