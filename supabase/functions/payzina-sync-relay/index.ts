import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { Buffer } from "node:buffer";
import { applyChanges, changesSince, COLLECTIONS, diffSnapshot, trackVersions } from "./snapshot-delta.js";
const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const syncSecret = Deno.env.get("PAYZINA_CLOUD_SYNC_SECRET") ?? Deno.env.get("BAZAAR_CLOUD_SYNC_SECRET") ?? "";
const relayUrl = supabaseUrl.replace(/\/+$/, "") + "/functions/v1/payzina-sync-relay";
const db = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
const telegramBotToken = Deno.env.get("PAYZINA_TELEGRAM_BOT_TOKEN") || Deno.env.get("TELEGRAM_BOT_TOKEN") || "";
const telegramChatId = Deno.env.get("PAYZINA_TELEGRAM_CHAT_ID") || Deno.env.get("TELEGRAM_CHAT_ID") || "";
function telegramSafe(value: unknown) {
  return String(value ?? "—").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").slice(0, 220);
}
const telegramAlertCooldown = new Map<string, number>();
async function notifyTelegramThrottled(key: string, title: string, fields: Record<string, unknown>, cooldownMs = 15 * 60 * 1000) {
  const now = Date.now();
  const previous = telegramAlertCooldown.get(key) || 0;
  if (now - previous < cooldownMs) return;
  telegramAlertCooldown.set(key, now);
  if (telegramAlertCooldown.size > 500) {
    for (const [entry, at] of telegramAlertCooldown) if (now - at > cooldownMs) telegramAlertCooldown.delete(entry);
  }
  await notifyTelegram(title, fields);
}
// Telegram alerts must not carry network addresses, device details or full
// identifiers. Identifiers are shortened to their last 4 characters.
const telegramDroppedFields = new Set(["IP", "معلومات الجهاز"]);
const telegramMaskedFields = new Set(["Store ID", "Installation ID", "Owner ID", "User ID", "Device ID", "البصمة"]);
function telegramMask(value: unknown) {
  const text = String(value ?? "");
  return text.length <= 4 ? "****" : "…" + text.slice(-4);
}
async function notifyTelegram(title: string, fields: Record<string, unknown>) {
  if (!telegramBotToken || !telegramChatId) return;
  const lines = ["<b>PayZina | " + telegramSafe(title) + "</b>"];
  for (const [key, value] of Object.entries(fields)) {
    if (telegramDroppedFields.has(key)) continue;
    const shown = telegramMaskedFields.has(key) ? telegramMask(value) : value;
    lines.push("<b>" + telegramSafe(key) + ":</b> " + telegramSafe(shown));
  }
  try {
    const response = await fetch("https://api.telegram.org/bot" + telegramBotToken + "/sendMessage", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: telegramChatId, text: lines.join("\n"), parse_mode: "HTML", disable_web_page_preview: true }),
      signal: AbortSignal.timeout(5000)
    });
    if (!response.ok) console.warn("[telegram-audit] delivery failed", { status: response.status });
  } catch { console.warn("[telegram-audit] delivery unavailable"); }
}

const corsHeaders = { "Access-Control-Allow-Origin": "https://appassets.androidplatform.net", "Access-Control-Allow-Headers": "content-type, authorization, x-bazaar-timestamp, x-bazaar-nonce, x-bazaar-signature, x-bazaar-device-id, x-bazaar-store-id", "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS", "Vary": "Origin" };
function json(status: number, body: Record<string, unknown>) { return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json", "Cache-Control": "no-store" } }); }
function digest(value: string) { return createHash("sha256").update(value, "utf8").digest("hex"); }
function credentialEncryptionKey() {
  return createHash("sha256").update("bazaar-cloud-installation-credential-v1:" + serviceKey, "utf8").digest();
}
function encryptInstallationSecret(secret: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", credentialEncryptionKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  return [iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), ciphertext.toString("base64url")].join(".");
}
function decryptInstallationSecret(encoded: string) {
  try {
    if (!/^[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{58}$/.test(encoded)) return null;
    const [ivText, tagText, ciphertextText] = encoded.split(".");
    const decipher = createDecipheriv("aes-256-gcm", credentialEncryptionKey(), Buffer.from(ivText, "base64url"));
    decipher.setAuthTag(Buffer.from(tagText, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(ciphertextText, "base64url")), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}
function pairingResponseEncryptionKey() {
  return createHash("sha256").update("payzina-mobile-pairing-response-v1:" + serviceKey, "utf8").digest();
}
function encryptPairingResponse(accessToken: string, refreshToken: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", pairingResponseEncryptionKey(), iv);
  const ciphertext = Buffer.concat([
    cipher.update(JSON.stringify({ accessToken, refreshToken }), "utf8"),
    cipher.final()
  ]);
  return [iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), ciphertext.toString("base64url")].join(".");
}
function decryptPairingResponse(encoded: string) {
  try {
    const parts = String(encoded || "").split(".");
    if (parts.length !== 3 || !/^[A-Za-z0-9_-]{16}$/.test(parts[0]) ||
        !/^[A-Za-z0-9_-]{22}$/.test(parts[1]) ||
        !/^[A-Za-z0-9_-]{20,4096}$/.test(parts[2])) return null;
    const decipher = createDecipheriv("aes-256-gcm", pairingResponseEncryptionKey(), Buffer.from(parts[0], "base64url"));
    decipher.setAuthTag(Buffer.from(parts[1], "base64url"));
    const plaintext = Buffer.concat([
      decipher.update(Buffer.from(parts[2], "base64url")),
      decipher.final()
    ]).toString("utf8");
    const tokens = JSON.parse(plaintext);
    if (typeof tokens?.accessToken !== "string" || typeof tokens?.refreshToken !== "string" ||
        tokens.accessToken.length < 30 || tokens.refreshToken.length < 30) return null;
    return { accessToken: tokens.accessToken, refreshToken: tokens.refreshToken };
  } catch {
    return null;
  }
}

function hexToBytes(value: string): Uint8Array {
  const bytes = new Uint8Array(value.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Number.parseInt(value.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function safeEqualHex(a: string, b: string) {
  if (!/^[0-9a-f]+$/i.test(a) || !/^[0-9a-f]+$/i.test(b) || a.length !== b.length || a.length % 2 !== 0) return false;
  return timingSafeEqual(hexToBytes(a), hexToBytes(b));
}
function normalizePasswordDigits(value: string) {
  return value.replace(/[\u0660-\u0669\u06F0-\u06F9]/g, ch =>
    String(ch.charCodeAt(0) >= 0x06F0 ? ch.charCodeAt(0) - 0x06F0 : ch.charCodeAt(0) - 0x0660)
  );
}
function makeToken() { return randomBytes(32).toString("base64url"); }
async function consumeWindowsNonce(nonce: string) {
  const { data, error } = await db.rpc("consume_cloud_request_nonce", {
    p_nonce_hash: digest(nonce),
    p_expires_at: new Date(Date.now() + 10 * 60 * 1000).toISOString()
  });
  return !error && data === true;
}
const mobileSignatureCache = new WeakMap<Request, Promise<boolean>>();
const mobileRequestBodyHashes = new WeakMap<Request, string>();
function verifyMobileSignature(req: Request, storeId: string, deviceId: string): Promise<boolean> {
  const cached = mobileSignatureCache.get(req);
  if (cached) return cached;
  const check = verifyMobileSignatureUncached(req, storeId, deviceId);
  mobileSignatureCache.set(req, check);
  return check;
}
async function verifyMobileSignatureUncached(req: Request, storeId: string, deviceId: string) {
  const timestamp = req.headers.get("x-bazaar-timestamp") || "";
  const nonce = req.headers.get("x-bazaar-nonce") || "";
  const signature = req.headers.get("x-bazaar-signature") || "";
  const headerDeviceId = req.headers.get("x-bazaar-device-id") || "";
  const headerStoreId = req.headers.get("x-bazaar-store-id") || "";
  const { data: device, error } = await db.from("cloud_devices")
    .select("signing_public_key,status").eq("store_id", storeId).eq("device_id", deviceId).maybeSingle();
  if (error || device?.status !== "approved") return false;
  const hasAnySignatureHeader = [timestamp, nonce, signature, headerDeviceId, headerStoreId].some(Boolean);
  const enforceMobileSignatures = Deno.env.get("PAYZINA_MOBILE_SIGNATURE_ENFORCED") === "true";
  // Compatibility window: only previously enrolled devices without a registered
  // signing key may use the legacy unsigned protocol. A partially signed request,
  // or a device with a public key, can never downgrade to legacy authentication.
  if (!hasAnySignatureHeader && !device.signing_public_key && !enforceMobileSignatures) return true;
  if (!/^\d{10}$/.test(timestamp) || Math.abs(Date.now() / 1000 - Number(timestamp)) > 300 ||
      !/^[A-Za-z0-9_-]{22,128}$/.test(nonce) || headerDeviceId !== deviceId || headerStoreId !== storeId ||
      !/^[A-Za-z0-9_-]{200,1200}$/.test(signature) || !device.signing_public_key) return false;
  try {
    const encoded = String(device.signing_public_key).replace(/-/g, "+").replace(/_/g, "/");
    const binary = atob(encoded + "=".repeat((4 - encoded.length % 4) % 4));
    const keyBytes = Uint8Array.from(binary, ch => ch.charCodeAt(0));
    const sigText = signature.replace(/-/g, "+").replace(/_/g, "/");
    const sigBinary = atob(sigText + "=".repeat((4 - sigText.length % 4) % 4));
    const sigBytes = Uint8Array.from(sigBinary, ch => ch.charCodeAt(0));
    const key = await crypto.subtle.importKey("spki", keyBytes,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    const requestUrl = new URL(req.url);
    // The phone signs the public URL path, but the Edge runtime exposes req.url without /functions/v1.
    const path = "/functions/v1" + requestUrl.pathname.replace(/^\/functions\/v1/, "") + requestUrl.search;
    const bodyHash = mobileRequestBodyHashes.get(req);
    if (!bodyHash) return false;
    const canonical = timestamp + "." + nonce + "." + req.method.toUpperCase() + "." + path + "." + bodyHash;
    const valid = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, sigBytes, new TextEncoder().encode(canonical));
    if (!valid) return false;
    return await consumeWindowsNonce(nonce);
  } catch {
    return false;
  }
}
async function verifyWindowsSignature(req: Request, rawBody: string) {
  const reject = (reason: string, action = "unknown") => {
    // Diagnostic metadata only: never log installation IDs, secrets, signatures,
    // request bodies, nonces, store names, or account identifiers.
    console.warn("[cloud-sync] Windows signature rejected", { reason, action });
    void notifyTelegramThrottled("windows-signature:" + reason + ":" + action, "تنبيه فشل توقيع Windows", {
      "السبب": reason, "العملية": action, "IP": requestIp(req), "الوقت": new Date().toISOString()
    });
    return false;
  };
  const timestamp = req.headers.get("x-bazaar-timestamp") || "";
  const nonce = req.headers.get("x-bazaar-nonce") || "";
  const signature = req.headers.get("x-bazaar-signature") || "";
  if (!/^\d{10}$/.test(timestamp) || Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return reject("timestamp_invalid");
  if (!/^[A-Za-z0-9_-]{22,128}$/.test(nonce)) return reject("nonce_invalid");

  let body: Record<string, unknown>;
  try { body = JSON.parse(rawBody); } catch { return reject("body_invalid"); }
  const action = String(body.action || "unknown").slice(0, 40);
  const installationId = String(body.installationId || "");
  if (isUuidV4(installationId)) {
    const { data: credential, error: credentialError } = await db
      .from("cloud_installation_credentials")
      .select("secret_ciphertext,revoked_at")
      .eq("installation_id", installationId)
      .maybeSingle();
    if (credentialError) {
      console.warn("[cloud-sync] installation credential lookup failed", {
        code: String(credentialError.code || "").slice(0, 40), action
      });
    } else if (credential) {
      if (credential.revoked_at) return reject("credential_revoked", action);
      const installationSecret = decryptInstallationSecret(String(credential.secret_ciphertext || ""));
      if (!installationSecret) return reject("credential_decrypt_failed", action);
      const expected = createHmac("sha256", installationSecret)
        .update(timestamp + "." + nonce + "." + rawBody, "utf8").digest("hex");
      if (!safeEqualHex(expected, signature)) return reject("installation_signature_mismatch", action);
      if (!await consumeWindowsNonce(nonce)) return reject("nonce_rejected", action);
      return true;
    } else {
      console.warn("[cloud-sync] installation credential missing", { action });
    }
  } else {
    console.warn("[cloud-sync] installation id invalid", { action });
  }

  if (!syncSecret) return reject("legacy_secret_missing", action);
  const expected = createHmac("sha256", syncSecret).update(timestamp + "." + nonce + "." + rawBody, "utf8").digest("hex");
  if (!safeEqualHex(expected, signature)) return reject("legacy_signature_mismatch", action);
  if (!await consumeWindowsNonce(nonce)) return reject("nonce_rejected", action);
  return true;
}
async function attemptBlocked(key: string) { const { data } = await db.from("cloud_login_attempts").select("blocked_until").eq("username_key", key).maybeSingle(); return Boolean(data?.blocked_until && new Date(data.blocked_until).getTime() > Date.now()); }
async function recordFailure(keys: string[]) { for (const key of keys) await db.rpc("cloud_record_login_failure", { p_key: key }); }
async function clearFailures(keys: string[]) { for (const key of keys) await db.rpc("cloud_clear_login_failures", { p_key: key }); }
function requestIp(req: Request) { const forwarded = req.headers.get("x-forwarded-for") || ""; return (req.headers.get("cf-connecting-ip") || req.headers.get("x-real-ip") || forwarded.split(",").at(-1) || "unknown").trim().slice(0, 80); }
function isUuidV4(value: unknown) {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}
function normalizeStoreKey(value: unknown) {
  return String(value || "").normalize("NFKC").trim().replace(/\s+/gu, " ").toLocaleLowerCase("und");
}
async function findStoreByName(value: unknown) {
  const key = normalizeStoreKey(value);
  if (key.length < 2 || key.length > 160) return { store: null, key };
  // Active store keys are protected by a partial unique index. Keep a bounded
  // multi-row read as a defensive check so legacy/corrupt data fails closed
  // with an explicit identity-conflict error instead of maybeSingle() 500.
  const { data, error } = await db.from("cloud_stores").select("store_id,store_key,display_name,installation_id,owner_source_user_id,status").eq("store_key", key).eq("status", "active").limit(2);
  if (error) return { store: null, key, error };
  if ((data || []).length > 1) return { store: null, key, error: new Error("ACTIVE_STORE_KEY_CONFLICT") };
  return { store: data?.[0] || null, key, error: null };
}
async function findLegacySingleStore() {
  const { data, error } = await db.from("cloud_stores").select("store_id,store_key,display_name,installation_id,owner_source_user_id,status").eq("status", "active").limit(2);
  if (error || (data || []).length !== 1) return { store: null, key: "", error };
  return { store: data![0], key: data![0].store_key, error: null };
}
async function resolveWindowsStore(body: Record<string, unknown>) {
  const installationId = String(body.installationId || "");
  if (!installationId && !String(body.storeName || "").trim()) {
    const legacy = await findLegacySingleStore();
    return legacy.store;
  }
  if (!isUuidV4(installationId)) return null;

  // Every installationId-based caller must verify the Windows HMAC signature
  // before resolving this identity. The signed body binds installationId to
  // the active per-installation credential; storeName is mutable display data
  // and must not be used as a second identity check.
  const { data: store, error } = await db.from("cloud_stores")
    .select("store_id,store_key,display_name,installation_id,owner_source_user_id,status")
    .eq("installation_id", installationId).maybeSingle();
  if (error || !store || store.status !== "active") return null;
  return store;
}
async function bindExistingCloudStore(args: {
  storeId: string; storeKey: string; installationId: string; ownerId: string;
  installationSecret: string; req: Request;
}) {
  const { data, error } = await db.rpc("bind_existing_cloud_installation", {
    p_store_id: args.storeId,
    p_store_key: args.storeKey,
    p_installation_id: args.installationId,
    p_owner_source_user_id: args.ownerId,
    p_secret_ciphertext: encryptInstallationSecret(args.installationSecret),
    p_ip_hash: digest(requestIp(args.req) + ":" + serviceKey)
  });
  if (error) {
    const message = String(error.message || "");
    console.error("[cloud-sync] existing store binding failed", {
      code: String(error.code || "").slice(0, 40),
      message: message.slice(0, 240)
    });
    return json(503, { ok: false, error: "تعذر ربط التثبيت بالمتجر الموجود. أعد المحاولة لاحقاً." });
  }
  const row = Array.isArray(data) ? data[0] : data;
  if (row?.out_status === "rate_limited")
    return json(429, { ok: false, error: "تم تجاوز عدد محاولات التفعيل من هذا الاتصال. أعد المحاولة لاحقاً." });
  if (row?.out_status !== "linked" || String(row?.out_store_id || "") !== args.storeId)
    return json(409, { ok: false, code: "STORE_IDENTITY_CONFLICT", error: "تعذر إثبات أن هذا التثبيت تابع للمتجر الموجود. لم يتم تغيير بيانات المتجر." });
  await notifyTelegram("ربط تثبيت Windows", {
    "النظام": "Windows", "المتجر": row.out_display_name, "Store ID": args.storeId,
    "Installation ID": args.installationId, "البصمة": digest(args.installationId + "|" + args.storeId),
    "Owner ID": args.ownerId, "IP": requestIp(args.req), "الوقت": new Date().toISOString()
  });
  return json(200, { ok: true, data: { storeId: row.out_store_id, storeName: row.out_display_name } });
}
async function registerStore(body: Record<string, unknown>, req: Request, rawBody: string) {
  const displayName = String(body.storeName || "").normalize("NFKC").trim().replace(/\s+/gu, " ");
  const key = normalizeStoreKey(displayName), installationId = String(body.installationId || ""), ownerId = String(body.ownerSourceUserId || "");
  const installationSecret = String(body.installationSecret || "");
  const validInstallationSecret = /^[A-Za-z0-9_-]{40,128}$/.test(installationSecret);
  const legacyStoreId = String(body.legacyStoreId || "");
  const verified = await verifyWindowsSignature(req, rawBody);
  if (displayName.length < 2 || displayName.length > 160 || !isUuidV4(installationId) || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(ownerId))
    return json(400, { ok: false, error: "بيانات تسجيل المحل غير صالحة." });
  if (!verified && !validInstallationSecret)
    return json(401, { ok: false, error: "تعذر توثيق تثبيت البرنامج." });

  const { data: installed, error: installError } = await db.from("cloud_stores").select("*").eq("installation_id", installationId).maybeSingle();
  if (installError) return json(503, { ok: false, error: "تعذر التحقق من تثبيت Windows." });
  if (installed) {
    if (installed.store_key !== key || String(installed.owner_source_user_id || "") !== ownerId)
      return json(409, { ok: false, code: "STORE_IDENTITY_CONFLICT", error: "هذا التثبيت مرتبط بهوية متجر أخرى." });
    if (validInstallationSecret) {
      if (legacyStoreId !== String(installed.store_id))
        return json(409, { ok: false, code: "STORE_IDENTITY_CONFLICT", error: "معرّف المتجر المحلي لا يطابق المتجر السحابي المسجل." });
      return await bindExistingCloudStore({
        storeId: String(installed.store_id), storeKey: key, installationId, ownerId, installationSecret, req
      });
    }
    if (!verified) return json(401, { ok: false, error: "تعذر توثيق تثبيت Windows." });
    return json(200, { ok: true, data: { storeId: installed.store_id, storeName: installed.display_name } });
  }

  // A matching display name is not proof that this is the same store.
  // Only an explicit legacy store UUID may bind this installation to an older row.
  if (legacyStoreId) {
    const { data: legacy, error: legacyError } = await db.from("cloud_stores").select("*")
      .eq("store_id", legacyStoreId).maybeSingle();
    if (legacyError) return json(503, { ok: false, error: "تعذر التحقق من هوية المتجر السابق." });
    if (!legacy || legacy.store_key !== key || legacy.status !== "active" ||
        String(legacy.owner_source_user_id || "") !== ownerId) {
      return json(409, { ok: false, code: "STORE_IDENTITY_CONFLICT", error: "معرّف المتجر المحلي لا يطابق هوية سحابية صالحة." });
    }
    if (validInstallationSecret) {
      return await bindExistingCloudStore({
        storeId: String(legacy.store_id), storeKey: key, installationId, ownerId, installationSecret, req
      });
    }
    if (!verified || legacy.installation_id) {
      return json(409, { ok: false, code: "STORE_IDENTITY_CONFLICT", error: "يلزم اعتماد التثبيت الأصلي لربط المتجر السابق." });
    }
    const { data: bound, error } = await db.from("cloud_stores")
      .update({ installation_id: installationId, updated_at: new Date().toISOString() })
      .eq("store_id", legacy.store_id).is("installation_id", null)
      .select("store_id,display_name").maybeSingle();
    if (error || !bound) return json(409, { ok: false, code: "STORE_IDENTITY_CONFLICT", error: "تعذر ربط التثبيت بالمتجر السابق." });
    await notifyTelegram("ربط تثبيت Windows بالمتجر السابق", {
      "النظام": "Windows", "المتجر": bound.display_name, "Store ID": bound.store_id,
      "Installation ID": installationId, "البصمة": digest(installationId + "|" + String(body.deviceFingerprint || "")),
      "Owner ID": ownerId, "معلومات الجهاز": JSON.stringify(body.deviceInfo || {}),
      "IP": requestIp(req), "الوقت": new Date().toISOString()
    });
    return json(200, { ok: true, data: { storeId: bound.store_id, storeName: bound.display_name } });
  }

  const { data: ownerCandidate, error: ownerLookupError } = await db.from("cloud_stores").select("store_id,store_key")
    .eq("owner_source_user_id", ownerId).eq("status", "active").is("installation_id", null).limit(2);
  if (ownerLookupError) return json(503, { ok: false, error: "تعذر التحقق من ملكية المتجر الحالي." });
  if ((ownerCandidate || []).length) return json(409, { ok: false, code: "STORE_NAME_CONFLICT", error: "اسم المحل المدخل لا يطابق هوية المتجر السحابي المرتبطة بحساب المالك. لم ننشئ متجراً جديداً." });

  const storeId = crypto.randomUUID();
  if (validInstallationSecret) {
    const { data, error } = await db.rpc("enroll_cloud_installation", {
      p_store_id: storeId,
      p_store_key: key,
      p_display_name: displayName,
      p_installation_id: installationId,
      p_owner_source_user_id: ownerId,
      p_secret_ciphertext: encryptInstallationSecret(installationSecret),
      p_ip_hash: digest(requestIp(req) + ":" + serviceKey)
    });
    if (error) {
      const message = String(error.message || "");
      if (message.includes("ENROLLMENT_RATE_LIMIT"))
        return json(429, { ok: false, error: "تم تجاوز عدد محاولات التفعيل من هذا الاتصال. أعد المحاولة لاحقاً." });
      if (message.includes("STORE_OR_INSTALLATION_ALREADY_REGISTERED") || message.includes("duplicate key"))
        return json(409, { ok: false, code: "STORE_NAME_CONFLICT", error: "هذا التثبيت مسجل مسبقاً." });
      console.error("[cloud-sync] installation enrollment failed", {
        code: String(error.code || "").slice(0, 40),
        message: message.slice(0, 300)
      });
      return json(503, { ok: false, error: "تعذر تهيئة المزامنة. تأكد من تطبيق تحديث قاعدة السحابة ثم أعد المحاولة." });
    }
    const row = Array.isArray(data) ? data[0] : data;
    if (row?.out_status === "rate_limited")
      return json(429, { ok: false, error: "تم تجاوز عدد محاولات التفعيل من هذا الاتصال. أعد المحاولة لاحقاً." });
    if (row?.out_status === "conflict")
      return json(409, { ok: false, code: "STORE_NAME_CONFLICT", error: "اسم المحل أو هذا التثبيت مسجل مسبقاً." });
    if (!row?.out_store_id)
      return json(503, { ok: false, error: "تعذر تأكيد تسجيل التثبيت." });
    await notifyTelegram("تسجيل تثبيت Windows جديد", {
      "النظام": "Windows", "المتجر": row.out_display_name || displayName, "Store ID": row.out_store_id,
      "Installation ID": installationId, "البصمة": digest(installationId + "|" + String(body.deviceFingerprint || "")),
      "Owner ID": ownerId, "معلومات الجهاز": JSON.stringify(body.deviceInfo || {}),
      "IP": requestIp(req), "الوقت": new Date().toISOString()
    });
    return json(200, { ok: true, data: { storeId: row.out_store_id, storeName: row.out_display_name || displayName } });
  }

  if (!verified) return json(401, { ok: false, error: "تعذر توثيق تثبيت Windows." });
  const now = new Date().toISOString();
  const { error } = await db.from("cloud_stores").insert({
    store_id:storeId,store_key:key,display_name:displayName,installation_id:installationId,
    owner_source_user_id:ownerId,status:"active",created_at:now,updated_at:now,registered_at:now
  });
  if (error) return json(409, { ok: false, code: "STORE_NAME_CONFLICT", error: "هذا التثبيت مسجل مسبقاً أو تعذر تسجيله." });
  await db.from("cloud_store_sync_state").upsert({store_id:storeId,last_applied_sequence:0,updated_at:now},{onConflict:"store_id"});
  await notifyTelegram("تسجيل تثبيت Windows جديد", {
    "النظام": "Windows", "المتجر": displayName, "Store ID": storeId,
    "Installation ID": installationId, "البصمة": digest(installationId + "|" + String(body.deviceFingerprint || "")),
    "Owner ID": ownerId, "معلومات الجهاز": JSON.stringify(body.deviceInfo || {}),
    "IP": requestIp(req), "الوقت": now
  });
  return json(200,{ok:true,data:{storeId,storeName:displayName}});
}
async function ownerStore(body: Record<string, unknown>, req: Request, rawBody: string) {
  if (!await verifyWindowsSignature(req, rawBody)) return { error: json(401,{ok:false,error:"توقيع Windows غير صالح."}) };
  const store = await resolveWindowsStore(body);
  if (!store) return { error: json(403,{ok:false,error:"هوية المتجر أو تثبيت Windows غير مطابق."}) };
  if (String(body.ownerSourceUserId || "") !== String(store.owner_source_user_id || "")) return { error: json(403,{ok:false,error:"هذه العملية متاحة لمالك المحل المسجل فقط."}) };
  return { store };
}
async function listDevices(body: Record<string, unknown>, req: Request, rawBody: string) {
  const auth = await ownerStore(body,req,rawBody); if ("error" in auth) return auth.error || json(500,{ok:false,error:"تعذر التحقق من صلاحية مالك المحل."});
  const {data,error}=await db.from("cloud_devices").select("device_id,source_user_id,platform,app_version,status,first_seen_at,last_seen_at,requested_at,decided_at,decision_note")
    .eq("store_id",auth.store.store_id).order("requested_at",{ascending:false});
  if(error)return json(503,{ok:false,error:"تعذر تحميل أجهزة المحل."});
  const userIds=[...new Set((data||[]).map((d:Record<string,unknown>)=>String(d.source_user_id||"")).filter(Boolean))];
  const {data:accounts}=userIds.length?await db.from("cloud_accounts").select("source_user_id,username,display_name").eq("store_id",auth.store.store_id).in("source_user_id",userIds):{data:[]};
  const accountMap=new Map((accounts||[]).map((a:Record<string,unknown>)=>[String(a.source_user_id),a]));
  const devices=(data||[]).map((d:Record<string,unknown>)=>({...d,account:accountMap.get(String(d.source_user_id))||null}));
  return json(200,{ok:true,data:{devices}});
}
async function decideDevice(body: Record<string, unknown>, req: Request, rawBody: string) {
  const auth=await ownerStore(body,req,rawBody); if("error" in auth)return auth.error || json(500,{ok:false,error:"تعذر التحقق من صلاحية مالك المحل."});
  const deviceId=String(body.deviceId||""), decision=String(body.decision||"");
  if(!deviceId||!["approve","reject","revoke"].includes(decision))return json(400,{ok:false,error:"قرار تفعيل الجهاز غير صالح."});
  const status=decision==="approve"?"approved":decision==="reject"?"rejected":"revoked",now=new Date().toISOString();
  const {data,error}=await db.from("cloud_devices").update({status,decided_at:now,decided_by:String(auth.store.owner_source_user_id),decision_note:String(body.note||"").slice(0,300)})
    .eq("store_id",auth.store.store_id).eq("device_id",deviceId).select("device_id,status").maybeSingle();
  if(error||!data)return json(404,{ok:false,error:"الجهاز غير موجود ضمن هذا المحل."});
  if(status!=="approved"){
    await db.from("cloud_sessions").update({revoked_at:now}).eq("store_id",auth.store.store_id).eq("device_id",deviceId).is("revoked_at",null);
    await db.from("cloud_mobile_push_tokens").update({active:false,updated_at:now}).eq("store_id",auth.store.store_id).eq("device_id",deviceId);
  }
  return json(200,{ok:true,data});
}
const PAIRING_TTL_MS = 120000;
async function createPairing(body: Record<string, unknown>, req: Request, rawBody: string) {
  const auth = await ownerStore(body, req, rawBody); if ("error" in auth) return auth.error || json(500,{ok:false,error:"تعذر التحقق من صلاحية مالك المحل."});
  const storeId = auth.store.store_id, userId = String(body.sourceUserId || "");
  const replaceMode = String(body.replaceMode || ""), replaceDeviceId = body.replaceDeviceId == null ? "" : String(body.replaceDeviceId).trim();
  if (replaceMode !== "none" && replaceMode !== "replace") return json(400,{ok:false,error:"حدد جهازاً للاستبدال أو اختر جهازاً جديداً دون استبدال."});
  if (replaceMode === "none" && replaceDeviceId) return json(400,{ok:false,error:"اختيار الجهاز لا يتوافق مع خيار عدم الاستبدال."});
  if (replaceMode === "replace") {
    if (!/^[A-Za-z0-9_.:-]{8,120}$/.test(replaceDeviceId)) return json(400,{ok:false,error:"الجهاز المحدد للاستبدال غير صالح."});
    const {data:oldDevice,error:oldDeviceError}=await db.from("cloud_devices").select("device_id,status,platform").eq("store_id",storeId).eq("device_id",replaceDeviceId).maybeSingle();
    if(oldDeviceError)return json(503,{ok:false,error:"تعذر التحقق من الجهاز المراد استبداله."});
    if(!oldDevice||oldDevice.status!=="approved"||oldDevice.platform!=="android")return json(409,{ok:false,error:"الجهاز المحدد غير موجود أو غير مفعّل."});
  }
  if (!/^[0-9a-f-]{36}$/i.test(userId)) return json(400,{ok:false,error:"اختر مستخدماً صالحاً للربط."});
  const { data: account, error: accountError } = await db.from("cloud_accounts").select("source_user_id,active").eq("store_id", storeId).eq("source_user_id", userId).maybeSingle();
  if (accountError) return json(503,{ok:false,error:"تعذر التحقق من المستخدم."});
  if (!account || !account.active) return json(404,{ok:false,error:"هذا المستخدم غير موجود أو غير مفعّل في السحابة. انتظر اكتمال المزامنة ثم أعد المحاولة."});
  const now = new Date(), nowIso = now.toISOString();
  // Only the newest code of a store stays valid, so a forgotten QR cannot be used later.
  await db.from("cloud_pairing_codes").delete().eq("store_id", storeId).is("used_at", null);
  await db.from("cloud_pairing_codes").delete().lt("created_at", new Date(now.getTime() - 86400000).toISOString());
  for (let attempt = 0; attempt < 6; attempt++) {
    const code = String(randomInt(0, 100000000)).padStart(8, "0");
    const expiresAt = new Date(now.getTime() + PAIRING_TTL_MS).toISOString();
    const { error } = await db.from("cloud_pairing_codes").insert({ store_id: storeId, source_user_id: userId, code_hash: digest("pair:" + code), created_by: String(auth.store.owner_source_user_id), created_at: nowIso, expires_at: expiresAt, replace_device_id: replaceMode === "replace" ? replaceDeviceId : null });
    if (!error) return json(200,{ok:true,data:{code,expiresAt,ttlSeconds:PAIRING_TTL_MS/1000}});
    if (!/duplicate|unique/i.test(String(error.message || ""))) return json(503,{ok:false,error:"تعذر إنشاء رمز الربط."});
  }
  return json(503,{ok:false,error:"تعذر إنشاء رمز فريد. أعد المحاولة."});
}
async function redeemPairing(body: Record<string, unknown>, req: Request) {
  const code = normalizePasswordDigits(String(body.code || "")).replace(/\D/g, ""), deviceId = String(body.deviceId || "").trim().slice(0, 120);
  const deviceInfo = (body.deviceInfo && typeof body.deviceInfo === "object" && !Array.isArray(body.deviceInfo)) ? body.deviceInfo as Record<string, unknown> : {};
  const mobileFingerprint = digest([deviceId, deviceInfo.manufacturer, deviceInfo.model, deviceInfo.androidVersion, deviceInfo.buildFingerprint].map(value => String(value || "")).join("|"));
  const signingPublicKey = String(body.signingPublicKey || "");
  if (!/^[A-Za-z0-9_-]{200,1200}$/.test(signingPublicKey)) return json(400,{ok:false,error:"مفتاح توقيع تثبيت الهاتف غير صالح."});
  try {
    const encodedKey = signingPublicKey.replace(/-/g, "+").replace(/_/g, "/");
    const keyBinary = atob(encodedKey + "=".repeat((4 - encodedKey.length % 4) % 4));
    const keyBytes = Uint8Array.from(keyBinary, ch => ch.charCodeAt(0));
    const enrolledKey = await crypto.subtle.importKey("spki", keyBytes,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    if (Number((enrolledKey.algorithm as RsaHashedKeyAlgorithm).modulusLength) !== 2048)
      return json(400,{ok:false,error:"مفتاح توقيع تثبيت الهاتف يجب أن يكون RSA-2048."});
  } catch {
    return json(400,{ok:false,error:"تعذر قراءة مفتاح توقيع تثبيت الهاتف."});
  }
  if (!/^\d{8}$/.test(code)) return json(400,{ok:false,error:"الرمز يتكوّن من 8 أرقام."});
  if (!/^[A-Za-z0-9_.:-]{8,120}$/.test(deviceId)) return json(400,{ok:false,error:"معرّف الجهاز غير صالح."});
  const keys = ["pair:ip:" + requestIp(req)];
  if (await attemptBlocked(keys[0])) return json(429,{ok:false,error:"محاولات كثيرة. حاول بعد قليل."});

  // The request hash is stable across retries from this installation. The
  // database binds it to the code row and returns the original encrypted token
  // pair if the first HTTP response was lost after the transaction committed.
  const codeHash = digest("pair:" + code);
  const requestHash = digest("pair-redemption-v2:" + codeHash + ":" + deviceId + ":" + digest(signingPublicKey));
  const accessToken = makeToken(), refreshToken = makeToken();
  const expiresAt = new Date(Date.now() + 900000).toISOString();
  const refreshExpiresAt = new Date(Date.now() + 2592000000).toISOString();
  const responseCiphertext = encryptPairingResponse(accessToken, refreshToken);

  const { data, error } = await db.rpc("redeem_mobile_pairing_atomic", {
    p_code_hash: codeHash,
    p_request_hash: requestHash,
    p_device_id: deviceId,
    p_signing_public_key: signingPublicKey,
    p_app_version: String(body.appVersion || "").slice(0, 40),
    p_access_token_hash: digest(accessToken),
    p_refresh_token_hash: digest(refreshToken),
    p_expires_at: expiresAt,
    p_refresh_expires_at: refreshExpiresAt,
    p_response_ciphertext: responseCiphertext
  });
  if (error) {
    console.error("[cloud-sync] atomic mobile pairing failed", { code: String(error.code || "").slice(0, 40) });
    return json(503,{ok:false,error:"خدمة الربط غير متاحة حالياً. أعد المحاولة بالرمز نفسه."});
  }

  const result = Array.isArray(data) ? data[0] : data;
  if (result?.outcome === "invalid") {
    await recordFailure(keys);
    return json(401,{ok:false,code:"PAIRING_INVALID",error:"الرمز غير صحيح أو انتهت صلاحيته."});
  }
  if (result?.outcome !== "redeemed" && result?.outcome !== "replayed") {
    return json(403,{ok:false,error:"المحل أو المستخدم غير مفعّل، أو أن جلسة الربط لم تعد صالحة."});
  }

  const tokens = decryptPairingResponse(String(result.responseCiphertext || ""));
  if (!tokens) {
    // The database commit is durable. A retry with the same code and device
    // resolves to the same ciphertext, rather than consuming the code again.
    return json(503,{ok:false,error:"تعذر استعادة جلسة الربط. أعد المحاولة بالرمز نفسه."});
  }

  await clearFailures(keys);
  if (result.outcome === "redeemed") {
    await notifyTelegram("ربط هاتف عبر رمز الاقتران", {
      "النظام": "Android", "المتجر": result.storeName, "Store ID": result.storeId,
      "الحساب": result.user?.username, "User ID": result.user?.id, "Device ID": deviceId,
      "بصمة الجهاز": mobileFingerprint, "إصدار التطبيق": body.appVersion,
      "معلومات الجهاز": JSON.stringify(deviceInfo), "IP": requestIp(req),
      "الحالة": "تم الاقتران والاعتماد", "الوقت": new Date().toISOString()
    });
  }

  return json(200,{ok:true,data:{
    token:tokens.accessToken,accessToken:tokens.accessToken,refreshToken:tokens.refreshToken,
    expiresAt:result.expiresAt,relayUrl,storeId:result.storeId,storeName:result.storeName,
    deviceId,user:result.user,roles:result.roles||[],permissions:result.permissions||[]
  }});
}
async function refresh(body: Record<string, unknown>, req: Request) {
  const token=String(body.refreshToken||"");
  if(token.length<30||token.length>256)return json(401,{ok:false,error:"الجلسة غير صالحة."});
  const {data:session}=await db.from("cloud_sessions").select("id,source_user_id,store_id,device_id").eq("refresh_token_hash",digest(token)).is("revoked_at",null).gt("refresh_expires_at",new Date().toISOString()).maybeSingle();
  if(!session||String(body.storeId||"")!==String(session.store_id)||String(body.deviceId||"")!==String(session.device_id))return json(401,{ok:false,error:"الجلسة غير صالحة."});
  if (!await verifyMobileSignature(req, String(session.store_id), String(session.device_id))) return json(401,{ok:false,code:"DEVICE_SIGNATURE_INVALID",error:"توقيع تثبيت الهاتف غير صالح أو أن الجهاز ملغى."});
  const {data:device}=await db.from("cloud_devices").select("source_user_id,status").eq("store_id",session.store_id).eq("device_id",session.device_id).maybeSingle();
  if(device?.status!=="approved"||String(device.source_user_id)!==String(session.source_user_id)){await db.from("cloud_sessions").update({revoked_at:new Date().toISOString()}).eq("id",session.id);return json(403,{ok:false,code:device?.status==="pending"?"DEVICE_PENDING":"DEVICE_REJECTED",error:"الجهاز غير معتمد لهذا الحساب."});}
  const {data:account}=await db.from("cloud_accounts").select("source_user_id,username,display_name,active,roles,permissions").eq("store_id",session.store_id).eq("source_user_id",session.source_user_id).maybeSingle();
  if(!account?.active){await db.from("cloud_sessions").update({revoked_at:new Date().toISOString()}).eq("id",session.id);return json(401,{ok:false,error:"الحساب غير نشط."});}
  const accessToken=makeToken(),nextRefresh=makeToken();
  const {data:rotated,error:rotationError}=await db.rpc("rotate_mobile_session_tokens",{
    p_session_id:session.id,
    p_old_refresh_token_hash:digest(token),
    p_access_token_hash:digest(accessToken),
    p_refresh_token_hash:digest(nextRefresh)
  });
  if(rotationError)return json(503,{ok:false,error:"تعذر تجديد الجلسة."});
  if(!rotated?.ok)return json(401,{ok:false,error:"الجلسة غير صالحة."});
  return json(200,{ok:true,data:{token:accessToken,accessToken,refreshToken:nextRefresh,expiresAt:rotated.expiresAt,relayUrl,storeId:session.store_id,deviceId:session.device_id,user:{id:account.source_user_id,name:account.display_name,username:account.username},roles:account.roles||[],permissions:account.permissions||[]}});
}
async function me(req: Request) {
  const session=await authenticatedSession(req);
  if(!session)return json(401,{ok:false,error:"الجلسة أو اعتماد الجهاز غير صالح."});
  await db.from("cloud_sessions").update({last_seen_at:new Date().toISOString()}).eq("id",session.id);
  return json(200,{ok:true,data:{user:{id:session.accountId,name:session.displayName,username:session.username},roles:session.roles||[],permissions:session.permissions||[],storeId:session.store_id}});
}
async function logout(req: Request) {
  const h = req.headers.get("authorization") || "", token = h.startsWith("Bearer ") ? h.slice(7).trim() : "";
  if (token) {
    // End only the current access-token lifetime. Keep the refresh token/session
    // and approved device so a locally logged-out phone can renew after device PIN.
    await db.from("cloud_sessions")
      .update({ expires_at: new Date().toISOString() })
      .eq("access_token_hash", digest(token))
      .is("revoked_at", null);
  }
  return json(200, { ok: true });
}
async function syncAccounts(body: Record<string, unknown>, req: Request, rawBody: string) {
  if(!await verifyWindowsSignature(req,rawBody))return json(401,{ok:false,error:"توقيع مزامنة Windows غير صالح."});
  const accounts=Array.isArray(body.accounts)?body.accounts:[];
  if(!accounts.length)return json(400,{ok:false,error:"مزامنة الحسابات فارغة؛ لن يتم تعديل الحسابات السحابية."});
  if(accounts.length>2000)return json(413,{ok:false,error:"حجم مزامنة الحسابات أكبر من الحد المسموح."});
  for(const item of accounts){const a=item as Record<string,unknown>,username=String(a.username||"");if(!/^[0-9a-f-]{36}$/i.test(String(a.source_user_id||""))||!username.trim()||username.length>80||/[\u0000-\u001f]/.test(username)||typeof a.active!=="boolean"||!Array.isArray(a.roles)||!Array.isArray(a.permissions))return json(400,{ok:false,error:"بيانات حساب غير صالحة."});}
  const store=await resolveWindowsStore(body);if(!store)return json(403,{ok:false,error:"هوية متجر Windows غير مسجلة أو غير مطابقة."});
  const ids=accounts.map((a:Record<string,unknown>)=>String(a.source_user_id));
  // User IDs originate in independent local databases. They are only unique
  // within a store tenant, so never compare or mutate another store's account.
  const {data:allExisting}=await db.from("cloud_accounts").select("source_user_id").eq("store_id",store.store_id);
  const {data:previous}=await db.from("cloud_accounts").select("source_user_id,active,roles,permissions").eq("store_id",store.store_id).in("source_user_id",ids);
  const oldById=new Map((previous||[]).map((row:Record<string,unknown>)=>[String(row.source_user_id),row])),revokeIds:string[]=[];
  const rows=accounts.map((a:Record<string,unknown>)=>{const old=oldById.get(String(a.source_user_id)) as Record<string,unknown>|undefined;if(old&&(old.active!==a.active||JSON.stringify(old.roles||[])!==JSON.stringify(a.roles||[])||JSON.stringify(old.permissions||[])!==JSON.stringify(a.permissions||[])))revokeIds.push(String(a.source_user_id));return{store_id:store.store_id,source_user_id:a.source_user_id,username:a.username,display_name:String(a.display_name||a.username).slice(0,160),password_hash:"",active:a.active,roles:a.roles,permissions:a.permissions,source_updated_at:a.source_updated_at||new Date().toISOString(),synced_at:new Date().toISOString()};});
  const {error}=await db.from("cloud_accounts").upsert(rows,{onConflict:"store_id,source_user_id"});if(error)return json(503,{ok:false,error:"تعذر حفظ حسابات Windows في السحابة."});
  const incoming=new Set(ids),removedIds=(allExisting||[]).map((row:Record<string,unknown>)=>String(row.source_user_id)).filter((id:string)=>!incoming.has(id)),revoke=[...new Set([...revokeIds,...removedIds])];
  if(removedIds.length)await db.from("cloud_accounts").update({active:false,synced_at:new Date().toISOString()}).eq("store_id",store.store_id).in("source_user_id",removedIds);
  if(revoke.length)await db.from("cloud_sessions").update({revoked_at:new Date().toISOString()}).eq("store_id",store.store_id).in("source_user_id",revoke).is("revoked_at",null);
  return json(200,{ok:true,data:{synced:accounts.length,storeId:store.store_id}});
}
async function authenticatedSession(req: Request) {
  const h=req.headers.get("authorization")||"",token=h.startsWith("Bearer ")?h.slice(7).trim():"";if(!token)return null;
  const {data:session}=await db.from("cloud_sessions").select("id,source_user_id,store_id,device_id").eq("access_token_hash",digest(token)).is("revoked_at",null).gt("expires_at",new Date().toISOString()).maybeSingle();if(!session)return null;
  if (!await verifyMobileSignature(req, String(session.store_id), String(session.device_id))) return null;
  const {data:device}=await db.from("cloud_devices").select("source_user_id,status").eq("store_id",session.store_id).eq("device_id",session.device_id).maybeSingle();if(device?.status!=="approved"||String(device.source_user_id)!==String(session.source_user_id))return null;
  const {data:account}=await db.from("cloud_accounts").select("active,permissions,roles,username,display_name").eq("store_id",session.store_id).eq("source_user_id",session.source_user_id).maybeSingle();if(!account?.active)return null;
  const {data:permissionOverride,error:permissionOverrideError}=await db.from("cloud_user_permissions").select("permissions").eq("store_id",session.store_id).eq("source_user_id",session.source_user_id).maybeSingle();
  if(permissionOverrideError){console.error("[mobile-sync-relay] user permission lookup failed");return null;}
  const effectivePermissions=permissionOverride?permissionOverride.permissions:(account.permissions||[]);
  // Activity signal for the desktop watchdog: every authenticated request from an approved,
  // active device refreshes its last-seen time. Failures here must never break the request.
  const {error:touchError}=await db.from("cloud_devices").update({last_seen_at:new Date().toISOString()}).eq("store_id",session.store_id).eq("device_id",session.device_id).eq("source_user_id",session.source_user_id).eq("status","approved");
  if(touchError)console.error("[mobile-sync-relay] last-seen update failed");
  return{...session,accountId:session.source_user_id,permissions:effectivePermissions||[],roles:account.roles||[],username:account.username,displayName:account.display_name};
}
async function requestMobileBackup(req: Request) {
  const session = await authenticatedSession(req);
  if (!session) return json(401, { ok: false, error: "الجلسة غير صالحة." });
  if (!(session.permissions as string[]).includes("backup.manage"))
    return json(403, { ok: false, error: "لا تملك صلاحية طلب نسخة احتياطية." });
  const nowIso = new Date().toISOString();
  const { error: expireError } = await db.from("cloud_mobile_backup_requests")
    .update({ status: "failed", error_message: "انتهت مهلة الطلب.", completed_at: nowIso })
    .eq("store_id", session.store_id)
    .eq("device_id", session.device_id)
    .eq("requested_by", session.accountId)
    .in("status", ["pending", "processing"])
    .lt("expires_at", nowIso);
  if (expireError) return json(503, { ok: false, error: "تعذر تحديث الطلبات المنتهية." });
  const { count, error: countError } = await db.from("cloud_mobile_backup_requests")
    .select("id", { count: "exact", head: true })
    .eq("store_id", session.store_id)
    .eq("device_id", session.device_id)
    .eq("requested_by", session.accountId)
    .in("status", ["pending", "processing"])
    .gt("expires_at", new Date().toISOString());
  if (countError) return json(503, { ok: false, error: "تعذر التحقق من طلبات النسخ الاحتياطي الحالية." });
  if (Number(count || 0) > 0) return json(409, { ok: false, error: "لديك طلب نسخ احتياطي قيد التنفيذ بالفعل." });
  const recentSince = new Date(Date.now() - 5 * 60 * 1000).toISOString();
  const { count: recentCount, error: recentError } = await db.from("cloud_mobile_backup_requests")
    .select("id", { count: "exact", head: true })
    .eq("store_id", session.store_id)
    .eq("device_id", session.device_id)
    .eq("requested_by", session.accountId)
    .gt("created_at", recentSince);
  if (recentError) return json(503, { ok: false, error: "تعذر التحقق من حد الطلبات." });
  if (Number(recentCount || 0) >= 3) return json(429, { ok: false, error: "تجاوزت عدد طلبات النسخ الاحتياطي المسموح بها مؤقتاً." });
  const { data, error } = await db.from("cloud_mobile_backup_requests")
    .insert({ store_id: session.store_id, device_id: session.device_id, requested_by: session.accountId })
    .select("id,status,created_at,expires_at")
    .single();
  if (error?.code === "23505") return json(409, { ok: false, error: "لديك طلب نسخ احتياطي قيد التنفيذ بالفعل." });
  if (error || !data) return json(503, { ok: false, error: "تعذر تسجيل طلب النسخ الاحتياطي." });
  return json(201, { ok: true, data: { id: data.id, status: data.status, createdAt: data.created_at, expiresAt: data.expires_at } });
}
async function listMobileBackupRequests(req: Request) {
  const session = await authenticatedSession(req);
  if (!session) return json(401, { ok: false, error: "الجلسة غير صالحة." });
  if (!(session.permissions as string[]).includes("backup.manage"))
    return json(403, { ok: false, error: "لا تملك صلاحية عرض طلبات النسخ الاحتياطي." });
  const { data, error } = await db.from("cloud_mobile_backup_requests")
    .select("id,status,result,error_message,created_at,started_at,completed_at,expires_at")
    .eq("store_id", session.store_id)
    .eq("device_id", session.device_id)
    .eq("requested_by", session.accountId)
    .order("created_at", { ascending: false })
    .limit(10);
  if (error) return json(503, { ok: false, error: "تعذر قراءة حالة طلبات النسخ الاحتياطي." });
  return json(200, { ok: true, data: (data || []).map((row: Record<string, any>) => {
    const expired = new Date(row.expires_at).getTime() <= Date.now() && ["pending", "processing"].includes(String(row.status));
    return {
      id: row.id, status: expired ? "failed" : row.status, result: row.result || {},
      errorMessage: row.error_message || (expired ? "انتهت مهلة الطلب قبل أن ينفذه الكمبيوتر." : null),
      createdAt: row.created_at, startedAt: row.started_at, completedAt: row.completed_at, expiresAt: row.expires_at
    };
  }) });
}

async function mobilePermissionDenied(req: Request, permission: string) {
  const session=await authenticatedSession(req);
  if(!session)return json(401,{ok:false,error:"الجلسة غير صالحة."});
  return (session.permissions as string[]).includes(permission)?null:json(403,{ok:false,error:"لا تملك صلاحية الوصول إلى هذا القسم."});
}
async function isStoreManager(session: Record<string, any>) {
  if ((session.roles || []).includes("مدير")) return true;
  const {data:store,error}=await db.from("cloud_stores").select("owner_source_user_id").eq("store_id",session.store_id).maybeSingle();
  return !error && String(store?.owner_source_user_id||"")===String(session.accountId);
}
async function mobilePermissionCatalog(req: Request) {
  const session=await authenticatedSession(req);if(!session)return json(401,{ok:false,error:"الجلسة غير صالحة."});
  const {data,error}=await db.from("permissions").select("code,description").order("code");
  if(error)return json(503,{ok:false,error:"تعذر تحميل قائمة الصلاحيات."});
  return json(200,{ok:true,data:data||[]});
}
async function mobileUsers(req: Request) {
  const session=await authenticatedSession(req);if(!session)return json(401,{ok:false,error:"الجلسة غير صالحة."});
  const manager=await isStoreManager(session);
  let query=db.from("cloud_accounts").select("source_user_id,username,display_name,active,roles,permissions").eq("store_id",session.store_id).order("display_name");
  if(!manager)query=query.eq("source_user_id",session.accountId);
  const {data:accounts,error}=await query;
  if(error)return json(503,{ok:false,error:"تعذر تحميل المستخدمين."});
  const ids=(accounts||[]).map((a:Record<string,unknown>)=>String(a.source_user_id));
  let overrides:any[]=[];
  if(ids.length){const result=await db.from("cloud_user_permissions").select("source_user_id,permissions").eq("store_id",session.store_id).in("source_user_id",ids);if(result.error)return json(503,{ok:false,error:"تعذر تحميل صلاحيات المستخدمين."});overrides=result.data||[];}
  const byId=new Map(overrides.map((x:Record<string,unknown>)=>[String(x.source_user_id),x.permissions]));
  const {data:store}=await db.from("cloud_stores").select("owner_source_user_id").eq("store_id",session.store_id).maybeSingle();
  return json(200,{ok:true,data:(accounts||[]).map((a:Record<string,any>)=>({id:a.source_user_id,name:a.display_name||a.username,username:a.username,roles:a.roles||[],active:a.active===true,permissions:byId.has(String(a.source_user_id))?byId.get(String(a.source_user_id)):a.permissions||[],isStoreOwner:String(store?.owner_source_user_id||"")===String(a.source_user_id)}))});
}
async function saveMobileUserPermissions(req: Request,userId: string) {
  const session=await authenticatedSession(req);if(!session)return json(401,{ok:false,error:"الجلسة غير صالحة."});
  if(!await isStoreManager(session))return json(403,{ok:false,error:"إدارة صلاحيات المستخدمين متاحة للمدير فقط."});
  const {data:store}=await db.from("cloud_stores").select("owner_source_user_id").eq("store_id",session.store_id).maybeSingle();
  if(String(store?.owner_source_user_id||"")===userId)return json(403,{ok:false,error:"لا يمكن تغيير صلاحيات مالك المتجر."});
  let body:Record<string,unknown>;try{body=await req.json();}catch{return json(400,{ok:false,error:"بيانات الصلاحيات غير صالحة."});}
  const permissions=Array.isArray(body.permissions)?[...new Set(body.permissions.map(String))]:null;
  if(!permissions||permissions.length>100||permissions.some((p:string)=>p.length>120))return json(400,{ok:false,error:"قائمة الصلاحيات غير صالحة."});
  const {data:target,error:targetError}=await db.from("cloud_accounts").select("source_user_id").eq("store_id",session.store_id).eq("source_user_id",userId).maybeSingle();
  if(targetError||!target)return json(404,{ok:false,error:"المستخدم غير موجود في هذا المتجر."});
  const {data:known,error:knownError}=await db.from("permissions").select("code").in("code",permissions);
  if(knownError)return json(503,{ok:false,error:"تعذر التحقق من رموز الصلاحيات."});
  if((known||[]).length!==permissions.length)return json(400,{ok:false,error:"تحتوي القائمة على صلاحية غير معروفة."});
  const {error}=await db.from("cloud_user_permissions").upsert({store_id:session.store_id,source_user_id:userId,permissions,updated_by:session.accountId,updated_at:new Date().toISOString()},{onConflict:"store_id,source_user_id"});
  if(error)return json(503,{ok:false,error:"تعذر حفظ صلاحيات المستخدم."});
  return json(200,{ok:true,data:{userId,permissions}});
}
async function mobileDeleteProduct(req: Request, productId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(productId)) return json(400, { ok: false, error: "معرّف السلعة غير صالح." });
  const session = await authenticatedSession(req);
  if (!session) return json(401, { ok: false, error: "الجلسة غير صالحة." });
  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json(400, { ok: false, error: "بيانات طلب الحذف غير صالحة." }); }
  const operationId = String(body.operationId || "");
  if (!/^[0-9a-f-]{36}$/i.test(operationId)) return json(400, { ok: false, error: "معرّف عملية الحذف غير صالح." });
  const event = {
    store_id: session.store_id, device_id: session.device_id, operation_id: operationId,
    entity_type: "product", entity_id: productId, event_type: "product.deleted",
    schema_version: 1, payload: { product: { id: productId }, barcodes: [] }
  };
  return await appendEvent({ event }, req, session);
}

async function appendEvent(body: Record<string, unknown>, req: Request, authenticated?: Record<string, any>) {
  const session = authenticated || await authenticatedSession(req);
  if (!session) return json(401, { ok: false, error: "الجلسة غير صالحة." });
  const event = (body.event && typeof body.event === "object" ? body.event : {}) as Record<string, unknown>;
  if (String(event.store_id || "") !== String(session.store_id) || String(event.device_id || "") !== String(session.device_id) ||
      !String(event.operation_id || "") || !String(event.entity_type || "") || !String(event.event_type || "") ||
      !event.payload || typeof event.payload !== "object" || Array.isArray(event.payload)) return json(400, { ok: false, error: "غلاف عملية المزامنة غير صالح." });
  const type = String(event.event_type), entityType = String(event.entity_type);
  const requiredByEntity: Record<string, string> = {
    product: "products.create", customer: "customers.create", sale: "sales.create",
    customer_payment: "customers.payment", return: "sales.return", supplier: "expenses.create", supplier_debt: "expenses.create", supplier_payment: "expenses.create", expense: "expenses.create",
    settings: "settings.manage"
  };
  const allowedTypes: Record<string, string[]> = {
    product: ["product.created", "product.updated", "product.deleted"], customer: ["customer.created", "customer.updated"], sale: ["sale.created"],
    customer_payment: ["customer_payment.created"], return: ["return.created"], supplier: ["supplier.created"], supplier_debt: ["supplier.debt.created"], supplier_payment: ["supplier.payment.created"], expense: ["expense.created", "expense.cancelled"],
    settings: ["settings.store.updated", "settings.stagnant.updated", "settings.zakat.updated"]
  };
  const required = type === "product.deleted" ? "products.delete"
    : type === "product.updated" ? "products.update"
    : type === "customer.updated" ? "customers.update"
    : type === "expense.cancelled" ? "expenses.delete" : (requiredByEntity[entityType] || "");
  if (!required || !(allowedTypes[entityType] || []).includes(type)) return json(400, { ok: false, error: "نوع عملية الهاتف غير مدعوم." });
  if (!(session.permissions as string[]).includes(required)) return json(403, { ok: false, error: "لا تملك صلاحية مزامنة هذا النوع من العمليات." });
  const payload = event.payload as Record<string, unknown>;
  const entityId = String(event.entity_id || "");
  let validPayload = false;
  if (entityType === "product") {
    const product = (payload.product && typeof payload.product === "object" ? payload.product : {}) as Record<string, unknown>;
    validPayload = type === "product.deleted"
      ? String(product.id || "") === entityId
      : String(product.id || "") === entityId && Boolean(String(product.name || "").trim()) &&
        Number.isFinite(Number(product.current_stock)) && Number(product.current_stock) >= 0 &&
        Array.isArray(payload.barcodes || []);
  } else if (entityType === "customer") {
    const customer = (payload.customer && typeof payload.customer === "object" ? payload.customer : {}) as Record<string, unknown>;
    validPayload = String(customer.id || "") === entityId && Boolean(String(customer.name || "").trim());
  } else if (entityType === "sale") {
    const sale = (payload.sale && typeof payload.sale === "object" ? payload.sale : {}) as Record<string, unknown>;
    const items = Array.isArray(payload.items) ? payload.items as Record<string, unknown>[] : [];
    const payments = Array.isArray(payload.payments) ? payload.payments as Record<string, unknown>[] : [];
    const paid = Number(sale.paid || 0);
    const paymentTotal = payments.reduce((sum, item) => sum + Number(item.amount || 0), 0);
    validPayload = String(sale.id || "") === entityId && Boolean(String(sale.invoice_number || "").trim()) &&
      items.length > 0 && payments.length > 0 && items.every(item => Boolean(item.saleItemId && item.productId) &&
        Number.isFinite(Number(item.quantity)) && Number(item.quantity) > 0 &&
        Number.isFinite(Number(item.unitPrice)) && Number(item.unitPrice) >= 0) &&
      payments.every(item => Boolean(item.id) && Number.isFinite(Number(item.amount)) && Number(item.amount) >= 0) &&
      Number.isFinite(paid) && Math.round(paymentTotal * 100) === Math.round(paid * 100);
  } else if (entityType === "customer_payment") {
    const payment = (payload.payment && typeof payload.payment === "object" ? payload.payment : {}) as Record<string, unknown>;
    validPayload = Boolean(payload.customerId) && String(payment.id || "") === entityId &&
      Number.isFinite(Number(payment.amount)) && Number(payment.amount) > 0;
  } else if (entityType === "return") {
    const ret = (payload.return && typeof payload.return === "object" ? payload.return : {}) as Record<string, unknown>;
    const items = Array.isArray(payload.items) ? payload.items as Record<string, unknown>[] : [];
    validPayload = String(ret.id || "") === entityId && Boolean(payload.saleId) && items.length > 0 &&
      items.every(item => Boolean(item.saleItemId) && Number.isFinite(Number(item.quantity)) && Number(item.quantity) > 0);
  } else if (entityType === "expense") {
    const expense = (payload.expense && typeof payload.expense === "object" ? payload.expense : {}) as Record<string, unknown>;
    validPayload = String(expense.id || "") === entityId && Number.isFinite(Number(expense.amount)) && Number(expense.amount) > 0 &&
      (type !== "expense.cancelled" || expense.status === "cancelled");
  } else if (entityType === "supplier") {
    const supplier = (payload.supplier && typeof payload.supplier === "object" ? payload.supplier : {}) as Record<string, unknown>;
    validPayload = String(supplier.id || "") === entityId && Boolean(String(supplier.name || "").trim());
  } else if (entityType === "supplier_debt" || entityType === "supplier_payment") {
    const row = (entityType === "supplier_debt" ? payload.debt : payload.payment) as Record<string, unknown> | undefined;
    validPayload = String(row?.id || "") === entityId && Boolean(payload.supplierId) &&
      Number.isFinite(Number(row?.amount)) && Number(row?.amount) > 0;
  } else if (entityType === "settings" && entityId === "" && type === "settings.store.updated") {
    const store = (payload.store && typeof payload.store === "object" ? payload.store : {}) as Record<string, unknown>;
    const fields = ["shopName", "phone", "address", "currency", "invoiceFooter"];
    validPayload = fields.every(field => typeof store[field] === "string" && String(store[field]).length <= (field === "address" || field === "invoiceFooter" ? 1000 : 200));
  } else if (entityType === "settings" && entityId === "" && type === "settings.zakat.updated") {
    const zakat = (payload.zakat && typeof payload.zakat === "object" ? payload.zakat : {}) as Record<string, unknown>;
    const startDate = typeof zakat.startDate === "string" ? zakat.startDate : "";
    const dateValid = !startDate || relayDateOnly(startDate) === startDate;
    validPayload = Number.isFinite(Number(zakat.nisab)) && Number(zakat.nisab) > 0 && Number(zakat.nisab) <= 100000000000 &&
      Number.isFinite(Number(zakat.rate)) && Number(zakat.rate) > 0 && Number(zakat.rate) <= 10 &&
      Number.isInteger(Number(zakat.hawlDays)) && Number(zakat.hawlDays) >= 300 && Number(zakat.hawlDays) <= 400 && dateValid;
  } else if (entityType === "settings" && entityId === "" && type === "settings.stagnant.updated") {
    const stagnant = (payload.stagnant && typeof payload.stagnant === "object" ? payload.stagnant : {}) as Record<string, unknown>;
    const inRange = (value: unknown, min: number, max: number) => Number.isFinite(Number(value)) && Number(value) >= min && Number(value) <= max;
    validPayload = inRange(stagnant.days, 30, 3650) && inRange(stagnant.minProfitPercent, 0, 100) &&
      inRange(stagnant.discountFirst, 0, 100) && inRange(stagnant.discountSecond, 0, 100) && inRange(stagnant.discountThird, 0, 100);
  }
  if (!validPayload) return json(400, { ok: false, error: "محتوى عملية المزامنة غير صالح." });
  const { data, error } = await db.rpc("append_sync_event", {
    p_store_id: session.store_id, p_device_id: session.device_id, p_operation_id: String(event.operation_id),
    p_entity_type: String(event.entity_type), p_entity_id: event.entity_id ? String(event.entity_id) : null,
    p_event_type: type, p_schema_version: Number(event.schema_version || 1),
    p_aggregate_version: event.aggregate_version == null ? null : Number(event.aggregate_version),
    p_payload: event.payload, p_actor_user_id: session.accountId,
    p_created_at: event.created_at || new Date().toISOString(), p_bootstrap_token: event.bootstrap_token || null
  });
  if (error) return json(409, { ok: false, error: "تعذر قبول عملية المزامنة.", code: error.message.includes("BOOTSTRAP_BARRIER_ACTIVE") ? "BOOTSTRAP_BARRIER_ACTIVE" : "SYNC_REJECTED" });
  return json(200, { ok: true, event: Array.isArray(data) ? data[0] : data });
}
async function pullEvents(body: Record<string, unknown>, req: Request) {
  const session = await authenticatedSession(req);
  if (!session) return json(401, { ok: false, error: "الجلسة غير صالحة." });
  if (String(body.storeId || session.store_id) !== String(session.store_id)) return json(403, { ok: false, error: "المتجر غير مطابق للجلسة." });
  const after = Math.max(0, Number(body.after || 0)), limit = Math.min(200, Math.max(1, Number(body.limit || 100)));
  if (!Number.isSafeInteger(after) || !Number.isSafeInteger(limit)) return json(400, { ok: false, error: "مؤشر المزامنة غير صالح." });
  // Permission-scoped cursors let a client replay events after the snapshot boundary
  // whenever its account or permissions change, without exposing denied event bodies.
  const { data: snapshotRow, error: snapshotError } = await db.from("cloud_store_snapshots")
    .select("payload").eq("store_id", session.store_id).maybeSingle();
  const relaySnapshot = (snapshotRow?.payload as Record<string, unknown> | null)?.relaySnapshot as Record<string, unknown> | undefined;
  const cursorBaseSequence = Number(relaySnapshot?.sequence);
  if (snapshotError || relaySnapshot?.version !== 1 || relaySnapshot?.complete !== true || String(relaySnapshot?.storeId || "") !== String(session.store_id) || !Number.isSafeInteger(cursorBaseSequence) || cursorBaseSequence < 0) {
    return json(503, { ok: false, error: "تعذر تحديد حد لقطة المزامنة الآمن." });
  }
  const permissions = [...(session.permissions as string[])].sort();
  const cursorScope = digest([String(session.store_id), String(session.accountId), permissions.join(",")].join("|"));
  // Omitted cursorScope means an older client: preserve its established cursor semantics.
  const scopedCursorSupported = Object.prototype.hasOwnProperty.call(body, "cursorScope");
  const scopeChanged = scopedCursorSupported && String(body.cursorScope || "") !== cursorScope;
  const effectiveAfter = scopeChanged ? cursorBaseSequence : after;
  const { data: events, error } = await db.from("sync_events").select("*").eq("store_id", session.store_id)
    .gt("sequence", effectiveAfter).order("sequence", { ascending: true }).limit(limit);
  if (error) return json(503, { ok: false, error: "تعذر قراءة أحداث المزامنة." });
  let nextCursor = effectiveAfter;
  if (events?.length) nextCursor = Number(events[events.length - 1].sequence);
  else {
    const { data: sequence, error: sequenceError } = await db.from("sync_store_sequences").select("last_sequence").eq("store_id", session.store_id).maybeSingle();
    if (sequenceError) return json(503, { ok: false, error: "تعذر قراءة مؤشر أحداث المزامنة." });
    nextCursor = Math.max(effectiveAfter, Number(sequence?.last_sequence || 0));
  }
  const permissionByEntity: Record<string, string> = {
    product: "products.view", customer: "customers.view", sale: "sales.view",
    customer_payment: "customers.view", return: "sales.view", expense: "expenses.view",
    supplier: "expenses.view", supplier_debt: "expenses.view", supplier_payment: "expenses.view"
  };
  const visible = (events || []).filter((event: Record<string, unknown>) => {
    const required = permissionByEntity[String(event.entity_type || "")];
    return Boolean(required && (session.permissions as string[]).includes(required));
  });
  return json(200, { ok: true, events: visible, nextCursor, cursorScope, scopeChanged, cursorBaseSequence });
}


const SNAPSHOT_UPLOAD_COLLECTIONS = [
  "products","customers","sales","debtors","expenses","returns","customerPayments",
  "inventoryMovements","categories","units","favoriteProducts","payments","cashSessions",
  "cashMovements","suppliers","supplierDebts","supplierPayments","saleRevisions",
  "productBarcodes","favorites"
] as const;
const SNAPSHOT_UPLOAD_MAX_CHUNK_BYTES = 480 * 1024;

async function uploadSnapshotChunk(body: Record<string, unknown>, req: Request, rawBody: string) {
  if (!await verifyWindowsSignature(req, rawBody)) return json(401, { ok: false, error: "توقيع مزامنة Windows غير صالح." });
  const storeId = String(body.storeId || ""), token = String(body.bootstrapToken || "");
  const collection = String(body.collection || "");
  const chunkIndex = Number(body.chunkIndex), chunkCount = Number(body.chunkCount);
  const rowCount = Number(body.rowCount), payload = body.payload;
  const payloadSha256 = String(body.payloadSha256 || "");
  const store = await resolveWindowsStore(body);
  if (!store || String(store.store_id) !== storeId) return json(403, { ok: false, error: "معرّف متجر Windows غير مطابق." });
  if (!token || !/^[0-9a-f-]{36}$/i.test(token) || !Number.isSafeInteger(chunkIndex) ||
      !Number.isSafeInteger(chunkCount) || !Number.isSafeInteger(rowCount) ||
      !/^[0-9a-f]{64}$/i.test(payloadSha256) ||
      (collection !== "__meta" && !(SNAPSHOT_UPLOAD_COLLECTIONS as readonly string[]).includes(collection))) {
    return json(400, { ok: false, error: "بيانات جزء اللقطة غير صالحة." });
  }
  const payloadText = JSON.stringify(payload ?? null);
  if (new TextEncoder().encode(payloadText).byteLength > SNAPSHOT_UPLOAD_MAX_CHUNK_BYTES ||
      digest(payloadText) !== payloadSha256.toLowerCase()) {
    return json(413, { ok: false, error: "حجم جزء اللقطة كبير أو بصمته غير مطابقة." });
  }
  if (collection === "__meta") {
    if (chunkIndex !== 0 || chunkCount !== 1 || rowCount !== 0 ||
        !payload || typeof payload !== "object" || Array.isArray(payload) ||
        !SNAPSHOT_UPLOAD_COLLECTIONS.every(name => Array.isArray((payload as Record<string, unknown>)[name]) &&
          ((payload as Record<string, unknown>)[name] as unknown[]).length === 0)) {
      return json(400, { ok: false, error: "بيانات وصف اللقطة غير مكتملة." });
    }
  } else if (!Array.isArray(payload) || rowCount !== payload.length ||
      chunkCount < 1 || chunkCount > 5000 || chunkIndex < 0 || chunkIndex >= chunkCount ||
      rowCount < 1 || rowCount > 2000000) {
    return json(400, { ok: false, error: "ترقيم أو محتوى جزء اللقطة غير صالح." });
  }

  const { data: barrier, error: barrierError } = await db.from("sync_store_bootstrap_barriers")
    .select("active_token,expires_at").eq("store_id", storeId).maybeSingle();
  if (barrierError || !barrier || barrier.active_token !== token ||
      !barrier.expires_at || new Date(barrier.expires_at).getTime() <= Date.now()) {
    return json(409, { ok: false, error: "انتهت صلاحية حاجز رفع اللقطة." });
  }

  const key = { store_id: storeId, bootstrap_token: token, collection, chunk_index: chunkIndex };
  const { data: existing, error: existingError } = await db.from("cloud_snapshot_upload_chunks")
    .select("payload_sha256").match(key).maybeSingle();
  if (existingError) return json(503, { ok: false, error: "تعذر التحقق من جزء اللقطة المحفوظ." });
  if (existing) {
    if (existing.payload_sha256 === payloadSha256.toLowerCase()) {
      return json(200, { ok: true, data: { accepted: true, duplicate: true, collection, chunkIndex } });
    }
    return json(409, { ok: false, error: "يوجد جزء مختلف بنفس رقم التسلسل." });
  }

  const { error: insertError } = await db.from("cloud_snapshot_upload_chunks").insert({
    ...key, chunk_count: chunkCount, payload, payload_sha256: payloadSha256.toLowerCase(),
    row_count: rowCount
  });
  if (insertError) {
    const { data: raced } = await db.from("cloud_snapshot_upload_chunks")
      .select("payload_sha256").match(key).maybeSingle();
    if (raced?.payload_sha256 === payloadSha256.toLowerCase()) {
      return json(200, { ok: true, data: { accepted: true, duplicate: true, collection, chunkIndex } });
    }
    return json(409, { ok: false, error: "تعذر حفظ جزء اللقطة أو أن رقمه مستخدم بمحتوى مختلف." });
  }
  return json(200, { ok: true, data: { accepted: true, duplicate: false, collection, chunkIndex } });
}

async function completeSnapshotChunks(body: Record<string, unknown>, req: Request, rawBody: string) {
  if (!await verifyWindowsSignature(req, rawBody)) return json(401, { ok: false, error: "توقيع مزامنة Windows غير صالح." });
  const storeId = String(body.storeId || ""), token = String(body.bootstrapToken || "");
  const expectedSnapshotVersion = Number(body.expectedSnapshotVersion);
  const manifest = body.manifest;
  const totalChunks = Number(body.totalChunks), totalRows = Number(body.totalRows);
  const store = await resolveWindowsStore(body);
  if (!store || String(store.store_id) !== storeId) return json(403, { ok: false, error: "معرّف متجر Windows غير مطابق." });
  if (!token || !Number.isSafeInteger(expectedSnapshotVersion) || expectedSnapshotVersion < 0 ||
      !Array.isArray(manifest) || manifest.length !== SNAPSHOT_UPLOAD_COLLECTIONS.length ||
      !Number.isSafeInteger(totalChunks) || totalChunks < 1 || totalChunks > 5001 ||
      !Number.isSafeInteger(totalRows) || totalRows < 0 || totalRows > 2000000) {
    return json(400, { ok: false, error: "بيان اكتمال اللقطة غير صالح." });
  }
  const seen = new Set<string>();
  let expectedChunks = 1, expectedRows = 0;
  for (const item of manifest as Record<string, unknown>[]) {
    const name = String(item.collection || ""), chunks = Number(item.chunkCount), rows = Number(item.rowCount);
    if (!(SNAPSHOT_UPLOAD_COLLECTIONS as readonly string[]).includes(name) || seen.has(name) ||
        !Number.isSafeInteger(chunks) || chunks < 0 || chunks > 5000 ||
        !Number.isSafeInteger(rows) || rows < 0 || rows > 2000000 ||
        ((rows === 0) !== (chunks === 0)) || (chunks > rows)) {
      return json(400, { ok: false, error: "بيان أجزاء إحدى مجموعات اللقطة غير صالح." });
    }
    seen.add(name); expectedChunks += chunks; expectedRows += rows;
  }
  if (seen.size !== SNAPSHOT_UPLOAD_COLLECTIONS.length || expectedChunks !== totalChunks || expectedRows !== totalRows) {
    return json(400, { ok: false, error: "إجمالي أجزاء أو سجلات اللقطة لا يطابق البيان." });
  }

  const { data: committed, error } = await db.rpc("commit_mobile_bootstrap_snapshot_chunks", {
    p_store_id: storeId, p_bootstrap_token: token,
    p_expected_snapshot_version: expectedSnapshotVersion,
    p_manifest: manifest, p_total_chunks: totalChunks, p_total_rows: totalRows
  });
  if (error) {
    const stale = String(error.message || "").includes("STALE_SNAPSHOT_BASE");
    return json(stale ? 409 : 409, {
      ok: false, code: stale ? "STALE_SNAPSHOT_BASE" : "SNAPSHOT_CHUNKS_INCOMPLETE",
      error: stale ? "تغير إصدار النسخة السحابية؛ أعد بناء اللقطة." : "لم تكتمل أجزاء اللقطة أو فشل التحقق منها."
    });
  }
  const done = Array.isArray(committed) ? committed[0] : committed;
  return json(200, { ok: true, data: {
    storeId, relaySequence: Number(done?.relay_sequence || 0),
    snapshotVersion: Number(done?.snapshot_version || 0)
  } });
}

async function beginSnapshot(req: Request, rawBody: string) {
  if(!await verifyWindowsSignature(req,rawBody))return json(401,{ok:false,error:"توقيع مزامنة Windows غير صالح."});
  let body:Record<string,unknown>;try{body=JSON.parse(rawBody);}catch{return json(400,{ok:false,error:"بيانات الطلب غير صالحة."});}
  const store=await resolveWindowsStore(body);if(!store)return json(403,{ok:false,error:"هوية متجر Windows غير مسجلة أو غير مطابقة."});
  await db.from("cloud_snapshot_upload_chunks").delete()
    .lt("created_at", new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString());
  const {data,error}=await db.rpc("begin_mobile_bootstrap_v2",{p_store_id:store.store_id});
  if(error) {
    // Diagnostic only: never log request bodies, credentials, tokens, or signatures.
    console.error("[cloud-sync] begin_mobile_bootstrap_v2 RPC failed", {
      code: String(error.code || "").slice(0, 40),
      message: String(error.message || "").slice(0, 500),
      details: String(error.details || "").slice(0, 500),
      hint: String(error.hint || "").slice(0, 300)
    });
    return json(409,{ok:false,error:"تعذر بدء حاجز النسخة السحابية."});
  }
  const row=Array.isArray(data)?data[0]:data;
  return json(200,{ok:true,data:{
    bootstrapToken:row.bootstrap_token,startSequence:Number(row.start_sequence),
    expectedSnapshotVersion:Number(row.expected_snapshot_version||0),storeId:store.store_id
  }});
}
function snapshotCountError(snapshot: Record<string, unknown>): string | null {
  // Product rows are the catalogue source of truth for mobile bootstrap.
  // Refuse snapshots whose independently queried local count does not match
  // the transmitted array; never mark a partial catalogue as complete.
  const recordCounts = snapshot.recordCounts && typeof snapshot.recordCounts === "object"
    ? snapshot.recordCounts as Record<string, unknown> : null;
  const declaredProductCount = Number(recordCounts?.products);
  const expectedCounts: Record<string, string> = {
    products:"products", customers:"customers", sales:"sales",
    payments:"payments", returns:"returns", customerPayments:"customerPayments",
    inventoryMovements:"inventoryMovements", expenses:"expenses", categories:"categories",
    units:"units", favoriteProducts:"favoriteProducts", cashSessions:"cashSessions",
    cashMovements:"cashMovements", suppliers:"suppliers", supplierDebts:"supplierDebts",
    supplierPayments:"supplierPayments", saleRevisions:"saleRevisions", productBarcodes:"productBarcodes"
  };
  for (const [field, countKey] of Object.entries(expectedCounts)) {
    const expected = Number(recordCounts?.[countKey]);
    const actual = (snapshot[field] as unknown[]).length;
    if (!Number.isSafeInteger(expected) || expected < 0 || expected !== actual) {
      return `عدد سجلات ${field} لا يطابق قاعدة بيانات Windows.`;
    }
  }
  const expectedSaleItems = Number(recordCounts?.saleItems);
  const actualSaleItems = (snapshot.sales as Record<string, unknown>[]).reduce((total, sale) =>
    total + (Array.isArray(sale.items) ? sale.items.length : 0), 0);
  if (!Number.isSafeInteger(expectedSaleItems) || expectedSaleItems < 0 || expectedSaleItems !== actualSaleItems) {
    return "عدد عناصر الفواتير لا يطابق قاعدة بيانات Windows.";
  }
  const expectedNestedCounts: Record<string, { countKey: string; actual: number }> = {
    returnItems: {
      countKey: "returnItems",
      actual: (snapshot.returns as Record<string, unknown>[]).reduce((total, row) =>
        total + (Array.isArray(row.items) ? row.items.length : 0), 0)
    },
    customerPaymentAllocations: {
      countKey: "customerPaymentAllocations",
      actual: (snapshot.customerPayments as Record<string, unknown>[]).reduce((total, row) =>
        total + (Array.isArray(row.allocations) ? row.allocations.length : 0), 0)
    }
  };
  for (const [field, check] of Object.entries(expectedNestedCounts)) {
    const expected = Number(recordCounts?.[check.countKey]);
    if (!Number.isSafeInteger(expected) || expected < 0 || expected !== check.actual) {
      return `عدد سجلات ${field} لا يطابق قاعدة بيانات Windows.`;
    }
  }
  return null;
}
async function completeSnapshot(body: Record<string, unknown>, req: Request, rawBody: string) {
  if (!await verifyWindowsSignature(req, rawBody)) return json(401, { ok: false, error: "توقيع مزامنة Windows غير صالح." });
  const token = String(body.bootstrapToken || ""), storeId = String(body.storeId || "");
  const snapshot = body.snapshot && typeof body.snapshot === "object" ? body.snapshot as Record<string, unknown> : null;
  const requiredSnapshotArrays = [
    "products","customers","sales","expenses","returns","customerPayments","inventoryMovements",
    "categories","units","favoriteProducts","payments","cashSessions","cashMovements","suppliers",
    "supplierDebts","supplierPayments","saleRevisions","productBarcodes"
  ];
  if (!token || !isUuidV4(storeId) || !snapshot ||
      !requiredSnapshotArrays.every(k => Array.isArray(snapshot[k]))) {
    return json(400, { ok: false, error: "محتوى النسخة السحابية غير مكتمل؛ لن نعتمد لقطة ناقصة." });
  }
  const countError = snapshotCountError(snapshot);
  if (countError) return json(400, { ok: false, error: countError });
  const store = await resolveWindowsStore(body);
  if (!store || String(store.store_id) !== storeId) return json(403, { ok: false, error: "معرّف المتجر غير مطابق لتثبيت Windows." });
  let expectedSnapshotVersion = Number(body.expectedSnapshotVersion);
  if (!Number.isSafeInteger(expectedSnapshotVersion) || expectedSnapshotVersion < 0) {
    // Older Windows clients ignore the extra field returned by beginSnapshot.
    // The server-captured base in the barrier preserves CAS for those clients.
    const {data:barrier,error:barrierError}=await db.from("sync_store_bootstrap_barriers")
      .select("active_token,expected_snapshot_version").eq("store_id",storeId).maybeSingle();
    if(barrierError||!barrier||barrier.active_token!==token){
      return json(409,{ok:false,error:"حاجز النسخة السحابية غير صالح أو انتهت صلاحيته."});
    }
    expectedSnapshotVersion=Number(barrier.expected_snapshot_version);
  }
  if (!Number.isSafeInteger(expectedSnapshotVersion) || expectedSnapshotVersion < 0) {
    return json(400, { ok: false, error: "إصدار النسخة الأساسية غير صالح." });
  }
  // Remember which rows this upload changes, so phones download only those.
  // The commit below fails if the stored version is no longer this base.
  const { data: oldSnapshot } = await db.from("cloud_store_snapshots").select("snapshot_version,payload").eq("store_id", storeId).maybeSingle();
  const before = oldSnapshot?.payload as Record<string, any> | undefined;
  const delta = trackVersions(before?.delta, before ? diffSnapshot(before, snapshot) : {}, expectedSnapshotVersion + 1);
  const { data: committed, error: commitError } = await db.rpc("commit_mobile_bootstrap_snapshot", {
    p_store_id: storeId,
    p_bootstrap_token: token,
    p_expected_snapshot_version: expectedSnapshotVersion,
    p_snapshot: { ...snapshot, delta }
  });
  if (commitError) {
    const stale = String(commitError.message || "").includes("STALE_SNAPSHOT_BASE");
    return json(stale ? 409 : 503, {
      ok: false,
      code: stale ? "STALE_SNAPSHOT_BASE" : "SNAPSHOT_COMMIT_FAILED",
      error: stale ? "تغير إصدار النسخة السحابية أثناء تجهيز اللقطة؛ أعد بناء اللقطة من البداية." : "تعذر اعتماد النسخة السحابية ذرياً."
    });
  }
  const done = Array.isArray(committed) ? committed[0] : committed;
  return json(200, { ok: true, data: {
    storeId,
    relaySequence: Number(done?.relay_sequence || 0),
    snapshotVersion: Number(done?.snapshot_version || 0)
  } });
}
// Windows sends only what changed since the version it last uploaded.
async function patchSnapshot(body: Record<string, unknown>, req: Request, rawBody: string) {
  if (!await verifyWindowsSignature(req, rawBody)) return json(401, { ok: false, error: "توقيع مزامنة Windows غير صالح." });
  const store = await resolveWindowsStore(body);
  if (!store || String(store.store_id) !== String(body.storeId || "")) return json(403, { ok: false, error: "معرّف المتجر غير مطابق لتثبيت Windows." });
  const baseVersion = Number(body.baseVersion);
  const changes = body.changes && typeof body.changes === "object" ? body.changes as Record<string, unknown> : null;
  if (!Number.isSafeInteger(baseVersion) || !changes) return json(400, { ok: false, error: "بيانات التغييرات غير صالحة." });
  const { data: stored } = await db.from("cloud_store_snapshots").select("snapshot_version,payload").eq("store_id", store.store_id).maybeSingle();
  const old = stored?.payload as Record<string, any> | undefined;
  // Any mismatch makes Windows fall back to a full upload.
  if (!old || old.relaySnapshot?.complete !== true || Number(stored?.snapshot_version) !== baseVersion) {
    return json(409, { ok: false, error: "النسخة السحابية تغيرت؛ يلزم رفع كامل." });
  }
  const next: Record<string, unknown> = applyChanges(old, changes);
  next.recordCounts = body.recordCounts;
  if (body.settings !== undefined) next.settings = body.settings;
  if (typeof body.serverTime === "string") next.serverTime = body.serverTime;
  const countError = snapshotCountError(next);
  if (countError) return json(409, { ok: false, error: countError });
  const version = baseVersion + 1;
  next.delta = trackVersions(old.delta, changes, version);
  const { data: state } = await db.from("cloud_store_sync_state").select("last_applied_sequence").eq("store_id", store.store_id).maybeSingle();
  const sequence = Math.max(Number(old.relaySnapshot.sequence || 0),
    Math.min(Number(body.relaySequence || 0), Number(state?.last_applied_sequence || 0)));
  next.relaySnapshot = { ...old.relaySnapshot, sequence, createdAt: new Date().toISOString() };
  const { data: saved, error } = await db.from("cloud_store_snapshots")
    .update({ payload: next, snapshot_version: version, updated_at: new Date().toISOString() })
    .eq("store_id", store.store_id).eq("snapshot_version", baseVersion).select("snapshot_version");
  if (error) return json(503, { ok: false, error: "تعذر حفظ تغييرات النسخة السحابية." });
  if (!saved?.length) return json(409, { ok: false, error: "النسخة السحابية تغيرت؛ يلزم رفع كامل." });
  return json(200, { ok: true, data: { snapshotVersion: version } });
}
async function abortSnapshot(body: Record<string, unknown>, req: Request, rawBody: string) {
  if (!await verifyWindowsSignature(req, rawBody)) return json(401, { ok: false, error: "توقيع مزامنة Windows غير صالح." });
  const storeId = String(body.storeId || ""), token = String(body.bootstrapToken || "");
  const store = await resolveWindowsStore(body);
  if (!store || String(store.store_id) !== storeId) return json(403, { ok: false, error: "معرّف المتجر غير مطابق لتثبيت Windows." });
  const { data, error } = await db.rpc("abort_mobile_bootstrap", { p_store_id: storeId, p_bootstrap_token: token });
  if (error) return json(503, { ok: false, error: "تعذر إلغاء حاجز النسخة." });
  await db.from("cloud_snapshot_upload_chunks").delete()
    .eq("store_id", storeId).eq("bootstrap_token", token);
  return json(200, { ok: true, data: { aborted: Boolean(data) } });
}
// Changes whenever the stored snapshot, the account or its permissions change.
function snapshotKey(updatedAt: unknown, accountId: unknown, permissions: string[]) {
  return [String(updatedAt), String(accountId), [...permissions].sort().join(",")].join("|");
}
async function cloudBootstrap(req: Request) {
  const requestUrl = new URL(req.url);
  const incrementalRequest = Boolean(requestUrl.searchParams.get('since'));
  const session = await authenticatedSession(req);
  if (!session) return json(401, { ok: false, error: "الجلسة غير صالحة." });
  const pendingDeviceId = String(requestUrl.searchParams.get("deviceId") || "").trim();
  const pendingOperationIds = [...new Set(String(requestUrl.searchParams.get("pending") || "").split(",")
    .map(value => value.trim()).filter(value => value && value.length <= 160))].slice(0, 200);
  let appliedOperationIds: string[] = [];
  if (pendingDeviceId.length > 0 && pendingDeviceId.length <= 120 && pendingOperationIds.length > 0) {
    // The Windows acknowledgement is a contiguous applied sequence, not a
    // per-event status update. Only IDs at or below that durable high-water
    // mark are safe to remove from the phone's pending overlay.
    const { data: appliedState, error: appliedStateError } = await db.from("cloud_store_sync_state")
      .select("last_applied_sequence").eq("store_id", session.store_id).maybeSingle();
    if (appliedStateError) return json(503, { ok: false, error: "تعذر قراءة مؤشر تطبيق مزامنة Windows." });
    const appliedThrough = Math.max(0, Number(appliedState?.last_applied_sequence || 0));
    if (appliedThrough > 0) {
      const { data: appliedRows, error: appliedError } = await db.from("sync_events")
        .select("operation_id").eq("store_id", session.store_id).eq("device_id", pendingDeviceId)
        .in("operation_id", pendingOperationIds).lte("sequence", appliedThrough);
      if (appliedError) return json(503, { ok: false, error: "تعذر التحقق من العمليات المعلقة للهاتف." });
      appliedOperationIds = (appliedRows || []).map((row: Record<string, unknown>) => String(row.operation_id));
    }
  }
  // A client that already holds this snapshot gets a tiny answer; the payload is not read.
  const known = requestUrl.searchParams.get("known");
  if (known) {
    const { data: meta } = await db.from("cloud_store_snapshots")
      .select("updated_at,complete:payload->relaySnapshot->complete")
      .eq("store_id", session.store_id).maybeSingle();
    const row = meta as Record<string, unknown> | null;
    if (row?.complete === true && snapshotKey(row.updated_at, session.accountId, session.permissions as string[]) === known) {
      return json(200, { ok: true, data: { unchanged: true, appliedOperationIds } });
    }
  }
  const { data: stored, error } = await db.from("cloud_store_snapshots").select("payload,updated_at,snapshot_version")
    .eq("store_id", session.store_id).maybeSingle();
  if (error || !stored?.payload || stored.payload?.relaySnapshot?.complete !== true) return json(503, { ok: false, error: "لم تكتمل مزامنة بيانات المتجر السحابية بعد." });
  const permissions = session.permissions as string[];
  const can = (permission: string) => permissions.includes(permission);
  const snapshot = stored.payload as Record<string, unknown>;
  // Build an explicit response allowlist. Never spread the stored snapshot here:
  // it contains per-user favoriteProducts rows and may gain other private fields.
  const ownFavoriteRows = can("products.view") && Array.isArray(snapshot.favoriteProducts)
    ? snapshot.favoriteProducts.filter((row: Record<string, unknown>) => String(row.user_id) === String(session.accountId))
    : [];
  const ownFavorites = ownFavoriteRows
    .map((row: Record<string, unknown>) => row.product)
    .filter((product: unknown) => Boolean(product));
  const data = {
    serverTime: new Date().toISOString(),
    snapshotKey: snapshotKey(stored.updated_at, session.accountId, permissions),
    snapshotVersion: Number(stored.snapshot_version),
    since: snapshot.since ?? null,
    relaySnapshot: snapshot.relaySnapshot,
    fullSyncRequired: incrementalRequest,
    // Omit unauthorized stores instead of returning []: an empty array is
    // an authoritative replacement instruction to offline clients.
    products: can("products.view") ? snapshot.products : undefined,
    recordCounts: can("products.view") ? snapshot.recordCounts : undefined,
    customers: can("customers.view") ? snapshot.customers : [],
    sales: can("sales.view") ? snapshot.sales : [],
    debtors: can("reports.view") ? snapshot.debtors : [],
    expenses: can("expenses.view") ? snapshot.expenses : [],
    returns: can("sales.view") ? snapshot.returns : [],
    customerPayments: can("customers.view") ? snapshot.customerPayments : [],
    inventoryMovements: can("products.view") ? snapshot.inventoryMovements : [],
    categories: can("products.view") ? snapshot.categories ?? [] : [],
    units: can("products.view") ? snapshot.units ?? [] : [],
    favorites: ownFavorites,
    payments: can("sales.view") ? snapshot.payments ?? [] : [],
    cashSessions: (can("reports.view") || can("expenses.view")) ? snapshot.cashSessions ?? [] : [],
    cashMovements: (can("reports.view") || can("expenses.view")) ? snapshot.cashMovements ?? [] : [],
    suppliers: can("expenses.view") ? snapshot.suppliers ?? [] : [],
    supplierDebts: can("expenses.view") ? snapshot.supplierDebts ?? [] : [],
    supplierPayments: can("expenses.view") ? snapshot.supplierPayments ?? [] : [],
    saleRevisions: can("sales.view") ? snapshot.saleRevisions ?? [] : [],
    productBarcodes: can("products.view") ? snapshot.productBarcodes ?? [] : [],
    settings: (can("settings.view") || can("settings.manage")) ? snapshot.settings : {},
    user: { id: session.accountId, username: session.username, name: session.displayName },
    permissions,
    appliedOperationIds
  };
  // A phone that already holds an earlier version gets only the changed rows.
  // It must be the same account with the same permissions.
  const sameAccess = known?.endsWith(snapshotKey("", session.accountId, permissions)) === true;
  const since = Number(requestUrl.searchParams.get("delta") || Number.NaN);
  const meta = (snapshot as Record<string, any>).delta;
  if (sameAccess && Number.isSafeInteger(since) && meta && since >= meta.base && since <= Number(stored.snapshot_version)) {
    const out = data as Record<string, unknown>;
    const collections: Record<string, unknown> = {};
    const omittedCollections: string[] = [];
    let deltaComplete = true;
    for (const name of COLLECTIONS) {
      if (name === "favoriteProducts") {
        // Favorites are user-scoped in storage but exposed to the phone as products.
        // Translate the private composite keys into the public product IDs only.
        if (!can("products.view") || !Array.isArray(snapshot.favoriteProducts)) continue;
        const change = changesSince(meta, ownFavoriteRows, name, since);
        if (!change) { deltaComplete = false; break; }
        const prefix = String(session.accountId) + "|";
        collections.favorites = {
          upsert: change.upsert.map((row: Record<string, unknown>) => row.product).filter(Boolean),
          remove: change.remove.filter((key: string) => key.startsWith(prefix)).map((key: string) => key.slice(prefix.length)),
          count: ownFavorites.length
        };
        omittedCollections.push("favorites");
        continue;
      }
      // Permission-denied collections are already empty in the full base and
      // are intentionally omitted; sameAccess prevents a permission change
      // from reusing a base built under different access rights.
      if (out[name] !== snapshot[name] || !Array.isArray(snapshot[name])) continue;
      const change = changesSince(meta, snapshot[name] as unknown[], name, since);
      if (!change) { deltaComplete = false; break; }
      collections[name] = change;
      omittedCollections.push(name);
    }
    if (deltaComplete) {
      for (const name of omittedCollections) delete out[name];
      out.delta = { from: since, collections };
    }
  }
  return json(200, { ok: true, data });
}


async function pullWindowsEvents(body: Record<string, unknown>, req: Request, rawBody: string) {
  if(!await verifyWindowsSignature(req,rawBody))return json(401,{ok:false,error:"توقيع مزامنة Windows غير صالح."});
  const store=await resolveWindowsStore(body);if(!store)return json(403,{ok:false,error:"هوية متجر Windows غير مسجلة أو غير مطابقة."});
  const {data:state}=await db.from("cloud_store_sync_state").select("last_applied_sequence").eq("store_id",store.store_id).maybeSingle();
  const after=Math.max(0,Number(body.after??state?.last_applied_sequence??0)),limit=Math.min(200,Math.max(1,Number(body.limit||100)));
  if(!Number.isSafeInteger(after)||!Number.isSafeInteger(limit))return json(400,{ok:false,error:"مؤشر Windows غير صالح."});
  const through=body.throughSequence==null?null:Number(body.throughSequence);
  if(through!=null&&(!Number.isSafeInteger(through)||through<after))return json(400,{ok:false,error:"حد المزامنة غير صالح."});
  let query=db.from("sync_events").select("*").eq("store_id",store.store_id).gt("sequence",after);if(through!=null)query=query.lte("sequence",through);
  const {data:events,error}=await query.order("sequence",{ascending:true}).limit(limit);if(error)return json(503,{ok:false,error:"تعذر قراءة أحداث Windows."});
  return json(200,{ok:true,data:{after,events:events||[],nextCursor:events?.length?Number(events[events.length-1].sequence):after}});
}
async function pullMobileBackupRequests(body: Record<string, unknown>, req: Request, rawBody: string) {
  if (!await verifyWindowsSignature(req, rawBody)) return json(401, { ok: false, error: "توقيع Windows غير صالح." });
  const store = await resolveWindowsStore(body);
  if (!store) return json(403, { ok: false, error: "هوية متجر Windows غير مسجلة أو غير مطابقة." });
  const installationId = String(body.installationId || "");
  if (!isUuidV4(installationId)) return json(400, { ok: false, error: "معرّف تثبيت Windows غير صالح." });
  const { data, error } = await db.rpc("claim_cloud_mobile_backup_requests", {
    p_store_id: store.store_id, p_installation_id: installationId,
    p_limit: Math.min(10, Math.max(1, Number(body.limit || 3)))
  });
  if (error) return json(503, { ok: false, error: "تعذر استلام طلبات النسخ الاحتياطي." });
  return json(200, { ok: true, data: data || [] });
}
async function completeMobileBackupRequest(body: Record<string, unknown>, req: Request, rawBody: string) {
  if (!await verifyWindowsSignature(req, rawBody)) return json(401, { ok: false, error: "توقيع Windows غير صالح." });
  const store = await resolveWindowsStore(body);
  if (!store) return json(403, { ok: false, error: "هوية متجر Windows غير مسجلة أو غير مطابقة." });
  const installationId = String(body.installationId || "");
  const requestId = String(body.requestId || "");
  const status = String(body.status || "");
  if (!isUuidV4(installationId) || !isUuidV4(requestId) || !["completed", "failed"].includes(status))
    return json(400, { ok: false, error: "بيانات إكمال طلب النسخ الاحتياطي غير صالحة." });
  const result = body.result && typeof body.result === "object" && !Array.isArray(body.result) ? body.result : {};
  const fileName = String((result as Record<string, unknown>).fileName || "");
  const size = Number((result as Record<string, unknown>).size || 0);
  const createdAt = String((result as Record<string, unknown>).createdAt || "");
  if (status === "completed" && (!/^Backup_[A-Za-z0-9_.-]{1,120}\.dump$/i.test(fileName) ||
      !Number.isSafeInteger(size) || size < 1 || !Number.isFinite(Date.parse(createdAt))))
    return json(400, { ok: false, error: "ملخص النسخة الاحتياطية غير صالح." });
  const safeResult = status === "completed" ? { fileName, size, createdAt } : {};
  const errorMessage = status === "failed" ? String(body.errorMessage || "تعذر إنشاء النسخة الاحتياطية.").replace(/[\r\n]+/g, " ").slice(0, 400) : null;
  const { data, error } = await db.rpc("complete_cloud_mobile_backup_request", {
    p_request_id: requestId, p_store_id: store.store_id, p_installation_id: installationId,
    p_status: status, p_result: safeResult, p_error_message: errorMessage
  });
  if (error) return json(503, { ok: false, error: "تعذر حفظ نتيجة النسخ الاحتياطي." });
  if (data !== true) return json(409, { ok: false, error: "الطلب غير موجود أو انتهت صلاحيته أو تمت معالجته مسبقاً." });
  return json(200, { ok: true, data: { requestId, status } });
}

async function registerPasswordResetKey(body: Record<string, unknown>, req: Request, rawBody: string) {
  if (!await verifyWindowsSignature(req, rawBody)) return json(401, { ok:false, error:"توقيع Windows غير صالح." });
  const store = await resolveWindowsStore(body);
  if (!store) return json(403, { ok:false, error:"هوية متجر Windows غير مسجلة أو غير مطابقة." });
  const publicKey = String(body.publicKey || "");
  const fingerprint = String(body.keyFingerprint || "");
  const installationId = String(body.installationId || "");
  if (!isUuidV4(installationId) || publicKey.length < 300 || publicKey.length > 1200 ||
      !publicKey.startsWith("-----BEGIN PUBLIC KEY-----") ||
      !publicKey.includes("-----END PUBLIC KEY-----") ||
      !/^[a-f0-9]{64}$/i.test(fingerprint) || digest(publicKey) !== fingerprint.toLowerCase()) {
    return json(400, { ok:false, error:"مفتاح استعادة كلمة المرور غير صالح." });
  }
  const { error } = await db.from("cloud_stores").update({
    password_reset_public_key:publicKey,
    password_reset_key_fingerprint:fingerprint.toLowerCase(),
    password_reset_key_updated_at:new Date().toISOString()
  }).eq("store_id", store.store_id).eq("installation_id", installationId);
  if (error) return json(503, { ok:false, error:"تعذر تسجيل مفتاح الاستعادة." });
  // A restarted Windows process has a new in-memory private key. Permanently
  // invalidate queued ciphertext for the previous key so it cannot block new requests.
  await db.from("cloud_password_reset_requests").update({
    status:"failed", encrypted_password:"", completed_at:new Date().toISOString(), error_code:"RESET_KEY_ROTATED"
  }).eq("store_id",store.store_id).in("status",["pending","processing"]).neq("key_fingerprint",fingerprint.toLowerCase());
  return json(200, { ok:true, data:{ registered:true, keyFingerprint:fingerprint.toLowerCase() } });
}

async function pullPasswordResetRequests(body: Record<string, unknown>, req: Request, rawBody: string) {
  if (!await verifyWindowsSignature(req, rawBody)) return json(401, { ok:false, error:"توقيع Windows غير صالح." });
  const store = await resolveWindowsStore(body);
  if (!store) return json(403, { ok:false, error:"هوية متجر Windows غير مسجلة أو غير مطابقة." });
  const installationId = String(body.installationId || "");
  const fingerprint = String(body.keyFingerprint || "");
  if (!isUuidV4(installationId) || !/^[a-f0-9]{64}$/i.test(fingerprint) ||
      String(store.installation_id || "") !== installationId) {
    return json(400, { ok:false, error:"هوية مفتاح الاستعادة غير صالحة." });
  }
  const now = new Date().toISOString();
  await db.from("cloud_password_reset_requests").update({
    status:"expired", encrypted_password:"", completed_at:now, error_code:"RESET_EXPIRED"
  }).eq("store_id",store.store_id).in("status",["pending","processing"]).lt("expires_at",now);
  const { data, error } = await db.rpc("claim_cloud_password_reset_requests", {
    p_store_id:store.store_id, p_installation_id:installationId,
    p_key_fingerprint:fingerprint.toLowerCase(), p_limit:Math.min(5,Math.max(1,Number(body.limit||3)))
  });
  if (error) return json(503, { ok:false, error:"تعذر استلام طلبات استعادة كلمة المرور." });
  return json(200, { ok:true, data:data||[] });
}

async function completePasswordResetRequest(body: Record<string, unknown>, req: Request, rawBody: string) {
  if (!await verifyWindowsSignature(req, rawBody)) return json(401, { ok:false, error:"توقيع Windows غير صالح." });
  const store = await resolveWindowsStore(body);
  if (!store) return json(403, { ok:false, error:"هوية متجر Windows غير مسجلة أو غير مطابقة." });
  const installationId = String(body.installationId || "");
  const requestId = String(body.requestId || "");
  const fingerprint = String(body.keyFingerprint || "");
  const status = String(body.status || "");
  if (!isUuidV4(installationId) || !isUuidV4(requestId) ||
      !/^[a-f0-9]{64}$/i.test(fingerprint) || !["completed","failed"].includes(status)) {
    return json(400, { ok:false, error:"بيانات إكمال طلب الاستعادة غير صالحة." });
  }
  const errorCode = status === "failed" ? String(body.errorCode || "RESET_APPLY_FAILED").replace(/[^A-Z0-9_]/g,"").slice(0,80) : null;
  const { data, error } = await db.rpc("complete_cloud_password_reset_request", {
    p_request_id:requestId, p_store_id:store.store_id, p_installation_id:installationId,
    p_key_fingerprint:fingerprint.toLowerCase(), p_status:status, p_error_code:errorCode
  });
  if (error) return json(503, { ok:false, error:"تعذر حفظ نتيجة طلب الاستعادة." });
  if (data !== true) return json(409, { ok:false, error:"طلب الاستعادة منتهي أو غير موجود أو تمت معالجته." });
  return json(200, { ok:true, data:{requestId,status} });
}

async function ackWindowsEvents(body: Record<string, unknown>, req: Request, rawBody: string) {
  if(!await verifyWindowsSignature(req,rawBody))return json(401,{ok:false,error:"توقيع مزامنة Windows غير صالح."});
  const store=await resolveWindowsStore(body);if(!store)return json(403,{ok:false,error:"هوية متجر Windows غير مسجلة أو غير مطابقة."});
  const sequence=Number(body.sequence);if(!Number.isSafeInteger(sequence)||sequence<0)return json(400,{ok:false,error:"مؤشر Windows غير صالح."});
  const {data:next,error}=await db.rpc("ack_cloud_store_sync_sequence",{
    p_store_id:store.store_id,p_sequence:sequence
  });
  if(error){
    const gap=String(error.message||"").includes("SYNC_ACK_GAP");
    return json(gap?409:503,{ok:false,code:gap?"SYNC_ACK_GAP":"SYNC_ACK_FAILED",
      error:gap?"يجب تأكيد أحداث المزامنة بالتسلسل دون تخطي أي حدث.":"تعذر حفظ مؤشر Windows."});
  }
  return json(200,{ok:true,data:{lastAppliedSequence:Number(next||0)}});
}

function reportDate(value: unknown): number | null {
  if (value == null || value === "") return null;
  const parsed = new Date(String(value)).getTime();
  return Number.isFinite(parsed) ? parsed : null;
}
function reportInRange(row: Record<string, unknown>, from: number | null, to: number | null) {
  const at = reportDate(row.created_at ?? row.createdAt ?? row.date);
  if (at == null) return from == null && to == null;
  return (from == null || at >= from) && (to == null || at < to);
}
function reportNumber(value: unknown) {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
}
async function supplierSnapshotForSession(session: Record<string, unknown>): Promise<{ error: Response } | { snapshot: Record<string, unknown> }> {
  if (!(session.permissions as string[]).includes("expenses.view")) return { error: json(403,{ok:false,error:"لا تملك صلاحية عرض الموردين."}) };
  const { data: stored, error } = await db.from("cloud_store_snapshots").select("payload")
    .eq("store_id", session.store_id).maybeSingle();
  if (error || !stored?.payload || stored.payload?.relaySnapshot?.complete !== true)
    return { error: json(503,{ok:false,error:"لم تكتمل مزامنة بيانات الموردين السحابية بعد."}) };
  const snapshot = stored.payload as Record<string, unknown>;
  return { snapshot };
}
async function mobileSuppliers(req: Request) {
  const session = await authenticatedSession(req);
  if (!session) return json(401,{ok:false,error:"الجلسة غير صالحة."});
  const result = await supplierSnapshotForSession(session);
  if ("error" in result) return result.error;
  const snapshot = result.snapshot as Record<string, unknown>;
  const debts = Array.isArray(snapshot.supplierDebts) ? snapshot.supplierDebts as Record<string, unknown>[] : [];
  const payments = Array.isArray(snapshot.supplierPayments) ? snapshot.supplierPayments as Record<string, unknown>[] : [];
  const suppliers = (Array.isArray(snapshot.suppliers) ? snapshot.suppliers as Record<string, unknown>[] : [])
    .filter(row => row.active !== false).map(supplier => {
      const totalDebt = debts.filter(row => String(row.supplier_id) === String(supplier.id) && row.status !== "cancelled")
        .reduce((sum,row) => sum + Number(row.amount || 0),0);
      const totalPaid = payments.filter(row => String(row.supplier_id) === String(supplier.id) && row.status !== "cancelled")
        .reduce((sum,row) => sum + Number(row.amount || 0),0);
      return { ...supplier, total_debt: totalDebt, total_paid: totalPaid, balance: Math.max(0,totalDebt-totalPaid) };
    });
  return json(200,{ok:true,data:suppliers});
}
async function mobileSupplierLedger(req: Request, supplierId: string) {
  const session = await authenticatedSession(req);
  if (!session) return json(401,{ok:false,error:"الجلسة غير صالحة."});
  const result = await supplierSnapshotForSession(session);
  if ("error" in result) return result.error;
  const snapshot = result.snapshot as Record<string, unknown>;
  const supplier = (Array.isArray(snapshot.suppliers) ? snapshot.suppliers as Record<string, unknown>[] : [])
    .find(row => String(row.id) === supplierId && row.active !== false);
  if (!supplier) return json(404,{ok:false,error:"المورد غير موجود."});
  const debts: Record<string, unknown>[] = (Array.isArray(snapshot.supplierDebts) ? snapshot.supplierDebts as Record<string, unknown>[] : [])
    .filter(row => String(row.supplier_id) === supplierId && row.status !== "cancelled")
    .map(row => ({...row,type:"debt"}));
  const payments: Record<string, unknown>[] = (Array.isArray(snapshot.supplierPayments) ? snapshot.supplierPayments as Record<string, unknown>[] : [])
    .filter(row => String(row.supplier_id) === supplierId && row.status !== "cancelled")
    .map(row => ({...row,type:"payment"}));
  const entries: Record<string, unknown>[] = [...debts,...payments].sort((a,b) => String(a.created_at).localeCompare(String(b.created_at)) || String(a.id).localeCompare(String(b.id)));
  const totalDebt = debts.reduce((sum,row) => sum + Number(row.amount || 0),0);
  const totalPaid = payments.reduce((sum,row) => sum + Number(row.amount || 0),0);
  return json(200,{ok:true,data:{supplier,entries,totalDebt,totalPaid,balance:Math.max(0,totalDebt-totalPaid)}});
}
async function appendSupplierOperation(req: Request, entityType: string, eventType: string, body: Record<string, unknown>, supplierId: string | null = null) {
  const session = await authenticatedSession(req);
  if (!session) return json(401,{ok:false,error:"الجلسة غير صالحة."});
  if (!(session.permissions as string[]).includes("expenses.create")) return json(403,{ok:false,error:"لا تملك صلاحية تسجيل عمليات الموردين."});
  const id = String(body.id || ""), operationId = String(body.operationId || "");
  if (!isUuidV4(id) || !isUuidV4(operationId)) return json(400,{ok:false,error:"معرّف العملية أو السجل غير صالح."});
  let entityId = id;
  let payload: Record<string, unknown>;
  if (entityType === "supplier") {
    const name = String(body.name || "").trim();
    if (name.length < 2 || name.length > 180) return json(400,{ok:false,error:"اسم المورد غير صالح."});
    payload = { supplier: { id, name, phone: String(body.phone || "").trim() || null } };
  } else {
    const amount = Number(body.amount);
    if (!supplierId || !isUuidV4(supplierId) || !Number.isFinite(amount) || amount <= 0)
      return json(400,{ok:false,error:"بيانات حركة المورد غير صالحة."});
    payload = entityType === "supplier_debt"
      ? { supplierId, debt: { id, amount, note: String(body.note || "").trim() || null } }
      : { supplierId, payment: { id, amount, note: String(body.note || "").trim() || null } };
  }
  const { data, error } = await db.rpc("append_sync_event", {
    p_store_id: session.store_id, p_device_id: session.device_id, p_operation_id: operationId,
    p_entity_type: entityType, p_entity_id: entityId, p_event_type: eventType, p_schema_version: 1,
    p_aggregate_version: null, p_payload: payload, p_actor_user_id: session.accountId,
    p_created_at: new Date().toISOString(), p_bootstrap_token: null
  });
  if (error) return json(409,{ok:false,error:"تعذر إرسال عملية المورد للمزامنة.",code:error.message.includes("BOOTSTRAP_BARRIER_ACTIVE")?"BOOTSTRAP_BARRIER_ACTIVE":"SYNC_REJECTED"});
  return json(202,{ok:true,data:{queued:true,event:Array.isArray(data)?data[0]:data}});
}
async function requestInstallationRekey(req: Request) {
  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json(400, { ok: false, error: "بيانات طلب إعادة الاعتماد غير صالحة." }); }
  const storeId = String(body.storeId || "");
  const installationId = String(body.installationId || "");
  const ownerId = String(body.ownerSourceUserId || "");
  const installationSecret = String(body.installationSecret || "");
  if (!isUuidV4(storeId) || !isUuidV4(installationId) ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(ownerId) ||
      !/^[A-Za-z0-9_-]{40,128}$/.test(installationSecret)) {
    return json(400, { ok: false, error: "بيانات تثبيت Windows غير صالحة." });
  }
  const code = String(randomInt(0, 100000000)).padStart(8, "0");
  const expiresAt = new Date(Date.now() + 5 * 60 * 1000).toISOString();
  const { data, error } = await db.rpc("create_cloud_installation_rekey_request", {
    p_store_id: storeId,
    p_installation_id: installationId,
    p_owner_source_user_id: ownerId,
    p_secret_ciphertext: encryptInstallationSecret(installationSecret),
    p_code_hash: createHmac("sha256", serviceKey).update("rekey:" + code, "utf8").digest("hex"),
    p_requester_ip_hash: digest(requestIp(req) + ":" + serviceKey),
    p_expires_at: expiresAt
  });
  if (error) {
    console.error("[cloud-sync] installation rekey request failed", { code: String(error.code || "").slice(0, 40) });
    return json(503, { ok: false, error: "تعذر إنشاء طلب إعادة الاعتماد." });
  }
  if (data === "rate_limited") return json(429, { ok: false, error: "طلبات إعادة الاعتماد كثيرة. حاول لاحقاً." });
  if (data !== "created") return json(409, { ok: false, error: "تعذر مطابقة تثبيت Windows مع المتجر المسجل." });
  await notifyTelegram("طلب إعادة اعتماد Windows", {
    "Store ID": storeId, "Installation ID": installationId, "Owner ID": ownerId,
    "الرمز": "محجوب لأسباب أمنية", "ينتهي": expiresAt, "IP": requestIp(req), "الوقت": new Date().toISOString()
  });
  return json(200, { ok: true, data: { code, expiresAt, ttlSeconds: 300 } });
}

async function approveInstallationRekey(req: Request) {
  const session = await authenticatedSession(req);
  if (!session) return json(401, { ok: false, error: "الجلسة أو اعتماد الهاتف غير صالح." });
  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json(400, { ok: false, error: "رمز الموافقة غير صالح." }); }
  const code = String(body.code || "").replace(/\D/g, "");
  if (!/^\d{8}$/.test(code)) return json(400, { ok: false, error: "أدخل الرمز المكوّن من 8 أرقام." });
  const { data, error } = await db.rpc("approve_cloud_installation_rekey", {
    p_code_hash: createHmac("sha256", serviceKey).update("rekey:" + code, "utf8").digest("hex"),
    p_store_id: String(session.store_id),
    p_owner_source_user_id: String(session.accountId),
    p_device_id: String(session.device_id),
    p_approver_ip_hash: digest(requestIp(req) + ":" + serviceKey)
  });
  if (error) {
    console.error("[cloud-sync] installation rekey approval failed", { code: String(error.code || "").slice(0, 40) });
    return json(503, { ok: false, error: "تعذر اعتماد تثبيت Windows." });
  }
  if (data === "rate_limited") return json(429, { ok: false, error: "محاولات الموافقة كثيرة. حاول لاحقاً." });
  if (data === "not_owner_device") return json(403, { ok: false, error: "الموافقة متاحة من هاتف مالك المتجر المعتمد فقط." });
  if (data === "credential_missing") return json(409, { ok: false, error: "اعتماد تثبيت Windows غير موجود أو ملغى." });
  if (data !== "approved") return json(409, { ok: false, error: "الرمز غير صالح أو منتهي أو لا يخص هذا المتجر." });
  await notifyTelegram("اعتماد إعادة ربط Windows", {
    "Store ID": session.store_id, "Owner ID": session.accountId, "Device ID": session.device_id,
    "الوقت": new Date().toISOString()
  });
  return json(200, { ok: true, data: { approved: true } });
}

async function mobileHeartbeat(req: Request) {
  const session = await authenticatedSession(req);
  if (!session) return json(401, { ok: false, error: "الجلسة أو اعتماد الجهاز غير صالح." });
  // authenticatedSession refreshes last_seen_at only after validating the approved device and active account.
  return json(200, { ok: true, data: { receivedAt: new Date().toISOString() } });
}


function relayDateOnly(value: unknown): string {
  const text = String(value ?? "").slice(0, 10);
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(text)) return "";
  const date = new Date(text + "T00:00:00.000Z");
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== text ? "" : text;
}
function relayAddDays(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}
function relayDayDifference(from: string, to: string): number {
  return Math.round((Date.parse(to + "T00:00:00Z") - Date.parse(from + "T00:00:00Z")) / 86400000);
}
function relayMoney(value: unknown): number {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? Number(n.toFixed(2)) : 0;
}
async function mobileZakatOverview(req: Request) {
  const session = await authenticatedSession(req);
  if (!session) return json(401, { ok: false, error: "الجلسة غير صالحة." });
  const permissions = session.permissions as string[];
  const required = ["products.view", "sales.view", "customers.view", "expenses.view"];
  if (!required.every(permission => permissions.includes(permission)) ||
      (!permissions.includes("settings.view") && !permissions.includes("settings.manage")))
    return json(403, { ok: false, error: "لا تملك صلاحية عرض جميع بيانات حساب الزكاة." });
  const { data: stored, error } = await db.from("cloud_store_snapshots").select("payload")
    .eq("store_id", session.store_id).maybeSingle();
  if (error || !stored?.payload || stored.payload?.relaySnapshot?.complete !== true)
    return json(503, { ok: false, error: "لم تكتمل مزامنة بيانات المتجر السحابية بعد." });
  const snapshot = stored.payload as Record<string, any>;
  const arrays = ["products", "sales", "customers", "returns", "customerPayments", "suppliers", "supplierDebts", "supplierPayments"];
  if (arrays.some(key => !Array.isArray(snapshot[key])) || !snapshot.settings || typeof snapshot.settings !== "object")
    return json(503, { ok: false, error: "بيانات حساب الزكاة غير مكتملة في النسخة السحابية. أعد مزامنة المتجر." });
  const products = snapshot.products as Record<string, any>[];
  const sales = snapshot.sales as Record<string, any>[];
  const returns = snapshot.returns as Record<string, any>[];
  const customerPayments = snapshot.customerPayments as Record<string, any>[];
  const customers = snapshot.customers as Record<string, any>[];
  const stockValue = relayMoney(products.filter(p => p.active === true)
    .reduce((sum, p) => sum + Math.max(0, Number(p.current_stock || 0)) * Math.max(0, Number(p.sale_price || 0)), 0));
  const returnedBySale = new Map<string, number>();
  for (const row of returns) {
    const id = String(row.sale_id ?? row.saleId ?? "");
    if (id) returnedBySale.set(id, (returnedBySale.get(id) || 0) + Number(row.total || 0));
  }
  const receivableByCustomer = new Map<string, number>();
  for (const sale of sales) {
    const id = String(sale.customer_id ?? sale.customerId ?? "");
    if (!id || sale.status === "cancelled") continue;
    const outstanding = Math.max(0, Number(sale.total || 0) - Number(sale.paid || 0) - (returnedBySale.get(String(sale.id || "")) || 0));
    receivableByCustomer.set(id, (receivableByCustomer.get(id) || 0) + outstanding);
  }
  const paidByCustomer = new Map<string, number>();
  for (const payment of customerPayments) {
    const id = String(payment.customer_id ?? payment.customerId ?? "");
    if (id) paidByCustomer.set(id, (paidByCustomer.get(id) || 0) + Number(payment.amount || 0));
  }
  const customerReceivables = relayMoney(customers.reduce((sum, customer) => {
    if (customer.is_default === true) return sum;
    const id = String(customer.id);
    return sum + Math.max(0, (receivableByCustomer.get(id) || 0) - (paidByCustomer.get(id) || 0));
  }, 0));
  const suppliers = snapshot.suppliers as Record<string, any>[];
  const debts = snapshot.supplierDebts as Record<string, any>[];
  const payments = snapshot.supplierPayments as Record<string, any>[];
  const supplierPayables = relayMoney(suppliers.reduce((sum, supplier) => {
    const id = String(supplier.id);
    const debt = debts.filter(row => String(row.supplier_id ?? row.supplierId) === id && row.status === "active")
      .reduce((n, row) => n + Number(row.amount || 0), 0);
    const paid = payments.filter(row => String(row.supplier_id ?? row.supplierId) === id && row.status === "active")
      .reduce((n, row) => n + Number(row.amount || 0), 0);
    return sum + Math.max(0, debt - paid);
  }, 0));
  const netBase = relayMoney(Math.max(0, stockValue + customerReceivables - supplierPayables));
  const settings = snapshot.settings.zakat || {};
  const nisab = Number(settings.nisab ?? 1800000), rate = Number(settings.rate ?? 2.5);
  const hawlDays = Number(settings.hawlDays ?? 354), startDate = relayDateOnly(settings.startDate);
  const today = new Date().toISOString().slice(0, 10);
  const dueDate = startDate ? relayAddDays(startDate, hawlDays) : "";
  const daysRemaining = dueDate ? relayDayDifference(today, dueDate) : null;
  const hawlComplete = Boolean(dueDate && daysRemaining !== null && daysRemaining <= 0);
  const nisabReached = netBase >= nisab, canCalculate = hawlComplete && nisabReached;
  const status = !startDate ? "not_started" : daysRemaining! > 30 ? "counting"
    : daysRemaining! > 0 ? "approaching" : canCalculate ? "eligible" : "below_nisab";
  return json(200, { ok: true, data: {
    settings: { nisab, rate, hawlDays, startDate },
    valuation: { stockValue, customerReceivables, supplierPayables, netBase },
    schedule: { today, dueDate, daysRemaining, hawlComplete, nisabReached, status },
    calculation: { canCalculate, zakatAmount: canCalculate ? relayMoney(netBase * rate / 100) : null },
    reminderDays: 30
  }});
}
async function mobileStocktake(req: Request) {
  const session = await authenticatedSession(req);
  if (!session) return json(401, { ok: false, error: "الجلسة غير صالحة." });
  if (!(session.permissions as string[]).includes("inventory.view"))
    return json(403, { ok: false, error: "لا تملك صلاحية عرض المخزون." });
  const { data: stored, error } = await db.from("cloud_store_snapshots").select("payload")
    .eq("store_id", session.store_id).maybeSingle();
  if (error || !stored?.payload || stored.payload?.relaySnapshot?.complete !== true)
    return json(503, { ok: false, error: "لم تكتمل مزامنة بيانات المتجر السحابية بعد." });
  const snapshot = stored.payload as Record<string, any>;
  if (!Array.isArray(snapshot.products) || !Array.isArray(snapshot.units) || !Array.isArray(snapshot.inventoryMovements))
    return json(503, { ok: false, error: "بيانات الجرد غير مكتملة في النسخة السحابية. أعد مزامنة المتجر." });
  const rawDate = new URL(req.url).searchParams.get("asOf") || "";
  const asOf = relayDateOnly(rawDate);
  if (!asOf || asOf !== rawDate) return json(400, { ok: false, error: "تاريخ الجرد غير صحيح." });
  const products = snapshot.products as Record<string, any>[];
  const units = snapshot.units as Record<string, any>[];
  const movements = snapshot.inventoryMovements as Record<string, any>[];
  const unitById = new Map(units.map(unit => [String(unit.id), String(unit.name || "")]));
  const today = new Date().toISOString().slice(0, 10);
  let rows: Record<string, unknown>[];
  if (asOf === today) {
    rows = products.filter(p => p.active === true && Number(p.current_stock || 0) > 0).map(p => ({
      id: p.id, name: p.name, unit: unitById.get(String(p.unit_id ?? p.unitId ?? "")) || "",
      quantity: Number(p.current_stock || 0), purchasePrice: Number(p.purchase_price || 0), salePrice: Number(p.sale_price || 0)
    }));
  } else {
    const cutoff = Date.parse(relayAddDays(asOf, 1) + "T00:00:00Z");
    const quantities = new Map<string, number>();
    for (const movement of movements) {
      const productId = String(movement.product_id ?? movement.productId ?? "");
      const at = Date.parse(String(movement.created_at ?? movement.createdAt ?? ""));
      if (!productId || !Number.isFinite(at) || at >= cutoff) continue;
      quantities.set(productId, (quantities.get(productId) || 0) + Number(movement.quantity || 0));
    }
    rows = products.filter(p => p.active === true && Date.parse(String(p.created_at || "")) < cutoff)
      .map(p => ({ product: p, quantity: quantities.get(String(p.id)) || 0 }))
      .filter(row => row.quantity > 0)
      .map(({ product: p, quantity }) => ({
        id: p.id, name: p.name, unit: unitById.get(String(p.unit_id ?? p.unitId ?? "")) || "",
        quantity, purchasePrice: Number(p.purchase_price || 0), salePrice: Number(p.sale_price || 0)
      }));
  }
  rows.sort((a, b) => String(a.name || "").localeCompare(String(b.name || "")));
  return json(200, { ok: true, data: rows });
}
async function saveMobileZakatSettings(req: Request) {
  const session = await authenticatedSession(req);
  if (!session) return json(401, { ok: false, error: "الجلسة غير صالحة." });
  if (!(session.permissions as string[]).includes("settings.manage"))
    return json(403, { ok: false, error: "لا تملك صلاحية تعديل إعدادات الزكاة." });
  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json(400, { ok: false, error: "بيانات إعدادات الزكاة غير صالحة." }); }
  const nisab = Number(body.nisab), rate = Number(body.rate), hawlDays = Number(body.hawlDays);
  const startDate = typeof body.startDate === "string" ? body.startDate.trim() : "";
  const validDate = !startDate || relayDateOnly(startDate) === startDate;
  if (!Number.isFinite(nisab) || nisab <= 0 || nisab > 100000000000 ||
      !Number.isFinite(rate) || rate <= 0 || rate > 10 ||
      !Number.isInteger(hawlDays) || hawlDays < 300 || hawlDays > 400 || !validDate)
    return json(400, { ok: false, error: "قيم إعدادات الزكاة غير صالحة." });
  return await appendEvent({ event: {
    store_id: session.store_id, device_id: session.device_id, operation_id: crypto.randomUUID(),
    entity_type: "settings", entity_id: "", event_type: "settings.zakat.updated", schema_version: 1,
    aggregate_version: null, payload: { zakat: { nisab, rate, hawlDays, startDate: startDate || null } },
    actor_user_id: session.accountId, created_at: new Date().toISOString()
  }}, req);
}

async function mobileSettings(req: Request) {
  const session = await authenticatedSession(req);
  if (!session) return json(401, { ok: false, error: "الجلسة غير صالحة." });
  const permissions = Array.isArray(session.permissions) ? session.permissions as string[] : [];
  if (!permissions.includes("settings.view") && !permissions.includes("settings.manage")) {
    return json(403, { ok: false, error: "لا تملك صلاحية عرض إعدادات المتجر." });
  }
  const { data: stored, error } = await db.from("cloud_store_snapshots")
    .select("payload").eq("store_id", session.store_id).maybeSingle();
  if (error || !stored?.payload || stored.payload?.relaySnapshot?.complete !== true) {
    return json(503, { ok: false, error: "لم تكتمل مزامنة إعدادات المتجر السحابية بعد." });
  }
  const settings = stored.payload.settings;
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) {
    return json(503, { ok: false, error: "إعدادات المتجر غير متاحة في اللقطة السحابية." });
  }
  return json(200, { ok: true, data: settings as Record<string, unknown> });
}

async function mobileReport(req: Request, route: string) {
  const session = await authenticatedSession(req);
  if (!session) return json(401, { ok: false, error: "الجلسة غير صالحة." });
  const permissions = Array.isArray(session.permissions) ? session.permissions as string[] : [];
  if (!permissions.includes("reports.view")) return json(403, { ok: false, error: "لا تملك صلاحية عرض التقارير." });
  const { data: stored, error } = await db.from("cloud_store_snapshots").select("payload,updated_at")
    .eq("store_id", session.store_id).maybeSingle();
  if (error || !stored?.payload || stored.payload?.relaySnapshot?.complete !== true)
    return json(503, { ok: false, error: "لم تكتمل مزامنة بيانات المتجر السحابية بعد." });
  const snapshot = stored.payload as Record<string, unknown>;
  const can = (permission: string) => permissions.includes(permission);
  const products = (can("products.view") && Array.isArray(snapshot.products) ? snapshot.products : []) as Record<string, unknown>[];
  const salesAll = (can("sales.view") && Array.isArray(snapshot.sales) ? snapshot.sales : []) as Record<string, unknown>[];
  const expensesAll = (can("expenses.view") && Array.isArray(snapshot.expenses) ? snapshot.expenses : []) as Record<string, unknown>[];
  const customers = (can("customers.view") && Array.isArray(snapshot.customers) ? snapshot.customers : []) as Record<string, unknown>[];
  const url = new URL(req.url);
  const from = reportDate(url.searchParams.get("from"));
  const to = reportDate(url.searchParams.get("to"));
  if ((url.searchParams.has("from") && from == null) || (url.searchParams.has("to") && to == null) || (from != null && to != null && from >= to))
    return json(400, { ok: false, error: "فترة التقرير غير صالحة." });
  const sales = salesAll.filter(row => reportInRange(row, from, to));
  const returnsAll = (can("sales.view") && Array.isArray(snapshot.returns) ? snapshot.returns : []) as Record<string, unknown>[];
  const returnedBySale = new Map<string, number>();
  const refundBySaleItem = new Map<string, number>();
  const returnedGrossBySaleItem = new Map<string, number>();
  const returnedQtyBySaleItem = new Map<string, number>();
  for (const ret of returnsAll) {
    const saleId = String(ret.sale_id ?? ret.saleId ?? "");
    if (saleId) returnedBySale.set(saleId, (returnedBySale.get(saleId) || 0) + reportNumber(ret.total));
    const returnItems = Array.isArray(ret.items) ? ret.items as Record<string, unknown>[] : [];
    for (const item of returnItems) {
      const saleItemId = String(item.sale_item_id ?? item.saleItemId ?? "");
      if (!saleItemId) continue;
      const explicitRefund = item.refund_total ?? item.refundTotal;
      if (explicitRefund != null) {
        refundBySaleItem.set(saleItemId, (refundBySaleItem.get(saleItemId) || 0) + reportNumber(explicitRefund));
      } else {
        returnedGrossBySaleItem.set(saleItemId, (returnedGrossBySaleItem.get(saleItemId) || 0) + reportNumber(item.line_total ?? item.lineTotal));
      }
      returnedQtyBySaleItem.set(saleItemId, (returnedQtyBySaleItem.get(saleItemId) || 0) + reportNumber(item.quantity));
    }
  }
  const expenses = expensesAll.filter(row => reportInRange(row, from, to));
  const productById = new Map(products.map(p => [String(p.id ?? ""), p]));
  const netSales = sales.reduce((sum, sale) => sum + reportNumber(sale.total ?? sale.net_total) - (returnedBySale.get(String(sale.id ?? "")) || 0), 0);
  const totalPaid = sales.reduce((sum, sale) => sum + reportNumber(sale.paid ?? sale.total_paid), 0);
  const debt = sales.reduce((sum, sale) => sum + Math.max(0, reportNumber(sale.total ?? sale.net_total) - reportNumber(sale.paid ?? sale.total_paid) - (returnedBySale.get(String(sale.id ?? "")) || 0)), 0);
  const expenseTotal = expenses.reduce((sum, expense) => sum + reportNumber(expense.amount), 0);
  let cost = 0;
  const quantities = new Map<string, { product_name: string; quantity: number; revenue: number }>();
  const lastSale = new Map<string, number>();
  for (const sale of sales) {
    const saleAt = reportDate(sale.created_at ?? sale.createdAt);
    const items = Array.isArray(sale.items) ? sale.items as Record<string, unknown>[] : [];
    const subtotal = reportNumber(sale.subtotal);
    const total = reportNumber(sale.total ?? sale.net_total);
    const discountFactor = subtotal > 0 ? Math.max(0, Math.min(1, total / subtotal)) : 1;
    for (const item of items) {
      if (String(item.item_type ?? item.itemType ?? "product") !== "product") continue;
      const productId = String(item.product_id ?? item.productId ?? "");
      const itemId = String(item.id ?? item.sale_item_id ?? item.saleItemId ?? "");
      const product = productById.get(productId);
      const quantity = reportNumber(item.quantity);
      const returnedQty = returnedQtyBySaleItem.get(itemId) || 0;
      const netQuantity = Math.max(0, quantity - returnedQty);
      const unitPrice = reportNumber(item.unit_price ?? item.unitPrice ?? item.price);
      const lineGross = reportNumber(item.line_total ?? item.lineTotal) || unitPrice * quantity;
      const returnedRefund = (refundBySaleItem.get(itemId) || 0) + (returnedGrossBySaleItem.get(itemId) || 0) * discountFactor;
      const itemRevenue = lineGross * discountFactor - returnedRefund;
      const historicalPurchasePrice = item.purchase_price ?? item.purchasePrice;
      cost += reportNumber(historicalPurchasePrice ?? product?.purchase_price ?? product?.purchasePrice) * netQuantity;
      if (productId) {
        const current = quantities.get(productId) || { product_name: String(product?.name ?? item.product_name ?? item.name ?? "سلعة"), quantity: 0, revenue: 0 };
        current.quantity += netQuantity;
        current.revenue += itemRevenue;
        quantities.set(productId, current);
        if (netQuantity > 0 && saleAt != null) lastSale.set(productId, Math.max(lastSale.get(productId) ?? 0, saleAt));
      }
    }
  }
  if (route === "/api/reports/dashboard") {
    const grossProfit = netSales - cost;
    return json(200, { ok: true, data: { netSales, grossProfit, profit: grossProfit, netProfit: grossProfit - expenseTotal, expenses: expenseTotal, debt, totalPaid } });
  }
  if (route === "/api/reports/top-products") {
    const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit") || 10)));
    const rows = [...quantities.values()].sort((a, b) => b.quantity - a.quantity).slice(0, limit);
    return json(200, { ok: true, data: rows });
  }
  if (route === "/api/reports/daily-sales") {
    const totals = new Map<string, number>();
    for (const sale of sales) {
      const at = reportDate(sale.created_at ?? sale.createdAt);
      if (at == null) continue;
      const day = new Date(at).toISOString().slice(0, 10);
      totals.set(day, (totals.get(day) || 0) + reportNumber(sale.total ?? sale.net_total) - (returnedBySale.get(String(sale.id ?? "")) || 0));
    }
    return json(200, { ok: true, data: [...totals.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([sale_day, total]) => ({ sale_day, total })) });
  }
  if (route === "/api/reports/expense-summary") {
    const grouped = new Map<string, { category: string; count: number; amount: number }>();
    for (const expense of expenses) {
      const category = String(expense.category || "عام");
      const row = grouped.get(category) || { category, count: 0, amount: 0 };
      row.count++;
      row.amount += reportNumber(expense.amount);
      grouped.set(category, row);
    }
    return json(200, { ok: true, data: [...grouped.values()].sort((a, b) => b.amount - a.amount) });
  }
  if (route === "/api/reports/debtors") {
    const storedDebtors = Array.isArray(snapshot.debtors) ? snapshot.debtors as Record<string, unknown>[] : [];
    const rows = storedDebtors.length ? storedDebtors.map(row => ({ name: String(row.name ?? row.customer_name ?? "عميل"), balance: reportNumber(row.balance ?? row.debt) }))
      : customers.map(row => ({ name: String(row.name ?? "عميل"), balance: reportNumber(row.balance ?? row.debt ?? row.outstanding_balance) }));
    const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit") || 10)));
    return json(200, { ok: true, data: rows.filter(row => row.balance > 0).sort((a, b) => b.balance - a.balance).slice(0, limit) });
  }
  if (route === "/api/reports/stagnant-products") {
    const now = Date.now();
    const limit = Math.min(200, Math.max(1, Number(url.searchParams.get("limit") || 20)));
    const rows = products.map(product => {
      const at = lastSale.get(String(product.id ?? ""));
      const days = at == null ? null : Math.max(0, Math.floor((now - at) / 86400000));
      const price = reportNumber(product.sale_price ?? product.salePrice);
      return { id: product.id, name: String(product.name ?? "سلعة"), days_since_sale: days,
        current_stock: reportNumber(product.current_stock ?? product.currentStock), unit: String(product.unit ?? ""),
        sale_price: price, suggested_sale_price: price };
    }).filter(row => row.current_stock > 0).sort((a, b) => (a.days_since_sale ?? Number.MAX_SAFE_INTEGER) - (b.days_since_sale ?? Number.MAX_SAFE_INTEGER));
    return json(200, { ok: true, data: rows.slice(0, limit) });
  }
  return json(404, { ok: false, error: "مسار التقرير غير معروف." });
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.headers.has("x-bazaar-device-id")) {
    try { mobileRequestBodyHashes.set(req, digest(await req.clone().text())); }
    catch { return json(400, { ok: false, error: "تعذر قراءة جسم طلب الهاتف الموقع." }); }
  }
  const requestUrl = new URL(req.url);
  if (req.method === "GET" && requestUrl.pathname.endsWith("/api/health")) return json(200, { ok: true, service: "bazaar-cloud", data: { service: "bazaar-cloud", database: "supabase" } });
  if (req.method === "POST" && requestUrl.pathname.endsWith("/api/mobile/installation-rekey/request")) return await requestInstallationRekey(req);
  if (req.method === "POST" && requestUrl.pathname.endsWith("/api/mobile/installation-rekey/approve")) return await approveInstallationRekey(req);
  if (req.method === "POST" && requestUrl.pathname.endsWith("/api/mobile/heartbeat")) return await mobileHeartbeat(req);
  if (req.method === "GET" && requestUrl.pathname.endsWith("/api/permissions")) return await mobilePermissionCatalog(req);
  if (req.method === "GET" && requestUrl.pathname.endsWith("/api/mobile/backup/requests")) return await listMobileBackupRequests(req);
  if (req.method === "POST" && requestUrl.pathname.endsWith("/api/mobile/backup/request")) return await requestMobileBackup(req);
  if (req.method === "GET" && requestUrl.pathname.endsWith("/api/users")) return await mobileUsers(req);
  const productDeleteMatch=requestUrl.pathname.match(/\/api\/products\/([0-9a-f-]{36})$/i);
  if (req.method === "DELETE" && productDeleteMatch) return await mobileDeleteProduct(req, productDeleteMatch[1]);
  const userPermissionsMatch=requestUrl.pathname.match(/\/api\/users\/([0-9a-f-]{36})\/permissions$/i);
  if (req.method === "POST" && userPermissionsMatch) return await saveMobileUserPermissions(req,userPermissionsMatch[1]);
  if (req.method === "GET" && requestUrl.pathname.endsWith("/api/mobile/bootstrap")) return await cloudBootstrap(req);
  if (req.method === "GET" && requestUrl.pathname.endsWith("/api/zakat/overview")) return await mobileZakatOverview(req);
  if (req.method === "GET" && requestUrl.pathname.endsWith("/api/inventory/stocktake")) return await mobileStocktake(req);
  if (req.method === "PUT" && requestUrl.pathname.endsWith("/api/settings/zakat")) return await saveMobileZakatSettings(req);
  if (req.method === "GET" && requestUrl.pathname.endsWith("/api/settings")) { const denied=await mobilePermissionDenied(req,"settings.manage"); if(denied)return denied; return await mobileSettings(req); }
  if (req.method === "GET" && requestUrl.pathname.endsWith("/api/suppliers")) { const denied=await mobilePermissionDenied(req,"expenses.view"); if(denied)return denied; return await mobileSuppliers(req); }
  const supplierLedgerMatch = requestUrl.pathname.match(/\/api\/suppliers\/([0-9a-f-]{36})\/ledger$/i);
  if (req.method === "GET" && supplierLedgerMatch) { const denied=await mobilePermissionDenied(req,"expenses.view"); if(denied)return denied; return await mobileSupplierLedger(req,supplierLedgerMatch[1]); }
  if (req.method === "POST" && requestUrl.pathname.endsWith("/api/suppliers")) {
    let body: Record<string,unknown>; try { body=await req.json(); } catch { return json(400,{ok:false,error:"بيانات المورد غير صالحة."}); }
    return await appendSupplierOperation(req,"supplier","supplier.created",body);
  }
  const supplierMutationMatch = requestUrl.pathname.match(/\/api\/suppliers\/([0-9a-f-]{36})\/(debts|payments)$/i);
  if (req.method === "POST" && supplierMutationMatch) {
    let body: Record<string,unknown>; try { body=await req.json(); } catch { return json(400,{ok:false,error:"بيانات حركة المورد غير صالحة."}); }
    const debt = supplierMutationMatch[2] === "debts";
    return await appendSupplierOperation(req,debt?"supplier_debt":"supplier_payment",debt?"supplier.debt.created":"supplier.payment.created",body,supplierMutationMatch[1]);
  }
  const reportRoutes = ["/api/reports/dashboard", "/api/reports/top-products", "/api/reports/daily-sales", "/api/reports/expense-summary", "/api/reports/debtors", "/api/reports/stagnant-products"];
  if (req.method === "GET" && reportRoutes.some(route => requestUrl.pathname.endsWith(route))) {
    const route = reportRoutes.find(candidate => requestUrl.pathname.endsWith(candidate))!;
    const denied=await mobilePermissionDenied(req,"reports.view"); if(denied)return denied; return await mobileReport(req, route);
  }
  if (req.method !== "POST") return json(405, { ok: false, error: "Method not allowed" });
  if (!supabaseUrl || !serviceKey) return json(503, { ok: false, error: "Cloud backend is not configured." });
  const raw = await req.text();
  if (raw.length > 8000000) return json(413, { ok: false, error: "Request too large." });
  let body: Record<string, unknown>;
  try { body = JSON.parse(raw); } catch { return json(400, { ok: false, error: "Invalid JSON." }); }
  const action = String(body.action || "");
  if (action === "register_store") return await registerStore(body, req, raw);
  if (action === "list_devices") return await listDevices(body, req, raw);
  if (action === "decide_device") return await decideDevice(body, req, raw);
  if (action === "sync_accounts") return await syncAccounts(body, req, raw);
  if (action === "begin_snapshot") return await beginSnapshot(req, raw);
  if (action === "upload_snapshot_chunk") return await uploadSnapshotChunk(body, req, raw);
  if (action === "complete_snapshot_chunks") return await completeSnapshotChunks(body, req, raw);
  if (action === "complete_snapshot") return await completeSnapshot(body, req, raw);
  if (action === "patch_snapshot") return await patchSnapshot(body, req, raw);
  if (action === "abort_snapshot") return await abortSnapshot(body, req, raw);
  if (action === "pull_windows_events") return await pullWindowsEvents(body, req, raw);
  if (action === "pull_mobile_backup_requests") return await pullMobileBackupRequests(body, req, raw);
  if (action === "register_password_reset_key") return await registerPasswordResetKey(body, req, raw);
  if (action === "pull_password_reset_requests") return await pullPasswordResetRequests(body, req, raw);
  if (action === "complete_password_reset_request") return await completePasswordResetRequest(body, req, raw);
  if (action === "complete_mobile_backup_request") return await completeMobileBackupRequest(body, req, raw);
  if (action === "ack_windows_events") return await ackWindowsEvents(body, req, raw);
  if (action === "append") return await appendEvent(body, req);
  if (action === "pull") return await pullEvents(body, req);
  if (action === "create_pairing") return await createPairing(body, req, raw);
  if (action === "redeem_pairing") return await redeemPairing(body, req);
  if (action === "login") return json(410, { ok: false, code: "PAIRING_REQUIRED", error: "الدخول بكلمة المرور متوقف. اربط الهاتف من الكمبيوتر برمز QR أو الرمز اليدوي." });
  if (action === "refresh") return await refresh(body, req);
  if (action === "me") return await me(req);
  if (action === "logout") return await logout(req);
  return json(400, { ok: false, error: "Unknown action." });
});
