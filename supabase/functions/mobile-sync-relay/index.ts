import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const syncSecret = Deno.env.get("BAZAAR_CLOUD_SYNC_SECRET") ?? "";
const relayUrl = supabaseUrl.replace(/\/+$/, "") + "/functions/v1/mobile-sync-relay";
const DUMMY_PASSWORD_HASH = "scrypt:00000000000000000000000000000000:" + "00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000";
const db = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
const corsHeaders = { "Access-Control-Allow-Origin": "https://appassets.androidplatform.net", "Access-Control-Allow-Headers": "content-type, authorization, x-bazaar-timestamp, x-bazaar-signature, x-bazaar-installation-signature, x-bazaar-nonce", "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Vary": "Origin" };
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
function hashPassword(password: string) {
  const salt = randomBytes(16).toString("hex");
  const derived = scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }).toString("hex");
  return "scrypt:" + salt + ":" + derived;
}
async function verifyWindowsSignature(req: Request, rawBody: string) {
  const timestamp = req.headers.get("x-bazaar-timestamp") || "";
  if (!/^\d{10}$/.test(timestamp) || Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false;
  let body: Record<string, unknown>;
  try { body = JSON.parse(rawBody); } catch { return false; }
  const installationId = String(body.installationId || "");
  if (!isUuidV4(installationId)) return false;
  const { data: installation, error } = await db.from("cloud_installations")
    .select("installation_hmac_key,status,platform").eq("installation_id", installationId).maybeSingle();
  if (error || (installation && (installation.status !== "active" || installation.platform !== "windows"))) return false;
  const nonce = req.headers.get("x-bazaar-nonce") || "";
  const nonceValid = /^[0-9a-f]{32}$/i.test(nonce);
  const message = timestamp + "." + nonce + "." + rawBody;
  let valid = false;
  if (installation?.installation_hmac_key) {
    if (!nonceValid) return false;
    const signature = req.headers.get("x-bazaar-installation-signature") || "";
    valid = safeEqualHex(createHmac("sha256", String(installation.installation_hmac_key)).update(message, "utf8").digest("hex"), signature);
  } else if (syncSecret && nonceValid) {
    // New clients send a nonce-protected bootstrap signature while an
    // installation is being enrolled. The old header remains for old builds.
    const signature = req.headers.get("x-bazaar-bootstrap-signature") || "";
    valid = safeEqualHex(createHmac("sha256", syncSecret).update(message, "utf8").digest("hex"), signature);
  } else if (syncSecret && !nonce) {
    // Backward compatibility: allow the previous desktop build to keep syncing
    // until it updates. This path is disabled as soon as the installation key
    // has been enrolled.
    const signature = req.headers.get("x-bazaar-signature") || "";
    valid = safeEqualHex(createHmac("sha256", syncSecret).update(timestamp + "." + rawBody, "utf8").digest("hex"), signature);
  }
  if (!valid) return false;
  if (!nonceValid) return true;
  // Persist each nonce atomically. A captured signed request cannot be replayed.
  await db.from("cloud_installation_request_nonces").delete().lt("expires_at", new Date().toISOString());
  const { error: nonceError } = await db.from("cloud_installation_request_nonces").insert({
    installation_id: installationId, nonce, expires_at: new Date(Date.now() + 10 * 60 * 1000).toISOString()
  });
  return !nonceError;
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
  const { data, error } = await db.from("cloud_stores").select("store_id,store_key,display_name,installation_id,owner_source_user_id,status").eq("store_key", key).maybeSingle();
  return { store: error ? null : data, key, error };
}
async function findLegacySingleStore() {
  const { data, error } = await db.from("cloud_stores").select("store_id,store_key,display_name,installation_id,owner_source_user_id,status").eq("status", "active").limit(2);
  if (error || (data || []).length !== 1) return { store: null, key: "", error };
  return { store: data![0], key: data![0].store_key, error: null };
}
async function resolveWindowsStore(body: Record<string, unknown>) {
  const installationId = String(body.installationId || "");
  if (!String(body.storeName || "").trim() && !installationId) {
    const legacy = await findLegacySingleStore();
    return legacy.store;
  }
  const { store, error } = await findStoreByName(body.storeName);
  if (error || !store || store.status !== "active" || !isUuidV4(installationId)) return null;

  // New installations are resolved through the store-scoped registry. The
  // legacy column remains a read-only fallback for pre-registry deployments.
  const { data: installation, error: installationError } = await db
    .from("cloud_installations")
    .select("store_id,installation_id,platform,status")
    .eq("installation_id", installationId)
    .maybeSingle();
  if (installationError) return null;
  if (installation) {
    if (String(installation.store_id) !== String(store.store_id) ||
        installation.platform !== "windows" || installation.status !== "active") return null;
    return store;
  }
  if (String(store.installation_id || "") === installationId) return store;
  return null;
}
async function registerStore(body: Record<string, unknown>, req: Request, rawBody: string) {
  if (!await verifyWindowsSignature(req, rawBody)) return json(401, { ok: false, error: "توقيع مزامنة Windows غير صالح." });
  const displayName = String(body.storeName || "").normalize("NFKC").trim().replace(/\s+/gu, " ");
  const key = normalizeStoreKey(displayName), installationId = String(body.installationId || ""), ownerId = String(body.ownerSourceUserId || "");
  const installationSecret = String(body.installationSecret || "");
  if (installationSecret && !/^[A-Za-z0-9_-]{43}$/.test(installationSecret))
    return json(400, { ok: false, error: "اعتماد تثبيت Windows غير صالح." });
  const installationHmacKey = installationSecret ? digest(installationSecret) : null;
  if (displayName.length < 2 || displayName.length > 160 || !isUuidV4(installationId) ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(ownerId))
    return json(400, { ok: false, error: "بيانات تسجيل المحل غير صالحة." });

  const { data: registeredInstallation, error: installationLookupError } = await db
    .from("cloud_installations").select("installation_id,store_id,platform,status,installation_hmac_key")
    .eq("installation_id", installationId).maybeSingle();
  if (installationLookupError) return json(503, { ok: false, error: "تعذر التحقق من تثبيت Windows." });
  if (registeredInstallation) {
    const { data: registeredStore, error: storeLookupError } = await db.from("cloud_stores")
      .select("store_id,store_key,display_name,owner_source_user_id,status")
      .eq("store_id", registeredInstallation.store_id).maybeSingle();
    if (storeLookupError) return json(503, { ok: false, error: "تعذر التحقق من المتجر المرتبط بالتثبيت." });
    if (!registeredStore || registeredInstallation.platform !== "windows" ||
        registeredInstallation.status !== "active" || registeredStore.status !== "active" ||
        registeredStore.store_key !== key || String(registeredStore.owner_source_user_id || "") !== ownerId)
      return json(409, { ok: false, code: "STORE_IDENTITY_CONFLICT", error: "هذا التثبيت مرتبط بهوية متجر أخرى." });
    if (registeredInstallation.installation_hmac_key &&
        String(registeredInstallation.installation_hmac_key) !== String(installationHmacKey || ""))
      return json(409, { ok: false, code: "INSTALLATION_CREDENTIAL_CONFLICT", error: "اعتماد هذا التثبيت لا يطابق السجل السحابي." });
    if (installationHmacKey && !registeredInstallation.installation_hmac_key) {
      const { error: credentialError } = await db.from("cloud_installations").update({
        last_seen_at: new Date().toISOString(), installation_hmac_key: installationHmacKey
      }).eq("installation_id", installationId).is("installation_hmac_key", null);
      if (credentialError) return json(503, { ok: false, error: "تعذر حفظ اعتماد التثبيت." });
    } else {
      await db.from("cloud_installations").update({ last_seen_at: new Date().toISOString() })
        .eq("installation_id", installationId);
    }
    const { data: enrolled, error: enrolledError } = await db.from("cloud_installations")
      .select("installation_hmac_key").eq("installation_id", installationId).maybeSingle();
    if (enrolledError || (installationHmacKey && String(enrolled?.installation_hmac_key || "") !== installationHmacKey))
      return json(409, { ok: false, code: "INSTALLATION_CREDENTIAL_CONFLICT", error: "تعذر تأكيد اعتماد هذا التثبيت." });
    return json(200, { ok: true, data: { storeId: registeredStore.store_id, storeName: registeredStore.display_name, credentialEnrolled: Boolean(enrolled?.installation_hmac_key) } });
  }

  const { data: existing, error: nameError } = await db.from("cloud_stores")
    .select("store_id,store_key,display_name,installation_id,owner_source_user_id,status")
    .eq("store_key", key).maybeSingle();
  if (nameError) return json(503, { ok: false, error: "تعذر التحقق من اسم المحل." });

  let store = existing;
  const now = new Date().toISOString();
  if (store) {
    if (store.status !== "active" || String(store.owner_source_user_id || "") !== ownerId)
      return json(409, { ok: false, code: "STORE_NAME_CONFLICT", error: "اسم المحل مرتبط بمتجر آخر أو بمالك آخر." });
  } else {
    // Do not silently create a second tenant for an owner who already has an
    // active store under a different name.
    const { data: ownerStores, error: ownerLookupError } = await db.from("cloud_stores")
      .select("store_id,store_key").eq("owner_source_user_id", ownerId).eq("status", "active").limit(2);
    if (ownerLookupError) return json(503, { ok: false, error: "تعذر التحقق من ملكية المتجر الحالي." });
    if ((ownerStores || []).length)
      return json(409, { ok: false, code: "STORE_NAME_CONFLICT", error: "اسم المحل لا يطابق هوية المتجر السحابي المرتبطة بحساب المالك. لم ننشئ متجراً جديداً." });

    const storeId = crypto.randomUUID();
    const { data: inserted, error: insertError } = await db.from("cloud_stores").insert({
      store_id: storeId, store_key: key, display_name: displayName,
      installation_id: installationId, owner_source_user_id: ownerId,
      status: "active", created_at: now, updated_at: now, registered_at: now
    }).select("store_id,store_key,display_name,installation_id,owner_source_user_id,status").single();
    if (insertError || !inserted)
      return json(409, { ok: false, code: "STORE_NAME_CONFLICT", error: "اسم المحل مستخدم بالفعل أو تعذر تسجيله." });
    store = inserted;
    await db.from("cloud_store_sync_state").upsert(
      { store_id: storeId, last_applied_sequence: 0, updated_at: now }, { onConflict: "store_id" }
    );
  }

  // A second Windows installation joins the existing store; it never replaces
  // the original installation_id stored on cloud_stores.
  const { error: bindError } = await db.from("cloud_installations").insert({
    installation_id: installationId, store_id: store.store_id, platform: "windows",
    status: "active", registered_by: ownerId, first_seen_at: now, last_seen_at: now,
    installation_hmac_key: installationHmacKey
  });
  if (bindError) {
    const { data: raced } = await db.from("cloud_installations")
      .select("store_id,platform,status,installation_hmac_key").eq("installation_id", installationId).maybeSingle();
    if (!raced || String(raced.store_id) !== String(store.store_id) ||
        raced.platform !== "windows" || raced.status !== "active" ||
        String(raced.installation_hmac_key || "") !== String(installationHmacKey || ""))
      return json(409, { ok: false, code: "STORE_INSTALLATION_CONFLICT", error: "تعذر ربط هذا التثبيت بالمتجر بأمان." });
  }
  return json(200, { ok: true, data: { storeId: store.store_id, storeName: store.display_name, credentialEnrolled: Boolean(installationHmacKey) } });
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
async function login(body: Record<string, unknown>, req: Request) {
  const username=String(body.username||"").trim().slice(0,80),password=normalizePasswordDigits(String(body.password||"")),deviceId=String(body.deviceId||"").trim().slice(0,120);
  const legacyLogin = !String(body.storeName || "").trim();
  const resolvedStore = legacyLogin ? await findLegacySingleStore() : await findStoreByName(body.storeName);
  const store = resolvedStore.store, storeKey = resolvedStore.key, storeError = resolvedStore.error;
  if(storeError)return json(503,{ok:false,error:"خدمة تحديد المحل غير متاحة حالياً."});
  if(!store||store.status!=="active")return json(404,{ok:false,code:"STORE_NOT_FOUND",error:"لم يتم العثور على محل نشط بهذا الاسم."});
  if(!username||!/^\d{4,15}$/.test(password))return json(401,{ok:false,error:"اسم المستخدم أو كلمة المرور غير صحيحة."});
  if(!isUuidV4(deviceId))return json(400,{ok:false,error:"معرّف تثبيت الهاتف غير صالح."});
  const keys=["s:"+storeKey+":u:"+username.toLowerCase(),"s:"+storeKey+":ip:"+requestIp(req)];
  if(await attemptBlocked(keys[0])||await attemptBlocked(keys[1]))return json(429,{ok:false,error:"محاولات تسجيل الدخول كثيرة. حاول بعد قليل."});
  const {data:deviceAccount,error:deviceAccountError}=await db.from("cloud_installation_accounts")
    .select("source_user_id,store_id,installation_id,username,display_name,password_hash,active,roles,permissions")
    .eq("store_id",store.store_id).eq("installation_id",deviceId).eq("username",username).maybeSingle();
  if(deviceAccountError)return json(503,{ok:false,error:"تعذر التحقق من حساب هذا الهاتف."});
  const {data:bootstrapAccount,error:bootstrapError}=deviceAccount?{data:null,error:null}:await db.from("cloud_accounts")
    .select("source_user_id,store_id,username,display_name,password_hash,active,roles,permissions")
    .eq("store_id",store.store_id).eq("username",username).maybeSingle();
  if(bootstrapError)return json(503,{ok:false,error:"خدمة الدخول غير متاحة حالياً."});
  const account=deviceAccount||bootstrapAccount;
  const matches=verifyPassword(password,account?.password_hash||DUMMY_PASSWORD_HASH);
  if(!account||!account.active||!matches){await recordFailure(keys);return json(401,{ok:false,error:"اسم المستخدم أو كلمة المرور غير صحيحة."});}
  await clearFailures(keys);
  const now=new Date().toISOString();
  // Validate an existing installation binding before mutating device approval state.
  const {data:knownInstallation,error:knownInstallationError}=await db.from("cloud_installations")
    .select("store_id,platform,status").eq("installation_id",deviceId).maybeSingle();
  if(knownInstallationError)return json(503,{ok:false,error:"تعذر التحقق من بصمة الهاتف."});
  if(knownInstallation&&(String(knownInstallation.store_id)!==String(store.store_id)||knownInstallation.platform!=="android"||knownInstallation.status!=="active"))
    return json(403,{ok:false,error:"بصمة الهاتف مرتبطة بمتجر آخر أو تم إيقافها."});
  const {data:device,error:deviceError}=await db.from("cloud_devices").select("source_user_id,status").eq("store_id",store.store_id).eq("device_id",deviceId).maybeSingle();
  if(deviceError)return json(503,{ok:false,error:"تعذر التحقق من حالة الجهاز."});
  let deviceStatus=String(device?.status||"");
  if(!device){
    const {error}=await db.from("cloud_devices").insert({store_id:store.store_id,device_id:deviceId,source_user_id:account.source_user_id,platform:"android",app_version:String(body.appVersion||"").slice(0,40),status:"pending",first_seen_at:now,last_seen_at:now,requested_at:now});
    if(error)return json(503,{ok:false,error:"تعذر تسجيل طلب تفعيل الهاتف."}); deviceStatus="pending";
  }else if(String(device.source_user_id)!==String(account.source_user_id)){
    const {error}=await db.from("cloud_devices").update({source_user_id:account.source_user_id,status:"pending",requested_at:now,decided_at:null,decided_by:null,decision_note:null,app_version:String(body.appVersion||"").slice(0,40),last_seen_at:now}).eq("store_id",store.store_id).eq("device_id",deviceId);
    if(error)return json(503,{ok:false,error:"تعذر تحديث طلب تفعيل الهاتف."});
    deviceStatus="pending";
    const {error:sessionRevokeError}=await db.from("cloud_sessions").update({revoked_at:now}).eq("store_id",store.store_id).eq("device_id",deviceId).is("revoked_at",null);
    const {error:pushDisableError}=await db.from("cloud_mobile_push_tokens").update({active:false,updated_at:now}).eq("store_id",store.store_id).eq("device_id",deviceId);
    if(sessionRevokeError||pushDisableError){
      console.error("[mobile-sync-relay] Device rebind cleanup failed:",sessionRevokeError?.message||"",pushDisableError?.message||"");
      return json(503,{ok:false,error:"تم تعليق اعتماد الجهاز، لكن تعذر إكمال إبطال الجلسات أو رموز الإشعارات. أعد المحاولة."});
    }
  }else await db.from("cloud_devices").update({last_seen_at:now,app_version:String(body.appVersion||"").slice(0,40)}).eq("store_id",store.store_id).eq("device_id",deviceId);
  if(deviceStatus==="pending")return json(403,{ok:false,code:"DEVICE_PENDING",error:"طلب تفعيل الهاتف ينتظر موافقة مالك المحل."});
  if(deviceStatus!=="approved")return json(403,{ok:false,code:"DEVICE_REJECTED",error:"هذا الهاتف غير معتمد من مالك المحل."});
  if(!knownInstallation){
    const {error:registerInstallationError}=await db.from("cloud_installations").insert({
      installation_id:deviceId,store_id:store.store_id,platform:"android",status:"active",
      registered_by:account.source_user_id,first_seen_at:now,last_seen_at:now
    });
    if(registerInstallationError)return json(503,{ok:false,error:"تعذر تسجيل بصمة الهاتف ضمن المتجر."});
  }else{
    await db.from("cloud_installations").update({last_seen_at:now}).eq("installation_id",deviceId);
  }
  const {error:deviceAccountUpsertError}=await db.from("cloud_installation_accounts").upsert({
    store_id:store.store_id,installation_id:deviceId,source_user_id:account.source_user_id,
    username:account.username,display_name:account.display_name,password_hash:account.password_hash,
    active:account.active,roles:account.roles||[],permissions:account.permissions||[],
    source_updated_at:now,synced_at:now
  },{onConflict:"store_id,installation_id,source_user_id",ignoreDuplicates:Boolean(deviceAccount)});
  if(deviceAccountUpsertError)return json(503,{ok:false,error:"تعذر تهيئة حساب هذا الهاتف."});
  const accessToken=makeToken(),refreshToken=makeToken(),expiresAt=new Date(Date.now()+900000).toISOString(),refreshExpiresAt=new Date(Date.now()+2592000000).toISOString();
  const {error:insertError}=await db.from("cloud_sessions").insert({source_user_id:account.source_user_id,store_id:store.store_id,device_id:deviceId,access_token_hash:digest(accessToken),refresh_token_hash:digest(refreshToken),expires_at:expiresAt,refresh_expires_at:refreshExpiresAt});
  if(insertError)return json(503,{ok:false,error:"تعذر إنشاء جلسة الدخول."});
  return json(200,{ok:true,data:{token:accessToken,accessToken,refreshToken,expiresAt,relayUrl,storeId:store.store_id,deviceId,user:{id:account.source_user_id,name:account.display_name,username:account.username},roles:account.roles||[],permissions:account.permissions||[]}});
}
async function refresh(body: Record<string, unknown>) {
  const token=String(body.refreshToken||"");
  if(token.length<30||token.length>256)return json(401,{ok:false,error:"الجلسة غير صالحة."});
  const {data:session}=await db.from("cloud_sessions").select("id,source_user_id,store_id,device_id").eq("refresh_token_hash",digest(token)).is("revoked_at",null).gt("refresh_expires_at",new Date().toISOString()).maybeSingle();
  if(!session||String(body.storeId||"")!==String(session.store_id)||String(body.deviceId||"")!==String(session.device_id))return json(401,{ok:false,error:"الجلسة غير صالحة."});
  const {data:device}=await db.from("cloud_devices").select("source_user_id,status").eq("store_id",session.store_id).eq("device_id",session.device_id).maybeSingle();
  if(device?.status!=="approved"||String(device.source_user_id)!==String(session.source_user_id)){await db.from("cloud_sessions").update({revoked_at:new Date().toISOString()}).eq("id",session.id);return json(403,{ok:false,code:device?.status==="pending"?"DEVICE_PENDING":"DEVICE_REJECTED",error:"الجهاز غير معتمد لهذا الحساب."});}
  const {data:account}=await db.from("cloud_installation_accounts").select("source_user_id,username,display_name,active,roles,permissions")
    .eq("store_id",session.store_id).eq("installation_id",session.device_id).eq("source_user_id",session.source_user_id).maybeSingle();
  if(!account?.active){await db.from("cloud_sessions").update({revoked_at:new Date().toISOString()}).eq("id",session.id);return json(401,{ok:false,error:"حساب هذا التثبيت غير نشط أو غير مهيأ."});}
  const accessToken=makeToken(),nextRefresh=makeToken(),expiresAt=new Date(Date.now()+900000).toISOString(),refreshExpiresAt=new Date(Date.now()+2592000000).toISOString();
  const {error}=await db.from("cloud_sessions").update({access_token_hash:digest(accessToken),refresh_token_hash:digest(nextRefresh),expires_at:expiresAt,refresh_expires_at:refreshExpiresAt,last_seen_at:new Date().toISOString()}).eq("id",session.id);
  if(error)return json(503,{ok:false,error:"تعذر تجديد الجلسة."});
  return json(200,{ok:true,data:{token:accessToken,accessToken,refreshToken:nextRefresh,expiresAt,relayUrl,storeId:session.store_id,deviceId:session.device_id,user:{id:account.source_user_id,name:account.display_name,username:account.username},roles:account.roles||[],permissions:account.permissions||[]}});
}

async function changeDevicePassword(body: Record<string, unknown>, req: Request) {
  const session=await authenticatedSession(req);
  if(!session)return json(401,{ok:false,error:"الجلسة غير صالحة."});
  const password=normalizePasswordDigits(String(body.newPassword||""));
  if(!/^\d{4,15}$/.test(password))return json(400,{ok:false,error:"كلمة المرور يجب أن تتكون من 4 إلى 15 رقماً."});
  const now=new Date().toISOString();
  const {data,error}=await db.from("cloud_installation_accounts").update({
    password_hash:hashPassword(password),source_updated_at:now,synced_at:now
  }).eq("store_id",session.store_id).eq("installation_id",session.device_id)
    .eq("source_user_id",session.source_user_id).eq("active",true)
    .select("source_user_id").maybeSingle();
  if(error)return json(503,{ok:false,error:"تعذر تحديث كلمة مرور هذا الهاتف."});
  if(!data)return json(409,{ok:false,error:"حساب هذا الهاتف غير مهيأ لتغيير كلمة المرور. أعد تسجيل الدخول أولاً."});
  return json(200,{ok:true,data:{changed:true,scope:"installation"}});
}

async function me(req: Request) {
  const session=await authenticatedSession(req);
  if(!session)return json(401,{ok:false,error:"الجلسة أو اعتماد الجهاز غير صالح."});
  await db.from("cloud_sessions").update({last_seen_at:new Date().toISOString()}).eq("id",session.id);
  return json(200,{ok:true,data:{user:{id:session.accountId,name:session.displayName,username:session.username},roles:session.roles||[],permissions:session.permissions||[],storeId:session.store_id}});
}
async function logout(req: Request) {
  const h = req.headers.get("authorization") || "", token = h.startsWith("Bearer ") ? h.slice(7).trim() : "";
  if (token) await db.from("cloud_sessions").update({ revoked_at: new Date().toISOString() }).eq("access_token_hash", digest(token)).is("revoked_at", null);
  return json(200, { ok: true });
}
async function syncAccounts(body: Record<string, unknown>, req: Request, rawBody: string) {
  if(!await verifyWindowsSignature(req,rawBody))return json(401,{ok:false,error:"توقيع مزامنة Windows غير صالح."});
  const accounts=Array.isArray(body.accounts)?body.accounts:[];
  if(!accounts.length)return json(400,{ok:false,error:"مزامنة الحسابات فارغة؛ لن يتم تعديل الحسابات السحابية."});
  if(accounts.length>2000)return json(413,{ok:false,error:"حجم مزامنة الحسابات أكبر من الحد المسموح."});
  for(const item of accounts){const a=item as Record<string,unknown>,username=String(a.username||"");if(!/^[0-9a-f-]{36}$/i.test(String(a.source_user_id||""))||!username.trim()||username.length>80||/[\u0000-\u001f]/.test(username)||!/^scrypt:[0-9a-f]{32}:[0-9a-f]{128}$/i.test(String(a.password_hash||""))||typeof a.active!=="boolean"||!Array.isArray(a.roles)||!Array.isArray(a.permissions))return json(400,{ok:false,error:"بيانات حساب غير صالحة."});}
  const store=await resolveWindowsStore(body);if(!store)return json(403,{ok:false,error:"هوية متجر Windows غير مسجلة أو غير مطابقة."});
  const installationId=String(body.installationId||"");
  if(!isUuidV4(installationId))return json(400,{ok:false,error:"بصمة تثبيت Windows غير صالحة."});
  const {data:installation,error:installationError}=await db.from("cloud_installations")
    .select("installation_id,store_id,platform,status").eq("installation_id",installationId).maybeSingle();
  if(installationError)return json(503,{ok:false,error:"تعذر التحقق من تثبيت Windows."});
  if(!installation||String(installation.store_id)!==String(store.store_id)||installation.platform!=="windows"||installation.status!=="active")
    return json(403,{ok:false,error:"هذا التثبيت غير مسجل ضمن المتجر."});

  const ids=accounts.map((a:Record<string,unknown>)=>String(a.source_user_id));
  const {data:identityCollisions,error:collisionError}=await db.from("cloud_accounts").select("source_user_id,store_id").in("source_user_id",ids);
  if(collisionError)return json(503,{ok:false,error:"تعذر التحقق من هوية حسابات المتجر."});
  if((identityCollisions||[]).some((row:Record<string,unknown>)=>String(row.store_id)!==String(store.store_id)))
    return json(409,{ok:false,error:"تعارض في معرّف حساب محلي بين متجرين. أوقفنا المزامنة لمنع نقل الحساب أو خلط البيانات."});

  const now=new Date().toISOString();
  const {data:previous,error:previousError}=await db.from("cloud_installation_accounts")
    .select("source_user_id,password_hash,active,roles,permissions")
    .eq("store_id",store.store_id).eq("installation_id",installationId);
  if(previousError)return json(503,{ok:false,error:"تعذر مقارنة حسابات هذا التثبيت."});
  const oldById=new Map((previous||[]).map((row:Record<string,unknown>)=>[String(row.source_user_id),row]));
  const rows=accounts.map((a:Record<string,unknown>)=>({
    store_id:store.store_id,installation_id:installationId,source_user_id:a.source_user_id,
    username:a.username,display_name:String(a.display_name||a.username).slice(0,160),
    password_hash:a.password_hash,active:a.active,roles:a.roles,permissions:a.permissions,
    source_updated_at:a.source_updated_at||now,synced_at:now
  }));
  const {error:scopedError}=await db.from("cloud_installation_accounts").upsert(rows,{onConflict:"store_id,installation_id,source_user_id"});
  if(scopedError)return json(503,{ok:false,error:"تعذر حفظ حسابات هذا التثبيت في السحابة."});

  // Keep the original cloud_accounts credential as a one-time Android login
  // bootstrap for older mobile builds. Never overwrite its password or revoke
  // its sessions when another Windows installation syncs its own credentials.
  const bootstrapRows=accounts.map((a:Record<string,unknown>)=>({
    store_id:store.store_id,source_user_id:a.source_user_id,username:a.username,
    display_name:String(a.display_name||a.username).slice(0,160),password_hash:a.password_hash,
    active:a.active,roles:a.roles,permissions:a.permissions,
    source_updated_at:a.source_updated_at||now,synced_at:now
  }));
  const {error:bootstrapError}=await db.from("cloud_accounts").upsert(bootstrapRows,{onConflict:"source_user_id",ignoreDuplicates:true});
  if(bootstrapError)return json(503,{ok:false,error:"تعذر تجهيز حساب الدخول الأولي للهاتف."});

  const incoming=new Set(ids);
  const removedIds=(previous||[]).map((row:Record<string,unknown>)=>String(row.source_user_id)).filter((id:string)=>!incoming.has(id));
  if(removedIds.length){
    const {error}=await db.from("cloud_installation_accounts").update({active:false,synced_at:now})
      .eq("store_id",store.store_id).eq("installation_id",installationId).in("source_user_id",removedIds);
    if(error)return json(503,{ok:false,error:"تعذر تعطيل الحسابات المحذوفة من هذا التثبيت."});
  }
  return json(200,{ok:true,data:{synced:accounts.length,storeId:store.store_id,installationId,scope:"installation"}});
}
async function authenticatedSession(req: Request) {
  const h=req.headers.get("authorization")||"",token=h.startsWith("Bearer ")?h.slice(7).trim():"";if(!token)return null;
  const {data:session}=await db.from("cloud_sessions").select("id,source_user_id,store_id,device_id").eq("access_token_hash",digest(token)).is("revoked_at",null).gt("expires_at",new Date().toISOString()).maybeSingle();if(!session)return null;
  const {data:device}=await db.from("cloud_devices").select("source_user_id,status").eq("store_id",session.store_id).eq("device_id",session.device_id).maybeSingle();if(device?.status!=="approved"||String(device.source_user_id)!==String(session.source_user_id))return null;
  const {data:account}=await db.from("cloud_installation_accounts").select("active,permissions,roles,username,display_name")
    .eq("store_id",session.store_id).eq("installation_id",session.device_id).eq("source_user_id",session.source_user_id).maybeSingle();
  if(!account?.active)return null;
  return{...session,accountId:session.source_user_id,permissions:account.permissions||[],roles:account.roles||[],username:account.username,displayName:account.display_name};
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
    customer_payment: "customers.payment", return: "sales.return", supplier: "expenses.create", supplier_debt: "expenses.create", supplier_payment: "expenses.create"
  };
  const allowedTypes: Record<string, string[]> = {
    product: ["product.created", "product.updated"], customer: ["customer.created", "customer.updated"], sale: ["sale.created"],
    customer_payment: ["customer_payment.created"], return: ["return.created"], supplier: ["supplier.created"], supplier_debt: ["supplier.debt.created"], supplier_payment: ["supplier.payment.created"]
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
  } else if (entityType === "supplier") {
    const supplier = (payload.supplier && typeof payload.supplier === "object" ? payload.supplier : {}) as Record<string, unknown>;
    validPayload = String(supplier.id || "") === entityId && Boolean(String(supplier.name || "").trim());
  } else if (entityType === "supplier_debt" || entityType === "supplier_payment") {
    const row = (entityType === "supplier_debt" ? payload.debt : payload.payment) as Record<string, unknown> | undefined;
    validPayload = String(row?.id || "") === entityId && Boolean(payload.supplierId) &&
      Number.isFinite(Number(row?.amount)) && Number(row?.amount) > 0;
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
  if(!await verifyWindowsSignature(req,rawBody))return json(401,{ok:false,error:"توقيع مزامنة Windows غير صالح."});
  let body:Record<string,unknown>;try{body=JSON.parse(rawBody);}catch{return json(400,{ok:false,error:"بيانات الطلب غير صالحة."});}
  const store=await resolveWindowsStore(body);if(!store)return json(403,{ok:false,error:"هوية متجر Windows غير مسجلة أو غير مطابقة."});
  const {data,error}=await db.rpc("begin_mobile_bootstrap",{p_store_id:store.store_id});if(error)return json(409,{ok:false,error:"تعذر بدء حاجز النسخة السحابية."});
  const row=Array.isArray(data)?data[0]:data;return json(200,{ok:true,data:{bootstrapToken:row.bootstrap_token,startSequence:Number(row.start_sequence),storeId:store.store_id}});
}
function validateSnapshotIntegrity(snapshot: Record<string, unknown>): string | null {
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const rows = (key: string) => Array.isArray(snapshot[key]) ? snapshot[key] as Record<string, unknown>[] : [];
  const ids = (key: string, list: Record<string, unknown>[], idKey = "id") => {
    const result = new Set<string>();
    for (const row of list) {
      const id = String(row[idKey] || "");
      if (!uuid.test(id) || result.has(id)) return null;
      result.add(id);
    }
    return result;
  };
  const categories = ids("categories", rows("categories"));
  const units = ids("units", rows("units"));
  const products = ids("products", rows("products"));
  const customers = ids("customers", rows("customers"));
  const sales = ids("sales", rows("sales"));
  const expenses = ids("expenses", rows("expenses"));
  const payments = ids("payments", rows("payments"));
  const returns = ids("returns", rows("returns"));
  const customerPayments = ids("customerPayments", rows("customerPayments"));
  const inventoryMovements = ids("inventoryMovements", rows("inventoryMovements"));
  const cashSessions = ids("cashSessions", rows("cashSessions"));
  const cashMovements = ids("cashMovements", rows("cashMovements"));
  const suppliers = ids("suppliers", rows("suppliers"));
  const supplierDebts = ids("supplierDebts", rows("supplierDebts"));
  const supplierPayments = ids("supplierPayments", rows("supplierPayments"));
  const saleRevisions = ids("saleRevisions", rows("saleRevisions"));
  const uniqueSets = [categories, units, products, customers, sales, expenses, payments, returns, customerPayments,
    inventoryMovements, cashSessions, cashMovements, suppliers, supplierDebts, supplierPayments, saleRevisions];
  if (uniqueSets.some(set => set === null)) return "توجد معرّفات مفقودة أو مكررة في النسخة.";
  const has = (set: Set<string> | null, value: unknown) => value == null || value === "" || Boolean(set?.has(String(value)));
  const requires = (set: Set<string> | null, value: unknown) => value != null && value !== "" && Boolean(set?.has(String(value)));
  for (const row of rows("products")) {
    if (!has(categories, row.category_id) || !has(units, row.unit_id)) return "مرجع تصنيف أو وحدة غير موجود لسلعة.";
  }
  const saleItems = new Set<string>();
  for (const sale of rows("sales")) {
    if (!has(customers, sale.customer_id)) return "مرجع زبون غير موجود في فاتورة.";
    if (!Array.isArray(sale.items)) return "عناصر فاتورة مفقودة.";
    for (const item of sale.items as Record<string, unknown>[]) {
      const id = String(item.id || "");
      if (!uuid.test(id) || saleItems.has(id) || !has(products, item.product_id))
        return "معرّف أو مرجع عنصر فاتورة غير صالح.";
      saleItems.add(id);
    }
  }
  for (const row of rows("payments")) if (!requires(sales, row.sale_id)) return "مرجع فاتورة غير موجود في تسديد.";
  const barcodeKeys = new Set<string>();
  for (const row of rows("productBarcodes")) {
    const key = String(row.product_id || "") + "|" + String(row.barcode || "");
    if (!requires(products, row.product_id) || !String(row.barcode || "").trim() || barcodeKeys.has(key))
      return "باركود مكرر أو مرتبط بسلعة غير موجودة.";
    barcodeKeys.add(key);
  }
  for (const row of rows("returns")) {
    if (!requires(sales, row.sale_id) || !has(customers, row.customer_id) || !Array.isArray(row.items))
      return "مرجع أو عناصر إرجاع غير صالحة.";
    for (const item of row.items as Record<string, unknown>[]) {
      if (!saleItems.has(String(item.sale_item_id || "")) || !has(products, item.product_id))
        return "مرجع عنصر فاتورة غير موجود في الإرجاع.";
    }
  }
  for (const row of rows("customerPayments")) {
    if (!requires(customers, row.customer_id) || !Array.isArray(row.allocations)) return "مرجع أو توزيعات تسديد زبون غير صالحة.";
    for (const allocation of row.allocations as Record<string, unknown>[]) {
      if (!requires(sales, allocation.sale_id)) return "مرجع فاتورة غير موجود في توزيع تسديد زبون.";
    }
  }
  for (const row of rows("inventoryMovements")) if (!requires(products, row.product_id)) return "مرجع سلعة غير موجود في حركة مخزون.";
  for (const row of rows("cashMovements")) if (!has(cashSessions, row.session_id)) return "مرجع جلسة نقدية غير موجود في حركة صندوق.";
  for (const row of rows("supplierDebts")) if (!requires(suppliers, row.supplier_id)) return "مرجع مورد غير موجود في دين مورد.";
  for (const row of rows("supplierPayments")) if (!requires(suppliers, row.supplier_id)) return "مرجع مورد غير موجود في تسديد مورد.";
  for (const row of rows("saleRevisions")) if (!requires(sales, row.sale_id)) return "مرجع فاتورة غير موجود في سجل تعديل.";
  for (const row of rows("productBarcodes")) if (!has(products, row.product_id)) return "مرجع سلعة غير موجود في باركود.";
  for (const row of rows("favoriteProducts")) {
    const product = row.product && typeof row.product === "object" ? row.product as Record<string, unknown> : {};
    if (!requires(products, product.id)) return "مرجع سلعة غير موجود في المفضلة.";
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
      return json(400, { ok: false, error: `عدد سجلات ${field} لا يطابق قاعدة بيانات Windows.` });
    }
  }
  const expectedSaleItems = Number(recordCounts?.saleItems);
  const actualSaleItems = (snapshot.sales as Record<string, unknown>[]).reduce((total, sale) =>
    total + (Array.isArray(sale.items) ? sale.items.length : 0), 0);
  if (!Number.isSafeInteger(expectedSaleItems) || expectedSaleItems < 0 || expectedSaleItems !== actualSaleItems) {
    return json(400, { ok: false, error: "عدد عناصر الفواتير لا يطابق قاعدة بيانات Windows." });
  }
  const integrityError = validateSnapshotIntegrity(snapshot);
  if (integrityError) return json(400, { ok: false, error: integrityError });
  const store = await resolveWindowsStore(body);
  if (!store || String(store.store_id) !== storeId) return json(403, { ok: false, error: "معرّف المتجر غير مطابق لتثبيت Windows." });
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
  const store = await resolveWindowsStore(body);
  if (!store || String(store.store_id) !== storeId) return json(403, { ok: false, error: "معرّف المتجر غير مطابق لتثبيت Windows." });
  const { data, error } = await db.rpc("abort_mobile_bootstrap", { p_store_id: storeId, p_bootstrap_token: token });
  if (error) return json(503, { ok: false, error: "تعذر إلغاء حاجز النسخة." });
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
  // A client that already holds this snapshot gets a tiny answer; the payload is not read.
  const known = requestUrl.searchParams.get("known");
  if (known) {
    const { data: meta } = await db.from("cloud_store_snapshots")
      .select("updated_at,complete:payload->relaySnapshot->complete")
      .eq("store_id", session.store_id).maybeSingle();
    const row = meta as Record<string, unknown> | null;
    if (row?.complete === true && snapshotKey(row.updated_at, session.accountId, session.permissions as string[]) === known) {
      return json(200, { ok: true, data: { unchanged: true } });
    }
  }
  const { data: stored, error } = await db.from("cloud_store_snapshots").select("payload,updated_at")
    .eq("store_id", session.store_id).maybeSingle();
  if (error || !stored?.payload || stored.payload?.relaySnapshot?.complete !== true) return json(503, { ok: false, error: "لم تكتمل مزامنة بيانات المتجر السحابية بعد." });
  const permissions = session.permissions as string[];
  const can = (permission: string) => permissions.includes(permission);
  const snapshot = stored.payload as Record<string, unknown>;
  // Build an explicit response allowlist. Never spread the stored snapshot here:
  // it contains per-user favoriteProducts rows and may gain other private fields.
  const ownFavorites = can("products.view") && Array.isArray(snapshot.favoriteProducts)
    ? snapshot.favoriteProducts
        .filter((row: Record<string, unknown>) => String(row.user_id) === String(session.accountId))
        .map((row: Record<string, unknown>) => row.product)
    : [];
  const data = {
    serverTime: new Date().toISOString(),
    snapshotKey: snapshotKey(stored.updated_at, session.accountId, permissions),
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
    permissions
  };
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
async function ackWindowsEvents(body: Record<string, unknown>, req: Request, rawBody: string) {
  if(!await verifyWindowsSignature(req,rawBody))return json(401,{ok:false,error:"توقيع مزامنة Windows غير صالح."});
  const store=await resolveWindowsStore(body);if(!store)return json(403,{ok:false,error:"هوية متجر Windows غير مسجلة أو غير مطابقة."});
  const sequence=Number(body.sequence);if(!Number.isSafeInteger(sequence)||sequence<0)return json(400,{ok:false,error:"مؤشر Windows غير صالح."});
  const {data:high}=await db.from("sync_store_sequences").select("last_sequence").eq("store_id",store.store_id).maybeSingle();
  if(sequence>Number(high?.last_sequence||0))return json(409,{ok:false,error:"لا يمكن تأكيد أحداث لم تُسجل."});
  const {data:current}=await db.from("cloud_store_sync_state").select("last_applied_sequence").eq("store_id",store.store_id).maybeSingle();
  const next=Math.max(sequence,Number(current?.last_applied_sequence||0));
  const {error}=await db.from("cloud_store_sync_state").upsert({store_id:store.store_id,last_applied_sequence:next,updated_at:new Date().toISOString()},{onConflict:"store_id"});
  if(error)return json(503,{ok:false,error:"تعذر حفظ مؤشر Windows."});
  return json(200,{ok:true,data:{lastAppliedSequence:next}});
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
  const requestUrl = new URL(req.url);
  if (req.method === "GET" && requestUrl.pathname.endsWith("/api/health")) return json(200, { ok: true, service: "bazaar-cloud", data: { service: "bazaar-cloud", database: "supabase" } });
  if (req.method === "GET" && requestUrl.pathname.endsWith("/api/mobile/bootstrap")) return await cloudBootstrap(req);
  if (req.method === "GET" && requestUrl.pathname.endsWith("/api/suppliers")) return await mobileSuppliers(req);
  const supplierLedgerMatch = requestUrl.pathname.match(/\/api\/suppliers\/([0-9a-f-]{36})\/ledger$/i);
  if (req.method === "GET" && supplierLedgerMatch) return await mobileSupplierLedger(req,supplierLedgerMatch[1]);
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
    return await mobileReport(req, route);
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
  if (action === "complete_snapshot") return await completeSnapshot(body, req, raw);
  if (action === "abort_snapshot") return await abortSnapshot(body, req, raw);
  if (action === "pull_windows_events") return await pullWindowsEvents(body, req, raw);
  if (action === "ack_windows_events") return await ackWindowsEvents(body, req, raw);
  if (action === "append") return await appendEvent(body, req);
  if (action === "pull") return await pullEvents(body, req);
  if (action === "login") return await login(body, req);
  if (action === "refresh") return await refresh(body);
  if (action === "change_device_password") return await changeDevicePassword(body, req);
  if (action === "me") return await me(req);
  if (action === "logout") return await logout(req);
  return json(400, { ok: false, error: "Unknown action." });
});
