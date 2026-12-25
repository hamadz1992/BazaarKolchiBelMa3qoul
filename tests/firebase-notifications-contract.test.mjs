import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import test from 'node:test';
import { buildSalePushRequest } from '../server/firebase-notifications.mjs';

const installationId = 'b8c0a508-24cd-4df0-b43f-4bc634d0d345';
const secret = 'A'.repeat(48);
const timestamp = '1798195995';
const nonce = 'N'.repeat(32);

test('Windows sale push includes its installation identity and signs the exact raw body', () => {
  const request = buildSalePushRequest({
    installationId,
    saleId: 'sale-123',
    invoiceNumber: 'INV-123',
    total: 1250,
    secret,
    timestamp,
    nonce
  });
  const body = JSON.parse(request.body);
  assert.equal(body.action, 'sale');
  assert.equal(body.installationId, installationId);
  assert.equal(body.saleId, 'sale-123');
  assert.equal(body.invoiceNumber, 'INV-123');
  assert.equal(body.total, 1250);

  const expected = createHmac('sha256', secret)
    .update(timestamp + '.' + nonce + '.' + request.body, 'utf8')
    .digest('hex');
  assert.equal(request.headers['X-Bazaar-Timestamp'], timestamp);
  assert.equal(request.headers['X-Bazaar-Nonce'], nonce);
  assert.equal(request.headers['X-Bazaar-Signature'], expected);
});

test('Windows sale push rejects missing or invalid installation-bound credentials', () => {
  const input = {
    installationId,
    saleId: 'sale-123',
    invoiceNumber: 'INV-123',
    total: 1250,
    secret,
    timestamp,
    nonce
  };
  assert.throws(() => buildSalePushRequest({ ...input, installationId: 'not-a-uuid' }), /installation ID/);
  assert.throws(() => buildSalePushRequest({ ...input, secret: '' }), /per-installation cloud secret/);
  assert.throws(() => buildSalePushRequest({ ...input, secret: 'legacy-shared-secret' }), /per-installation cloud secret/);
});

