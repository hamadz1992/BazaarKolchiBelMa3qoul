BEGIN;

-- Preserve the gross line value while recording the actual amount refunded after
-- the invoice-level discount has been allocated proportionally.
ALTER TABLE return_items ADD COLUMN IF NOT EXISTS refund_total NUMERIC(14,2);
UPDATE return_items
SET refund_total = COALESCE(refund_total, line_total)
WHERE refund_total IS NULL;
ALTER TABLE return_items ALTER COLUMN refund_total SET DEFAULT 0;
ALTER TABLE return_items ALTER COLUMN refund_total SET NOT NULL;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='return_items_refund_total_nonnegative') THEN
    ALTER TABLE return_items ADD CONSTRAINT return_items_refund_total_nonnegative CHECK (refund_total >= 0);
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS idx_return_items_return ON return_items(return_id);

-- Persist the reconciliation result so a closed session remains auditable even
-- after the UI is refreshed or the session is no longer the current one.
ALTER TABLE cash_sessions ADD COLUMN IF NOT EXISTS expected_balance NUMERIC(14,2);
ALTER TABLE cash_sessions ADD COLUMN IF NOT EXISTS difference NUMERIC(14,2);
ALTER TABLE cash_sessions ADD COLUMN IF NOT EXISTS closing_note TEXT;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='cash_sessions_expected_nonnegative') THEN
    ALTER TABLE cash_sessions ADD CONSTRAINT cash_sessions_expected_nonnegative CHECK (expected_balance IS NULL OR expected_balance >= 0);
  END IF;
END $$;

COMMIT;
