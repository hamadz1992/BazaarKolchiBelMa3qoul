import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { normalizeRelayOperation } from '../server/cloud-account-sync.mjs';
import { SYNC_PERMISSIONS } from '../server/sync.mjs';

const edge = await readFile(new URL('../supabase/functions/payzina-sync-relay/index.ts', import.meta.url), 'utf8');
const expenses = await readFile(new URL('../server/expenses.mjs', import.meta.url), 'utf8');
const sync = await readFile(new URL('../server/sync.mjs', import.meta.url), 'utf8');

test('expense cancellation relay events normalize to the dedicated delete operation', () => {
  assert.deepEqual(normalizeRelayOperation({
    entity_type: 'expense',
    event_type: 'expense.cancelled',
    entity_id: 'expense-1',
    payload: { expense: { id: 'expense-1', status: 'cancelled' } }
  }), { entityType: 'expense_delete', payload: { id: 'expense-1' } });
  assert.equal(SYNC_PERMISSIONS.expense_delete, 'expenses.delete');
});

test('expense cancellation uses the caller transaction and preserves audit logging', () => {
  assert.match(expenses, /deleteExpense\(id,userId,client=null\).*withOptionalTransaction\(client/);
  assert.match(expenses, /action:'EXPENSE_CANCELLED'/);
  assert.match(sync, /entityType === 'expense_delete'[\s\S]*?deleteExpense\(payload\?\.id, userId, client\)/);
});

test('Cloud Relay accepts expense.cancelled only with expenses.delete permission and a valid snapshot', () => {
  assert.match(edge, /expense: \["expense\.created", "expense\.cancelled"\]/);
  assert.match(edge, /type === "expense\.cancelled" \? "expenses\.delete"/);
  assert.match(edge, /type !== "expense\.cancelled" \|\| expense\.status === "cancelled"/);
});
