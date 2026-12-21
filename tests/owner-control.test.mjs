import test from 'node:test';
import assert from 'node:assert/strict';
import { isValidPin, generateTemporaryPin, canOwnerActOn, validateAction, buildAuditEntry } from '../server/owner-control.mjs';

test('pins are digits only, 4 to 15 long', () => {
  assert.equal(isValidPin('1234'), true);
  assert.equal(isValidPin('123456789012345'), true);
  assert.equal(isValidPin('123'), false);
  assert.equal(isValidPin('1234567890123456'), false);
  assert.equal(isValidPin('12a4'), false);
});

test('generated temporary pins are valid digits of the requested length', () => {
  for (let i = 0; i < 50; i++) {
    const pin = generateTemporaryPin();
    assert.equal(pin.length, 8);
    assert.equal(isValidPin(pin), true);
  }
  assert.throws(() => generateTemporaryPin(3));
});

test('owner can act only on their own stores and only while active', () => {
  assert.equal(canOwnerActOn({ ownerSourceUserId: 'o1', targetStoreOwnerId: 'o1', isActiveOwner: true }), true);
  assert.equal(canOwnerActOn({ ownerSourceUserId: 'o1', targetStoreOwnerId: 'o2', isActiveOwner: true }), false);
  assert.equal(canOwnerActOn({ ownerSourceUserId: 'o1', targetStoreOwnerId: 'o1', isActiveOwner: false }), false);
  assert.equal(canOwnerActOn({ ownerSourceUserId: '', targetStoreOwnerId: '', isActiveOwner: true }), false);
});

test('only the four defined actions are accepted', () => {
  assert.equal(validateAction('reset_password'), 'reset_password');
  assert.throws(() => validateAction('delete_user'), (e) => e.statusCode === 400);
});

test('audit entry has no secret fields', () => {
  const entry = buildAuditEntry({ ownerSourceUserId: 'o1', action: 'disable_user', storeId: 's1', targetId: 'u9', at: new Date('2026-12-21T00:00:00Z') });
  assert.deepEqual(Object.keys(entry).sort(), ['action', 'at', 'owner_source_user_id', 'store_id', 'target_id']);
  assert.equal(entry.at, '2026-12-21T00:00:00.000Z');
});
