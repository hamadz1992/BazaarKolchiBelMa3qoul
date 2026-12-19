import { query } from './db.mjs';
import { createWatchdogState, evaluateChecks, evaluatePhone, isWithinHours } from './watchdog-core.mjs';
import { sendTelegramAlert, alertConfig } from './telegram-alert.mjs';
import { getPhoneLastSeenAt } from './cloud-account-sync.mjs';

const num = (v, d) => (Number.isFinite(Number(v)) && String(v).trim() !== '' ? Number(v) : d);

async function checkDatabase() {
  try { await query('SELECT 1'); return { key: 'db', label: 'قاعدة البيانات', ok: true, critical: true }; }
  catch { return { key: 'db', label: 'قاعدة البيانات', ok: false, critical: true, text: 'لا تستجيب من الخادم المحلي' }; }
}

async function checkApi(port) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(4000) });
    return { key: 'api', label: 'الخدمة المحلية (API)', ok: res.ok, critical: true, text: res.ok ? '' : `ردت بالحالة ${res.status}` };
  } catch { return { key: 'api', label: 'الخدمة المحلية (API)', ok: false, critical: true, text: 'لا تستجيب' }; }
}

async function checkCloud() {
  const baseUrl = String(process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  if (!baseUrl) return null; // cloud not configured on this PC: nothing to watch
  try {
    const res = await fetch(baseUrl + '/rest/v1/', { signal: AbortSignal.timeout(5000) });
    return { key: 'cloud', label: 'السحابة', ok: res.status < 500, critical: false, text: 'تعذر الوصول إلى السحابة' };
  } catch { return { key: 'cloud', label: 'السحابة', ok: false, critical: false, text: 'تعذر الوصول إلى السحابة. تحقق من الإنترنت' }; }
}

// Phone activity comes from the cloud device record (last authenticated request), not from local sync events.
async function lastPhoneSync() {
  try { return await getPhoneLastSeenAt(); } catch { return null; }
}

export function startWatchdog({ port = 8787, env = process.env } = {}) {
  if (!alertConfig(env)) { console.log('[watchdog] disabled: TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID is not set'); return null; }
  const intervalMs = num(env.WATCHDOG_INTERVAL_MS, 60000);
  const startupDelayMs = num(env.WATCHDOG_STARTUP_DELAY_MS, 60000);
  const silenceMs = num(env.PHONE_SILENCE_MINUTES, 30) * 60000;
  const quietStart = num(env.PHONE_ACTIVE_START_HOUR, 8);
  const quietEnd = num(env.PHONE_ACTIVE_END_HOUR, 22);
  let state = createWatchdogState();
  let stopped = false;

  async function tick() {
    if (stopped) return;
    try {
      const cloud = await checkCloud();
      const results = [await checkDatabase(), await checkApi(port), ...(cloud ? [cloud] : [])];
      const now = Date.now();
      const services = evaluateChecks(state, results, now);
      state = services.state;
      const phone = evaluatePhone(state, {
        lastPhoneSyncAt: await lastPhoneSync(),
        now,
        silenceMs,
        inActiveHours: isWithinHours(new Date(now).getHours(), quietStart, quietEnd),
      });
      state = phone.state;
      for (const alert of [...services.alerts, ...phone.alerts]) {
        const prefix = alert.type === 'down' || alert.type === 'phone_silent' ? (alert.critical ? '🔴 خطر' : '🟡 تنبيه') : '🟢 تعافٍ';
        const time = new Date(now).toLocaleString('ar-DZ', { timeZone: 'Africa/Algiers' });
        await sendTelegramAlert(`${prefix}: ${alert.text}\nالوقت: ${time}`, { env, now });
      }
    } catch (error) {
      console.error('[watchdog] check cycle failed:', error?.message || 'unknown error');
    }
  }

  // Start the interval only after the startup delay, so the first check is never run twice.
  let timer = null;
  const first = setTimeout(() => {
    tick();
    timer = setInterval(() => { tick(); }, intervalMs);
    timer.unref?.();
  }, startupDelayMs);
  first.unref?.();
  console.log('[watchdog] enabled (Telegram alerts)');
  return () => { stopped = true; clearTimeout(first); if (timer) clearInterval(timer); };
}
