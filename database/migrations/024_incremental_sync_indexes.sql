BEGIN;

-- Support the mobile incremental-sync cursor on the two largest catalog tables.
CREATE INDEX IF NOT EXISTS idx_products_updated_at_id
  ON products(updated_at, id);

CREATE INDEX IF NOT EXISTS idx_customers_updated_at_id
  ON customers(updated_at, id);

COMMIT;
