import React,{useCallback,useEffect,useState} from "react";
import {api} from "./api-client.js";
import "./cloud-devices.css";

const statusLabel={pending:"بانتظار الموافقة",approved:"مفعّل",rejected:"مرفوض",revoked:"ملغى"};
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
    {error&&<div className="cloudDevicesError">{error}</div>}
    {registered===false&&<div className="cloudDevicesEmpty">لم يُسجّل هذا المحل في السحابة بعد. تأكد من تحديث قاعدة البيانات والاتصال بالإنترنت.</div>}
    {loading?<div className="cloudDevicesEmpty">جارٍ تحميل الأجهزة...</div>:devices.length===0?<div className="cloudDevicesEmpty">لا توجد طلبات أو أجهزة مسجلة حالياً.</div>:<div className="cloudDevicesList">{devices.map(d=><article className="cloudDeviceCard" key={d.device_id}>
      <div className="cloudDeviceInfo"><strong>{d.account?.display_name||d.account?.username||"حساب غير معروف"} — هاتف Android</strong><span>اسم المستخدم: {d.account?.username||"—"}</span><span>معرّف الجهاز: <code>{d.device_id}</code></span><small>إصدار التطبيق: {d.app_version||"غير معروف"}</small><small>آخر اتصال: {d.last_seen_at?new Date(d.last_seen_at).toLocaleString("ar-DZ"):"—"}</small></div>
      <span className={"cloudDeviceStatus status-"+d.status}>{statusLabel[d.status]||d.status}</span>
      <div className="cloudDeviceActions">
        {d.status!=="approved"&&<button type="button" disabled={!!busy} onClick={()=>decide(d.device_id,"approve")}>{busy===d.device_id+"approve"?"جارٍ...":"قبول"}</button>}
        {d.status!=="rejected"&&<button type="button" className="danger" disabled={!!busy} onClick={()=>decide(d.device_id,"reject")}>{busy===d.device_id+"reject"?"جارٍ...":"رفض"}</button>}
        {d.status==="approved"&&<button type="button" className="danger" disabled={!!busy} onClick={()=>decide(d.device_id,"revoke")}>إلغاء التفعيل</button>}
      </div>
    </article>)}</div>}
  </section>;
}
