BEGIN;
CREATE TABLE IF NOT EXISTS public.cloud_user_permissions (
  store_id uuid NOT NULL REFERENCES public.cloud_stores(store_id) ON DELETE CASCADE,
  source_user_id uuid NOT NULL,
  permissions jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(permissions) = 'array'),
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, source_user_id)
);
CREATE INDEX IF NOT EXISTS cloud_user_permissions_updated_at_idx
  ON public.cloud_user_permissions (store_id, updated_at DESC);
ALTER TABLE public.cloud_user_permissions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.cloud_user_permissions FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.cloud_user_permissions TO service_role;
COMMIT;
