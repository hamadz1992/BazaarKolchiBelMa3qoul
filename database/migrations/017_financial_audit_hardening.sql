BEGIN;

-- Financial rows are never hard-deleted; cancellation preserves the original record.
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS status VARCHAR(20) NOT NULL DEFAULT 'active';
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ;
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS cancelled_by UUID REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS cancel_reason TEXT;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='expenses_status_check') THEN
    ALTER TABLE expenses ADD CONSTRAINT expenses_status_check CHECK (status IN ('active','cancelled'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_expenses_active_created ON expenses(created_at DESC) WHERE status='active';

-- Immutable revision snapshots for edits to completed invoices.
CREATE TABLE IF NOT EXISTS sale_revisions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sale_id UUID NOT NULL REFERENCES sales(id) ON DELETE RESTRICT,
  revision_no INTEGER NOT NULL CHECK (revision_no > 0),
  changed_by UUID REFERENCES users(id) ON DELETE SET NULL,
  changed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  reason TEXT,
  old_payload JSONB NOT NULL,
  new_payload JSONB NOT NULL,
  UNIQUE (sale_id, revision_no)
);
CREATE INDEX IF NOT EXISTS idx_sale_revisions_sale_time ON sale_revisions(sale_id, changed_at DESC);

-- Database-level monetary invariants.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='sales_subtotal_nonnegative') THEN
    ALTER TABLE sales ADD CONSTRAINT sales_subtotal_nonnegative CHECK (subtotal >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='sales_discount_nonnegative') THEN
    ALTER TABLE sales ADD CONSTRAINT sales_discount_nonnegative CHECK (discount >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='sales_discount_not_over_subtotal') THEN
    ALTER TABLE sales ADD CONSTRAINT sales_discount_not_over_subtotal CHECK (discount <= subtotal);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='sales_total_nonnegative') THEN
    ALTER TABLE sales ADD CONSTRAINT sales_total_nonnegative CHECK (total >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='sales_paid_nonnegative') THEN
    ALTER TABLE sales ADD CONSTRAINT sales_paid_nonnegative CHECK (paid >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='sales_change_nonnegative') THEN
    ALTER TABLE sales ADD CONSTRAINT sales_change_nonnegative CHECK (change_amount >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='sale_items_unit_price_nonnegative') THEN
    ALTER TABLE sale_items ADD CONSTRAINT sale_items_unit_price_nonnegative CHECK (unit_price >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='sale_items_purchase_price_nonnegative') THEN
    ALTER TABLE sale_items ADD CONSTRAINT sale_items_purchase_price_nonnegative CHECK (purchase_price >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='sale_items_line_total_nonnegative') THEN
    ALTER TABLE sale_items ADD CONSTRAINT sale_items_line_total_nonnegative CHECK (line_total >= 0);
  END IF;
END $$;

COMMIT;
