import React,{useEffect,useState} from 'react';
import {Settings,Store,ReceiptText,Save,RefreshCw,History,RotateCcw,Warehouse,Monitor,MapPin} from 'lucide-react';
import './settings.css';
import BackupView from './BackupView.jsx';
import {api,apiEnabled} from './api-client.js';

const formatUpdateBytes=value=>{
  const bytes=Math.max(0,Number(value)||0);
  if(bytes<1024)return `${Math.round(bytes)} بايت`;
  const units=['ك.ب','م.ب','ج.ب'];
  let size=bytes/1024,index=0;
  while(size>=1024&&index<units.length-1){size/=1024;index++;}
  return `${size.toFixed(1)} ${units[index]}`;
};

const defaults={
  shopName:'',phone:'',address:'',currency:'دج',
  stagnant:{days:30,minProfitPercent:5,discountFirst:10,discountSecond:15,discountThird:20},
  zakat:{nisab:1800000,rate:2.5,hawlDays:354,startDate:''}
};

const copyStagnant=v=>({
  days:Number(v?.days??30),
  minProfitPercent:Number(v?.minProfitPercent??5),
  discountFirst:Number(v?.discountFirst??10),
  discountSecond:Number(v?.discountSecond??15),
  discountThird:Number(v?.discountThird??20)
});

function normalizeSettings(x,current=defaults){
  const store=x?.store||{};
  return {
    ...current,
    shopName:store.store_name??current.shopName,
    phone:store.phone??'',
    address:store.address??'',
    currency:store.currency==='DZD'?'دج':(store.currency??current.currency),
    stagnant:copyStagnant(x?.stagnant??current.stagnant),
    zakat:{nisab:Number(x?.zakat?.nisab??current.zakat?.nisab??1800000),rate:Number(x?.zakat?.rate??current.zakat?.rate??2.5),hawlDays:Number(x?.zakat?.hawlDays??current.zakat?.hawlDays??354),startDate:x?.zakat?.startDate??current.zakat?.startDate??''}
  };
}

export default function SettingsView({mustChangePassword=false,onPasswordChanged}){
  const remote=apiEnabled();
  const[form,setForm]=useState({...defaults,stagnant:copyStagnant(defaults.stagnant)});
  const[msg,setMsg]=useState('');
  const[saving,setSaving]=useState(false);
  const[savingStagnant,setSavingStagnant]=useState(false);
  const[stagnantMsg,setStagnantMsg]=useState('');
  const[updateInfo,setUpdateInfo]=useState({version:'',checking:false,message:'',versions:[],downloadProgress:null});
  const[deviceInfo,setDeviceInfo]=useState({});
  const[activeSection,setActiveSection]=useState('shop');
  const[firstSetup,setFirstSetup]=useState(false);
  const[passwordForm,setPasswordForm]=useState({currentPassword:'',newPassword:'',confirmPassword:''});
  const[passwordBusy,setPasswordBusy]=useState(false);
  const[passwordMsg,setPasswordMsg]=useState('');


  const load=async()=>{
    if(!remote||mustChangePassword)return;
    try{
      const setup=await api('/setup/status');
      setFirstSetup(Boolean(setup?.needsSetup));
      const x=await api('/settings');
      setForm(prev=>normalizeSettings(x,prev));
    }catch(err){setMsg(err?.message||'تعذر تحميل الإعدادات من الخادم');}
  };

  useEffect(()=>{
    const unsubscribe=window.desktopAPI?.onUpdateProgress?.(progress=>{
      setUpdateInfo(v=>({...v,downloadProgress:progress||null}));
    });
    load();
    try{window.desktopAPI?.getInfo?.().then(x=>{setUpdateInfo(v=>({...v,version:x?.version||''}));setDeviceInfo(x||{});}).catch(()=>{});}catch{}
    try{window.desktopAPI?.listPreviousVersions?.().then(x=>setUpdateInfo(v=>({...v,versions:Array.isArray(x)?x:[]}))).catch(()=>{});}catch{}
    return ()=>{if(typeof unsubscribe==='function')unsubscribe();};
  },[remote,mustChangePassword]);

  const save=async()=>{
    if(saving)return;
    if(firstSetup&&String(form.shopName||'').trim().length<2){setMsg('أدخل اسم المحل (حرفان على الأقل) لإكمال الإعداد الأولي.');return;}
    try{
      setSaving(true);setMsg('جاري حفظ الإعدادات...');
      if(!remote){setMsg('تم حفظ الإعدادات محليًا');return;}
      await api('/settings',{method:'PUT',body:JSON.stringify({
        shopName:form.shopName??'',phone:form.phone??'',address:form.address??'',
        currency:form.currency??'دج'
      })});
      const saved=await api('/settings');
      setForm(prev=>normalizeSettings(saved,prev));
      setFirstSetup(false);
      setMsg('تم حفظ الإعدادات بنجاح');
    }catch(err){setMsg(err?.message||'تعذر حفظ الإعدادات');}
    finally{setSaving(false);}
  };

  const saveStagnant=async()=>{
  if(savingStagnant)return;

  try{
    setSavingStagnant(true);
    setStagnantMsg('جاري حفظ إعدادات المخزون الراكد...');

    if(!remote){
      setStagnantMsg('تم حفظ إعدادات المخزون الراكد محليًا');
      return;
    }

    const stagnant=copyStagnant(form.stagnant);

    const result=await api('/settings/stagnant',{
      method:'PUT',
      body:JSON.stringify({stagnant})
    });

    const saved={
      days:Number(result?.days??result?.stagnant_days??stagnant.days),
      minProfitPercent:Number(
        result?.minProfitPercent??
        result?.stagnant_min_profit_percent??
        stagnant.minProfitPercent
      ),
      discountFirst:Number(
        result?.discountFirst??
        result?.stagnant_discount_first??
        stagnant.discountFirst
      ),
      discountSecond:Number(
        result?.discountSecond??
        result?.stagnant_discount_second??
        stagnant.discountSecond
      ),
      discountThird:Number(
        result?.discountThird??
        result?.stagnant_discount_third??
        stagnant.discountThird
      )
    };

    setForm(prev=>({
      ...prev,
      stagnant:saved
    }));

    setStagnantMsg(
      `تم حفظ إعدادات المخزون الراكد: ${saved.days} يومًا`
    );

  }catch(err){
    setStagnantMsg(
      err?.message||'تعذر حفظ إعدادات المخزون الراكد'
    );
  }finally{
    setSavingStagnant(false);
  }
};

  const resetStagnant=()=>{
    setForm(prev=>({...prev,stagnant:copyStagnant(defaults.stagnant)}));
    setStagnantMsg('تمت استعادة القيم الافتراضية محليًا. اضغط حفظ المخزون الراكد لتطبيقها.');
  };


  const checkUpdates=async()=>{
    if(!window.desktopAPI?.checkForUpdates){setUpdateInfo(v=>({...v,message:'التحديث متاح في نسخة Windows المثبتة فقط.'}));return;}
    setUpdateInfo(v=>({...v,checking:true,message:'',downloadProgress:null}));
    try{
      const result=await window.desktopAPI.checkForUpdates();
      let message='لا يوجد إصدار أحدث.';
      if(result?.ok===false)message=result.error||'تعذر فحص التحديث. حاول مرة أخرى.';
      else if(result?.skipped)message='فحص التحديث متاح في نسخة Windows المثبتة فقط.';
      else if(result?.available&&result?.postponed)message=`تم تأجيل الإصدار ${result.version}.`;
      else if(result?.updated)message='تم بدء التحديث وإعادة تشغيل البرنامج.';
      else if(result?.available&&result?.requiresLogin)message=`الإصدار ${result.version} متاح. سجّل الدخول قبل بدء التحديث.`;
      else if(result?.available&&result?.version)message=`الإصدار المتاح: ${result.version}`;
      else if(result?.error)message=result.error;
      setUpdateInfo(v=>({...v,checking:false,message,downloadProgress:result?.updated?v.downloadProgress:null}));
      window.desktopAPI?.listPreviousVersions?.().then(x=>setUpdateInfo(v=>({...v,versions:Array.isArray(x)?x:v.versions}))).catch(()=>{});
    }catch(err){setUpdateInfo(v=>({...v,checking:false,message:err?.message||'تعذر فحص التحديث',downloadProgress:null}));}
  };

  const rollback=async(version)=>{
    try{
      setUpdateInfo(v=>({...v,checking:true,message:''}));
      const result=await window.desktopAPI.rollbackVersion(version);
      setUpdateInfo(v=>({...v,checking:false,message:result?.cancelled?'تم إلغاء الاستعادة.':'بدأت استعادة الإصدار السابق وسيعاد تشغيل البرنامج.'}));
    }catch(err){setUpdateInfo(v=>({...v,checking:false,message:err?.message||'تعذر استعادة الإصدار'}));}
  };

  const submitPasswordChange=async event=>{
    event.preventDefault();
    if(passwordBusy)return;
    if(!/^\d{4,15}$/.test(passwordForm.newPassword)){setPasswordMsg('كلمة المرور الجديدة يجب أن تتكون من 4 إلى 15 رقماً.');return;}
    if(passwordForm.newPassword!==passwordForm.confirmPassword){setPasswordMsg('تأكيد كلمة المرور غير مطابق.');return;}
    try{
      setPasswordBusy(true);setPasswordMsg('جارٍ تغيير كلمة المرور...');
      await api('/auth/change-password',{method:'POST',body:JSON.stringify({currentPassword:passwordForm.currentPassword,newPassword:passwordForm.newPassword})});
      setPasswordForm({currentPassword:'',newPassword:'',confirmPassword:''});
      setPasswordMsg('تم تغيير كلمة المرور بنجاح. يمكنك الآن استخدام البرنامج.');
      onPasswordChanged?.();
    }catch(error){setPasswordMsg(error?.message||'تعذر تغيير كلمة المرور.');}
    finally{setPasswordBusy(false);}
  };

  if(mustChangePassword)return <main className="temporaryPasswordScreen" dir="rtl">
    <section className="temporaryPasswordCard" aria-labelledby="temporary-password-title">
      <header className="temporaryPasswordHeader">
        <h1 id="temporary-password-title">تغيير كلمة المرور المؤقتة</h1>
        <p>هذه كلمة مرور مؤقتة. يجب تعيين كلمة مرور جديدة قبل متابعة استخدام البرنامج.</p>
      </header>
      <form onSubmit={submitPasswordChange} className="temporaryPasswordForm">
        <label>كلمة المرور المؤقتة<input type="password" inputMode="numeric" autoComplete="current-password" value={passwordForm.currentPassword} onChange={e=>setPasswordForm(v=>({...v,currentPassword:e.target.value.replace(/[^0-9]/g,'').slice(0,15)}))} required /></label>
        <label>كلمة المرور الجديدة<input type="password" inputMode="numeric" autoComplete="new-password" value={passwordForm.newPassword} onChange={e=>setPasswordForm(v=>({...v,newPassword:e.target.value.replace(/[^0-9]/g,'').slice(0,15)}))} required /></label>
        <label>تأكيد كلمة المرور الجديدة<input type="password" inputMode="numeric" autoComplete="new-password" value={passwordForm.confirmPassword} onChange={e=>setPasswordForm(v=>({...v,confirmPassword:e.target.value.replace(/[^0-9]/g,'').slice(0,15)}))} required /></label>
        <button className="temporaryPasswordSubmit" type="submit" disabled={passwordBusy}>{passwordBusy?'جارٍ الحفظ...':'حفظ كلمة المرور الجديدة'}</button>
        {passwordMsg&&<p className="temporaryPasswordMessage" role="status" aria-live="polite">{passwordMsg}</p>}
      </form>
    </section>
  </main>;

  return <div className="settingsView" dir="rtl">
    <div className="settingsHeader"><h1><Settings/> {firstSetup?'إعداد المحل لأول مرة':'الإعدادات العامة'}</h1><p>{firstSetup?'أدخل اسم المحل وبياناته الأساسية. سيُحفظ الإعداد محلياً، ويمكن ربط الهاتف بعد ذلك.':'إدارة معلومات المحل والإعدادات الأساسية للبرنامج.'}</p></div>

    <nav className="settingsSectionTabs" aria-label="أقسام الإعدادات">
      <button type="button" className={activeSection==='shop'?'active':''} aria-current={activeSection==='shop'?'page':undefined} onClick={()=>setActiveSection('shop')}>معلومات المحل والفواتير</button>
      <button type="button" className={activeSection==='updates'?'active':''} aria-current={activeSection==='updates'?'page':undefined} onClick={()=>setActiveSection('updates')}>تحديث البرنامج</button>
      <button type="button" className={activeSection==='stagnant'?'active':''} aria-current={activeSection==='stagnant'?'page':undefined} onClick={()=>setActiveSection('stagnant')}>المخزون الراكد</button>
      <button type="button" className={activeSection==='backup'?'active':''} aria-current={activeSection==='backup'?'page':undefined} onClick={()=>setActiveSection('backup')}>النسخ الاحتياطي</button>
    </nav>

    <div className="settingsGrid">
      <section className={"settingsCard settingsSectionCard " + (activeSection==="shop" ? "isActive" : "")}>
        <div className="settingsCardHead"><Store/><div><h2>معلومات المحل</h2><p>تُحفظ في PostgreSQL.</p></div></div>
        {firstSetup&&<div className="settingsMessage">هذه قاعدة بيانات محل جديد. أكمل اسم المحل واحفظه مرة واحدة قبل ربط الهاتف. لا يؤثر هذا الإعداد على المحلات التي تستقبل تحديثاً.</div>}
        <div className="shopDetailsLayout">
          <div className="settingsForm shopDetailsForm">
            <label>اسم المحل<input value={form.shopName||''} onChange={e=>setForm(v=>({...v,shopName:e.target.value}))}/></label>
            <small className="cloudStoreIdentityHint">يُستخدم هذا الاسم عند أول تسجيل سحابي لتعريف المحل، لذلك يجب أن يكون فريداً. بعد التسجيل يبقى معرّف المتجر ثابتاً حتى لو تغيّر الاسم الظاهر على الفواتير.</small>
            <label>رقم الهاتف<input type="tel" value={form.phone||''} onChange={e=>setForm(v=>({...v,phone:e.target.value}))}/></label>
            <label className="shopAddressField">العنوان الكامل للمحل
              <textarea rows="3" value={form.address||''} onChange={e=>setForm(v=>({...v,address:e.target.value}))} placeholder="الولاية، البلدية، الحي، الشارع..." />
            </label>
          </div>
          <div className="shopDeviceInfo">
          <div className="shopInfoSubhead"><Monitor size={17}/><strong>معلومات الجهاز والبرنامج</strong></div>
          <div className="shopDeviceInfoGrid">
            <div><span>اسم الجهاز</span><strong>{deviceInfo.deviceName||'غير متاح'}</strong></div>
            <div><span>نظام التشغيل</span><strong>{deviceInfo.platform==='win32'?'Windows':deviceInfo.platform==='darwin'?'macOS':deviceInfo.platform==='linux'?'Linux':deviceInfo.platform||'نسخة المتصفح'}</strong></div>
            <div><span>إصدار النظام</span><strong>{deviceInfo.osVersion||'—'}</strong></div>
            <div><span>معمارية الجهاز</span><strong>{deviceInfo.arch||'—'}</strong></div>
            <div><span>إصدار البرنامج</span><strong>{deviceInfo.version||'—'}</strong></div>
          </div>
          <small>معلومات الجهاز تُقرأ تلقائيًا ولا يمكن تعديلها من هذه الصفحة.</small>
          </div>
        </div>
      </section>

      <section className={"settingsCard updateCard settingsSectionCard " + (activeSection==="updates" ? "isActive" : "")}>
          <div className="settingsCardHead"><RefreshCw/><div><h2>تحديث البرنامج</h2><p>يفحص البرنامج تلقائيًا بعد تسجيل الدخول، ويسألك قبل التحديث.</p></div></div>
          <div className="updatePanel">
            <div className="updateCurrent"><span>الإصدار الحالي</span><strong>{updateInfo.version||'—'}</strong></div>
            <div className="updateCheckActionRow">
              <button type="button" className="updateCheckButton" onClick={checkUpdates} disabled={updateInfo.checking}>
                <RefreshCw size={16} className={updateInfo.checking?'isSpinning':''}/>
                {updateInfo.checking?'جاري التحقق من التحديثات...':'التحقق من وجود تحديث'}
              </button>
              {updateInfo.downloadProgress&&<strong className="updateDownloadPercentInline" role="status" aria-live="polite">{Math.round(updateInfo.downloadProgress.percent||0)}%</strong>}
            </div>
            {updateInfo.downloadProgress&&<div className="updateDownloadProgress" role="status" aria-live="polite">
              <div className="updateDownloadProgressTop"><strong>جاري تنزيل التحديث</strong><strong>{Math.round(updateInfo.downloadProgress.percent||0)}%</strong></div>
              <progress max="100" value={Math.max(0,Math.min(100,updateInfo.downloadProgress.percent||0))} aria-label="نسبة تنزيل التحديث"/>
              <div className="updateDownloadProgressDetails" dir="rtl">
                <span>{formatUpdateBytes(updateInfo.downloadProgress.transferred)} من {updateInfo.downloadProgress.total>0?formatUpdateBytes(updateInfo.downloadProgress.total):'جارٍ تحديد الحجم'}</span>
                <span>السرعة: {formatUpdateBytes(updateInfo.downloadProgress.bytesPerSecond)}/ث</span>
              </div>
            </div>}
            {updateInfo.message&&<div className="settingsMessage">{updateInfo.message}</div>}
            <div className="rollbackBlock"><div className="rollbackHead"><History size={17}/><strong>آخر 3 إصدارات محفوظة</strong></div>
              {updateInfo.versions?.length?<div className="rollbackList">{updateInfo.versions.map(v=><div className="rollbackItem" key={v.version}><div><strong>{v.version}</strong><small>{v.createdAt?new Date(v.createdAt).toLocaleString('ar-DZ'):''}</small></div><button onClick={()=>rollback(v.version)} disabled={updateInfo.checking}><RotateCcw size={15}/> استعادة</button></div>)}</div>:<div className="rollbackEmpty">لا توجد إصدارات سابقة محفوظة بعد.</div>}
            </div>
          </div>
        </section>

              <section className={"settingsCard stagnantSettingsCard settingsSectionCard " + (activeSection==="stagnant" ? "isActive" : "")}>
          <div className="settingsCardHead"><Warehouse/><div><h2>تصريف المخزون الراكد</h2><p>إعداد مستقل يُحفظ مباشرة في PostgreSQL.</p></div></div>
          <div className="settingsForm stagnantSettingsForm">
            <label>يعتبر المنتج راكدًا بعد<input type="number" min="30" max="3650" step="1" value={form.stagnant?.days??30} onChange={e=>setForm(v=>({...v,stagnant:{...v.stagnant,days:e.target.value}}))}/><small>يومًا</small></label>
            <label>الحد الأدنى للربح فوق التكلفة<input type="number" min="0" max="100" step="0.1" value={form.stagnant?.minProfitPercent??5} onChange={e=>setForm(v=>({...v,stagnant:{...v.stagnant,minProfitPercent:e.target.value}}))}/><small>%</small></label>
            <label>الخصم الأول<input type="number" min="0" max="100" step="0.1" value={form.stagnant?.discountFirst??10} onChange={e=>setForm(v=>({...v,stagnant:{...v.stagnant,discountFirst:e.target.value}}))}/><small>عند مدة الركود</small></label>
            <label>الخصم الثاني<input type="number" min="0" max="100" step="0.1" value={form.stagnant?.discountSecond??15} onChange={e=>setForm(v=>({...v,stagnant:{...v.stagnant,discountSecond:e.target.value}}))}/><small>عند ضعف المدة</small></label>
            <label>الخصم الثالث<input type="number" min="0" max="100" step="0.1" value={form.stagnant?.discountThird??20} onChange={e=>setForm(v=>({...v,stagnant:{...v.stagnant,discountThird:e.target.value}}))}/><small>عند 4 أضعاف المدة</small></label>
            <div style={{display:'flex',gap:'8px',alignItems:'center',flexWrap:'wrap'}}>
              <button type="button" className="resetStagnant" onClick={resetStagnant}><RotateCcw size={16}/> استعادة الافتراضي</button>
<button
  type="button"
  className={`saveStagnantBtn${savingStagnant?' isSaving':''}`}
  onClick={saveStagnant}
  disabled={savingStagnant}
>
  {savingStagnant
    ? <RefreshCw size={17}/>
    : <Save size={17}/>
  }

  {savingStagnant
    ? 'جاري الحفظ...'
    : 'حفظ إعدادات المخزون'
  }
</button>
            </div>
            {stagnantMsg&&<div className="settingsMessage">{stagnantMsg}</div>}
          </div>
        </section>
    </div>

    <div className={"settingsActions " + (activeSection==="shop" ? "isActive" : "")}><button type="button" onClick={save} disabled={saving}><Save size={18}/>{saving?'جاري الحفظ...':'حفظ الإعدادات'}</button>{msg&&<span>{msg}</span>}</div>
    <div className={"settingsBackupSection " + (activeSection==="backup" ? "isActive" : "")}><BackupView/></div>
  </div>;
}
