import React,{useCallback,useEffect,useState} from "react";
import {api} from "./api-client.js";
import {qrSvg} from "./qr.js";
import "./cloud-devices.css";

const statusLabel={pending:"بانتظار الموافقة",approved:"مفعّل",rejected:"مرفوض",revoked:"ملغى"};

function PairPhone({devices=[]}){
  const [users,setUsers]=useState([]);
  const [userId,setUserId]=useState("");
  const [replaceDeviceId,setReplaceDeviceId]=useState("");
  const [pairing,setPairing]=useState(null);
  const [left,setLeft]=useState(0);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [usersLoading,setUsersLoading]=useState(true);
  useEffect(()=>{let mounted=true;(async()=>{try{
    const list=await api("/cloud/pairing/users");
    const rows=(Array.isArray(list)?list:Array.isArray(list?.data)?list.data:[]).filter(u=>u.active!==false);
    if(!mounted)return;
    setUsers(rows);setUserId(current=>rows.some(user=>user.id===current)?current:(rows[0]?.id||""));
    if(!rows.length)setError("لا يوجد مستخدم نشط ومهيأ بكلمة مرور لربط الهاتف في هذا المحل.");
  }catch(e){if(mounted)setError(e?.message||"تعذر تحميل مستخدمي الربط. تأكد من تسجيل الدخول بحساب المالك.");}
  finally{if(mounted)setUsersLoading(false);}
  })();return()=>{mounted=false;};},[]);
  useEffect(()=>{
    if(!pairing)return;
    const tick=()=>{const seconds=Math.max(0,Math.round((new Date(pairing.expiresAt).getTime()-Date.now())/1000));setLeft(seconds);if(!seconds)setPairing(null);};
    tick();const id=setInterval(tick,1000);return()=>clearInterval(id);
  },[pairing]);
  const create=async()=>{
    if(replaceDeviceId&&!window.confirm("سيُلغى هذا الهاتف المحدد وجلساته ورموز إشعاراته عند إكمال الربط. هل تريد المتابعة؟"))return;
    setBusy(true);setError("");
    try{
      const result=await api("/cloud/pairing",{method:"POST",body:JSON.stringify({sourceUserId:userId,replaceMode:replaceDeviceId?"replace":"none",replaceDeviceId:replaceDeviceId||null})});
      setPairing(result?.data||result);
    }catch(e){setError(e?.message||"تعذر إنشاء رمز الربط");}
    finally{setBusy(false);}
  };
  const code=pairing?.code||"";
  return <div className="cloudPairBox">
    <h3>ربط هاتف جديد بدون كلمة مرور</h3>
    <p>اختر مستخدماً من هذا المحل المثبت على الكمبيوتر، ثم اختر جهازاً قديماً لاستبداله أو اترك الخيار على «جهاز جديد دون استبدال». إنشاء الرمز هو موافقة المالك؛ التفعيل مباشر لمرة واحدة خلال دقيقتين.</p>
    <div className="cloudPairRow">
      <select aria-label="المستخدم المراد ربط الهاتف به" value={userId} onChange={e=>setUserId(e.target.value)} disabled={usersLoading||busy||!!pairing||users.length===0}>
        {usersLoading?<option value="">جارٍ تحميل المستخدمين...</option>:users.length===0?<option value="">لا يوجد مستخدمون متاحون</option>:users.map(u=><option key={u.id} value={u.id}>{u.name||u.username}</option>)}
      </select>
      <select aria-label="الجهاز القديم المراد استبداله" value={replaceDeviceId} onChange={e=>setReplaceDeviceId(e.target.value)} disabled={busy||!!pairing}>
        <option value="">جهاز جديد دون استبدال</option>
        {devices.filter(d=>d.platform==="android"&&d.status==="approved").map(d=><option key={d.device_id} value={d.device_id}>هاتف Android · {d.device_id}</option>)}
      </select>
      <button type="button" disabled={usersLoading||busy||!userId||users.length===0} onClick={create}>{busy?"جارٍ الإنشاء...":pairing?"رمز جديد":"إنشاء رمز ربط"}</button>
    </div>
    {error&&<div className="cloudDevicesError">{error}</div>}
    {pairing&&<div className="cloudPairResult">
      <div className="cloudPairQr" dangerouslySetInnerHTML={{__html:qrSvg("bazaarpair:"+code,{scale:6})}}/>
      <div className="cloudPairCode" dir="ltr">{code.slice(0,4)} {code.slice(4)}</div>
       <button type="button" onClick={async()=>{try{await navigator.clipboard.writeText(code);setError("تم نسخ رمز الربط. أرسله لصاحب الهاتف قبل انتهاء صلاحيته.");}catch{setError("تعذر النسخ تلقائياً؛ أدخل الرمز الظاهر يدوياً في الهاتف.");}}}>نسخ الرمز لإرساله</button>
      <small>ينتهي بعد {Math.floor(left/60)}:{String(left%60).padStart(2,"0")}</small>
    </div>}
  </div>;
}
export default function CloudDevicesView(){
  const [devices,setDevices]=useState([]);
  const [registered,setRegistered]=useState(null);
  const [loading,setLoading]=useState(true);
  const [busy,setBusy]=useState("");
  const [error,setError]=useState("");
  const [selectedDevice,setSelectedDevice]=useState(null);
  const load=useCallback(async()=>{
    try{
      const result=await api("/cloud/devices");
      setRegistered(result?.registered!==false);
      setDevices(Array.isArray(result?.devices)?result.devices:Array.isArray(result?.data?.devices)?result.data.devices:[]);
      setError("");
    }catch(e){setError(e?.message||"تعذر تحميل الأجهزة");}
    finally{setLoading(false);}
  },[]);
  useEffect(()=>{load();const id=setInterval(load,15000);return()=>clearInterval(id);},[load]);
  useEffect(()=>{if(!selectedDevice)return;const onKeyDown=e=>{if(e.key==="Escape")setSelectedDevice(null);};window.addEventListener("keydown",onKeyDown);return()=>window.removeEventListener("keydown",onKeyDown);},[selectedDevice]);
  const decide=async(deviceId,decision)=>{
    if(decision==="revoke"&&!window.confirm("فك ربط هذا الهاتف؟ سيتوقف عن الوصول إلى المحل، ولن يعود إلا برمز ربط جديد من الكمبيوتر."))return;
    setBusy(deviceId+decision);setError("");
    try{await api("/cloud/devices/decision",{method:"POST",body:JSON.stringify({deviceId,decision})});await load();setSelectedDevice(null);}
    catch(e){setError(e?.message||"تعذر تنفيذ القرار");}
    finally{setBusy("");}
  };
  return <section className="cloudDevicesView" dir="rtl">
    <header className="cloudDevicesHead"><div><h2>تفعيل هواتف Android</h2><p>إنشاء QR أو الرمز من هذا الكمبيوتر هو موافقة المالك؛ الهاتف يتفعّل مباشرة بعد المسح أو الإدخال.</p></div><button type="button" onClick={load} disabled={loading}>تحديث القائمة</button></header>
    {registered!==false&&<PairPhone devices={devices}/>}
    {error&&<div className="cloudDevicesError">{error}</div>}
    {registered===false&&<div className="cloudDevicesEmpty">لم يُسجّل هذا المحل في السحابة بعد. تأكد من تحديث قاعدة البيانات والاتصال بالإنترنت.</div>}
    {loading?<div className="cloudDevicesEmpty">جارٍ تحميل الأجهزة...</div>:devices.length===0?<div className="cloudDevicesEmpty">لا توجد طلبات أو أجهزة مسجلة حالياً.</div>:<div className="cloudDevicesList">{devices.map(d=>{
      const accountName=d.account?.display_name||d.account?.username||"حساب غير معروف";
      const deviceLabel=d.device_name||d.device_model||"هاتف Android";
      const shortId=String(d.device_id||"").slice(-5);
      return <button type="button" className="cloudDeviceRow" key={d.device_id} onClick={()=>setSelectedDevice(d)}>
        <span className="cloudDeviceGlyph" aria-hidden="true">📱</span>
        <span className="cloudDeviceSummaryText"><strong>{deviceLabel}{shortId?" · "+shortId:""}</strong><small>{accountName}</small></span>
        <span className={"cloudDeviceStatus status-"+d.status}>{statusLabel[d.status]||d.status}</span>
        <span className="cloudDeviceChevron" aria-hidden="true">‹</span>
      </button>;
    })}</div>}
    {selectedDevice&&<div className="cloudDeviceModalBackdrop" role="presentation" onMouseDown={e=>{if(e.target===e.currentTarget)setSelectedDevice(null);}}>
      <section className="cloudDeviceModal" role="dialog" aria-modal="true" aria-labelledby="cloudDeviceModalTitle" dir="rtl">
        <header className="cloudDeviceModalHead">
          <div><h3 id="cloudDeviceModalTitle">{selectedDevice.device_name||selectedDevice.device_model||"هاتف Android"}</h3><p>{selectedDevice.account?.display_name||selectedDevice.account?.username||"حساب غير معروف"}</p></div>
          <button type="button" className="cloudDeviceModalClose" aria-label="إغلاق" onClick={()=>setSelectedDevice(null)}>×</button>
        </header>
        <div className="cloudDeviceModalBody">
          <div className="cloudDeviceMeta"><span>الحالة</span><strong>{statusLabel[selectedDevice.status]||selectedDevice.status}</strong></div>
          <div className="cloudDeviceMeta"><span>المستخدم</span><strong>{selectedDevice.account?.display_name||selectedDevice.account?.username||"حساب غير معروف"}</strong></div>
          <div className="cloudDeviceMeta"><span>اسم الدخول</span><strong>{selectedDevice.account?.username||"—"}</strong></div>
          <div className="cloudDeviceMeta"><span>معرّف الجهاز</span><code>{selectedDevice.device_id}</code></div>
          <div className="cloudDeviceMeta"><span>إصدار التطبيق</span><strong>{selectedDevice.app_version||"غير معروف"}</strong></div>
          <div className="cloudDeviceMeta"><span>آخر اتصال</span><strong>{selectedDevice.last_seen_at?new Date(selectedDevice.last_seen_at).toLocaleString("ar-DZ"):"—"}</strong></div>
        </div>
        <div className="cloudDeviceActions">
          {selectedDevice.status!=="approved"&&<button type="button" disabled={!!busy} onClick={()=>decide(selectedDevice.device_id,"approve")}>{busy===selectedDevice.device_id+"approve"?"جارٍ...":"قبول"}</button>}
          {selectedDevice.status!=="rejected"&&<button type="button" className="danger" disabled={!!busy} onClick={()=>decide(selectedDevice.device_id,"reject")}>{busy===selectedDevice.device_id+"reject"?"جارٍ...":"رفض"}</button>}
          {selectedDevice.status==="approved"&&<button type="button" className="danger" disabled={!!busy} onClick={()=>decide(selectedDevice.device_id,"revoke")}>فك ربط الهاتف</button>}
        </div>
      </section>
    </div>}
  </section>;
}
