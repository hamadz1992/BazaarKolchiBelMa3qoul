BEGIN;

-- Stable identity for this independent Windows installation.
-- This is additive and does not alter operational sales, inventory, or customer data.
CREATE TABLE IF NOT EXISTS cloud_store_identity (
  singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton = TRUE),
  installation_id UUID NOT NULL DEFAULT gen_random_uuid(),
  store_key TEXT,
  store_name TEXT,
  store_id UUID,
  owner_user_id UUID REFERENCES users(id) ON DELETE RESTRICT,
  registration_state TEXT NOT NULL DEFAULT 'unregistered'
    CHECK (registration_state IN ('unregistered', 'pending', 'registered')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  registered_at TIMESTAMPTZ,
  CONSTRAINT cloud_store_identity_key_length
    CHECK (store_key IS NULL OR length(btrim(store_key)) BETWEEN 2 AND 120),
  CONSTRAINT cloud_store_identity_name_length
    CHECK (store_name IS NULL OR length(btrim(store_name)) BETWEEN 2 AND 160),
  CONSTRAINT cloud_store_identity_registration_complete
    CHECK (
      registration_state <> 'registered'
      OR (
        store_key IS NOT NULL
        AND store_name IS NOT NULL
        AND store_id IS NOT NULL
        AND owner_user_id IS NOT NULL
        AND registered_at IS NOT NULL
      )
    )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_cloud_store_identity_store_key
  ON cloud_store_identity (lower(store_key))
  WHERE store_key IS NOT NULL;

CREATE OR REPLACE FUNCTION guard_cloud_store_identity_update()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.installation_id IS DISTINCT FROM OLD.installation_id THEN
    RAISE EXCEPTION 'Cloud installation identity cannot be changed';
  END IF;
  IF OLD.registration_state = 'registered' AND (
    NEW.store_key IS DISTINCT FROM OLD.store_key
    OR NEW.store_name IS DISTINCT FROM OLD.store_name
    OR NEW.store_id IS DISTINCT FROM OLD.store_id
    OR NEW.owner_user_id IS DISTINCT FROM OLD.owner_user_id
    OR NEW.registration_state IS DISTINCT FROM OLD.registration_state
  ) THEN
    RAISE EXCEPTION 'Registered cloud store identity cannot be rebound';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_cloud_store_identity_update ON cloud_store_identity;
CREATE TRIGGER trg_guard_cloud_store_identity_update
BEFORE UPDATE ON cloud_store_identity
FOR EACH ROW EXECUTE FUNCTION guard_cloud_store_identity_update();

INSERT INTO cloud_store_identity(singleton)
VALUES (TRUE)
ON CONFLICT (singleton) DO NOTHING;

COMMENT ON TABLE cloud_store_identity IS
  'Immutable local identity and cloud registration binding for this independent BazaarKolchi Windows installation.';

COMMENT ON COLUMN cloud_store_identity.installation_id IS
  'Generated once per local operational database; must remain stable across app upgrades and backups.';

COMMENT ON COLUMN cloud_store_identity.store_key IS
  'Normalized fixed store name used only to resolve the tenant; never an authentication secret.';

COMMIT;
