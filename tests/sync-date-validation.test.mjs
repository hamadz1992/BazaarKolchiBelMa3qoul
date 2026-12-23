import test from 'node:test';
import assert from 'node:assert/strict';
import { isValidZakatDateOnly } from '../server/sync.mjs';

test('zakat date-only validation accepts real ISO calendar dates', () => {
  assert.equal(isValidZakatDateOnly('2024-02-29'), true);
  assert.equal(isValidZakatDateOnly('2026-12-23'), true);
});

test('zakat date-only validation rejects malformed and impossible dates', () => {
  for (const value of ['2026-2-03','03-02-2026','2026-02-29','2026-04-31','2026-13-01','2026-01-01T00:00:00Z','']) {
    assert.equal(isValidZakatDateOnly(value), false, value);
  }
  assert.equal(isValidZakatDateOnly(null), false);
});
