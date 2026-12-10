CREATE OR REPLACE FUNCTION public.cloud_record_login_failure(p_key text)
RETURNS TABLE(failed_count integer, blocked_until timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  RETURN QUERY
  INSERT INTO public.cloud_login_attempts(username_key, failed_count, window_started_at, blocked_until, updated_at)
  VALUES (left(p_key, 180), 1, now(), NULL, now())
  ON CONFLICT (username_key) DO UPDATE SET
    failed_count = CASE WHEN public.cloud_login_attempts.window_started_at < now() - interval '10 minutes' THEN 1 ELSE public.cloud_login_attempts.failed_count + 1 END,
    window_started_at = CASE WHEN public.cloud_login_attempts.window_started_at < now() - interval '10 minutes' THEN now() ELSE public.cloud_login_attempts.window_started_at END,
    blocked_until = CASE WHEN (CASE WHEN public.cloud_login_attempts.window_started_at < now() - interval '10 minutes' THEN 1 ELSE public.cloud_login_attempts.failed_count + 1 END) >= 5 THEN now() + interval '10 minutes' ELSE public.cloud_login_attempts.blocked_until END,
    updated_at = now()
  RETURNING public.cloud_login_attempts.failed_count, public.cloud_login_attempts.blocked_until;
END;
$$;
CREATE OR REPLACE FUNCTION public.cloud_clear_login_failures(p_key text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
AS $$ DELETE FROM public.cloud_login_attempts WHERE username_key = left(p_key, 180); $$;
REVOKE ALL ON FUNCTION public.cloud_record_login_failure(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cloud_clear_login_failures(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cloud_record_login_failure(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.cloud_clear_login_failures(text) TO service_role;