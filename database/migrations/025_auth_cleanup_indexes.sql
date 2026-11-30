BEGIN;

-- Keep authentication maintenance and rate-limit lookups fast as the tables grow.
CREATE INDEX IF NOT EXISTS idx_auth_sessions_user_expires
  ON auth_sessions(user_id, expires_at);

CREATE INDEX IF NOT EXISTS idx_auth_login_attempts_user_window
  ON auth_login_attempts(username, first_failed_at DESC);

COMMIT;
