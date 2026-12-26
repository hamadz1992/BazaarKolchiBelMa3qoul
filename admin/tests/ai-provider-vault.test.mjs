import test from "node:test";
import assert from "node:assert/strict";
import { encryptProviderSecret, decryptProviderSecret } from "../ai-provider-vault.mjs";

const KEY = "a".repeat(64);

test("provider credentials are encrypted and round-trip only with the correct key", () => {
  const encrypted = encryptProviderSecret("sk-test-secret-value", KEY);
  assert.notEqual(encrypted, "sk-test-secret-value");
  assert.equal(decryptProviderSecret(encrypted, KEY), "sk-test-secret-value");
  assert.throws(() => decryptProviderSecret(encrypted, "b".repeat(64)));
});

test("vault rejects malformed keys and unsafe credential values", () => {
  assert.throws(() => encryptProviderSecret("secret", "short"));
  assert.throws(() => encryptProviderSecret("bad\nsecret", KEY));
  assert.throws(() => encryptProviderSecret("", KEY));
});
