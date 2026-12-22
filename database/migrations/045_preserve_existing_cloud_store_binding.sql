BEGIN;

-- Preserve the cloud store UUID already used by the durable local sync identity.
-- This lets existing installations prove continuity during installation-bound
-- credential enrollment instead of being mistaken for a brand-new store.
INSERT INTO cloud_store_identity (
  singleton,
  store_key,
  store_name,
  store_id,
  owner_user_id
)
SELECT
  TRUE,
  CASE
    WHEN length(btrim(ss.store_name)) BETWEEN 2 AND 120
      THEN lower(btrim(ss.store_name))
    ELSE NULL
  END,
  CASE
    WHEN length(btrim(ss.store_name)) BETWEEN 2 AND 160
      THEN btrim(ss.store_name)
    ELSE NULL
  END,
  ssi.store_id,
  (SELECT u.id FROM users u WHERE u.username='admin' ORDER BY u.created_at LIMIT 1)
FROM store_sync_identity ssi
CROSS JOIN store_settings ss
WHERE ssi.singleton = TRUE
  AND ss.id = 1
ON CONFLICT (singleton) DO UPDATE
SET
  store_key = COALESCE(cloud_store_identity.store_key, EXCLUDED.store_key),
  store_name = COALESCE(cloud_store_identity.store_name, EXCLUDED.store_name),
  store_id = COALESCE(cloud_store_identity.store_id, EXCLUDED.store_id),
  owner_user_id = COALESCE(cloud_store_identity.owner_user_id, EXCLUDED.owner_user_id),
  updated_at = now()
WHERE cloud_store_identity.registration_state <> 'registered'
  AND (
    cloud_store_identity.store_key IS NULL
    OR cloud_store_identity.store_name IS NULL
    OR cloud_store_identity.store_id IS NULL
    OR cloud_store_identity.owner_user_id IS NULL
  );

COMMIT;
