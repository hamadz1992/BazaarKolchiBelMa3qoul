-- 037_sync_outbox_relay_sequence.sql
-- Persist the exact mapping between each local outbox sequence and the
-- authoritative Supabase Relay sequence returned by append_sync_event.

BEGIN;

ALTER TABLE sync_outbox
  ADD COLUMN IF NOT EXISTS relay_sequence BIGINT
  CHECK (relay_sequence IS NULL OR relay_sequence > 0);

CREATE UNIQUE INDEX IF NOT EXISTS idx_sync_outbox_store_relay_sequence
  ON sync_outbox(store_id,relay_sequence)
  WHERE relay_sequence IS NOT NULL;

COMMIT;
