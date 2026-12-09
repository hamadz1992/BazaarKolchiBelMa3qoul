-- Final privilege hardening for the existing relay schema.
-- The base event table, per-store sequence allocator and bootstrap barrier are
-- defined by the preceding 20261208 migrations. Do not recreate or reshape them.
BEGIN;

ALTER TABLE public.sync_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sync_store_sequences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sync_store_bootstrap_barriers ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.sync_events
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.sync_store_sequences
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.sync_store_bootstrap_barriers
  FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.sync_events TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.sync_store_sequences TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.sync_store_bootstrap_barriers TO service_role;

COMMENT ON TABLE public.sync_events IS
  'Immutable mobile sync relay envelopes only. Windows PostgreSQL remains the operational source of truth.';
COMMENT ON TABLE public.sync_store_sequences IS
  'Per-store relay cursor allocator; sequence values are assigned in Supabase, never by clients.';
COMMENT ON TABLE public.sync_store_bootstrap_barriers IS
  'Short-lived per-store bootstrap barrier used while reconciling the Windows outbox and mobile snapshot.';

COMMIT;
