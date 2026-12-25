import { createServer } from "node:http";
import { createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL(".", import.meta.url));
const PUBLIC = resolve(ROOT, "public");
const COOKIE = "__Host-payzina_admin";
const SESSION_SECONDS = 8 * 60 * 60;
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

function makeSession(username, secret) {
  const payload = Buffer.from(JSON.stringify({ sub: username, exp: Math.floor(Date.now() / 1000) + SESSION_SECONDS, nonce: randomBytes(12).toString("hex") })).toString("base64url");
  return `${payload}.${sign(payload, secret)}`;
}

function validSession(token, secret, username) {
  if (!token || typeof token !== "string") return false;
  const [payload, signature, extra] = token.split(".");
  if (!payload || !signature || extra) return false;
  if (!safeEqual(sign(payload, secret), signature)) return false;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return data.sub === username && Number.isInteger(data.exp) && data.exp > Math.floor(Date.now() / 1000);
  } catch {
    return false;
  }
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

function rateLimit() {
  const key = "admin-login";
  const now = Date.now();
  const current = attempts.get(key) || { count: 0, reset: now + 15 * 60_000 };
  if (now > current.reset) { current.count = 0; current.reset = now + 15 * 60_000; }
  current.count += 1;
  attempts.set(key, current);
  return current.count <= 8;
}

async function supabaseRows(table, select, filters = {}, order = null, limit = 1000) {
  const base = required("SUPABASE_URL").replace(/\/$/, "");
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
    return {
      ...store,
      metrics: snapshotMetrics(snapshotByStore.get(store.store_id)),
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
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(storeId)) return null;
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
    users: accounts.map(row => ({ username: row.username, displayName: row.display_name, active: row.active, syncedAt: row.synced_at })),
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

  return createServer(async (req, res) => {
    try {
      const path = new URL(req.url, "http://localhost").pathname;
      const cookies = parseCookies(req.headers.cookie);
      const authenticated = validSession(cookies[COOKIE], sessionSecret, username);

      if (req.method === "GET" && path === "/api/health") return sendJson(res, 200, { ok: true });
      if (req.method === "POST" && path === "/api/login") {
        assertSameOrigin(req);
        if (!rateLimit()) return sendJson(res, 429, { error: "محاولات كثيرة. حاول بعد 15 دقيقة." });
        const body = await readJson(req);
        const validUser = safeEqual(body.username || "", username);
        const validPass = verifyPassword(body.password || "", passwordHash);
        if (!validUser || !validPass) return sendJson(res, 401, { error: "اسم المستخدم أو كلمة المرور غير صحيحة." });
        attempts.delete("admin-login");
        const token = makeSession(username, sessionSecret);
        return sendJson(res, 200, { ok: true }, { "set-cookie": `${COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_SECONDS}` });
      }
      if (req.method === "POST" && path === "/api/logout") {
        assertSameOrigin(req);
        return sendJson(res, 200, { ok: true }, { "set-cookie": `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0` });
      }
      if (req.method === "GET" && path === "/api/me") return sendJson(res, 200, { authenticated });
      if (!authenticated) return sendJson(res, 401, { error: "يلزم تسجيل الدخول." });
      if (req.method === "GET" && path === "/api/stores") {
        const stores = await getStores();
        return sendJson(res, 200, { stores, generatedAt: new Date().toISOString(), source: "Supabase cloud relay projections; counts are snapshots, not local PostgreSQL totals." });
      }
      if (req.method === "GET" && path === "/api/connections") {
        return sendJson(res, 200, await getConnections());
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
      "content-security-policy": "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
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