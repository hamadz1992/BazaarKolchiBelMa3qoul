-- Allow the same local user UUID to exist independently in multiple stores.
-- All child relationships remain tenant-scoped by (store_id, source_user_id).
-- This changes constraints only; it does not rewrite, move, or delete account data.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- Remove legacy global-user foreign keys and every tenant FK that depends on
-- the old composite unique index before replacing the account key.
ALTER TABLE public.cloud_sessions
  DROP CONSTRAINT IF EXISTS cloud_sessions_source_user_id_fkey;
ALTER TABLE public.cloud_mobile_push_tokens
  DROP CONSTRAINT IF EXISTS cloud_mobile_push_tokens_source_user_id_fkey;
ALTER TABLE public.cloud_sessions
  DROP CONSTRAINT IF EXISTS cloud_sessions_store_account_fkey;
ALTER TABLE public.cloud_mobile_push_tokens
  DROP CONSTRAINT IF EXISTS cloud_mobile_push_tokens_store_account_fkey;
ALTER TABLE public.cloud_devices
  DROP CONSTRAINT IF EXISTS cloud_devices_store_account_fkey;
ALTER TABLE public.cloud_pairing_codes
  DROP CONSTRAINT IF EXISTS cloud_pairing_codes_account_fkey;

ALTER TABLE public.cloud_accounts
  DROP CONSTRAINT IF EXISTS cloud_accounts_pkey;

DROP INDEX IF EXISTS public.cloud_accounts_store_source_user_unique;

ALTER TABLE public.cloud_accounts
  ADD CONSTRAINT cloud_accounts_pkey
  PRIMARY KEY (store_id, source_user_id);

-- Recreate all tenant-scoped relationships against the new composite key.
ALTER TABLE public.cloud_sessions
  ADD CONSTRAINT cloud_sessions_store_account_fkey
  FOREIGN KEY (store_id, source_user_id)
  REFERENCES public.cloud_accounts (store_id, source_user_id)
  ON DELETE CASCADE;
ALTER TABLE public.cloud_mobile_push_tokens
  ADD CONSTRAINT cloud_mobile_push_tokens_store_account_fkey
  FOREIGN KEY (store_id, source_user_id)
  REFERENCES public.cloud_accounts (store_id, source_user_id)
  ON DELETE CASCADE;
ALTER TABLE public.cloud_devices
  ADD CONSTRAINT cloud_devices_store_account_fkey
  FOREIGN KEY (store_id, source_user_id)
  REFERENCES public.cloud_accounts (store_id, source_user_id)
  ON DELETE CASCADE;
ALTER TABLE public.cloud_pairing_codes
  ADD CONSTRAINT cloud_pairing_codes_account_fkey
  FOREIGN KEY (store_id, source_user_id)
  REFERENCES public.cloud_accounts (store_id, source_user_id)
  ON DELETE CASCADE;

COMMIT;
