import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { createHash, randomBytes, randomInt, scryptSync, timingSafeEqual } from "node:crypto";

// Platform control panel: one separate login for the panel, controls every store and account.
// Login: panel username + password, then a 6-digit code sent to the owner's phone.
// Setup: the first panel login is created from the page, with the store owner's current login and a phone code.
// Operations (enable, disable, reset password, revoke device) need a code sent to the owner's phone each time.

const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const serviceAccountJson = Deno.env.get("PAYZINA_FIREBASE_SERVICE_ACCOUNT_JSON") ?? Deno.env.get("FIREBASE_SERVICE_ACCOUNT_JSON") ?? "";
const db = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });

const CODE_TTL_MS = 5 * 60 * 1000;
const CONSUME_WINDOW_MS = 10 * 60 * 1000;
const MAX_CODE_ATTEMPTS = 5;
const MAX_CODE_REQUESTS = 5;
const CODE_REQUEST_WINDOW_MS = 15 * 60 * 1000;
const SESSION_TTL_MS = 30 * 60 * 1000;
const OPERATIONS = ["reset_password", "disable_user", "enable_user", "revoke_device"];
const GENERIC_FAILURE = "بيانات الدخول غير صحيحة.";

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

function hashPassword(password: string) {
  const salt = randomBytes(16).toString("hex");
  return `scrypt:${salt}:${scryptSync(password, salt, 64).toString("hex")}`;
}

function verifyPassword(password: string, encoded: string) {
  const m = /^scrypt:([0-9a-f]{32}):([0-9a-f]{128})$/i.exec(encoded || "");
  if (!m) return false;
  return safeEqualText(scryptSync(password, m[1], 64).toString("hex"), m[2]);
}

function generateTemporaryPin(length = 8) {
  let out = "";
  while (out.length < length) out += String(randomInt(0, 10));
  return out;
}

// The code is bound to: who receives it, the purpose, and the target (store and account/device).
function codeDigest(code: string, ownerId: string, purpose: string, target: string) {
  return sha256(`${ownerId}|${purpose}|${target}|${code}`);
}

function bearer(req: Request) {
  const authorization = req.headers.get("authorization") || "";
  const token = authorization.startsWith("Bearer ") ? authorization.slice(7).trim() : "";
  return token.length >= 32 && token.length <= 256 ? token : "";
}

async function attemptBlocked(key: string) {
  const { data } = await db.from("cloud_login_attempts").select("blocked_until").eq("username_key", key).maybeSingle();
  return Boolean(data?.blocked_until && new Date(data.blocked_until).getTime() > Date.now());
}

async function recordFailure(key: string) {
  await db.rpc("cloud_record_login_failure", { p_key: key });
}

// ---- who gets the codes: the store owner's phones ----

async function findStoreOwner(username: string) {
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

// ---- FCM ----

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

async function sendCode(ownerId: string, storeId: string, code: string, purpose: string) {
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
          notification: { title: "رمز تأكيد لوحة التحكم", body: "الرمز: " + code },
          data: { type: "owner_code", action: purpose },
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

// Creates a code row and sends it. Limits requests per owner.
async function issueCode(ownerId: string, storeId: string, purpose: string, target: string, now: Date) {
  const since = new Date(now.getTime() - CODE_REQUEST_WINDOW_MS).toISOString();
  const { count } = await db.from("owner_verification_codes")
    .select("id", { count: "exact", head: true })
    .eq("owner_source_user_id", ownerId)
    .gt("created_at", since);
  if ((count ?? 0) >= MAX_CODE_REQUESTS) throw new HttpError(429, "طلبات كثيرة. حاول بعد قليل.");

  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  const { error } = await db.from("owner_verification_codes").insert({
    owner_source_user_id: ownerId,
    purpose,
    code_hash: codeDigest(code, ownerId, purpose, target),
    expires_at: new Date(now.getTime() + CODE_TTL_MS).toISOString(),
  });
  if (error) throw new Error("code insert failed");
  await sendCode(ownerId, storeId, code, purpose);
}

// Checks the newest open code for a purpose. A wrong code counts toward the limit.
async function checkCode(ownerId: string, purpose: string, target: string, code: string, now: Date) {
  const { data: row } = await db.from("owner_verification_codes")
    .select("id,code_hash,attempts")
    .eq("owner_source_user_id", ownerId)
    .eq("purpose", purpose)
    .is("used_at", null)
    .gt("expires_at", now.toISOString())
    .order("expires_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (!row) throw new HttpError(400, "لا يوجد رمز صالح. اطلب رمزاً جديداً.");
  if (row.attempts >= MAX_CODE_ATTEMPTS) throw new HttpError(429, "تجاوزت عدد المحاولات. اطلب رمزاً جديداً.");
  await db.from("owner_verification_codes").update({ attempts: row.attempts + 1 }).eq("id", row.id);
  if (!safeEqualText(codeDigest(code, ownerId, purpose, target), row.code_hash)) {
    throw new HttpError(400, "الرمز غير صحيح.");
  }
  await db.from("owner_verification_codes").update({ used_at: now.toISOString() }).eq("id", row.id);
  return row.id as string;
}

// ---- sessions ----

async function newSession(operatorId: string, now: Date) {
  const token = randomBytes(32).toString("hex");
  const expiresAt = new Date(now.getTime() + SESSION_TTL_MS).toISOString();
  const { error } = await db.from("platform_web_sessions").insert({
    token_hash: sha256(token),
    operator_id: operatorId,
    expires_at: expiresAt,
  });
  if (error) throw new Error("session insert failed");
  return { token, expiresAt };
}

async function operatorFromToken(token: string, now: Date) {
  if (!token) return null;
  const { data: session } = await db.from("platform_web_sessions")
    .select("operator_id,expires_at,revoked_at")
    .eq("token_hash", sha256(token))
    .maybeSingle();
  if (!session || session.revoked_at || new Date(session.expires_at).getTime() <= now.getTime()) return null;
  const { data: operator } = await db.from("platform_operators")
    .select("id,owner_source_user_id,owner_store_id,active")
    .eq("id", session.operator_id)
    .maybeSingle();
  return operator?.active ? operator : null;
}

// ---- setup and login ----

async function setupBegin(ownerUsername: string, ownerPassword: string, now: Date) {
  const { count } = await db.from("platform_operators").select("id", { count: "exact", head: true });
  if ((count ?? 0) > 0) throw new HttpError(409, "حساب اللوحة موجود بالفعل. سجّل الدخول.");
  const key = "platform-setup:" + ownerUsername.toLowerCase();
  if (await attemptBlocked(key)) throw new HttpError(429, "محاولات كثيرة. حاول بعد قليل.");
  const owner = await findStoreOwner(ownerUsername);
  if (!owner || !verifyPassword(ownerPassword, owner.passwordHash)) {
    await recordFailure(key);
    throw new HttpError(401, GENERIC_FAILURE);
  }
  await issueCode(owner.ownerId, owner.storeId, "platform_setup", "setup", now);
  return { sent: true, expiresInSeconds: CODE_TTL_MS / 1000 };
}

async function setupFinish(ownerUsername: string, code: string, newUsername: string, newPassword: string, now: Date) {
  const { count } = await db.from("platform_operators").select("id", { count: "exact", head: true });
  if ((count ?? 0) > 0) throw new HttpError(409, "حساب اللوحة موجود بالفعل. سجّل الدخول.");
  const key = "platform-setup:" + ownerUsername.toLowerCase();
  if (await attemptBlocked(key)) throw new HttpError(429, "محاولات كثيرة. حاول بعد قليل.");
  const owner = await findStoreOwner(ownerUsername);
  if (!owner) throw new HttpError(401, GENERIC_FAILURE);

  const username = newUsername.trim();
  if (!/^[A-Za-z0-9_.-]{3,40}$/.test(username)) throw new HttpError(400, "اسم المستخدم يجب أن يكون من 3 إلى 40 حرفاً (أحرف لاتينية أو أرقام أو _ . -).");
  if (newPassword.length < 10 || newPassword.length > 200 || !/[A-Za-z]/.test(newPassword) || !/\d/.test(newPassword)) {
    throw new HttpError(400, "كلمة المرور يجب أن تكون 10 أحرف على الأقل، وتحتوي على حرف ورقم.");
  }

  try {
    await checkCode(owner.ownerId, "platform_setup", "setup", code, now);
  } catch (e) {
    if (e instanceof HttpError && e.statusCode === 400) await recordFailure(key);
    throw e;
  }

  const { error } = await db.from("platform_operators").insert({
    username,
    password_hash: hashPassword(newPassword),
    owner_source_user_id: owner.ownerId,
    owner_store_id: owner.storeId,
  });
  if (error) throw new HttpError(409, "اسم المستخدم مستعمل. اختر اسماً آخر.");
  const { data: operator } = await db.from("platform_operators").select("id").eq("username", username).maybeSingle();
  return await newSession(String(operator?.id), now);
}

async function login(username: string, password: string, now: Date) {
  const key = "platform:" + username.toLowerCase();
  if (await attemptBlocked(key)) throw new HttpError(429, "محاولات كثيرة. حاول بعد قليل.");
  const { data: operator } = await db.from("platform_operators")
    .select("id,password_hash,owner_source_user_id,owner_store_id,active,username")
    .eq("username", username)
    .maybeSingle();
  if (!operator || !operator.active || !verifyPassword(password, operator.password_hash)) {
    await recordFailure(key);
    throw new HttpError(401, GENERIC_FAILURE);
  }
  await issueCode(String(operator.owner_source_user_id), String(operator.owner_store_id), "platform_login", "login", now);
  return { sent: true, expiresInSeconds: CODE_TTL_MS / 1000 };
}

async function confirmLogin(username: string, code: string, now: Date) {
  const key = "platform:" + username.toLowerCase();
  if (await attemptBlocked(key)) throw new HttpError(429, "محاولات كثيرة. حاول بعد قليل.");
  const { data: operator } = await db.from("platform_operators")
    .select("id,owner_source_user_id,active")
    .eq("username", username)
    .maybeSingle();
  if (!operator || !operator.active) throw new HttpError(401, GENERIC_FAILURE);
  try {
    await checkCode(String(operator.owner_source_user_id), "platform_login", "login", code, now);
  } catch (e) {
    if (e instanceof HttpError && e.statusCode === 400) await recordFailure(key);
    throw e;
  }
  return await newSession(String(operator.id), now);
}

// ---- panel data ----

async function listAll() {
  const [s, a, d, l] = await Promise.all([
    db.from("cloud_stores").select("store_id,display_name,installation_id,status,owner_source_user_id").limit(200),
    db.from("cloud_accounts").select("store_id,source_user_id,username,display_name,active,roles").limit(2000),
    db.from("cloud_devices").select("store_id,device_id,source_user_id,platform,app_version,status,last_seen_at").limit(2000),
    db.from("owner_audit_log").select("store_id,action,target_id,created_at").order("created_at", { ascending: false }).limit(100),
  ]);
  if (s.error || a.error || d.error || l.error) throw new Error("panel query failed");
  return { stores: s.data ?? [], accounts: a.data ?? [], devices: d.data ?? [], audit: l.data ?? [] };
}

// ---- operations on any store ----

async function requestOperation(operator: { owner_source_user_id: string; owner_store_id: string }, operation: string, storeId: string, targetId: string, now: Date) {
  await assertTarget(operation, storeId, targetId);
  await issueCode(String(operator.owner_source_user_id), String(operator.owner_store_id), operation, `${storeId}:${targetId}`, now);
  return { sent: true, expiresInSeconds: CODE_TTL_MS / 1000 };
}

async function assertTarget(operation: string, storeId: string, targetId: string) {
  if (operation === "revoke_device") {
    const { data } = await db.from("cloud_devices").select("device_id").eq("store_id", storeId).eq("device_id", targetId).maybeSingle();
    if (!data) throw new HttpError(404, "الجهاز غير موجود.");
  } else {
    const { data } = await db.from("cloud_accounts").select("source_user_id").eq("store_id", storeId).eq("source_user_id", targetId).maybeSingle();
    if (!data) throw new HttpError(404, "المستخدم غير موجود.");
  }
}

async function executeOperation(operator: { id: string; owner_source_user_id: string; owner_store_id: string }, operation: string, storeId: string, targetId: string, code: string, now: Date) {
  const target = `${storeId}:${targetId}`;
  // The code is checked for this exact operation and target, and used once.
  const usedId = await checkCode(String(operator.owner_source_user_id), operation, target, code, now);
  await db.from("owner_verification_codes").update({ consumed_at: now.toISOString() }).eq("id", usedId);

  await assertTarget(operation, storeId, targetId);
  const result: Record<string, unknown> = {};
  if (operation === "reset_password") {
    const temporary = generateTemporaryPin(8);
    await db.from("cloud_accounts").update({ password_hash: hashPassword(temporary) })
      .eq("store_id", storeId).eq("source_user_id", targetId);
    await revokeUserSessions(storeId, targetId);
    result.temporaryPassword = temporary; // shown once in the page, never stored in plain text
  } else if (operation === "disable_user" || operation === "enable_user") {
    const active = operation === "enable_user";
    await db.from("cloud_accounts").update({ active }).eq("store_id", storeId).eq("source_user_id", targetId);
    if (!active) await revokeUserSessions(storeId, targetId);
  } else if (operation === "revoke_device") {
    await db.from("cloud_devices").update({ status: "revoked", decided_at: now.toISOString(), decided_by: String(operator.owner_source_user_id) })
      .eq("store_id", storeId).eq("device_id", targetId);
    await db.from("cloud_sessions").update({ revoked_at: now.toISOString() })
      .eq("store_id", storeId).eq("device_id", targetId).is("revoked_at", null);
    await db.from("cloud_mobile_push_tokens").update({ active: false, updated_at: now.toISOString() })
      .eq("store_id", storeId).eq("device_id", targetId);
  }

  await db.from("owner_audit_log").insert({
    owner_source_user_id: String(operator.owner_source_user_id),
    action: operation,
    store_id: storeId,
    target_id: targetId,
    created_at: now.toISOString(),
  });
  return { ok: true, ...result };
}

async function revokeUserSessions(storeId: string, userId: string) {
  await db.from("cloud_sessions").update({ revoked_at: new Date().toISOString() })
    .eq("store_id", storeId).eq("source_user_id", userId).is("revoked_at", null);
}

// ---- HTTP ----

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json(405, { ok: false, error: "Method not allowed" });
  if (!supabaseUrl || !serviceKey) return json(503, { ok: false, error: "Supabase backend is not configured." });

  const rawBody = await req.text();
  if (rawBody.length > 8000) return json(413, { ok: false, error: "Request too large." });

  let body: Record<string, unknown>;
  try { body = JSON.parse(rawBody); }
  catch { return json(400, { ok: false, error: "Invalid JSON." }); }

  const now = new Date();
  const action = String(body.action || "");
  const token = bearer(req);

  try {
    if (action === "state") {
      const { count } = await db.from("platform_operators").select("id", { count: "exact", head: true });
      return json(200, { ok: true, data: { setupDone: (count ?? 0) > 0 } });
    }
    if (action === "setup_begin") {
      return json(200, { ok: true, data: await setupBegin(String(body.ownerUsername || "").trim().slice(0, 120), String(body.ownerPassword || ""), now) });
    }
    if (action === "setup_finish") {
      return json(200, { ok: true, data: await setupFinish(
        String(body.ownerUsername || "").trim().slice(0, 120), String(body.code || ""),
        String(body.newUsername || "").slice(0, 60), String(body.newPassword || ""), now) });
    }
    if (action === "login") {
      return json(200, { ok: true, data: await login(String(body.username || "").trim().slice(0, 120), String(body.password || "").slice(0, 200), now) });
    }
    if (action === "confirm") {
      const code = String(body.code || "");
      if (!/^\d{6}$/.test(code)) return json(400, { ok: false, error: "رمز التحقق غير صالح." });
      return json(200, { ok: true, data: await confirmLogin(String(body.username || "").trim().slice(0, 120), code, now) });
    }
    if (action === "logout") {
      if (token) await db.from("platform_web_sessions").update({ revoked_at: now.toISOString() }).eq("token_hash", sha256(token)).is("revoked_at", null);
      return json(200, { ok: true, data: { ok: true } });
    }

    // Everything below needs a valid panel session.
    const operator = await operatorFromToken(token, now);
    if (!operator) return json(401, { ok: false, error: "انتهت الجلسة. سجّل الدخول من جديد." });

    if (action === "list") {
      return json(200, { ok: true, data: await listAll() });
    }
    const operation = String(body.operation || "");
    if (!OPERATIONS.includes(operation)) return json(400, { ok: false, error: "إجراء غير معروف." });
    const storeId = String(body.storeId || "");
    const targetId = String(body.targetId || "").trim().slice(0, 200);
    if (!/^[0-9a-f-]{36}$/i.test(storeId) || !targetId) return json(400, { ok: false, error: "الهدف غير صالح." });

    if (action === "request") {
      return json(200, { ok: true, data: await requestOperation(operator, operation, storeId, targetId, now) });
    }
    if (action === "execute") {
      const code = String(body.code || "");
      if (!/^\d{6}$/.test(code)) return json(400, { ok: false, error: "رمز التحقق غير صالح." });
      return json(200, { ok: true, data: await executeOperation(operator, operation, storeId, targetId, code, now) });
    }
    return json(400, { ok: false, error: "طلب غير معروف." });
  } catch (error) {
    if (error instanceof HttpError) return json(error.statusCode, { ok: false, error: error.message });
    console.error("[platform-control] failure:", error instanceof Error ? error.message : String(error));
    return json(500, { ok: false, error: "حدث خطأ غير متوقع." });
  }
});
