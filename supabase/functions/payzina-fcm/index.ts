import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { createDecipheriv, createHash, createHmac, timingSafeEqual } from "node:crypto";
import { Buffer } from "node:buffer";

const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const serviceAccountJson = Deno.env.get("PAYZINA_FIREBASE_SERVICE_ACCOUNT_JSON") ?? Deno.env.get("FIREBASE_SERVICE_ACCOUNT_JSON") ?? "";
const db = createClient(supabaseUrl, serviceKey, {
  auth: { persistSession: false, autoRefreshToken: false }
});

const corsHeaders = {
  "Access-Control-Allow-Origin": "https://appassets.androidplatform.net",
  "Access-Control-Allow-Headers": "content-type, authorization, x-bazaar-timestamp, x-bazaar-nonce, x-bazaar-signature, x-bazaar-device-id, x-bazaar-store-id",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Vary": "Origin"
};

function json(status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json", "Cache-Control": "no-store" }
  });
}

function digest(value: string) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function hexBytes(value: string) {
  const bytes = new Uint8Array(value.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Number.parseInt(value.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function safeEqualHex(a: string, b: string) {
  if (!/^[0-9a-f]{64}$/i.test(a) || !/^[0-9a-f]{64}$/i.test(b)) return false;
  return timingSafeEqual(hexBytes(a), hexBytes(b));
}

const mobileRequestBodyHashes = new WeakMap<Request, string>();
async function verifyMobileSignature(req: Request, session: Record<string, unknown>, publicKeyText: string) {
  const timestamp = req.headers.get("x-bazaar-timestamp") || "";
  const nonce = req.headers.get("x-bazaar-nonce") || "";
  const signature = req.headers.get("x-bazaar-signature") || "";
  if (!/^\d{10}$/.test(timestamp) || Math.abs(Date.now() / 1000 - Number(timestamp)) > 300 ||
      !/^[A-Za-z0-9_-]{22,128}$/.test(nonce) ||
      req.headers.get("x-bazaar-device-id") !== String(session.device_id) ||
      req.headers.get("x-bazaar-store-id") !== String(session.store_id)) return false;
  try {
    const encoded = publicKeyText.replace(/-/g, "+").replace(/_/g, "/");
    const binary = atob(encoded + "=".repeat((4 - encoded.length % 4) % 4));
    const keyBytes = Uint8Array.from(binary, ch => ch.charCodeAt(0));
    const sigText = signature.replace(/-/g, "+").replace(/_/g, "/");
    const sigBinary = atob(sigText + "=".repeat((4 - sigText.length % 4) % 4));
    const sigBytes = Uint8Array.from(sigBinary, ch => ch.charCodeAt(0));
    const key = await crypto.subtle.importKey("spki", keyBytes,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    const requestUrl = new URL(req.url);
    const bodyHash = mobileRequestBodyHashes.get(req);
    if (!bodyHash) return false;
    // The phone signs the public URL path, but the Edge runtime exposes req.url without /functions/v1.
    const path = "/functions/v1" + requestUrl.pathname.replace(/^\/functions\/v1/, "") + requestUrl.search;
    const canonical = timestamp + "." + nonce + "." + req.method.toUpperCase() + "." + path + "." + bodyHash;
    if (!await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, sigBytes, new TextEncoder().encode(canonical))) return false;
    const { data, error } = await db.rpc("consume_cloud_request_nonce", {
      p_nonce_hash: digest(nonce),
      p_expires_at: new Date(Date.now() + 10 * 60 * 1000).toISOString()
    });
    return !error && data === true;
  } catch { return false; }
}

async function authenticatedSession(req: Request) {
  const authorization = req.headers.get("authorization") || "";
  const token = authorization.startsWith("Bearer ") ? authorization.slice(7).trim() : "";
  if (token.length < 32 || token.length > 256) return null;

  const { data: session, error } = await db.from("cloud_sessions")
    .select("id,source_user_id,store_id,device_id")
    .eq("access_token_hash", digest(token))
    .is("revoked_at", null)
    .gt("expires_at", new Date().toISOString())
    .maybeSingle();

  if (error || !session) return null;

  if (!session.store_id || !session.device_id) return null;

  const { data: device, error: deviceError } = await db.from("cloud_devices")
    .select("source_user_id,status,signing_public_key")
    .eq("store_id", session.store_id)
    .eq("device_id", session.device_id)
    .maybeSingle();

  if (deviceError || device?.status !== "approved" ||
      String(device.source_user_id) !== String(session.source_user_id)) return null;
  const hasAnySignatureHeader = ["x-bazaar-timestamp", "x-bazaar-nonce", "x-bazaar-signature", "x-bazaar-device-id", "x-bazaar-store-id"]
    .some(name => Boolean(req.headers.get(name)));
  const enforceMobileSignatures = Deno.env.get("PAYZINA_MOBILE_SIGNATURE_ENFORCED") === "true";
  // Match the relay's staged rollout: legacy is allowed only for keyless,
  // already-approved installations and only while enforcement is disabled.
  if (hasAnySignatureHeader || device.signing_public_key || enforceMobileSignatures) {
    if (!device.signing_public_key ||
        !await verifyMobileSignature(req, session, String(device.signing_public_key))) return null;
  }

  const { data: account, error: accountError } = await db.from("cloud_accounts")
    .select("active")
    .eq("store_id", session.store_id)
    .eq("source_user_id", session.source_user_id)
    .maybeSingle();

  if (accountError || !account?.active) return null;
  return session;
}

async function registerToken(body: Record<string, unknown>, req: Request) {
  const session = await authenticatedSession(req);
  if (!session) return json(401, { ok: false, error: "جلسة الدخول غير صالحة." });

  const token = String(body.token || "").trim();
  if (token.length < 100 || token.length > 4096) {
    return json(400, { ok: false, error: "رمز إشعارات غير صالح." });
  }

  const { error } = await db.from("cloud_mobile_push_tokens").upsert({
    store_id: session.store_id,
    device_id: session.device_id,
    source_user_id: session.source_user_id,
    fcm_token: token,
    platform: "android",
    active: true,
    updated_at: new Date().toISOString()
  }, { onConflict: "store_id,device_id" });

  if (error) {
    console.error("[FCM] Token registration database error:", error.message);
    return json(503, { ok: false, error: "تعذر تسجيل جهاز الإشعارات." });
  }

  return json(200, { ok: true, data: { registered: true } });
}

// Same derivation and format as payzina-sync-relay, which stores these secrets.
function decryptInstallationSecret(encoded: string) {
  try {
    const [ivText, tagText, ciphertextText] = encoded.split(".");
    const key = createHash("sha256").update("bazaar-cloud-installation-credential-v1:" + serviceKey, "utf8").digest();
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(ivText, "base64url"));
    decipher.setAuthTag(Buffer.from(tagText, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(ciphertextText, "base64url")), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

// The sender's store comes from its own installation credential, never from a shared setting.
async function installationCredential(installationId: string) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(installationId)) return null;
  const { data: credential, error } = await db.from("cloud_installation_credentials")
    .select("secret_ciphertext,revoked_at").eq("installation_id", installationId).maybeSingle();
  if (error || !credential || credential.revoked_at) return null;
  const { data: store, error: storeError } = await db.from("cloud_stores")
    .select("store_id").eq("installation_id", installationId).eq("status", "active").maybeSingle();
  const secret = decryptInstallationSecret(String(credential.secret_ciphertext || ""));
  if (storeError || !store || !secret) return null;
  return { storeId: String(store.store_id), secret };
}

async function verifyWindowsSignature(req: Request, rawBody: string, secret: string) {
  const timestamp = req.headers.get("x-bazaar-timestamp") || "";
  const nonce = req.headers.get("x-bazaar-nonce") || "";
  const signature = req.headers.get("x-bazaar-signature") || "";
  if (!/^\d{10}$/.test(timestamp) || Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false;
  if (!/^[A-Za-z0-9_-]{22,128}$/.test(nonce)) return false;
  const expected = createHmac("sha256", secret).update(timestamp + "." + nonce + "." + rawBody, "utf8").digest("hex");
  if (!safeEqualHex(expected, signature)) return false;
  const { data, error } = await db.rpc("consume_cloud_request_nonce", {
    p_nonce_hash: digest(nonce),
    p_expires_at: new Date(Date.now() + 10 * 60 * 1000).toISOString()
  });
  return !error && data === true;
}

function base64UrlBytes(bytes: Uint8Array) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlText(value: string) {
  return base64UrlBytes(new TextEncoder().encode(value));
}

function pemBytes(pem: string) {
  const clean = pem.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s+/g, "");
  const binary = atob(clean);
  return Uint8Array.from(binary, char => char.charCodeAt(0));
}

let cachedGoogleToken = "";
let cachedGoogleTokenExpiry = 0;

async function googleAccessToken() {
  if (cachedGoogleToken && cachedGoogleTokenExpiry > Date.now() + 60000) return cachedGoogleToken;
  if (!serviceAccountJson) throw new Error("PAYZINA_FIREBASE_SERVICE_ACCOUNT_JSON (or legacy FIREBASE_SERVICE_ACCOUNT_JSON) secret is missing.");

  const account = JSON.parse(serviceAccountJson);
  const email = String(account.client_email || "");
  const projectId = String(account.project_id || "");
  const tokenUri = String(account.token_uri || "https://oauth2.googleapis.com/token");
  if (account.type !== "service_account" || !email || !projectId || !account.private_key) {
    throw new Error("Firebase service account secret is incomplete.");
  }

  const now = Math.floor(Date.now() / 1000);
  const header = base64UrlText(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = base64UrlText(JSON.stringify({
    iss: email,
    scope: "https://www.googleapis.com/auth/firebase.messaging",
    aud: tokenUri,
    iat: now,
    exp: now + 3600
  }));
  const unsigned = header + "." + claims;
  const key = await crypto.subtle.importKey(
    "pkcs8",
    pemBytes(String(account.private_key)),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = new Uint8Array(await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    key,
    new TextEncoder().encode(unsigned)
  ));
  const assertion = unsigned + "." + base64UrlBytes(signature);

  const response = await fetch(tokenUri, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion
    })
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || !payload.access_token) {
    throw new Error("Google OAuth token exchange failed (" + response.status + ").");
  }

  cachedGoogleToken = String(payload.access_token);
  cachedGoogleTokenExpiry = Date.now() + Number(payload.expires_in || 3600) * 1000;
  return cachedGoogleToken;
}

async function sendToDevice(projectId: string, accessToken: string, fcmToken: string, sale: Record<string, unknown>) {
  const invoice = String(sale.invoiceNumber || sale.saleId || "");
  const amount = Number(sale.total || 0);
  const response = await fetch(
    "https://fcm.googleapis.com/v1/projects/" + encodeURIComponent(projectId) + "/messages:send",
    {
      method: "POST",
      headers: {
        "Authorization": "Bearer " + accessToken,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        message: {
          token: fcmToken,
          notification: {
            title: "عملية بيع جديدة",
            body: "الفاتورة " + invoice + " — " + amount.toFixed(2)
          },
          data: {
            type: "sale",
            saleId: String(sale.saleId || ""),
            invoiceNumber: String(sale.invoiceNumber || "")
          },
          android: {
            priority: "HIGH",
            notification: { channel_id: "bazaar_sales", sound: "default" }
          }
        }
      })
    }
  );

  if (response.ok) return { sent: true, invalid: false };
  const failure = await response.json().catch(() => ({}));
  const details = Array.isArray(failure?.error?.details) ? failure.error.details : [];
  const invalid = failure?.error?.status === "NOT_FOUND" ||
    details.some((item: Record<string, unknown>) => item.errorCode === "UNREGISTERED");
  return { sent: false, invalid };
}

async function sendSale(body: Record<string, unknown>, req: Request, rawBody: string) {
  const sender = await installationCredential(String(body.installationId || ""));
  if (!sender || !await verifyWindowsSignature(req, rawBody, sender.secret)) {
    return json(401, { ok: false, error: "توقيع خادم Windows غير صالح." });
  }

  const saleId = String(body.saleId || "").trim();
  const invoiceNumber = String(body.invoiceNumber || "").trim().slice(0, 120);
  const total = Number(body.total);
  if (!saleId || saleId.length > 120 || !Number.isFinite(total) || total < 0) {
    return json(400, { ok: false, error: "بيانات إشعار البيع غير صالحة." });
  }

  if (!serviceAccountJson) {
    return json(503, { ok: false, error: "لم يتم إعداد اعتماد Firebase في Supabase Secrets." });
  }

  const storeId = sender.storeId;

  const { data: approvedDevices, error: deviceError } = await db.from("cloud_devices")
    .select("device_id,source_user_id")
    .eq("store_id", storeId)
    .eq("status", "approved");
  if (deviceError) {
    console.error("[FCM] Approved-device lookup failed:", deviceError.message);
    return json(503, { ok: false, error: "تعذر التحقق من اعتماد أجهزة الإشعارات." });
  }
  const approvedSourceByDevice = new Map<string, string>((approvedDevices || []).map(device => [String(device.device_id), String(device.source_user_id)] as const));
  const approvedDeviceIds = [...approvedSourceByDevice.keys()].filter(Boolean);
  if (!approvedDeviceIds.length) {
    return json(200, { ok: true, data: { sent: 0, failed: 0, invalidTokensDisabled: 0 } });
  }

  const { data: devices, error: tokenError } = await db.from("cloud_mobile_push_tokens")
    .select("id,device_id,source_user_id,fcm_token")
    .eq("store_id", storeId)
    .eq("active", true)
    .in("device_id", approvedDeviceIds)
    .limit(500);
  if (tokenError) {
    console.error("[FCM] Token lookup failed:", tokenError.message);
    return json(503, { ok: false, error: "تعذر قراءة أجهزة الإشعارات." });
  }
  if (!devices?.length) return json(200, { ok: true, data: { sent: 0, skipped: true } });

  const authorizedDevices = devices.filter(device =>
    approvedSourceByDevice.get(String(device.device_id)) === String(device.source_user_id)
  );
  const staleTokenIds = devices.filter(device =>
    approvedSourceByDevice.get(String(device.device_id)) !== String(device.source_user_id)
  ).map(device => device.id);
  let staleTokensDisabled = 0;
  if (staleTokenIds.length) {
    const { error: staleTokenError } = await db.from("cloud_mobile_push_tokens")
      .update({ active: false, updated_at: new Date().toISOString() })
      .in("id", staleTokenIds);
    if (staleTokenError) {
      console.error("[FCM] Stale account token cleanup failed:", staleTokenError.message);
    } else {
      staleTokensDisabled = staleTokenIds.length;
    }
  }
  if (!authorizedDevices.length) {
    return json(200, { ok: true, data: { sent: 0, failed: 0, invalidTokensDisabled: 0, staleTokensDisabled } });
  }

  try {
    const account = JSON.parse(serviceAccountJson);
    const accessToken = await googleAccessToken();
    const results = await Promise.all(authorizedDevices.map(device =>
      sendToDevice(String(account.project_id), accessToken, String(device.fcm_token), {
        saleId, invoiceNumber, total
      })
    ));
    const invalidIds = authorizedDevices.filter((device, index) => results[index].invalid).map(device => device.id);
    if (invalidIds.length) {
      await db.from("cloud_mobile_push_tokens")
        .update({ active: false, updated_at: new Date().toISOString() })
        .in("id", invalidIds);
    }
    const sent = results.filter(result => result.sent).length;
    return json(200, {
      ok: true,
      data: { sent, failed: results.length - sent, invalidTokensDisabled: invalidIds.length, staleTokensDisabled }
    });
  } catch (error) {
    console.error("[FCM] Delivery failed:", error instanceof Error ? error.message : String(error));
    return json(503, { ok: false, error: "تعذر إرسال إشعارات Firebase حالياً." });
  }
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.headers.has("x-bazaar-device-id")) {
    try { mobileRequestBodyHashes.set(req, digest(await req.clone().text())); }
    catch { return json(400, { ok: false, error: "تعذر قراءة جسم طلب الهاتف الموقع." }); }
  }
  if (req.method !== "POST") return json(405, { ok: false, error: "Method not allowed" });
  if (!supabaseUrl || !serviceKey) return json(503, { ok: false, error: "Supabase backend is not configured." });

  const rawBody = await req.text();
  if (rawBody.length > 16000) return json(413, { ok: false, error: "Request too large." });

  let body: Record<string, unknown>;
  try { body = JSON.parse(rawBody); }
  catch { return json(400, { ok: false, error: "Invalid JSON." }); }

  const action = String(body.action || "");
  if (action === "register") return await registerToken(body, req);
  if (action === "sale") return await sendSale(body, req, rawBody);
  return json(400, { ok: false, error: "Unknown action." });
});
