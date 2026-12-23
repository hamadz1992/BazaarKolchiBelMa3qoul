BEGIN;

ALTER TABLE public.cloud_devices ADD COLUMN IF NOT EXISTS signing_public_key text;
ALTER TABLE public.cloud_pairing_codes ADD COLUMN IF NOT EXISTS replace_device_id text;

DROP FUNCTION IF EXISTS public.redeem_mobile_pairing_atomic(text, text, text, text, text, text, timestamptz, timestamptz, text);

-- Keep the one-time code, device enrollment, and session creation in one
-- PostgreSQL transaction. The encrypted token response allows a lost HTTP
-- response to be retried without consuming the code twice or minting a second
-- session.
ALTER TABLE public.cloud_pairing_codes
  ADD COLUMN IF NOT EXISTS redemption_request_hash text,
  ADD COLUMN IF NOT EXISTS redemption_response_ciphertext text,
  ADD COLUMN IF NOT EXISTS redemption_retry_until timestamptz,
  ADD COLUMN IF NOT EXISTS redemption_session_id uuid
    REFERENCES public.cloud_sessions(id) ON DELETE SET NULL;

CREATE OR REPLACE FUNCTION public.redeem_mobile_pairing_atomic(
  p_code_hash text,
  p_request_hash text,
  p_device_id text,
  p_signing_public_key text,
  p_app_version text,
  p_access_token_hash text,
  p_refresh_token_hash text,
  p_expires_at timestamptz,
  p_refresh_expires_at timestamptz,
  p_response_ciphertext text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_pair public.cloud_pairing_codes%ROWTYPE;
  v_store public.cloud_stores%ROWTYPE;
  v_account public.cloud_accounts%ROWTYPE;
  v_device public.cloud_devices%ROWTYPE;
  v_session public.cloud_sessions%ROWTYPE;
  v_outcome text;
BEGIN
  IF p_code_hash IS NULL OR p_code_hash !~ '^[0-9a-f]{64}$'
     OR p_request_hash IS NULL OR p_request_hash !~ '^[0-9a-f]{64}$'
     OR p_device_id IS NULL OR length(p_device_id) NOT BETWEEN 8 AND 120
     OR p_signing_public_key IS NULL OR length(p_signing_public_key) NOT BETWEEN 200 AND 1200
     OR p_signing_public_key ~ '[^A-Za-z0-9_-]'
     OR p_access_token_hash IS NULL OR length(p_access_token_hash) <> 64 OR p_access_token_hash ~ '[^0-9a-f]'
     OR p_refresh_token_hash IS NULL OR p_refresh_token_hash !~ '^[0-9a-f]{64}$'
     OR p_expires_at IS NULL OR p_refresh_expires_at IS NULL
     OR p_response_ciphertext IS NULL OR length(p_response_ciphertext) > 8192 THEN
    RAISE EXCEPTION 'INVALID_PAIRING_REDEMPTION_INPUT';
  END IF;

  -- The code row is the serialization point for both first redemption and
  -- retries. A concurrent request waits, then observes the committed result.
  SELECT * INTO v_pair
  FROM public.cloud_pairing_codes
  WHERE code_hash = p_code_hash
  ORDER BY created_at DESC
  LIMIT 1
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'invalid');
  END IF;
  IF v_pair.used_at IS NULL AND v_pair.expires_at <= now() THEN
    RETURN jsonb_build_object('outcome', 'invalid');
  END IF;

  SELECT * INTO v_store
  FROM public.cloud_stores
  WHERE store_id = v_pair.store_id;

  SELECT * INTO v_account
  FROM public.cloud_accounts
  WHERE store_id = v_pair.store_id
    AND source_user_id = v_pair.source_user_id;

  IF v_store.store_id IS NULL OR v_store.status <> 'active'
     OR v_account.source_user_id IS NULL OR NOT v_account.active THEN
    RETURN jsonb_build_object('outcome', 'inactive');
  END IF;

  IF v_pair.used_at IS NOT NULL THEN
    IF v_pair.used_device_id IS DISTINCT FROM p_device_id
       OR v_pair.redemption_request_hash IS DISTINCT FROM p_request_hash
       OR v_pair.redemption_response_ciphertext IS NULL
       OR v_pair.redemption_retry_until IS NULL
       OR v_pair.redemption_retry_until <= now()
       OR v_pair.redemption_session_id IS NULL THEN
      RETURN jsonb_build_object('outcome', 'invalid');
    END IF;

    SELECT * INTO v_session
    FROM public.cloud_sessions
    WHERE id = v_pair.redemption_session_id
      AND revoked_at IS NULL
      AND refresh_expires_at > now();

    IF NOT FOUND THEN
      RETURN jsonb_build_object('outcome', 'inactive');
    END IF;

    RETURN jsonb_build_object(
      'outcome', 'replayed',
      'responseCiphertext', v_pair.redemption_response_ciphertext,
      'expiresAt', v_session.expires_at,
      'refreshExpiresAt', v_session.refresh_expires_at,
      'storeId', v_store.store_id,
      'storeName', v_store.display_name,
      'deviceId', p_device_id,
      'user', jsonb_build_object(
        'id', v_account.source_user_id,
        'name', v_account.display_name,
        'username', v_account.username
      ),
      'roles', COALESCE(v_account.roles, '[]'::jsonb),
      'permissions', COALESCE(v_account.permissions, '[]'::jsonb)
    );
  END IF;

  IF v_pair.redemption_request_hash IS NOT NULL
     OR v_pair.redemption_response_ciphertext IS NOT NULL
     OR v_pair.redemption_session_id IS NOT NULL THEN
    RETURN jsonb_build_object('outcome', 'invalid');
  END IF;

  SELECT * INTO v_device
  FROM public.cloud_devices
  WHERE store_id = v_store.store_id
    AND device_id = p_device_id
  FOR UPDATE;

  IF v_pair.replace_device_id IS NOT NULL THEN
    IF v_pair.replace_device_id = p_device_id THEN
      RETURN jsonb_build_object('outcome', 'invalid');
    END IF;
    SELECT * INTO v_device
    FROM public.cloud_devices
    WHERE store_id = v_store.store_id AND device_id = v_pair.replace_device_id
    FOR UPDATE;
    IF NOT FOUND OR v_device.status <> 'approved' OR v_device.platform <> 'android' THEN
      RETURN jsonb_build_object('outcome', 'invalid');
    END IF;
    UPDATE public.cloud_devices
    SET status = 'revoked', decided_at = now(), decided_by = v_account.source_user_id,
        decision_note = 'Replaced by an owner-approved new phone installation'
    WHERE store_id = v_store.store_id AND device_id = v_pair.replace_device_id;
    UPDATE public.cloud_sessions SET revoked_at = now()
    WHERE store_id = v_store.store_id AND device_id = v_pair.replace_device_id AND revoked_at IS NULL;
    UPDATE public.cloud_mobile_push_tokens SET active = false, updated_at = now()
    WHERE store_id = v_store.store_id AND device_id = v_pair.replace_device_id;
  END IF;

  SELECT * INTO v_device
  FROM public.cloud_devices
  WHERE store_id = v_store.store_id AND device_id = p_device_id
  FOR UPDATE;

  IF FOUND AND v_device.source_user_id IS DISTINCT FROM v_account.source_user_id THEN
    UPDATE public.cloud_sessions
    SET revoked_at = now()
    WHERE store_id = v_store.store_id
      AND device_id = p_device_id
      AND revoked_at IS NULL;

    UPDATE public.cloud_mobile_push_tokens
    SET active = false, updated_at = now()
    WHERE store_id = v_store.store_id
      AND device_id = p_device_id;
  END IF;

  INSERT INTO public.cloud_devices (
    store_id, device_id, platform, requested_at, first_seen_at,
    status, decided_at, decided_by, decision_note, last_seen_at,
    app_version, source_user_id, signing_public_key
  ) VALUES (
    v_store.store_id, p_device_id, 'android', now(), now(),
    'approved', now(), v_account.source_user_id,
    'Paired with a one-time code from Windows', now(),
    NULLIF(left(COALESCE(p_app_version, ''), 40), ''),
    v_account.source_user_id, p_signing_public_key
  )
  ON CONFLICT (store_id, device_id) DO UPDATE SET
    source_user_id = EXCLUDED.source_user_id,
    platform = EXCLUDED.platform,
    status = 'approved',
    decided_at = EXCLUDED.decided_at,
    decided_by = EXCLUDED.decided_by,
    decision_note = EXCLUDED.decision_note,
    last_seen_at = EXCLUDED.last_seen_at,
    app_version = EXCLUDED.app_version,
    signing_public_key = EXCLUDED.signing_public_key;

  INSERT INTO public.cloud_sessions (
    source_user_id, store_id, device_id,
    access_token_hash, refresh_token_hash,
    expires_at, refresh_expires_at
  ) VALUES (
    v_account.source_user_id, v_store.store_id, p_device_id,
    p_access_token_hash, p_refresh_token_hash,
    p_expires_at, p_refresh_expires_at
  )
  RETURNING * INTO v_session;

  UPDATE public.cloud_pairing_codes
  SET used_at = now(),
      used_device_id = p_device_id,
      redemption_request_hash = p_request_hash,
      redemption_response_ciphertext = p_response_ciphertext,
      redemption_retry_until = now() + interval '10 minutes',
      redemption_session_id = v_session.id
  WHERE id = v_pair.id;

  RETURN jsonb_build_object(
    'outcome', 'redeemed',
    'responseCiphertext', p_response_ciphertext,
    'expiresAt', v_session.expires_at,
    'refreshExpiresAt', v_session.refresh_expires_at,
    'storeId', v_store.store_id,
    'storeName', v_store.display_name,
    'deviceId', p_device_id,
    'user', jsonb_build_object(
      'id', v_account.source_user_id,
      'name', v_account.display_name,
      'username', v_account.username
    ),
    'roles', COALESCE(v_account.roles, '[]'::jsonb),
    'permissions', COALESCE(v_account.permissions, '[]'::jsonb)
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.redeem_mobile_pairing_atomic(
  text, text, text, text, text, text, text, timestamptz, timestamptz, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.redeem_mobile_pairing_atomic(
  text, text, text, text, text, text, text, timestamptz, timestamptz, text
) TO service_role;

COMMIT;

     OR p_access_token_hash IS NULL OR p_access_token_hash !~ '^[0-9a-f]{64}$'
     OR p_refresh_token_hash IS NULL OR p_refresh_token_hash !~ '^[0-9a-f]{64}$'
     OR p_expires_at IS NULL OR p_refresh_expires_at IS NULL
     OR p_response_ciphertext IS NULL OR length(p_response_ciphertext) > 8192 THEN
    RAISE EXCEPTION 'INVALID_PAIRING_REDEMPTION_INPUT';
  END IF;

  -- The code row is the serialization point for both first redemption and
  -- retries. A concurrent request waits, then observes the committed result.
  SELECT * INTO v_pair
  FROM public.cloud_pairing_codes
  WHERE code_hash = p_code_hash
  ORDER BY created_at DESC
  LIMIT 1
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'invalid');
  END IF;
  IF v_pair.used_at IS NULL AND v_pair.expires_at <= now() THEN
    RETURN jsonb_build_object('outcome', 'invalid');
  END IF;

  SELECT * INTO v_store
  FROM public.cloud_stores
  WHERE store_id = v_pair.store_id;

  SELECT * INTO v_account
  FROM public.cloud_accounts
  WHERE store_id = v_pair.store_id
    AND source_user_id = v_pair.source_user_id;

  IF v_store.store_id IS NULL OR v_store.status <> 'active'
     OR v_account.source_user_id IS NULL OR NOT v_account.active THEN
    RETURN jsonb_build_object('outcome', 'inactive');
  END IF;

  IF v_pair.used_at IS NOT NULL THEN
    IF v_pair.used_device_id IS DISTINCT FROM p_device_id
       OR v_pair.redemption_request_hash IS DISTINCT FROM p_request_hash
       OR v_pair.redemption_response_ciphertext IS NULL
       OR v_pair.redemption_retry_until IS NULL
       OR v_pair.redemption_retry_until <= now()
       OR v_pair.redemption_session_id IS NULL THEN
      RETURN jsonb_build_object('outcome', 'invalid');
    END IF;

    SELECT * INTO v_session
    FROM public.cloud_sessions
    WHERE id = v_pair.redemption_session_id
      AND revoked_at IS NULL
      AND refresh_expires_at > now();

    IF NOT FOUND THEN
      RETURN jsonb_build_object('outcome', 'inactive');
    END IF;

    RETURN jsonb_build_object(
      'outcome', 'replayed',
      'responseCiphertext', v_pair.redemption_response_ciphertext,
      'expiresAt', v_session.expires_at,
      'refreshExpiresAt', v_session.refresh_expires_at,
      'storeId', v_store.store_id,
      'storeName', v_store.display_name,
      'deviceId', p_device_id,
      'user', jsonb_build_object(
        'id', v_account.source_user_id,
        'name', v_account.display_name,
        'username', v_account.username
      ),
      'roles', COALESCE(v_account.roles, '[]'::jsonb),
      'permissions', COALESCE(v_account.permissions, '[]'::jsonb)
    );
  END IF;

  IF v_pair.redemption_request_hash IS NOT NULL
     OR v_pair.redemption_response_ciphertext IS NOT NULL
     OR v_pair.redemption_session_id IS NOT NULL THEN
    RETURN jsonb_build_object('outcome', 'invalid');
  END IF;

  SELECT * INTO v_device
  FROM public.cloud_devices
  WHERE store_id = v_store.store_id
    AND device_id = p_device_id
  FOR UPDATE;

  IF FOUND AND v_device.source_user_id IS DISTINCT FROM v_account.source_user_id THEN
    UPDATE public.cloud_sessions
    SET revoked_at = now()
    WHERE store_id = v_store.store_id
      AND device_id = p_device_id
      AND revoked_at IS NULL;

    UPDATE public.cloud_mobile_push_tokens
    SET active = false, updated_at = now()
    WHERE store_id = v_store.store_id
      AND device_id = p_device_id;
  END IF;

  INSERT INTO public.cloud_devices (
    store_id, device_id, platform, requested_at, first_seen_at,
    status, decided_at, decided_by, decision_note, last_seen_at,
    app_version, source_user_id
  ) VALUES (
    v_store.store_id, p_device_id, 'android', now(), now(),
    'approved', now(), v_account.source_user_id,
    'Paired with a one-time code from Windows', now(),
    NULLIF(left(COALESCE(p_app_version, ''), 40), ''),
    v_account.source_user_id
  )
  ON CONFLICT (store_id, device_id) DO UPDATE SET
    source_user_id = EXCLUDED.source_user_id,
    platform = EXCLUDED.platform,
    status = 'approved',
    decided_at = EXCLUDED.decided_at,
    decided_by = EXCLUDED.decided_by,
    decision_note = EXCLUDED.decision_note,
    last_seen_at = EXCLUDED.last_seen_at,
    app_version = EXCLUDED.app_version;

  INSERT INTO public.cloud_sessions (
    source_user_id, store_id, device_id,
    access_token_hash, refresh_token_hash,
    expires_at, refresh_expires_at
  ) VALUES (
    v_account.source_user_id, v_store.store_id, p_device_id,
    p_access_token_hash, p_refresh_token_hash,
    p_expires_at, p_refresh_expires_at
  )
  RETURNING * INTO v_session;

  UPDATE public.cloud_pairing_codes
  SET used_at = now(),
      used_device_id = p_device_id,
      redemption_request_hash = p_request_hash,
      redemption_response_ciphertext = p_response_ciphertext,
      redemption_retry_until = now() + interval '10 minutes',
      redemption_session_id = v_session.id
  WHERE id = v_pair.id;

  RETURN jsonb_build_object(
    'outcome', 'redeemed',
    'responseCiphertext', p_response_ciphertext,
    'expiresAt', v_session.expires_at,
    'refreshExpiresAt', v_session.refresh_expires_at,
    'storeId', v_store.store_id,
    'storeName', v_store.display_name,
    'deviceId', p_device_id,
    'user', jsonb_build_object(
      'id', v_account.source_user_id,
      'name', v_account.display_name,
      'username', v_account.username
    ),
    'roles', COALESCE(v_account.roles, '[]'::jsonb),
    'permissions', COALESCE(v_account.permissions, '[]'::jsonb)
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.redeem_mobile_pairing_atomic(
  text, text, text, text, text, text, timestamptz, timestamptz, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.redeem_mobile_pairing_atomic(
  text, text, text, text, text, text, timestamptz, timestamptz, text
) TO service_role;

COMMIT;

     OR p_access_token_hash !~ '^[0-9a-f]{64}$'
     OR p_refresh_token_hash IS NULL OR p_refresh_token_hash !~ '^[0-9a-f]{64}$'
     OR p_expires_at IS NULL OR p_refresh_expires_at IS NULL
     OR p_response_ciphertext IS NULL OR length(p_response_ciphertext) > 8192 THEN
    RAISE EXCEPTION 'INVALID_PAIRING_REDEMPTION_INPUT';
  END IF;

  -- The code row is the serialization point for both first redemption and
  -- retries. A concurrent request waits, then observes the committed result.
  SELECT * INTO v_pair
  FROM public.cloud_pairing_codes
  WHERE code_hash = p_code_hash
  ORDER BY created_at DESC
  LIMIT 1
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'invalid');
  END IF;
  IF v_pair.used_at IS NULL AND v_pair.expires_at <= now() THEN
    RETURN jsonb_build_object('outcome', 'invalid');
  END IF;

  SELECT * INTO v_store
  FROM public.cloud_stores
  WHERE store_id = v_pair.store_id;

  SELECT * INTO v_account
  FROM public.cloud_accounts
  WHERE store_id = v_pair.store_id
    AND source_user_id = v_pair.source_user_id;

  IF v_store.store_id IS NULL OR v_store.status <> 'active'
     OR v_account.source_user_id IS NULL OR NOT v_account.active THEN
    RETURN jsonb_build_object('outcome', 'inactive');
  END IF;

  IF v_pair.used_at IS NOT NULL THEN
    IF v_pair.used_device_id IS DISTINCT FROM p_device_id
       OR v_pair.redemption_request_hash IS DISTINCT FROM p_request_hash
       OR v_pair.redemption_response_ciphertext IS NULL
       OR v_pair.redemption_retry_until IS NULL
       OR v_pair.redemption_retry_until <= now()
       OR v_pair.redemption_session_id IS NULL THEN
      RETURN jsonb_build_object('outcome', 'invalid');
    END IF;

    SELECT * INTO v_session
    FROM public.cloud_sessions
    WHERE id = v_pair.redemption_session_id
      AND revoked_at IS NULL
      AND refresh_expires_at > now();

    IF NOT FOUND THEN
      RETURN jsonb_build_object('outcome', 'inactive');
    END IF;

    RETURN jsonb_build_object(
      'outcome', 'replayed',
      'responseCiphertext', v_pair.redemption_response_ciphertext,
      'expiresAt', v_session.expires_at,
      'refreshExpiresAt', v_session.refresh_expires_at,
      'storeId', v_store.store_id,
      'storeName', v_store.display_name,
      'deviceId', p_device_id,
      'user', jsonb_build_object(
        'id', v_account.source_user_id,
        'name', v_account.display_name,
        'username', v_account.username
      ),
      'roles', COALESCE(v_account.roles, '[]'::jsonb),
      'permissions', COALESCE(v_account.permissions, '[]'::jsonb)
    );
  END IF;

  IF v_pair.redemption_request_hash IS NOT NULL
     OR v_pair.redemption_response_ciphertext IS NOT NULL
     OR v_pair.redemption_session_id IS NOT NULL THEN
    RETURN jsonb_build_object('outcome', 'invalid');
  END IF;

  SELECT * INTO v_device
  FROM public.cloud_devices
  WHERE store_id = v_store.store_id
    AND device_id = p_device_id
  FOR UPDATE;

  IF v_pair.replace_device_id IS NOT NULL THEN
    IF v_pair.replace_device_id = p_device_id THEN
      RETURN jsonb_build_object('outcome', 'invalid');
    END IF;
    SELECT * INTO v_device
    FROM public.cloud_devices
    WHERE store_id = v_store.store_id AND device_id = v_pair.replace_device_id
    FOR UPDATE;
    IF NOT FOUND OR v_device.status <> 'approved' OR v_device.platform <> 'android' THEN
      RETURN jsonb_build_object('outcome', 'invalid');
    END IF;
    UPDATE public.cloud_devices
    SET status = 'revoked', decided_at = now(), decided_by = v_account.source_user_id,
        decision_note = 'Replaced by an owner-approved new phone installation'
    WHERE store_id = v_store.store_id AND device_id = v_pair.replace_device_id;
    UPDATE public.cloud_sessions SET revoked_at = now()
    WHERE store_id = v_store.store_id AND device_id = v_pair.replace_device_id AND revoked_at IS NULL;
    UPDATE public.cloud_mobile_push_tokens SET active = false, updated_at = now()
    WHERE store_id = v_store.store_id AND device_id = v_pair.replace_device_id;
  END IF;

  SELECT * INTO v_device
  FROM public.cloud_devices
  WHERE store_id = v_store.store_id AND device_id = p_device_id
  FOR UPDATE;

  IF FOUND AND v_device.source_user_id IS DISTINCT FROM v_account.source_user_id THEN
    UPDATE public.cloud_sessions
    SET revoked_at = now()
    WHERE store_id = v_store.store_id
      AND device_id = p_device_id
      AND revoked_at IS NULL;

    UPDATE public.cloud_mobile_push_tokens
    SET active = false, updated_at = now()
    WHERE store_id = v_store.store_id
      AND device_id = p_device_id;
  END IF;

  INSERT INTO public.cloud_devices (
    store_id, device_id, platform, requested_at, first_seen_at,
    status, decided_at, decided_by, decision_note, last_seen_at,
    app_version, source_user_id, signing_public_key
  ) VALUES (
    v_store.store_id, p_device_id, 'android', now(), now(),
    'approved', now(), v_account.source_user_id,
    'Paired with a one-time code from Windows', now(),
    NULLIF(left(COALESCE(p_app_version, ''), 40), ''),
    v_account.source_user_id, p_signing_public_key
  )
  ON CONFLICT (store_id, device_id) DO UPDATE SET
    source_user_id = EXCLUDED.source_user_id,
    platform = EXCLUDED.platform,
    status = 'approved',
    decided_at = EXCLUDED.decided_at,
    decided_by = EXCLUDED.decided_by,
    decision_note = EXCLUDED.decision_note,
    last_seen_at = EXCLUDED.last_seen_at,
    app_version = EXCLUDED.app_version,
    signing_public_key = EXCLUDED.signing_public_key;

  INSERT INTO public.cloud_sessions (
    source_user_id, store_id, device_id,
    access_token_hash, refresh_token_hash,
    expires_at, refresh_expires_at
  ) VALUES (
    v_account.source_user_id, v_store.store_id, p_device_id,
    p_access_token_hash, p_refresh_token_hash,
    p_expires_at, p_refresh_expires_at
  )
  RETURNING * INTO v_session;

  UPDATE public.cloud_pairing_codes
  SET used_at = now(),
      used_device_id = p_device_id,
      redemption_request_hash = p_request_hash,
      redemption_response_ciphertext = p_response_ciphertext,
      redemption_retry_until = now() + interval '10 minutes',
      redemption_session_id = v_session.id
  WHERE id = v_pair.id;

  RETURN jsonb_build_object(
    'outcome', 'redeemed',
    'responseCiphertext', p_response_ciphertext,
    'expiresAt', v_session.expires_at,
    'refreshExpiresAt', v_session.refresh_expires_at,
    'storeId', v_store.store_id,
    'storeName', v_store.display_name,
    'deviceId', p_device_id,
    'user', jsonb_build_object(
      'id', v_account.source_user_id,
      'name', v_account.display_name,
      'username', v_account.username
    ),
    'roles', COALESCE(v_account.roles, '[]'::jsonb),
    'permissions', COALESCE(v_account.permissions, '[]'::jsonb)
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.redeem_mobile_pairing_atomic(
  text, text, text, text, text, text, text, timestamptz, timestamptz, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.redeem_mobile_pairing_atomic(
  text, text, text, text, text, text, text, timestamptz, timestamptz, text
) TO service_role;

COMMIT;

     OR p_access_token_hash IS NULL OR p_access_token_hash !~ '^[0-9a-f]{64}$'
     OR p_refresh_token_hash IS NULL OR p_refresh_token_hash !~ '^[0-9a-f]{64}$'
     OR p_expires_at IS NULL OR p_refresh_expires_at IS NULL
     OR p_response_ciphertext IS NULL OR length(p_response_ciphertext) > 8192 THEN
    RAISE EXCEPTION 'INVALID_PAIRING_REDEMPTION_INPUT';
  END IF;

  -- The code row is the serialization point for both first redemption and
  -- retries. A concurrent request waits, then observes the committed result.
  SELECT * INTO v_pair
  FROM public.cloud_pairing_codes
  WHERE code_hash = p_code_hash
  ORDER BY created_at DESC
  LIMIT 1
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'invalid');
  END IF;
  IF v_pair.used_at IS NULL AND v_pair.expires_at <= now() THEN
    RETURN jsonb_build_object('outcome', 'invalid');
  END IF;

  SELECT * INTO v_store
  FROM public.cloud_stores
  WHERE store_id = v_pair.store_id;

  SELECT * INTO v_account
  FROM public.cloud_accounts
  WHERE store_id = v_pair.store_id
    AND source_user_id = v_pair.source_user_id;

  IF v_store.store_id IS NULL OR v_store.status <> 'active'
     OR v_account.source_user_id IS NULL OR NOT v_account.active THEN
    RETURN jsonb_build_object('outcome', 'inactive');
  END IF;

  IF v_pair.used_at IS NOT NULL THEN
    IF v_pair.used_device_id IS DISTINCT FROM p_device_id
       OR v_pair.redemption_request_hash IS DISTINCT FROM p_request_hash
       OR v_pair.redemption_response_ciphertext IS NULL
       OR v_pair.redemption_retry_until IS NULL
       OR v_pair.redemption_retry_until <= now()
       OR v_pair.redemption_session_id IS NULL THEN
      RETURN jsonb_build_object('outcome', 'invalid');
    END IF;

    SELECT * INTO v_session
    FROM public.cloud_sessions
    WHERE id = v_pair.redemption_session_id
      AND revoked_at IS NULL
      AND refresh_expires_at > now();

    IF NOT FOUND THEN
      RETURN jsonb_build_object('outcome', 'inactive');
    END IF;

    RETURN jsonb_build_object(
      'outcome', 'replayed',
      'responseCiphertext', v_pair.redemption_response_ciphertext,
      'expiresAt', v_session.expires_at,
      'refreshExpiresAt', v_session.refresh_expires_at,
      'storeId', v_store.store_id,
      'storeName', v_store.display_name,
      'deviceId', p_device_id,
      'user', jsonb_build_object(
        'id', v_account.source_user_id,
        'name', v_account.display_name,
        'username', v_account.username
      ),
      'roles', COALESCE(v_account.roles, '[]'::jsonb),
      'permissions', COALESCE(v_account.permissions, '[]'::jsonb)
    );
  END IF;

  IF v_pair.redemption_request_hash IS NOT NULL
     OR v_pair.redemption_response_ciphertext IS NOT NULL
     OR v_pair.redemption_session_id IS NOT NULL THEN
    RETURN jsonb_build_object('outcome', 'invalid');
  END IF;

  SELECT * INTO v_device
  FROM public.cloud_devices
  WHERE store_id = v_store.store_id
    AND device_id = p_device_id
  FOR UPDATE;

  IF FOUND AND v_device.source_user_id IS DISTINCT FROM v_account.source_user_id THEN
    UPDATE public.cloud_sessions
    SET revoked_at = now()
    WHERE store_id = v_store.store_id
      AND device_id = p_device_id
      AND revoked_at IS NULL;

    UPDATE public.cloud_mobile_push_tokens
    SET active = false, updated_at = now()
    WHERE store_id = v_store.store_id
      AND device_id = p_device_id;
  END IF;

  INSERT INTO public.cloud_devices (
    store_id, device_id, platform, requested_at, first_seen_at,
    status, decided_at, decided_by, decision_note, last_seen_at,
    app_version, source_user_id
  ) VALUES (
    v_store.store_id, p_device_id, 'android', now(), now(),
    'approved', now(), v_account.source_user_id,
    'Paired with a one-time code from Windows', now(),
    NULLIF(left(COALESCE(p_app_version, ''), 40), ''),
    v_account.source_user_id
  )
  ON CONFLICT (store_id, device_id) DO UPDATE SET
    source_user_id = EXCLUDED.source_user_id,
    platform = EXCLUDED.platform,
    status = 'approved',
    decided_at = EXCLUDED.decided_at,
    decided_by = EXCLUDED.decided_by,
    decision_note = EXCLUDED.decision_note,
    last_seen_at = EXCLUDED.last_seen_at,
    app_version = EXCLUDED.app_version;

  INSERT INTO public.cloud_sessions (
    source_user_id, store_id, device_id,
    access_token_hash, refresh_token_hash,
    expires_at, refresh_expires_at
  ) VALUES (
    v_account.source_user_id, v_store.store_id, p_device_id,
    p_access_token_hash, p_refresh_token_hash,
    p_expires_at, p_refresh_expires_at
  )
  RETURNING * INTO v_session;

  UPDATE public.cloud_pairing_codes
  SET used_at = now(),
      used_device_id = p_device_id,
      redemption_request_hash = p_request_hash,
      redemption_response_ciphertext = p_response_ciphertext,
      redemption_retry_until = now() + interval '10 minutes',
      redemption_session_id = v_session.id
  WHERE id = v_pair.id;

  RETURN jsonb_build_object(
    'outcome', 'redeemed',
    'responseCiphertext', p_response_ciphertext,
    'expiresAt', v_session.expires_at,
    'refreshExpiresAt', v_session.refresh_expires_at,
    'storeId', v_store.store_id,
    'storeName', v_store.display_name,
    'deviceId', p_device_id,
    'user', jsonb_build_object(
      'id', v_account.source_user_id,
      'name', v_account.display_name,
      'username', v_account.username
    ),
    'roles', COALESCE(v_account.roles, '[]'::jsonb),
    'permissions', COALESCE(v_account.permissions, '[]'::jsonb)
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.redeem_mobile_pairing_atomic(
  text, text, text, text, text, text, timestamptz, timestamptz, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.redeem_mobile_pairing_atomic(
  text, text, text, text, text, text, timestamptz, timestamptz, text
) TO service_role;

COMMIT;

     OR p_access_token_hash IS NULL OR p_access_token_hash !~ '^[0-9a-f]{64}
     OR p_refresh_token_hash IS NULL OR p_refresh_token_hash !~ '^[0-9a-f]{64}$'
     OR p_expires_at IS NULL OR p_refresh_expires_at IS NULL
     OR p_response_ciphertext IS NULL OR length(p_response_ciphertext) > 8192 THEN
    RAISE EXCEPTION 'INVALID_PAIRING_REDEMPTION_INPUT';
  END IF;

  -- The code row is the serialization point for both first redemption and
  -- retries. A concurrent request waits, then observes the committed result.
  SELECT * INTO v_pair
  FROM public.cloud_pairing_codes
  WHERE code_hash = p_code_hash
  ORDER BY created_at DESC
  LIMIT 1
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'invalid');
  END IF;
  IF v_pair.used_at IS NULL AND v_pair.expires_at <= now() THEN
    RETURN jsonb_build_object('outcome', 'invalid');
  END IF;

  SELECT * INTO v_store
  FROM public.cloud_stores
  WHERE store_id = v_pair.store_id;

  SELECT * INTO v_account
  FROM public.cloud_accounts
  WHERE store_id = v_pair.store_id
    AND source_user_id = v_pair.source_user_id;

  IF v_store.store_id IS NULL OR v_store.status <> 'active'
     OR v_account.source_user_id IS NULL OR NOT v_account.active THEN
    RETURN jsonb_build_object('outcome', 'inactive');
  END IF;

  IF v_pair.used_at IS NOT NULL THEN
    IF v_pair.used_device_id IS DISTINCT FROM p_device_id
       OR v_pair.redemption_request_hash IS DISTINCT FROM p_request_hash
       OR v_pair.redemption_response_ciphertext IS NULL
       OR v_pair.redemption_retry_until IS NULL
       OR v_pair.redemption_retry_until <= now()
       OR v_pair.redemption_session_id IS NULL THEN
      RETURN jsonb_build_object('outcome', 'invalid');
    END IF;

    SELECT * INTO v_session
    FROM public.cloud_sessions
    WHERE id = v_pair.redemption_session_id
      AND revoked_at IS NULL
      AND refresh_expires_at > now();

    IF NOT FOUND THEN
      RETURN jsonb_build_object('outcome', 'inactive');
    END IF;

    RETURN jsonb_build_object(
      'outcome', 'replayed',
      'responseCiphertext', v_pair.redemption_response_ciphertext,
      'expiresAt', v_session.expires_at,
      'refreshExpiresAt', v_session.refresh_expires_at,
      'storeId', v_store.store_id,
      'storeName', v_store.display_name,
      'deviceId', p_device_id,
      'user', jsonb_build_object(
        'id', v_account.source_user_id,
        'name', v_account.display_name,
        'username', v_account.username
      ),
      'roles', COALESCE(v_account.roles, '[]'::jsonb),
      'permissions', COALESCE(v_account.permissions, '[]'::jsonb)
    );
  END IF;

  IF v_pair.redemption_request_hash IS NOT NULL
     OR v_pair.redemption_response_ciphertext IS NOT NULL
     OR v_pair.redemption_session_id IS NOT NULL THEN
    RETURN jsonb_build_object('outcome', 'invalid');
  END IF;

  SELECT * INTO v_device
  FROM public.cloud_devices
  WHERE store_id = v_store.store_id
    AND device_id = p_device_id
  FOR UPDATE;

  IF v_pair.replace_device_id IS NOT NULL THEN
    IF v_pair.replace_device_id = p_device_id THEN
      RETURN jsonb_build_object('outcome', 'invalid');
    END IF;
    SELECT * INTO v_device
    FROM public.cloud_devices
    WHERE store_id = v_store.store_id AND device_id = v_pair.replace_device_id
    FOR UPDATE;
    IF NOT FOUND OR v_device.status <> 'approved' OR v_device.platform <> 'android' THEN
      RETURN jsonb_build_object('outcome', 'invalid');
    END IF;
    UPDATE public.cloud_devices
    SET status = 'revoked', decided_at = now(), decided_by = v_account.source_user_id,
        decision_note = 'Replaced by an owner-approved new phone installation'
    WHERE store_id = v_store.store_id AND device_id = v_pair.replace_device_id;
    UPDATE public.cloud_sessions SET revoked_at = now()
    WHERE store_id = v_store.store_id AND device_id = v_pair.replace_device_id AND revoked_at IS NULL;
    UPDATE public.cloud_mobile_push_tokens SET active = false, updated_at = now()
    WHERE store_id = v_store.store_id AND device_id = v_pair.replace_device_id;
  END IF;

  SELECT * INTO v_device
  FROM public.cloud_devices
  WHERE store_id = v_store.store_id AND device_id = p_device_id
  FOR UPDATE;

  IF FOUND AND v_device.source_user_id IS DISTINCT FROM v_account.source_user_id THEN
    UPDATE public.cloud_sessions
    SET revoked_at = now()
    WHERE store_id = v_store.store_id
      AND device_id = p_device_id
      AND revoked_at IS NULL;

    UPDATE public.cloud_mobile_push_tokens
    SET active = false, updated_at = now()
    WHERE store_id = v_store.store_id
      AND device_id = p_device_id;
  END IF;

  INSERT INTO public.cloud_devices (
    store_id, device_id, platform, requested_at, first_seen_at,
    status, decided_at, decided_by, decision_note, last_seen_at,
    app_version, source_user_id, signing_public_key
  ) VALUES (
    v_store.store_id, p_device_id, 'android', now(), now(),
    'approved', now(), v_account.source_user_id,
    'Paired with a one-time code from Windows', now(),
    NULLIF(left(COALESCE(p_app_version, ''), 40), ''),
    v_account.source_user_id, p_signing_public_key
  )
  ON CONFLICT (store_id, device_id) DO UPDATE SET
    source_user_id = EXCLUDED.source_user_id,
    platform = EXCLUDED.platform,
    status = 'approved',
    decided_at = EXCLUDED.decided_at,
    decided_by = EXCLUDED.decided_by,
    decision_note = EXCLUDED.decision_note,
    last_seen_at = EXCLUDED.last_seen_at,
    app_version = EXCLUDED.app_version,
    signing_public_key = EXCLUDED.signing_public_key;

  INSERT INTO public.cloud_sessions (
    source_user_id, store_id, device_id,
    access_token_hash, refresh_token_hash,
    expires_at, refresh_expires_at
  ) VALUES (
    v_account.source_user_id, v_store.store_id, p_device_id,
    p_access_token_hash, p_refresh_token_hash,
    p_expires_at, p_refresh_expires_at
  )
  RETURNING * INTO v_session;

  UPDATE public.cloud_pairing_codes
  SET used_at = now(),
      used_device_id = p_device_id,
      redemption_request_hash = p_request_hash,
      redemption_response_ciphertext = p_response_ciphertext,
      redemption_retry_until = now() + interval '10 minutes',
      redemption_session_id = v_session.id
  WHERE id = v_pair.id;

  RETURN jsonb_build_object(
    'outcome', 'redeemed',
    'responseCiphertext', p_response_ciphertext,
    'expiresAt', v_session.expires_at,
    'refreshExpiresAt', v_session.refresh_expires_at,
    'storeId', v_store.store_id,
    'storeName', v_store.display_name,
    'deviceId', p_device_id,
    'user', jsonb_build_object(
      'id', v_account.source_user_id,
      'name', v_account.display_name,
      'username', v_account.username
    ),
    'roles', COALESCE(v_account.roles, '[]'::jsonb),
    'permissions', COALESCE(v_account.permissions, '[]'::jsonb)
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.redeem_mobile_pairing_atomic(
  text, text, text, text, text, text, text, timestamptz, timestamptz, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.redeem_mobile_pairing_atomic(
  text, text, text, text, text, text, text, timestamptz, timestamptz, text
) TO service_role;

COMMIT;

     OR p_access_token_hash IS NULL OR p_access_token_hash !~ '^[0-9a-f]{64}$'
     OR p_refresh_token_hash IS NULL OR p_refresh_token_hash !~ '^[0-9a-f]{64}$'
     OR p_expires_at IS NULL OR p_refresh_expires_at IS NULL
     OR p_response_ciphertext IS NULL OR length(p_response_ciphertext) > 8192 THEN
    RAISE EXCEPTION 'INVALID_PAIRING_REDEMPTION_INPUT';
  END IF;

  -- The code row is the serialization point for both first redemption and
  -- retries. A concurrent request waits, then observes the committed result.
  SELECT * INTO v_pair
  FROM public.cloud_pairing_codes
  WHERE code_hash = p_code_hash
  ORDER BY created_at DESC
  LIMIT 1
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'invalid');
  END IF;
  IF v_pair.used_at IS NULL AND v_pair.expires_at <= now() THEN
    RETURN jsonb_build_object('outcome', 'invalid');
  END IF;

  SELECT * INTO v_store
  FROM public.cloud_stores
  WHERE store_id = v_pair.store_id;

  SELECT * INTO v_account
  FROM public.cloud_accounts
  WHERE store_id = v_pair.store_id
    AND source_user_id = v_pair.source_user_id;

  IF v_store.store_id IS NULL OR v_store.status <> 'active'
     OR v_account.source_user_id IS NULL OR NOT v_account.active THEN
    RETURN jsonb_build_object('outcome', 'inactive');
  END IF;

  IF v_pair.used_at IS NOT NULL THEN
    IF v_pair.used_device_id IS DISTINCT FROM p_device_id
       OR v_pair.redemption_request_hash IS DISTINCT FROM p_request_hash
       OR v_pair.redemption_response_ciphertext IS NULL
       OR v_pair.redemption_retry_until IS NULL
       OR v_pair.redemption_retry_until <= now()
       OR v_pair.redemption_session_id IS NULL THEN
      RETURN jsonb_build_object('outcome', 'invalid');
    END IF;

    SELECT * INTO v_session
    FROM public.cloud_sessions
    WHERE id = v_pair.redemption_session_id
      AND revoked_at IS NULL
      AND refresh_expires_at > now();

    IF NOT FOUND THEN
      RETURN jsonb_build_object('outcome', 'inactive');
    END IF;

    RETURN jsonb_build_object(
      'outcome', 'replayed',
      'responseCiphertext', v_pair.redemption_response_ciphertext,
      'expiresAt', v_session.expires_at,
      'refreshExpiresAt', v_session.refresh_expires_at,
      'storeId', v_store.store_id,
      'storeName', v_store.display_name,
      'deviceId', p_device_id,
      'user', jsonb_build_object(
        'id', v_account.source_user_id,
        'name', v_account.display_name,
        'username', v_account.username
      ),
      'roles', COALESCE(v_account.roles, '[]'::jsonb),
      'permissions', COALESCE(v_account.permissions, '[]'::jsonb)
    );
  END IF;

  IF v_pair.redemption_request_hash IS NOT NULL
     OR v_pair.redemption_response_ciphertext IS NOT NULL
     OR v_pair.redemption_session_id IS NOT NULL THEN
    RETURN jsonb_build_object('outcome', 'invalid');
  END IF;

  SELECT * INTO v_device
  FROM public.cloud_devices
  WHERE store_id = v_store.store_id
    AND device_id = p_device_id
  FOR UPDATE;

  IF FOUND AND v_device.source_user_id IS DISTINCT FROM v_account.source_user_id THEN
    UPDATE public.cloud_sessions
    SET revoked_at = now()
    WHERE store_id = v_store.store_id
      AND device_id = p_device_id
      AND revoked_at IS NULL;

    UPDATE public.cloud_mobile_push_tokens
    SET active = false, updated_at = now()
    WHERE store_id = v_store.store_id
      AND device_id = p_device_id;
  END IF;

  INSERT INTO public.cloud_devices (
    store_id, device_id, platform, requested_at, first_seen_at,
    status, decided_at, decided_by, decision_note, last_seen_at,
    app_version, source_user_id
  ) VALUES (
    v_store.store_id, p_device_id, 'android', now(), now(),
    'approved', now(), v_account.source_user_id,
    'Paired with a one-time code from Windows', now(),
    NULLIF(left(COALESCE(p_app_version, ''), 40), ''),
    v_account.source_user_id
  )
  ON CONFLICT (store_id, device_id) DO UPDATE SET
    source_user_id = EXCLUDED.source_user_id,
    platform = EXCLUDED.platform,
    status = 'approved',
    decided_at = EXCLUDED.decided_at,
    decided_by = EXCLUDED.decided_by,
    decision_note = EXCLUDED.decision_note,
    last_seen_at = EXCLUDED.last_seen_at,
    app_version = EXCLUDED.app_version;

  INSERT INTO public.cloud_sessions (
    source_user_id, store_id, device_id,
    access_token_hash, refresh_token_hash,
    expires_at, refresh_expires_at
  ) VALUES (
    v_account.source_user_id, v_store.store_id, p_device_id,
    p_access_token_hash, p_refresh_token_hash,
    p_expires_at, p_refresh_expires_at
  )
  RETURNING * INTO v_session;

  UPDATE public.cloud_pairing_codes
  SET used_at = now(),
      used_device_id = p_device_id,
      redemption_request_hash = p_request_hash,
      redemption_response_ciphertext = p_response_ciphertext,
      redemption_retry_until = now() + interval '10 minutes',
      redemption_session_id = v_session.id
  WHERE id = v_pair.id;

  RETURN jsonb_build_object(
    'outcome', 'redeemed',
    'responseCiphertext', p_response_ciphertext,
    'expiresAt', v_session.expires_at,
    'refreshExpiresAt', v_session.refresh_expires_at,
    'storeId', v_store.store_id,
    'storeName', v_store.display_name,
    'deviceId', p_device_id,
    'user', jsonb_build_object(
      'id', v_account.source_user_id,
      'name', v_account.display_name,
      'username', v_account.username
    ),
    'roles', COALESCE(v_account.roles, '[]'::jsonb),
    'permissions', COALESCE(v_account.permissions, '[]'::jsonb)
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.redeem_mobile_pairing_atomic(
  text, text, text, text, text, text, timestamptz, timestamptz, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.redeem_mobile_pairing_atomic(
  text, text, text, text, text, text, timestamptz, timestamptz, text
) TO service_role;

COMMIT;

     OR p_access_token_hash !~ '^[0-9a-f]{64}$'
     OR p_refresh_token_hash IS NULL OR p_refresh_token_hash !~ '^[0-9a-f]{64}$'
     OR p_expires_at IS NULL OR p_refresh_expires_at IS NULL
     OR p_response_ciphertext IS NULL OR length(p_response_ciphertext) > 8192 THEN
    RAISE EXCEPTION 'INVALID_PAIRING_REDEMPTION_INPUT';
  END IF;

  -- The code row is the serialization point for both first redemption and
  -- retries. A concurrent request waits, then observes the committed result.
  SELECT * INTO v_pair
  FROM public.cloud_pairing_codes
  WHERE code_hash = p_code_hash
  ORDER BY created_at DESC
  LIMIT 1
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'invalid');
  END IF;
  IF v_pair.used_at IS NULL AND v_pair.expires_at <= now() THEN
    RETURN jsonb_build_object('outcome', 'invalid');
  END IF;

  SELECT * INTO v_store
  FROM public.cloud_stores
  WHERE store_id = v_pair.store_id;

  SELECT * INTO v_account
  FROM public.cloud_accounts
  WHERE store_id = v_pair.store_id
    AND source_user_id = v_pair.source_user_id;

  IF v_store.store_id IS NULL OR v_store.status <> 'active'
     OR v_account.source_user_id IS NULL OR NOT v_account.active THEN
    RETURN jsonb_build_object('outcome', 'inactive');
  END IF;

  IF v_pair.used_at IS NOT NULL THEN
    IF v_pair.used_device_id IS DISTINCT FROM p_device_id
       OR v_pair.redemption_request_hash IS DISTINCT FROM p_request_hash
       OR v_pair.redemption_response_ciphertext IS NULL
       OR v_pair.redemption_retry_until IS NULL
       OR v_pair.redemption_retry_until <= now()
       OR v_pair.redemption_session_id IS NULL THEN
      RETURN jsonb_build_object('outcome', 'invalid');
    END IF;

    SELECT * INTO v_session
    FROM public.cloud_sessions
    WHERE id = v_pair.redemption_session_id
      AND revoked_at IS NULL
      AND refresh_expires_at > now();

    IF NOT FOUND THEN
      RETURN jsonb_build_object('outcome', 'inactive');
    END IF;

    RETURN jsonb_build_object(
      'outcome', 'replayed',
      'responseCiphertext', v_pair.redemption_response_ciphertext,
      'expiresAt', v_session.expires_at,
      'refreshExpiresAt', v_session.refresh_expires_at,
      'storeId', v_store.store_id,
      'storeName', v_store.display_name,
      'deviceId', p_device_id,
      'user', jsonb_build_object(
        'id', v_account.source_user_id,
        'name', v_account.display_name,
        'username', v_account.username
      ),
      'roles', COALESCE(v_account.roles, '[]'::jsonb),
      'permissions', COALESCE(v_account.permissions, '[]'::jsonb)
    );
  END IF;

  IF v_pair.redemption_request_hash IS NOT NULL
     OR v_pair.redemption_response_ciphertext IS NOT NULL
     OR v_pair.redemption_session_id IS NOT NULL THEN
    RETURN jsonb_build_object('outcome', 'invalid');
  END IF;

  SELECT * INTO v_device
  FROM public.cloud_devices
  WHERE store_id = v_store.store_id
    AND device_id = p_device_id
  FOR UPDATE;

  IF v_pair.replace_device_id IS NOT NULL THEN
    IF v_pair.replace_device_id = p_device_id THEN
      RETURN jsonb_build_object('outcome', 'invalid');
    END IF;
    SELECT * INTO v_device
    FROM public.cloud_devices
    WHERE store_id = v_store.store_id AND device_id = v_pair.replace_device_id
    FOR UPDATE;
    IF NOT FOUND OR v_device.status <> 'approved' OR v_device.platform <> 'android' THEN
      RETURN jsonb_build_object('outcome', 'invalid');
    END IF;
    UPDATE public.cloud_devices
    SET status = 'revoked', decided_at = now(), decided_by = v_account.source_user_id,
        decision_note = 'Replaced by an owner-approved new phone installation'
    WHERE store_id = v_store.store_id AND device_id = v_pair.replace_device_id;
    UPDATE public.cloud_sessions SET revoked_at = now()
    WHERE store_id = v_store.store_id AND device_id = v_pair.replace_device_id AND revoked_at IS NULL;
    UPDATE public.cloud_mobile_push_tokens SET active = false, updated_at = now()
    WHERE store_id = v_store.store_id AND device_id = v_pair.replace_device_id;
  END IF;

  SELECT * INTO v_device
  FROM public.cloud_devices
  WHERE store_id = v_store.store_id AND device_id = p_device_id
  FOR UPDATE;

  IF FOUND AND v_device.source_user_id IS DISTINCT FROM v_account.source_user_id THEN
    UPDATE public.cloud_sessions
    SET revoked_at = now()
    WHERE store_id = v_store.store_id
      AND device_id = p_device_id
      AND revoked_at IS NULL;

    UPDATE public.cloud_mobile_push_tokens
    SET active = false, updated_at = now()
    WHERE store_id = v_store.store_id
      AND device_id = p_device_id;
  END IF;

  INSERT INTO public.cloud_devices (
    store_id, device_id, platform, requested_at, first_seen_at,
    status, decided_at, decided_by, decision_note, last_seen_at,
    app_version, source_user_id, signing_public_key
  ) VALUES (
    v_store.store_id, p_device_id, 'android', now(), now(),
    'approved', now(), v_account.source_user_id,
    'Paired with a one-time code from Windows', now(),
    NULLIF(left(COALESCE(p_app_version, ''), 40), ''),
    v_account.source_user_id, p_signing_public_key
  )
  ON CONFLICT (store_id, device_id) DO UPDATE SET
    source_user_id = EXCLUDED.source_user_id,
    platform = EXCLUDED.platform,
    status = 'approved',
    decided_at = EXCLUDED.decided_at,
    decided_by = EXCLUDED.decided_by,
    decision_note = EXCLUDED.decision_note,
    last_seen_at = EXCLUDED.last_seen_at,
    app_version = EXCLUDED.app_version,
    signing_public_key = EXCLUDED.signing_public_key;

  INSERT INTO public.cloud_sessions (
    source_user_id, store_id, device_id,
    access_token_hash, refresh_token_hash,
    expires_at, refresh_expires_at
  ) VALUES (
    v_account.source_user_id, v_store.store_id, p_device_id,
    p_access_token_hash, p_refresh_token_hash,
    p_expires_at, p_refresh_expires_at
  )
  RETURNING * INTO v_session;

  UPDATE public.cloud_pairing_codes
  SET used_at = now(),
      used_device_id = p_device_id,
      redemption_request_hash = p_request_hash,
      redemption_response_ciphertext = p_response_ciphertext,
      redemption_retry_until = now() + interval '10 minutes',
      redemption_session_id = v_session.id
  WHERE id = v_pair.id;

  RETURN jsonb_build_object(
    'outcome', 'redeemed',
    'responseCiphertext', p_response_ciphertext,
    'expiresAt', v_session.expires_at,
    'refreshExpiresAt', v_session.refresh_expires_at,
    'storeId', v_store.store_id,
    'storeName', v_store.display_name,
    'deviceId', p_device_id,
    'user', jsonb_build_object(
      'id', v_account.source_user_id,
      'name', v_account.display_name,
      'username', v_account.username
    ),
    'roles', COALESCE(v_account.roles, '[]'::jsonb),
    'permissions', COALESCE(v_account.permissions, '[]'::jsonb)
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.redeem_mobile_pairing_atomic(
  text, text, text, text, text, text, text, timestamptz, timestamptz, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.redeem_mobile_pairing_atomic(
  text, text, text, text, text, text, text, timestamptz, timestamptz, text
) TO service_role;

COMMIT;

     OR p_access_token_hash IS NULL OR p_access_token_hash !~ '^[0-9a-f]{64}$'
     OR p_refresh_token_hash IS NULL OR p_refresh_token_hash !~ '^[0-9a-f]{64}$'
     OR p_expires_at IS NULL OR p_refresh_expires_at IS NULL
     OR p_response_ciphertext IS NULL OR length(p_response_ciphertext) > 8192 THEN
    RAISE EXCEPTION 'INVALID_PAIRING_REDEMPTION_INPUT';
  END IF;

  -- The code row is the serialization point for both first redemption and
  -- retries. A concurrent request waits, then observes the committed result.
  SELECT * INTO v_pair
  FROM public.cloud_pairing_codes
  WHERE code_hash = p_code_hash
  ORDER BY created_at DESC
  LIMIT 1
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'invalid');
  END IF;
  IF v_pair.used_at IS NULL AND v_pair.expires_at <= now() THEN
    RETURN jsonb_build_object('outcome', 'invalid');
  END IF;

  SELECT * INTO v_store
  FROM public.cloud_stores
  WHERE store_id = v_pair.store_id;

  SELECT * INTO v_account
  FROM public.cloud_accounts
  WHERE store_id = v_pair.store_id
    AND source_user_id = v_pair.source_user_id;

  IF v_store.store_id IS NULL OR v_store.status <> 'active'
     OR v_account.source_user_id IS NULL OR NOT v_account.active THEN
    RETURN jsonb_build_object('outcome', 'inactive');
  END IF;

  IF v_pair.used_at IS NOT NULL THEN
    IF v_pair.used_device_id IS DISTINCT FROM p_device_id
       OR v_pair.redemption_request_hash IS DISTINCT FROM p_request_hash
       OR v_pair.redemption_response_ciphertext IS NULL
       OR v_pair.redemption_retry_until IS NULL
       OR v_pair.redemption_retry_until <= now()
       OR v_pair.redemption_session_id IS NULL THEN
      RETURN jsonb_build_object('outcome', 'invalid');
    END IF;

    SELECT * INTO v_session
    FROM public.cloud_sessions
    WHERE id = v_pair.redemption_session_id
      AND revoked_at IS NULL
      AND refresh_expires_at > now();

    IF NOT FOUND THEN
      RETURN jsonb_build_object('outcome', 'inactive');
    END IF;

    RETURN jsonb_build_object(
      'outcome', 'replayed',
      'responseCiphertext', v_pair.redemption_response_ciphertext,
      'expiresAt', v_session.expires_at,
      'refreshExpiresAt', v_session.refresh_expires_at,
      'storeId', v_store.store_id,
      'storeName', v_store.display_name,
      'deviceId', p_device_id,
      'user', jsonb_build_object(
        'id', v_account.source_user_id,
        'name', v_account.display_name,
        'username', v_account.username
      ),
      'roles', COALESCE(v_account.roles, '[]'::jsonb),
      'permissions', COALESCE(v_account.permissions, '[]'::jsonb)
    );
  END IF;

  IF v_pair.redemption_request_hash IS NOT NULL
     OR v_pair.redemption_response_ciphertext IS NOT NULL
     OR v_pair.redemption_session_id IS NOT NULL THEN
    RETURN jsonb_build_object('outcome', 'invalid');
  END IF;

  SELECT * INTO v_device
  FROM public.cloud_devices
  WHERE store_id = v_store.store_id
    AND device_id = p_device_id
  FOR UPDATE;

  IF FOUND AND v_device.source_user_id IS DISTINCT FROM v_account.source_user_id THEN
    UPDATE public.cloud_sessions
    SET revoked_at = now()
    WHERE store_id = v_store.store_id
      AND device_id = p_device_id
      AND revoked_at IS NULL;

    UPDATE public.cloud_mobile_push_tokens
    SET active = false, updated_at = now()
    WHERE store_id = v_store.store_id
      AND device_id = p_device_id;
  END IF;

  INSERT INTO public.cloud_devices (
    store_id, device_id, platform, requested_at, first_seen_at,
    status, decided_at, decided_by, decision_note, last_seen_at,
    app_version, source_user_id
  ) VALUES (
    v_store.store_id, p_device_id, 'android', now(), now(),
    'approved', now(), v_account.source_user_id,
    'Paired with a one-time code from Windows', now(),
    NULLIF(left(COALESCE(p_app_version, ''), 40), ''),
    v_account.source_user_id
  )
  ON CONFLICT (store_id, device_id) DO UPDATE SET
    source_user_id = EXCLUDED.source_user_id,
    platform = EXCLUDED.platform,
    status = 'approved',
    decided_at = EXCLUDED.decided_at,
    decided_by = EXCLUDED.decided_by,
    decision_note = EXCLUDED.decision_note,
    last_seen_at = EXCLUDED.last_seen_at,
    app_version = EXCLUDED.app_version;

  INSERT INTO public.cloud_sessions (
    source_user_id, store_id, device_id,
    access_token_hash, refresh_token_hash,
    expires_at, refresh_expires_at
  ) VALUES (
    v_account.source_user_id, v_store.store_id, p_device_id,
    p_access_token_hash, p_refresh_token_hash,
    p_expires_at, p_refresh_expires_at
  )
  RETURNING * INTO v_session;

  UPDATE public.cloud_pairing_codes
  SET used_at = now(),
      used_device_id = p_device_id,
      redemption_request_hash = p_request_hash,
      redemption_response_ciphertext = p_response_ciphertext,
      redemption_retry_until = now() + interval '10 minutes',
      redemption_session_id = v_session.id
  WHERE id = v_pair.id;

  RETURN jsonb_build_object(
    'outcome', 'redeemed',
    'responseCiphertext', p_response_ciphertext,
    'expiresAt', v_session.expires_at,
    'refreshExpiresAt', v_session.refresh_expires_at,
    'storeId', v_store.store_id,
    'storeName', v_store.display_name,
    'deviceId', p_device_id,
    'user', jsonb_build_object(
      'id', v_account.source_user_id,
      'name', v_account.display_name,
      'username', v_account.username
    ),
    'roles', COALESCE(v_account.roles, '[]'::jsonb),
    'permissions', COALESCE(v_account.permissions, '[]'::jsonb)
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.redeem_mobile_pairing_atomic(
  text, text, text, text, text, text, timestamptz, timestamptz, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.redeem_mobile_pairing_atomic(
  text, text, text, text, text, text, timestamptz, timestamptz, text
) TO service_role;

COMMIT;

     OR p_refresh_token_hash IS NULL OR p_refresh_token_hash !~ '^[0-9a-f]{64}$'
     OR p_expires_at IS NULL OR p_refresh_expires_at IS NULL
     OR p_response_ciphertext IS NULL OR length(p_response_ciphertext) > 8192 THEN
    RAISE EXCEPTION 'INVALID_PAIRING_REDEMPTION_INPUT';
  END IF;

  -- The code row is the serialization point for both first redemption and
  -- retries. A concurrent request waits, then observes the committed result.
  SELECT * INTO v_pair
  FROM public.cloud_pairing_codes
  WHERE code_hash = p_code_hash
  ORDER BY created_at DESC
  LIMIT 1
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'invalid');
  END IF;
  IF v_pair.used_at IS NULL AND v_pair.expires_at <= now() THEN
    RETURN jsonb_build_object('outcome', 'invalid');
  END IF;

  SELECT * INTO v_store
  FROM public.cloud_stores
  WHERE store_id = v_pair.store_id;

  SELECT * INTO v_account
  FROM public.cloud_accounts
  WHERE store_id = v_pair.store_id
    AND source_user_id = v_pair.source_user_id;

  IF v_store.store_id IS NULL OR v_store.status <> 'active'
     OR v_account.source_user_id IS NULL OR NOT v_account.active THEN
    RETURN jsonb_build_object('outcome', 'inactive');
  END IF;

  IF v_pair.used_at IS NOT NULL THEN
    IF v_pair.used_device_id IS DISTINCT FROM p_device_id
       OR v_pair.redemption_request_hash IS DISTINCT FROM p_request_hash
       OR v_pair.redemption_response_ciphertext IS NULL
       OR v_pair.redemption_retry_until IS NULL
       OR v_pair.redemption_retry_until <= now()
       OR v_pair.redemption_session_id IS NULL THEN
      RETURN jsonb_build_object('outcome', 'invalid');
    END IF;

    SELECT * INTO v_session
    FROM public.cloud_sessions
    WHERE id = v_pair.redemption_session_id
      AND revoked_at IS NULL
      AND refresh_expires_at > now();

    IF NOT FOUND THEN
      RETURN jsonb_build_object('outcome', 'inactive');
    END IF;

    RETURN jsonb_build_object(
      'outcome', 'replayed',
      'responseCiphertext', v_pair.redemption_response_ciphertext,
      'expiresAt', v_session.expires_at,
      'refreshExpiresAt', v_session.refresh_expires_at,
      'storeId', v_store.store_id,
      'storeName', v_store.display_name,
      'deviceId', p_device_id,
      'user', jsonb_build_object(
        'id', v_account.source_user_id,
        'name', v_account.display_name,
        'username', v_account.username
      ),
      'roles', COALESCE(v_account.roles, '[]'::jsonb),
      'permissions', COALESCE(v_account.permissions, '[]'::jsonb)
    );
  END IF;

  IF v_pair.redemption_request_hash IS NOT NULL
     OR v_pair.redemption_response_ciphertext IS NOT NULL
     OR v_pair.redemption_session_id IS NOT NULL THEN
    RETURN jsonb_build_object('outcome', 'invalid');
  END IF;

  SELECT * INTO v_device
  FROM public.cloud_devices
  WHERE store_id = v_store.store_id
    AND device_id = p_device_id
  FOR UPDATE;

  IF v_pair.replace_device_id IS NOT NULL THEN
    IF v_pair.replace_device_id = p_device_id THEN
      RETURN jsonb_build_object('outcome', 'invalid');
    END IF;
    SELECT * INTO v_device
    FROM public.cloud_devices
    WHERE store_id = v_store.store_id AND device_id = v_pair.replace_device_id
    FOR UPDATE;
    IF NOT FOUND OR v_device.status <> 'approved' OR v_device.platform <> 'android' THEN
      RETURN jsonb_build_object('outcome', 'invalid');
    END IF;
    UPDATE public.cloud_devices
    SET status = 'revoked', decided_at = now(), decided_by = v_account.source_user_id,
        decision_note = 'Replaced by an owner-approved new phone installation'
    WHERE store_id = v_store.store_id AND device_id = v_pair.replace_device_id;
    UPDATE public.cloud_sessions SET revoked_at = now()
    WHERE store_id = v_store.store_id AND device_id = v_pair.replace_device_id AND revoked_at IS NULL;
    UPDATE public.cloud_mobile_push_tokens SET active = false, updated_at = now()
    WHERE store_id = v_store.store_id AND device_id = v_pair.replace_device_id;
  END IF;

  SELECT * INTO v_device
  FROM public.cloud_devices
  WHERE store_id = v_store.store_id AND device_id = p_device_id
  FOR UPDATE;

  IF FOUND AND v_device.source_user_id IS DISTINCT FROM v_account.source_user_id THEN
    UPDATE public.cloud_sessions
    SET revoked_at = now()
    WHERE store_id = v_store.store_id
      AND device_id = p_device_id
      AND revoked_at IS NULL;

    UPDATE public.cloud_mobile_push_tokens
    SET active = false, updated_at = now()
    WHERE store_id = v_store.store_id
      AND device_id = p_device_id;
  END IF;

  INSERT INTO public.cloud_devices (
    store_id, device_id, platform, requested_at, first_seen_at,
    status, decided_at, decided_by, decision_note, last_seen_at,
    app_version, source_user_id, signing_public_key
  ) VALUES (
    v_store.store_id, p_device_id, 'android', now(), now(),
    'approved', now(), v_account.source_user_id,
    'Paired with a one-time code from Windows', now(),
    NULLIF(left(COALESCE(p_app_version, ''), 40), ''),
    v_account.source_user_id, p_signing_public_key
  )
  ON CONFLICT (store_id, device_id) DO UPDATE SET
    source_user_id = EXCLUDED.source_user_id,
    platform = EXCLUDED.platform,
    status = 'approved',
    decided_at = EXCLUDED.decided_at,
    decided_by = EXCLUDED.decided_by,
    decision_note = EXCLUDED.decision_note,
    last_seen_at = EXCLUDED.last_seen_at,
    app_version = EXCLUDED.app_version,
    signing_public_key = EXCLUDED.signing_public_key;

  INSERT INTO public.cloud_sessions (
    source_user_id, store_id, device_id,
    access_token_hash, refresh_token_hash,
    expires_at, refresh_expires_at
  ) VALUES (
    v_account.source_user_id, v_store.store_id, p_device_id,
    p_access_token_hash, p_refresh_token_hash,
    p_expires_at, p_refresh_expires_at
  )
  RETURNING * INTO v_session;

  UPDATE public.cloud_pairing_codes
  SET used_at = now(),
      used_device_id = p_device_id,
      redemption_request_hash = p_request_hash,
      redemption_response_ciphertext = p_response_ciphertext,
      redemption_retry_until = now() + interval '10 minutes',
      redemption_session_id = v_session.id
  WHERE id = v_pair.id;

  RETURN jsonb_build_object(
    'outcome', 'redeemed',
    'responseCiphertext', p_response_ciphertext,
    'expiresAt', v_session.expires_at,
    'refreshExpiresAt', v_session.refresh_expires_at,
    'storeId', v_store.store_id,
    'storeName', v_store.display_name,
    'deviceId', p_device_id,
    'user', jsonb_build_object(
      'id', v_account.source_user_id,
      'name', v_account.display_name,
      'username', v_account.username
    ),
    'roles', COALESCE(v_account.roles, '[]'::jsonb),
    'permissions', COALESCE(v_account.permissions, '[]'::jsonb)
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.redeem_mobile_pairing_atomic(
  text, text, text, text, text, text, text, timestamptz, timestamptz, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.redeem_mobile_pairing_atomic(
  text, text, text, text, text, text, text, timestamptz, timestamptz, text
) TO service_role;

COMMIT;

     OR p_access_token_hash IS NULL OR p_access_token_hash !~ '^[0-9a-f]{64}$'
     OR p_refresh_token_hash IS NULL OR p_refresh_token_hash !~ '^[0-9a-f]{64}$'
     OR p_expires_at IS NULL OR p_refresh_expires_at IS NULL
     OR p_response_ciphertext IS NULL OR length(p_response_ciphertext) > 8192 THEN
    RAISE EXCEPTION 'INVALID_PAIRING_REDEMPTION_INPUT';
  END IF;

  -- The code row is the serialization point for both first redemption and
  -- retries. A concurrent request waits, then observes the committed result.
  SELECT * INTO v_pair
  FROM public.cloud_pairing_codes
  WHERE code_hash = p_code_hash
  ORDER BY created_at DESC
  LIMIT 1
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'invalid');
  END IF;
  IF v_pair.used_at IS NULL AND v_pair.expires_at <= now() THEN
    RETURN jsonb_build_object('outcome', 'invalid');
  END IF;

  SELECT * INTO v_store
  FROM public.cloud_stores
  WHERE store_id = v_pair.store_id;

  SELECT * INTO v_account
  FROM public.cloud_accounts
  WHERE store_id = v_pair.store_id
    AND source_user_id = v_pair.source_user_id;

  IF v_store.store_id IS NULL OR v_store.status <> 'active'
     OR v_account.source_user_id IS NULL OR NOT v_account.active THEN
    RETURN jsonb_build_object('outcome', 'inactive');
  END IF;

  IF v_pair.used_at IS NOT NULL THEN
    IF v_pair.used_device_id IS DISTINCT FROM p_device_id
       OR v_pair.redemption_request_hash IS DISTINCT FROM p_request_hash
       OR v_pair.redemption_response_ciphertext IS NULL
       OR v_pair.redemption_retry_until IS NULL
       OR v_pair.redemption_retry_until <= now()
       OR v_pair.redemption_session_id IS NULL THEN
      RETURN jsonb_build_object('outcome', 'invalid');
    END IF;

    SELECT * INTO v_session
    FROM public.cloud_sessions
    WHERE id = v_pair.redemption_session_id
      AND revoked_at IS NULL
      AND refresh_expires_at > now();

    IF NOT FOUND THEN
      RETURN jsonb_build_object('outcome', 'inactive');
    END IF;

    RETURN jsonb_build_object(
      'outcome', 'replayed',
      'responseCiphertext', v_pair.redemption_response_ciphertext,
      'expiresAt', v_session.expires_at,
      'refreshExpiresAt', v_session.refresh_expires_at,
      'storeId', v_store.store_id,
      'storeName', v_store.display_name,
      'deviceId', p_device_id,
      'user', jsonb_build_object(
        'id', v_account.source_user_id,
        'name', v_account.display_name,
        'username', v_account.username
      ),
      'roles', COALESCE(v_account.roles, '[]'::jsonb),
      'permissions', COALESCE(v_account.permissions, '[]'::jsonb)
    );
  END IF;

  IF v_pair.redemption_request_hash IS NOT NULL
     OR v_pair.redemption_response_ciphertext IS NOT NULL
     OR v_pair.redemption_session_id IS NOT NULL THEN
    RETURN jsonb_build_object('outcome', 'invalid');
  END IF;

  SELECT * INTO v_device
  FROM public.cloud_devices
  WHERE store_id = v_store.store_id
    AND device_id = p_device_id
  FOR UPDATE;

  IF FOUND AND v_device.source_user_id IS DISTINCT FROM v_account.source_user_id THEN
    UPDATE public.cloud_sessions
    SET revoked_at = now()
    WHERE store_id = v_store.store_id
      AND device_id = p_device_id
      AND revoked_at IS NULL;

    UPDATE public.cloud_mobile_push_tokens
    SET active = false, updated_at = now()
    WHERE store_id = v_store.store_id
      AND device_id = p_device_id;
  END IF;

  INSERT INTO public.cloud_devices (
    store_id, device_id, platform, requested_at, first_seen_at,
    status, decided_at, decided_by, decision_note, last_seen_at,
    app_version, source_user_id
  ) VALUES (
    v_store.store_id, p_device_id, 'android', now(), now(),
    'approved', now(), v_account.source_user_id,
    'Paired with a one-time code from Windows', now(),
    NULLIF(left(COALESCE(p_app_version, ''), 40), ''),
    v_account.source_user_id
  )
  ON CONFLICT (store_id, device_id) DO UPDATE SET
    source_user_id = EXCLUDED.source_user_id,
    platform = EXCLUDED.platform,
    status = 'approved',
    decided_at = EXCLUDED.decided_at,
    decided_by = EXCLUDED.decided_by,
    decision_note = EXCLUDED.decision_note,
    last_seen_at = EXCLUDED.last_seen_at,
    app_version = EXCLUDED.app_version;

  INSERT INTO public.cloud_sessions (
    source_user_id, store_id, device_id,
    access_token_hash, refresh_token_hash,
    expires_at, refresh_expires_at
  ) VALUES (
    v_account.source_user_id, v_store.store_id, p_device_id,
    p_access_token_hash, p_refresh_token_hash,
    p_expires_at, p_refresh_expires_at
  )
  RETURNING * INTO v_session;

  UPDATE public.cloud_pairing_codes
  SET used_at = now(),
      used_device_id = p_device_id,
      redemption_request_hash = p_request_hash,
      redemption_response_ciphertext = p_response_ciphertext,
      redemption_retry_until = now() + interval '10 minutes',
      redemption_session_id = v_session.id
  WHERE id = v_pair.id;

  RETURN jsonb_build_object(
    'outcome', 'redeemed',
    'responseCiphertext', p_response_ciphertext,
    'expiresAt', v_session.expires_at,
    'refreshExpiresAt', v_session.refresh_expires_at,
    'storeId', v_store.store_id,
    'storeName', v_store.display_name,
    'deviceId', p_device_id,
    'user', jsonb_build_object(
      'id', v_account.source_user_id,
      'name', v_account.display_name,
      'username', v_account.username
    ),
    'roles', COALESCE(v_account.roles, '[]'::jsonb),
    'permissions', COALESCE(v_account.permissions, '[]'::jsonb)
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.redeem_mobile_pairing_atomic(
  text, text, text, text, text, text, timestamptz, timestamptz, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.redeem_mobile_pairing_atomic(
  text, text, text, text, text, text, timestamptz, timestamptz, text
) TO service_role;

COMMIT;

     OR p_access_token_hash !~ '^[0-9a-f]{64}$'
     OR p_refresh_token_hash IS NULL OR p_refresh_token_hash !~ '^[0-9a-f]{64}$'
     OR p_expires_at IS NULL OR p_refresh_expires_at IS NULL
     OR p_response_ciphertext IS NULL OR length(p_response_ciphertext) > 8192 THEN
    RAISE EXCEPTION 'INVALID_PAIRING_REDEMPTION_INPUT';
  END IF;

  -- The code row is the serialization point for both first redemption and
  -- retries. A concurrent request waits, then observes the committed result.
  SELECT * INTO v_pair
  FROM public.cloud_pairing_codes
  WHERE code_hash = p_code_hash
  ORDER BY created_at DESC
  LIMIT 1
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'invalid');
  END IF;
  IF v_pair.used_at IS NULL AND v_pair.expires_at <= now() THEN
    RETURN jsonb_build_object('outcome', 'invalid');
  END IF;

  SELECT * INTO v_store
  FROM public.cloud_stores
  WHERE store_id = v_pair.store_id;

  SELECT * INTO v_account
  FROM public.cloud_accounts
  WHERE store_id = v_pair.store_id
    AND source_user_id = v_pair.source_user_id;

  IF v_store.store_id IS NULL OR v_store.status <> 'active'
     OR v_account.source_user_id IS NULL OR NOT v_account.active THEN
    RETURN jsonb_build_object('outcome', 'inactive');
  END IF;

  IF v_pair.used_at IS NOT NULL THEN
    IF v_pair.used_device_id IS DISTINCT FROM p_device_id
       OR v_pair.redemption_request_hash IS DISTINCT FROM p_request_hash
       OR v_pair.redemption_response_ciphertext IS NULL
       OR v_pair.redemption_retry_until IS NULL
       OR v_pair.redemption_retry_until <= now()
       OR v_pair.redemption_session_id IS NULL THEN
      RETURN jsonb_build_object('outcome', 'invalid');
    END IF;

    SELECT * INTO v_session
    FROM public.cloud_sessions
    WHERE id = v_pair.redemption_session_id
      AND revoked_at IS NULL
      AND refresh_expires_at > now();

    IF NOT FOUND THEN
      RETURN jsonb_build_object('outcome', 'inactive');
    END IF;

    RETURN jsonb_build_object(
      'outcome', 'replayed',
      'responseCiphertext', v_pair.redemption_response_ciphertext,
      'expiresAt', v_session.expires_at,
      'refreshExpiresAt', v_session.refresh_expires_at,
      'storeId', v_store.store_id,
      'storeName', v_store.display_name,
      'deviceId', p_device_id,
      'user', jsonb_build_object(
        'id', v_account.source_user_id,
        'name', v_account.display_name,
        'username', v_account.username
      ),
      'roles', COALESCE(v_account.roles, '[]'::jsonb),
      'permissions', COALESCE(v_account.permissions, '[]'::jsonb)
    );
  END IF;

  IF v_pair.redemption_request_hash IS NOT NULL
     OR v_pair.redemption_response_ciphertext IS NOT NULL
     OR v_pair.redemption_session_id IS NOT NULL THEN
    RETURN jsonb_build_object('outcome', 'invalid');
  END IF;

  SELECT * INTO v_device
  FROM public.cloud_devices
  WHERE store_id = v_store.store_id
    AND device_id = p_device_id
  FOR UPDATE;

  IF v_pair.replace_device_id IS NOT NULL THEN
    IF v_pair.replace_device_id = p_device_id THEN
      RETURN jsonb_build_object('outcome', 'invalid');
    END IF;
    SELECT * INTO v_device
    FROM public.cloud_devices
    WHERE store_id = v_store.store_id AND device_id = v_pair.replace_device_id
    FOR UPDATE;
    IF NOT FOUND OR v_device.status <> 'approved' OR v_device.platform <> 'android' THEN
      RETURN jsonb_build_object('outcome', 'invalid');
    END IF;
    UPDATE public.cloud_devices
    SET status = 'revoked', decided_at = now(), decided_by = v_account.source_user_id,
        decision_note = 'Replaced by an owner-approved new phone installation'
    WHERE store_id = v_store.store_id AND device_id = v_pair.replace_device_id;
    UPDATE public.cloud_sessions SET revoked_at = now()
    WHERE store_id = v_store.store_id AND device_id = v_pair.replace_device_id AND revoked_at IS NULL;
    UPDATE public.cloud_mobile_push_tokens SET active = false, updated_at = now()
    WHERE store_id = v_store.store_id AND device_id = v_pair.replace_device_id;
  END IF;

  SELECT * INTO v_device
  FROM public.cloud_devices
  WHERE store_id = v_store.store_id AND device_id = p_device_id
  FOR UPDATE;

  IF FOUND AND v_device.source_user_id IS DISTINCT FROM v_account.source_user_id THEN
    UPDATE public.cloud_sessions
    SET revoked_at = now()
    WHERE store_id = v_store.store_id
      AND device_id = p_device_id
      AND revoked_at IS NULL;

    UPDATE public.cloud_mobile_push_tokens
    SET active = false, updated_at = now()
    WHERE store_id = v_store.store_id
      AND device_id = p_device_id;
  END IF;

  INSERT INTO public.cloud_devices (
    store_id, device_id, platform, requested_at, first_seen_at,
    status, decided_at, decided_by, decision_note, last_seen_at,
    app_version, source_user_id, signing_public_key
  ) VALUES (
    v_store.store_id, p_device_id, 'android', now(), now(),
    'approved', now(), v_account.source_user_id,
    'Paired with a one-time code from Windows', now(),
    NULLIF(left(COALESCE(p_app_version, ''), 40), ''),
    v_account.source_user_id, p_signing_public_key
  )
  ON CONFLICT (store_id, device_id) DO UPDATE SET
    source_user_id = EXCLUDED.source_user_id,
    platform = EXCLUDED.platform,
    status = 'approved',
    decided_at = EXCLUDED.decided_at,
    decided_by = EXCLUDED.decided_by,
    decision_note = EXCLUDED.decision_note,
    last_seen_at = EXCLUDED.last_seen_at,
    app_version = EXCLUDED.app_version,
    signing_public_key = EXCLUDED.signing_public_key;

  INSERT INTO public.cloud_sessions (
    source_user_id, store_id, device_id,
    access_token_hash, refresh_token_hash,
    expires_at, refresh_expires_at
  ) VALUES (
    v_account.source_user_id, v_store.store_id, p_device_id,
    p_access_token_hash, p_refresh_token_hash,
    p_expires_at, p_refresh_expires_at
  )
  RETURNING * INTO v_session;

  UPDATE public.cloud_pairing_codes
  SET used_at = now(),
      used_device_id = p_device_id,
      redemption_request_hash = p_request_hash,
      redemption_response_ciphertext = p_response_ciphertext,
      redemption_retry_until = now() + interval '10 minutes',
      redemption_session_id = v_session.id
  WHERE id = v_pair.id;

  RETURN jsonb_build_object(
    'outcome', 'redeemed',
    'responseCiphertext', p_response_ciphertext,
    'expiresAt', v_session.expires_at,
    'refreshExpiresAt', v_session.refresh_expires_at,
    'storeId', v_store.store_id,
    'storeName', v_store.display_name,
    'deviceId', p_device_id,
    'user', jsonb_build_object(
      'id', v_account.source_user_id,
      'name', v_account.display_name,
      'username', v_account.username
    ),
    'roles', COALESCE(v_account.roles, '[]'::jsonb),
    'permissions', COALESCE(v_account.permissions, '[]'::jsonb)
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.redeem_mobile_pairing_atomic(
  text, text, text, text, text, text, text, timestamptz, timestamptz, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.redeem_mobile_pairing_atomic(
  text, text, text, text, text, text, text, timestamptz, timestamptz, text
) TO service_role;

COMMIT;

     OR p_access_token_hash IS NULL OR p_access_token_hash !~ '^[0-9a-f]{64}$'
     OR p_refresh_token_hash IS NULL OR p_refresh_token_hash !~ '^[0-9a-f]{64}$'
     OR p_expires_at IS NULL OR p_refresh_expires_at IS NULL
     OR p_response_ciphertext IS NULL OR length(p_response_ciphertext) > 8192 THEN
    RAISE EXCEPTION 'INVALID_PAIRING_REDEMPTION_INPUT';
  END IF;

  -- The code row is the serialization point for both first redemption and
  -- retries. A concurrent request waits, then observes the committed result.
  SELECT * INTO v_pair
  FROM public.cloud_pairing_codes
  WHERE code_hash = p_code_hash
  ORDER BY created_at DESC
  LIMIT 1
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'invalid');
  END IF;
  IF v_pair.used_at IS NULL AND v_pair.expires_at <= now() THEN
    RETURN jsonb_build_object('outcome', 'invalid');
  END IF;

  SELECT * INTO v_store
  FROM public.cloud_stores
  WHERE store_id = v_pair.store_id;

  SELECT * INTO v_account
  FROM public.cloud_accounts
  WHERE store_id = v_pair.store_id
    AND source_user_id = v_pair.source_user_id;

  IF v_store.store_id IS NULL OR v_store.status <> 'active'
     OR v_account.source_user_id IS NULL OR NOT v_account.active THEN
    RETURN jsonb_build_object('outcome', 'inactive');
  END IF;

  IF v_pair.used_at IS NOT NULL THEN
    IF v_pair.used_device_id IS DISTINCT FROM p_device_id
       OR v_pair.redemption_request_hash IS DISTINCT FROM p_request_hash
       OR v_pair.redemption_response_ciphertext IS NULL
       OR v_pair.redemption_retry_until IS NULL
       OR v_pair.redemption_retry_until <= now()
       OR v_pair.redemption_session_id IS NULL THEN
      RETURN jsonb_build_object('outcome', 'invalid');
    END IF;

    SELECT * INTO v_session
    FROM public.cloud_sessions
    WHERE id = v_pair.redemption_session_id
      AND revoked_at IS NULL
      AND refresh_expires_at > now();

    IF NOT FOUND THEN
      RETURN jsonb_build_object('outcome', 'inactive');
    END IF;

    RETURN jsonb_build_object(
      'outcome', 'replayed',
      'responseCiphertext', v_pair.redemption_response_ciphertext,
      'expiresAt', v_session.expires_at,
      'refreshExpiresAt', v_session.refresh_expires_at,
      'storeId', v_store.store_id,
      'storeName', v_store.display_name,
      'deviceId', p_device_id,
      'user', jsonb_build_object(
        'id', v_account.source_user_id,
        'name', v_account.display_name,
        'username', v_account.username
      ),
      'roles', COALESCE(v_account.roles, '[]'::jsonb),
      'permissions', COALESCE(v_account.permissions, '[]'::jsonb)
    );
  END IF;

  IF v_pair.redemption_request_hash IS NOT NULL
     OR v_pair.redemption_response_ciphertext IS NOT NULL
     OR v_pair.redemption_session_id IS NOT NULL THEN
    RETURN jsonb_build_object('outcome', 'invalid');
  END IF;

  SELECT * INTO v_device
  FROM public.cloud_devices
  WHERE store_id = v_store.store_id
    AND device_id = p_device_id
  FOR UPDATE;

  IF FOUND AND v_device.source_user_id IS DISTINCT FROM v_account.source_user_id THEN
    UPDATE public.cloud_sessions
    SET revoked_at = now()
    WHERE store_id = v_store.store_id
      AND device_id = p_device_id
      AND revoked_at IS NULL;

    UPDATE public.cloud_mobile_push_tokens
    SET active = false, updated_at = now()
    WHERE store_id = v_store.store_id
      AND device_id = p_device_id;
  END IF;

  INSERT INTO public.cloud_devices (
    store_id, device_id, platform, requested_at, first_seen_at,
    status, decided_at, decided_by, decision_note, last_seen_at,
    app_version, source_user_id
  ) VALUES (
    v_store.store_id, p_device_id, 'android', now(), now(),
    'approved', now(), v_account.source_user_id,
    'Paired with a one-time code from Windows', now(),
    NULLIF(left(COALESCE(p_app_version, ''), 40), ''),
    v_account.source_user_id
  )
  ON CONFLICT (store_id, device_id) DO UPDATE SET
    source_user_id = EXCLUDED.source_user_id,
    platform = EXCLUDED.platform,
    status = 'approved',
    decided_at = EXCLUDED.decided_at,
    decided_by = EXCLUDED.decided_by,
    decision_note = EXCLUDED.decision_note,
    last_seen_at = EXCLUDED.last_seen_at,
    app_version = EXCLUDED.app_version;

  INSERT INTO public.cloud_sessions (
    source_user_id, store_id, device_id,
    access_token_hash, refresh_token_hash,
    expires_at, refresh_expires_at
  ) VALUES (
    v_account.source_user_id, v_store.store_id, p_device_id,
    p_access_token_hash, p_refresh_token_hash,
    p_expires_at, p_refresh_expires_at
  )
  RETURNING * INTO v_session;

  UPDATE public.cloud_pairing_codes
  SET used_at = now(),
      used_device_id = p_device_id,
      redemption_request_hash = p_request_hash,
      redemption_response_ciphertext = p_response_ciphertext,
      redemption_retry_until = now() + interval '10 minutes',
      redemption_session_id = v_session.id
  WHERE id = v_pair.id;

  RETURN jsonb_build_object(
    'outcome', 'redeemed',
    'responseCiphertext', p_response_ciphertext,
    'expiresAt', v_session.expires_at,
    'refreshExpiresAt', v_session.refresh_expires_at,
    'storeId', v_store.store_id,
    'storeName', v_store.display_name,
    'deviceId', p_device_id,
    'user', jsonb_build_object(
      'id', v_account.source_user_id,
      'name', v_account.display_name,
      'username', v_account.username
    ),
    'roles', COALESCE(v_account.roles, '[]'::jsonb),
    'permissions', COALESCE(v_account.permissions, '[]'::jsonb)
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.redeem_mobile_pairing_atomic(
  text, text, text, text, text, text, timestamptz, timestamptz, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.redeem_mobile_pairing_atomic(
  text, text, text, text, text, text, timestamptz, timestamptz, text
) TO service_role;

COMMIT;
