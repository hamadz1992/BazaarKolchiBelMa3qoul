BEGIN;

-- cloud_devices is accessed only by trusted Edge Functions using the
-- service-role key. Keep direct client roles unable to read or mutate it.
REVOKE ALL ON TABLE public.cloud_devices FROM PUBLIC, anon, authenticated;

-- mobile-sync-relay needs SELECT/INSERT/UPDATE for device enrollment,
-- approval checks and owner device management. FCM needs SELECT to restrict
-- push delivery to approved devices.
GRANT SELECT, INSERT, UPDATE ON TABLE public.cloud_devices TO service_role;

COMMIT;
