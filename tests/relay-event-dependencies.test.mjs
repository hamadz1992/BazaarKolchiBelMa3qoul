import test from 'node:test';
import assert from 'node:assert/strict';
import { getRelayEventDependencyBlockers, relayEventDependencyGraph } from '../server/relay-event-dependencies.mjs';

const sale = (sequence, overrides = {}) => ({
  sequence, entity_type: 'sale', entity_id: 'sale-1', event_type: 'sale.created',
  payload: { sale: { id: 'sale-1', customer_id: 'customer-1' },
    items: [{ productId: 'product-1', itemType: 'product' }] },
  ...overrides
});

test('sale dependency graph includes sale, customer and product aggregate keys', () => {
  const graph = relayEventDependencyGraph(sale(1));
  assert.equal(graph.identityKey, 'sale:sale-1');
  assert.deepEqual(new Set(graph.dependencyKeys), new Set(['customer:customer-1', 'product:product-1']));
  assert.equal(graph.unknown, false);
});

test('return and customer ledger events are held behind a failed sale aggregate', () => {
  const failed = sale(115);
  const returnEvent = {
    sequence: 116, entity_type: 'return', entity_id: 'return-1', event_type: 'return.created',
    payload: { saleId: 'sale-1', return: { id: 'return-1', sale_id: 'sale-1' }, items: [] }
  };
  const customerPayment = {
    sequence: 117, entity_type: 'customer_payment', entity_id: 'payment-1', event_type: 'customer.payment.created',
    payload: { customerId: 'customer-1', payment: { id: 'payment-1', amount: 10 } }
  };
  assert.equal(getRelayEventDependencyBlockers(returnEvent, [failed])[0].resolvable, false);
  assert.equal(getRelayEventDependencyBlockers(customerPayment, [failed])[0].key, 'customer:customer-1');
});

test('an independent expense is not blocked by a failed sale', () => {
  const expense = {
    sequence: 118, entity_type: 'expense', entity_id: 'expense-1', event_type: 'expense.created',
    payload: { expense: { id: 'expense-1', amount: 20 } }
  };
  assert.deepEqual(getRelayEventDependencyBlockers(expense, [sale(115)]), []);
});

test('a missing referenced product can be supplied by a later product.created event', () => {
  const productCreate = {
    sequence: 119, entity_type: 'product', entity_id: 'product-1', event_type: 'product.created',
    payload: { product: { id: 'product-1', name: 'restored product' } }
  };
  const blockers = getRelayEventDependencyBlockers(productCreate, [sale(115)]);
  assert.equal(blockers.length, 1);
  assert.equal(blockers[0].resolvable, true);
  assert.equal(blockers[0].resolverEntityType, 'product');
  assert.equal(blockers[0].id, 'product-1');
});

test('unknown event schemas fail closed rather than being assumed independent', () => {
  const unknown = { sequence: 120, entity_type: 'future_entity', event_type: 'future.created', payload: {} };
  const blockers = getRelayEventDependencyBlockers(unknown, [sale(115)]);
  assert.equal(blockers.length, 1);
  assert.equal(blockers[0].resolvable, false);
});

test('product deletion keeps the product aggregate identity and blocks later sales that depend on it', () => {
  const deleted = {
    sequence: 121, entity_type: 'product', entity_id: 'product-1', event_type: 'product.deleted',
    payload: { product: { id: 'product-1' }, barcodes: [] }
  };
  const graph = relayEventDependencyGraph(deleted);
  assert.equal(graph.identityKey, 'product:product-1');
  assert.deepEqual(graph.dependencyKeys, []);
  assert.equal(graph.unknown, false);
  const blockers = getRelayEventDependencyBlockers(sale(122), [deleted]);
  assert.equal(blockers.length, 1);
  assert.equal(blockers[0].key, 'product:product-1');
  assert.equal(blockers[0].resolvable, false);
});
