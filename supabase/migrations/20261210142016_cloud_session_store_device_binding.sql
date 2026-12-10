ALTER TABLE public.cloud_sessions
  ADD COLUMN IF NOT EXISTS store_id uuid REFERENCES public.cloud_store_config(store_id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS device_id text;
UPDATE public.cloud_sessions s SET store_id=c.store_id, device_id=COALESCE(NULLIF(s.device_id,''),'legacy')
FROM public.cloud_store_config c WHERE c.singleton=true AND s.store_id IS NULL;
UPDATE public.cloud_sessions SET device_id='legacy' WHERE device_id IS NULL OR btrim(device_id)='';
ALTER TABLE public.cloud_sessions ALTER COLUMN store_id SET NOT NULL;
ALTER TABLE public.cloud_sessions ALTER COLUMN device_id SET NOT NULL;
CREATE INDEX IF NOT EXISTS cloud_sessions_store_device_idx ON public.cloud_sessions(store_id,device_id);
