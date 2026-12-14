BEGIN;

-- Store a distinct signing key for every installation. The value is a SHA-256
-- derivation of a 256-bit random secret protected locally with Electron safeStorage.
ALTER TABLE public.cloud_installations
  ADD COLUMN IF NOT EXISTS installation_hmac_key text;

ALTER TABLE public.cloud_installations
  DROP CONSTRAINT IF EXISTS cloud_installations_hmac_key_format;
ALTER TABLE public.cloud_installations
  ADD CONSTRAINT cloud_installations_hmac_key_format
  CHECK (installation_hmac_key IS NULL OR installation_hmac_key ~ '^[0-9a-f]{64}$');

-- A nonce is single-use per installation. No FK is intentional: the first
-- signed enrollment request arrives before its installation row is created.
CREATE TABLE IF NOT EXISTS public.cloud_installation_request_nonces (
  installation_id uuid NOT NULL,
  nonce text NOT NULL CHECK (nonce ~ '^[0-9a-f]{32}$'),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (installation_id, nonce)
);
CREATE INDEX IF NOT EXISTS cloud_installation_request_nonces_expiry_idx
  ON public.cloud_installation_request_nonces(expires_at);

ALTER TABLE public.cloud_installation_request_nonces ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.cloud_installation_request_nonces FROM anon, authenticated;
GRANT ALL ON public.cloud_installation_request_nonces TO service_role;

COMMIT;
