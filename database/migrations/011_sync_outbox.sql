
-- 011_sync_outbox.sql
-- Durable, idempotent local synchronization outbox.
-- PostgreSQL remains the local source of truth.

BEGIN;

-- Stable identity for this store database installation.
CREATE TABLE IF NOT EXISTS store_sync_identity (
    singleton BOOLEAN PRIMARY KEY DEFAULT TRUE
        CHECK (singleton = TRUE),

    store_id UUID NOT NULL UNIQUE DEFAULT gen_random_uuid(),

    last_sequence BIGINT NOT NULL DEFAULT 0
        CHECK (last_sequence >= 0),

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO store_sync_identity (singleton)
VALUES (TRUE)
ON CONFLICT (singleton) DO NOTHING;


-- Durable outgoing event queue.
CREATE TABLE IF NOT EXISTS sync_outbox (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    store_id UUID NOT NULL
        REFERENCES store_sync_identity(store_id),

    device_id VARCHAR(120) NOT NULL,
    operation_id VARCHAR(160) NOT NULL,

    sequence BIGINT NOT NULL
        CHECK (sequence > 0),

    entity_type VARCHAR(80) NOT NULL,
    entity_id VARCHAR(160),

    event_type VARCHAR(80) NOT NULL,
    schema_version INTEGER NOT NULL DEFAULT 1
        CHECK (schema_version > 0),

    aggregate_version BIGINT,

    payload JSONB NOT NULL,

    actor_user_id UUID
        REFERENCES users(id) ON DELETE SET NULL,

    status VARCHAR(20) NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'sent', 'failed')),

    attempts INTEGER NOT NULL DEFAULT 0
        CHECK (attempts >= 0),

    next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_error TEXT,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    sent_at TIMESTAMPTZ,

    CONSTRAINT sync_outbox_operation_unique
        UNIQUE (store_id, device_id, operation_id),

    CONSTRAINT sync_outbox_sequence_unique
        UNIQUE (store_id, sequence)
);


CREATE INDEX IF NOT EXISTS idx_sync_outbox_pending
    ON sync_outbox (next_attempt_at, sequence)
    WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS idx_sync_outbox_store_sequence
    ON sync_outbox (store_id, sequence);

CREATE INDEX IF NOT EXISTS idx_sync_outbox_device_created
    ON sync_outbox (device_id, created_at);


-- Atomically allocate a sequence and insert an event.
-- Repeated operation IDs return the existing event.
CREATE OR REPLACE FUNCTION enqueue_sync_outbox(
    p_device_id VARCHAR(120),
    p_operation_id VARCHAR(160),
    p_entity_type VARCHAR(80),
    p_entity_id VARCHAR(160),
    p_event_type VARCHAR(80),
    p_payload JSONB,
    p_actor_user_id UUID DEFAULT NULL,
    p_aggregate_version BIGINT DEFAULT NULL
)
RETURNS TABLE (
    outbox_id UUID,
    store_id UUID,
    sequence BIGINT
)
LANGUAGE plpgsql
AS $$
DECLARE
    v_store_id UUID;
    v_sequence BIGINT;
    v_outbox_id UUID;
    v_existing_id UUID;
    v_existing_sequence BIGINT;
BEGIN
    IF NULLIF(BTRIM(p_device_id), '') IS NULL
       OR NULLIF(BTRIM(p_operation_id), '') IS NULL
       OR NULLIF(BTRIM(p_entity_type), '') IS NULL
       OR NULLIF(BTRIM(p_event_type), '') IS NULL
       OR p_payload IS NULL THEN
        RAISE EXCEPTION 'Invalid sync outbox event';
    END IF;

    -- Serialize identical operation IDs.
    PERFORM pg_advisory_xact_lock(
        hashtextextended(
            p_device_id || ':' || p_operation_id,
            0
        )
    );

    SELECT i.store_id
    INTO v_store_id
    FROM store_sync_identity i
    WHERE i.singleton = TRUE;

    IF v_store_id IS NULL THEN
        RAISE EXCEPTION 'Store sync identity is missing';
    END IF;

    -- Idempotency check.
    SELECT o.id, o.sequence
    INTO v_existing_id, v_existing_sequence
    FROM sync_outbox o
    WHERE o.store_id = v_store_id
      AND o.device_id = p_device_id
      AND o.operation_id = p_operation_id;

    IF FOUND THEN
        RETURN QUERY
        SELECT v_existing_id, v_store_id, v_existing_sequence;
        RETURN;
    END IF;

    -- Atomic sequence allocation.
    UPDATE store_sync_identity
    SET last_sequence = last_sequence + 1
    WHERE singleton = TRUE
    RETURNING store_sync_identity.last_sequence
    INTO v_sequence;

    INSERT INTO sync_outbox (
        store_id,
        device_id,
        operation_id,
        sequence,
        entity_type,
        entity_id,
        event_type,
        payload,
        actor_user_id,
        aggregate_version
    )
    VALUES (
        v_store_id,
        p_device_id,
        p_operation_id,
        v_sequence,
        p_entity_type,
        p_entity_id,
        p_event_type,
        p_payload,
        p_actor_user_id,
        p_aggregate_version
    )
    RETURNING id INTO v_outbox_id;

    RETURN QUERY
    SELECT v_outbox_id, v_store_id, v_sequence;
END;
$$;

COMMIT;
