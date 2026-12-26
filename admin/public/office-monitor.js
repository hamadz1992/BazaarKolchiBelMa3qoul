// Rule-based sync/device monitor. Read-only, no AI: evaluates the data the admin API already returns.
(function (root) {
  "use strict";
  const HOUR = 3600000;
  const LIMITS = Object.freeze({ warnHours: 24, criticalHours: 72, phoneHours: 72 });
  const age = (value, now) => {
    const time = value ? new Date(value).getTime() : NaN;
    return Number.isFinite(time) ? Math.max(0, now - time) / HOUR : null;
  };
  const span = hours => hours >= 48 ? Math.floor(hours / 24) + " يوم" : Math.floor(hours) + " ساعة";

  function evaluate(stores, devices, now = Date.now()) {
    const alerts = [];
    for (const store of stores || []) {
      if (store.status !== "active") continue;
      const name = store.display_name || store.store_key || "متجر بلا اسم";
      const upload = age(store.metrics && store.metrics.snapshotUpdatedAt, now);
      if (upload === null) {
        alerts.push({ level: "critical", store: name, message: "لم يصل أي رفع من كمبيوتر المحل." });
      } else if (upload >= LIMITS.warnHours) {
        alerts.push({ level: upload >= LIMITS.criticalHours ? "critical" : "warn", store: name, message: "آخر رفع للبيانات منذ " + span(upload) + "." });
      }
      for (const device of devices || []) {
        if (device.storeId !== store.store_id || !["approved", "active"].includes(device.status)) continue;
        const seen = age(device.lastSeenAt, now);
        if (seen !== null && seen >= LIMITS.phoneHours) {
          alerts.push({ level: "warn", store: name, message: "هاتف مرتبط لم يتصل منذ " + span(seen) + "." });
        }
      }
    }
    return alerts.sort((a, b) => (a.level === "critical" ? 0 : 1) - (b.level === "critical" ? 0 : 1));
  }

  root.PayZinaMonitor = Object.freeze({ evaluate, LIMITS });
})(globalThis);
