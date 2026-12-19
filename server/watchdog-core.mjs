// Pure decision logic for the health watchdog. No I/O here, so it can be tested directly.

export const FAILURES_BEFORE_ALERT = 2;

export function createWatchdogState() {
  return { services: {}, phoneSilent: false };
}

// results: [{ key, label, ok, critical, text }]
// Returns the new state and the alerts to send. Each alert is sent once per transition.
export function evaluateChecks(state, results, now) {
  const next = { services: { ...state.services }, phoneSilent: state.phoneSilent };
  const alerts = [];
  for (const r of results) {
    if (r.key === 'phone') continue; // handled by evaluatePhone
    const prev = next.services[r.key] || { failures: 0, downSince: null, alerted: false };
    if (r.ok) {
      if (prev.alerted) {
        const downMs = now - prev.downSince;
        alerts.push({ type: 'recovered', key: r.key, label: r.label, critical: r.critical, text: `عادت الخدمة: ${r.label}. مدة الانقطاع ${formatDuration(downMs)}` });
      }
      next.services[r.key] = { failures: 0, downSince: null, alerted: false };
    } else {
      const failures = prev.failures + 1;
      const downSince = prev.downSince ?? now;
      let alerted = prev.alerted;
      if (!alerted && failures >= FAILURES_BEFORE_ALERT) {
        alerted = true;
        alerts.push({ type: 'down', key: r.key, label: r.label, critical: r.critical, text: `تعطل: ${r.label}. ${r.text || ''}`.trim() });
      }
      next.services[r.key] = { failures, downSince, alerted };
    }
  }
  return { state: next, alerts };
}

// lastPhoneSyncAt: epoch ms or null. inQuietWindow: true when phone alerts are allowed.
export function evaluatePhone(state, { lastPhoneSyncAt, now, silenceMs, inActiveHours }) {
  const next = { ...state };
  const alerts = [];
  // No sync ever recorded means there is no baseline yet, so stay silent. 0 is a valid timestamp.
  if (lastPhoneSyncAt === null || lastPhoneSyncAt === undefined) return { state: next, alerts };
  const silent = now - lastPhoneSyncAt > silenceMs;
  if (silent && inActiveHours && !state.phoneSilent) {
    next.phoneSilent = true;
    alerts.push({ type: 'phone_silent', key: 'phone', critical: false, text: `لم يتصل الهاتف بالسحابة منذ ${formatDuration(now - lastPhoneSyncAt)}. قد يتأخر الاتصال بسبب جدولة المهام وتوفير الطاقة في Android، لذلك لا يُعد هذا التأخر دليلاً قاطعاً على تعطل الهاتف.` });
  } else if (!silent && state.phoneSilent) {
    next.phoneSilent = false;
    alerts.push({ type: 'phone_back', key: 'phone', critical: false, text: 'عادت المزامنة مع الهاتف' });
  }
  return { state: next, alerts };
}

export function formatDuration(ms) {
  const minutes = Math.max(0, Math.round(ms / 60000));
  if (minutes < 60) return `${minutes} دقيقة`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours} ساعة و${rest} دقيقة` : `${hours} ساعة`;
}

export function isWithinHours(hour, startHour, endHour) {
  return hour >= startHour && hour < endHour;
}

// devices: rows from the cloud device list. Only approved Android phones count as "the phone".
export function latestPhoneSeenAt(devices) {
  let latest = null;
  for (const d of Array.isArray(devices) ? devices : []) {
    if (d?.platform !== 'android' || d?.status !== 'approved' || !d?.last_seen_at) continue;
    const t = new Date(d.last_seen_at).getTime();
    if (Number.isFinite(t) && (latest === null || t > latest)) latest = t;
  }
  return latest;
}
