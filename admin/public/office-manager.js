(()=> {
 "use strict";
 const agents=[
  {id:"bazaar_sync",name:"بزار كل شيء بالمعقول",role:"مراقبة اتصال ومزامنة المحل",scope:"هذا المحل فقط"},
  {id:"store_dev_sync",name:"محل تطوير",role:"مراقبة مستقلة لاتصال ومزامنة المحل",scope:"هذا المحل فقط"},
  {id:"security",name:"الأمن",role:"فحص أمني للبرنامج والأجهزة والسحابة",scope:"قراءة وفحص؛ لا إصلاح دون موافقة"},
  {id:"issue_detection",name:"اكتشاف المشاكل",role:"تشخيص مشاكل الكمبيوتر والهاتف والخادم والسحابة",scope:"تشخيص واقتراح؛ لا إصلاح دون موافقة"}
 ];
 const labels={pending_manager:"بانتظار قرار المدير",approved:"وافق المدير — بانتظار تنفيذ مصرح",rejected:"مرفوض",resolved:"تم الحل"};
 const severity={critical:"حرج",warning:"تحذير",info:"معلومة"};
 const host=document.querySelector(".office-live-overview");
 if(!host)return;
 const section=document.createElement("section");section.className="manager-office";section.id="manager-office";
 const heading=document.createElement("div");heading.className="manager-office-heading";
 const title=document.createElement("div");const h=document.createElement("b");h.textContent="مكتب مساعد المدير";const sub=document.createElement("small");sub.textContent="صندوق التقارير الموحد — يرفع القرارات والنتائج إلى المدير";title.append(h,sub);
 const refresh=document.createElement("button");refresh.type="button";refresh.textContent="تحديث التقارير";heading.append(title,refresh);
 const agentsBox=document.createElement("div");agentsBox.className="manager-agents";
 agents.forEach(agent=>{const card=document.createElement("div");card.className="manager-agent";const name=document.createElement("b");name.textContent=agent.name;const role=document.createElement("span");role.textContent=agent.role;const scope=document.createElement("small");scope.textContent="النطاق: "+agent.scope;card.append(name,role,scope);agentsBox.append(card);});
 const summary=document.createElement("div");summary.className="manager-summary";
 const list=document.createElement("ul");list.className="manager-report-list";
 const foot=document.createElement("p");foot.className="manager-footnote";foot.textContent="المراقبة الحالية: فحص دوري كل 5 دقائق أثناء فتح المكتب، وليست عاملاً خادمياً مستمراً بعد. الوكيل الأول يقرأ حالة المتجر ووجود لقطة Cloud Relay فقط، ولا يثبت اتصال قاعدة Windows مباشرة؛ الوكيل الثاني يرصد تأخر الرفع وأحداث الأجهزة. الأمن وتشخيص الأعطال ينتظران سجلات وHeartbeat من العملاء والخادم. مراقبة الأمن وأخطاء التطبيقات والأجهزة غير المتصلة تحتاج إلى إرسال سجلات وHeartbeat من تطبيقات Windows والهاتف والخادم. الموافقة تسجل قرار المدير ولا تنفذ إصلاحاً تلقائياً.";
 section.append(heading,agentsBox,summary,list,foot);host.after(section);
 function node(tag,cls,text){const el=document.createElement(tag);if(cls)el.className=cls;if(text!==undefined)el.textContent=text;return el;}
 function date(value){const d=new Date(value);return Number.isFinite(d.getTime())?new Intl.DateTimeFormat("ar-DZ",{dateStyle:"medium",timeStyle:"short"}).format(d):"—";}
 function render(data){
  const reports=Array.isArray(data.reports)?data.reports:[];
  const pending=reports.filter(r=>r.status==="pending_manager").length;
  const critical=reports.filter(r=>r.severity==="critical"&&r.status==="pending_manager").length;
  summary.replaceChildren();
  [[reports.length,"إجمالي التقارير"],[pending,"بانتظار قرارك"],[critical,"تقارير حرجة"]].forEach(([n,label])=>{const card=node("div","manager-summary-card");card.append(node("b","",String(n)),node("small","",label));summary.append(card);});
  list.replaceChildren();
  if(!reports.length)list.append(node("li","manager-empty","لا توجد تقارير واردة حتى الآن."));
  reports.forEach(report=>{
   const item=node("li","manager-report manager-"+report.severity);
   const top=node("div","manager-report-top");
   top.append(node("b","",report.title),node("span","manager-severity",severity[report.severity]||report.severity));
   const meta=node("small","manager-report-meta",report.report_ref+" • "+report.agent_name+" • "+(report.source||"مصدر غير محدد")+" • "+date(report.created_at)+(report.duplicate_count>1?" • تكرار: "+report.duplicate_count:""));
   const details=node("p","",report.details);
   item.append(top,meta,details);
   if(report.suggestion)item.append(node("p","manager-suggestion","اقتراح الوكيل: "+report.suggestion));
   item.append(node("span","manager-status",labels[report.status]||report.status));
   if(report.status==="pending_manager"){
    const actions=node("div","manager-actions");
    for(const [action,label] of [["approve","الموافقة على المقترح"],["reject","رفض"]]){
     const button=node("button","",label);button.type="button";
     button.addEventListener("click",async()=>{button.disabled=true;try{
      const response=await fetch("/api/office/manager/reports/"+encodeURIComponent(report.id)+"/"+action,{method:"POST",headers:{"content-type":"application/json"},body:"{}"});
      const payload=await response.json();if(!response.ok)throw new Error(payload.error||"تعذر حفظ القرار.");
      foot.textContent=payload.note||"تم حفظ القرار.";await load();
     }catch(error){foot.textContent=String(error.message||error);button.disabled=false;}});
     actions.append(button);
    }
    item.append(actions);
   }
   list.append(item);
  });
 }
 async function load(){
  refresh.disabled=true;
  try{const response=await fetch("/api/office/manager/reports",{cache:"no-store"});const payload=await response.json();if(!response.ok)throw new Error(payload.error||"تعذر تحميل التقارير.");render(payload);}
  catch(error){list.replaceChildren(node("li","manager-empty","تعذر تحميل التقارير: "+String(error.message||error)));}
  finally{refresh.disabled=false;}
 }
 async function publishFromSyncAlerts(alerts, stores){
  const target="بزار كل شيء بالمعقول";
  const store=(Array.isArray(stores)?stores:[]).find(row=>String(row.display_name||row.store_key||"").trim()===target);
  const connectionReports=[];
  if(store && store.status!=="active"){
   connectionReports.push({agentId:"bazaar_sync",source:target,title:"حالة المحل غير نشطة في Cloud Relay",details:"حالة تسجيل المحل الحالية: "+String(store.status||"غير معروفة")+". هذا مؤشر سحابي وليس فحصاً مباشراً لقاعدة بيانات Windows.",suggestion:"تحقق من اتصال المحل وخدمة Cloud Relay ثم أعد الفحص.",severity:"critical",category:"connection"});
  }else if(store && !store.metrics?.snapshotUpdatedAt){
   connectionReports.push({agentId:"bazaar_sync",source:target,title:"لا توجد لقطة بيانات حديثة للمحل",details:"لم تصل لقطة بيانات للمحل عبر Cloud Relay؛ لا يمكن تأكيد اتصال قاعدة البيانات من البيانات المتاحة.",suggestion:"تحقق من تشغيل تطبيق المحل وإرسال Heartbeat ولقطة البيانات.",severity:"warning",category:"connection"});
  }
  const syncAlerts=(Array.isArray(alerts)?alerts:[]).filter(a=>String(a.store||"").trim()===target);
  syncAlerts.forEach(alert=>{
   const isPhone=String(alert.message||"").includes("هاتف");
   connectionReports.push({agentId:"store_dev_sync",source:target,title:isPhone?"انقطاع اتصال هاتف مرتبط":"تأخر أو توقف مزامنة المحل",details:String(alert.message||"تم رصد حالة تحتاج إلى مراجعة."),suggestion:"تحقق من اتصال الكمبيوتر والإنترنت وخدمة المزامنة، ثم أعد الفحص بعد عودة الاتصال.",severity:alert.level==="critical"?"critical":"warning",category:"sync"});
  });
  for(const body of connectionReports){
   try{await fetch("/api/office/manager/reports",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});}
   catch{/* The next monitoring cycle retries report delivery. */}
  }
  if(connectionReports.length)void load();
 }
 refresh.addEventListener("click",load);
 window.PayZinaManagerOffice=Object.freeze({publishFromSyncAlerts,refresh:load});
 void load();window.setInterval(load,15000);
})();
