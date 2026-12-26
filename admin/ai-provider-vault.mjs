import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

function encryptionKey(value) {
  const input = String(value || "").trim();
  if (!/^[a-f0-9]{64}$/i.test(input)) {
    throw new Error("AI_PROVIDER_ENCRYPTION_KEY must be a 64-character hex key.");
  }
  return Buffer.from(input, "hex");
}

export function encryptProviderSecret(secret, keyHex) {
  const value = String(secret || "");
  if (!value || value.length > 4096 || /[\r\n\0]/.test(value)) throw new TypeError("invalid_provider_secret");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(keyHex), iv);
  const ciphertext = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return [iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), ciphertext.toString("base64url")].join(".");
}

export function decryptProviderSecret(encoded, keyHex) {
  const [iv, tag, ciphertext, extra] = String(encoded || "").split(".");
  if (!iv || !tag || !ciphertext || extra) throw new Error("invalid_encrypted_provider_secret");
  const decipher = createDecipheriv("aes-256-gcm", encryptionKey(keyHex), Buffer.from(iv, "base64url"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([
    decipher.update(Buffer.from(ciphertext, "base64url")),
    decipher.final()
  ]).toString("utf8");
}
