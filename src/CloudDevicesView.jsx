import React,{useCallback,useEffect,useState} from "react";
import {api} from "./api-client.js";
import {qrSvg} from "./qr.js";
import "./cloud-devices.css";

const statusLabel={pending:"بانتظار الموافقة",approved:"مفعّل",rejected:"مرفوض",revoked:"ملغى"};

function PairPhone(){
  const [users,setUsers]=useState([]);
  const [userId,setUserId]=useState("");
  const [pairing,setPairing]=useState(null);
  const [left,setLeft]=useState(0);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  useEffect(()=>{(async()=>{try{
    const list=await api("/users");
    const rows=(Array.isArray(list)?list:Array.isArray(list?.data)?list.data:[]).filter(u=>u.active!==false);
    setUsers(rows);setUserId(current=>current||rows[0]?.id||"");
  }catch{}})();},[]);
  useEffect(()=>{
    if(!pairing)return;
    const tick=()=>{const seconds=Math.max(0,Math.round((new Date(pairing.expiresAt).getTime()-Date.now())/1000));setLeft(seconds);if(!seconds)setPairing(null);};
    tick();const id=setInterval(tick,1000);return()=>clearInterval(id);
  },[pairing]);
  const create=async()=>{
    setBusy(true);setError("");
    try{
      const result=await api("/cloud/pairing",{method:"POST",body:JSON.stringify({sourceUserId:userId})});
      setPairing(result?.data||result);
    }catch(e){setError(e?.message||"تعذر إنشاء رمز الربط");}
    finally{setBusy(false);}
  };
  const code=pairing?.code||"";
  return <div className="cloudPairBox">
    <h3>ربط هاتف جديد بدون كلمة مرور</h3>
    <p>اختر المستخدم، ثم امسح الرمز من الهاتف (شاشة الدخول ← ربط بالكمبيوتر). الرمز يعمل مرة واحدة لمدة دقيقتين.</p>
    <div className="cloudPairRow">
      <select value={userId} onChange={e=>setUserId(e.target.value)} disabled={busy||!!pairing}>
        {users.map(u=><option key={u.id} value={u.id}>{u.name||u.username}</option>)}
      </select>
      <button type="button" disabled={busy||!userId} onClick={create}>{busy?"جارٍ الإنشاء...":pairing?"رمز جديد":"إنشاء رمز ربط"}</button>
    </div>
    {error&&<div className="cloudDevicesError">{error}</div>}
    {pairing&&<div className="cloudPairResult">
      <div className="cloudPairQr" dangerouslySetInnerHTML={{__html:qrSvg("bazaarpair:"+code,{scale:6})}}/>
      <div className="cloudPairCode" dir="ltr">{code.slice(0,4)} {code.slice(4)}</div>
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
  const decide=async(deviceId,decision)=>{
    setBusy(deviceId+decision);setError("");
    try{await api("/cloud/devices/decision",{method:"POST",body:JSON.stringify({deviceId,decision})});await load();}
    catch(e){setError(e?.message||"تعذر تنفيذ القرار");}
    finally{setBusy("");}
  };
  return <section className="cloudDevicesView" dir="rtl">
    <header className="cloudDevicesHead"><div><h2>تفعيل هواتف Android</h2><p>لا يستطيع الهاتف الدخول أو مزامنة بيانات المحل قبل موافقة المالك.</p></div><button type="button" onClick={load} disabled={loading}>تحديث القائمة</button></header>
    {registered!==false&&<PairPhone/>}
    {error&&<div className="cloudDevicesError">{error}</div>}
    {registered===false&&<div className="cloudDevicesEmpty">لم يُسجّل هذا المحل في السحابة بعد. تأكد من تحديث قاعدة البيانات والاتصال بالإنترنت.</div>}
    {loading?<div className="cloudDevicesEmpty">جارٍ تحميل الأجهزة...</div>:devices.length===0?<div className="cloudDevicesEmpty">لا توجد طلبات أو أجهزة مسجلة حالياً.</div>:<div className="cloudDevicesList">{devices.map(d=>{
      const accountName=d.account?.display_name||d.account?.username||"حساب غير معروف";
      const deviceLabel=d.device_name||d.device_model||"هاتف Android";
      const shortId=String(d.device_id||"").slice(-5);
      return <details className="cloudDeviceDetails" key={d.device_id}>
        <summary className="cloudDeviceSummary">
          <span className="cloudDeviceGlyph" aria-hidden="true">📱</span>
          <span className="cloudDeviceSummaryText"><strong>{deviceLabel}{shortId?" · "+shortId:""}</strong><small>{accountName}</small></span>
          <span className={"cloudDeviceStatus status-"+d.status}>{statusLabel[d.status]||d.status}</span>
          <span className="cloudDeviceChevron" aria-hidden="true">⌄</span>
        </summary>
        <div className="cloudDeviceDetailsBody">
          <div className="cloudDeviceMeta"><span>المستخدم</span><strong>{accountName}</strong></div>
          <div className="cloudDeviceMeta"><span>اسم الدخول</span><strong>{d.account?.username||"—"}</strong></div>
          <div className="cloudDeviceMeta"><span>معرّف الجهاز</span><code>{d.device_id}</code></div>
          <div className="cloudDeviceMeta"><span>إصدار التطبيق</span><strong>{d.app_version||"غير معروف"}</strong></div>
          <div className="cloudDeviceMeta"><span>آخر اتصال</span><strong>{d.last_seen_at?new Date(d.last_seen_at).toLocaleString("ar-DZ"):"—"}</strong></div>
          <div className="cloudDeviceActions">
            {d.status!=="approved"&&<button type="button" disabled={!!busy} onClick={()=>decide(d.device_id,"approve")}>{busy===d.device_id+"approve"?"جارٍ...":"قبول"}</button>}
            {d.status!=="rejected"&&<button type="button" className="danger" disabled={!!busy} onClick={()=>decide(d.device_id,"reject")}>{busy===d.device_id+"reject"?"جارٍ...":"رفض"}</button>}
            {d.status==="approved"&&<button type="button" className="danger" disabled={!!busy} onClick={()=>decide(d.device_id,"revoke")}>إلغاء التفعيل</button>}
          </div>
        </div>
      </details>;
    })}</div>}
  </section>;
}
