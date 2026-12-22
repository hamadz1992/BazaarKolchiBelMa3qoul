-- Platform control panel: a separate login for the panel, and its web sessions.
-- Additive only. Both tables stay locked to the service role (RLS on, no policies).

ALTER TABLE public.owner_verification_codes
  DROP CONSTRAINT IF EXISTS owner_verification_codes_purpose_check;
ALTER TABLE public.owner_verification_codes
  ADD CONSTRAINT owner_verification_codes_purpose_check
  CHECK (purpose IN ('reset_password','disable_user','enable_user','revoke_device','web_login','platform_login','platform_setup'));

CREATE TABLE IF NOT EXISTS public.platform_operators (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  username text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  owner_source_user_id uuid NOT NULL,
  owner_store_id uuid NOT NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.platform_web_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash text NOT NULL UNIQUE,
  operator_id uuid NOT NULL REFERENCES public.platform_operators(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);

ALTER TABLE public.platform_operators ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_web_sessions ENABLE ROW LEVEL SECURITY;
