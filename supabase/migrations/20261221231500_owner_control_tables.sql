-- Owner control panel: audit log and one-time verification codes.
-- Additive only. Both tables are locked to the service role (RLS on, no policies).

CREATE TABLE IF NOT EXISTS public.owner_audit_log (
  id bigserial PRIMARY KEY,
  owner_source_user_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('reset_password','disable_user','enable_user','revoke_device')),
  store_id uuid NOT NULL,
  target_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS owner_audit_log_owner_created_idx
  ON public.owner_audit_log (owner_source_user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.owner_verification_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_source_user_id uuid NOT NULL,
  code_hash text NOT NULL,
  purpose text NOT NULL CHECK (purpose IN ('reset_password','disable_user','enable_user','revoke_device')),
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS owner_verification_codes_owner_expires_idx
  ON public.owner_verification_codes (owner_source_user_id, expires_at DESC);

ALTER TABLE public.owner_audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.owner_verification_codes ENABLE ROW LEVEL SECURITY;
