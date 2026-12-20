// Row-level changes between two store snapshots.
// The Windows server keeps an identical copy in server/snapshot-delta.mjs
// (a test compares them); the phone repeats rowKey() in mobile.js.
export const COLLECTIONS = [
  "products", "customers", "sales", "debtors", "expenses", "returns", "customerPayments",
  "inventoryMovements", "categories", "units", "favoriteProducts", "payments", "cashSessions",
  "cashMovements", "suppliers", "supplierDebts", "supplierPayments", "saleRevisions", "productBarcodes"
];
const MAX_REMOVED = 5000;

// Stable text form: the cloud database reorders object keys.
export function canonical(value) {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value && typeof value === "object") {
    return "{" + Object.keys(value).filter(k => value[k] !== undefined).sort()
      .map(k => JSON.stringify(k) + ":" + canonical(value[k])).join(",") + "}";
  }
  return JSON.stringify(value ?? null);
}

export function rowKey(name, row) {
  if (name === "productBarcodes") return row?.product_id + "|" + row?.barcode;
  if (name === "favoriteProducts") return row?.user_id + "|" + row?.product?.id;
  const id = row?.id ?? row?.customer_id;
  return id == null ? canonical(row) : String(id);
}

export function diffSnapshot(previous, next) {
  const changes = {};
  for (const name of COLLECTIONS) {
    const before = new Map((previous?.[name] || []).map(row => [rowKey(name, row), canonical(row)]));
    const upsert = [];
    for (const row of next?.[name] || []) {
      const key = rowKey(name, row);
      if (before.get(key) !== canonical(row)) upsert.push(row);
      before.delete(key);
    }
    if (upsert.length || before.size) changes[name] = { upsert, remove: [...before.keys()] };
  }
  return changes;
}

export function applyChanges(previous, changes) {
  const next = { ...previous };
  for (const name of COLLECTIONS) {
    const change = changes?.[name];
    if (!change) continue;
    const rows = new Map((previous?.[name] || []).map(row => [rowKey(name, row), row]));
    for (const key of change.remove || []) rows.delete(String(key));
    for (const row of change.upsert || []) rows.set(rowKey(name, row), row);
    next[name] = [...rows.values()];
  }
  return next;
}

// Remembers in which snapshot version each row last changed or disappeared.
export function trackVersions(previousMeta, changes, version) {
  const fresh = { base: version, changed: {}, removed: {} };
  if (!previousMeta) return fresh;
  const meta = { base: previousMeta.base, changed: { ...previousMeta.changed }, removed: { ...previousMeta.removed } };
  for (const [name, change] of Object.entries(changes)) {
    const changed = { ...meta.changed[name] }, removed = { ...meta.removed[name] };
    for (const row of change.upsert) { const key = rowKey(name, row); changed[key] = version; delete removed[key]; }
    for (const key of change.remove) { removed[key] = version; delete changed[key]; }
    meta.changed[name] = changed;
    meta.removed[name] = removed;
  }
  const total = Object.values(meta.removed).reduce((sum, keys) => sum + Object.keys(keys).length, 0);
  return total > MAX_REMOVED ? fresh : meta;
}

// null means the client is too old (or unknown) and needs the full copy.
export function changesSince(meta, rows, name, since) {
  if (!meta || !Number.isSafeInteger(since) || since < meta.base) return null;
  const changed = meta.changed[name] || {}, removed = meta.removed[name] || {};
  return {
    upsert: rows.filter(row => (changed[rowKey(name, row)] || 0) > since),
    remove: Object.keys(removed).filter(key => removed[key] > since),
    count: rows.length
  };
}


