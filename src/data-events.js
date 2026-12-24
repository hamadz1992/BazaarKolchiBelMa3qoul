export const DATA_DOMAINS = Object.freeze({
  SALES: 'sales',
  INVENTORY: 'inventory',
  CUSTOMERS: 'customers',
  EXPENSES: 'expenses',
  PRODUCTS: 'products',
  REPORTS: 'reports'
});

const CHANNEL = 'bazaar-data-changed';
const LOCAL_SOURCE_ID = `bazaar-${Date.now()}-${Math.floor(Math.random() * 1e9)}`;

function normalizeDomains(domains) {
  const list = Array.isArray(domains) ? domains : [domains];
  return [...new Set(list.filter(Boolean).map(String))];
}

export function emitDataChanged(domains, meta = {}) {
  const payload = { domains: normalizeDomains(domains), at: Date.now(), ...meta, sourceId: LOCAL_SOURCE_ID };
  try { window.dispatchEvent(new CustomEvent('bazaar:data-changed', { detail: payload })); } catch {}
  try { window.desktopAPI?.notifyDataChanged?.(payload.domains, payload); } catch {}
  // Electron IPC is the cross-window transport. Avoid also broadcasting through
  // BroadcastChannel, which causes duplicate refreshes in desktop renderers.
  try {
    if (!window.desktopAPI?.notifyDataChanged && 'BroadcastChannel' in window) {
      window.__bazaarDataChannel ??= new BroadcastChannel(CHANNEL);
      window.__bazaarDataChannel?.postMessage(payload);
    }
  } catch {}
  return payload;
}

export function subscribeDataChanged(callback, options = {}) {
  if (typeof callback !== 'function') return () => {};
  const includeLocal = options?.includeLocal === true;
  const deliver = (event, allowLocal = false) => {
    const payload = event?.detail || event?.data || {};
    // Same-renderer events may be useful to sibling views; cross-window echoes
    // from this renderer are still ignored to avoid duplicate refreshes.
    if (!allowLocal && payload?.sourceId === LOCAL_SOURCE_ID) return;
    callback(payload);
  };
  const localHandler = event => deliver(event, includeLocal);
  const remoteHandler = event => deliver(event, false);
  window.addEventListener('bazaar:data-changed', localHandler);
  const removeDesktop = window.desktopAPI?.onDataChanged?.(remoteHandler) || (() => {});
  let channel = null;
  try {
    // Browser-only cross-tab fallback. Electron uses IPC to avoid duplicate events.
    if (!window.desktopAPI?.notifyDataChanged && 'BroadcastChannel' in window) {
      channel = new BroadcastChannel(CHANNEL);
      channel.onmessage = remoteHandler;
    }
  } catch {}
  return () => {
    window.removeEventListener('bazaar:data-changed', localHandler);
    try { removeDesktop?.(); } catch {}
    try { channel?.close(); } catch {}
  };
}

export function affectsDomains(event, domains) {
  const changed = new Set(normalizeDomains(event?.domains));
  return normalizeDomains(domains).some((domain) => changed.has(domain));
}
