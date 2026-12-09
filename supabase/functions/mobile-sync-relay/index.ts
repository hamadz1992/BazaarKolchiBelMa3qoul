const encoder = new TextEncoder();
const ISSUER = "bazaar-pos";
const AUDIENCE = "bazaar-mobile-relay";
const MAX_BODY_BYTES = 1_000_000;
const MAX_BATCH = 500;

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
};

function response(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: corsHeaders });
}

function decodeBase64Url(value: string): Uint8Array {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - normalized.length % 4) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}


function asArrayBuffer(value: Uint8Array): ArrayBuffer {
  const buffer = new ArrayBuffer(value.byteLength);
  new Uint8Array(buffer).set(value);
  return buffer;
}

function decodeJsonPart(value: string): Record<string, unknown> {
  return JSON.parse(new TextDecoder().decode(decodeBase64Url(value)));
}

function encodeBase64Url(value: Uint8Array): string {
  let binary = "";
  for (let offset = 0; offset < value.length; offset += 0x8000) {
    binary += String.fromCharCode(...value.subarray(offset, offset + 0x8000));
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function sha256Hex(value: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value)));
  return Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
}

async function deriveNextRefreshToken(refreshToken: string, storeId: string, deviceId: string): Promise<string> {
  const secret = Deno.env.get("SUPABASE_MOBILE_RELAY_JWT_SECRET") || "";
  if (encoder.encode(secret).length < 32) throw new Error("Relay refresh signer is not configured.");
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const message = "bazaar-mobile-relay-refresh:v1|" + storeId + "|" + deviceId + "|" + refreshToken;
  const digest = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(message)));
  return encodeBase64Url(digest);
}

async function createAccessCredential(userId: string, storeId: string, deviceId: string, permissions: string[]) {
  const secret = Deno.env.get("SUPABASE_MOBILE_RELAY_JWT_SECRET") || "";
  if (encoder.encode(secret).length < 32) throw new Error("Relay signer is not configured.");
  const now = Math.floor(Date.now() / 1000);
  const configured = Number(Deno.env.get("SUPABASE_MOBILE_RELAY_TOKEN_TTL_SECONDS") || 900);
  const ttl = Math.min(3600, Math.max(300, Number.isFinite(configured) && configured > 0 ? Math.floor(configured) : 900));
  const header = encodeBase64Url(encoder.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const payload = encodeBase64Url(encoder.encode(JSON.stringify({
    iss: ISSUER, aud: AUDIENCE, sub: userId, store_id: storeId, device_id: deviceId,
    permissions: [...new Set(permissions)].sort(), iat: now, nbf: now - 5, exp: now + ttl
  })));
  const unsigned = header + "." + payload;
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(unsigned)));
  return { token: unsigned + "." + encodeBase64Url(signature), expiresAt: new Date((now + ttl) * 1000).toISOString() };
}

async function rotateDeviceCredential(body: Record<string, unknown>) {
  const storeId = String(body.storeId || "");
  const deviceId = String(body.deviceId || "");
  const refreshToken = String(body.refreshToken || "");
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(storeId) ||
      !/^[A-Za-z0-9._:-]{8,120}$/.test(deviceId) ||
      !/^[A-Za-z0-9_-]{40,64}$/.test(refreshToken)) {
    return response(401, { error: "Invalid or expired refresh credential." });
  }
  // Deterministic derivation makes a retried request return the same rotated
  // secret during the database's short previous-token grace window.
  const nextRefreshToken = await deriveNextRefreshToken(refreshToken, storeId, deviceId);
  const [currentHash, nextHash] = await Promise.all([
    sha256Hex(refreshToken), sha256Hex(nextRefreshToken)
  ]);
  const rotated = await relayFetch("rpc/rotate_mobile_relay_refresh_token", {
    method: "POST",
    body: JSON.stringify({
      p_store_id: storeId, p_device_id: deviceId,
      p_current_hash: currentHash, p_next_hash: nextHash
    })
  });
  if (!Array.isArray(rotated) || rotated.length !== 1 ||
      typeof rotated[0].user_id !== "string" || !Array.isArray(rotated[0].permissions) ||
      rotated[0].permissions.some((permission: unknown) => typeof permission !== "string")) {
    return response(401, { error: "Invalid or expired refresh credential." });
  }
  const access = await createAccessCredential(rotated[0].user_id, storeId, deviceId, rotated[0].permissions);
  const supabaseUrl = (Deno.env.get("SUPABASE_URL") || "").replace(/\/$/, "");
  if (!supabaseUrl.startsWith("https://")) throw new Error("Relay URL is not configured.");
  return response(200, {
    ...access, refreshToken: nextRefreshToken, storeId, deviceId,
    relayUrl: supabaseUrl + "/functions/v1/mobile-sync-relay"
  });
}

async function verifyToken(token: string) {
  const secret = Deno.env.get("SUPABASE_MOBILE_RELAY_JWT_SECRET") || "";
  if (encoder.encode(secret).length < 32) throw new Error("Relay verifier is not configured.");
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("Invalid token.");
  const header = decodeJsonPart(parts[0]);
  const claims = decodeJsonPart(parts[1]);
  if (header.alg !== "HS256" || header.typ !== "JWT") throw new Error("Invalid token header.");

  const key = await crypto.subtle.importKey(
    "raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]
  );
  const valid = await crypto.subtle.verify(
    "HMAC", key, asArrayBuffer(decodeBase64Url(parts[2])), encoder.encode(parts[0] + "." + parts[1])
  );
  const now = Math.floor(Date.now() / 1000);
  if (!valid || claims.iss !== ISSUER || claims.aud !== AUDIENCE ||
      typeof claims.sub !== "string" || typeof claims.store_id !== "string" ||
      typeof claims.device_id !== "string" || !Array.isArray(claims.permissions) ||
      !Number.isFinite(Number(claims.exp)) || Number(claims.exp) <= now ||
      !Number.isFinite(Number(claims.iat)) || Number(claims.iat) > now + 60 ||
      Number(claims.exp) - Number(claims.iat) > 24 * 60 * 60 ||
      Number(claims.nbf || 0) > now + 5 ||
      (claims.permissions as unknown[]).some((permission) => typeof permission !== "string")) {
    throw new Error("Invalid or expired token.");
  }
  return claims;
}

const EVENT_PERMISSION: Record<string, string> = {
  "product.created": "products.create",
  "product.updated": "products.update",
  "product.price_updated": "products.update",
  "product.deleted": "products.delete",
  "category.created": "products.create",
  "category.updated": "products.update",
  "category.deactivated": "products.delete",
  "unit.created": "products.create",
  "unit.updated": "products.update",
  "unit.deactivated": "products.delete",
  "customer.created": "customers.create",
  "customer.updated": "customers.update",
  "customer.activated": "customers.update",
  "customer.deactivated": "customers.update",
  "stock.adjusted": "inventory.adjust",
  "customer_payment.created": "customers.payment",
  "customer_payment.updated": "customers.payment",
  "customer_payment.deleted": "customers.payment",
  "expense.created": "expenses.create",
  "expense.cancelled": "expenses.delete",
  "return.created": "sales.return",
  "product.returned": "sales.return",
  "sale.created": "sales.create",
  "sale.updated": "sales.update",
  "sale.cancelled": "sales.cancel",
};

const EVENT_ENTITY_TYPE: Record<string, string> = {
  "product.created": "product", "product.updated": "product",
  "product.price_updated": "product", "product.deleted": "product",
  "category.created": "category", "category.updated": "category", "category.deactivated": "category",
  "unit.created": "unit", "unit.updated": "unit", "unit.deactivated": "unit",
  "customer.created": "customer", "customer.updated": "customer",
  "customer.activated": "customer", "customer.deactivated": "customer",
  "stock.adjusted": "inventory_adjustment",
  "customer_payment.created": "customer_payment",
  "customer_payment.updated": "customer_payment",
  "customer_payment.deleted": "customer_payment",
  "expense.created": "expense", "expense.cancelled": "expense",
  "return.created": "return", "product.returned": "return",
  "sale.created": "sale", "sale.updated": "sale", "sale.cancelled": "sale",
};

function hasPermission(claims: Record<string, unknown>, permission: string) {
  return (claims.permissions as unknown[]).includes(permission);
}

async function relayFetch(path: string, init: RequestInit = {}) {
  const url = Deno.env.get("SUPABASE_URL") || "";
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  if (!url || !key) throw new Error("Relay service is not configured.");
  const result = await fetch(url.replace(/\/$/, "") + "/rest/v1/" + path, {
    ...init,
    headers: {
      apikey: key,
      Authorization: "Bearer " + key,
      "Content-Type": "application/json",
      ...(init.headers || {}),
    },
  });
  const text = await result.text();
  if (!result.ok) throw new Error("Relay storage request failed (" + result.status + ").");
  return text ? JSON.parse(text) : null;
}

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return response(405, { error: "Method not allowed." });

  let authenticated = false;
  try {
    const declaredLength = Number(request.headers.get("content-length") || 0);
    if (declaredLength > MAX_BODY_BYTES) return response(413, { error: "Request too large." });
    const raw = await request.text();
    if (encoder.encode(raw).length > MAX_BODY_BYTES) return response(413, { error: "Request too large." });
    const body = JSON.parse(raw || "{}");
    // Refresh is authenticated by a one-time device secret, not an expired
    // access JWT, so it remains available while the Windows server is offline.
    if (body.action === "refresh") {
      authenticated = true;
      return await rotateDeviceCredential(body);
    }
    const auth = request.headers.get("Authorization") || "";
    if (!auth.startsWith("Bearer ")) return response(401, { error: "Authentication required." });
    const claims = await verifyToken(auth.slice(7).trim());
    authenticated = true;
    if (body.action === "pull") {
      const after = Number(body.after ?? 0);
      const limit = Math.min(MAX_BATCH, Math.max(1, Number(body.limit) || 100));
      if (!Number.isSafeInteger(after) || after < 0) return response(400, { error: "Invalid cursor." });
      const readableTypes: Record<string, string[]> = {
        "products.view": ["product.created", "product.updated", "product.price_updated", "product.deleted", "category.created", "category.updated", "category.deactivated", "unit.created", "unit.updated", "unit.deactivated"],
        "customers.view": ["customer.created", "customer.updated", "customer.activated", "customer.deactivated", "customer_payment.created", "customer_payment.updated", "customer_payment.deleted"],
        "inventory.view": ["stock.adjusted"],
        "sales.view": ["sale.created", "sale.cancelled", "return.created", "product.returned"],
        "expenses.view": ["expense.created", "expense.cancelled"],
      };
      const permittedTypes = [...new Set(
        Object.entries(readableTypes)
          .filter(([permission]) => hasPermission(claims, permission))
          .flatMap(([, types]) => types)
      )];
      // sale.updated contains the full affected customer payment/allocation
      // ledger, so it is visible only to users authorized for both sales and
      // customer financial data.
      if (hasPermission(claims, "sales.view") && hasPermission(claims, "customers.view")) {
        permittedTypes.push("sale.updated");
      }
      if (!permittedTypes.length) {
        const highWater = await relayFetch("sync_events?select=sequence&store_id=eq." +
          encodeURIComponent(String(claims.store_id)) + "&order=sequence.desc&limit=1");
        const cursor = Array.isArray(highWater) && highWater.length
          ? Math.max(after, Number(highWater[0].sequence)) : after;
        return response(200, { events: [], nextCursor: cursor });
      }
      const params = new URLSearchParams({
        select: "store_id,device_id,operation_id,sequence,entity_type,entity_id,event_type,schema_version,aggregate_version,payload,actor_user_id,created_at",
        store_id: "eq." + String(claims.store_id),
        sequence: "gt." + String(after),
        device_id: "neq." + String(claims.device_id),
        event_type: "in.(" + permittedTypes.join(",") + ")",
        order: "sequence.asc",
        limit: String(limit),
      });
      const events = await relayFetch("sync_events?" + params.toString());
      let nextCursor = Array.isArray(events) && events.length
        ? Math.max(after, ...events.map((event: Record<string, unknown>) => Number(event.sequence)))
        : after;
      if (!Array.isArray(events) || events.length < limit) {
        const highWater = await relayFetch("sync_events?select=sequence&store_id=eq." +
          encodeURIComponent(String(claims.store_id)) + "&order=sequence.desc&limit=1");
        if (Array.isArray(highWater) && highWater.length) {
          nextCursor = Math.max(nextCursor, Number(highWater[0].sequence));
        }
      }
      return response(200, { events, nextCursor });
    }

    if (body.action === "append") {
      const event = body.event || {};
      const permission = EVENT_PERMISSION[String(event.event_type || "")];
      if (!permission || !hasPermission(claims, permission)) {
        return response(403, { error: "This event is not permitted for this account." });
      }
      if (String(event.entity_type || "") !== EVENT_ENTITY_TYPE[String(event.event_type || "")] ||
          String(event.device_id || "") !== String(claims.device_id) ||
          String(event.store_id || "") !== String(claims.store_id) ||
          String(event.actor_user_id || "") !== String(claims.sub) ||
          !String(event.operation_id || "").trim() ||
          !String(event.entity_type || "").trim() ||
          !String(event.event_type || "").trim() ||
          !event.payload || typeof event.payload !== "object" || Array.isArray(event.payload)) {
        return response(400, { error: "Invalid event envelope." });
      }
      const inserted = await relayFetch("rpc/append_sync_event", {
        method: "POST",
        body: JSON.stringify({
          p_store_id: claims.store_id,
          p_device_id: claims.device_id,
          p_operation_id: String(event.operation_id).slice(0, 160),
          p_entity_type: String(event.entity_type).slice(0, 80),
          p_entity_id: event.entity_id == null ? null : String(event.entity_id).slice(0, 160),
          p_event_type: String(event.event_type).slice(0, 80),
          p_schema_version: Math.max(1, Number(event.schema_version) || 1),
          p_aggregate_version: event.aggregate_version == null ? null : String(event.aggregate_version),
          p_payload: event.payload,
          p_actor_user_id: claims.sub,
          p_created_at: event.created_at || null,
        }),
      });
      if (!Array.isArray(inserted) || inserted.length !== 1) {
        return response(502, { error: "Relay did not confirm the operation." });
      }
      return response(200, { event: inserted[0], duplicateOrApplied: true });
    }

    return response(400, { error: "Unsupported action." });
  } catch (_error) {
    return response(authenticated ? 503 : 401, {
      error: authenticated ? "Relay temporarily unavailable." : "Request rejected."
    });
  }
});
