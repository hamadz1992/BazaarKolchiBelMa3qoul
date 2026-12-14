BEGIN;

-- A store can have many independent Windows installations. Keep the legacy
-- cloud_stores.installation_id column as the original installation marker;
-- new installations are registered here and never overwrite that marker.
CREATE TABLE IF NOT EXISTS public.cloud_installations (
  installation_id uuid PRIMARY KEY,
  store_id uuid NOT NULL REFERENCES public.cloud_stores(store_id) ON DELETE RESTRICT,
  platform text NOT NULL CHECK (platform IN ('windows','android')),
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active','revoked')),
  registered_by uuid,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  CONSTRAINT cloud_installations_uuid_v4 CHECK (
    substring(installation_id::text from 15 for 1) = '4'
    AND substring(installation_id::text from 20 for 1) IN ('8','9','a','b')
  ),
  CONSTRAINT cloud_installations_store_installation_unique UNIQUE (store_id, installation_id)
);

CREATE INDEX IF NOT EXISTS cloud_installations_store_status_idx
  ON public.cloud_installations(store_id, status, platform);

-- Preserve all existing installation bindings without rewriting store identity.
INSERT INTO public.cloud_installations
  (installation_id, store_id, platform, status, first_seen_at, last_seen_at)
SELECT installation_id, store_id, 'windows', 'active',
       COALESCE(registered_at, created_at, now()), COALESCE(updated_at, now())
FROM public.cloud_stores
WHERE installation_id IS NOT NULL
ON CONFLICT (installation_id) DO NOTHING;

-- Device-local credentials are intentionally separate from store-wide cloud
-- accounts. Identical usernames may have different password hashes per device.
CREATE TABLE IF NOT EXISTS public.cloud_installation_accounts (
  store_id uuid NOT NULL,
  installation_id uuid NOT NULL,
  source_user_id uuid NOT NULL,
  username varchar(80) NOT NULL,
  display_name varchar(160) NOT NULL,
  password_hash text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  roles jsonb NOT NULL DEFAULT '[]'::jsonb,
  permissions jsonb NOT NULL DEFAULT '[]'::jsonb,
  source_updated_at timestamptz NOT NULL,
  synced_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, installation_id, source_user_id),
  CONSTRAINT cloud_installation_accounts_installation_fkey
    FOREIGN KEY (store_id, installation_id)
    REFERENCES public.cloud_installations(store_id, installation_id) ON DELETE RESTRICT,
  CONSTRAINT cloud_installation_accounts_username_nonempty
    CHECK (length(btrim(username)) BETWEEN 1 AND 80)
);

CREATE UNIQUE INDEX IF NOT EXISTS cloud_installation_accounts_username_unique
  ON public.cloud_installation_accounts(store_id, installation_id, lower(username));

CREATE INDEX IF NOT EXISTS cloud_installation_accounts_user_idx
  ON public.cloud_installation_accounts(store_id, source_user_id);

ALTER TABLE public.cloud_installations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cloud_installation_accounts ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.cloud_installations, public.cloud_installation_accounts
  FROM anon, authenticated;
GRANT ALL ON public.cloud_installations, public.cloud_installation_accounts
  TO service_role;

COMMIT;
