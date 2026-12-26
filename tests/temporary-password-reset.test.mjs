import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { generateKeyPairSync, publicEncrypt, privateDecrypt, constants } from "node:crypto";

const read = path => readFile(new URL("../" + path, import.meta.url), "utf8");

test("temporary reset stores only ciphertext in the cloud queue", async () => {
  const migration = await read("supabase/migrations/20261226120000_cloud_temporary_password_resets.sql");
  assert.match(migration, /encrypted_password text NOT NULL/);
  assert.match(migration, /ENABLE ROW LEVEL SECURITY/);
  assert.match(migration, /REVOKE ALL ON TABLE public\.cloud_password_reset_requests FROM PUBLIC, anon, authenticated/);
  assert.match(migration, /claim_cloud_password_reset_requests/);
  assert.match(migration, /complete_cloud_password_reset_request/);
  assert.match(migration, /encrypted_password = ''/);
});

test("Windows decrypts the request locally and forces password replacement", async () => {
  const sync = await read("server/cloud-account-sync.mjs");
  const auth = await read("server/auth.mjs");
  const schema = await read("database/migrations/046_temporary_password_reset.sql");
  assert.match(sync, /generateKeyPairSync\('rsa'/);
  assert.match(sync, /crypto\.privateDecrypt/);
  assert.match(sync, /function isUuid\(value\)/);
  assert.match(sync, /!isUuidV4\(requestId\) \|\| !isUuid\(sourceUserId\)/);
  assert.match(sync, /INSERT INTO user_password_reset_state/);
  assert.ok(sync.includes("temporary_password_expires_at=now()+interval '30 minutes'"));
  assert.ok(sync.includes('30 minutes'));
  assert.doesNotMatch(sync, /UPDATE users SET password_hash=\$2,must_change_password/);
  assert.match(sync, /DELETE FROM auth_sessions WHERE user_id=\$1/);
  assert.match(auth, /PASSWORD_CHANGE_REQUIRED/);
  assert.match(auth, /TEMPORARY_PASSWORD_EXPIRED/);
  assert.match(auth, /LEFT JOIN user_password_reset_state/);
  assert.match(auth, /INSERT INTO user_password_reset_state/);
  assert.match(auth, /temporary_password_expires_at=NULL/);
  assert.match(schema, /CREATE TABLE IF NOT EXISTS public\.user_password_reset_state/);
  assert.doesNotMatch(schema, /ALTER TABLE users/i);
  const ensure = await read("server/ensure-cloud-store-identity.mjs");
  assert.match(ensure, /user_password_reset_state/);
  assert.doesNotMatch(ensure, /has_temporary_password_flag|has_temporary_password_expiry/);
});

test("admin reset is scoped to the selected store and account", async () => {
  const admin = await read("admin/server.mjs");
  const ui = await read("admin/public/app.js");
  assert.match(admin, /cloud_accounts/);
  assert.match(admin, /store_id/);
  assert.match(admin, /source_user_id/);
  assert.match(admin, /!\/\^\[0-9a-f\]\{8\}-\[0-9a-f\]\{4\}-\[0-9a-f\]\{4\}-\[0-9a-f\]\{4\}-\[0-9a-f\]\{12\}\$\/i\.test\(sourceUserId\)/);
  assert.doesNotMatch(admin, /\[1-8\]\[0-9a-f\]\{3\}-\[89ab\]\[0-9a-f\]\{12\}.*sourceUserId/);
  assert.match(admin, /publicEncrypt\(/);
  assert.match(admin, /password_reset_public_key/);
  assert.match(ui, /password-reset-form/);
  assert.match(ui, /temporaryPassword/);
});

test("relay requires signed Windows requests and binds claims to installation key", async () => {
  const relay = await read("supabase/functions/payzina-sync-relay/index.ts");
  assert.match(relay, /async function registerPasswordResetKey[\s\S]*?verifyWindowsSignature/);
  assert.match(relay, /async function pullPasswordResetRequests[\s\S]*?verifyWindowsSignature/);
  assert.match(relay, /claim_cloud_password_reset_requests/);
  assert.match(relay, /complete_cloud_password_reset_request/);
  assert.match(relay, /p_key_fingerprint/);
});

test("temporary password ciphertext can only be recovered by the matching private key", () => {
  const pair = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" }
  });
  const password = "042817";
  const ciphertext = publicEncrypt({
    key: pair.publicKey,
    padding: constants.RSA_PKCS1_OAEP_PADDING,
    oaepHash: "sha256"
  }, Buffer.from(password, "utf8"));
  assert.notEqual(ciphertext.toString("utf8"), password);
  assert.equal(privateDecrypt({
    key: pair.privateKey,
    padding: constants.RSA_PKCS1_OAEP_PADDING,
    oaepHash: "sha256"
  }, ciphertext).toString("utf8"), password);
});

test("forced-change UI prevents entering the normal application", async () => {
  const main = await read("src/main.jsx");
  const settings = await read("src/SettingsView.jsx");
  assert.match(main, /user\?\.mustChangePassword/);
  assert.match(main, /if\(mustChangePassword\)return <SettingsView mustChangePassword/);
  assert.match(settings, /\/auth\/change-password/);
  assert.match(settings, /يجب تعيين كلمة مرور جديدة قبل متابعة استخدام البرنامج/);
});


test("default admin bootstrap is skipped when an active manager already exists", async () => {
  const auth = await read("server/auth.mjs");
  const setup = await read("scripts/bazaar-postgres-setup.ps1");
  const installer = await read("build/installer.nsh");

  assert.match(auth, /JOIN user_roles ur ON ur\.user_id=u\.id[\s\S]*?JOIN roles r ON r\.id=ur\.role_id[\s\S]*?u\.active=true AND r\.name='مدير'/);
  assert.match(auth, /Existing active manager found; skipping default admin bootstrap/);
  assert.match(setup, /\$managerExists = Invoke-Psql/);
  assert.match(setup, /u\.active=true AND r\.name='مدير'/);
  assert.match(setup, /\$adminExists -ne '1' -and \$managerExists -ne '1'/);
  assert.match(installer, /\$\{ifNot\} \$\{isUpdated\}/);
});
