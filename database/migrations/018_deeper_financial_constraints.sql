BEGIN;

-- Second line of defense: values that can never be negative are rejected by PostgreSQL.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='products_current_stock_nonnegative') THEN
    ALTER TABLE products ADD CONSTRAINT products_current_stock_nonnegative CHECK (current_stock >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='products_minimum_stock_nonnegative') THEN
    ALTER TABLE products ADD CONSTRAINT products_minimum_stock_nonnegative CHECK (minimum_stock >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='sales_total_matches_components') THEN
    ALTER TABLE sales ADD CONSTRAINT sales_total_matches_components CHECK (total = subtotal - discount);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='sale_items_line_total_nonnegative_018') THEN
    ALTER TABLE sale_items ADD CONSTRAINT sale_items_line_total_nonnegative_018 CHECK (line_total >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='returns_total_nonnegative_018') THEN
    ALTER TABLE returns ADD CONSTRAINT returns_total_nonnegative_018 CHECK (total >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='cash_sessions_opening_nonnegative') THEN
    ALTER TABLE cash_sessions ADD CONSTRAINT cash_sessions_opening_nonnegative CHECK (opening_balance >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='cash_sessions_closing_nonnegative') THEN
    ALTER TABLE cash_sessions ADD CONSTRAINT cash_sessions_closing_nonnegative CHECK (closing_balance IS NULL OR closing_balance >= 0);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_cash_movements_reference_type_id
  ON cash_movements(reference_type, reference_id);
CREATE INDEX IF NOT EXISTS idx_returns_sale_created
  ON returns(sale_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_return_items_sale_item
  ON return_items(sale_item_id);

COMMIT;
