import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { createHash, randomBytes, randomInt, scryptSync, timingSafeEqual } from "node:crypto";

// Owner control panel. Every request needs a valid cloud session of the store owner,
// and the owner's password. Changes also need a 6-digit code sent to the owner's phone.
// Logic mirrors server/owner-control-service.mjs; keep the two in sync.

const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const serviceAccountJson = Deno.env.get("PAYZINA_FIREBASE_SERVICE_ACCOUNT_JSON") ?? Deno.env.get("FIREBASE_SERVICE_ACCOUNT_JSON") ?? "";
const db = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });

const CODE_TTL_MS = 5 * 60 * 1000;
const CONSUME_WINDOW_MS = 10 * 60 * 1000;
const MAX_CODE_ATTEMPTS = 5;
const MAX_CODE_REQUESTS = 5;
const CODE_REQUEST_WINDOW_MS = 15 * 60 * 1000;
const ACTIONS = ["reset_password", "disable_user", "enable_user", "revoke_device"];

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type, authorization",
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
  const derived = scryptSync(password, salt, 64).toString("hex");
  return `scrypt:${salt}:${derived}`;
}

function verifyPassword(password: string, encoded: string) {
  const m = /^scrypt:([0-9a-f]{32}):([0-9a-f]{128})$/i.exec(encoded || "");
  if (!m) return false;
  const actual = scryptSync(password, m[1], 64).toString("hex");
  return safeEqualText(actual, m[2]);
}

function generateTemporaryPin(length = 8) {
  let out = "";
  while (out.length < length) out += String(randomInt(0, 10));
  return out;
}

function digestCode(code: string, ownerId: string, action: string, targetId: string) {
  return sha256(`${ownerId}|${action}|${targetId}|${code}`);
}

// ---- session and owner checks ----

async function authenticatedSession(req: Request) {
  const authorization = req.headers.get("authorization") || "";
  const token = authorization.startsWith("Bearer ") ? authorization.slice(7).trim() : "";
  if (token.length < 32 || token.length > 256) return null;

  const { data: session } = await db.from("cloud_sessions")
    .select("id,source_user_id,store_id,device_id")
    .eq("access_token_hash", sha256(token))
    .is("revoked_at", null)
    .gt("expires_at", new Date().toISOString())
    .maybeSingle();
  if (!session || !session.store_id || !session.device_id) return null;

  const { data: device } = await db.from("cloud_devices")
    .select("source_user_id,status")
    .eq("store_id", session.store_id)
    .eq("device_id", session.device_id)
    .maybeSingle();
  if (device?.status !== "approved" || String(device.source_user_id) !== String(session.source_user_id)) return null;
  return session;
}

// Web session from the owner web login (payzina-owner-web). Password was already checked there.
async function webSession(req: Request) {
  const authorization = req.headers.get("authorization") || "";
  const token = authorization.startsWith("Bearer ") ? authorization.slice(7).trim() : "";
  if (token.length < 32 || token.length > 256) return null;
  const { data } = await db.from("owner_web_sessions")
    .select("owner_source_user_id,store_id,expires_at,revoked_at")
    .eq("token_hash", sha256(token))
    .maybeSingle();
  if (!data || data.revoked_at || new Date(data.expires_at).getTime() <= Date.now()) return null;
  return { source_user_id: data.owner_source_user_id, store_id: data.store_id, viaWeb: true };
}

async function ownerContext(ownerId: string, storeId: string) {
  const { data: store } = await db.from("cloud_stores")
    .select("owner_source_user_id,status")
    .eq("store_id", storeId)
    .maybeSingle();
  const isOwner = store?.status === "active" && String(store.owner_source_user_id) === ownerId;
  const { data: account } = await db.from("cloud_accounts")
    .select("active,password_hash")
    .eq("store_id", storeId)
    .eq("source_user_id", ownerId)
    .maybeSingle();
  return { isOwner, active: isOwner && !!account?.active, passwordHash: account?.password_hash || "" };
}

// ---- store adapter used by the logic below ----

const store = {
  async countRecentCodes(ownerId: string, sinceIso: string) {
    const { count } = await db.from("owner_verification_codes")
      .select("id", { count: "exact", head: true })
      .eq("owner_source_user_id", ownerId)
      .gt("created_at", sinceIso);
    return count ?? 0;
  },
  async getOwner(ownerId: string, storeId: string) {
    const ctx = await ownerContext(ownerId, storeId);
    return { ownerSourceUserId: ownerId, active: ctx.active };
  },
  async insertCode(row: Record<string, unknown>) {
    const { error } = await db.from("owner_verification_codes").insert(row);
    if (error) throw new Error("code insert failed");
  },
  async latestOpenCode(ownerId: string, purpose: string, nowIso: string) {
    const { data } = await db.from("owner_verification_codes")
      .select("id,code_hash,attempts,expires_at,owner_source_user_id,purpose,used_at,consumed_at")
      .eq("owner_source_user_id", ownerId)
      .eq("purpose", purpose)
      .is("used_at", null)
      .gt("expires_at", nowIso)
      .order("expires_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    return data;
  },
  async bumpAttempts(id: string, current: number) {
    await db.from("owner_verification_codes").update({ attempts: current + 1 }).eq("id", id);
  },
  async markCodeUsed(id: string, at: string) {
    await db.from("owner_verification_codes").update({ used_at: at }).eq("id", id);
  },
  async getUsedCode(id: string) {
    const { data } = await db.from("owner_verification_codes")
      .select("id,owner_source_user_id,purpose,used_at,consumed_at")
      .eq("id", id)
      .maybeSingle();
    return data;
  },
  async consumeCode(id: string, at: string) {
    const { data, error } = await db.from("owner_verification_codes")
      .update({ consumed_at: at })
      .eq("id", id)
      .is("consumed_at", null)
      .select("id");
    return !error && (data?.length ?? 0) === 1;
  },
  async getAccount(storeId: string, sourceUserId: string) {
    const { data } = await db.from("cloud_accounts")
      .select("source_user_id,active,password_hash")
      .eq("store_id", storeId)
      .eq("source_user_id", sourceUserId)
      .maybeSingle();
    return data;
  },
  async updateAccount(storeId: string, sourceUserId: string, patch: Record<string, unknown>) {
    const { error } = await db.from("cloud_accounts").update(patch)
      .eq("store_id", storeId).eq("source_user_id", sourceUserId);
    if (error) throw new Error("account update failed");
    if ("password_hash" in patch || patch.active === false) {
      // A reset or a disable ends the user's sessions right away.
      await db.from("cloud_sessions").update({ revoked_at: new Date().toISOString() })
        .eq("store_id", storeId).eq("source_user_id", sourceUserId).is("revoked_at", null);
    }
  },
  async getDevice(storeId: string, deviceId: string) {
    const { data } = await db.from("cloud_devices")
      .select("device_id,status,source_user_id")
      .eq("store_id", storeId)
      .eq("device_id", deviceId)
      .maybeSingle();
    return data;
  },
  async updateDevice(storeId: string, deviceId: string, patch: Record<string, unknown>) {
    const { error } = await db.from("cloud_devices").update(patch)
      .eq("store_id", storeId).eq("device_id", deviceId);
    if (error) throw new Error("device update failed");
    await db.from("cloud_sessions").update({ revoked_at: new Date().toISOString() })
      .eq("store_id", storeId).eq("device_id", deviceId).is("revoked_at", null);
    await db.from("cloud_mobile_push_tokens").update({ active: false, updated_at: new Date().toISOString() })
      .eq("store_id", storeId).eq("device_id", deviceId);
  },
  async insertAudit(entry: Record<string, unknown>) {
    const { error } = await db.from("owner_audit_log").insert({
      owner_source_user_id: entry.owner_source_user_id,
      action: entry.action,
      store_id: entry.store_id,
      target_id: entry.target_id,
      created_at: entry.at,
    });
    if (error) throw new Error("audit insert failed");
  },
};

async function attemptBlocked(key: string) {
  const { data } = await db.from("cloud_login_attempts").select("blocked_until").eq("username_key", key).maybeSingle();
  return Boolean(data?.blocked_until && new Date(data.blocked_until).getTime() > Date.now());
}

// ---- FCM delivery of the code to the owner's phone ----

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

const notifier = {
  async sendCode({ ownerId, storeId, code, action }: { ownerId: string; storeId: string; code: string; action: string }) {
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
            notification: { title: "رمز تأكيد لوحة المالك", body: "الرمز: " + code },
            data: { type: "owner_code", action },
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
  },
};

// ---- the four operations, same steps as server/owner-control-service.mjs ----

// The owner cannot disable, reset or revoke his own account or device through the panel.
function assertNotSelf(action: string, ownerId: string, targetId: string) {
  if (action !== "revoke_device" && targetId === ownerId) {
    throw new HttpError(400, "لا يمكن تنفيذ هذا الإجراء على حساب المالك نفسه.");
  }
}

async function requestApproval(ownerId: string, storeId: string, action: string, targetId: string, now: Date) {
  assertNotSelf(action, ownerId, targetId);
  const since = new Date(now.getTime() - CODE_REQUEST_WINDOW_MS).toISOString();
  if ((await store.countRecentCodes(ownerId, since)) >= MAX_CODE_REQUESTS) {
    throw new HttpError(429, "طلبات كثيرة. حاول بعد قليل.");
  }
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  await store.insertCode({
    owner_source_user_id: ownerId,
    purpose: action,
    code_hash: digestCode(code, ownerId, action, targetId),
    expires_at: new Date(now.getTime() + CODE_TTL_MS).toISOString(),
  });
  await notifier.sendCode({ ownerId, storeId, code, action });
  return { sent: true, expiresInSeconds: CODE_TTL_MS / 1000 };
}

async function confirmApproval(ownerId: string, action: string, targetId: string, code: string, now: Date) {
  const row = await store.latestOpenCode(ownerId, action, now.toISOString());
  if (!row) throw new HttpError(400, "لا يوجد رمز صالح. اطلب رمزاً جديداً.");
  if (row.attempts >= MAX_CODE_ATTEMPTS) throw new HttpError(429, "تجاوزت عدد المحاولات. اطلب رمزاً جديداً.");
  await store.bumpAttempts(row.id, row.attempts);
  if (!safeEqualText(digestCode(String(code || ""), ownerId, action, targetId), row.code_hash)) {
    throw new HttpError(400, "الرمز غير صحيح.");
  }
  await store.markCodeUsed(row.id, now.toISOString());
  return row.id as string;
}

async function executeAction(ownerId: string, storeId: string, action: string, targetId: string, verificationId: string, now: Date) {
  assertNotSelf(action, ownerId, targetId);
  const verified = await store.getUsedCode(verificationId);
  if (!verified || verified.owner_source_user_id !== ownerId || verified.purpose !== action ||
      !verified.used_at || verified.consumed_at ||
      now.getTime() - new Date(verified.used_at).getTime() > CONSUME_WINDOW_MS) {
    throw new HttpError(403, "التحقق منتهٍ. أعد طلب الإجراء.");
  }
  if (!await store.consumeCode(verificationId, now.toISOString())) throw new HttpError(409, "تم استخدام التحقق مسبقاً.");

  const result: Record<string, unknown> = {};
  if (action === "reset_password") {
    const account = await store.getAccount(storeId, targetId);
    if (!account) throw new HttpError(404, "المستخدم غير موجود.");
    const temporary = generateTemporaryPin(8);
    await store.updateAccount(storeId, targetId, { password_hash: hashPassword(temporary) });
    result.temporaryPassword = temporary; // shown once in the panel, never stored in plain text
  } else if (action === "disable_user" || action === "enable_user") {
    const account = await store.getAccount(storeId, targetId);
    if (!account) throw new HttpError(404, "المستخدم غير موجود.");
    await store.updateAccount(storeId, targetId, { active: action === "enable_user" });
  } else if (action === "revoke_device") {
    const device = await store.getDevice(storeId, targetId);
    if (!device) throw new HttpError(404, "الجهاز غير موجود.");
    await store.updateDevice(storeId, targetId, { status: "revoked", decided_at: now.toISOString(), decided_by: ownerId });
  }

  await store.insertAudit({
    owner_source_user_id: ownerId, action, store_id: storeId, target_id: targetId, at: now.toISOString(),
  });
  return { ok: true, ...result };
}

async function listPanel(storeId: string) {
  const [a, d, l, c] = await Promise.all([
    db.from("cloud_accounts").select("source_user_id,username,display_name,active,roles").eq("store_id", storeId).limit(200),
    db.from("cloud_devices").select("device_id,platform,app_version,status,last_seen_at").eq("store_id", storeId).limit(200),
    db.from("owner_audit_log").select("action,target_id,created_at").eq("store_id", storeId).order("created_at", { ascending: false }).limit(50),
    db.from("cloud_stores").select("display_name,installation_id").eq("store_id", storeId).maybeSingle(),
  ]);
  if (a.error || d.error || l.error || c.error) throw new Error("panel query failed");
  const accounts = a.data, devices = d.data, audit = l.data, cfg = c.data;
  return {
    shopName: cfg?.display_name ?? "",
    installationId: cfg?.installation_id ?? "",
    users: accounts ?? [],
    devices: devices ?? [],
    audit: audit ?? [],
  };
}

// ---- HTTP entry ----

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json(405, { ok: false, error: "Method not allowed" });
  if (!supabaseUrl || !serviceKey) return json(503, { ok: false, error: "Supabase backend is not configured." });

  const rawBody = await req.text();
  if (rawBody.length > 8000) return json(413, { ok: false, error: "Request too large." });

  let body: Record<string, unknown>;
  try { body = JSON.parse(rawBody); }
  catch { return json(400, { ok: false, error: "Invalid JSON." }); }

  try {
    const session = (await authenticatedSession(req)) ?? (await webSession(req));
    if (!session) return json(401, { ok: false, error: "جلسة الدخول غير صالحة." });
    const ownerId = String(session.source_user_id);
    const storeId = String(session.store_id);

    const ctx = await ownerContext(ownerId, storeId);
    if (!ctx.active) return json(403, { ok: false, error: "غير مسموح." });
    const limitKey = "owner:" + ownerId;
    if (await attemptBlocked(limitKey)) return json(429, { ok: false, error: "محاولات كثيرة. حاول بعد قليل." });
    if (!session.viaWeb) {
      const password = String(body.ownerPassword || "");
      if (!password || !verifyPassword(password, ctx.passwordHash)) {
        await db.rpc("cloud_record_login_failure", { p_key: limitKey });
        return json(401, { ok: false, error: "كلمة مرور المالك غير صحيحة." });
      }
      await db.rpc("cloud_clear_login_failures", { p_key: limitKey });
    }

    const now = new Date();
    const action = String(body.action || "");

    if (action === "list") {
      return json(200, { ok: true, data: await listPanel(storeId) });
    }

    const operation = String(body.operation || "");
    if (!ACTIONS.includes(operation)) return json(400, { ok: false, error: "إجراء غير معروف." });
    const targetId = String(body.targetId || "").trim().slice(0, 200);
    if (!targetId) return json(400, { ok: false, error: "الهدف مطلوب." });

    if (action === "request") {
      return json(200, { ok: true, data: await requestApproval(ownerId, storeId, operation, targetId, now) });
    }
    if (action === "execute") {
      const code = String(body.code || "");
      if (!/^\d{6}$/.test(code)) return json(400, { ok: false, error: "رمز التحقق غير صالح." });
      const verificationId = await confirmApproval(ownerId, operation, targetId, code, now);
      return json(200, { ok: true, data: await executeAction(ownerId, storeId, operation, targetId, verificationId, now) });
    }
    return json(400, { ok: false, error: "طلب غير معروف." });
  } catch (error) {
    if (error instanceof HttpError) return json(error.statusCode, { ok: false, error: error.message });
    console.error("[owner-control] failure:", error instanceof Error ? error.message : String(error));
    return json(500, { ok: false, error: "حدث خطأ غير متوقع." });
  }
});
