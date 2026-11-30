BEGIN;

-- Keep incremental mobile sync correct when a sale/expense is changed by a
-- workflow that does not explicitly set updated_at (for example returns or
-- expense cancellation). The trigger also protects future write paths.
CREATE OR REPLACE FUNCTION touch_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sales_touch_updated_at ON sales;
CREATE TRIGGER trg_sales_touch_updated_at
BEFORE UPDATE ON sales
FOR EACH ROW
EXECUTE FUNCTION touch_updated_at();

DROP TRIGGER IF EXISTS trg_expenses_touch_updated_at ON expenses;
CREATE TRIGGER trg_expenses_touch_updated_at
BEFORE UPDATE ON expenses
FOR EACH ROW
EXECUTE FUNCTION touch_updated_at();

COMMIT;
