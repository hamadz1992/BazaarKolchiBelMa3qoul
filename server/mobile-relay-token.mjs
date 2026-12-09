import crypto from 'node:crypto';

const ISSUER = 'bazaar-pos';
const AUDIENCE = 'bazaar-mobile-relay';

function base64url(value) {
  return Buffer.from(value).toString('base64url');
}

function positiveInteger(value, fallback, minimum, maximum) {
  const parsed = Number(value);
  return Math.min(maximum, Math.max(minimum,
    Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback));
}

export function createMobileRelayToken({ userId, storeId, deviceId, permissions }) {
  const secret = String(process.env.SUPABASE_MOBILE_RELAY_JWT_SECRET || '');
  if (Buffer.byteLength(secret, 'utf8') < 32) {
    const error = new Error('Mobile relay signing is not configured.');
    error.statusCode = 503;
    throw error;
  }

  const now = Math.floor(Date.now() / 1000);
  // Short-lived access tokens are renewed by rotating a device-bound refresh token.
  const ttl = positiveInteger(process.env.SUPABASE_MOBILE_RELAY_TOKEN_TTL_SECONDS, 15 * 60, 5 * 60, 60 * 60);
  const refreshDays = positiveInteger(process.env.SUPABASE_MOBILE_RELAY_REFRESH_TTL_DAYS, 30, 1, 90);
  const normalizedPermissions = [...new Set(permissions)].sort();
  const header = base64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = base64url(JSON.stringify({
    iss: ISSUER,
    aud: AUDIENCE,
    sub: String(userId),
    store_id: String(storeId),
    device_id: String(deviceId),
    permissions: normalizedPermissions,
    iat: now,
    nbf: now - 5,
    exp: now + ttl
  }));
  const unsigned = header + '.' + payload;
  const signature = crypto.createHmac('sha256', secret).update(unsigned).digest('base64url');
  const refreshToken = crypto.randomBytes(32).toString('base64url');
  const refreshTokenHash = crypto.createHash('sha256').update(refreshToken).digest('hex');
  const refreshExpiresAt = new Date((now + refreshDays * 86400) * 1000).toISOString();
  return {
    token: unsigned + '.' + signature,
    expiresAt: new Date((now + ttl) * 1000).toISOString(),
    refreshToken,
    refreshTokenHash,
    refreshExpiresAt
  };
}
