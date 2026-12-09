-- Device-scoped, single-use refresh credentials. The refresh secret itself
-- is never stored in Supabase; only its SHA-256 digest is persisted.
BEGIN;

CREATE TABLE IF NOT EXISTS public.mobile_relay_devices (
  store_id UUID NOT NULL,
  device_id VARCHAR(120) NOT NULL,
  user_id UUID NOT NULL,
  permissions JSONB NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(permissions)='array'),
  refresh_token_hash VARCHAR(64) NOT NULL
    CHECK (refresh_token_hash ~ '^[0-9a-f]{64}
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (store_id, device_id)
);

ALTER TABLE public.mobile_relay_devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mobile_relay_devices FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.mobile_relay_devices FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.mobile_relay_devices TO service_role;

CREATE OR REPLACE FUNCTION public.rotate_mobile_relay_refresh_token(
  p_store_id UUID,
  p_device_id VARCHAR(120),
  p_current_hash VARCHAR(64),
  p_next_hash VARCHAR(64)
)
RETURNS TABLE(user_id UUID, permissions JSONB)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_user_id UUID;
  v_permissions JSONB;
BEGIN
  IF p_store_id IS NULL
     OR NULLIF(BTRIM(p_device_id),'') IS NULL
     OR p_current_hash IS NULL OR p_current_hash !~ '^[0-9a-f]{64}$'
     OR p_next_hash IS NULL OR p_next_hash !~ '^[0-9a-f]{64}$'
     OR p_current_hash = p_next_hash THEN
    RAISE EXCEPTION 'Invalid relay refresh request';
  END IF;

  -- First delivery rotates the current digest and keeps a two-minute replay
  -- window. The Edge Function derives p_next_hash deterministically from the
  -- presented secret, so a lost HTTP response can be retried safely.
  UPDATE public.mobile_relay_devices AS device
  SET previous_refresh_token_hash=device.refresh_token_hash,
      previous_refresh_valid_until=NOW()+INTERVAL '2 minutes',
      refresh_token_hash=p_next_hash,
      updated_at=NOW()
  WHERE device.store_id=p_store_id
    AND device.device_id=p_device_id
    AND device.refresh_token_hash=p_current_hash
    AND device.revoked_at IS NULL
    AND device.refresh_expires_at>NOW()
  RETURNING device.user_id,device.permissions
    INTO v_user_id,v_permissions;

  IF FOUND THEN
    user_id := v_user_id;
    permissions := v_permissions;
    RETURN NEXT;
    RETURN;
  END IF;

  -- Idempotent retry after a successful rotation whose response was lost.
  SELECT device.user_id,device.permissions
    INTO v_user_id,v_permissions
  FROM public.mobile_relay_devices AS device
  WHERE device.store_id=p_store_id
    AND device.device_id=p_device_id
    AND device.previous_refresh_token_hash=p_current_hash
    AND device.previous_refresh_valid_until>NOW()
    AND device.refresh_token_hash=p_next_hash
    AND device.revoked_at IS NULL
    AND device.refresh_expires_at>NOW();

  IF FOUND THEN
    user_id := v_user_id;
    permissions := v_permissions;
    RETURN NEXT;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.rotate_mobile_relay_refresh_token(UUID,VARCHAR,VARCHAR,VARCHAR)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rotate_mobile_relay_refresh_token(UUID,VARCHAR,VARCHAR,VARCHAR)
  TO service_role;

COMMENT ON TABLE public.mobile_relay_devices IS
  'Device-scoped refresh-token hashes for short-lived mobile relay access credentials.';

COMMIT;

     OR p_next_hash IS NULL OR p_next_hash !~ '^[0-9a-f]{64}
     OR p_current_hash = p_next_hash THEN
    RAISE EXCEPTION 'Invalid relay refresh request';
  END IF;

  RETURN QUERY
  UPDATE public.mobile_relay_devices AS device
  SET refresh_token_hash=p_next_hash,
      updated_at=NOW()
  WHERE device.store_id=p_store_id
    AND device.device_id=p_device_id
    AND device.refresh_token_hash=p_current_hash
    AND device.revoked_at IS NULL
    AND device.refresh_expires_at>NOW()
  RETURNING device.user_id,device.permissions;
END;
$$;

REVOKE ALL ON FUNCTION public.rotate_mobile_relay_refresh_token(UUID,VARCHAR,VARCHAR,VARCHAR)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rotate_mobile_relay_refresh_token(UUID,VARCHAR,VARCHAR,VARCHAR)
  TO service_role;

COMMENT ON TABLE public.mobile_relay_devices IS
  'Device-scoped refresh-token hashes for short-lived mobile relay access credentials.';

COMMIT;

     OR p_current_hash = p_next_hash THEN
    RAISE EXCEPTION 'Invalid relay refresh request';
  END IF;

  RETURN QUERY
  UPDATE public.mobile_relay_devices AS device
  SET refresh_token_hash=p_next_hash,
      updated_at=NOW()
  WHERE device.store_id=p_store_id
    AND device.device_id=p_device_id
    AND device.refresh_token_hash=p_current_hash
    AND device.revoked_at IS NULL
    AND device.refresh_expires_at>NOW()
  RETURNING device.user_id,device.permissions;
END;
$$;

REVOKE ALL ON FUNCTION public.rotate_mobile_relay_refresh_token(UUID,VARCHAR,VARCHAR,VARCHAR)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rotate_mobile_relay_refresh_token(UUID,VARCHAR,VARCHAR,VARCHAR)
  TO service_role;

COMMENT ON TABLE public.mobile_relay_devices IS
  'Device-scoped refresh-token hashes for short-lived mobile relay access credentials.';

COMMIT;
),
  previous_refresh_token_hash VARCHAR(64),
  previous_refresh_valid_until TIMESTAMPTZ,
  refresh_expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (store_id, device_id)
);

ALTER TABLE public.mobile_relay_devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mobile_relay_devices FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.mobile_relay_devices FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.mobile_relay_devices TO service_role;

CREATE OR REPLACE FUNCTION public.rotate_mobile_relay_refresh_token(
  p_store_id UUID,
  p_device_id VARCHAR(120),
  p_current_hash VARCHAR(64),
  p_next_hash VARCHAR(64)
)
RETURNS TABLE(user_id UUID, permissions JSONB)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_store_id IS NULL
     OR NULLIF(BTRIM(p_device_id),'') IS NULL
     OR p_current_hash IS NULL OR p_current_hash !~ '^[0-9a-f]{64}
     OR p_current_hash = p_next_hash THEN
    RAISE EXCEPTION 'Invalid relay refresh request';
  END IF;

  RETURN QUERY
  UPDATE public.mobile_relay_devices AS device
  SET refresh_token_hash=p_next_hash,
      updated_at=NOW()
  WHERE device.store_id=p_store_id
    AND device.device_id=p_device_id
    AND device.refresh_token_hash=p_current_hash
    AND device.revoked_at IS NULL
    AND device.refresh_expires_at>NOW()
  RETURNING device.user_id,device.permissions;
END;
$$;

REVOKE ALL ON FUNCTION public.rotate_mobile_relay_refresh_token(UUID,VARCHAR,VARCHAR,VARCHAR)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rotate_mobile_relay_refresh_token(UUID,VARCHAR,VARCHAR,VARCHAR)
  TO service_role;

COMMENT ON TABLE public.mobile_relay_devices IS
  'Device-scoped refresh-token hashes for short-lived mobile relay access credentials.';

COMMIT;

     OR p_next_hash IS NULL OR p_next_hash !~ '^[0-9a-f]{64}
     OR p_current_hash = p_next_hash THEN
    RAISE EXCEPTION 'Invalid relay refresh request';
  END IF;

  RETURN QUERY
  UPDATE public.mobile_relay_devices AS device
  SET refresh_token_hash=p_next_hash,
      updated_at=NOW()
  WHERE device.store_id=p_store_id
    AND device.device_id=p_device_id
    AND device.refresh_token_hash=p_current_hash
    AND device.revoked_at IS NULL
    AND device.refresh_expires_at>NOW()
  RETURNING device.user_id,device.permissions;
END;
$$;

REVOKE ALL ON FUNCTION public.rotate_mobile_relay_refresh_token(UUID,VARCHAR,VARCHAR,VARCHAR)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rotate_mobile_relay_refresh_token(UUID,VARCHAR,VARCHAR,VARCHAR)
  TO service_role;

COMMENT ON TABLE public.mobile_relay_devices IS
  'Device-scoped refresh-token hashes for short-lived mobile relay access credentials.';

COMMIT;

     OR p_current_hash = p_next_hash THEN
    RAISE EXCEPTION 'Invalid relay refresh request';
  END IF;

  RETURN QUERY
  UPDATE public.mobile_relay_devices AS device
  SET refresh_token_hash=p_next_hash,
      updated_at=NOW()
  WHERE device.store_id=p_store_id
    AND device.device_id=p_device_id
    AND device.refresh_token_hash=p_current_hash
    AND device.revoked_at IS NULL
    AND device.refresh_expires_at>NOW()
  RETURNING device.user_id,device.permissions;
END;
$$;

REVOKE ALL ON FUNCTION public.rotate_mobile_relay_refresh_token(UUID,VARCHAR,VARCHAR,VARCHAR)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rotate_mobile_relay_refresh_token(UUID,VARCHAR,VARCHAR,VARCHAR)
  TO service_role;

COMMENT ON TABLE public.mobile_relay_devices IS
  'Device-scoped refresh-token hashes for short-lived mobile relay access credentials.';

COMMIT;
