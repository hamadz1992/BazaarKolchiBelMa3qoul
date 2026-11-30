CREATE TABLE IF NOT EXISTS mobile_push_tokens (
  id BIGSERIAL PRIMARY KEY,
  user_id UUID NULL REFERENCES users(id) ON DELETE CASCADE,
  token TEXT NOT NULL UNIQUE,
  platform VARCHAR(20) NOT NULL DEFAULT 'android',
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_mobile_push_tokens_active ON mobile_push_tokens(active);

-- One active phone per independent Bazaar server/database.
UPDATE mobile_push_tokens SET active=false WHERE active=true AND id NOT IN (
  SELECT id FROM mobile_push_tokens WHERE active=true ORDER BY updated_at DESC, id DESC LIMIT 1
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_mobile_push_tokens_single_active
  ON mobile_push_tokens(active) WHERE active=true;
