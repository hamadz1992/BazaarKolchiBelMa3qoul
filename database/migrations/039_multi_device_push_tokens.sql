-- Allow multiple active Android devices per Bazaar server.
-- Migration 033 enforced a single active phone globally.
DROP INDEX IF EXISTS uq_mobile_push_tokens_single_active;

-- Keep the active-token lookup efficient.
CREATE INDEX IF NOT EXISTS idx_mobile_push_tokens_active
  ON mobile_push_tokens(active);
