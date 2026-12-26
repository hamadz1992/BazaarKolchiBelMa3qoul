import { createServer } from "node:http";
import { createCipheriv, createDecipheriv, createHash, createHmac, publicEncrypt, randomBytes, randomInt, scryptSync, timingSafeEqual, constants } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { summarizeSnapshot } from "./reports.mjs";
import { validateSyncTaskInput, sanitizeSyncSnapshots, analyzeSyncSnapshot } from "./sync-monitor.mjs";
import { validateManagerReport } from "./manager-office.mjs";
import { classifyProviderError } from "./ai-provider-engine.mjs";
import { encryptProviderSecret, decryptProviderSecret } from "./ai-provider-vault.mjs";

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


async function getReports() {
  const [stores, snapshots] = await Promise.all([
    supabaseRows("cloud_stores", "store_id,display_name,store_key,status", { status: "eq.active" }, null, 2000),
    supabaseRows("cloud_store_snapshots", "store_id,sales:payload->sales,returns:payload->returns,debtors:payload->debtors,updated_at", {}, null, 2000)
  ]);
  const byStore = new Map(snapshots.map(row => [row.store_id, row]));
  return stores.map(store => {
    const snapshot = byStore.get(store.store_id);
    return {
      store: store.display_name || store.store_key || "متجر بلا اسم",
      updatedAt: snapshot?.updated_at ?? null,
      summary: snapshot ? summarizeSnapshot(snapshot) : null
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


async function providerConnectionTest(providerId, apiKey) {
  const headers = providerId === "anthropic"
    ? { "x-api-key": apiKey, "anthropic-version": "2023-06-01" }
    : providerId === "openai"
      ? { authorization: `Bearer ${apiKey}` }
      : {};
  const url = providerId === "anthropic"
    ? "https://api.anthropic.com/v1/models?limit=1"
    : providerId === "openai"
      ? "https://api.openai.com/v1/models"
      : providerId === "gemini"
        ? "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1&key=" + encodeURIComponent(apiKey)
        : null;
  if (!url) throw new Error("provider_connection_not_supported");
  const response = await fetch(url, { method: "GET", headers, signal: AbortSignal.timeout(10000) });
  if (!response.ok) {
    const error = new Error("provider_http_" + response.status);
    error.status = response.status;
    throw error;
  }
  return { authenticated: true, checkedAt: new Date().toISOString() };
}

const AI_PROVIDER_LABELS = Object.freeze({
  anthropic: "Anthropic Claude",
  openai: "OpenAI ChatGPT",
  gemini: "Google Gemini",
  ollama: "النماذج المحلية عبر Ollama"
});
const AI_AGENT_IDS = Object.freeze(["bazaar_sync", "store_dev_sync", "security", "issue_detection"]);
const AI_PROVIDER_IDS = Object.freeze(["anthropic", "openai", "gemini", "ollama"]);

async function logProviderEvent(event) {
  try {
    await supabaseInsert("ai_provider_usage_events", {
      provider_id: event.providerId || null,
      agent_id: event.agentId || null,
      event_type: event.eventType,
      classification: event.classification || null,
      status_code: event.statusCode || null,
      model: event.model || null,
      metadata: event.metadata || {},
      created_by: event.username
    });
  } catch (error) {
    console.error("[ai-provider-event]", String(error?.message || error).slice(0, 240));
  }
}

const SYNC_TASK_SELECT = "id,agent_id,task_text,priority,task_kind,status,approval_status,result,error_message,created_by,reviewed_by,created_at,updated_at,started_at,completed_at,approved_at";

async function runSyncMonitorTask(taskId) {
  let claimed = false;
  try {
    const rows = await supabaseRows("sync_monitor_tasks", SYNC_TASK_SELECT, { id: `eq.${taskId}`, status: "eq.new" }, null, 1);
    const task = rows[0];
    if (!task) return;
    const startedAt = new Date().toISOString();
    const claim = await supabasePatchReturning("sync_monitor_tasks", { id: `eq.${taskId}`, status: "eq.new" }, {
      status: "in_progress", started_at: startedAt, updated_at: startedAt, worker_attempts: 1
    });
    if (claim.length !== 1) return;
    claimed = true;
    const [stores, connections] = await Promise.all([getStores(), getConnections()]);
    const snapshot = sanitizeSyncSnapshots(stores, connections);
    const now = new Date().toISOString();
    const report = analyzeSyncSnapshot(task, snapshot, now);
    const sensitive = task.task_kind === "sensitive_action";
    const nextStatus = sensitive ? "pending_approval" : "completed";
    await supabasePatchReturning("sync_monitor_tasks", { id: `eq.${taskId}`, status: "eq.in_progress" }, {
      status: nextStatus,
      approval_status: sensitive ? "pending" : "none",
      result: { report, model: "local-rules-v1", generatedAt: now, source: ["/api/stores", "/api/connections"] },
      error_message: null,
      completed_at: sensitive ? null : now,
      updated_at: now
    });
  } catch (error) {
    const now = new Date().toISOString();
    try { await supabasePatchReturning("sync_monitor_tasks", { id: `eq.${taskId}`, status: claimed ? "eq.in_progress" : "eq.new" }, {
      status: "failed",
      error_message: String(error?.message || "sync_monitor_worker_failed").slice(0, 500),
      completed_at: now,
      updated_at: now
    }); } catch (persistError) { console.error("[sync-monitor] failed to persist worker error:", String(persistError?.message || persistError).slice(0, 300)); }
    console.error("[sync-monitor]", String(error?.message || error).slice(0, 500));
  }
}

function scheduleSyncMonitorTask(taskId) {
  setTimeout(() => { void runSyncMonitorTask(taskId); }, 0);
}

async function dispatchPendingSyncTasks() {
  const staleBefore = new Date(Date.now() - 5 * 60_000).toISOString();
  await supabasePatchReturning("sync_monitor_tasks", {
    status: "eq.in_progress", updated_at: "lt." + staleBefore
  }, {
    status: "failed", error_message: "worker_interrupted_or_timed_out",
    completed_at: new Date().toISOString(), updated_at: new Date().toISOString()
  });
  const pending = await supabaseRows("sync_monitor_tasks", "id", { status: "eq.new" }, "created_at.asc", 5);
  pending.forEach(task => scheduleSyncMonitorTask(task.id));
}


export function createAppServer() {
  const username = required("PAYZINA_ADMIN_USERNAME");
  const passwordHash = required("PAYZINA_ADMIN_PASSWORD_HASH");
  const sessionSecret = required("PAYZINA_ADMIN_SESSION_SECRET");
  if (sessionSecret.length < 64) throw new Error("PAYZINA_ADMIN_SESSION_SECRET must contain at least 64 characters");
  if (!/^scrypt:[a-f0-9]{32,128}:[a-f0-9]{128}$/i.test(passwordHash)) throw new Error("PAYZINA_ADMIN_PASSWORD_HASH format is invalid");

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

      if (req.method === "GET" && path === "/api/ai/control-center") {
        const [credentials, settings, events] = await Promise.all([
          supabaseRows("ai_provider_credentials", "provider_id,last_four,auth_status,tested_at,updated_at", {}, null, 10),
          supabaseRows("ai_agent_provider_settings", "agent_id,primary_provider,fallback_provider,model,auto_switch,enabled,updated_at", {}, null, 20),
          supabaseRows("ai_provider_usage_events", "id,provider_id,agent_id,event_type,classification,status_code,model,metadata,created_at", {}, "created_at.desc", 50)
        ]);
        const credentialByProvider = new Map(credentials.map(row => [row.provider_id, row]));
        const settingByAgent = new Map(settings.map(row => [row.agent_id, row]));
        return sendJson(res, 200, {
          providers: AI_PROVIDER_IDS.map(id => {
            const row = credentialByProvider.get(id);
            return {
              id, name: AI_PROVIDER_LABELS[id],
              integration: id === "ollama" ? "local_gateway_required" : "official_api_key",
              credentialSaved: Boolean(row),
              lastFour: row?.last_four || null,
              authStatus: row?.auth_status || "not_connected",
              testedAt: row?.tested_at || null,
              freeEligibility: "unverified",
              generationEnabled: false
            };
          }),
          agents: AI_AGENT_IDS.map(id => settingByAgent.get(id) || {
            agent_id: id, primary_provider: null, fallback_provider: null,
            model: "", auto_switch: false, enabled: false
          }),
          events,
          runtime: { generationEnabled: false, reason: "free_quota_verification_and_provider_runtime_pending" },
          encryptionConfigured: /^[a-f0-9]{64}$/i.test(process.env.AI_PROVIDER_ENCRYPTION_KEY || ""),
          generatedAt: new Date().toISOString()
        });
      }
      const providerCredentialMatch = path.match(/^\/api\/ai\/providers\/(anthropic|openai|gemini)\/credential$/);
      if (providerCredentialMatch && req.method === "POST") {
        assertSameOrigin(req);
        if (!rateLimit("ai-provider-credential:" + username, 10)) return sendJson(res, 429, { error: "محاولات كثيرة. انتظر قليلاً." });
        const keyHex = process.env.AI_PROVIDER_ENCRYPTION_KEY || "";
        if (!/^[a-f0-9]{64}$/i.test(keyHex)) return sendJson(res, 503, { error: "لم يتم إعداد مفتاح تشفير المزودين في الخادم بعد." });
        const providerId = providerCredentialMatch[1];
        const body = await readJson(req, 8192);
        const apiKey = String(body.apiKey || "").trim();
        if (!apiKey || apiKey.length > 4096 || /[\r\n\0]/.test(apiKey)) return sendJson(res, 400, { error: "مفتاح المزود غير صالح." });
        const encrypted = encryptProviderSecret(apiKey, keyHex);
        const now = new Date().toISOString();
        await supabaseUpsert("ai_provider_credentials", {
          provider_id: providerId, encrypted_secret: encrypted,
          last_four: apiKey.slice(-4), auth_status: "not_tested",
          tested_at: null, created_by: username, updated_at: now
        }, "provider_id");
        await logProviderEvent({ providerId, eventType: "credential_saved", username });
        return sendJson(res, 200, { ok: true, providerId, credentialSaved: true, authStatus: "not_tested", freeEligibility: "unverified" });
      }
      if (providerCredentialMatch && req.method === "DELETE") {
        assertSameOrigin(req);
        const providerId = providerCredentialMatch[1];
        const base = required("SUPABASE_URL").replace(/\/+$/, "");
        const url = new URL(base + "/rest/v1/ai_provider_credentials");
        url.searchParams.set("provider_id", "eq." + providerId);
        const key = required("SUPABASE_SERVICE_ROLE_KEY");
        const response = await fetch(url, { method: "DELETE", headers: { apikey: key, authorization: "Bearer " + key }, signal: AbortSignal.timeout(15000) });
        if (!response.ok) throw new Error("provider_credential_delete_failed");
        await logProviderEvent({ providerId, eventType: "credential_removed", username });
        return sendJson(res, 200, { ok: true, credentialSaved: false });
      }
      const providerTestMatch = path.match(/^\/api\/ai\/providers\/(anthropic|openai|gemini)\/test$/);
      if (req.method === "POST" && providerTestMatch) {
        assertSameOrigin(req);
        const providerId = providerTestMatch[1];
        if (!rateLimit("ai-provider-test:" + username + ":" + providerId, 6)) return sendJson(res, 429, { error: "تكررت اختبارات الاتصال. انتظر قليلاً." });
        const rows = await supabaseRows("ai_provider_credentials", "encrypted_secret", { provider_id: "eq." + providerId }, null, 1);
        if (!rows[0]) return sendJson(res, 409, { error: "احفظ بيانات اعتماد المزود أولاً." });
        const keyHex = process.env.AI_PROVIDER_ENCRYPTION_KEY || "";
        let classification = null, statusCode = null, authenticated = false;
        try {
          const apiKey = decryptProviderSecret(rows[0].encrypted_secret, keyHex);
          await providerConnectionTest(providerId, apiKey);
          authenticated = true;
        } catch (error) {
          statusCode = Number(error?.status) || null;
          classification = classifyProviderError(providerId, error).classification;
        }
        const now = new Date().toISOString();
        await supabasePatchReturning("ai_provider_credentials", { provider_id: "eq." + providerId }, {
          auth_status: authenticated ? "authenticated" : classification === "auth_error" ? "auth_error" : "unavailable",
          tested_at: now, updated_at: now
        });
        await logProviderEvent({ providerId, eventType: "connection_test", classification: classification || "authenticated", statusCode, username,
          metadata: { authenticated, method: "official_models_list_read_only" } });
        return sendJson(res, authenticated ? 200 : 502, {
          providerId, authenticated, authStatus: authenticated ? "authenticated" : classification,
          freeEligibility: "unverified", generationEnabled: false,
          message: authenticated
            ? "نجح فحص المصادقة عبر قائمة النماذج الرسمية فقط. لم يُرسل طلب توليد ولم يتم التحقق من الحصة المجانية."
            : "فشل فحص الاتصال. راجع حالة المصادقة أو الشبكة؛ لم يتم تبديل المزود ولم يُرسل طلب توليد."
        });
      }
      const agentProviderMatch = path.match(/^\/api\/ai\/agents\/(bazaar_sync|store_dev_sync|security|issue_detection)$/);
      if (req.method === "PUT" && agentProviderMatch) {
        assertSameOrigin(req);
        const agentId = agentProviderMatch[1];
        const body = await readJson(req, 4096);
        const primaryProvider = body.primaryProvider == null || body.primaryProvider === "" ? null : String(body.primaryProvider);
        const fallbackProvider = body.fallbackProvider == null || body.fallbackProvider === "" ? null : String(body.fallbackProvider);
        const model = String(body.model || "").trim();
        const autoSwitch = body.autoSwitch === true;
        if ((primaryProvider && !AI_PROVIDER_IDS.includes(primaryProvider)) ||
            (fallbackProvider && !AI_PROVIDER_IDS.includes(fallbackProvider)) ||
            (primaryProvider && fallbackProvider === primaryProvider) || model.length > 160) {
          return sendJson(res, 400, { error: "إعدادات المزود أو النموذج غير صالحة." });
        }
        const now = new Date().toISOString();
        const rows = await supabaseUpsert("ai_agent_provider_settings", {
          agent_id: agentId, primary_provider: primaryProvider, fallback_provider: fallbackProvider,
          model, auto_switch: autoSwitch, enabled: false, created_by: username, updated_at: now
        }, "agent_id");
        await logProviderEvent({ providerId: primaryProvider || fallbackProvider || null, agentId, eventType: "route_updated", username,
          metadata: { primaryProvider, fallbackProvider, autoSwitch, runtimeEnabled: false } });
        return sendJson(res, 200, {
          settings: rows[0] || { agent_id: agentId, primary_provider: primaryProvider, fallback_provider: fallbackProvider, model, auto_switch: autoSwitch, enabled: false },
          runtimeEnabled: false,
          note: "حُفظت تفضيلات المسار فقط. تشغيل النماذج والتبديل الفعلي يظلان متوقفين حتى إثبات الحصة المجانية وتفعيل محرك التنفيذ الآمن."
        });
      }
      if (req.method === "GET" && path === "/api/office/tasks") {
        await dispatchPendingSyncTasks();
        const tasks = await supabaseRows("sync_monitor_tasks", SYNC_TASK_SELECT, { agent_id: "eq.sync" }, "created_at.desc", 50);
        return sendJson(res, 200, { tasks, agentState: tasks[0]?.status || "idle", generatedAt: new Date().toISOString() });
      }
      if (req.method === "POST" && path === "/api/office/tasks") {
        assertSameOrigin(req);
        if (!rateLimit("sync-monitor-task:" + username, 20)) return sendJson(res, 429, { error: "تم بلوغ حد إنشاء المهام مؤقتاً. حاول لاحقاً." });
        const body = await readJson(req, 8192);
        const validated = validateSyncTaskInput(body);
        if (!validated.ok) return sendJson(res, 400, { error: validated.error });
        const inserted = await supabaseInsert("sync_monitor_tasks", {
          ...validated.value,
          approval_status: validated.value.task_kind === "sensitive_action" ? "pending" : "none",
          created_by: username
        });
        const task = inserted[0];
        if (!task?.id) throw new Error("sync_monitor_task_insert_failed");
        scheduleSyncMonitorTask(task.id);
        return sendJson(res, 202, { task });
      }
      const reviewMatch = path.match(/^\/api\/office\/tasks\/([0-9a-f-]{36})\/(approve|reject)$/i);
      if (req.method === "POST" && reviewMatch) {
        assertSameOrigin(req);
        const action = reviewMatch[2] === "approve" ? "approved" : "rejected";
        const now = new Date().toISOString();
        const patch = {
          status: "completed", approval_status: action, reviewed_by: username,
          completed_at: now, updated_at: now
        };
        if (action === "approved") patch.approved_at = now;
        const updated = await supabasePatchReturning("sync_monitor_tasks", {
          id: `eq.${reviewMatch[1]}`, status: "eq.pending_approval", approval_status: "eq.pending"
        }, patch);
        if (updated.length !== 1) return sendJson(res, 409, { error: "المهمة لم تعد بانتظار المراجعة أو أنها غير موجودة." });
        return sendJson(res, 200, { task: updated[0], note: "اعتماد أو رفض التوصية يغلق المراجعة فقط؛ لا ينفذ أي إجراء تشغيلي." });
      }
      if (req.method === "GET" && path === "/api/office/manager/reports") {
        const reports = await supabaseRows("manager_office_reports",
          "id,report_ref,agent_id,agent_name,category,source,title,details,suggestion,severity,duplicate_count,status,decision_note,decided_by,decided_at,created_at,updated_at",
          {}, "created_at.desc", 100);
        const counts = reports.reduce((result, report) => {
          result[report.status] = (result[report.status] || 0) + 1;
          result[report.severity] = (result[report.severity] || 0) + 1;
          return result;
        }, {});
        return sendJson(res, 200, { reports, counts, generatedAt: new Date().toISOString(),
          telemetry: { sync: "cloud_relay_snapshot", security: "not_connected", diagnostics: "not_connected" } });
      }
      if (req.method === "POST" && path === "/api/office/manager/reports") {
        assertSameOrigin(req);
        if (!rateLimit("manager-office-report:" + username, 120)) return sendJson(res, 429, { error: "تم بلوغ حد إرسال التقارير مؤقتاً." });
        const body = await readJson(req, 8192);
        const validated = validateManagerReport(body);
        if (!validated.ok) return sendJson(res, 400, { error: validated.error });
        const value = validated.value;
        const existing = await supabaseRows("manager_office_reports", "id,report_ref,duplicate_count",
          { fingerprint: "eq." + value.fingerprint, status: "in.(pending_manager,approved)" }, null, 1);
        if (existing.length) {
          const previous = existing[0];
          const updated = await supabasePatchReturning("manager_office_reports",
            { id: "eq." + previous.id, status: "in.(pending_manager,approved)" },
            { duplicate_count: Number(previous.duplicate_count || 1) + 1, updated_at: new Date().toISOString() });
          return sendJson(res, 200, { report: updated[0] || previous, duplicate: true });
        }
        const reportRef = "PZ-" + randomBytes(5).toString("hex").toUpperCase();
        const inserted = await supabaseInsert("manager_office_reports", {
          ...value, report_ref: reportRef, status: "pending_manager"
        });
        return sendJson(res, 201, { report: inserted[0], duplicate: false });
      }
      const managerDecision = path.match(new RegExp("^/api/office/manager/reports/([0-9a-f-]{36})/(approve|reject)$", "i"));
      if (req.method === "POST" && managerDecision) {
        assertSameOrigin(req);
        const body = await readJson(req, 4096);
        const decision = managerDecision[2] === "approve" ? "approved" : "rejected";
        const now = new Date().toISOString();
        const updated = await supabasePatchReturning("manager_office_reports", {
          id: "eq." + managerDecision[1], status: "eq.pending_manager"
        }, {
          status: decision, decision_note: String(body.note || "").trim().slice(0, 1000) || null,
          decided_by: username, decided_at: now, updated_at: now
        });
        if (updated.length !== 1) return sendJson(res, 409, { error: "التقرير غير موجود أو سبق اتخاذ قرار بشأنه." });
        return sendJson(res, 200, { report: updated[0],
          note: decision === "approved"
            ? "سُجلت موافقة المدير فقط. لم يُنفذ أي إصلاح أو تغيير تشغيلي."
            : "سُجل رفض التقرير. لم يُنفذ أي إجراء." });
      }
      if (req.method === "GET" && path === "/api/stores") {
        const stores = await getStores();
        return sendJson(res, 200, { stores, generatedAt: new Date().toISOString(), source: "Supabase cloud relay projections; counts are snapshots, not local PostgreSQL totals." });
      }
      if (req.method === "GET" && path === "/api/reports") {
        return sendJson(res, 200, { stores: await getReports(), generatedAt: new Date().toISOString() });
      }
      if (req.method === "GET" && path === "/api/connections") {
        return sendJson(res, 200, await getConnections());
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