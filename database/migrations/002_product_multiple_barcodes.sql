-- Extra barcode aliases for a single product. The existing products.barcode remains the primary code.
CREATE TABLE IF NOT EXISTS product_barcodes (
  id BIGSERIAL PRIMARY KEY,
  product_id UUID NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  barcode TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT product_barcodes_barcode_unique UNIQUE (barcode),
  CONSTRAINT product_barcodes_barcode_nonempty CHECK (length(trim(barcode)) > 0)
);
CREATE INDEX IF NOT EXISTS product_barcodes_product_id_idx ON product_barcodes(product_id);

CREATE OR REPLACE FUNCTION enforce_product_barcode_uniqueness()
RETURNS trigger AS $$
BEGIN
  IF NEW.barcode IS NOT NULL AND EXISTS (
    SELECT 1 FROM product_barcodes pb WHERE pb.barcode=NEW.barcode AND pb.product_id<>NEW.id
  ) THEN
    RAISE EXCEPTION 'barcode already assigned to another product';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS products_barcode_alias_conflict ON products;
CREATE TRIGGER products_barcode_alias_conflict
BEFORE INSERT OR UPDATE OF barcode ON products
FOR EACH ROW EXECUTE FUNCTION enforce_product_barcode_uniqueness();

CREATE OR REPLACE FUNCTION enforce_alias_barcode_uniqueness()
RETURNS trigger AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM products p WHERE p.barcode=NEW.barcode) THEN
    RAISE EXCEPTION 'barcode already assigned as primary barcode';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS product_barcodes_primary_conflict ON product_barcodes;
CREATE TRIGGER product_barcodes_primary_conflict
BEFORE INSERT OR UPDATE OF barcode ON product_barcodes
FOR EACH ROW EXECUTE FUNCTION enforce_alias_barcode_uniqueness();

-- The desktop API connects as bazaar_app. Grant access to the new alias table
-- and its BIGSERIAL sequence when that role exists on this installation.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'bazaar_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.product_barcodes TO bazaar_app;
    GRANT USAGE, SELECT ON SEQUENCE public.product_barcodes_id_seq TO bazaar_app;
  END IF;
END;
$$;
