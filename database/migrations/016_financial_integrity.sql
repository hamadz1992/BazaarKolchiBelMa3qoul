BEGIN;

ALTER TABLE customer_payments
  ADD COLUMN IF NOT EXISTS source_sale_id UUID REFERENCES sales(id) ON DELETE CASCADE;

CREATE UNIQUE INDEX IF NOT EXISTS uq_customer_payments_source_sale
  ON customer_payments(source_sale_id)
  WHERE source_sale_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_customer_payments_source_sale
  ON customer_payments(source_sale_id);

COMMIT;
