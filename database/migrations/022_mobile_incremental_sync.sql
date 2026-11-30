BEGIN;
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();
CREATE INDEX IF NOT EXISTS idx_expenses_updated_at ON expenses(updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_customer_payments_created_at ON customer_payments(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_returns_created_at ON returns(created_at DESC);
UPDATE expenses SET updated_at=created_at WHERE updated_at IS NULL;
COMMIT;
