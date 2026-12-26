const app=document.getElementById("office-app");
const agents={
 ceo:{name:"المدير التنفيذي الذكي",role:"AI CEO",emoji:"🧭",summary:"يشرف على أداء الأقسام الاثني عشر ويجمع نتائج التحقيقات في تقرير موحد للمدير الرئيسي.",tasks:["مراجعة تقارير الأقسام وتحديد الأولويات.","توزيع التحقيقات ومتابعة تقدمها.","ربط المشكلات التشغيلية والمالية والتقنية.","رفع التوصيات والقرارات المقترحة للمدير."],scope:"قراءة التقارير، إنشاء المهام وتنسيقها، دون اعتماد إجراءات تغييرية."},
 cfo:{name:"المدير المالي الذكي",role:"AI CFO",emoji:"💼",summary:"يراقب المؤشرات المالية والفروقات والربحية اعتماداً على البيانات المتاحة.",tasks:["تحليل الإيرادات والمصروفات وهوامش الربح.","مراجعة الفروقات المالية والتنبيه إليها.","تحليل الديون والمبالغ المستحقة عند توفرها.","اقتراح تحسينات التكاليف والربحية."],scope:"قراءة وتحليل فقط؛ لا يغير الأرصدة ولا يعتمد المدفوعات."},
 sales:{name:"محلل المبيعات",role:"AI SALES",emoji:"📈",summary:"يحلل حركة المبيعات ويكشف التغيرات والفرص عبر المتاجر والفترات.",tasks:["مقارنة المبيعات حسب المتجر والفترة والمنتج.","اكتشاف التراجع أو الارتفاع غير المعتاد.","تحديد المنتجات الأسرع والأبطأ حركة.","اقتراح فرص نمو قابلة للقياس."],scope:"قراءة وتحليل واقتراح؛ لا يعدل الفواتير أو عمليات البيع."},
 inventory:{name:"مدير المخزون",role:"AI INVENTORY",emoji:"📦",summary:"يراقب مستويات المخزون والمنتجات الراكدة ومخاطر النفاد.",tasks:["تحليل الكميات المتاحة وآخر تحديث لها.","تحديد المنتجات القريبة من حد إعادة الطلب.","كشف الركود واختلال التوزيع بين المتاجر.","اقتراح نقل أو إعادة طلب للمراجعة."],scope:"قراءة وتحليل واقتراح؛ لا يغير الكميات أو ينفذ التحويلات."},
 procurement:{name:"مسؤول المشتريات",role:"AI PROCUREMENT",emoji:"🛒",summary:"يحلل احتياجات التوريد ويقارن الأسعار والتكاليف عند توفر بيانات الموردين.",tasks:["إعداد قائمة احتياجات مبنية على المخزون والمبيعات.","مقارنة عروض الموردين المسجلة.","كشف الشراء الزائد ومخاطر التوريد.","إعداد طلبات شراء مقترحة."],scope:"اقتراح فقط؛ لا يرسل طلب شراء ولا يعتمد دفعاً."},
 customers:{name:"مسؤول العملاء",role:"AI CUSTOMER",emoji:"🤝",summary:"يتابع مؤشرات تجربة العملاء والشكاوى وتغير نشاط العملاء.",tasks:["تحليل الشكاوى والملاحظات المتاحة.","تصنيف المشكلات المتكررة حسب المتجر أو المنتج.","رصد تراجع نشاط العملاء عند توفر سجل كافٍ.","اقتراح إجراءات لتحسين الخدمة."],scope:"تحليل فقط؛ لا يرسل رسائل ولا يغير ملفات العملاء."},
 operations:{name:"مدير العمليات",role:"AI OPERATIONS",emoji:"⚙️",summary:"يراقب سير العمليات اليومية والتأخيرات والمهام المعلقة.",tasks:["متابعة العمليات المعلقة والتأخير.","مقارنة انتظام العمل بين المتاجر.","اكتشاف الاختناقات التشغيلية.","اقتراح تحسين إجراءات العمل."],scope:"قراءة ومتابعة واقتراح؛ لا ينفذ تغييرات تشغيلية."},
 data:{name:"محلل البيانات",role:"AI DATA",emoji:"📊",summary:"يتحقق من جودة البيانات ويحولها إلى مؤشرات وتقارير قابلة للفهم.",tasks:["فحص اكتمال البيانات واتساقها.","اكتشاف التكرار والقيم غير الطبيعية.","إعداد المؤشرات والرسوم والتحليلات.","تمييز النتائج المؤكدة عن التقديرات."],scope:"تحليل البيانات المصرح بها فقط؛ لا يغير المصدر الأصلي."},
 marketing:{name:"مسؤول التسويق",role:"AI MARKETING",emoji:"📣",summary:"يقترح فرص التسويق والعروض مع مراعاة أثرها على هامش الربح.",tasks:["تحديد المنتجات والشرائح المناسبة للترويج.","تحليل نتائج الحملات عند توفرها.","تقدير أثر التخفيض على هامش الربح.","إعداد خطط وعروض مقترحة."],scope:"اقتراح فقط؛ لا ينشر حملات ولا يغير الأسعار."},
 sync:{name:"مراقب المزامنة",role:"AI SYNC",emoji:"🔄",summary:"يراقب مؤشرات اتصال الأجهزة ووصول اللقطات وأحداث المزامنة السحابية.",tasks:["متابعة آخر مزامنة ناجحة لكل متجر.","اكتشاف الأجهزة غير المتصلة وتأخر البيانات.","رصد أحداث المزامنة غير المكتملة.","إظهار مصدر البيانات وعمر اللقطة."],scope:"قراءة السجلات والتشخيص؛ لا يحذف الطوابير ولا يعيد إرسال العمليات."},
 security:{name:"مسؤول الأمن",role:"AI SECURITY",emoji:"🛡️",summary:"يراجع مؤشرات الدخول والجلسات والأحداث الأمنية بحثاً عن سلوك غير معتاد.",tasks:["مراجعة محاولات الدخول والأحداث المتاحة.","اكتشاف الأنماط المشبوهة.","متابعة المخاطر والثغرات المسجلة.","رفع توصيات الحماية للمدير."],scope:"قراءة وتنبيه فقط؛ لا يغير الحسابات أو المفاتيح أو الصلاحيات."},
 support:{name:"مسؤول الدعم التقني",role:"AI TECH SUPPORT",emoji:"🧑‍💻",summary:"يشخص أخطاء تطبيقات Windows والهاتف والخدمات السحابية من السجلات المتاحة.",tasks:["تحليل أخطاء التطبيق والخادم وواجهات API.","تشخيص البطء وفشل الخدمات.","اقتراح إصلاحات واختبارات تحقق.","إعداد خطة إصلاح قبل أي نشر."],scope:"قراءة وتشخيص واقتراح؛ لا ينشر تحديثات على الإنتاج."}
};
let selected=null,zoom=window.innerWidth<650?.58:.86,panX=0,panY=0,drag=null;
const tasks=[];
const detail=document.getElementById("agent-detail"),direction=document.getElementById("direction"),draft=document.getElementById("draft-task"),feedback=document.getElementById("draft-feedback");
const draftList=document.getElementById("draft-list"),draftCount=document.getElementById("draft-count"),priority=document.getElementById("task-priority");
function renderTasks(){
 draftList.replaceChildren();draftCount.textContent=String(tasks.length);
 if(!tasks.length){const empty=document.createElement("li");empty.className="draft-empty";empty.textContent="لا توجد مهام مقترحة بعد.";draftList.append(empty);return;}
 tasks.slice().reverse().forEach((task,index)=>{
  const item=document.createElement("li");item.className="draft-item";
  const title=document.createElement("b");title.textContent=task.agentName;
  const body=document.createElement("p");body.textContent=task.text;
  const meta=document.createElement("small");meta.textContent=(task.priority==="both"?"مالية وتشغيلية":task.priority==="financial"?"مالية":"تشغيلية")+" • مسودة بانتظار ربط نظام الموافقات";
  const remove=document.createElement("button");remove.type="button";remove.className="remove-draft";remove.textContent="حذف المسودة";remove.addEventListener("click",()=>{tasks.splice(tasks.findIndex(x=>x.id===task.id),1);renderTasks();});
  item.append(title,body,meta,remove);draftList.append(item);
 });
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
 detail.append(avatar,role,name,summary,list);
 draft.disabled=false;feedback.textContent="اكتب توجيهاً لهذه الوظيفة. سيُضاف كمسودة محلية فقط ولن ينفذ أي إجراء.";
}
document.querySelectorAll(".agent").forEach(el=>el.addEventListener("click",()=>chooseAgent(el.dataset.agent)));
function applyCamera(){document.getElementById("scene-world").style.transform=`translate(${panX}px,${panY}px) scale(${zoom})`;document.getElementById("zoom-reset").textContent=Math.round(zoom/(window.innerWidth<650?.58:.86)*100)+"%";}
function setZoom(value){zoom=Math.max(.42,Math.min(1.35,value));applyCamera();}
document.getElementById("zoom-in").addEventListener("click",()=>setZoom(zoom+.08));
document.getElementById("zoom-out").addEventListener("click",()=>setZoom(zoom-.08));
document.getElementById("zoom-reset").addEventListener("click",()=>{zoom=window.innerWidth<650?.58:.86;panX=0;panY=0;applyCamera();});
const viewport=document.getElementById("scene-viewport");
viewport.addEventListener("pointerdown",event=>{if(event.target.closest("button"))return;drag={x:event.clientX,y:event.clientY,panX,panY};viewport.setPointerCapture(event.pointerId);viewport.classList.add("dragging");});
viewport.addEventListener("pointermove",event=>{if(!drag)return;panX=drag.panX+(event.clientX-drag.x);panY=drag.panY+(event.clientY-drag.y);applyCamera();});
function stopDrag(){drag=null;viewport.classList.remove("dragging");}
viewport.addEventListener("pointerup",stopDrag);viewport.addEventListener("pointercancel",stopDrag);
viewport.addEventListener("wheel",event=>{event.preventDefault();setZoom(zoom+(event.deltaY<0?.045:-.045));},{passive:false});
viewport.addEventListener("keydown",event=>{const step=24;if(event.key==="ArrowLeft")panX-=step;else if(event.key==="ArrowRight")panX+=step;else if(event.key==="ArrowUp")panY-=step;else if(event.key==="ArrowDown")panY+=step;else return;event.preventDefault();applyCamera();});
draft.addEventListener("click",()=>{
 const text=direction.value.trim();if(!selected||!text)return;
 tasks.push({id:Date.now()+"-"+Math.random().toString(16).slice(2),agentId:selected,agentName:agents[selected].name,text,priority:priority.value,createdAt:new Date().toISOString()});
 direction.value="";renderTasks();feedback.className="draft-result";feedback.textContent="أُضيفت المسودة إلى القائمة المحلية. لم تُرسل إلى الذكاء الاصطناعي ولم تُعتمد أو تُنفذ.";
});
const overviewState=document.getElementById("office-overview-state");
const overviewMetrics=document.getElementById("office-overview-metrics");
const overviewMeta=document.getElementById("office-overview-meta");
const refreshOverview=document.getElementById("refresh-overview");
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
  overviewMeta.textContent="آخر حدث مزامنة: "+(timestamps.length?formatOfficeDate(timestamps[0]):"لا توجد أحداث مسجلة")+" • جلب البيانات: "+formatOfficeDate(connectionPayload.generatedAt||storePayload.generatedAt)+" • المصدر: Supabase Cloud Relay. قد تتأخر البيانات عن قاعدة Windows حتى وصول المزامنة.";
 }catch(error){
  overviewMetrics.hidden=true;
  overviewState.textContent="تعذر تحديث المؤشرات: "+String(error.message||error);
  overviewMeta.textContent="تحقق من اتصال لوحة الإدارة وخدمة Cloud Relay. لم يتم تعديل أي بيانات.";
 }finally{refreshOverview.disabled=false;}
}
refreshOverview.addEventListener("click",loadOfficeOverview);
loadOfficeOverview();
window.PayZinaOffice={chooseAgent};
applyCamera();renderTasks();
(async()=>{try{const response=await fetch("/api/me",{cache:"no-store"});const state=await response.json();if(!response.ok||!state.authenticated||!state.mfaEnabled){location.replace("/");return;}}catch{location.replace("/");}})();
