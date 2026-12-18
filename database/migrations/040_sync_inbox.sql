-- Durable inbound relay inbox and per-store sequence cursor.
-- Events are persisted here before any business mutation is attempted.
BEGIN;

CREATE TABLE IF NOT EXISTS sync_relay_cursors (
  store_id UUID PRIMARY KEY,
  last_sequence BIGINT NOT NULL DEFAULT 0 CHECK (last_sequence >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS sync_inbox (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id UUID NOT NULL,
  source_device_id VARCHAR(120) NOT NULL,
  operation_id VARCHAR(160) NOT NULL,
  sequence BIGINT NOT NULL CHECK (sequence > 0),
  entity_type VARCHAR(80) NOT NULL,
  entity_id VARCHAR(160),
  event_type VARCHAR(80) NOT NULL,
  schema_version INTEGER NOT NULL DEFAULT 1 CHECK (schema_version > 0),
  aggregate_version BIGINT,
  payload JSONB NOT NULL,
  actor_user_id UUID,
  source_created_at TIMESTAMPTZ,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  status VARCHAR(20) NOT NULL DEFAULT 'received'
    CHECK (status IN ('received','applied','conflict','failed')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_error TEXT,
  applied_at TIMESTAMPTZ,
  CONSTRAINT sync_inbox_operation_unique
    UNIQUE (store_id, source_device_id, operation_id),
  CONSTRAINT sync_inbox_sequence_unique
    UNIQUE (store_id, sequence)
);

CREATE INDEX IF NOT EXISTS idx_sync_inbox_pending
  ON sync_inbox (next_attempt_at, sequence)
  WHERE status IN ('received','failed');

CREATE INDEX IF NOT EXISTS idx_sync_inbox_store_sequence
  ON sync_inbox (store_id, sequence);

COMMIT;
