import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { createHash, randomBytes, randomInt, scryptSync, timingSafeEqual } from "node:crypto";

// Web login for the owner panel. It does not touch the phone app.
// login: owner username + password, then a 6-digit code is sent to the owner's phone.
// confirm: the code opens a short web session (30 minutes) used by payzina-owner-control.
// logout: ends the web session.

const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const serviceAccountJson = Deno.env.get("PAYZINA_FIREBASE_SERVICE_ACCOUNT_JSON") ?? Deno.env.get("FIREBASE_SERVICE_ACCOUNT_JSON") ?? "";
const db = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });

const CODE_TTL_MS = 5 * 60 * 1000;
const MAX_CODE_ATTEMPTS = 5;
const MAX_CODE_REQUESTS = 5;
const CODE_REQUEST_WINDOW_MS = 15 * 60 * 1000;
const WEB_SESSION_TTL_MS = 30 * 60 * 1000;
const PURPOSE = "web_login";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

class HttpError extends Error {
  constructor(public statusCode: number, message: string) { super(message); }
}

function json(status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

function sha256(value: string) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function safeEqualText(a: string, b: string) {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function verifyPassword(password: string, encoded: string) {
  const m = /^scrypt:([0-9a-f]{32}):([0-9a-f]{128})$/i.exec(encoded || "");
  if (!m) return false;
  return safeEqualText(scryptSync(password, m[1], 64).toString("hex"), m[2]);
}

function codeDigest(code: string, ownerId: string, storeId: string) {
  return sha256(`${ownerId}|${PURPOSE}|${storeId}|${code}`);
}

const GENERIC_FAILURE = "بيانات الدخول غير صحيحة.";

async function attemptBlocked(key: string) {
  const { data } = await db.from("cloud_login_attempts").select("blocked_until").eq("username_key", key).maybeSingle();
  return Boolean(data?.blocked_until && new Date(data.blocked_until).getTime() > Date.now());
}

// Finds the store owner by username. Returns null for anyone else.
async function findOwner(username: string) {
  const { data: accounts } = await db.from("cloud_accounts")
    .select("source_user_id,store_id,password_hash,active")
    .eq("username", username)
    .eq("active", true)
    .limit(5);
  for (const account of accounts ?? []) {
    const { data: store } = await db.from("cloud_stores")
      .select("owner_source_user_id,status")
      .eq("store_id", account.store_id)
      .maybeSingle();
    if (store?.status === "active" && String(store.owner_source_user_id) === String(account.source_user_id)) {
      return { ownerId: String(account.source_user_id), storeId: String(account.store_id), passwordHash: account.password_hash || "" };
    }
  }
  return null;
}

// ---- FCM delivery to the owner's phone ----

let cachedGoogleToken = "";
let cachedGoogleTokenExpiry = 0;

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
  return Uint8Array.from(atob(clean), char => char.charCodeAt(0));
}

async function googleAccessToken() {
  if (cachedGoogleToken && cachedGoogleTokenExpiry > Date.now() + 60000) return cachedGoogleToken;
  if (!serviceAccountJson) throw new Error("firebase secret missing");
  const account = JSON.parse(serviceAccountJson);
  const tokenUri = String(account.token_uri || "https://oauth2.googleapis.com/token");
  const now = Math.floor(Date.now() / 1000);
  const unsigned = base64UrlText(JSON.stringify({ alg: "RS256", typ: "JWT" })) + "." + base64UrlText(JSON.stringify({
    iss: account.client_email,
    scope: "https://www.googleapis.com/auth/firebase.messaging",
    aud: tokenUri,
    iat: now,
    exp: now + 3600,
  }));
  const key = await crypto.subtle.importKey("pkcs8", pemBytes(String(account.private_key)),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const signature = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(unsigned)));
  const response = await fetch(tokenUri, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: unsigned + "." + base64UrlBytes(signature) }),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || !payload.access_token) throw new Error("oauth failed");
  cachedGoogleToken = String(payload.access_token);
  cachedGoogleTokenExpiry = Date.now() + Number(payload.expires_in || 3600) * 1000;
  return cachedGoogleToken;
}

async function sendCodeToOwner(ownerId: string, storeId: string, code: string) {
  const { data: tokens } = await db.from("cloud_mobile_push_tokens")
    .select("id,fcm_token")
    .eq("store_id", storeId)
    .eq("source_user_id", ownerId)
    .eq("active", true)
    .limit(20);
  if (!tokens?.length) throw new HttpError(409, "لا يوجد هاتف مرتبط بحساب المالك لإرسال الرمز.");

  const account = JSON.parse(serviceAccountJson);
  const accessToken = await googleAccessToken();
  let sent = 0;
  for (const t of tokens) {
    const response = await fetch(`https://fcm.googleapis.com/v1/projects/${encodeURIComponent(account.project_id)}/messages:send`, {
      method: "POST",
      headers: { "Authorization": "Bearer " + accessToken, "Content-Type": "application/json" },
      body: JSON.stringify({
        message: {
          token: t.fcm_token,
          notification: { title: "رمز دخول لوحة المالك", body: "الرمز: " + code },
          data: { type: "owner_code", action: PURPOSE },
          android: { priority: "HIGH" },
        },
      }),
    });
    if (response.ok) {
      sent++;
    } else {
      const failure = await response.json().catch(() => ({}));
      const details = Array.isArray(failure?.error?.details) ? failure.error.details : [];
      if (failure?.error?.status === "NOT_FOUND" || details.some((d: Record<string, unknown>) => d.errorCode === "UNREGISTERED")) {
        await db.from("cloud_mobile_push_tokens").update({ active: false }).eq("id", t.id);
      }
    }
  }
  if (!sent) throw new HttpError(503, "تعذر إرسال رمز التحقق إلى الهاتف.");
}

// ---- actions ----

async function login(username: string, password: string, now: Date) {
  const key = "owner-web:" + username.toLowerCase();
  if (await attemptBlocked(key)) throw new HttpError(429, "محاولات كثيرة. حاول بعد قليل.");

  const owner = await findOwner(username);
  if (!owner || !verifyPassword(password, owner.passwordHash)) {
    await db.rpc("cloud_record_login_failure", { p_key: key });
    throw new HttpError(401, GENERIC_FAILURE);
  }

  const since = new Date(now.getTime() - CODE_REQUEST_WINDOW_MS).toISOString();
  const { count } = await db.from("owner_verification_codes")
    .select("id", { count: "exact", head: true })
    .eq("owner_source_user_id", owner.ownerId)
    .eq("purpose", PURPOSE)
    .gt("created_at", since);
  if ((count ?? 0) >= MAX_CODE_REQUESTS) throw new HttpError(429, "طلبات كثيرة. حاول بعد قليل.");

  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  const { error } = await db.from("owner_verification_codes").insert({
    owner_source_user_id: owner.ownerId,
    purpose: PURPOSE,
    code_hash: codeDigest(code, owner.ownerId, owner.storeId),
    expires_at: new Date(now.getTime() + CODE_TTL_MS).toISOString(),
  });
  if (error) throw new Error("code insert failed");
  await sendCodeToOwner(owner.ownerId, owner.storeId, code);
  return { sent: true, expiresInSeconds: CODE_TTL_MS / 1000 };
}

async function confirm(username: string, code: string, now: Date) {
  const key = "owner-web:" + username.toLowerCase();
  if (await attemptBlocked(key)) throw new HttpError(429, "محاولات كثيرة. حاول بعد قليل.");
  const owner = await findOwner(username);
  if (!owner) throw new HttpError(401, GENERIC_FAILURE);

  const { data: row } = await db.from("owner_verification_codes")
    .select("id,code_hash,attempts")
    .eq("owner_source_user_id", owner.ownerId)
    .eq("purpose", PURPOSE)
    .is("used_at", null)
    .gt("expires_at", now.toISOString())
    .order("expires_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (!row) throw new HttpError(400, "لا يوجد رمز صالح. اطلب رمزاً جديداً.");
  if (row.attempts >= MAX_CODE_ATTEMPTS) throw new HttpError(429, "تجاوزت عدد المحاولات. اطلب رمزاً جديداً.");
  await db.from("owner_verification_codes").update({ attempts: row.attempts + 1 }).eq("id", row.id);

  if (!safeEqualText(codeDigest(code, owner.ownerId, owner.storeId), row.code_hash)) {
    await db.rpc("cloud_record_login_failure", { p_key: key });
    throw new HttpError(400, "الرمز غير صحيح.");
  }
  await db.from("owner_verification_codes").update({ used_at: now.toISOString() }).eq("id", row.id);
  await db.rpc("cloud_clear_login_failures", { p_key: key });

  const token = randomBytes(32).toString("hex");
  const expiresAt = new Date(now.getTime() + WEB_SESSION_TTL_MS).toISOString();
  const { error } = await db.from("owner_web_sessions").insert({
    token_hash: sha256(token),
    owner_source_user_id: owner.ownerId,
    store_id: owner.storeId,
    expires_at: expiresAt,
  });
  if (error) throw new Error("session insert failed");
  return { token, expiresAt };
}

async function logout(token: string, now: Date) {
  if (token.length < 32 || token.length > 256) return { ok: true };
  await db.from("owner_web_sessions").update({ revoked_at: now.toISOString() })
    .eq("token_hash", sha256(token)).is("revoked_at", null);
  return { ok: true };
}

// ---- HTTP entry ----

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json(405, { ok: false, error: "Method not allowed" });
  if (!supabaseUrl || !serviceKey) return json(503, { ok: false, error: "Supabase backend is not configured." });

  const rawBody = await req.text();
  if (rawBody.length > 2000) return json(413, { ok: false, error: "Request too large." });

  let body: Record<string, unknown>;
  try { body = JSON.parse(rawBody); }
  catch { return json(400, { ok: false, error: "Invalid JSON." }); }

  const username = String(body.username || "").trim().slice(0, 120);
  const now = new Date();

  try {
    const action = String(body.action || "");
    if (action === "logout") {
      return json(200, { ok: true, data: await logout(String(body.token || ""), now) });
    }
    if (!username) return json(400, { ok: false, error: "اسم المستخدم مطلوب." });
    if (action === "login") {
      const password = String(body.password || "");
      if (!password || password.length > 200) return json(400, { ok: false, error: GENERIC_FAILURE });
      return json(200, { ok: true, data: await login(username, password, now) });
    }
    if (action === "confirm") {
      const code = String(body.code || "");
      if (!/^\d{6}$/.test(code)) return json(400, { ok: false, error: "رمز التحقق غير صالح." });
      return json(200, { ok: true, data: await confirm(username, code, now) });
    }
    return json(400, { ok: false, error: "طلب غير معروف." });
  } catch (error) {
    if (error instanceof HttpError) return json(error.statusCode, { ok: false, error: error.message });
    console.error("[owner-web] failure:", error instanceof Error ? error.message : String(error));
    return json(500, { ok: false, error: "حدث خطأ غير متوقع." });
  }
});
