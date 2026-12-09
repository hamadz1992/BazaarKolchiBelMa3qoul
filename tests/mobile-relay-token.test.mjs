import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createMobileRelayToken } from '../server/mobile-relay-token.mjs';

test('mobile relay token is signed and scoped to one user, store, and device', () => {
  const previous = process.env.SUPABASE_MOBILE_RELAY_JWT_SECRET;
  process.env.SUPABASE_MOBILE_RELAY_JWT_SECRET = 'test-secret-with-at-least-thirty-two-bytes';
  try {
    const issued = createMobileRelayToken({
      userId: 'user-1',
      storeId: 'store-1',
      deviceId: 'android-device-123',
      permissions: ['sales.create', 'products.view', 'sales.create']
    });
    const [header, payload, signature] = issued.token.split('.');
    const unsigned = header + '.' + payload;
    const expected = crypto.createHmac('sha256', process.env.SUPABASE_MOBILE_RELAY_JWT_SECRET)
      .update(unsigned).digest('base64url');
    assert.equal(signature, expected);
    assert.deepEqual(JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')).permissions,
      ['products.view', 'sales.create']);
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    assert.equal(claims.sub, 'user-1');
    assert.equal(claims.store_id, 'store-1');
    assert.equal(claims.device_id, 'android-device-123');
    assert.ok(claims.exp > claims.iat);
    assert.ok(issued.expiresAt);
  } finally {
    if (previous === undefined) delete process.env.SUPABASE_MOBILE_RELAY_JWT_SECRET;
    else process.env.SUPABASE_MOBILE_RELAY_JWT_SECRET = previous;
  }
});

test('mobile relay token refuses to sign when the shared secret is too short', () => {
  const previous = process.env.SUPABASE_MOBILE_RELAY_JWT_SECRET;
  process.env.SUPABASE_MOBILE_RELAY_JWT_SECRET = 'short';
  try {
    assert.throws(() => createMobileRelayToken({
      userId: 'u', storeId: 's', deviceId: 'android-device-123', permissions: []
    }), error => error.statusCode === 503);
  } finally {
    if (previous === undefined) delete process.env.SUPABASE_MOBILE_RELAY_JWT_SECRET;
    else process.env.SUPABASE_MOBILE_RELAY_JWT_SECRET = previous;
  }
});

test('mobile relay credentials include a random refresh secret and only expose its digest for registration', () => {
  const previous = process.env.SUPABASE_MOBILE_RELAY_JWT_SECRET;
  process.env.SUPABASE_MOBILE_RELAY_JWT_SECRET = 'test-secret-with-at-least-thirty-two-bytes';
  try {
    const first = createMobileRelayToken({ userId:'u',storeId:'s',deviceId:'android-device-123',permissions:[] });
    const second = createMobileRelayToken({ userId:'u',storeId:'s',deviceId:'android-device-123',permissions:[] });
    assert.equal(first.refreshToken.length, 43);
    assert.notEqual(first.refreshToken, second.refreshToken);
    assert.equal(first.refreshTokenHash, crypto.createHash('sha256').update(first.refreshToken).digest('hex'));
    assert.equal(first.refreshTokenHash.length, 64);
    assert.ok(Date.parse(first.refreshExpiresAt) > Date.now());
    const access = JSON.parse(Buffer.from(first.token.split('.')[1], 'base64url').toString('utf8'));
    assert.ok(access.exp - access.iat <= 60 * 60);
  } finally {
    if (previous === undefined) delete process.env.SUPABASE_MOBILE_RELAY_JWT_SECRET;
    else process.env.SUPABASE_MOBILE_RELAY_JWT_SECRET = previous;
  }
});
