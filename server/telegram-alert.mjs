// Sends short alerts to Telegram. Credentials come only from environment (.env on the PC).
const MAX_TEXT = 300;
const DEDUPE_MS = 5 * 60 * 1000;
const recent = new Map();

export function sanitizeAlertText(text) {
  // Keep it short and free of anything that looks like a secret or a connection string.
  return String(text || '')
    .replace(/[A-Za-z]+:\/\/[^\s]+/g, '[رابط مخفي]')
    .replace(/\b\d{6,}:[A-Za-z0-9_-]{20,}\b/g, '[مفتاح مخفي]')
    .replace(/(password|token|secret|key)\s*[=:]\s*\S+/gi, '$1=[مخفي]')
    .slice(0, MAX_TEXT);
}

export function alertConfig(env = process.env) {
  const token = String(env.TELEGRAM_BOT_TOKEN || '').trim();
  const chatId = String(env.TELEGRAM_CHAT_ID || '').trim();
  return token && chatId ? { token, chatId } : null;
}

export async function sendTelegramAlert(text, { env = process.env, fetchImpl = fetch, now = Date.now() } = {}) {
  const config = alertConfig(env);
  if (!config) return { sent: false, reason: 'not-configured' };
  const message = sanitizeAlertText(text);
  const last = recent.get(message);
  if (last !== undefined && now - last < DEDUPE_MS) return { sent: false, reason: 'deduplicated' };
  recent.set(message, now);
  try {
    const res = await fetchImpl(`https://api.telegram.org/bot${config.token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: config.chatId, text: `🖥️ Bazaar\n${message}` }),
      signal: AbortSignal.timeout(8000),
    });
    return { sent: res.ok, reason: res.ok ? 'ok' : `http-${res.status}` };
  } catch {
    // Never log the token or the URL; only say that sending failed.
    return { sent: false, reason: 'network' };
  }
}

export function resetAlertDedupe() { recent.clear(); }
