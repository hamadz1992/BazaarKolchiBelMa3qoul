import test from 'node:test';
import assert from 'node:assert/strict';
import { pairingUserProblem } from '../server/pairing-guard.mjs';

test('a missing local user gets a clear message', () => {
  assert.match(pairingUserProblem(undefined), /غير موجود/);
});

test('an inactive user is refused before the cloud is asked', () => {
  assert.match(pairingUserProblem({ active: false, has_password: true }), /غير مفعّل/);
});

test('a user without a password is refused, since it is never synced', () => {
  assert.match(pairingUserProblem({ active: true, has_password: false }), /كلمة مرور/);
});

test('an active user with a password passes', () => {
  assert.equal(pairingUserProblem({ active: true, has_password: true }), null);
});
