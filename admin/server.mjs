import { createServer } from "node:http";
import { createCipheriv, createDecipheriv, createHash, createHmac, publicEncrypt, randomBytes, randomInt, scryptSync, timingSafeEqual, constants } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL(".", import.meta.url));
const PUBLIC = resolve(ROOT, "public");
const COOKIE = "__Host-payzina_admin";
const CHALLENGE_COOKIE = "__Host-payzina_admin_challenge";
const SESSION_SECONDS = 8 * 60 * 60;
const CHALLENGE_SECONDS = 5 * 60;
const attempts = new Map();

function required(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

function safeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && timingSafeEqual(left, right);
}

export function verifyPassword(password, encoded) {
  const [scheme, salt, expected] = String(encoded || "").split(":");
  if (scheme !== "scrypt" || !/^[a-f0-9]{32,128}$/i.test(salt || "") || !/^[a-f0-9]{128}$/i.test(expected || "")) return false;
  const actual = scryptSync(String(password), Buffer.from(salt, "hex"), 64);
  return safeEqual(actual.toString("hex"), expected.toLowerCase());
}

export function createPasswordHash(password) {
  const salt = randomBytes(16);
  const derived = scryptSync(String(password), salt, 64);
  return `scrypt:${salt.toString("hex")}:${derived.toString("hex")}`;
}

function sign(value, secret) {
  return createHmac("sha256", secret).update(value).digest("base64url");
}

function makeSignedToken(username, secret, type, claims = {}, lifetime = SESSION_SECONDS) {
  const payload = Buffer.from(JSON.stringify({
    sub: username, typ: type, exp: Math.floor(Date.now() / 1000) + lifetime,
    nonce: randomBytes(12).toString("hex"), ...claims
  })).toString("base64url");
  return `${payload}.${sign(payload, secret)}`;
}

function makeSession(username, secret, claims = {}) {
  return makeSignedToken(username, secret, "session", claims);
}

function makeChallenge(username, secret) {
  return makeSignedToken(username, secret, "mfa-challenge", {}, CHALLENGE_SECONDS);
}

function readSignedToken(token, secret, username, type) {
  if (!token || typeof token !== "string") return null;
  const [payload, signature, extra] = token.split(".");
  if (!payload || !signature || extra || !safeEqual(sign(payload, secret), signature)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (data.sub !== username || data.typ !== type || !Number.isInteger(data.exp) || data.exp <= Math.floor(Date.now() / 1000)) return null;
    return data;
  } catch {
    return null;
  }
}

function validSession(token, secret, username) {
  return readSignedToken(token, secret, username, "session");
}

function validChallenge(token, secret, username) {
  return readSignedToken(token, secret, username, "mfa-challenge");
}

function parseCookies(header = "") {
  return Object.fromEntries(header.split(";").map(part => part.trim().split(/=(.*)/s)).filter(([key, value]) => key && value !== undefined).map(([key, value]) => [key, decodeURIComponent(value)]));
}

function sendJson(res, status, body, headers = {}) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", ...headers });
  res.end(JSON.stringify(body));
}

async function readJson(req, maxBytes = 4096) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) throw new Error("request_too_large");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
}

function assertSameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return;
  const host = req.headers.host;
  let parsed;
  try { parsed = new URL(origin); } catch { throw new Error("origin_denied"); }
  if (parsed.host !== host || !["https:", "http:"].includes(parsed.protocol)) throw new Error("origin_denied");
}

// Railway's edge sets X-Real-IP. Elsewhere the header is caller-controlled, so
// only the socket address is trusted.
export function clientIp(req, env = process.env) {
  const behindRailway = Boolean(env.RAILWAY_ENVIRONMENT_ID || env.RAILWAY_ENVIRONMENT_NAME || env.RAILWAY_ENVIRONMENT);
  const real = behindRailway ? String(req.headers["x-real-ip"] || "").trim() : "";
  return (real || req.socket?.remoteAddress || "unknown").slice(0, 64);
}

function rateLimit(key, maximum = 8) {
  const now = Date.now();
  if (attempts.size > 1000) for (const [name, entry] of attempts) if (now > entry.reset) attempts.delete(name);
  const current = attempts.get(key) || { count: 0, reset: now + 15 * 60_000 };
  if (now > current.reset) { current.count = 0; current.reset = now + 15 * 60_000; }
  current.count += 1;
  attempts.set(key, current);
  return current.count <= maximum;
}

async function supabaseUpsert(table, row, conflictColumn) {
  const base = required("SUPABASE_URL").replace(/\/+$/, "");
  const url = new URL(`${base}/rest/v1/${table}`);
  url.searchParams.set("on_conflict", conflictColumn);
  const key = required("SUPABASE_SERVICE_ROLE_KEY");
  const response = await fetch(url, {
    method: "POST",
    headers: { apikey: key, authorization: `Bearer ${key}`, "content-type": "application/json", prefer: "resolution=merge-duplicates,return=representation" },
    body: JSON.stringify(row),
    signal: AbortSignal.timeout(15000)
  });
  if (!response.ok) throw new Error(`supabase_${response.status}: ${(await response.text()).slice(0, 240)}`);
  return response.json();
}

async function supabasePatchReturning(table, filters, row) {
  const base = required("SUPABASE_URL").replace(/\/+$/, "");
  const url = new URL(`${base}/rest/v1/${table}`);
  for (const [key, value] of Object.entries(filters)) url.searchParams.set(key, value);
  const key = required("SUPABASE_SERVICE_ROLE_KEY");
  const response = await fetch(url, {
    method: "PATCH",
    headers: { apikey: key, authorization: `Bearer ${key}`, "content-type": "application/json", prefer: "return=representation" },
    body: JSON.stringify(row),
    signal: AbortSignal.timeout(15000)
  });
  if (!response.ok) throw new Error(`supabase_${response.status}: ${(await response.text()).slice(0, 240)}`);
  return response.json();
}

async function supabaseInsert(table, row) {
  const base = required("SUPABASE_URL").replace(/\/+$/, "");
  const response = await fetch(`${base}/rest/v1/${table}`, {
    method: "POST",
    headers: {
      apikey: required("SUPABASE_SERVICE_ROLE_KEY"),
      authorization: `Bearer ${required("SUPABASE_SERVICE_ROLE_KEY")}`,
      "content-type": "application/json",
      prefer: "return=representation"
    },
    body: JSON.stringify(row),
    signal: AbortSignal.timeout(15000)
  });
  if (!response.ok) {
    const detail = await response.text();
    const error = new Error(`supabase_${response.status}: ${detail.slice(0, 240)}`);
    error.status = response.status;
    throw error;
  }
  return response.json();
}


const OFFICE_TASK_SELECT = "id,agent_id,title,instruction,priority,status,result,model,error_message,created_by,started_at,finished_at,approved_by,approved_at,created_at,updated_at";

export function normalizeOfficeTaskInput(body = {}) {
  const instruction = String(body.instruction || "").trim();
  const priority = String(body.priority || "both");
  if (instruction.length < 3 || instruction.length > 8000) throw new Error("invalid_task_instruction");
  if (!["financial", "operational", "both"].includes(priority)) throw new Error("invalid_task_priority");
  return {
    agent_id: "sync",
    title: instruction.replace(/\\s+/g, " ").slice(0, 180),
    instruction,
    priority
  };
}

export function extractOpenAiResponseText(payload) {
  if (typeof payload?.output_text === "string" && payload.output_text.trim()) return payload.output_text.trim();
  const chunks = [];
  for (const item of Array.isArray(payload?.output) ? payload.output : []) {
    for (const content of Array.isArray(item?.content) ? item.content : []) {
      if (content?.type === "output_text" && typeof content.text === "string") chunks.push(content.text);
    }
  }
  return chunks.join("\\n").trim();
}

function monitorContext(stores, connections) {
  return {
    generatedAt: connections?.generatedAt || new Date().toISOString(),
    stores: (Array.isArray(stores) ? stores : []).map(store => ({
      storeId: store.store_id,
      name: store.display_name,
      status: store.status,
      devicesCount: store.devicesCount,
      activeDevicesCount: store.activeDevicesCount,
      lastActivityAt: store.updated_at,
      snapshotUpdatedAt: store.metrics?.snapshotUpdatedAt
    })),
    devices: (Array.isArray(connections?.devices) ? connections.devices : []).map(device => ({
      storeName: device.storeName,
      deviceId: device.deviceId,
      platform: device.platform,
      appVersion: device.appVersion,
      status: device.status,
      lastSeenAt: device.lastSeenAt
    })),
    recentSyncEvents: (Array.isArray(connections?.recentSyncEvents) ? connections.recentSyncEvents : []).map(event => ({
      storeName: event.storeName,
      eventType: event.eventType,
      entityType: event.entityType,
      deviceId: event.deviceId,
      receivedAt: event.receivedAt,
      appliedAt: event.appliedAt
    }))
  };
}

async function recordOfficeAudit(taskId, eventType, details = {}) {
  await supabaseInsert("ai_office_audit_events", {
    entity_type: "task",
    entity_id: taskId,
    event_type: eventType,
    actor_type: eventType === "task_created" || eventType === "task_approved" ? "admin" : "agent",
    actor_id: eventType === "task_created" || eventType === "task_approved" ? required("PAYZINA_ADMIN_USERNAME") : "sync",
    details
  });
}

let officeWorkerRunning = false;
async function processNextSyncTask() {
  if (officeWorkerRunning || !process.env.OPENAI_API_KEY?.trim()) return;
  officeWorkerRunning = true;
  let claimed = null;
  try {
    const pending = await supabaseRows("ai_office_tasks", OFFICE_TASK_SELECT, { status: "eq.new", agent_id: "eq.sync" }, "created_at.asc", 1);
    if (!pending.length) return;
    const now = new Date().toISOString();
    const claimedRows = await supabasePatchReturning("ai_office_tasks", {
      id: "eq." + pending[0].id, status: "eq.new"
    }, { status: "in_progress", started_at: now, updated_at: now, error_message: null });
    if (claimedRows.length !== 1) return;
    claimed = claimedRows[0];

    // The model receives a bounded, read-only snapshot built only from the
    // same data sources exposed by GET /api/stores and GET /api/connections.
    const [stores, connections] = await Promise.all([getStores(), getConnections()]);
    const context = monitorContext(stores, connections);
    const response = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: {
        authorization: "Bearer " + process.env.OPENAI_API_KEY.trim(),
        "content-type": "application/json"
      },
      body: JSON.stringify({
        model: process.env.OPENAI_MODEL?.trim() || "gpt-4.1-mini",
        instructions: [
          "أنت وكيل مراقب المزامنة في PayZina.",
          "حلل بيانات Cloud Relay المقدمة فقط، وميّز بين المؤكد وغير المتاح أو القديم.",
          "لا تدّعِ الوصول إلى قاعدة Windows المحلية أو أي مصدر غير البيانات المرفقة.",
          "لا تطلب أو تستخدم أي إجراء تغييري. لا توجد لديك أدوات أو صلاحية تنفيذ عمليات.",
          "أخرج تقريراً عربياً موجزاً منظماً بعناوين: الملخص، المتاجر والأجهزة، حالات التأخر أو الانقطاع، أحداث المزامنة، التوصيات، حدود البيانات.",
          "إذا لم توجد مؤشرات كافية فقل ذلك بوضوح ولا تختلق مشكلات أو أرقاماً."
        ].join("\\n"),
        input: JSON.stringify({
          task: { instruction: claimed.instruction, priority: claimed.priority },
          allowed_sources: ["/api/stores", "/api/connections"],
          read_only: true,
          context
        }),
        max_output_tokens: 1400
      }),
      signal: AbortSignal.timeout(60000)
    });
    if (!response.ok) throw new Error("openai_http_" + response.status);
    const payload = await response.json();
    const report = extractOpenAiResponseText(payload);
    if (!report) throw new Error("openai_empty_response");
    const finishedAt = new Date().toISOString();
    const model = payload.model || process.env.OPENAI_MODEL?.trim() || "gpt-4.1-mini";
    const updated = await supabasePatchReturning("ai_office_tasks", {
      id: "eq." + claimed.id, status: "eq.in_progress"
    }, {
      status: "pending_approval",
      result: { report, contextGeneratedAt: context.generatedAt, source: ["GET /api/stores", "GET /api/connections"] },
      model,
      finished_at: finishedAt,
      updated_at: finishedAt,
      error_message: null
    });
    if (updated.length === 1) await recordOfficeAudit(claimed.id, "result_pending_approval", { model });
  } catch (error) {
    if (claimed?.id) {
      const now = new Date().toISOString();
      try {
        await supabasePatchReturning("ai_office_tasks", {
          id: "eq." + claimed.id, status: "eq.in_progress"
        }, {
          status: "failed",
          error_message: "تعذر إكمال تحليل المزامنة. تحقق من إعداد OpenAI واتصال Cloud Relay ثم أعد المحاولة بمهمة جديدة.",
          finished_at: now,
          updated_at: now
        });
        await recordOfficeAudit(claimed.id, "task_failed", { reason: String(error?.message || "unknown").slice(0, 120) });
      } catch (persistError) {
        console.error("[payzina-office-agent] failed to persist task failure:", persistError.message);
      }
    } else {
      console.error("[payzina-office-agent] queue poll failed:", error?.message || error);
    }
  } finally {
    officeWorkerRunning = false;
  }
}

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function encodeBase32(buffer) {
  let bits = 0, value = 0, output = "";
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) { output += BASE32[(value >>> (bits - 5)) & 31]; bits -= 5; }
    value &= (1 << bits) - 1;
  }
  if (bits) output += BASE32[(value << (5 - bits)) & 31];
  return output;
}

function decodeBase32(input) {
  const clean = String(input).toUpperCase().replace(/=+$/g, "").replace(/\s/g, "");
  let bits = 0, value = 0;
  const output = [];
  for (const char of clean) {
    const index = BASE32.indexOf(char);
    if (index < 0) throw new Error("invalid_totp_secret");
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) { output.push((value >>> (bits - 8)) & 255); bits -= 8; }
    value &= (1 << bits) - 1;
  }
  return Buffer.from(output);
}

export function generateTotpSecret() {
  return encodeBase32(randomBytes(20));
}

export function totpCode(secret, step = Math.floor(Date.now() / 30000)) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const digest = createHmac("sha1", decodeBase32(secret)).update(counter).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const binary = ((digest[offset] & 0x7f) << 24) | ((digest[offset + 1] & 0xff) << 16) | ((digest[offset + 2] & 0xff) << 8) | (digest[offset + 3] & 0xff);
  return String(binary % 1_000_000).padStart(6, "0");
}

export function verifyTotp(secret, code, now = Date.now(), lastUsedStep = -1) {
  if (!/^\d{6}$/.test(String(code || ""))) return null;
  const current = Math.floor(now / 30000);
  for (const step of [current, current - 1, current + 1]) {
    if (step > lastUsedStep && safeEqual(totpCode(secret, step), String(code))) return step;
  }
  return null;
}

function mfaEncryptionKey(sessionSecret) {
  return createHash("sha256").update("PayZina Admin TOTP encryption v1:").update(sessionSecret).digest();
}

function encryptTotpSecret(secret, sessionSecret) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", mfaEncryptionKey(sessionSecret), iv);
  const encrypted = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  return [iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), encrypted.toString("base64url")].join(".");
}

function decryptTotpSecret(encoded, sessionSecret) {
  const [iv, tag, ciphertext] = String(encoded || "").split(".");
  if (!iv || !tag || !ciphertext) throw new Error("invalid_encrypted_totp_secret");
  const decipher = createDecipheriv("aes-256-gcm", mfaEncryptionKey(sessionSecret), Buffer.from(iv, "base64url"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(ciphertext, "base64url")), decipher.final()]).toString("utf8");
}

async function getAdminMfa(username) {
  const rows = await supabaseRows("payzina_admin_mfa",
    "username,secret_ciphertext,pending_secret_ciphertext,recovery_code_hashes,enabled,last_used_step,failed_attempts,locked_until",
    { username: `eq.${username}` }, null, 1);
  return rows[0] || null;
}

async function recordMfaFailure(username, row) {
  const failures = Number(row?.failed_attempts || 0) + 1;
  const now = new Date();
  await supabasePatch("payzina_admin_mfa", { username: `eq.${username}` }, {
    failed_attempts: failures,
    locked_until: failures >= 5 ? new Date(now.getTime() + 15 * 60_000).toISOString() : row?.locked_until || null,
    updated_at: now.toISOString()
  });
}

async function clearMfaFailures(username) {
  await supabasePatch("payzina_admin_mfa", { username: `eq.${username}` }, {
    failed_attempts: 0, locked_until: null, updated_at: new Date().toISOString()
  });
}

function generateRecoveryCodes() {
  return Array.from({ length: 10 }, () => randomBytes(8).toString("hex").toUpperCase());
}

function generateTemporaryPassword() {
  return Array.from({length:6}, () => String(randomInt(0,10))).join("");
}

async function supabasePatch(table, filters, row) {
  const base = required("SUPABASE_URL").replace(/\/+$/, "");
  const url = new URL(base + "/rest/v1/" + table);
  for (const [key,value] of Object.entries(filters)) url.searchParams.set(key,value);
  const response = await fetch(url, {
    method:"PATCH",
    headers:{
      apikey:required("SUPABASE_SERVICE_ROLE_KEY"),
      authorization:"Bearer " + required("SUPABASE_SERVICE_ROLE_KEY"),
      "content-type":"application/json",
      prefer:"return=minimal"
    },
    body:JSON.stringify(row),
    signal:AbortSignal.timeout(15000)
  });
  if(!response.ok) {
    const detail=await response.text();
    throw new Error("supabase_" + response.status + ": " + detail.slice(0,240));
  }
}
async function supabaseRows(table, select, filters = {}, order = null, limit = 1000) {
  const base = required("SUPABASE_URL").replace(/\/+$/, "");
  const url = new URL(`${base}/rest/v1/${table}`);
  url.searchParams.set("select", select);
  for (const [key, value] of Object.entries(filters)) url.searchParams.set(key, value);
  if (order) url.searchParams.set("order", order);
  url.searchParams.set("limit", String(limit));
  const response = await fetch(url, {
    headers: {
      apikey: required("SUPABASE_SERVICE_ROLE_KEY"),
      authorization: `Bearer ${required("SUPABASE_SERVICE_ROLE_KEY")}`,
      accept: "application/json"
    },
    signal: AbortSignal.timeout(15000)
  });
  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`supabase_${response.status}: ${detail.slice(0, 240)}`);
  }
  return response.json();
}

function countCollection(payload, key) {
  const value = payload && payload[key];
  if (Array.isArray(value)) return value.length;
  const fallback = payload?.recordCounts?.[key];
  return Number.isFinite(Number(fallback)) ? Number(fallback) : null;
}

function snapshotMetrics(snapshot) {
  const payload = snapshot?.payload || { recordCounts: snapshot?.record_counts || {} };
  const products = Array.isArray(payload.products) ? payload.products : Array.isArray(snapshot?.products) ? snapshot.products : null;
  return {
    products: countCollection(payload, "products"),
    activeProducts: products ? products.filter(product => product?.active === true).length : null,
    inactiveProducts: products ? products.filter(product => product?.active === false).length : null,
    customers: countCollection(payload, "customers"),
    sales: countCollection(payload, "sales"),
    debtors: countCollection(payload, "debtors"),
    expenses: countCollection(payload, "expenses"),
    returns: countCollection(payload, "returns"),
    payments: countCollection(payload, "payments"),
    inventoryMovements: countCollection(payload, "inventoryMovements"),
    snapshotVersion: snapshot?.snapshot_version ?? null,
    snapshotUpdatedAt: snapshot?.updated_at ?? null,
    source: "cloud_snapshot"
  };
}

function latest(values, field) {
  return values.map(row => row[field]).filter(Boolean).sort().at(-1) || null;
}

function latestActivityTimestamp(values) {
  return values
    .map(value => value ? new Date(value).getTime() : NaN)
    .filter(Number.isFinite)
    .sort((a, b) => b - a)
    .map(timestamp => new Date(timestamp).toISOString())[0] || null;
}

async function getStores() {
  const [stores, snapshots, devices, accounts] = await Promise.all([
    supabaseRows("cloud_stores", "store_id,display_name,store_key,status,installation_id,created_at,updated_at,registered_at", {}, "updated_at.desc", 2000),
    supabaseRows("cloud_store_snapshots", "store_id,record_counts:payload->recordCounts,products:payload->products,snapshot_version,updated_at", {}, "updated_at.desc", 2000),
    supabaseRows("cloud_devices", "store_id,device_id,platform,app_version,status,last_seen_at,first_seen_at", {}, "last_seen_at.desc", 5000),
    supabaseRows("cloud_accounts", "store_id,source_user_id,active,synced_at", {}, "synced_at.desc", 5000)
  ]);
  const snapshotByStore = new Map(snapshots.map(row => [row.store_id, row]));
  return stores.map(store => {
    const storeDevices = devices.filter(row => row.store_id === store.store_id);
    const storeAccounts = accounts.filter(row => row.store_id === store.store_id);
    const snapshot = snapshotByStore.get(store.store_id);
    const lastActivityAt = latestActivityTimestamp([
      store.updated_at,
      snapshot?.updated_at,
      ...storeDevices.map(row => row.last_seen_at),
      ...storeAccounts.map(row => row.synced_at)
    ]);
    return {
      ...store,
      // The directory's "last updated" value reflects the newest recorded store activity,
      // not only edits to the cloud_stores metadata row.
      updated_at: lastActivityAt || store.updated_at,
      metrics: snapshotMetrics(snapshot),
      usersCount: storeAccounts.length,
      devicesCount: storeDevices.length,
      activeDevicesCount: storeDevices.filter(row => row.status === "approved" || row.status === "active").length,
      lastPhoneSeenAt: latest(storeDevices, "last_seen_at")
    };
  });
}


async function getConnections() {
  const [stores, devices, events] = await Promise.all([
    supabaseRows("cloud_stores", "store_id,display_name,store_key", {}, "updated_at.desc", 2000),
    supabaseRows("cloud_devices", "store_id,device_id,platform,app_version,status,last_seen_at,first_seen_at", {}, "last_seen_at.desc", 5000),
    supabaseRows("sync_events", "store_id,event_type,entity_type,entity_id,device_id,created_at,received_at,applied_at", {}, "received_at.desc", 200)
  ]);
  const storeNames = new Map(stores.map(store => [store.store_id, store.display_name || store.store_key || "متجر بلا اسم"]));
  return {
    devices: devices.map(row => ({
      storeId: row.store_id,
      storeName: storeNames.get(row.store_id) || "متجر غير معروف",
      deviceId: row.device_id,
      platform: row.platform,
      appVersion: row.app_version,
      status: row.status,
      lastSeenAt: row.last_seen_at,
      firstSeenAt: row.first_seen_at
    })),
    recentSyncEvents: events.map(row => ({
      storeName: storeNames.get(row.store_id) || "متجر غير معروف",
      eventType: row.event_type,
      entityType: row.entity_type,
      entityId: row.entity_id,
      deviceId: row.device_id,
      receivedAt: row.received_at,
      appliedAt: row.applied_at
    })),
    generatedAt: new Date().toISOString()
  };
}

async function getStoreDetail(storeId) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(storeId)) return null;
  const filter = { store_id: `eq.${storeId}` };
  const [stores, snapshots, devices, accounts, events, backupRequests, syncState] = await Promise.all([
    supabaseRows("cloud_stores", "store_id,display_name,store_key,status,installation_id,created_at,updated_at,registered_at", filter, null, 1),
    supabaseRows("cloud_store_snapshots", "store_id,payload,snapshot_version,updated_at", filter, null, 1),
    supabaseRows("cloud_devices", "device_id,platform,app_version,status,last_seen_at,first_seen_at,requested_at,decided_at", filter, "last_seen_at.desc", 200),
    supabaseRows("cloud_accounts", "source_user_id,username,display_name,active,synced_at", filter, "synced_at.desc", 500),
    supabaseRows("sync_events", "id,event_type,entity_type,entity_id,device_id,created_at,received_at,applied_at", filter, "received_at.desc", 50),
    supabaseRows("cloud_mobile_backup_requests", "id,status,created_at,started_at,completed_at,expires_at", filter, "created_at.desc", 30),
    supabaseRows("cloud_store_sync_state", "last_applied_sequence,updated_at", filter, null, 1)
  ]);
  if (!stores.length) return null;
  const snapshot = snapshots[0] || null;
  const metric = snapshotMetrics(snapshot);
  return {
    store: stores[0],
    metrics: metric,
    recentSales: (Array.isArray(snapshots[0]?.payload?.sales) ? snapshots[0].payload.sales : []).slice().sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || ""))).slice(0, 50).map(row => ({ invoiceNumber: row.invoice_number, createdAt: row.created_at, total: row.total, paid: row.paid, status: row.status, paymentMethod: row.payment_method })),
    users: accounts.map(row => ({ id: row.source_user_id, username: row.username, displayName: row.display_name, active: row.active, syncedAt: row.synced_at })),
    devices: devices.map(row => ({ deviceId: row.device_id, platform: row.platform, appVersion: row.app_version, status: row.status, lastSeenAt: row.last_seen_at, firstSeenAt: row.first_seen_at, requestedAt: row.requested_at, decidedAt: row.decided_at })),
    recentSyncEvents: events.map(row => ({ id: row.id, eventType: row.event_type, entityType: row.entity_type, entityId: row.entity_id, deviceId: row.device_id, createdAt: row.created_at, receivedAt: row.received_at, appliedAt: row.applied_at })),
    backupRequests: backupRequests.map(row => ({ id: row.id, status: row.status, createdAt: row.created_at, startedAt: row.started_at, completedAt: row.completed_at, expiresAt: row.expires_at })),
    syncState: syncState[0] || null
  };
}

export function createAppServer() {
  const username = required("PAYZINA_ADMIN_USERNAME");
  const passwordHash = required("PAYZINA_ADMIN_PASSWORD_HASH");
  const sessionSecret = required("PAYZINA_ADMIN_SESSION_SECRET");
  if (sessionSecret.length < 64) throw new Error("PAYZINA_ADMIN_SESSION_SECRET must contain at least 64 characters");
  if (!/^scrypt:[a-f0-9]{32,128}:[a-f0-9]{128}$/i.test(passwordHash)) throw new Error("PAYZINA_ADMIN_PASSWORD_HASH format is invalid");

  if (process.env.OPENAI_API_KEY?.trim()) {
    const workerTimer = setInterval(() => { processNextSyncTask().catch(error => console.error("[payzina-office-agent]", error.message)); }, 8000);
    workerTimer.unref?.();
    setTimeout(() => { processNextSyncTask().catch(error => console.error("[payzina-office-agent]", error.message)); }, 1500).unref?.();
  }

  return createServer(async (req, res) => {
    try {
      const path = new URL(req.url, "http://localhost").pathname;
      const cookies = parseCookies(req.headers.cookie);
      const session = validSession(cookies[COOKIE], sessionSecret, username);

      if (req.method === "GET" && path === "/api/health") return sendJson(res, 200, { ok: true });
      if (req.method === "POST" && path === "/api/login") {
        assertSameOrigin(req);
        if (!rateLimit(`admin-login:${clientIp(req)}`, 8)) return sendJson(res, 429, { error: "محاولات كثيرة. حاول بعد 15 دقيقة." });
        const body = await readJson(req);
        const validUser = safeEqual(body.username || "", username);
        const validPass = verifyPassword(body.password || "", passwordHash);
        if (!validUser || !validPass) return sendJson(res, 401, { error: "اسم المستخدم أو كلمة المرور غير صحيحة." });
        attempts.delete(`admin-login:${clientIp(req)}`);
        const mfa = await getAdminMfa(username);
        if (mfa?.enabled) {
          const challenge = makeChallenge(username, sessionSecret);
          return sendJson(res, 202, { requiresTotp: true }, {
            "set-cookie": [
              `${CHALLENGE_COOKIE}=${encodeURIComponent(challenge)}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${CHALLENGE_SECONDS}`,
              `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`
            ]
          });
        }
        const token = makeSession(username, sessionSecret, { setupRequired: true });
        return sendJson(res, 200, { ok: true, setupRequired: true }, {
          "set-cookie": [
            `${COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_SECONDS}`,
            `${CHALLENGE_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`
          ]
        });
      }
      if (req.method === "POST" && path === "/api/login/totp") {
        assertSameOrigin(req);
        if (!rateLimit(`admin-mfa-login:${clientIp(req)}`, 5)) return sendJson(res, 429, { error: "محاولات كثيرة. انتظر 15 دقيقة ثم حاول." });
        const challenge = validChallenge(cookies[CHALLENGE_COOKIE], sessionSecret, username);
        if (!challenge) return sendJson(res, 401, { error: "انتهت مهلة التحقق. أعد تسجيل الدخول بكلمة المرور." });
        const body = await readJson(req);
        const mfa = await getAdminMfa(username);
        if (!mfa?.enabled) return sendJson(res, 409, { error: "إعداد Authenticator غير مكتمل. أعد تسجيل الدخول." });
        if (mfa.locked_until && new Date(mfa.locked_until).getTime() > Date.now()) {
          return sendJson(res, 429, { error: "تم إيقاف محاولات الرمز مؤقتاً. حاول بعد 15 دقيقة." });
        }
        const code = String(body.code || "").trim().toUpperCase();
        let accepted = false;
        const step = verifyTotp(decryptTotpSecret(mfa.secret_ciphertext, sessionSecret), code, Date.now(), Number(mfa.last_used_step ?? -1));
        if (step !== null) {
          const updated = await supabasePatchReturning("payzina_admin_mfa", {
            username: `eq.${username}`, last_used_step: `lt.${step}`
          }, { last_used_step: step, failed_attempts: 0, locked_until: null, updated_at: new Date().toISOString() });
          accepted = updated.length === 1;
        } else if (/^[A-F0-9]{16}$/.test(code) && Array.isArray(mfa.recovery_code_hashes)) {
          const index = mfa.recovery_code_hashes.findIndex(hash => verifyPassword(code, hash));
          if (index >= 0) {
            const hashes = mfa.recovery_code_hashes.filter((_, i) => i !== index);
            const updated = await supabasePatchReturning("payzina_admin_mfa", {
              username: `eq.${username}`, recovery_code_hashes: `eq.${JSON.stringify(mfa.recovery_code_hashes)}`
            }, { recovery_code_hashes: hashes, failed_attempts: 0, locked_until: null, updated_at: new Date().toISOString() });
            accepted = updated.length === 1;
          }
        }
        if (!accepted) {
          await recordMfaFailure(username, mfa);
          return sendJson(res, 401, { error: "رمز Authenticator أو رمز الاسترداد غير صحيح." });
        }
        attempts.delete(`admin-mfa-login:${clientIp(req)}`);
        const token = makeSession(username, sessionSecret, { mfaVerified: true });
        return sendJson(res, 200, { ok: true }, {
          "set-cookie": [
            `${COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_SECONDS}`,
            `${CHALLENGE_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`
          ]
        });
      }
      if (req.method === "POST" && path === "/api/logout") {
        assertSameOrigin(req);
        return sendJson(res, 200, { ok: true }, { "set-cookie": [
          `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`,
          `${CHALLENGE_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`
        ] });
      }
      if (req.method === "GET" && path === "/api/me") return sendJson(res, 200, {
        authenticated: Boolean(session), setupRequired: Boolean(session?.setupRequired), mfaEnabled: Boolean(session?.mfaVerified)
      });
      if (!session) return sendJson(res, 401, { error: "يلزم تسجيل الدخول." });
      if (req.method === "POST" && path === "/api/mfa/setup") {
        assertSameOrigin(req);
        if (!session.setupRequired) return sendJson(res, 409, { error: "المصادقة الثنائية مفعّلة بالفعل." });
        const existing = await getAdminMfa(username);
        if (existing?.enabled) return sendJson(res, 409, { error: "المصادقة الثنائية مفعّلة بالفعل." });
        const secret = generateTotpSecret();
        await supabaseUpsert("payzina_admin_mfa", {
          username, pending_secret_ciphertext: encryptTotpSecret(secret, sessionSecret),
          updated_at: new Date().toISOString()
        }, "username");
        const label = encodeURIComponent(`PayZina Admin:${username}`);
        const issuer = encodeURIComponent("PayZina Admin");
        const otpauthUri = `otpauth://totp/${label}?secret=${secret}&issuer=${issuer}&algorithm=SHA1&digits=6&period=30`;
        return sendJson(res, 200, { secret, otpauthUri });
      }
      if (req.method === "POST" && path === "/api/mfa/confirm") {
        assertSameOrigin(req);
        if (!session.setupRequired) return sendJson(res, 409, { error: "المصادقة الثنائية مفعّلة بالفعل." });
        if (!rateLimit(`admin-mfa-enroll:${clientIp(req)}`, 5)) return sendJson(res, 429, { error: "محاولات كثيرة. انتظر 15 دقيقة ثم أعد المحاولة." });
        const body = await readJson(req);
        const mfa = await getAdminMfa(username);
        if (!mfa?.pending_secret_ciphertext || mfa.enabled) return sendJson(res, 409, { error: "ابدأ إعداد Authenticator من جديد." });
        if (mfa.locked_until && new Date(mfa.locked_until).getTime() > Date.now()) {
          return sendJson(res, 429, { error: "تم إيقاف محاولات الإعداد مؤقتاً. حاول بعد 15 دقيقة." });
        }
        const secret = decryptTotpSecret(mfa.pending_secret_ciphertext, sessionSecret);
        const step = verifyTotp(secret, String(body.code || "").trim(), Date.now(), -1);
        if (step === null) {
          await recordMfaFailure(username, mfa);
          return sendJson(res, 400, { error: "الرمز غير صحيح. تحقق من الوقت في الهاتف ثم أعد المحاولة." });
        }
        const recoveryCodes = generateRecoveryCodes();
        const hashes = recoveryCodes.map(code => createPasswordHash(code));
        const updated = await supabasePatchReturning("payzina_admin_mfa", {
          username: `eq.${username}`, enabled: "eq.false", pending_secret_ciphertext: `eq.${mfa.pending_secret_ciphertext}`
        }, {
          secret_ciphertext: mfa.pending_secret_ciphertext, pending_secret_ciphertext: null,
          recovery_code_hashes: hashes, enabled: true, last_used_step: step,
          failed_attempts: 0, locked_until: null, updated_at: new Date().toISOString()
        });
        if (updated.length !== 1) return sendJson(res, 409, { error: "تغير إعداد المصادقة. أعد المحاولة." });
        attempts.delete(`admin-mfa-enroll:${clientIp(req)}`);
        const token = makeSession(username, sessionSecret, { mfaVerified: true });
        return sendJson(res, 200, { ok: true, recoveryCodes }, {
          "set-cookie": `${COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_SECONDS}`
        });
      }
      if (session.setupRequired) return sendJson(res, 403, { error: "أكمل إعداد تطبيق Authenticator أولاً.", setupRequired: true });
      if (session.mfaVerified !== true) return sendJson(res, 401, { error: "يلزم التحقق بتطبيق Authenticator." });
      if (req.method === "GET" && path === "/api/stores") {
        const stores = await getStores();
        return sendJson(res, 200, { stores, generatedAt: new Date().toISOString(), source: "Supabase cloud relay projections; counts are snapshots, not local PostgreSQL totals." });
      }
      if (req.method === "GET" && path === "/api/connections") {
        return sendJson(res, 200, await getConnections());
      }
      if (req.method === "GET" && path === "/api/office/tasks") {
        const tasks = await supabaseRows("ai_office_tasks", OFFICE_TASK_SELECT, { agent_id: "eq.sync" }, "created_at.desc", 100);
        return sendJson(res, 200, { tasks, agentId: "sync", generatedAt: new Date().toISOString() });
      }
      if (req.method === "POST" && path === "/api/office/tasks") {
        assertSameOrigin(req);
        const body = await readJson(req, 12000);
        let task;
        try { task = normalizeOfficeTaskInput(body); }
        catch (error) {
          return sendJson(res, 400, { error: error.message === "invalid_task_priority" ? "أولوية المهمة غير صالحة." : "اكتب مهمة من 3 إلى 8000 حرف." });
        }
        const now = new Date().toISOString();
        const rows = await supabaseInsert("ai_office_tasks", {
          ...task,
          status: "new",
          created_by: username,
          idempotency_key: randomBytes(18).toString("hex"),
          created_at: now,
          updated_at: now
        });
        const created = rows[0];
        await recordOfficeAudit(created.id, "task_created", { priority: task.priority });
        return sendJson(res, 201, { task: created });
      }
      const officeApproveMatch = path.match(/^\\/api\\/office\\/tasks\\/([0-9a-f-]+)\\/approve$/i);
      if (req.method === "POST" && officeApproveMatch) {
        assertSameOrigin(req);
        const taskId = officeApproveMatch[1];
        const now = new Date().toISOString();
        const rows = await supabasePatchReturning("ai_office_tasks", {
          id: "eq." + taskId,
          agent_id: "eq.sync",
          status: "eq.pending_approval"
        }, {
          status: "completed",
          approved_by: username,
          approved_at: now,
          updated_at: now
        });
        if (rows.length !== 1) return sendJson(res, 409, { error: "المهمة لم تعد بانتظار الموافقة أو أنها غير موجودة." });
        await recordOfficeAudit(taskId, "task_approved", {});
        return sendJson(res, 200, { task: rows[0] });
      }
      const resetMatch = path.match(/^\/api\/stores\/([0-9a-f-]+)\/password-reset$/i);
      if (req.method === "POST" && resetMatch) {
        assertSameOrigin(req);
        const storeId = resetMatch[1];
        const body = await readJson(req);
        const sourceUserId = String(body.sourceUserId || "");
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(storeId) ||
            !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sourceUserId)) {
          return sendJson(res, 400, { error: "معرّف المتجر أو المستخدم غير صالح." });
        }
        const [storeRows, accountRows] = await Promise.all([
          supabaseRows("cloud_stores", "store_id,password_reset_public_key,password_reset_key_fingerprint,status", {store_id:`eq.${storeId}`}, null, 1),
          supabaseRows("cloud_accounts", "source_user_id,username,active", {store_id:`eq.${storeId}`,source_user_id:`eq.${sourceUserId}`}, null, 1)
        ]);
        const store = storeRows[0], account = accountRows[0];
        if (!store || store.status !== "active" || !account || account.active !== true) {
          return sendJson(res, 404, { error: "المتجر أو الحساب غير موجود أو غير نشط." });
        }
        const publicKey = String(store.password_reset_public_key || "");
        const fingerprint = String(store.password_reset_key_fingerprint || "");
        if (!publicKey || !/^[a-f0-9]{64}$/i.test(fingerprint)) {
          return sendJson(res, 409, { error: "كمبيوتر المحل غير متصل أو لم يجهّز قناة الاستعادة الآمنة بعد." });
        }
        const temporaryPassword = generateTemporaryPassword();
        const encryptedPassword = publicEncrypt({
          key: publicKey,
          padding: constants.RSA_PKCS1_OAEP_PADDING,
          oaepHash: "sha256"
        }, Buffer.from(temporaryPassword, "utf8")).toString("base64url");
        try {
          const now = new Date().toISOString();
          await supabasePatch("cloud_password_reset_requests", {
            store_id:"eq." + storeId, status:"in.(pending,processing)", expires_at:"lt." + now
          }, { status:"expired", encrypted_password:"", completed_at:now, error_code:"RESET_EXPIRED" });
          await supabaseInsert("cloud_password_reset_requests", {
            store_id: storeId,
            source_user_id: sourceUserId,
            encrypted_password: encryptedPassword,
            key_fingerprint: fingerprint,
            created_by: username,
            expires_at: new Date(Date.now() + 30 * 60 * 1000).toISOString()
          });
        } catch (error) {
          if (error.status === 409 || String(error.message).includes("23505")) {
            return sendJson(res, 409, { error: "يوجد طلب استعادة قيد التنفيذ لهذا الحساب." });
          }
          throw error;
        }
        return sendJson(res, 201, {
          ok: true,
          data: { username: account.username, temporaryPassword, expiresInMinutes: 30 }
        });
      }
      const detailMatch = path.match(/^\/api\/stores\/([0-9a-f-]+)$/i);
      if (req.method === "GET" && detailMatch) {
        const detail = await getStoreDetail(detailMatch[1]);
        return detail ? sendJson(res, 200, detail) : sendJson(res, 404, { error: "المتجر غير موجود." });
      }
      return sendJson(res, 404, { error: "Not found" });
    } catch (error) {
      const status = error.message === "origin_denied" ? 403 : error.message === "request_too_large" ? 413 : 500;
      console.error("[payzina-admin]", error.message);
      return sendJson(res, status, { error: status === 500 ? "تعذر جلب البيانات حالياً." : "تم رفض الطلب." });
    }
  });
}

async function serveStatic(req, res) {
  let pathname;
  try { pathname = decodeURIComponent(new URL(req.url, "http://localhost").pathname); }
  catch { res.writeHead(400); return res.end("Bad request"); }
  const relative = normalize(pathname === "/" ? "index.html" : pathname.replace(/^\/+/, ""));
  let file = resolve(PUBLIC, relative);
  if (file !== PUBLIC && !file.startsWith(PUBLIC + sep)) file = join(PUBLIC, "index.html");
  try { const info = await stat(file); if (!info.isFile()) throw new Error("not_file"); }
  catch { file = join(PUBLIC, "index.html"); }
  try {
    const body = await readFile(file);
    const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon" };
    res.writeHead(200, {
      "content-type": types[extname(file)] || "application/octet-stream",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      "x-frame-options": "DENY",
      "content-security-policy": "default-src 'self'; script-src 'self' https://cdnjs.cloudflare.com; style-src 'self'; connect-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
      "cache-control": [".html", ".js", ".css"].includes(extname(file)) ? "no-store" : "public, max-age=3600"
    });
    res.end(body);
  } catch {
    res.writeHead(503, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
    res.end("Admin UI files are missing.");
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const api = createAppServer();
  const port = Number(process.env.PORT || 8787);
  const server = createServer((req, res) => {
    if (new URL(req.url, "http://localhost").pathname.startsWith("/api/")) return api.emit("request", req, res);
    return serveStatic(req, res);
  });
  server.listen(port, "0.0.0.0", () => console.log(`PayZina Admin listening on ${port}`));
}