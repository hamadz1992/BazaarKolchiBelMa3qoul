import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeRelayOperation } from '../server/cloud-account-sync.mjs';

function returnOp(method) {
  return {
    entity_type: 'return', event_type: 'return.created',
    payload: {
      saleId: 'sale-1', refundMethod: method,
      return: { id: 'ret-1', sale_id: 'sale-1', reason: 'test', refund_method: method },
      items: [{ saleItemId: 'item-1', quantity: 1 }],
    },
  };
}

test('returns can only be settled in cash or against customer debt', () => {
  for (const method of ['cash', 'customer_balance', 'legacy']) {
    assert.equal(normalizeRelayOperation(returnOp(method)).payload.refundMethod, method);
  }
});

test('card and transfer refunds are rejected', () => {
  for (const method of ['card', 'transfer']) {
    assert.throws(() => normalizeRelayOperation(returnOp(method)), (err) => err.statusCode === 400);
  }
});
