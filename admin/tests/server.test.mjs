import test from "node:test";
import assert from "node:assert/strict";
import { createAppServer, createPasswordHash, verifyPassword, totpCode, verifyTotp } from "../server.mjs";
test("scrypt password hash verifies only the original password", () => {
  const encoded = createPasswordHash("a-long-unique-admin-password");
  assert.match(encoded, /^scrypt:[a-f0-9]{32}:[a-f0-9]{128}$/);
  assert.equal(verifyPassword("a-long-unique-admin-password", encoded), true);
  assert.equal(verifyPassword("wrong-password", encoded), false);
});
test("malformed password hashes are rejected", () => {
  assert.equal(verifyPassword("anything", "plain-text-secret"), false);
  assert.equal(verifyPassword("anything", "scrypt:bad:bad"), false);
});

test("admin API requires a valid signed login session", async () => {
  process.env.PAYZINA_ADMIN_USERNAME = "admin-test";
  process.env.PAYZINA_ADMIN_PASSWORD_HASH = createPasswordHash("a-long-unique-admin-password");
  process.env.PAYZINA_ADMIN_SESSION_SECRET = "a".repeat(64);
  process.env.SUPABASE_URL = "https://supabase.test";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-test";
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    if (String(input).startsWith("https://supabase.test/rest/v1/")) return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
    return originalFetch(input, init);
  };
  const server = createAppServer();
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const denied = await fetch(base + "/api/stores");
    assert.equal(denied.status, 401);
    const login = await fetch(base + "/api/login", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "admin-test", password: "a-long-unique-admin-password" })
    });
    assert.equal(login.status, 200);
    const cookie = login.headers.get("set-cookie");
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /Secure/);
    assert.match(cookie, /SameSite=Strict/);
    const me = await fetch(base + "/api/me", { headers: { cookie: cookie.split(";")[0] } });
    assert.deepEqual(await me.json(), { authenticated: true, setupRequired: true, mfaEnabled: false });
    const blocked = await fetch(base + "/api/stores", { headers: { cookie: cookie.split(";")[0] } });
    assert.equal(blocked.status, 403);
    await fetch(base + "/api/logout", { method: "POST", headers: { cookie: cookie.split(";")[0] } });
  } finally {
    globalThis.fetch = originalFetch;
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

test("TOTP matches RFC 6238 SHA-1 vector and rejects replayed time steps", () => {
  const secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
  assert.equal(totpCode(secret, 1), "287082");
  assert.equal(verifyTotp(secret, "287082", 59_000, -1), 1);
  assert.equal(verifyTotp(secret, "287082", 59_000, 1), null);
  assert.equal(verifyTotp(secret, "wrong", 59_000, -1), null);
});

test("login limit is per client address and spoofed headers are ignored off Railway", async () => {
  const { clientIp } = await import("../server.mjs");
  const req = { headers: { "x-real-ip": "1.2.3.4" }, socket: { remoteAddress: "9.9.9.9" } };
  assert.equal(clientIp(req, {}), "9.9.9.9");
  assert.equal(clientIp(req, { RAILWAY_ENVIRONMENT_ID: "x" }), "1.2.3.4");
});
