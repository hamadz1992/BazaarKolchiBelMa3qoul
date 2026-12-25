-- Allow the same local user UUID to exist independently in multiple stores.
-- All child relationships are already tenant-scoped by (store_id, source_user_id).
-- This changes constraints only; it does not rewrite, move, or delete account data.
BEGIN;

-- Remove legacy global-user foreign keys before replacing the global primary key.
ALTER TABLE public.cloud_sessions
  DROP CONSTRAINT IF EXISTS cloud_sessions_source_user_id_fkey;
ALTER TABLE public.cloud_mobile_push_tokens
  DROP CONSTRAINT IF EXISTS cloud_mobile_push_tokens_source_user_id_fkey;

ALTER TABLE public.cloud_accounts
  DROP CONSTRAINT IF EXISTS cloud_accounts_pkey;

ALTER TABLE public.cloud_accounts
  ADD CONSTRAINT cloud_accounts_pkey
  PRIMARY KEY (store_id, source_user_id);

-- The former composite unique index is now covered by the primary key.
DROP INDEX IF EXISTS public.cloud_accounts_store_source_user_unique;

COMMIT;
