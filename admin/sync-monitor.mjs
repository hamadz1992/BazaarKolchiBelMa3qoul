const SENSITIVE_ACTION_PATTERNS = [
  /\b(delete|remove|restart|replay|resend|retry|resync|write|update|modify|change|create|send|approve|reject|disable|enable|suspend|activate|reset|refund|pay|transfer|purchase|publish|deploy|execute)\b/i,
  /(مزامنة\s+الآن|احذف|حذف|امسح|مسح|أعد\s*إرسال|اعادة\s*ارسال|إعادة\s*إرسال|أعد\s*تشغيل|اعادة\s*تشغيل|إعادة\s*تشغيل|أعد\s*المزامنة|اعادة\s*المزامنة|إعادة\s*المزامنة|أرسل|ارسل|إرسال|ارسال|اعتمد|اعتماد|ارفض|رفض|عطّل|تعطيل|فعّل|تفعيل|أوقف|ايقاف|إيقاف|شغّل|تشغيل|عدّل|تعديل|غيّر|تغيير|أنشئ|إنشاء|ادفع|دفع|حوّل|تحويل|اشتر|شراء|انشر|نشر|انفذ|تنفيذ|نفّذ|إلغاء|الغاء)/i
];

export function classifySyncTask(taskText) {
  const text = String(taskText || "").trim();
  return SENSITIVE_ACTION_PATTERNS.some(pattern => pattern.test(text))
    ? "sensitive_action"
    : "analysis";
}

export function validateSyncTaskInput(body = {}) {
  const taskText = typeof body.taskText === "string" ? body.taskText.trim() : "";
  if (!taskText || taskText.length > 2000) {
    return { ok: false, error: "اكتب وصفاً للمهمة لا يتجاوز 2000 حرف." };
  }
  if (body.agentId !== "sync") {
    return { ok: false, error: "هذا الإصدار يتيح إنشاء مهام لمراقب المزامنة فقط." };
  }
  if (!["both", "financial", "operational"].includes(body.priority)) {
    return { ok: false, error: "أولوية المهمة غير صالحة." };
  }
  return {
    ok: true,
    value: {
      agent_id: "sync",
      task_text: taskText,
      priority: body.priority,
      task_kind: classifySyncTask(taskText)
    }
  };
}

export function sanitizeSyncSnapshots(storesPayload, connectionsPayload) {
  const stores = (Array.isArray(storesPayload) ? storesPayload : []).slice(0, 100).map(store => ({
    name: String(store.display_name || store.store_key || "متجر بلا اسم").slice(0, 160),
    status: String(store.status || "unknown").slice(0, 32),
    updatedAt: store.updated_at || null,
    devicesCount: Number(store.devicesCount) || 0,
    activeDevicesCount: Number(store.activeDevicesCount) || 0,
    snapshot: {
      version: store.metrics?.snapshotVersion ?? null,
      updatedAt: store.metrics?.snapshotUpdatedAt ?? null,
      source: store.metrics?.source || "cloud_snapshot"
    }
  }));
  const devices = (Array.isArray(connectionsPayload?.devices) ? connectionsPayload.devices : []).slice(0, 300).map(device => ({
    storeName: String(device.storeName || "متجر غير معروف").slice(0, 160),
    platform: String(device.platform || "unknown").slice(0, 40),
    appVersion: String(device.appVersion || "").slice(0, 40),
    status: String(device.status || "unknown").slice(0, 40),
    lastSeenAt: device.lastSeenAt || null
  }));
  const events = (Array.isArray(connectionsPayload?.recentSyncEvents) ? connectionsPayload.recentSyncEvents : []).slice(0, 200).map(event => ({
    storeName: String(event.storeName || "متجر غير معروف").slice(0, 160),
    eventType: String(event.eventType || "unknown").slice(0, 80),
    entityType: String(event.entityType || "unknown").slice(0, 80),
    receivedAt: event.receivedAt || null,
    appliedAt: event.appliedAt || null
  }));
  return {
    generatedAt: connectionsPayload?.generatedAt || storesPayload?.generatedAt || null,
    stores,
    devices,
    recentSyncEvents: events
  };
}

export function extractOpenAIResponseText(payload) {
  if (typeof payload?.output_text === "string" && payload.output_text.trim()) {
    return payload.output_text.trim();
  }
  const chunks = [];
  for (const item of Array.isArray(payload?.output) ? payload.output : []) {
    for (const content of Array.isArray(item?.content) ? item.content : []) {
      if (content?.type === "output_text" && typeof content.text === "string") chunks.push(content.text);
    }
  }
  return chunks.join("\n").trim();
}

export function analyzeSyncSnapshot(task, snapshot, now = new Date().toISOString()) {
  const stores = Array.isArray(snapshot?.stores) ? snapshot.stores : [];
  const devices = Array.isArray(snapshot?.devices) ? snapshot.devices : [];
  const events = Array.isArray(snapshot?.recentSyncEvents) ? snapshot.recentSyncEvents : [];
  const staleStores = stores.filter(store => {
    const timestamp = store.snapshot?.updatedAt ? new Date(store.snapshot.updatedAt).getTime() : NaN;
    return !Number.isFinite(timestamp) || new Date(now).getTime() - timestamp >= 24 * 60 * 60 * 1000;
  });
  const inactiveStores = stores.filter(store => store.status !== "active");
  const lines = [
    "تقرير محلي مجاني — محرك قواعد دون اتصال بخدمات ذكاء اصطناعي مدفوعة.",
    "المهمة المطلوبة: " + String(task?.task_text || "فحص المزامنة"),
    "وقت قراءة Cloud Relay: " + (snapshot?.generatedAt || now),
    "عدد المتاجر في اللقطة: " + stores.length,
    "عدد الأجهزة: " + devices.length,
    "أحداث المزامنة المعروضة: " + events.length,
    "متاجر لم يصل منها رفع خلال 24 ساعة أو لا تملك توقيت رفع: " + staleStores.length,
    "متاجر حالتها ليست active: " + inactiveStores.length,
    "",
    "ملاحظات الفحص:"
  ];
  if (!stores.length) lines.push("- لا توجد بيانات متاجر كافية لإصدار حكم.");
  if (staleStores.length) lines.push("- المتاجر التي تحتاج مراجعة رفع: " + staleStores.map(store => store.name).join("، "));
  if (inactiveStores.length) lines.push("- المتاجر غير النشطة: " + inactiveStores.map(store => store.name).join("، "));
  if (!staleStores.length && !inactiveStores.length && stores.length) lines.push("- لم ترصد القواعد مشكلة رفع واضحة في اللقطة الحالية.");
  lines.push("", "حدود التقرير: هذه قراءة لآخر إسقاط وصل إلى Cloud Relay وليست اتصالاً مباشراً بقاعدة Windows. لا يمكن استنتاج حالة جهاز غير متصل دون Heartbeat حديث.");
  return lines.join("\\n");
}
