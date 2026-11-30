BEGIN;
ALTER TABLE store_settings ADD COLUMN IF NOT EXISTS stagnant_days INTEGER NOT NULL DEFAULT 30 CHECK (stagnant_days BETWEEN 30 AND 3650);
ALTER TABLE store_settings ADD COLUMN IF NOT EXISTS stagnant_min_profit_percent NUMERIC(6,2) NOT NULL DEFAULT 5 CHECK (stagnant_min_profit_percent BETWEEN 0 AND 100);
ALTER TABLE store_settings ADD COLUMN IF NOT EXISTS stagnant_discount_first NUMERIC(6,2) NOT NULL DEFAULT 10 CHECK (stagnant_discount_first BETWEEN 0 AND 100);
ALTER TABLE store_settings ADD COLUMN IF NOT EXISTS stagnant_discount_second NUMERIC(6,2) NOT NULL DEFAULT 15 CHECK (stagnant_discount_second BETWEEN 0 AND 100);
ALTER TABLE store_settings ADD COLUMN IF NOT EXISTS stagnant_discount_third NUMERIC(6,2) NOT NULL DEFAULT 20 CHECK (stagnant_discount_third BETWEEN 0 AND 100);
COMMIT;
