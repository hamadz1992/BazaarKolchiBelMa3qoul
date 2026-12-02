import test from 'node:test';
import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';

test('request id contract accepts safe bounded ids', () => {
  const valid = /^[A-Za-z0-9._:-]{1,100}$/;
  assert.equal(valid.test('req-20260912-ABC123'), true);
  assert.equal(valid.test('a'.repeat(100)), true);
  assert.equal(valid.test(''), false);
  assert.equal(valid.test('a'.repeat(101)), false);
  assert.equal(valid.test('bad id'), false);
});

test('request context remains isolated across async operations', async () => {
  const storage = new AsyncLocalStorage();
  const read = () => new Promise(resolve => setImmediate(() => resolve(storage.getStore()?.requestId)));
  const [a,b] = await Promise.all([
    storage.run({requestId:'A'}, read),
    storage.run({requestId:'B'}, read),
  ]);
  assert.deepEqual(new Set([a,b]), new Set(['A','B']));
});
