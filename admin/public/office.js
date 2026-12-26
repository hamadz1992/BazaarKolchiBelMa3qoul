const agents={
 ceo:{name:"المنسق",role:"AI CEO",emoji:"🧭",summary:"تقرير آلي يجمع التنبيهات وأرقام كل محل.",tasks:["جمع تقارير الموظفين الثلاثة.","طلب موافقتك قبل أي تغيير."],scope:"لا ينفذ أي تغيير دون موافقة المدير."},
 cfo:{name:"المحلل المالي",role:"AI CFO",emoji:"💼",summary:"تقرير آلي لكل محل، يظهر عند اختياره.",tasks:["ملخص المبيعات لكل محل.","ملخص الديون لكل محل."],scope:"قراءة وتحليل فقط."},
 sales:{name:"محلل المبيعات",role:"AI SALES",emoji:"📈",summary:"يحلل حركة المبيعات ويكشف التغيرات والفرص عبر المتاجر والفترات.",tasks:["مقارنة المبيعات حسب المتجر والفترة والمنتج.","اكتشاف التراجع أو الارتفاع غير المعتاد.","تحديد المنتجات الأسرع والأبطأ حركة.","اقتراح فرص نمو قابلة للقياس."],scope:"قراءة وتحليل واقتراح؛ لا يعدل الفواتير أو عمليات البيع."},
 inventory:{name:"مدير المخزون",role:"AI INVENTORY",emoji:"📦",summary:"يراقب مستويات المخزون والمنتجات الراكدة ومخاطر النفاد.",tasks:["تحليل الكميات المتاحة وآخر تحديث لها.","تحديد المنتجات القريبة من حد إعادة الطلب.","كشف الركود واختلال التوزيع بين المتاجر.","اقتراح نقل أو إعادة طلب للمراجعة."],scope:"قراءة وتحليل واقتراح؛ لا يغير الكميات أو ينفذ التحويلات."},
 procurement:{name:"مسؤول المشتريات",role:"AI PROCUREMENT",emoji:"🛒",summary:"يحلل احتياجات التوريد ويقارن الأسعار والتكاليف عند توفر بيانات الموردين.",tasks:["إعداد قائمة احتياجات مبنية على المخزون والمبيعات.","مقارنة عروض الموردين المسجلة.","كشف الشراء الزائد ومخاطر التوريد.","إعداد طلبات شراء مقترحة."],scope:"اقتراح فقط؛ لا يرسل طلب شراء ولا يعتمد دفعاً."},
 customers:{name:"مسؤول العملاء",role:"AI CUSTOMER",emoji:"🤝",summary:"يتابع مؤشرات تجربة العملاء والشكاوى وتغير نشاط العملاء.",tasks:["تحليل الشكاوى والملاحظات المتاحة.","تصنيف المشكلات المتكررة حسب المتجر أو المنتج.","رصد تراجع نشاط العملاء عند توفر سجل كافٍ.","اقتراح إجراءات لتحسين الخدمة."],scope:"تحليل فقط؛ لا يرسل رسائل ولا يغير ملفات العملاء."},
 operations:{name:"مدير العمليات",role:"AI OPERATIONS",emoji:"⚙️",summary:"يراقب سير العمليات اليومية والتأخيرات والمهام المعلقة.",tasks:["متابعة العمليات المعلقة والتأخير.","مقارنة انتظام العمل بين المتاجر.","اكتشاف الاختناقات التشغيلية.","اقتراح تحسين إجراءات العمل."],scope:"قراءة ومتابعة واقتراح؛ لا ينفذ تغييرات تشغيلية."},
 data:{name:"محلل البيانات",role:"AI DATA",emoji:"📊",summary:"يتحقق من جودة البيانات ويحولها إلى مؤشرات وتقارير قابلة للفهم.",tasks:["فحص اكتمال البيانات واتساقها.","اكتشاف التكرار والقيم غير الطبيعية.","إعداد المؤشرات والرسوم والتحليلات.","تمييز النتائج المؤكدة عن التقديرات."],scope:"تحليل البيانات المصرح بها فقط؛ لا يغير المصدر الأصلي."},
 marketing:{name:"مسؤول التسويق",role:"AI MARKETING",emoji:"📣",summary:"يقترح فرص التسويق والعروض مع مراعاة أثرها على هامش الربح.",tasks:["تحديد المنتجات والشرائح المناسبة للترويج.","تحليل نتائج الحملات عند توفرها.","تقدير أثر التخفيض على هامش الربح.","إعداد خطط وعروض مقترحة."],scope:"اقتراح فقط؛ لا ينشر حملات ولا يغير الأسعار."},
 sync:{name:"مراقب المزامنة والأجهزة",role:"AI SYNC",emoji:"🔄",summary:"يعمل الآن بقواعد ثابتة: يعرض تنبيهاً في هذه الصفحة إذا توقف محل عن الرفع.",tasks:["تنبيه إذا مضى 24 ساعة على آخر رفع، وتنبيه حرج بعد 72 ساعة.","تنبيه إذا لم يتصل هاتف مرتبط منذ 72 ساعة.","يعيد الفحص كل 5 دقائق ما دامت الصفحة مفتوحة."],scope:"قراءة فقط."},
 security:{name:"مسؤول الأمن",role:"AI SECURITY",emoji:"🛡️",summary:"يراجع مؤشرات الدخول والجلسات والأحداث الأمنية بحثاً عن سلوك غير معتاد.",tasks:["مراجعة محاولات الدخول والأحداث المتاحة.","اكتشاف الأنماط المشبوهة.","متابعة المخاطر والثغرات المسجلة.","رفع توصيات الحماية للمدير."],scope:"قراءة وتنبيه فقط؛ لا يغير الحسابات أو المفاتيح أو الصلاحيات."},
 support:{name:"محلل الأخطاء",role:"AI TECH SUPPORT",emoji:"🧑‍💻",summary:"فريق أساسي، لم يُفعّل بعد.",tasks:["قراءة سجلات الأخطاء.","شرح السبب المرجح.","اقتراح الحل دون تنفيذه."],scope:"قراءة واقتراح فقط."}
};
let selected=null,zoom=window.innerWidth<650?.58:.86,panX=0,panY=0,drag=null;
const tasks=[];
const detail=document.getElementById("agent-detail"),direction=document.getElementById("direction"),draft=document.getElementById("draft-task"),feedback=document.getElementById("draft-feedback");
const draftList=document.getElementById("draft-list"),draftCount=document.getElementById("draft-count"),priority=document.getElementById("task-priority");
const taskStatusLabels={new:"جديدة",in_progress:"قيد التنفيذ",pending_approval:"بانتظار الموافقة",completed:"منتهية",failed:"فشلت"};
function renderTasks(){
 draftList.replaceChildren();draftCount.textContent=String(tasks.length);
 if(!tasks.length){const empty=document.createElement("li");empty.className="draft-empty";empty.textContent="لا توجد مهام محفوظة بعد.";draftList.append(empty);return;}
 tasks.forEach(task=>{
  const item=document.createElement("li");item.className="draft-item";
  const title=document.createElement("b");title.textContent="مراقب المزامنة";
  const body=document.createElement("p");body.textContent=task.task_text;
  const status=document.createElement("span");status.className="sync-task-status status-"+task.status;status.textContent=taskStatusLabels[task.status]||task.status;
  const reviewLabel=task.approval_status==="approved"?" • تمت مراجعة التوصية بالموافقة":task.approval_status==="rejected"?" • رُفضت التوصية":"";
  const meta=document.createElement("small");meta.textContent=(task.priority==="both"?"مالية وتشغيلية":task.priority==="financial"?"مالية":"تشغيلية")+" • "+new Date(task.created_at).toLocaleString("ar-DZ")+reviewLabel;
  item.append(title,status,body,meta);
  if(task.result?.report){const report=document.createElement("pre");report.className="sync-task-report";report.textContent=task.result.report;item.append(report);}
  if(task.error_message){const error=document.createElement("p");error.className="sync-task-error";error.textContent="سبب الفشل: "+task.error_message;item.append(error);}
  if(task.status==="pending_approval"){
   const actions=document.createElement("div");actions.className="sync-task-actions";
   for(const [action,label] of [["approve","اعتماد التوصية"],["reject","رفض التوصية"]]){
    const button=document.createElement("button");button.type="button";button.textContent=label;button.addEventListener("click",async()=>{
     button.disabled=true;
     try{const response=await fetch("/api/office/tasks/"+encodeURIComponent(task.id)+"/"+action,{method:"POST",headers:{"content-type":"application/json"},body:"{}"});const payload=await response.json();if(!response.ok)throw new Error(payload.error||"تعذر حفظ المراجعة.");feedback.textContent=payload.note||"تم حفظ المراجعة.";await loadOfficeTasks();}
     catch(error){feedback.textContent=String(error.message||error);button.disabled=false;}
    });actions.append(button);
   }
   item.append(actions);
  }
  draftList.append(item);
 });
}
async function loadOfficeTasks(){
 try{
  const response=await fetch("/api/office/tasks",{cache:"no-store"});
  if(!response.ok)throw new Error("تعذر قراءة مهام مراقب المزامنة.");
  const payload=await response.json();tasks.splice(0,tasks.length,...(Array.isArray(payload.tasks)?payload.tasks:[]));
  renderTasks();window.PayZinaOffice3D?.setSyncStatus(payload.agentState||"idle");
  const selectedStatus=document.getElementById("sync-agent-status");
  if(selectedStatus)selectedStatus.textContent="حالة آخر مهمة: "+(taskStatusLabels[payload.agentState]||"لا توجد مهام");
 }catch(error){feedback.textContent=String(error.message||error);}
}
function chooseAgent(id){
 const a=agents[id];if(!a)return;selected=id;
 document.querySelectorAll(".agent").forEach(el=>el.classList.toggle("selected",el.dataset.agent===id));
 detail.innerHTML="";
 const avatar=document.createElement("div");avatar.className="detail-avatar";avatar.textContent=a.emoji;
 const role=document.createElement("span");role.className="role-chip";role.textContent=a.role;
 const name=document.createElement("h2");name.textContent=a.name;
 const summary=document.createElement("p");summary.textContent=a.summary;
 const list=document.createElement("ul");list.className="agent-meta";
 [...a.tasks,"نطاق المراقبة: جميع المتاجر والأقسام.","الأولوية المعتمدة: مالية وتشغيلية.","حدود الصلاحية: "+a.scope].forEach(value=>{const li=document.createElement("li");li.textContent=value;list.append(li);});
 detail.append(avatar,role,name,summary);
 if(id==="sync"){const state=document.createElement("p");state.id="sync-agent-status";state.className="sync-agent-status";state.textContent="جاري قراءة حالة المهام...";detail.append(state);}
 detail.append(list);
  showReport(id);
 draft.disabled=id!=="sync";feedback.textContent=id==="sync"?"أنشئ مهمة لمراقب المزامنة؛ ستُحفظ في Supabase وتُحلل عبر OpenAI.":"هذا الإصدار يفعّل مراقب المزامنة فقط؛ اختره لإضافة مهمة.";
}
document.querySelectorAll(".agent").forEach(el=>el.addEventListener("click",()=>chooseAgent(el.dataset.agent)));
function applyCamera(){document.getElementById("scene-world").style.transform=`translate(${panX}px,${panY}px) scale(${zoom})`;}
function setZoom(value){zoom=Math.max(.42,Math.min(1.35,value));applyCamera();}
const viewport=document.getElementById("scene-viewport");
viewport.addEventListener("pointerdown",event=>{if(event.target.closest("button"))return;drag={x:event.clientX,y:event.clientY,panX,panY};viewport.setPointerCapture(event.pointerId);viewport.classList.add("dragging");});
viewport.addEventListener("pointermove",event=>{if(!drag)return;panX=drag.panX+(event.clientX-drag.x);panY=drag.panY+(event.clientY-drag.y);applyCamera();});
function stopDrag(){drag=null;viewport.classList.remove("dragging");}
viewport.addEventListener("pointerup",stopDrag);viewport.addEventListener("pointercancel",stopDrag);
viewport.addEventListener("wheel",event=>{event.preventDefault();setZoom(zoom+(event.deltaY<0?.045:-.045));},{passive:false});
viewport.addEventListener("keydown",event=>{const step=24;if(event.key==="ArrowLeft")panX-=step;else if(event.key==="ArrowRight")panX+=step;else if(event.key==="ArrowUp")panY-=step;else if(event.key==="ArrowDown")panY+=step;else return;event.preventDefault();applyCamera();});
draft.addEventListener("click",async()=>{
 const text=direction.value.trim();if(selected!=="sync"||!text)return;
 draft.disabled=true;feedback.textContent="جارٍ حفظ المهمة...";
 try{
  const response=await fetch("/api/office/tasks",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({agentId:"sync",taskText:text,priority:priority.value})});
  const payload=await response.json();if(!response.ok)throw new Error(payload.error||"تعذر إنشاء المهمة.");
  direction.value="";feedback.textContent="حُفظت المهمة في Supabase وبدأت معالجتها. ستتحدث الحالة تلقائياً.";
  await loadOfficeTasks();
 }catch(error){feedback.textContent=String(error.message||error);}
 finally{draft.disabled=selected!=="sync";}
});

const overviewState=document.getElementById("office-overview-state");
const overviewMetrics=document.getElementById("office-overview-metrics");
const overviewMeta=document.getElementById("office-overview-meta");
const refreshOverview=document.getElementById("refresh-overview");
const monitorAlerts=document.getElementById("monitor-alerts");
function renderAlerts(alerts){
 window.PayZinaOffice3D?.setAttention(alerts.length>0);
 monitorAlerts.replaceChildren();monitorAlerts.hidden=false;
 const rows=alerts.length?alerts:[{level:"ok",store:"مراقب المزامنة",message:"لا توجد تنبيهات."}];
 rows.forEach(alert=>{
  const item=document.createElement("li");item.className="monitor-alert "+alert.level;
  const store=document.createElement("b");store.textContent=alert.store;
  const message=document.createElement("span");message.textContent=alert.message;
  item.append(store,message);monitorAlerts.append(item);
 });
}
let lastAlerts=null;
const money=value=>new Intl.NumberFormat("ar-DZ",{maximumFractionDigits:2}).format(value)+" د.ج";
function reportCard(box,title,lines,level){
 const card=document.createElement("div");card.className="monitor-alert "+(level||"ok");
 const head=document.createElement("b");head.textContent=title;card.append(head);
 lines.forEach(text=>{const line=document.createElement("span");line.textContent=text;card.append(line);});
 box.append(card);
}
function alertCards(box){
 if(!lastAlerts){reportCard(box,"التنبيهات",["تعذر الفحص أو لم يكتمل بعد."],"warn");return;}
 if(!lastAlerts.length)reportCard(box,"التنبيهات",["لا توجد تنبيهات."]);
 lastAlerts.forEach(alert=>reportCard(box,alert.store,[alert.message],alert.level));
}
async function showReport(id){
 if(!["sync","cfo","ceo","support"].includes(id))return;
 const box=document.createElement("div");box.className="agent-report";detail.prepend(box);
 if(window.innerWidth<=1050)box.scrollIntoView({behavior:"smooth",block:"start"});
 if(id==="support"){reportCard(box,"محلل الأخطاء",["غير متصل بعد: سجلات أخطاء البرنامج تُرسل إلى خدمة منفصلة."],"warn");return;}
 if(id==="sync"){alertCards(box);return;}
 reportCard(box,"التقرير",["جاري الإعداد..."]);
 try{
  const response=await fetch("/api/reports",{cache:"no-store"});
  if(!response.ok)throw new Error(String(response.status));
  const payload=await response.json();
  if(selected!==id||!box.isConnected)return;
  box.replaceChildren();
  if(id==="ceo")alertCards(box);
  (payload.stores||[]).forEach(row=>{
   const s=row.summary;
   reportCard(box,row.store,s?["مبيعات اليوم: "+money(s.today),"آخر 7 أيام: "+money(s.week),"هذا الشهر: "+money(s.month),"ديون الزبائن: "+money(s.debtTotal)+" ("+s.debtors+" مدين)","آخر رفع: "+formatOfficeDate(row.updatedAt)]:["لا توجد بيانات مرفوعة."]);
  });
 }catch(error){
  box.replaceChildren();reportCard(box,"التقرير",["تعذر جلب التقرير ("+error.message+")."],"critical");
 }
}
function formatOfficeDate(value){
 const date=new Date(value);return Number.isFinite(date.getTime())?new Intl.DateTimeFormat("ar-DZ",{dateStyle:"medium",timeStyle:"short"}).format(date):"غير متاح";
}
async function loadOfficeOverview(){
 refreshOverview.disabled=true;overviewState.textContent="جاري تحديث مؤشرات المتاجر والأجهزة...";
 try{
  const [storesResponse,connectionsResponse]=await Promise.all([
   fetch("/api/stores",{cache:"no-store"}),fetch("/api/connections",{cache:"no-store"})
  ]);
  if(!storesResponse.ok||!connectionsResponse.ok)throw new Error("تعذر قراءة واجهات بيانات الإدارة ("+storesResponse.status+"/"+connectionsResponse.status+")");
  const [storePayload,connectionPayload]=await Promise.all([storesResponse.json(),connectionsResponse.json()]);
  const stores=Array.isArray(storePayload.stores)?storePayload.stores:[];
  const devices=Array.isArray(connectionPayload.devices)?connectionPayload.devices:[];
  const events=Array.isArray(connectionPayload.recentSyncEvents)?connectionPayload.recentSyncEvents:[];
  const activeDevices=stores.reduce((sum,store)=>sum+(Number(store.activeDevicesCount)||0),0);
  const values=[["المتاجر",stores.length],["الأجهزة",devices.length],["الأجهزة النشطة",activeDevices],["أحداث المزامنة المعروضة",events.length]];
  overviewMetrics.replaceChildren();
  values.forEach(([label,value])=>{
   const card=document.createElement("div");card.className="office-overview-metric";
   const number=document.createElement("b");number.textContent=String(value);
   const caption=document.createElement("span");caption.textContent=label;
   card.append(number,caption);overviewMetrics.append(card);
  });
  overviewMetrics.hidden=false;
  const timestamps=events.flatMap(event=>[event.receivedAt,event.appliedAt]).filter(value=>value&&Number.isFinite(new Date(value).getTime())).sort((a,b)=>new Date(b)-new Date(a));
  overviewState.textContent=stores.length?"تم جلب المؤشرات بنجاح.":"لم تُسجّل متاجر في إسقاط Cloud Relay حتى الآن.";
  lastAlerts=window.PayZinaMonitor.evaluate(stores,devices);renderAlerts(lastAlerts);void window.PayZinaManagerOffice?.publishFromSyncAlerts(lastAlerts);
  overviewMeta.textContent="آخر حدث مزامنة: "+(timestamps.length?formatOfficeDate(timestamps[0]):"لا توجد أحداث مسجلة")+" • جلب البيانات: "+formatOfficeDate(connectionPayload.generatedAt||storePayload.generatedAt)+" • المصدر: Supabase Cloud Relay. قد تتأخر البيانات عن قاعدة Windows حتى وصول المزامنة.";
 }catch(error){
  overviewMetrics.hidden=true;monitorAlerts.hidden=true;lastAlerts=null;
  overviewState.textContent="تعذر تحديث المؤشرات: "+String(error.message||error);
  overviewMeta.textContent="تحقق من اتصال لوحة الإدارة وخدمة Cloud Relay. لم يتم تعديل أي بيانات.";
 }finally{refreshOverview.disabled=false;}
}
refreshOverview.addEventListener("click",loadOfficeOverview);
loadOfficeOverview();
setInterval(loadOfficeOverview,5*60*1000);
window.PayZinaOffice={chooseAgent};
applyCamera();renderTasks();void loadOfficeTasks();window.setInterval(loadOfficeTasks,8000);
(async()=>{try{const response=await fetch("/api/me",{cache:"no-store"});const state=await response.json();if(!response.ok||!state.authenticated||!state.mfaEnabled){location.replace("/");return;}}catch{location.replace("/");}})();
