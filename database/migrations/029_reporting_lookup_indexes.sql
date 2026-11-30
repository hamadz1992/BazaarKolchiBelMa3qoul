BEGIN;

-- Speed up the most frequent sale/return lookups.
CREATE INDEX IF NOT EXISTS idx_sale_items_sale_id
  ON sale_items(sale_id);

CREATE INDEX IF NOT EXISTS idx_return_items_sale_item_id
  ON return_items(sale_item_id);

COMMIT;
