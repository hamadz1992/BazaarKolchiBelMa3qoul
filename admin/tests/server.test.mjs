import test from "node:test";
import assert from "node:assert/strict";
import { createAppServer, createPasswordHash, verifyPassword } from "../server.mjs";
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
    assert.deepEqual(await me.json(), { authenticated: true });
    await fetch(base + "/api/logout", { method: "POST", headers: { cookie: cookie.split(";")[0] } });
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
