import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = p => fs.readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('0.4.0 has no active cash-register API or permissions', () => {
  const server = read('server/index.mjs');
  const sync = read('server/sync.mjs');
  const migration = read('database/migrations/020_remove_cash_register.sql');
  assert.doesNotMatch(server, /\/api\/cash/);
  assert.doesNotMatch(server, /cash\.view|cash\.open|cash\.movement|cash\.close/);
  assert.doesNotMatch(sync, /cash_movement|cash\.movement/);
  assert.match(migration, /DELETE FROM permissions/);
});

test('0.4.0 business operations do not depend on cash sessions', () => {
  for (const file of ['server/sales.mjs','server/customers.mjs','server/expenses.mjs','server/returns.mjs','server/reports.mjs','server/backup.mjs']) {
    const source = read(file);
    assert.doesNotMatch(source, /cash_sessions|cash_movements|from ['"]\.\/cash\.mjs['"]/);
  }
});

test('password policy remains six digits', () => {
  const auth = read('server/auth.mjs');
  assert.match(auth, /\\d\{6\}/);
});
