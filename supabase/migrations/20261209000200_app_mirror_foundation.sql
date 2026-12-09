-- Establish an isolated, default-deny namespace for the future operational mirror.
-- This migration intentionally creates no business tables and transfers no data.
BEGIN;

CREATE SCHEMA IF NOT EXISTS app;

REVOKE ALL ON SCHEMA app FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA app TO service_role;

ALTER DEFAULT PRIVILEGES IN SCHEMA app
  REVOKE ALL ON TABLES FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA app
  REVOKE ALL ON SEQUENCES FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA app
  REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS app.mirror_bootstrap_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id UUID NOT NULL,
  snapshot_id UUID NOT NULL,
  schema_version INTEGER NOT NULL CHECK (schema_version > 0),
  source_high_water_mark BIGINT NOT NULL CHECK (source_high_water_mark >= 0),
  status TEXT NOT NULL CHECK (
    status IN ('planned', 'exporting', 'importing', 'validating',
               'validated', 'failed', 'aborted')
  ),
  table_counts JSONB NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(table_counts) = 'object'),
  table_checksums JSONB NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(table_checksums) = 'object'),
  error_summary TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT mirror_bootstrap_runs_store_snapshot_unique
    UNIQUE (store_id, snapshot_id),
  CONSTRAINT mirror_bootstrap_runs_finished_consistency
    CHECK (
      (status IN ('validated', 'failed', 'aborted') AND finished_at IS NOT NULL)
      OR
      (status IN ('planned', 'exporting', 'importing', 'validating') AND finished_at IS NULL)
    )
);

CREATE INDEX IF NOT EXISTS idx_mirror_bootstrap_runs_store_created
  ON app.mirror_bootstrap_runs (store_id, created_at DESC);

ALTER TABLE app.mirror_bootstrap_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.mirror_bootstrap_runs FORCE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE app.mirror_bootstrap_runs
  FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE app.mirror_bootstrap_runs
  TO service_role;

COMMENT ON SCHEMA app IS
  'Isolated namespace reserved for approved Bazaar operational mirror tables. Default-deny for client roles.';
COMMENT ON TABLE app.mirror_bootstrap_runs IS
  'Server-side audit metadata for resumable, versioned mirror snapshots. Contains counts/checksums, not business row payloads.';

COMMIT;
