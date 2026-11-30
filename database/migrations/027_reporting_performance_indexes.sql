BEGIN;

-- Reporting queries repeatedly filter out cancelled sales and sort/group by sale time.
-- A partial time index keeps cancelled rows out of the index and reduces scan work
-- without duplicating the existing generic status/time indexes.
CREATE INDEX IF NOT EXISTS idx_sales_active_created_at
  ON sales(created_at DESC)
  WHERE status <> 'cancelled';

-- Most product-level reports only consider sale_items representing products.
-- Keep this partial index narrow so it costs less to maintain than a full duplicate.
CREATE INDEX IF NOT EXISTS idx_sale_items_product_sale
  ON sale_items(sale_id, id)
  WHERE item_type = 'product';

COMMIT;
