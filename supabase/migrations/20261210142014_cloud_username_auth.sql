-- Cloud mirror for username-only mobile authentication.
-- Windows PostgreSQL remains the source of truth; only derived credentials,
-- authorization metadata and a replaceable bootstrap snapshot are mirrored.
BEGIN;

CREATE TABLE IF NOT EXISTS public.cloud_store_config (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton = true),
  store_id uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.cloud_store_config(singleton) VALUES (true)
ON CONFLICT (singleton) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.cloud_accounts (
  source_user_id uuid PRIMARY KEY,
  username varchar(80) NOT NULL UNIQUE,
  display_name varchar(160) NOT NULL,
  password_hash text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  roles jsonb NOT NULL DEFAULT '[]'::jsonb,
  permissions jsonb NOT NULL DEFAULT '[]'::jsonb,
  source_updated_at timestamptz NOT NULL,
  synced_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS cloud_accounts_username_lower_idx
  ON public.cloud_accounts (lower(username));

CREATE TABLE IF NOT EXISTS public.cloud_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_user_id uuid NOT NULL REFERENCES public.cloud_accounts(source_user_id) ON DELETE CASCADE,
  access_token_hash text NOT NULL UNIQUE,
  refresh_token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  refresh_expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS cloud_sessions_expiry_idx ON public.cloud_sessions(expires_at);

CREATE TABLE IF NOT EXISTS public.cloud_login_attempts (
  username_key text PRIMARY KEY,
  failed_count integer NOT NULL DEFAULT 0 CHECK (failed_count >= 0),
  window_started_at timestamptz NOT NULL DEFAULT now(),
  blocked_until timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.cloud_store_snapshots (
  store_id uuid PRIMARY KEY REFERENCES public.cloud_store_config(store_id) ON DELETE CASCADE,
  payload jsonb NOT NULL,
  snapshot_version bigint NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.cloud_sync_state (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton = true),
  last_applied_sequence bigint NOT NULL DEFAULT 0 CHECK (last_applied_sequence >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.cloud_sync_state(singleton) VALUES (true)
ON CONFLICT (singleton) DO NOTHING;

ALTER TABLE public.cloud_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cloud_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cloud_login_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cloud_store_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cloud_store_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cloud_sync_state ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.cloud_accounts, public.cloud_sessions, public.cloud_login_attempts,
  public.cloud_store_config, public.cloud_store_snapshots, public.cloud_sync_state
  FROM anon, authenticated;
GRANT ALL ON public.cloud_accounts, public.cloud_sessions, public.cloud_login_attempts,
  public.cloud_store_config, public.cloud_store_snapshots, public.cloud_sync_state
  TO service_role;

COMMIT;
