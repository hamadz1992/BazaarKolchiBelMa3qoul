BEGIN;

-- Keep only the newest open cash session before enforcing the invariant.
WITH ranked AS (
  SELECT id, ROW_NUMBER() OVER (ORDER BY opened_at DESC, id DESC) AS rn
  FROM cash_sessions
  WHERE status='open'
), balances AS (
  SELECT cs.id,
         ROUND((cs.opening_balance + COALESCE(SUM(
           CASE
             WHEN cm.type IN ('SALE','CUSTOMER_PAYMENT','MANUAL_IN') THEN cm.amount
             WHEN cm.type IN ('EXPENSE','RETURN','CANCEL','MANUAL_OUT') THEN -cm.amount
             WHEN cm.type='EXPENSE_REVERSAL' THEN cm.amount
             ELSE 0
           END
         ),0))::numeric,2) AS expected_balance
  FROM cash_sessions cs
  LEFT JOIN cash_movements cm ON cm.session_id=cs.id
    AND NOT (cm.type='MANUAL_IN' AND cm.reference_type='cash_session')
  WHERE cs.status='open'
  GROUP BY cs.id
)
UPDATE cash_sessions cs
SET status='closed',
    closed_at=COALESCE(closed_at, now()),
    closing_balance=COALESCE(closing_balance, balances.expected_balance)
FROM ranked r
JOIN balances ON balances.id=r.id
WHERE cs.id=r.id AND r.rn>1;

CREATE UNIQUE INDEX IF NOT EXISTS uq_one_open_cash_session
  ON cash_sessions ((status))
  WHERE status='open';

ALTER TABLE sync_events ADD COLUMN IF NOT EXISTS user_id UUID REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE sync_events ADD COLUMN IF NOT EXISTS result JSONB;
ALTER TABLE sync_events ADD COLUMN IF NOT EXISTS applied_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS idx_sync_events_user_created ON sync_events(user_id, created_at DESC);

COMMIT;
