import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const syncSecret = Deno.env.get("BAZAAR_CLOUD_SYNC_SECRET") ?? "";
const db = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
const corsHeaders = { "Access-Control-Allow-Origin": "https://appassets.androidplatform.net", "Access-Control-Allow-Headers": "content-type, authorization, x-bazaar-timestamp, x-bazaar-signature", "Access-Control-Allow-Methods": "POST, OPTIONS", "Vary": "Origin" };
function json(status: number, body: Record<string, unknown>) { return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json", "Cache-Control": "no-store" } }); }
function digest(value: string) { return createHash("sha256").update(value, "utf8").digest("hex"); }
function safeEqualHex(a: string, b: string) { if (!/^[0-9a-f]{64}$/i.test(a) || !/^[0-9a-f]{64}$/i.test(b)) return false; return timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex")); }
function verifyPassword(password: string, encoded: string) { const m = /^scrypt:([0-9a-f]{32}):([0-9a-f]{128})$/i.exec(encoded || ""); if (!m) return false; return safeEqualHex(scryptSync(password, m[1], 64).toString("hex"), m[2]); }
function makeToken() { return randomBytes(32).toString("base64url"); }
async function verifyWindowsSignature(req: Request, rawBody: string) {
  if (!syncSecret) return false;
  const timestamp = req.headers.get("x-bazaar-timestamp") || "", signature = req.headers.get("x-bazaar-signature") || "";
  if (!/^\d{10}$/.test(timestamp) || Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false;
  return safeEqualHex(createHmac("sha256", syncSecret).update(timestamp + "." + rawBody, "utf8").digest("hex"), signature);
}
async function attemptBlocked(key: string) { const { data } = await db.from("cloud_login_attempts").select("blocked_until").eq("username_key", key).maybeSingle(); return Boolean(data?.blocked_until && new Date(data.blocked_until).getTime() > Date.now()); }
async function recordFailure(keys: string[]) { for (const key of keys) await db.rpc("cloud_record_login_failure", { p_key: key }); }
async function clearFailures(keys: string[]) { for (const key of keys) await db.rpc("cloud_clear_login_failures", { p_key: key }); }
function requestIp(req: Request) { const forwarded = req.headers.get("x-forwarded-for") || ""; return (req.headers.get("cf-connecting-ip") || req.headers.get("x-real-ip") || forwarded.split(",").at(-1) || "unknown").trim().slice(0, 80); }
async function login(body: Record<string, unknown>, req: Request) {
  const username = String(body.username || "").trim().slice(0, 80), password = String(body.password || "");
  if (!username || !/^\d{2,6}$/.test(password)) return json(401, { ok: false, error: "اسم المستخدم أو كلمة المرور غير صحيحة." });
  const keys = ["u:" + username.toLowerCase(), "ip:" + requestIp(req)];
  if (await attemptBlocked(keys[0]) || await attemptBlocked(keys[1])) return json(429, { ok: false, error: "محاولات تسجيل الدخول كثيرة. حاول بعد قليل." });
  const { data: account, error } = await db.from("cloud_accounts").select("source_user_id,username,display_name,password_hash,active,roles,permissions").eq("username", username).maybeSingle();
  if (error) return json(503, { ok: false, error: "خدمة الدخول غير متاحة حالياً." });
  if (!account || !account.active || !verifyPassword(password, account.password_hash)) { await recordFailure(keys); return json(401, { ok: false, error: "اسم المستخدم أو كلمة المرور غير صحيحة." }); }
  await clearFailures(keys);
  const accessToken = makeToken(), refreshToken = makeToken(), expiresAt = new Date(Date.now() + 900000).toISOString(), refreshExpiresAt = new Date(Date.now() + 2592000000).toISOString();
  const { error: insertError } = await db.from("cloud_sessions").insert({ source_user_id: account.source_user_id, access_token_hash: digest(accessToken), refresh_token_hash: digest(refreshToken), expires_at: expiresAt, refresh_expires_at: refreshExpiresAt });
  if (insertError) return json(503, { ok: false, error: "تعذر إنشاء جلسة الدخول." });
  const { data: store } = await db.from("cloud_store_config").select("store_id").eq("singleton", true).single();
  return json(200, { ok: true, data: { accessToken, refreshToken, expiresAt, user: { id: account.source_user_id, name: account.display_name, username: account.username }, roles: account.roles || [], permissions: account.permissions || [], storeId: store?.store_id || null } });
}
async function refresh(body: Record<string, unknown>) {
  const token = String(body.refreshToken || "");
  if (token.length < 30 || token.length > 256) return json(401, { ok: false, error: "الجلسة غير صالحة." });
  const { data: session } = await db.from("cloud_sessions").select("id,source_user_id").eq("refresh_token_hash", digest(token)).is("revoked_at", null).gt("refresh_expires_at", new Date().toISOString()).maybeSingle();
  if (!session) return json(401, { ok: false, error: "الجلسة غير صالحة." });
  const { data: account } = await db.from("cloud_accounts").select("source_user_id,username,display_name,active,roles,permissions").eq("source_user_id", session.source_user_id).maybeSingle();
  if (!account?.active) { await db.from("cloud_sessions").update({ revoked_at: new Date().toISOString() }).eq("id", session.id); return json(401, { ok: false, error: "الحساب غير نشط." }); }
  const accessToken = makeToken(), nextRefresh = makeToken(), expiresAt = new Date(Date.now() + 900000).toISOString(), refreshExpiresAt = new Date(Date.now() + 2592000000).toISOString();
  const { error } = await db.from("cloud_sessions").update({ access_token_hash: digest(accessToken), refresh_token_hash: digest(nextRefresh), expires_at: expiresAt, refresh_expires_at: refreshExpiresAt, last_seen_at: new Date().toISOString() }).eq("id", session.id);
  if (error) return json(503, { ok: false, error: "تعذر تجديد الجلسة." });
  return json(200, { ok: true, data: { accessToken, refreshToken: nextRefresh, expiresAt, user: { id: account.source_user_id, name: account.display_name, username: account.username }, roles: account.roles || [], permissions: account.permissions || [] } });
}
async function me(req: Request) {
  const h = req.headers.get("authorization") || "", token = h.startsWith("Bearer ") ? h.slice(7).trim() : "";
  if (!token) return json(401, { ok: false, error: "يجب تسجيل الدخول." });
  const { data: session } = await db.from("cloud_sessions").select("id,source_user_id").eq("access_token_hash", digest(token)).is("revoked_at", null).gt("expires_at", new Date().toISOString()).maybeSingle();
  if (!session) return json(401, { ok: false, error: "الجلسة غير صالحة." });
  const { data: account } = await db.from("cloud_accounts").select("source_user_id,username,display_name,active,roles,permissions").eq("source_user_id", session.source_user_id).maybeSingle();
  if (!account?.active) return json(401, { ok: false, error: "الحساب غير نشط." });
  await db.from("cloud_sessions").update({ last_seen_at: new Date().toISOString() }).eq("id", session.id);
  return json(200, { ok: true, data: { user: { id: account.source_user_id, name: account.display_name, username: account.username }, roles: account.roles || [], permissions: account.permissions || [] } });
}
async function logout(req: Request) {
  const h = req.headers.get("authorization") || "", token = h.startsWith("Bearer ") ? h.slice(7).trim() : "";
  if (token) await db.from("cloud_sessions").update({ revoked_at: new Date().toISOString() }).eq("access_token_hash", digest(token)).is("revoked_at", null);
  return json(200, { ok: true });
}
async function syncAccounts(body: Record<string, unknown>, req: Request, rawBody: string) {
  if (!await verifyWindowsSignature(req, rawBody)) return json(401, { ok: false, error: "توقيع مزامنة Windows غير صالح." });
  const accounts = Array.isArray(body.accounts) ? body.accounts : [];
  if (accounts.length > 2000) return json(413, { ok: false, error: "حجم مزامنة الحسابات أكبر من الحد المسموح." });
  for (const item of accounts) {
    const a = item as Record<string, unknown>;
    if (!/^[0-9a-f-]{36}$/i.test(String(a.source_user_id || "")) || !/^[A-Za-z0-9_.-]{1,80}$/.test(String(a.username || "")) || !/^scrypt:[0-9a-f]{32}:[0-9a-f]{128}$/i.test(String(a.password_hash || "")) || typeof a.active !== "boolean" || !Array.isArray(a.roles) || !Array.isArray(a.permissions)) return json(400, { ok: false, error: "بيانات حساب غير صالحة." });
  }
  const { data: store, error: storeError } = await db.from("cloud_store_config").select("store_id").eq("singleton", true).single();
  if (storeError || !store?.store_id) return json(503, { ok: false, error: "هوية المتجر السحابية غير جاهزة." });
  if (accounts.length) {
    const rows = accounts.map((a: Record<string, unknown>) => ({ source_user_id: a.source_user_id, username: a.username, display_name: String(a.display_name || a.username).slice(0,160), password_hash: a.password_hash, active: a.active, roles: a.roles, permissions: a.permissions, source_updated_at: a.source_updated_at || new Date().toISOString(), synced_at: new Date().toISOString() }));
    const { error } = await db.from("cloud_accounts").upsert(rows, { onConflict: "source_user_id" });
    if (error) return json(503, { ok: false, error: "تعذر حفظ حسابات Windows في السحابة." });
  }
  return json(200, { ok: true, data: { synced: accounts.length, storeId: store.store_id } });
}
Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json(405, { ok: false, error: "Method not allowed" });
  if (!supabaseUrl || !serviceKey) return json(503, { ok: false, error: "Cloud backend is not configured." });
  const raw = await req.text();
  if (raw.length > 1000000) return json(413, { ok: false, error: "Request too large." });
  let body: Record<string, unknown>;
  try { body = JSON.parse(raw); } catch { return json(400, { ok: false, error: "Invalid JSON." }); }
  const action = String(body.action || "");
  if (action === "sync_accounts") return await syncAccounts(body, req, raw);
  if (action === "login") return await login(body, req);
  if (action === "refresh") return await refresh(body);
  if (action === "me") return await me(req);
  if (action === "logout") return await logout(req);
  return json(400, { ok: false, error: "Unknown action." });
});
