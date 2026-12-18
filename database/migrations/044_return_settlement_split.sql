BEGIN;

-- Historical returns remain untouched: all three settlement fields stay NULL.
-- New returns written by the updated application provide all three values.
ALTER TABLE returns
    ADD COLUMN IF NOT EXISTS debt_reduction NUMERIC(14,2);

ALTER TABLE returns
    ADD COLUMN IF NOT EXISTS refund_amount NUMERIC(14,2);

ALTER TABLE returns
    ADD COLUMN IF NOT EXISTS refund_method VARCHAR(40);

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'returns_settlement_fields_all_or_none'
    ) THEN
        ALTER TABLE returns
        ADD CONSTRAINT returns_settlement_fields_all_or_none
        CHECK (
            (
                debt_reduction IS NULL
                AND refund_amount IS NULL
                AND refund_method IS NULL
            )
            OR
            (
                debt_reduction IS NOT NULL
                AND refund_amount IS NOT NULL
                AND refund_method IS NOT NULL
            )
        );
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'returns_debt_reduction_nonnegative'
    ) THEN
        ALTER TABLE returns
        ADD CONSTRAINT returns_debt_reduction_nonnegative
        CHECK (
            debt_reduction IS NULL
            OR (debt_reduction >= 0 AND debt_reduction <= total)
        );
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'returns_refund_amount_nonnegative'
    ) THEN
        ALTER TABLE returns
        ADD CONSTRAINT returns_refund_amount_nonnegative
        CHECK (
            refund_amount IS NULL
            OR (refund_amount >= 0 AND refund_amount <= total)
        );
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'returns_refund_method_valid'
    ) THEN
        ALTER TABLE returns
        ADD CONSTRAINT returns_refund_method_valid
        CHECK (
            refund_method IS NULL
            OR refund_method IN ('cash','card','transfer','customer_balance','legacy')
        );
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'returns_settlement_matches_total'
    ) THEN
        ALTER TABLE returns
        ADD CONSTRAINT returns_settlement_matches_total
        CHECK (
            (
                debt_reduction IS NULL
                AND refund_amount IS NULL
            )
            OR debt_reduction + refund_amount = total
        );
    END IF;
END $$;

COMMIT;