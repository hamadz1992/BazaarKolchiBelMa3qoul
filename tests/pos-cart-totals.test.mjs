import test from 'node:test';
import assert from 'node:assert/strict';
import { computeCartTotals } from '../src/pos/cart-totals.js';

const cart = [{ price: 100, quantity: 2 }, { price: '50', quantity: 1 }];

test('totals sum price times quantity', () => {
  const t = computeCartTotals({ cart, discountValue: 0, paidValue: 0 });
  assert.equal(t.total, 250);
  assert.equal(t.netTotal, 250);
});

test('discount is clamped between zero and the total', () => {
  assert.equal(computeCartTotals({ cart, discountValue: 30, paidValue: 0 }).netTotal, 220);
  assert.equal(computeCartTotals({ cart, discountValue: 999, paidValue: 0 }).netTotal, 0);
  assert.equal(computeCartTotals({ cart, discountValue: -5, paidValue: 0 }).discount, 0);
  assert.equal(computeCartTotals({ cart, discountValue: 'abc', paidValue: 0 }).discount, 0);
});

test('underpayment becomes debt, overpayment becomes change', () => {
  const under = computeCartTotals({ cart, discountValue: 0, paidValue: 200 });
  assert.equal(under.debtAmount, 50);
  assert.equal(under.changeAmount, 0);
  const over = computeCartTotals({ cart, discountValue: 0, paidValue: 300 });
  assert.equal(over.changeAmount, 50);
  assert.equal(over.debtAmount, 0);
});

test('invalid or negative payment is treated as zero', () => {
  assert.equal(computeCartTotals({ cart, discountValue: 0, paidValue: -10 }).paid, 0);
  assert.equal(computeCartTotals({ cart, discountValue: 0, paidValue: 'x' }).paid, 0);
});

test('empty cart yields zeros', () => {
  const t = computeCartTotals({ cart: [], discountValue: 10, paidValue: 5 });
  assert.equal(t.total, 0);
  assert.equal(t.netTotal, 0);
  assert.equal(t.debtAmount, 0);
});
