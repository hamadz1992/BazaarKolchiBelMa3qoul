BEGIN;

CREATE OR REPLACE FUNCTION public.normalize_cloud_store_key(value text)
RETURNS text
LANGUAGE sql
IMMUTABLE
STRICT
PARALLEL SAFE
AS $$
  SELECT lower(regexp_replace(btrim(value), '[[:space:]]+', ' ', 'g'));
$$;

CREATE TABLE IF NOT EXISTS public.cloud_stores (
  store_id uuid PRIMARY KEY,
  store_key text NOT NULL,
  display_name text NOT NULL,
  installation_id uuid UNIQUE,
  owner_source_user_id uuid,
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('pending','active','suspended','archived')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  registered_at timestamptz,
  CONSTRAINT cloud_stores_store_key_nonempty CHECK (length(store_key) BETWEEN 2 AND 160),
  CONSTRAINT cloud_stores_display_name_nonempty CHECK (length(btrim(display_name)) BETWEEN 2 AND 160)
);

CREATE UNIQUE INDEX IF NOT EXISTS cloud_stores_store_key_unique
  ON public.cloud_stores (store_key);
CREATE UNIQUE INDEX IF NOT EXISTS cloud_stores_installation_id_unique
  ON public.cloud_stores (installation_id) WHERE installation_id IS NOT NULL;

-- Preserve the current live tenant and derive its human-entered fixed name
-- from the already synchronized store settings snapshot.
INSERT INTO public.cloud_stores
  (store_id, store_key, display_name, owner_source_user_id, status, registered_at)
SELECT
  c.store_id,
  public.normalize_cloud_store_key(
    COALESCE(
      s.payload #>> '{settings,store,store_name}',
      s.payload #>> '{settings,print,shopName}',
      'BazaarKolchi'
    )
  ),
  COALESCE(
    NULLIF(btrim(s.payload #>> '{settings,store,store_name}'), ''),
    NULLIF(btrim(s.payload #>> '{settings,print,shopName}'), ''),
    'BazaarKolchi'
  ),
  a.source_user_id,
  'active',
  c.created_at
FROM public.cloud_store_config c
LEFT JOIN public.cloud_store_snapshots s ON s.store_id = c.store_id
LEFT JOIN public.cloud_accounts a ON lower(a.username) = 'admin'
WHERE c.singleton = true
ON CONFLICT (store_id) DO NOTHING;

-- Preserve historical relay tenant IDs as archived records; do not delete,
-- rewrite, or merge their event envelopes.
INSERT INTO public.cloud_stores(store_id, store_key, display_name, status)
SELECT ids.store_id,
       'legacy-' || replace(ids.store_id::text, '-', ''),
       'Legacy archived tenant',
       'archived'
FROM (
  SELECT store_id FROM public.sync_events
  UNION SELECT store_id FROM public.sync_store_sequences
  UNION SELECT store_id FROM public.sync_store_bootstrap_barriers
  UNION SELECT store_id FROM public.cloud_store_snapshots
  UNION SELECT store_id FROM public.cloud_sessions
  UNION SELECT store_id FROM public.cloud_mobile_push_tokens
) ids
LEFT JOIN public.cloud_stores s ON s.store_id = ids.store_id
WHERE s.store_id IS NULL
ON CONFLICT (store_id) DO NOTHING;

ALTER TABLE public.cloud_accounts
  ADD COLUMN IF NOT EXISTS store_id uuid;

UPDATE public.cloud_accounts a
SET store_id = c.store_id
FROM public.cloud_store_config c
WHERE c.singleton = true AND a.store_id IS NULL;

ALTER TABLE public.cloud_accounts
  ALTER COLUMN store_id SET NOT NULL;

ALTER TABLE public.cloud_accounts
  DROP CONSTRAINT IF EXISTS cloud_accounts_username_key;

CREATE UNIQUE INDEX IF NOT EXISTS cloud_accounts_store_username_unique
  ON public.cloud_accounts (store_id, lower(username));

CREATE UNIQUE INDEX IF NOT EXISTS cloud_accounts_store_source_user_unique
  ON public.cloud_accounts (store_id, source_user_id);

ALTER TABLE public.cloud_accounts
  ADD CONSTRAINT cloud_accounts_store_id_fkey
  FOREIGN KEY (store_id) REFERENCES public.cloud_stores(store_id) ON DELETE RESTRICT;

-- Retarget tenant foreign keys from the legacy singleton registry to cloud_stores.
ALTER TABLE public.cloud_sessions DROP CONSTRAINT IF EXISTS cloud_sessions_store_id_fkey;
ALTER TABLE public.cloud_sessions
  ADD CONSTRAINT cloud_sessions_store_id_fkey
  FOREIGN KEY (store_id) REFERENCES public.cloud_stores(store_id) ON DELETE RESTRICT;

ALTER TABLE public.cloud_mobile_push_tokens DROP CONSTRAINT IF EXISTS cloud_mobile_push_tokens_store_id_fkey;
ALTER TABLE public.cloud_mobile_push_tokens
  ADD CONSTRAINT cloud_mobile_push_tokens_store_id_fkey
  FOREIGN KEY (store_id) REFERENCES public.cloud_stores(store_id) ON DELETE RESTRICT;

ALTER TABLE public.cloud_store_snapshots DROP CONSTRAINT IF EXISTS cloud_store_snapshots_store_id_fkey;
ALTER TABLE public.cloud_store_snapshots
  ADD CONSTRAINT cloud_store_snapshots_store_id_fkey
  FOREIGN KEY (store_id) REFERENCES public.cloud_stores(store_id) ON DELETE RESTRICT;

ALTER TABLE public.cloud_sessions
  ADD CONSTRAINT cloud_sessions_store_account_fkey
  FOREIGN KEY (store_id, source_user_id)
  REFERENCES public.cloud_accounts(store_id, source_user_id) ON DELETE CASCADE;

ALTER TABLE public.cloud_mobile_push_tokens
  ADD CONSTRAINT cloud_mobile_push_tokens_store_account_fkey
  FOREIGN KEY (store_id, source_user_id)
  REFERENCES public.cloud_accounts(store_id, source_user_id) ON DELETE CASCADE;

ALTER TABLE public.sync_events
  ADD CONSTRAINT sync_events_store_registry_fkey
  FOREIGN KEY (store_id) REFERENCES public.cloud_stores(store_id) ON DELETE RESTRICT;
ALTER TABLE public.sync_store_sequences
  ADD CONSTRAINT sync_store_sequences_store_registry_fkey
  FOREIGN KEY (store_id) REFERENCES public.cloud_stores(store_id) ON DELETE RESTRICT;
ALTER TABLE public.sync_store_bootstrap_barriers
  ADD CONSTRAINT sync_store_bootstrap_barriers_store_registry_fkey
  FOREIGN KEY (store_id) REFERENCES public.cloud_stores(store_id) ON DELETE RESTRICT;

CREATE TABLE IF NOT EXISTS public.cloud_devices (
  store_id uuid NOT NULL REFERENCES public.cloud_stores(store_id) ON DELETE CASCADE,
  device_id text NOT NULL,
  source_user_id uuid NOT NULL,
  platform text NOT NULL DEFAULT 'android',
  app_version text,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','approved','rejected','revoked')),
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  requested_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz,
  decided_by uuid,
  decision_note text,
  PRIMARY KEY (store_id, device_id),
  CONSTRAINT cloud_devices_store_account_fkey
    FOREIGN KEY (store_id, source_user_id)
    REFERENCES public.cloud_accounts(store_id, source_user_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS cloud_devices_store_status_idx
  ON public.cloud_devices(store_id, status, requested_at DESC);

-- Grandfather only devices that already had an active production FCM token.
INSERT INTO public.cloud_devices
  (store_id, device_id, source_user_id, platform, status, decided_at, decision_note)
SELECT p.store_id, p.device_id, p.source_user_id, p.platform,
       'approved', now(), 'Grandfathered existing active production push registration'
FROM public.cloud_mobile_push_tokens p
WHERE p.active = true
ON CONFLICT (store_id, device_id) DO UPDATE
SET status = 'approved',
    source_user_id = EXCLUDED.source_user_id,
    platform = EXCLUDED.platform,
    decided_at = COALESCE(public.cloud_devices.decided_at, now()),
    decision_note = COALESCE(public.cloud_devices.decision_note, EXCLUDED.decision_note),
    last_seen_at = now();

CREATE TABLE IF NOT EXISTS public.cloud_store_sync_state (
  store_id uuid PRIMARY KEY REFERENCES public.cloud_stores(store_id) ON DELETE CASCADE,
  last_applied_sequence bigint NOT NULL DEFAULT 0 CHECK (last_applied_sequence >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.cloud_store_sync_state(store_id, last_applied_sequence)
SELECT c.store_id, COALESCE(s.last_applied_sequence, 0)
FROM public.cloud_stores c
LEFT JOIN public.cloud_store_config cfg ON cfg.store_id = c.store_id
LEFT JOIN public.cloud_sync_state s ON cfg.singleton = true AND s.singleton = true
ON CONFLICT (store_id) DO NOTHING;

ALTER TABLE public.cloud_stores ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cloud_devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cloud_store_sync_state ENABLE ROW LEVEL SECURITY;

COMMIT;
