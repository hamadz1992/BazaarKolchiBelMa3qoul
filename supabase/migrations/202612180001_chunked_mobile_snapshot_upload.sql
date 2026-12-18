BEGIN;

CREATE TABLE IF NOT EXISTS public.cloud_snapshot_upload_chunks (
  store_id uuid NOT NULL,
  bootstrap_token text NOT NULL,
  collection text NOT NULL,
  chunk_index integer NOT NULL CHECK (chunk_index >= 0),
  chunk_count integer NOT NULL CHECK (chunk_count >= 0),
  payload jsonb NOT NULL,
  payload_sha256 text NOT NULL CHECK (payload_sha256 ~ '^[0-9a-f]{64}$'),
  row_count integer NOT NULL CHECK (row_count >= 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (store_id, bootstrap_token, collection, chunk_index),
  CHECK (collection = '__meta' OR collection IN (
    'products','customers','sales','debtors','expenses','returns','customerPayments',
    'inventoryMovements','categories','units','favoriteProducts','payments','cashSessions',
    'cashMovements','suppliers','supplierDebts','supplierPayments','saleRevisions',
    'productBarcodes','favorites'
  ))
);

CREATE INDEX IF NOT EXISTS cloud_snapshot_upload_chunks_created_at_idx
  ON public.cloud_snapshot_upload_chunks(created_at);

ALTER TABLE public.cloud_snapshot_upload_chunks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.cloud_snapshot_upload_chunks FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.cloud_snapshot_upload_chunks TO service_role;

CREATE OR REPLACE FUNCTION public.commit_mobile_bootstrap_snapshot_chunks(
  p_store_id uuid,
  p_bootstrap_token text,
  p_expected_snapshot_version bigint,
  p_manifest jsonb,
  p_total_chunks integer,
  p_total_rows bigint
)
RETURNS TABLE(snapshot_version bigint, relay_sequence bigint, completed_at timestamptz)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_meta jsonb;
  v_snapshot jsonb;
  v_item jsonb;
  v_collection text;
  v_chunks integer;
  v_rows bigint;
  v_actual_chunks bigint;
  v_actual_rows bigint;
  v_rows_json jsonb;
  v_committed record;
  v_required text[] := ARRAY[
    'products','customers','sales','debtors','expenses','returns','customerPayments',
    'inventoryMovements','categories','units','favoriteProducts','payments','cashSessions',
    'cashMovements','suppliers','supplierDebts','supplierPayments','saleRevisions',
    'productBarcodes','favorites'
  ];
  v_seen text[] := ARRAY[]::text[];
  v_expected_record_count bigint;
  v_count_key text;
BEGIN
  IF p_store_id IS NULL OR NULLIF(BTRIM(p_bootstrap_token),'') IS NULL
     OR p_expected_snapshot_version IS NULL OR p_expected_snapshot_version < 0
     OR jsonb_typeof(p_manifest) <> 'array'
     OR p_total_chunks IS NULL OR p_total_chunks < 1 OR p_total_chunks > 5001
     OR p_total_rows IS NULL OR p_total_rows < 0 OR p_total_rows > 2000000 THEN
    RAISE EXCEPTION 'Invalid chunked snapshot commit arguments';
  END IF;

  SELECT payload INTO v_meta
  FROM public.cloud_snapshot_upload_chunks
  WHERE store_id=p_store_id AND bootstrap_token=p_bootstrap_token
    AND collection='__meta' AND chunk_index=0 AND chunk_count=1;
  IF NOT FOUND OR jsonb_typeof(v_meta) <> 'object' THEN
    RAISE EXCEPTION 'Snapshot metadata chunk is missing';
  END IF;
  v_snapshot := v_meta;

  IF EXISTS (
    SELECT 1 FROM unnest(v_required) AS required(name)
    WHERE NOT (v_meta ? required.name) OR jsonb_typeof(v_meta->required.name) <> 'array'
      OR jsonb_array_length(v_meta->required.name) <> 0
  ) THEN
    RAISE EXCEPTION 'Snapshot metadata must contain empty arrays for every collection';
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_manifest)
  LOOP
    v_collection := v_item->>'collection';
    v_chunks := COALESCE((v_item->>'chunkCount')::integer,-1);
    v_rows := COALESCE((v_item->>'rowCount')::bigint,-1);
    IF v_collection IS NULL OR NOT (v_collection = ANY(v_required))
       OR v_collection = ANY(v_seen) OR v_chunks < 0 OR v_chunks > 5000
       OR v_rows < 0 OR v_rows > 2000000 THEN
      RAISE EXCEPTION 'Invalid snapshot chunk manifest entry';
    END IF;
    v_seen := array_append(v_seen,v_collection);

    SELECT count(*), COALESCE(sum(row_count),0)
      INTO v_actual_chunks,v_actual_rows
    FROM public.cloud_snapshot_upload_chunks
    WHERE store_id=p_store_id AND bootstrap_token=p_bootstrap_token
      AND collection=v_collection;

    IF v_actual_chunks <> v_chunks OR v_actual_rows <> v_rows THEN
      RAISE EXCEPTION 'Snapshot collection % is incomplete',v_collection;
    END IF;
    IF v_chunks > 0 AND (
      (SELECT min(chunk_index) FROM public.cloud_snapshot_upload_chunks
       WHERE store_id=p_store_id AND bootstrap_token=p_bootstrap_token AND collection=v_collection) <> 0
      OR
      (SELECT max(chunk_index) FROM public.cloud_snapshot_upload_chunks
       WHERE store_id=p_store_id AND bootstrap_token=p_bootstrap_token AND collection=v_collection) <> v_chunks-1
    ) THEN
      RAISE EXCEPTION 'Snapshot collection % has missing chunk indexes',v_collection;
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.cloud_snapshot_upload_chunks
      WHERE store_id=p_store_id AND bootstrap_token=p_bootstrap_token
        AND collection=v_collection AND (chunk_count<>v_chunks OR jsonb_typeof(payload)<>'array')
    ) THEN
      RAISE EXCEPTION 'Snapshot collection % has invalid chunk data',v_collection;
    END IF;

    SELECT COALESCE(jsonb_agg(element.value ORDER BY c.chunk_index,element.ordinality),'[]'::jsonb)
      INTO v_rows_json
    FROM public.cloud_snapshot_upload_chunks c
    CROSS JOIN LATERAL jsonb_array_elements(c.payload) WITH ORDINALITY AS element(value,ordinality)
    WHERE c.store_id=p_store_id AND c.bootstrap_token=p_bootstrap_token
      AND c.collection=v_collection;
    v_snapshot := jsonb_set(v_snapshot,ARRAY[v_collection],v_rows_json,true);
  END LOOP;

  IF cardinality(v_seen) <> cardinality(v_required)
     OR NOT (v_required <@ v_seen) THEN
    RAISE EXCEPTION 'Snapshot manifest does not cover all required collections';
  END IF;

  SELECT 1 + COALESCE(sum((value->>'chunkCount')::integer),0)
    INTO v_actual_chunks FROM jsonb_array_elements(p_manifest);
  SELECT 1 + COALESCE(sum(row_count),0)
    INTO v_actual_rows FROM public.cloud_snapshot_upload_chunks
    WHERE store_id=p_store_id AND bootstrap_token=p_bootstrap_token AND collection<>'__meta';
  IF v_actual_chunks <> p_total_chunks OR v_actual_rows <> p_total_rows THEN
    RAISE EXCEPTION 'Snapshot aggregate chunk or row totals do not match';
  END IF;

  FOR v_collection, v_count_key IN SELECT * FROM (VALUES
    ('products','products'),('customers','customers'),('sales','sales'),('payments','payments'),
    ('returns','returns'),('customerPayments','customerPayments'),('inventoryMovements','inventoryMovements'),
    ('expenses','expenses'),('categories','categories'),('units','units'),('favoriteProducts','favoriteProducts'),
    ('cashSessions','cashSessions'),('cashMovements','cashMovements'),('suppliers','suppliers'),
    ('supplierDebts','supplierDebts'),('supplierPayments','supplierPayments'),('saleRevisions','saleRevisions'),
    ('productBarcodes','productBarcodes')
  ) AS counts(collection,count_key)
  LOOP
    SELECT (value->>'rowCount')::bigint INTO v_rows
    FROM jsonb_array_elements(p_manifest) WHERE value->>'collection'=v_collection;
    v_expected_record_count := (v_meta->'recordCounts'->>v_count_key)::bigint;
    IF v_rows IS NULL OR v_expected_record_count IS DISTINCT FROM v_rows THEN
      RAISE EXCEPTION 'Snapshot record count mismatch for %',v_collection;
    END IF;
  END LOOP;

  SELECT COALESCE(sum(jsonb_array_length(value->'items')),0) INTO v_rows
  FROM jsonb_array_elements(v_snapshot->'sales');
  IF v_rows IS DISTINCT FROM (v_meta->'recordCounts'->>'saleItems')::bigint THEN
    RAISE EXCEPTION 'Snapshot sale item count mismatch';
  END IF;
  SELECT COALESCE(sum(jsonb_array_length(value->'items')),0) INTO v_rows
  FROM jsonb_array_elements(v_snapshot->'returns');
  IF v_rows IS DISTINCT FROM (v_meta->'recordCounts'->>'returnItems')::bigint THEN
    RAISE EXCEPTION 'Snapshot return item count mismatch';
  END IF;
  SELECT COALESCE(sum(jsonb_array_length(value->'allocations')),0) INTO v_rows
  FROM jsonb_array_elements(v_snapshot->'customerPayments');
  IF v_rows IS DISTINCT FROM (v_meta->'recordCounts'->>'customerPaymentAllocations')::bigint THEN
    RAISE EXCEPTION 'Snapshot payment allocation count mismatch';
  END IF;

  SELECT * INTO v_committed
  FROM public.commit_mobile_bootstrap_snapshot(
    p_store_id,p_bootstrap_token,p_expected_snapshot_version,v_snapshot
  );

  DELETE FROM public.cloud_snapshot_upload_chunks
  WHERE store_id=p_store_id AND bootstrap_token=p_bootstrap_token;

  RETURN QUERY SELECT v_committed.snapshot_version,v_committed.relay_sequence,v_committed.completed_at;
END;
$function$;

REVOKE ALL ON FUNCTION public.commit_mobile_bootstrap_snapshot_chunks(uuid,text,bigint,jsonb,integer,bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commit_mobile_bootstrap_snapshot_chunks(uuid,text,bigint,jsonb,integer,bigint) TO service_role;

COMMIT;
