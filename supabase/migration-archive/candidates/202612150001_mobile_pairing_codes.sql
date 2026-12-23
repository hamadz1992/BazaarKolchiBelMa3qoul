BEGIN;

-- One-time codes that let the store owner pair a phone from the Windows app
-- (QR or 8 digits). Only a SHA-256 hash of the code is stored.
CREATE TABLE IF NOT EXISTS public.cloud_pairing_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES public.cloud_stores(store_id) ON DELETE CASCADE,
  source_user_id uuid NOT NULL,
  code_hash text NOT NULL,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  used_device_id text,
  CONSTRAINT cloud_pairing_codes_account_fkey
    FOREIGN KEY (store_id, source_user_id)
    REFERENCES public.cloud_accounts(store_id, source_user_id) ON DELETE CASCADE
);

-- A live (unused) code hash must be unique so a code identifies one pairing.
CREATE UNIQUE INDEX IF NOT EXISTS cloud_pairing_codes_live_hash_idx
  ON public.cloud_pairing_codes(code_hash) WHERE used_at IS NULL;
CREATE INDEX IF NOT EXISTS cloud_pairing_codes_store_idx
  ON public.cloud_pairing_codes(store_id, created_at DESC);

ALTER TABLE public.cloud_pairing_codes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.cloud_pairing_codes FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.cloud_pairing_codes TO service_role;

COMMIT;
