BEGIN;

-- Keep temporary-password state in an application-owned table. Do not ALTER
-- public.users: existing installations may use a database role that can
-- update user rows but does not own the users table.
CREATE TABLE IF NOT EXISTS public.user_password_reset_state (
  user_id uuid PRIMARY KEY,
  must_change_password boolean NOT NULL DEFAULT false,
  temporary_password_expires_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Preserve state created by an intermediate build, if those legacy columns
-- happen to exist. Dynamic SQL avoids referencing absent columns.
DO $migration$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='users'
      AND column_name='must_change_password'
  ) AND EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='users'
      AND column_name='temporary_password_expires_at'
  ) THEN
    EXECUTE $copy$
      INSERT INTO public.user_password_reset_state
        (user_id, must_change_password, temporary_password_expires_at, updated_at)
      SELECT id, COALESCE(must_change_password, false),
             temporary_password_expires_at, now()
      FROM public.users
      WHERE COALESCE(must_change_password, false)
         OR temporary_password_expires_at IS NOT NULL
      ON CONFLICT (user_id) DO UPDATE SET
        must_change_password = EXCLUDED.must_change_password,
        temporary_password_expires_at = EXCLUDED.temporary_password_expires_at,
        updated_at = now()
    $copy$;
  END IF;
END
$migration$;

COMMIT;
