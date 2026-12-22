-- Owner control: mark a verification as consumed so it cannot run an action twice.
-- Additive only. The table stays locked to the service role.

ALTER TABLE public.owner_verification_codes
  ADD COLUMN IF NOT EXISTS consumed_at timestamptz;
