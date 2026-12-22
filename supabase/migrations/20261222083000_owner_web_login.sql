-- Owner web panel: a short web login that does not touch the phone app.
-- Additive only. Both tables stay locked to the service role (RLS on, no policies).

ALTER TABLE public.owner_verification_codes
  DROP CONSTRAINT IF EXISTS owner_verification_codes_purpose_check;
ALTER TABLE public.owner_verification_codes
  ADD CONSTRAINT owner_verification_codes_purpose_check
  CHECK (purpose IN ('reset_password','disable_user','enable_user','revoke_device','web_login'));

CREATE TABLE IF NOT EXISTS public.owner_web_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash text NOT NULL UNIQUE,
  owner_source_user_id uuid NOT NULL,
  store_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);

CREATE INDEX IF NOT EXISTS owner_web_sessions_owner_idx
  ON public.owner_web_sessions (owner_source_user_id, expires_at DESC);

ALTER TABLE public.owner_web_sessions ENABLE ROW LEVEL SECURITY;
