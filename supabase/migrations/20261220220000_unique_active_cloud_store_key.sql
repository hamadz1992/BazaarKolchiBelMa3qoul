-- A store key identifies at most one active cloud store.
-- Archived stores intentionally retain their historical key for audit/history.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public.cloud_stores
    WHERE status = 'active'
    GROUP BY lower(btrim(store_key))
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'Duplicate active cloud store keys exist; resolve identity conflicts before applying this migration.';
  END IF;
END
$$;

CREATE UNIQUE INDEX IF NOT EXISTS cloud_stores_active_store_key_unique
  ON public.cloud_stores (lower(btrim(store_key)))
  WHERE status = 'active';
