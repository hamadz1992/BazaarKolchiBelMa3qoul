import { createHash } from "node:crypto";

export const MANAGER_AGENTS = Object.freeze({
  bazaar_sync: { name: "بزار كل شيء بالمعقول", role: "مراقب اتصال ومزامنة المحل", scope: "بزار كل شيء بالمعقول فقط" },
  store_dev_sync: { name: "محل تطوير", role: "مراقب مستقل لاتصال ومزامنة المحل", scope: "بزار كل شيء بالمعقول فقط" },
  security: { name: "الأمن", role: "مراقبة أمن البرنامج والأجهزة والسحابة", scope: "قراءة وفحص فقط؛ الإصلاح بموافقة المدير" },
  issue_detection: { name: "اكتشاف المشاكل", role: "تشخيص مشاكل الكمبيوتر والهاتف والسحابة", scope: "تشخيص واقتراح؛ الإصلاح بموافقة المدير" }
});

export function validateManagerReport(body = {}) {
  const agentId = String(body.agentId || "");
  const agent = MANAGER_AGENTS[agentId];
  const title = typeof body.title === "string" ? body.title.trim() : "";
  const details = typeof body.details === "string" ? body.details.trim() : "";
  const suggestion = typeof body.suggestion === "string" ? body.suggestion.trim() : "";
  const severity = String(body.severity || "warning");
  const category = String(body.category || "general").slice(0, 60);
  const source = String(body.source || "").trim().slice(0, 160);
  if (!agent) return { ok: false, error: "الوكيل غير معروف." };
  if (!title || title.length > 180 || !details || details.length > 5000 || suggestion.length > 3000) {
    return { ok: false, error: "عنوان التقرير أو تفاصيله غير صالحة." };
  }
  if (!["info", "warning", "critical"].includes(severity)) return { ok: false, error: "درجة الخطورة غير صالحة." };
  if ((agentId === "bazaar_sync" || agentId === "store_dev_sync") && source !== "بزار كل شيء بالمعقول") {
    return { ok: false, error: "هذا الوكيل مخوّل بمراقبة محل بزار كل شيء بالمعقول فقط." };
  }
  const fingerprint = createHash("sha256").update([agentId, category, source, title, details].join("\n")).digest("hex");
  return { ok: true, value: { agent_id: agentId, agent_name: agent.name, category, source, title, details, suggestion, severity, fingerprint } };
}
