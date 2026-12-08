-- 036_mobile_bootstrap_write_barrier.sql
-- A database-enforced per-store transaction lock shared by replicated writes
-- and the mobile bootstrap snapshot read cut. This migration is local PostgreSQL
-- only; it does not touch Supabase.

BEGIN;

CREATE OR REPLACE FUNCTION mobile_bootstrap_write_barrier()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_store_id UUID;
BEGIN
  SELECT store_id
    INTO v_store_id
    FROM store_sync_identity
   WHERE singleton = TRUE;

  IF v_store_id IS NULL THEN
    RAISE EXCEPTION 'Store sync identity is missing; refusing replicated write';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('bazaar-mobile-bootstrap:' || v_store_id::text, 0)
  );

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

DO $$
DECLARE
  v_table TEXT;
  v_tables TEXT[] := ARRAY[
    'categories',
    'units',
    'products',
    'product_barcodes',
    'customers',
    'sales',
    'sale_items',
    'payments',
    'stock_movements',
    'returns',
    'return_items',
    'customer_payments',
    'customer_payment_allocations',
    'expenses'
  ];
BEGIN
  FOREACH v_table IN ARRAY v_tables LOOP
    EXECUTE format(
      'DROP TRIGGER IF EXISTS trg_mobile_bootstrap_write_barrier ON %I',
      v_table
    );
    EXECUTE format(
      'CREATE TRIGGER trg_mobile_bootstrap_write_barrier
       BEFORE INSERT OR UPDATE OR DELETE ON %I
       FOR EACH ROW EXECUTE FUNCTION mobile_bootstrap_write_barrier()',
      v_table
    );
  END LOOP;
END;
$$;

COMMIT;
