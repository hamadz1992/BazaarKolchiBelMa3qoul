import crypto from 'node:crypto';

const ISSUER = 'bazaar-pos';
const AUDIENCE = 'bazaar-mobile-relay';

function base64url(value) {
  return Buffer.from(value).toString('base64url');
}

export function createMobileRelayToken({ userId, storeId, deviceId, permissions }) {
  const secret = String(process.env.SUPABASE_MOBILE_RELAY_JWT_SECRET || '');
  if (Buffer.byteLength(secret, 'utf8') < 32) {
    const error = new Error('Mobile relay signing is not configured.');
    error.statusCode = 503;
    throw error;
  }

  const now = Math.floor(Date.now() / 1000);
  const configuredTtl = Number(process.env.SUPABASE_MOBILE_RELAY_TOKEN_TTL_SECONDS);
  const requestedTtl = Number.isFinite(configuredTtl) && configuredTtl > 0
    ? configuredTtl : 12 * 60 * 60;
  const ttl = Math.min(24 * 60 * 60, Math.max(5 * 60, requestedTtl));

  const header = base64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = base64url(JSON.stringify({
    iss: ISSUER,
    aud: AUDIENCE,
    sub: String(userId),
    store_id: String(storeId),
    device_id: String(deviceId),
    permissions: [...new Set(permissions)].sort(),
    iat: now,
    nbf: now - 5,
    exp: now + ttl
  }));
  const unsigned = header + '.' + payload;
  const signature = crypto.createHmac('sha256', secret).update(unsigned).digest('base64url');
  return { token: unsigned + '.' + signature, expiresAt: new Date((now + ttl) * 1000).toISOString() };
}
