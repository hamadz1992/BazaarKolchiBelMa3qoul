import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTickerCopies } from '../src/pos/debt-ticker-copies.js';

const one = [{ id: 1, name: 'A' }];

test('a single debtor is repeated enough to fill a wide bar', () => {
  const copies = buildTickerCopies(one, 1600);
  assert.ok(copies.length >= 11, 'one copy must be wider than the bar');
});

test('the list is repeated whole, never cut in the middle', () => {
  const two = [{ id: 1 }, { id: 2 }];
  const copies = buildTickerCopies(two, 1000);
  assert.equal(copies.length % 2, 0);
  for (let i = 0; i < copies.length; i += 2) assert.equal(copies[i].id, 1);
});

test('no debtors gives an empty list, and unknown width uses a default', () => {
  assert.deepEqual(buildTickerCopies([], 1000), []);
  assert.ok(buildTickerCopies(one, 0).length >= 8);
});
