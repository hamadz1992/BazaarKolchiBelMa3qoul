BEGIN;

-- Request IDs are used for operational tracing. Keep lookups fast without
-- indexing rows that predate request-id support.
CREATE INDEX IF NOT EXISTS idx_audit_logs_request_id
  ON audit_logs(request_id)
  WHERE request_id IS NOT NULL;

COMMIT;
