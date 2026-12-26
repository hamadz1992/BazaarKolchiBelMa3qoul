const app = document.getElementById("app");
let refreshTimer = null;
const fmt = value => value == null ? "—" : new Intl.NumberFormat("ar-DZ").format(value);
const dt = value => value ? new Date(value).toLocaleString("ar-DZ") : "لم يسجل";
const statusText = value => ({active:"نشط",archived:"مؤرشف",pending:"قيد التسجيل",approved:"مقبول",rejected:"مرفوض"}[value] || value || "غير معروف");
const esc = value => String(value ?? "").replace(/[&<>"']/g, ch => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[ch]));
async function api(path, options={}) {
  const response = await fetch(path, {cache:"no-store", ...options, headers:{"content-type":"application/json", ...(options.headers||{})}});
  const body = await response.json().catch(()=>({}));
  if (response.status === 403 && body.setupRequired) {
    const error = new Error(body.error || "يلزم إكمال إعداد Authenticator.");
    error.code = "MFA_SETUP_REQUIRED";
    throw error;
  }
  if (response.status === 401 && !["/api/login", "/api/login/totp"].includes(path)) { renderLogin(); throw new Error("انتهت الجلسة، سجل الدخول مجدداً."); }
  if (!response.ok) throw new Error(body.error || "تعذر تنفيذ الطلب.");
  return body;
}
function renderLogin(message="") {
  app.innerHTML = `<main class="login-shell"><section class="login-card"><div class="brand-mark">PZ</div><p class="eyebrow">منصة الإدارة المركزية</p><h1>PayZina Admin</h1><p class="muted">دخول خاص بمسؤول النظام. هذه اللوحة غير متاحة لحسابات المتاجر.</p><form id="login-form"><label>اسم المستخدم<input name="username" autocomplete="username" required></label><label>كلمة المرور<input name="password" type="password" autocomplete="current-password" required></label><p id="login-error" class="error" hidden></p><button class="primary full">متابعة</button></form><p class="tiny">كلمة المرور ثم رمز Authenticator • جلسة آمنة</p></section></main>`;
  const form = document.getElementById("login-form");
  form.addEventListener("submit", async event => {
    event.preventDefault(); const button=form.querySelector("button"); button.disabled=true; button.textContent="جارٍ التحقق...";
    try {
      const result=await api("/api/login",{method:"POST",body:JSON.stringify(Object.fromEntries(new FormData(form)))});
      if(result.requiresTotp) return renderTotpLogin();
      // Confirm MFA state from the server-side session after password verification.
      const state=await api("/api/me");
      if(state.setupRequired) return renderMfaSetup();
      if(state.authenticated) return renderDashboard();
      renderLogin("انتهت جلسة الدخول. أعد المحاولة.");
    } catch(error) { const node=document.getElementById("login-error"); if(node){node.textContent=error.message;node.hidden=false;} }
    finally { if(button.isConnected){button.disabled=false;button.textContent="متابعة";} }
  });
  if(message){const node=document.getElementById("login-error");node.textContent=message;node.hidden=false;}
}
function renderTotpLogin(message="") {
  app.innerHTML = `<main class="login-shell"><section class="login-card"><div class="brand-mark">PZ</div><p class="eyebrow">التحقق بخطوتين</p><h1>افتح تطبيق Authenticator</h1><p class="muted">أدخل الرمز المكوّن من 6 أرقام، أو أحد رموز الاسترداد الاحتياطية.</p><form id="totp-login-form"><label>رمز التحقق<input name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="16" required></label><p id="totp-error" class="error" hidden></p><button class="primary full">تحقق ودخول</button></form><p class="tiny">الرمز صالح لفترة قصيرة ولا يمكن استخدامه مرتين.</p></section></main>`;
  const form=document.getElementById("totp-login-form");
  form.addEventListener("submit",async event=>{
    event.preventDefault();const button=form.querySelector("button");button.disabled=true;button.textContent="جارٍ التحقق...";
    try{await api("/api/login/totp",{method:"POST",body:JSON.stringify({code:new FormData(form).get("code")})});await renderDashboard();}
    catch(error){const node=document.getElementById("totp-error");if(node){node.textContent=error.message;node.hidden=false;}}
    finally{if(button.isConnected){button.disabled=false;button.textContent="تحقق ودخول";}}
  });
  if(message){const node=document.getElementById("totp-error");node.textContent=message;node.hidden=false;}
}

async function renderMfaSetup() {
  app.innerHTML='<div class="loading-screen">جارٍ تجهيز Authenticator...</div>';
  try {
    const setup=await api("/api/mfa/setup",{method:"POST"});
    app.innerHTML=`<main class="login-shell"><section class="login-card"><div class="brand-mark">PZ</div><p class="eyebrow">إعداد الحماية الإضافية</p><h1>اربط تطبيق Authenticator</h1><p class="muted">افتح Google Authenticator أو Microsoft Authenticator، واختر إضافة حساب بإدخال مفتاح الإعداد يدوياً.</p><label>مفتاح الإعداد الخاص بك<input class="mfa-secret" readonly dir="ltr" value="${esc(setup.secret)}"></label><p class="notice">اسم الحساب: PayZina Admin<br>النوع: Time-based (TOTP)<br>الخوارزمية: SHA1 • 6 أرقام • 30 ثانية</p><p class="muted">بعد إضافة المفتاح، أدخل الرمز الظاهر في التطبيق لتأكيد الربط.</p><form id="mfa-confirm-form"><label>رمز التأكيد<input name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" required></label><p id="mfa-error" class="error" hidden></p><button class="primary full">تأكيد وتفعيل الحماية</button></form><p class="tiny">لن تُفتح لوحة الإدارة قبل إكمال هذه الخطوة.</p></section></main>`;
    const form=document.getElementById("mfa-confirm-form");
    form.addEventListener("submit",async event=>{
      event.preventDefault();const button=form.querySelector("button");button.disabled=true;button.textContent="جارٍ تفعيل الحماية...";
      try{const result=await api("/api/mfa/confirm",{method:"POST",body:JSON.stringify({code:new FormData(form).get("code")})});renderRecoveryCodes(result.recoveryCodes||[]);}
      catch(error){const node=document.getElementById("mfa-error");node.textContent=error.message;node.hidden=false;}
      finally{if(button.isConnected){button.disabled=false;button.textContent="تأكيد وتفعيل الحماية";}}
    });
  } catch(error) { renderLogin(error.message); }
}
function renderRecoveryCodes(codes) {
  const content=codes.map(code=>`<code dir="ltr">${esc(code)}</code>`).join("");
  app.innerHTML=`<main class="login-shell"><section class="login-card"><div class="brand-mark">PZ</div><p class="eyebrow">اكتمل إعداد الحماية</p><h1>احفظ رموز الاسترداد</h1><p class="muted">كل رمز يُستخدم مرة واحدة فقط عند فقدان الهاتف. احفظها في مكان آمن خارج هذا الجهاز؛ لن تظهر مجدداً.</p><div class="recovery-grid">${content}</div><button id="continue-admin" class="primary full" type="button">حفظتها — فتح لوحة الإدارة</button></section></main>`;
  document.getElementById("continue-admin").addEventListener("click",renderDashboard);
}

function metric(label,value,note="") { return `<article class="metric"><span>${label}</span><strong>${fmt(value)}</strong>${note?`<small>${note}</small>`:""}</article>`; }

function bindShell(refresh) {
  document.getElementById("refresh")?.addEventListener("click", refresh);
  document.getElementById("logout")?.addEventListener("click", async () => {
    try { await api("/api/logout", {method:"POST"}); }
    finally { if (refreshTimer) clearInterval(refreshTimer); renderLogin(); }
  });
}
async function renderDashboard() {
  if (refreshTimer) clearInterval(refreshTimer);
  app.innerHTML='<div class="loading-screen">جارٍ جلب بيانات المتاجر...</div>';
  try {
    const data=await api("/api/stores"); const stores=data.stores||[];
    const devices=stores.reduce((n,s)=>n+s.devicesCount,0);
    const active=stores.filter(s=>s.status==="active").length;
    app.innerHTML=`<div class="app-shell"><main class="main-area"><header class="topbar"><div><span class="eyebrow">مركز المراقبة</span><h2>لوحة الإدارة</h2></div><div class="top-actions"><span class="live"><i></i> متصل</span><a href="/office.html" class="ghost">المكتب الذكي</a><button id="refresh" class="ghost">تحديث</button><button id="logout" class="ghost">خروج</button></div></header><div class="content"><div class="page-heading"><div><h1>المتاجر المسجلة</h1><p class="muted">مراقبة الهوية والأجهزة ومؤشرات المزامنة السحابية.</p></div><span class="updated">آخر قراءة: ${dt(data.generatedAt)}</span></div><section class="metric-grid">${metric("إجمالي المتاجر",stores.length)}${metric("متاجر نشطة",active)}${metric("الأجهزة المسجلة",devices)}${metric("متاجر لها أجهزة",stores.filter(s=>s.devicesCount>0).length)}</section><section class="panel"><div class="panel-heading"><div><h2>دليل المتاجر</h2><p class="muted">اضغط على أي متجر لعرض ملفه التشخيصي.</p></div><span id="result-count" class="count">${fmt(stores.length)} متجر</span></div><div class="filters"><input id="search" placeholder="ابحث بالاسم أو Store ID..."><select id="status"><option value="all">كل الحالات</option><option value="active">نشط</option><option value="archived">مؤرشف</option><option value="pending">قيد التسجيل</option></select><select id="sort"><option value="updated">الأحدث تحديثاً</option><option value="name">الاسم</option><option value="products">عدد المنتجات</option></select></div><div class="table-wrap"><table><thead><tr><th>المتجر</th><th>Store ID</th><th>الحالة</th><th>المستخدمون</th><th>الأجهزة</th><th>إجمالي المنتجات*</th><th>العملاء*</th><th>آخر اتصال هاتف</th><th>آخر تحديث</th></tr></thead><tbody id="stores-body"></tbody></table></div><p class="notice">* أعداد المنتجات والعملاء مأخوذة من آخر لقطة سحابية، وليست قراءة مباشرة من قاعدة PostgreSQL المحلية لدى العميل.</p></section></div></main>`;
    bindShell(()=>renderDashboard());
    const body=document.getElementById("stores-body");
    const draw=()=>{
      const q=document.getElementById("search").value.toLowerCase(), st=document.getElementById("status").value, sort=document.getElementById("sort").value;
      const list=stores.filter(s=>(`${s.display_name||""} ${s.store_key||""} ${s.store_id}`).toLowerCase().includes(q)&&(st==="all"||s.status===st));
      list.sort((a,b)=>sort==="name"?(a.display_name||"").localeCompare(b.display_name||"","ar"):sort==="products"?(b.metrics.products||0)-(a.metrics.products||0):new Date(b.updated_at||0)-new Date(a.updated_at||0));
      document.getElementById("result-count").textContent=`${fmt(list.length)} متجر`;
      body.innerHTML=list.map(s=>`<tr class="clickable" data-id="${esc(s.store_id)}"><td><b>${esc(s.display_name||s.store_key||"متجر بلا اسم")}</b></td><td><code>${esc(s.store_id.slice(0,13))}…</code></td><td><span class="status ${esc(s.status)}">${esc(statusText(s.status))}</span></td><td>${fmt(s.usersCount)}</td><td>${fmt(s.devicesCount)}</td><td>${fmt(s.metrics.products)}</td><td>${fmt(s.metrics.customers)}</td><td>${dt(s.lastPhoneSeenAt)}</td><td>${dt(s.updated_at)}</td></tr>`).join("");
      body.querySelectorAll("tr[data-id]").forEach(row=>row.addEventListener("click",()=>renderDetail(row.dataset.id)));
    };
    ["search","status","sort"].forEach(id=>document.getElementById(id).addEventListener(id==="search"?"input":"change",draw));
    draw();
    refreshTimer=setInterval(()=>{if(document.querySelector(".app-shell") && !document.querySelector(".connections-page"))renderDashboard();},60000);
  } catch(error) {
    if(error.code === "MFA_SETUP_REQUIRED") return renderMfaSetup();
    renderLogin(error.message);
  }
}

async function renderConnections() {
  if (refreshTimer) clearInterval(refreshTimer);
  app.innerHTML='<div class="loading-screen">جارٍ تحميل بيانات الاتصال والمزامنة...</div>';
  try {
    const data=await api("/api/connections");
    const devices=data.devices||[], events=data.recentSyncEvents||[];
    const active=devices.filter(x=>x.status==="active"||x.status==="approved").length;
    const pending=devices.filter(x=>x.status==="pending").length;
    app.innerHTML=`<div class="app-shell"><main class="main-area"><header class="topbar"><div><span class="eyebrow">مركز المراقبة</span><h2>الاتصال والمزامنة</h2></div><div class="top-actions"><span class="live"><i></i> متصل</span><button id="refresh" class="ghost">تحديث</button><button id="logout" class="ghost">خروج</button></div></header><div class="content connections-page"><div class="page-heading"><div><h1>حالة الاتصال والمزامنة</h1><p class="muted">متابعة الأجهزة وآخر أحداث المزامنة المسجلة سحابياً.</p></div><span class="updated">آخر قراءة: ${dt(data.generatedAt)}</span></div><section class="metric-grid">${metric("إجمالي الأجهزة",devices.length)}${metric("أجهزة نشطة",active)}${metric("أجهزة قيد التسجيل",pending)}${metric("أحداث المزامنة المعروضة",events.length)}</section><section class="panel"><div class="panel-heading"><div><h2>الأجهزة والاتصال</h2><p class="muted">بيانات قراءة فقط من سجل الأجهزة السحابي.</p></div></div><div class="filters"><input id="connection-search" placeholder="ابحث باسم المتجر أو معرّف الجهاز..."></div><div class="table-wrap"><table><thead><tr><th>المتجر</th><th>الجهاز</th><th>النظام</th><th>إصدار التطبيق</th><th>الحالة</th><th>آخر اتصال</th></tr></thead><tbody id="connections-devices"></tbody></table></div></section><section class="panel"><h2>أحدث أحداث المزامنة</h2><div class="table-wrap"><table><thead><tr><th>المتجر</th><th>الحدث</th><th>الكيان</th><th>معرّف الكيان</th><th>وقت الاستقبال</th><th>وقت التطبيق</th></tr></thead><tbody>${events.length?events.map(x=>`<tr><td>${esc(x.storeName)}</td><td>${esc(x.eventType)}</td><td>${esc(x.entityType)}</td><td><code>${esc(x.entityId||"—")}</code></td><td>${dt(x.receivedAt)}</td><td>${x.appliedAt?dt(x.appliedAt):"لم يطبق بعد"}</td></tr>`).join(""):'<tr><td colspan="6">لا توجد أحداث مزامنة مسجلة.</td></tr>'}</tbody></table></div></section></div></main>`;
    const deviceBody=document.getElementById("connections-devices");
    const draw=()=>{
      const q=document.getElementById("connection-search").value.toLowerCase();
      const filtered=devices.filter(x=>`${x.storeName||""} ${x.deviceId||""} ${x.platform||""}`.toLowerCase().includes(q));
      deviceBody.innerHTML=filtered.length?filtered.map(x=>`<tr><td>${esc(x.storeName)}</td><td><code>${esc((x.deviceId||"").slice(0,14))}…</code></td><td>${esc(x.platform)}</td><td>${esc(x.appVersion)}</td><td><span class="status ${esc(x.status)}">${esc(statusText(x.status))}</span></td><td>${dt(x.lastSeenAt)}</td></tr>`).join(""):'<tr><td colspan="6">لا توجد أجهزة مطابقة للبحث.</td></tr>';
    };
    document.getElementById("connection-search").addEventListener("input",draw);
    draw();
    bindShell(renderConnections);
    refreshTimer=setInterval(()=>{if(document.querySelector(".connections-page"))renderConnections();},60000);
  } catch(error) { renderLogin(error.message); }
}

async function renderDetail(id) {
  if (refreshTimer) clearInterval(refreshTimer);
  app.innerHTML='<div class="loading-screen">جارٍ تحميل ملف المتجر...</div>';
  try {
    const d=await api("/api/stores/"+encodeURIComponent(id)); const s=d.store,m=d.metrics;
    const rows=(items,heads,render)=>`<div class="table-wrap"><table><thead><tr>${heads.map(h=>`<th>${h}</th>`).join("")}</tr></thead><tbody>${items.map(render).join("")}</tbody></table></div>`;
    app.innerHTML=`<main class="detail-page"><button id="back" class="back">← العودة إلى المتاجر</button><div class="page-heading"><div><p class="eyebrow">ملف المتجر</p><h1>${esc(s.display_name||s.store_key)}</h1><code>${esc(s.store_id)}</code></div><span class="status ${esc(s.status)}">${esc(statusText(s.status))}</span></div><section class="metric-grid">${metric("المستخدمون",d.users.length)}${metric("الأجهزة",d.devices.length)}${metric("المنتجات النشطة",m.activeProducts,"من اللقطة السحابية")}${metric("المنتجات غير النشطة",m.inactiveProducts,"من اللقطة السحابية")}${metric("إجمالي المنتجات",m.products,"من اللقطة السحابية")}${metric("العملاء",m.customers,"من اللقطة السحابية")}${metric("المبيعات",m.sales,"سجلات في اللقطة")}${metric("الديون",m.debtors)}${metric("المصاريف",m.expenses)}${metric("المرتجعات",m.returns)}</section><section class="panel"><h2>هوية المتجر والاتصال</h2><div class="facts"><div><span>معرّف المتجر</span><b>${esc(s.store_id)}</b></div><div><span>معرّف التثبيت</span><b>${esc(s.installation_id)}</b></div><div><span>تاريخ التسجيل</span><b>${dt(s.registered_at)}</b></div><div><span>آخر تحديث للسجل</span><b>${dt(s.updated_at)}</b></div><div><span>آخر تحديث للّقطة</span><b>${dt(m.snapshotUpdatedAt)}</b></div><div><span>آخر تسلسل مطبق</span><b>${fmt(d.syncState?.last_applied_sequence)}</b></div></div><p class="notice">الأعداد تعكس آخر لقطة سحابية معروفة، ولا تمثل بالضرورة العدد الحالي في PostgreSQL المحلي لدى العميل.</p></section><section class="panel"><h2>الأجهزة وآخر اتصال للهاتف</h2>${rows(d.devices,["الجهاز","النظام","الإصدار","الحالة","آخر اتصال"],x=>`<tr><td>${esc((x.deviceId||"").slice(0,12))}…</td><td>${esc(x.platform)}</td><td>${esc(x.appVersion)}</td><td>${esc(statusText(x.status))}</td><td>${dt(x.lastSeenAt)}</td></tr>`)}</section><section class="panel"><h2>استعادة كلمة مرور مؤقتة</h2><p class="muted">يُنشئ النظام كلمة مؤقتة للحساب المحدد. لا يعمل الطلب إلا عندما يكون كمبيوتر المتجر متصلاً ويستقبل المزامنة.</p><form id="password-reset-form" class="filters"><select name="sourceUserId" required><option value="">اختر حساب المستخدم</option>${d.users.filter(x=>x.active&&x.id).map(x=>`<option value="${esc(x.id)}">${esc(x.username)} — ${esc(x.displayName)}</option>`).join("")}</select><button class="primary" type="submit">إنشاء كلمة مؤقتة</button></form><div id="password-reset-result" class="notice" hidden></div></section><section class="panel"><h2>حسابات المستخدمين</h2>${rows(d.users,["اسم المستخدم","الاسم الظاهر","الحالة","آخر مزامنة"],x=>`<tr><td>${esc(x.username)}</td><td>${esc(x.displayName)}</td><td>${x.active?"نشط":"موقوف"}</td><td>${dt(x.syncedAt)}</td></tr>`)}</section><section class="panel"><h2>آخر أحداث المزامنة</h2>${rows(d.recentSyncEvents,["الحدث","الكيان","معرّف الكيان","استُقبل","طُبّق"],x=>`<tr><td>${esc(x.eventType)}</td><td>${esc(x.entityType)}</td><td>${esc(x.entityId)}</td><td>${dt(x.receivedAt)}</td><td>${dt(x.appliedAt)}</td></tr>`)}</section></main>`;
    document.getElementById("back").addEventListener("click",renderDashboard);
    document.getElementById("password-reset-form").addEventListener("submit",async event=>{
      event.preventDefault();
      const form=event.currentTarget,button=form.querySelector("button"),result=document.getElementById("password-reset-result");
      button.disabled=true;button.textContent="جارٍ إنشاء الطلب...";
      result.hidden=true;
      try{
        const body=await api(`/api/stores/${encodeURIComponent(id)}/password-reset`,{
          method:"POST",body:JSON.stringify({sourceUserId:new FormData(form).get("sourceUserId")})
        });
        result.innerHTML=`تم إنشاء كلمة المرور المؤقتة للحساب <b>${esc(body.data.username)}</b>. سلّمها للمستخدم الآن: <code dir="ltr">${esc(body.data.temporaryPassword)}</code><br>يجب تغييرها بعد الدخول. صلاحيتها 30 دقيقة، ويجب أن يكون كمبيوتر المحل متصلاً ليطبق الطلب.`;
        result.hidden=false;
      }catch(error){result.textContent=error.message;result.hidden=false;}
      finally{button.disabled=false;button.textContent="إنشاء كلمة مؤقتة";}
    });
  } catch(error) { renderDashboard(); alert(error.message); }
}
(async()=>{try{const state=await api("/api/me");if(state.setupRequired)renderMfaSetup();else if(state.authenticated)renderDashboard();else renderLogin();}catch{renderLogin();}})();