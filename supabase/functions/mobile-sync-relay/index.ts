import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const syncSecret = Deno.env.get("BAZAAR_CLOUD_SYNC_SECRET") ?? "";
const relayUrl = supabaseUrl.replace(/\/+$/, "") + "/functions/v1/mobile-sync-relay";
const DUMMY_PASSWORD_HASH = "scrypt:00000000000000000000000000000000:" + "00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000";
const db = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
const corsHeaders = { "Access-Control-Allow-Origin": "https://appassets.androidplatform.net", "Access-Control-Allow-Headers": "content-type, authorization, x-bazaar-timestamp, x-bazaar-signature", "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Vary": "Origin" };
function json(status: number, body: Record<string, unknown>) { return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json", "Cache-Control": "no-store" } }); }
function digest(value: string) { return createHash("sha256").update(value, "utf8").digest("hex"); }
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
function verifyPassword(password: string, encoded: string) { const m = /^scrypt:([0-9a-f]{32}):([0-9a-f]{128})$/i.exec(encoded || ""); if (!m) return false; return safeEqualHex(scryptSync(password, m[1], 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }).toString("hex"), m[2]); }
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
  const username = String(body.username || "").trim().slice(0, 80);
  const password = normalizePasswordDigits(String(body.password || ""));
  const deviceId = String(body.deviceId || "").trim().slice(0, 120);
  if (!username || !/^\d{4,15}$/.test(password)) return json(401, { ok: false, error: "اسم المستخدم أو كلمة المرور غير صحيحة." });
  if (!/^[A-Za-z0-9_.:-]{8,120}$/.test(deviceId)) return json(400, { ok: false, error: "معرّف الجهاز غير صالح." });
  const keys = ["u:" + username.toLowerCase(), "ip:" + requestIp(req)];
  if (await attemptBlocked(keys[0]) || await attemptBlocked(keys[1])) return json(429, { ok: false, error: "محاولات تسجيل الدخول كثيرة. حاول بعد قليل." });
  const { data: account, error } = await db.from("cloud_accounts").select("source_user_id,username,display_name,password_hash,active,roles,permissions").eq("username", username).maybeSingle();
  if (error) return json(503, { ok: false, error: "خدمة الدخول غير متاحة حالياً." });
  const passwordMatches = verifyPassword(password, account?.password_hash || DUMMY_PASSWORD_HASH);
  if (!account || !account.active || !passwordMatches) {
    console.warn("[mobile-login] rejected", {
      accountFound: Boolean(account),
      accountActive: Boolean(account?.active),
      hashFormatValid: /^scrypt:[0-9a-f]{32}:[0-9a-f]{128}$/i.test(account?.password_hash || ""),
      passwordMatches,
      scryptRuntimeSelfTest: verifyPassword("bazaar-scrypt-compatibility-check", "scrypt:00112233445566778899aabbccddeeff:0e86178dc64b8a6adebae4f90386bbcc6e8284bdc0baa0c67cc0a64eef29ff3ddd26f6b6029cbc8e3229006ad4537564f1fa84bf65ed044e640dac00c0a9c9ee"),
      scryptRuntimeTestActual: scryptSync("bazaar-scrypt-compatibility-check", "00112233445566778899aabbccddeeff", 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }).toString("hex"),
      passwordLengthValid: /^\d{4,15}$/.test(password),
      passwordCodePointClasses: Array.from(password).map(ch => { const cp = ch.codePointAt(0) || 0; return cp >= 48 && cp <= 57 ? "ascii-digit" : cp >= 0x0660 && cp <= 0x0669 ? "arabic-digit" : cp >= 0x06F0 && cp <= 0x06F9 ? "persian-digit" : "other"; })
    });
    await recordFailure(keys);
    return json(401, { ok: false, error: "اسم المستخدم أو كلمة المرور غير صحيحة." });
  }
  await clearFailures(keys);
  const { data: store, error: storeError } = await db.from("cloud_store_config").select("store_id").eq("singleton", true).single();
  if (storeError || !store?.store_id) return json(503, { ok: false, error: "هوية المتجر السحابية غير جاهزة." });
  const accessToken = makeToken(), refreshToken = makeToken();
  const expiresAt = new Date(Date.now() + 900000).toISOString();
  const refreshExpiresAt = new Date(Date.now() + 2592000000).toISOString();
  const { error: insertError } = await db.from("cloud_sessions").insert({
    source_user_id: account.source_user_id, store_id: store.store_id, device_id: deviceId,
    access_token_hash: digest(accessToken), refresh_token_hash: digest(refreshToken),
    expires_at: expiresAt, refresh_expires_at: refreshExpiresAt
  });
  if (insertError) return json(503, { ok: false, error: "تعذر إنشاء جلسة الدخول." });
  return json(200, { ok: true, data: {
    token: accessToken, accessToken, refreshToken, expiresAt, relayUrl, storeId: store.store_id, deviceId,
    user: { id: account.source_user_id, name: account.display_name, username: account.username },
    roles: account.roles || [], permissions: account.permissions || []
  }});
}
async function refresh(body: Record<string, unknown>) {
  const token = String(body.refreshToken || "");
  if (token.length < 30 || token.length > 256) return json(401, { ok: false, error: "الجلسة غير صالحة." });
  const { data: session } = await db.from("cloud_sessions").select("id,source_user_id,store_id,device_id")
    .eq("refresh_token_hash", digest(token)).is("revoked_at", null)
    .gt("refresh_expires_at", new Date().toISOString()).maybeSingle();
  if (!session || String(body.storeId || "") !== String(session.store_id) ||
      String(body.deviceId || "") !== String(session.device_id)) return json(401, { ok: false, error: "الجلسة غير صالحة." });
  const { data: account } = await db.from("cloud_accounts").select("source_user_id,username,display_name,active,roles,permissions")
    .eq("source_user_id", session.source_user_id).maybeSingle();
  if (!account?.active) {
    await db.from("cloud_sessions").update({ revoked_at: new Date().toISOString() }).eq("id", session.id);
    return json(401, { ok: false, error: "الحساب غير نشط." });
  }
  const accessToken = makeToken(), nextRefresh = makeToken();
  const expiresAt = new Date(Date.now() + 900000).toISOString();
  const refreshExpiresAt = new Date(Date.now() + 2592000000).toISOString();
  const { error } = await db.from("cloud_sessions").update({
    access_token_hash: digest(accessToken), refresh_token_hash: digest(nextRefresh),
    expires_at: expiresAt, refresh_expires_at: refreshExpiresAt, last_seen_at: new Date().toISOString()
  }).eq("id", session.id);
  if (error) return json(503, { ok: false, error: "تعذر تجديد الجلسة." });
  return json(200, { ok: true, data: {
    token: accessToken, accessToken, refreshToken: nextRefresh, expiresAt, relayUrl,
    storeId: session.store_id, deviceId: session.device_id,
    user: { id: account.source_user_id, name: account.display_name, username: account.username },
    roles: account.roles || [], permissions: account.permissions || []
  }});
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
  if (!accounts.length) return json(400, { ok: false, error: "مزامنة الحسابات فارغة؛ لن يتم تعديل الحسابات السحابية." });
  if (accounts.length > 2000) return json(413, { ok: false, error: "حجم مزامنة الحسابات أكبر من الحد المسموح." });
  for (const item of accounts) {
    const a = item as Record<string, unknown>;
    const username = String(a.username || "");
    if (!/^[0-9a-f-]{36}$/i.test(String(a.source_user_id || "")) || !username.trim() || username.length > 80 ||
        /[\u0000-\u001f]/.test(username) || !/^scrypt:[0-9a-f]{32}:[0-9a-f]{128}$/i.test(String(a.password_hash || "")) ||
        typeof a.active !== "boolean" || !Array.isArray(a.roles) || !Array.isArray(a.permissions)) {
      return json(400, { ok: false, error: "بيانات حساب غير صالحة." });
    }
  }
  const { data: store, error: storeError } = await db.from("cloud_store_config").select("store_id").eq("singleton", true).single();
  if (storeError || !store?.store_id) return json(503, { ok: false, error: "هوية المتجر السحابية غير جاهزة." });
  if (accounts.length) {
    const ids = accounts.map((a: Record<string, unknown>) => String(a.source_user_id));
    const { data: allExisting } = await db.from("cloud_accounts").select("source_user_id");
    const { data: previous } = await db.from("cloud_accounts").select("source_user_id,password_hash,active,roles,permissions").in("source_user_id", ids);
    const oldById = new Map((previous || []).map((row: Record<string, unknown>) => [String(row.source_user_id), row]));
    const revokeIds: string[] = [];
    const rows = accounts.map((a: Record<string, unknown>) => {
      const old = oldById.get(String(a.source_user_id)) as Record<string, unknown> | undefined;
      if (old && (old.password_hash !== a.password_hash || old.active !== a.active ||
          JSON.stringify(old.roles || []) !== JSON.stringify(a.roles || []) ||
          JSON.stringify(old.permissions || []) !== JSON.stringify(a.permissions || []))) revokeIds.push(String(a.source_user_id));
      return {
        source_user_id: a.source_user_id, username: a.username,
        display_name: String(a.display_name || a.username).slice(0, 160),
        password_hash: a.password_hash, active: a.active, roles: a.roles, permissions: a.permissions,
        source_updated_at: a.source_updated_at || new Date().toISOString(), synced_at: new Date().toISOString()
      };
    });
    const { error } = await db.from("cloud_accounts").upsert(rows, { onConflict: "source_user_id" });
    if (error) return json(503, { ok: false, error: "تعذر حفظ حسابات Windows في السحابة." });
    const incoming = new Set(ids);
    const removedIds = (allExisting || []).map((row: Record<string, unknown>) => String(row.source_user_id)).filter((id: string) => !incoming.has(id));
    const revoke = [...new Set([...revokeIds, ...removedIds])];
    if (removedIds.length) await db.from("cloud_accounts").update({ active: false, synced_at: new Date().toISOString() }).in("source_user_id", removedIds);
    if (revoke.length) await db.from("cloud_sessions").update({ revoked_at: new Date().toISOString() })
      .in("source_user_id", revoke).is("revoked_at", null);
  }
  return json(200, { ok: true, data: { synced: accounts.length, storeId: store.store_id } });
}

async function authenticatedSession(req: Request) {
  const h = req.headers.get("authorization") || "", token = h.startsWith("Bearer ") ? h.slice(7).trim() : "";
  if (!token) return null;
  const { data: session } = await db.from("cloud_sessions").select("id,source_user_id,store_id,device_id")
    .eq("access_token_hash", digest(token)).is("revoked_at", null).gt("expires_at", new Date().toISOString()).maybeSingle();
  if (!session) return null;
  const { data: account } = await db.from("cloud_accounts").select("active,permissions,username,display_name")
    .eq("source_user_id", session.source_user_id).maybeSingle();
  if (!account?.active) return null;
  return { ...session, accountId: session.source_user_id, permissions: account.permissions || [], username: account.username, displayName: account.display_name };
}
async function appendEvent(body: Record<string, unknown>, req: Request) {
  const session = await authenticatedSession(req);
  if (!session) return json(401, { ok: false, error: "الجلسة غير صالحة." });
  const event = (body.event && typeof body.event === "object" ? body.event : {}) as Record<string, unknown>;
  if (String(event.store_id || "") !== String(session.store_id) || String(event.device_id || "") !== String(session.device_id) ||
      !String(event.operation_id || "") || !String(event.entity_type || "") || !String(event.event_type || "") ||
      !event.payload || typeof event.payload !== "object" || Array.isArray(event.payload)) return json(400, { ok: false, error: "غلاف عملية المزامنة غير صالح." });
  const type = String(event.event_type), entityType = String(event.entity_type);
  const requiredByEntity: Record<string, string> = {
    product: "products.create", customer: "customers.create", sale: "sales.create",
    customer_payment: "customers.payment", return: "sales.return"
  };
  const allowedTypes: Record<string, string[]> = {
    product: ["product.created", "product.updated"], customer: ["customer.created", "customer.updated"], sale: ["sale.created"],
    customer_payment: ["customer_payment.created"], return: ["return.created"]
  };
  const required = type === "product.updated" ? "products.update"
    : type === "customer.updated" ? "customers.update" : (requiredByEntity[entityType] || "");
  if (!required || !(allowedTypes[entityType] || []).includes(type)) return json(400, { ok: false, error: "نوع عملية الهاتف غير مدعوم." });
  if (!(session.permissions as string[]).includes(required)) return json(403, { ok: false, error: "لا تملك صلاحية مزامنة هذا النوع من العمليات." });
  const payload = event.payload as Record<string, unknown>;
  const entityId = String(event.entity_id || "");
  let validPayload = false;
  if (entityType === "product") {
    const product = (payload.product && typeof payload.product === "object" ? payload.product : {}) as Record<string, unknown>;
    validPayload = String(product.id || "") === entityId && Boolean(String(product.name || "").trim()) &&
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
  const { data: events, error } = await db.from("sync_events").select("*").eq("store_id", session.store_id)
    .gt("sequence", after).order("sequence", { ascending: true }).limit(limit);
  if (error) return json(503, { ok: false, error: "تعذر قراءة أحداث المزامنة." });
  let nextCursor = after;
  if (events?.length) nextCursor = Number(events[events.length - 1].sequence);
  else {
    const { data: sequence } = await db.from("sync_store_sequences").select("last_sequence").eq("store_id", session.store_id).maybeSingle();
    nextCursor = Math.max(after, Number(sequence?.last_sequence || 0));
  }
  const permissionByEntity: Record<string, string> = {
    product: "products.view", customer: "customers.view", sale: "sales.view",
    customer_payment: "customers.view", return: "sales.view"
  };
  const visible = (events || []).filter((event: Record<string, unknown>) => {
    const required = permissionByEntity[String(event.entity_type || "")];
    return Boolean(required && (session.permissions as string[]).includes(required));
  });
  return json(200, { ok: true, events: visible, nextCursor });
}


async function beginSnapshot(req: Request, rawBody: string) {
  if (!await verifyWindowsSignature(req, rawBody)) return json(401, { ok: false, error: "توقيع مزامنة Windows غير صالح." });
  const { data: store, error: storeError } = await db.from("cloud_store_config").select("store_id").eq("singleton", true).single();
  if (storeError || !store?.store_id) return json(503, { ok: false, error: "هوية المتجر السحابية غير جاهزة." });
  const { data, error } = await db.rpc("begin_mobile_bootstrap", { p_store_id: store.store_id });
  if (error) return json(409, { ok: false, error: "تعذر بدء حاجز النسخة السحابية." });
  const row = Array.isArray(data) ? data[0] : data;
  return json(200, { ok: true, data: { bootstrapToken: row.bootstrap_token, startSequence: Number(row.start_sequence), storeId: store.store_id } });
}
async function completeSnapshot(body: Record<string, unknown>, req: Request, rawBody: string) {
  if (!await verifyWindowsSignature(req, rawBody)) return json(401, { ok: false, error: "توقيع مزامنة Windows غير صالح." });
  const token = String(body.bootstrapToken || ""), storeId = String(body.storeId || "");
  const snapshot = body.snapshot && typeof body.snapshot === "object" ? body.snapshot as Record<string, unknown> : null;
  if (!token || !/^[0-9a-f-]{36}$/i.test(storeId) || !snapshot ||
      !["products","customers","sales","expenses","returns","customerPayments","inventoryMovements"].every(k => Array.isArray(snapshot[k]))) {
    return json(400, { ok: false, error: "محتوى النسخة السحابية غير مكتمل." });
  }
  const { data: store } = await db.from("cloud_store_config").select("store_id").eq("singleton", true).single();
  if (String(store?.store_id || "") !== storeId) return json(403, { ok: false, error: "معرّف المتجر غير مطابق." });
  const { data: barrier } = await db.from("sync_store_bootstrap_barriers").select("active_token,started_sequence,expires_at")
    .eq("store_id", storeId).maybeSingle();
  if (!barrier || barrier.active_token !== token || new Date(barrier.expires_at).getTime() <= Date.now()) return json(409, { ok: false, error: "حاجز النسخة السحابية غير صالح أو انتهت صلاحيته." });
  const { data: oldSnapshot } = await db.from("cloud_store_snapshots").select("snapshot_version").eq("store_id", storeId).maybeSingle();
  const version = Number(oldSnapshot?.snapshot_version || 0) + 1;
  const createdAt = new Date().toISOString();
  const provisional = { ...snapshot, relaySnapshot: { version: 1, complete: false, storeId, sequence: Number(barrier.started_sequence || 0), createdAt } };
  const { error: saveError } = await db.from("cloud_store_snapshots").upsert({
    store_id: storeId, payload: provisional, snapshot_version: version, updated_at: createdAt
  }, { onConflict: "store_id" });
  if (saveError) return json(503, { ok: false, error: "تعذر حفظ النسخة السحابية." });
  const { data: completed, error: completeError } = await db.rpc("complete_mobile_bootstrap", {
    p_store_id: storeId, p_bootstrap_token: token
  });
  if (completeError) {
    await db.rpc("abort_mobile_bootstrap", { p_store_id: storeId, p_bootstrap_token: token });
    return json(409, { ok: false, error: "تعذر إكمال حاجز النسخة السحابية." });
  }
  const done = Array.isArray(completed) ? completed[0] : completed;
  const relaySequence = Number(done?.relay_sequence ?? barrier.started_sequence ?? 0);
  const finalPayload = { ...snapshot, relaySnapshot: { version: 1, complete: true, storeId, sequence: relaySequence, createdAt: done?.completed_at || createdAt } };
  const { error: finalError } = await db.from("cloud_store_snapshots").update({
    payload: finalPayload, snapshot_version: version, updated_at: new Date().toISOString()
  }).eq("store_id", storeId);
  if (finalError) return json(503, { ok: false, error: "تم إنهاء الحاجز لكن تعذر تثبيت علامة اكتمال النسخة." });
  return json(200, { ok: true, data: { storeId, relaySequence, snapshotVersion: version } });
}
async function abortSnapshot(body: Record<string, unknown>, req: Request, rawBody: string) {
  if (!await verifyWindowsSignature(req, rawBody)) return json(401, { ok: false, error: "توقيع مزامنة Windows غير صالح." });
  const storeId = String(body.storeId || ""), token = String(body.bootstrapToken || "");
  const { data, error } = await db.rpc("abort_mobile_bootstrap", { p_store_id: storeId, p_bootstrap_token: token });
  if (error) return json(503, { ok: false, error: "تعذر إلغاء حاجز النسخة." });
  return json(200, { ok: true, data: { aborted: Boolean(data) } });
}
async function cloudBootstrap(req: Request) {
  const requestUrl = new URL(req.url);
  const incrementalRequest = Boolean(requestUrl.searchParams.get('since'));
  const session = await authenticatedSession(req);
  if (!session) return json(401, { ok: false, error: "الجلسة غير صالحة." });
  const { data: stored, error } = await db.from("cloud_store_snapshots").select("payload,updated_at")
    .eq("store_id", session.store_id).maybeSingle();
  if (error || !stored?.payload || stored.payload?.relaySnapshot?.complete !== true) return json(503, { ok: false, error: "لم تكتمل مزامنة بيانات المتجر السحابية بعد." });
  const permissions = session.permissions as string[];
  const can = (permission: string) => permissions.includes(permission);
  const snapshot = stored.payload as Record<string, unknown>;
  const data = {
    ...snapshot,
    products: can("products.view") ? snapshot.products : [],
    customers: can("customers.view") ? snapshot.customers : [],
    sales: can("sales.view") ? snapshot.sales : [],
    debtors: can("reports.view") ? snapshot.debtors : [],
    expenses: can("expenses.view") ? snapshot.expenses : [],
    returns: can("sales.view") ? snapshot.returns : [],
    customerPayments: can("customers.view") ? snapshot.customerPayments : [],
    inventoryMovements: can("products.view") ? snapshot.inventoryMovements : [],
    favorites: Array.isArray(snapshot.favoriteProducts) ? snapshot.favoriteProducts.filter((row: Record<string, unknown>) => String(row.user_id) === String(session.accountId)).map((row: Record<string, unknown>) => row.product) : [],
    fullSyncRequired: incrementalRequest,
    settings: (can("settings.view") || can("settings.manage")) ? snapshot.settings : {},
    user: { id: session.accountId, username: session.username, name: session.displayName },
    permissions,
    serverTime: new Date().toISOString()
  };
  return json(200, { ok: true, data });
}


async function pullWindowsEvents(body: Record<string, unknown>, req: Request, rawBody: string) {
  if (!await verifyWindowsSignature(req, rawBody)) return json(401, { ok: false, error: "توقيع مزامنة Windows غير صالح." });
  const { data: state } = await db.from("cloud_sync_state").select("last_applied_sequence").eq("singleton", true).single();
  const after = Math.max(0, Number(body.after ?? state?.last_applied_sequence ?? 0));
  const limit = Math.min(200, Math.max(1, Number(body.limit || 100)));
  if (!Number.isSafeInteger(after) || !Number.isSafeInteger(limit)) return json(400, { ok: false, error: "مؤشر Windows غير صالح." });
  const { data: store } = await db.from("cloud_store_config").select("store_id").eq("singleton", true).single();
  const through = body.throughSequence == null ? null : Number(body.throughSequence);
  if (through != null && (!Number.isSafeInteger(through) || through < after)) return json(400, { ok: false, error: "حد المزامنة غير صالح." });
  let eventQuery = db.from("sync_events").select("*").eq("store_id", store.store_id).gt("sequence", after);
  if (through != null) eventQuery = eventQuery.lte("sequence", through);
  const { data: events, error } = await eventQuery.order("sequence", { ascending: true }).limit(limit);
  if (error) return json(503, { ok: false, error: "تعذر قراءة أحداث Windows." });
  return json(200, { ok: true, data: { after, events: events || [], nextCursor: events?.length ? Number(events[events.length - 1].sequence) : after } });
}
async function ackWindowsEvents(body: Record<string, unknown>, req: Request, rawBody: string) {
  if (!await verifyWindowsSignature(req, rawBody)) return json(401, { ok: false, error: "توقيع مزامنة Windows غير صالح." });
  const sequence = Number(body.sequence);
  if (!Number.isSafeInteger(sequence) || sequence < 0) return json(400, { ok: false, error: "مؤشر Windows غير صالح." });
  const { data: store } = await db.from("cloud_store_config").select("store_id").eq("singleton", true).single();
  const { data: high } = await db.from("sync_store_sequences").select("last_sequence").eq("store_id", store.store_id).maybeSingle();
  if (sequence > Number(high?.last_sequence || 0)) return json(409, { ok: false, error: "لا يمكن تأكيد أحداث لم تُسجل." });
  const { data: current } = await db.from("cloud_sync_state").select("last_applied_sequence").eq("singleton", true).single();
  const next = Math.max(sequence, Number(current?.last_applied_sequence || 0));
  const { error } = await db.from("cloud_sync_state").upsert({ singleton: true, last_applied_sequence: next, updated_at: new Date().toISOString() }, { onConflict: "singleton" });
  if (error) return json(503, { ok: false, error: "تعذر حفظ مؤشر Windows." });
  return json(200, { ok: true, data: { lastAppliedSequence: next } });
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  const requestUrl = new URL(req.url);
  if (req.method === "GET" && requestUrl.pathname.endsWith("/api/health")) return json(200, { ok: true, service: "bazaar-cloud", data: { service: "bazaar-cloud", database: "supabase" } });
  if (req.method === "GET" && requestUrl.pathname.endsWith("/api/mobile/bootstrap")) return await cloudBootstrap(req);
  if (req.method !== "POST") return json(405, { ok: false, error: "Method not allowed" });
  if (!supabaseUrl || !serviceKey) return json(503, { ok: false, error: "Cloud backend is not configured." });
  const raw = await req.text();
  if (raw.length > 8000000) return json(413, { ok: false, error: "Request too large." });
  let body: Record<string, unknown>;
  try { body = JSON.parse(raw); } catch { return json(400, { ok: false, error: "Invalid JSON." }); }
  const action = String(body.action || "");
  if (action === "sync_accounts") return await syncAccounts(body, req, raw);
  if (action === "begin_snapshot") return await beginSnapshot(req, raw);
  if (action === "complete_snapshot") return await completeSnapshot(body, req, raw);
  if (action === "abort_snapshot") return await abortSnapshot(body, req, raw);
  if (action === "pull_windows_events") return await pullWindowsEvents(body, req, raw);
  if (action === "ack_windows_events") return await ackWindowsEvents(body, req, raw);
  if (action === "append") return await appendEvent(body, req);
  if (action === "pull") return await pullEvents(body, req);
  if (action === "login") return await login(body, req);
  if (action === "refresh") return await refresh(body);
  if (action === "me") return await me(req);
  if (action === "logout") return await logout(req);
  return json(400, { ok: false, error: "Unknown action." });
});
