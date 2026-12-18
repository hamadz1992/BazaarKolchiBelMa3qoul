BEGIN;

-- Keep customer debt reduction separate from the actual refund paid to the customer.
ALTER TABLE returns ADD COLUMN IF NOT EXISTS debt_reduction NUMERIC(14,2);
ALTER TABLE returns ADD COLUMN IF NOT EXISTS refund_amount NUMERIC(14,2);
ALTER TABLE returns ADD COLUMN IF NOT EXISTS refund_method VARCHAR(40);

-- Recover exact settlement values from immutable audit entries first, then from
-- the human-readable reason and linked cash movement for older return records.
WITH audit AS (
  SELECT DISTINCT ON (entity_id)
    entity_id,
    payload
  FROM audit_logs
  WHERE action='SALE_RETURN' AND entity_type='return'
  ORDER BY entity_id, created_at DESC, id DESC
),
cash AS (
  SELECT reference_id, COALESCE(SUM(amount),0) AS amount
  FROM cash_movements
  WHERE type='RETURN' AND reference_type='return'
  GROUP BY reference_id
),
source AS (
  SELECT
    r.id,
    r.total,
    a.payload,
    cash.amount AS cash_refund,
    CASE
      WHEN a.payload->>'refund_method' IN ('cash','card','transfer','customer_balance','legacy')
        THEN a.payload->>'refund_method'
      WHEN r.reason LIKE '%طريقة التسوية: رد نقدي مباشر من الصندوق%' THEN 'legacy'
      WHEN r.reason LIKE '%طريقة التسوية: رد نقدي من الصندوق%' THEN 'cash'
      WHEN r.reason LIKE '%طريقة التسوية: إرجاع عبر البطاقة%' THEN 'card'
      WHEN r.reason LIKE '%طريقة التسوية: إرجاع عبر التحويل%' THEN 'transfer'
      WHEN r.reason LIKE '%طريقة التسوية: تخفيض دين العميل%' THEN 'customer_balance'
      WHEN COALESCE(cash.amount,0)>0 THEN 'cash'
      ELSE 'customer_balance'
    END AS inferred_method,
    CASE
      WHEN a.payload->>'refund_amount' ~ '^[0-9]+([.][0-9]+)?$'
        THEN LEAST(r.total,(a.payload->>'refund_amount')::numeric)
      WHEN substring(r.reason from 'المبلغ المعاد: ([0-9]+([.][0-9]+)?)') ~ '^[0-9]+([.][0-9]+)?$'
        THEN LEAST(r.total,substring(r.reason from 'المبلغ المعاد: ([0-9]+([.][0-9]+)?)')::numeric)
      WHEN COALESCE(cash.amount,0)>0 THEN LEAST(r.total,cash.amount)
      WHEN (
        CASE
          WHEN a.payload->>'refund_method' IN ('cash','card','transfer','customer_balance','legacy')
            THEN a.payload->>'refund_method'
          WHEN r.reason LIKE '%طريقة التسوية: رد نقدي مباشر من الصندوق%' THEN 'legacy'
          ELSE NULL
        END
      )='legacy' THEN r.total
      ELSE 0
    END AS inferred_refund,
    CASE
      WHEN a.payload->>'debt_reduction' ~ '^[0-9]+([.][0-9]+)?$'
        THEN LEAST(r.total,(a.payload->>'debt_reduction')::numeric)
      WHEN substring(r.reason from 'تخفيض الدين: ([0-9]+([.][0-9]+)?)') ~ '^[0-9]+([.][0-9]+)?$'
        THEN LEAST(r.total,substring(r.reason from 'تخفيض الدين: ([0-9]+([.][0-9]+)?)')::numeric)
      ELSE NULL
    END AS explicit_debt_reduction
  FROM returns r
  LEFT JOIN audit a ON a.entity_id=r.id
  LEFT JOIN cash ON cash.reference_id=r.id
)
UPDATE returns r
SET refund_method=source.inferred_method,
    refund_amount=source.inferred_refund,
    debt_reduction=COALESCE(
      source.explicit_debt_reduction,
      GREATEST(source.total-source.inferred_refund,0)
    )
FROM source
WHERE source.id=r.id
  AND (r.debt_reduction IS NULL OR r.refund_amount IS NULL OR r.refund_method IS NULL);

ALTER TABLE returns ALTER COLUMN debt_reduction SET DEFAULT 0;
ALTER TABLE returns ALTER COLUMN debt_reduction SET NOT NULL;
ALTER TABLE returns ALTER COLUMN refund_amount SET DEFAULT 0;
ALTER TABLE returns ALTER COLUMN refund_amount SET NOT NULL;
ALTER TABLE returns ALTER COLUMN refund_method SET DEFAULT 'legacy';
ALTER TABLE returns ALTER COLUMN refund_method SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='returns_debt_reduction_nonnegative') THEN
    ALTER TABLE returns ADD CONSTRAINT returns_debt_reduction_nonnegative
      CHECK (debt_reduction >= 0 AND debt_reduction <= total);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='returns_refund_amount_nonnegative') THEN
    ALTER TABLE returns ADD CONSTRAINT returns_refund_amount_nonnegative
      CHECK (refund_amount >= 0 AND refund_amount <= total);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='returns_refund_method_valid') THEN
    ALTER TABLE returns ADD CONSTRAINT returns_refund_method_valid
      CHECK (refund_method IN ('cash','card','transfer','customer_balance','legacy'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='returns_settlement_matches_total') THEN
    ALTER TABLE returns ADD CONSTRAINT returns_settlement_matches_total
      CHECK (debt_reduction + refund_amount = total);
  END IF;
END $$;

COMMIT;
