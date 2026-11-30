BEGIN;

-- 0.4.0 removes the cash-register/session domain. Payment methods such as
-- cash remain valid on sales; only opening/closing/reconciliation sessions
-- are retired. Existing cash tables are intentionally preserved as legacy
-- data so old backups remain restorable.

DELETE FROM role_permissions
WHERE permission_id IN (
  SELECT id FROM permissions
  WHERE code IN ('cash.view','cash.open','cash.movement','cash.close')
);

DELETE FROM permissions
WHERE code IN ('cash.view','cash.open','cash.movement','cash.close');

COMMIT;
