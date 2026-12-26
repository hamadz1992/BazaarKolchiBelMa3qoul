(() => {
  "use strict";
  const providerNames = {
    anthropic: "Anthropic Claude",
    openai: "OpenAI ChatGPT",
    gemini: "Google Gemini",
    ollama: "النماذج المحلية عبر Ollama"
  };
  const agentNames = {
    bazaar_sync: "بزار كل شيء بالمعقول",
    store_dev_sync: "محل تطوير",
    security: "الأمن",
    issue_detection: "اكتشاف المشاكل"
  };
  const authLabels = {
    not_connected: "غير مربوط",
    not_tested: "تم حفظ المفتاح — لم يُفحص",
    authenticated: "المصادقة ناجحة",
    auth_error: "خطأ مصادقة",
    unavailable: "غير متاح حالياً"
  };
  const eventLabels = {
    credential_saved: "حُفظت بيانات اعتماد المزود",
    credential_removed: "حُذفت بيانات اعتماد المزود",
    connection_test: "فحص اتصال",
    route_updated: "تحديث إعدادات توجيه وكيل",
    provider_error: "خطأ مزود",
    task_queued: "مهمة في الانتظار",
    fallback_selected: "اختيار مزود احتياطي"
  };
  const root = document.getElementById("ai-engine-control");
  if (!root) return;
  const runtime = document.getElementById("ai-engine-runtime");
  const cards = document.getElementById("ai-provider-cards");
  const events = document.getElementById("ai-provider-event-list");
  const agentSelect = document.getElementById("ai-agent-select");
  const primarySelect = document.getElementById("ai-primary-provider");
  const fallbackSelect = document.getElementById("ai-fallback-provider");
  const modelInput = document.getElementById("ai-agent-model");
  const autoSwitch = document.getElementById("ai-auto-switch");
  const saveAgent = document.getElementById("ai-save-agent");
  const agentFeedback = document.getElementById("ai-agent-feedback");
  const refresh = document.getElementById("ai-engine-refresh");
  const providerIds = Object.keys(providerNames);
  let state = null;

  function node(tag, className, value) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (value !== undefined) el.textContent = value;
    return el;
  }
  function option(label, value) {
    const item = document.createElement("option");
    item.value = value;
    item.textContent = label;
    return item;
  }
  function api(path, options = {}) {
    return fetch(path, { cache: "no-store", ...options }).then(async response => {
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || "تعذر تنفيذ الطلب.");
      return payload;
    });
  }
  function renderProviderCards() {
    cards.replaceChildren();
    (state?.providers || []).forEach(provider => {
      const card = node("article", "ai-provider-card");
      const header = node("header");
      header.append(node("b", "", provider.name || providerNames[provider.id]));
      header.append(node("span", "ai-provider-state", authLabels[provider.authStatus] || provider.authStatus));
      card.append(header);
      const description = provider.id === "ollama"
        ? "يتطلب بوابة محلية مقترنة وآمنة من جهازك. لا يمكن لـ Railway الاتصال بعنوان localhost على جهازك مباشرة."
        : "يُحفظ المفتاح مشفراً في الخادم. اختبار الاتصال يقرأ قائمة النماذج الرسمية فقط ولا يرسل طلب توليد.";
      card.append(node("p", "", description));
      if (provider.lastFour) card.append(node("p", "", "آخر أربعة أحرف: •••• " + provider.lastFour));
      if (provider.testedAt) card.append(node("p", "", "آخر فحص: " + new Date(provider.testedAt).toLocaleString("ar-DZ")));
      card.append(node("p", "", "أهلية الاستخدام المجاني: غير مثبتة — التوليد متوقف."));
      if (provider.id !== "ollama") {
        const input = node("input");
        input.type = "password";
        input.autocomplete = "new-password";
        input.placeholder = "أدخل مفتاح API الرسمي هنا";
        input.setAttribute("aria-label", "مفتاح " + provider.name);
        input.dataset.providerKey = provider.id;
        const actions = node("div", "ai-provider-actions");
        const save = node("button", "", "حفظ المفتاح المشفر");
        save.type = "button";
        save.addEventListener("click", async () => {
          if (!input.value.trim()) { input.focus(); return; }
          save.disabled = true;
          try {
            await api("/api/ai/providers/" + provider.id + "/credential", {
              method: "POST", headers: { "content-type": "application/json" },
              body: JSON.stringify({ apiKey: input.value })
            });
            input.value = "";
            runtime.textContent = "تم حفظ بيانات الاعتماد في الخادم. نفّذ فحص المصادقة؛ لن يتم تشغيل نموذج.";
            await load();
          } catch (error) {
            runtime.textContent = String(error.message || error);
            runtime.classList.add("ai-engine-error");
          } finally { save.disabled = false; }
        });
        const test = node("button", "", "فحص المصادقة");
        test.type = "button";
        test.disabled = !provider.credentialSaved;
        test.addEventListener("click", async () => {
          test.disabled = true;
          try {
            const result = await api("/api/ai/providers/" + provider.id + "/test", {
              method: "POST", headers: { "content-type": "application/json" }, body: "{}"
            });
            runtime.textContent = result.message;
            runtime.classList.remove("ai-engine-error");
            runtime.classList.add("ai-engine-ok");
            await load();
          } catch (error) {
            runtime.textContent = String(error.message || error);
            runtime.classList.add("ai-engine-error");
            await load();
          } finally { test.disabled = false; }
        });
        const remove = node("button", "", "حذف المفتاح");
        remove.type = "button";
        remove.disabled = !provider.credentialSaved;
        remove.addEventListener("click", async () => {
          if (!window.confirm("هل تريد حذف بيانات اعتماد " + provider.name + " من الخادم؟")) return;
          remove.disabled = true;
          try {
            await api("/api/ai/providers/" + provider.id + "/credential", { method: "DELETE" });
            runtime.textContent = "تم حذف بيانات اعتماد المزود.";
            await load();
          } catch (error) {
            runtime.textContent = String(error.message || error);
            runtime.classList.add("ai-engine-error");
          } finally { remove.disabled = false; }
        });
        actions.append(save, test, remove);
        card.append(input, actions);
      } else {
        card.append(node("p", "", "الحالة: بوابة الجهاز المحلي غير مقترنة. لم يتم إنشاء نفق أو فتح منفذ."));
      }
      cards.append(card);
    });
  }
  function renderAgentSettings() {
    const agent = (state?.agents || []).find(row => row.agent_id === agentSelect.value);
    primarySelect.replaceChildren(option("بدون مزود أساسي", ""));
    fallbackSelect.replaceChildren(option("بدون مزود احتياطي", ""));
    providerIds.forEach(id => {
      primarySelect.append(option(providerNames[id], id));
      fallbackSelect.append(option(providerNames[id], id));
    });
    primarySelect.value = agent?.primary_provider || "";
    fallbackSelect.value = agent?.fallback_provider || "";
    modelInput.value = agent?.model || "";
    autoSwitch.checked = agent?.auto_switch === true;
    agentFeedback.textContent = "إعدادات " + agentNames[agentSelect.value] + " مستقلة عن هوية الوكيل وسجلاته. الحفظ لا يفعّل التوليد.";
  }
  function renderEvents() {
    events.replaceChildren();
    const rows = state?.events || [];
    if (!rows.length) { events.append(node("li", "", "لا توجد أحداث بعد.")); return; }
    rows.forEach(event => {
      const date = event.created_at ? new Date(event.created_at).toLocaleString("ar-DZ") : "";
      const provider = providerNames[event.provider_id] || event.provider_id;
      const agent = event.agent_id ? " • " + (agentNames[event.agent_id] || event.agent_id) : "";
      const result = event.classification ? " • " + event.classification : "";
      events.append(node("li", "", date + " • " + provider + agent + " • " + (eventLabels[event.event_type] || event.event_type) + result));
    });
  }
  async function load() {
    refresh.disabled = true;
    try {
      state = await api("/api/ai/control-center");
      runtime.classList.remove("ai-engine-error");
      runtime.textContent = state.encryptionConfigured
        ? "المحرك في وضع الحماية: حفظ الإعدادات وفحص المصادقة متاحان، لكن لا توجد طلبات توليد حتى الآن. الحصة المجانية لكل مزود غير مثبتة."
        : "يلزم إعداد AI_PROVIDER_ENCRYPTION_KEY في Railway (مفتاح عشوائي 32 بايت بصيغة 64 خانة hex) قبل حفظ مفاتيح المزودين. لا تضع هذا المفتاح في المتصفح.";
      renderProviderCards();
      renderAgentSettings();
      renderEvents();
    } catch (error) {
      runtime.textContent = String(error.message || error) + " — قد يلزم تطبيق migration قاعدة البيانات أولاً بعد أخذ نسخة احتياطية.";
      runtime.classList.add("ai-engine-error");
      cards.replaceChildren();
      events.replaceChildren(node("li", "", "تعذر تحميل سجل المزودين."));
    } finally { refresh.disabled = false; }
  }
  saveAgent.addEventListener("click", async () => {
    saveAgent.disabled = true;
    try {
      const result = await api("/api/ai/agents/" + agentSelect.value, {
        method: "PUT", headers: { "content-type": "application/json" },
        body: JSON.stringify({
          primaryProvider: primarySelect.value || null,
          fallbackProvider: fallbackSelect.value || null,
          model: modelInput.value.trim(),
          autoSwitch: autoSwitch.checked
        })
      });
      agentFeedback.textContent = result.note;
      await load();
    } catch (error) {
      agentFeedback.textContent = String(error.message || error);
      agentFeedback.classList.add("ai-engine-error");
    } finally { saveAgent.disabled = false; }
  });
  agentSelect.addEventListener("change", renderAgentSettings);
  refresh.addEventListener("click", load);
  void load();
})();
