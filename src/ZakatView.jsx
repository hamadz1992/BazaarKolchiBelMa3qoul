import { dzd as money } from "./pos/pos-utils.js";
import React,{useCallback,useEffect,useMemo,useState} from 'react';
import {Scale,RefreshCw,CalendarClock,Wallet,Package,Users,Truck,Calculator,Settings,AlertCircle,CheckCircle2,Clock3,FileSpreadsheet,FileText} from 'lucide-react';
import {api} from './api-client.js';

const dateLabel=value=>value?new Date(`${value}T12:00:00`).toLocaleDateString('ar-DZ',{year:'numeric',month:'long',day:'numeric'}):'غير محدد';

export default function ZakatView(){
  const [data,setData]=useState(null);
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState('');
  const [showCalculation,setShowCalculation]=useState(false);
  const [showZakatSettings,setShowZakatSettings]=useState(false);
  const [zakatForm,setZakatForm]=useState({nisab:1800000,rate:2.5,hawlDays:354,startDate:''});
  const [savingZakat,setSavingZakat]=useState(false);
  const [zakatMessage,setZakatMessage]=useState('');

  const load=useCallback(async()=>{
    try{
      setLoading(true);setError('');
      const result=await api('/zakat/overview');
      setData(result);
    }catch(err){setError(err?.message||'تعذر تحميل بيانات الزكاة.');}
    finally{setLoading(false);}
  },[]);

  useEffect(()=>{load();},[load]);

  const valuation=data?.valuation||{};
  const schedule=data?.schedule||{};
  const settings=data?.settings||{};
  const calculation=data?.calculation||{};
  useEffect(()=>{
    if(data?.settings) setZakatForm({
      nisab:Number(data.settings.nisab??1800000),
      rate:Number(data.settings.rate??2.5),
      hawlDays:Number(data.settings.hawlDays??354),
      startDate:data.settings.startDate||''
    });
  },[data?.settings]);

  const saveZakatSettings=async()=>{
    if(savingZakat)return;
    const payload={nisab:Number(zakatForm.nisab),rate:Number(zakatForm.rate),hawlDays:Number(zakatForm.hawlDays),startDate:zakatForm.startDate||''};
    if(!Number.isFinite(payload.nisab)||payload.nisab<=0||!Number.isFinite(payload.rate)||payload.rate<=0||payload.rate>10||!Number.isInteger(payload.hawlDays)||payload.hawlDays<300||payload.hawlDays>400){setZakatMessage('تحقق من قيمة النصاب والنسبة ومدة الحول.');return;}
    try{
      setSavingZakat(true);setZakatMessage('جاري حفظ إعدادات الزكاة...');
      await api('/settings/zakat',{method:'PUT',body:JSON.stringify(payload)});
      await load();setZakatMessage('تم حفظ إعدادات الزكاة بنجاح.');
    }catch(err){setZakatMessage(err?.message||'تعذر حفظ إعدادات الزكاة.');}
    finally{setSavingZakat(false);}
  };
  const status=useMemo(()=>{
    switch(schedule.status){
      case 'not_started':return {title:'لم يبدأ الحول',description:'حدّد تاريخ بداية الحول من إعدادات الزكاة لمتابعة المدة.',tone:'neutral',Icon:CalendarClock};
      case 'counting':return {title:'الحول قيد المتابعة',description:`متبقي ${schedule.daysRemaining} يومًا على موعد المراجعة.`,tone:'info',Icon:Clock3};
      case 'approaching':return {title:'اقترب موعد المراجعة',description:`بقي ${schedule.daysRemaining} يومًا على اكتمال الحول.`,tone:'warning',Icon:AlertCircle};
      case 'eligible':return {title:'اكتمل الحول وتحقق النصاب',description:'يمكنك الآن حساب مبلغ الزكاة بناءً على الوعاء الحالي.',tone:'success',Icon:CheckCircle2};
      case 'below_nisab':return {title:'اكتمل الحول ولم يتحقق النصاب',description:'الوعاء الحالي أقل من قيمة النصاب المحددة.',tone:'neutral',Icon:AlertCircle};
      default:return {title:'بيانات الزكاة',description:'راجع الإعدادات والوعاء الزكوي.',tone:'neutral',Icon:Scale};
    }
  },[schedule]);

  const exportRows = [
    ['البيان','القيمة'],
    ['تاريخ الحساب',schedule.today||''],
    ['قيمة المخزون بسعر البيع',Number(valuation.stockValue||0)],
    ['ديون العملاء القابلة للتحصيل',Number(valuation.customerReceivables||0)],
    ['ديون الموردين المستحقة',Number(valuation.supplierPayables||0)],
    ['صافي الوعاء الزكوي',Number(valuation.netBase||0)],
    ['قيمة النصاب',Number(settings.nisab||0)],
    ['نسبة الزكاة %',Number(settings.rate||2.5)],
    ['مبلغ الزكاة المستحق',Number(calculation.zakatAmount||0)]
  ];

  const exportExcel = () => {
    // إنشاء ملف XLSX حقيقي (Office Open XML) دون الاعتماد على مكتبات إضافية.
    const xmlEscape = value => String(value ?? '').replace(/[&<>"']/g, c => ({
      '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'
    }[c]));
    const columnName = index => {
      let name = '';
      while (index > 0) {
        const remainder = (index - 1) % 26;
        name = String.fromCharCode(65 + remainder) + name;
        index = Math.floor((index - 1) / 26);
      }
      return name;
    };
    const worksheetRows = exportRows.map((row, rowIndex) =>
      `<row r="${rowIndex + 1}">${row.map((value, colIndex) => {
        const ref = `${columnName(colIndex + 1)}${rowIndex + 1}`;
        return typeof value === 'number' && Number.isFinite(value)
          ? `<c r="${ref}"><v>${value}</v></c>`
          : `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xmlEscape(value)}</t></is></c>`;
      }).join('')}</row>`
    ).join('');
    const files = [
      ['[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>'],
      ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
      ['xl/workbook.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="تقرير الزكاة" sheetId="1" r:id="rId1"/></sheets></workbook>'],
      ['xl/_rels/workbook.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>'],
      ['xl/worksheets/sheet1.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${worksheetRows}</sheetData></worksheet>`]
    ];
    const encoder = new TextEncoder();
    const crc32 = bytes => {
      let crc = 0xFFFFFFFF;
      for (const byte of bytes) {
        crc ^= byte;
        for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xEDB88320 : 0);
      }
      return (crc ^ 0xFFFFFFFF) >>> 0;
    };
    const chunks = [];
    const central = [];
    let offset = 0;
    const put16 = (view, at, value) => view.setUint16(at, value, true);
    const put32 = (view, at, value) => view.setUint32(at, value >>> 0, true);
    for (const [name, content] of files) {
      const nameBytes = encoder.encode(name);
      const dataBytes = encoder.encode(content);
      const crc = crc32(dataBytes);
      const local = new Uint8Array(30 + nameBytes.length);
      const localView = new DataView(local.buffer);
      put32(localView, 0, 0x04034b50); put16(localView, 4, 20); put16(localView, 6, 0x0800);
      put16(localView, 8, 0); put32(localView, 14, crc); put32(localView, 18, dataBytes.length);
      put32(localView, 22, dataBytes.length); put16(localView, 26, nameBytes.length);
      local.set(nameBytes, 30);
      chunks.push(local, dataBytes);
      const entry = new Uint8Array(46 + nameBytes.length);
      const entryView = new DataView(entry.buffer);
      put32(entryView, 0, 0x02014b50); put16(entryView, 4, 20); put16(entryView, 6, 20);
      put16(entryView, 8, 0x0800); put16(entryView, 10, 0); put32(entryView, 16, crc);
      put32(entryView, 20, dataBytes.length); put32(entryView, 24, dataBytes.length);
      put16(entryView, 28, nameBytes.length); put32(entryView, 42, offset);
      entry.set(nameBytes, 46);
      central.push(entry);
      offset += local.length + dataBytes.length;
    }
    const centralSize = central.reduce((sum, item) => sum + item.length, 0);
    const end = new Uint8Array(22);
    const endView = new DataView(end.buffer);
    put32(endView, 0, 0x06054b50); put16(endView, 8, files.length); put16(endView, 10, files.length);
    put32(endView, 12, centralSize); put32(endView, 16, offset);
    const blob = new Blob([...chunks, ...central, end], {type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `zakat-${schedule.today || 'report'}.xlsx`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const exportPdf = async () => {
    const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, c => ({
      '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'
    }[c]));
    const rows = exportRows.slice(1).map(([label, value]) =>
      `<tr><th>${escapeHtml(label)}</th><td>${typeof value === 'number'
        ? dzd(value)
        : escapeHtml(value)}</td></tr>`
    ).join('');
    const html = `<!doctype html>
      <html lang="ar" dir="rtl"><head><meta charset="utf-8">
      <title>تقرير حساب الزكاة</title>
      <style>
        @page{size:A4;margin:18mm}
        body{font-family:Tahoma,Arial,sans-serif;color:#172033;padding:0;direction:rtl}
        h1{font-size:24px;margin:0 0 8px}
        p{color:#526078;margin:0 0 24px}
        table{width:100%;border-collapse:collapse}
        th,td{border:1px solid #d8dee9;padding:12px;text-align:right}
        th{background:#f2f5f9;width:55%}td{font-weight:700}
      </style></head><body>
      <h1>تقرير حساب الزكاة</h1>
      <p>تاريخ الحساب: ${escapeHtml(schedule.today || '')}</p>
      <table>${rows}</table></body></html>`;
    try {
      if (!window.desktopAPI?.savePdf) {
        throw new Error('خدمة حفظ PDF غير متاحة. تحقق من تحديث preload.cjs وإعادة تشغيل التطبيق.');
      }
      const result = await window.desktopAPI.savePdf({
        html,
        defaultPath: `zakat-${schedule.today || 'report'}.pdf`
      });
      if (!result?.ok && !result?.canceled) {
        throw new Error(result?.error || 'تعذر إنشاء ملف PDF.');
      }
    } catch (err) {
      setError(err?.message || 'تعذر حفظ ملف PDF.');
    }
  };

  return <div className="zakatView" dir="rtl">
    <style>{`
      .zakatCompactDetailRows > div {
        padding-top: 7px !important;
        padding-bottom: 7px !important;
        min-height: 0 !important;
        line-height: 1.25 !important;
      }
      .zakatCompactDetailRows > div span,
      .zakatCompactDetailRows > div b {
        line-height: 1.25 !important;
      }
      /* قلّص ارتفاع بطاقات التفاصيل مع إبقائها متساوية */
      .zakatDetailsGrid {
        align-items: stretch !important;
        width: 75% !important;
        max-width: 900px !important;
        margin: 0 0 0 auto !important;
        box-sizing: border-box !important;
      }
      @media (max-width: 700px) {
        .zakatDetailsGrid {
          width: 94% !important;
        }
      }
      .zakatDetailsGrid > .zakatPanel {
        height: 230px !important;
        min-height: 230px !important;
        max-height: 230px !important;
        align-self: stretch !important;
        box-sizing: border-box !important;
        overflow-y: auto !important;
      }
      .zakatDetailsGrid .zakatPanelHead {
        margin-bottom: 4px !important;
      }
      /* البطاقات إلى اليمين وزر الحساب بجانبها في أقصى اليسار */
      .zakatDetailsAndAction {
        display: flex !important;
        flex-direction: row-reverse !important;
        direction: ltr !important;
        align-items: center !important;
        gap: 12px !important;
        width: 100% !important;
        justify-content: flex-start !important;
        align-items: flex-start !important;
      }
      .zakatDetailsAndAction > .zakatDetailsGrid {
        flex: 0 1 900px !important;
        width: 75% !important;
        margin: 0 !important;
      }
      .zakatActionArea {
        display: flex !important;
        flex: 0 0 auto !important;
        min-width: max-content !important;
        flex-direction: column !important;
        align-items: flex-start !important;
        justify-content: center !important;
        direction: ltr !important;
        width: auto !important;
      }
      @media (max-width: 700px) {
        .zakatDetailsAndAction {
          flex-direction: column !important;
          align-items: stretch !important;
        }
        .zakatDetailsAndAction > .zakatDetailsGrid {
          flex-basis: auto !important;
          width: 94% !important;
          margin: 0 auto !important;
        }
        .zakatActionArea {
          width: 100% !important;
          flex: 0 0 auto !important;
          min-width: 0 !important;
        }
      }
      .zakatActionArea > .zakatCalculateBtn,
      .zakatActionArea > .zakatLocked {
        align-self: flex-start !important;
        direction: rtl !important;
      }
      .zakatActionArea > .zakatCalculationResult,
      .zakatActionArea > .zakatExportActions {
        direction: rtl !important;
        align-self: stretch !important;
      }
    `}</style>
    <header className="zakatHeader">
      <div className="zakatHeaderIcon"><Scale size={26}/></div>
      <div className="zakatHeaderText"><h1>الزكاة</h1><p>متابعة النصاب والحول وحساب الوعاء الزكوي بشكل مستقل عن الجرد.</p></div>
      <div className="zakatHeaderActions">
        <button type="button" className="zakatSecondaryBtn" onClick={()=>{setZakatForm({nisab:Number(settings.nisab??1800000),rate:Number(settings.rate??2.5),hawlDays:Number(settings.hawlDays??354),startDate:settings.startDate||''});setZakatMessage('');setShowZakatSettings(true);}}><Settings size={16}/> إعدادات الزكاة</button>
        <button type="button" className="zakatRefreshBtn" onClick={load} disabled={loading}><RefreshCw size={16} className={loading?'zakatSpin':''}/> تحديث</button>
      </div>
    </header>

    {error&&<div className="zakatError"><AlertCircle size={18}/>{error}</div>}
    {loading&&!data?<div className="zakatLoading">جاري تحميل بيانات الزكاة...</div>:data&&<>
      <section className={`zakatStatus zakatStatus-${status.tone}`}>
        <status.Icon size={23}/>
        <div><strong>{status.title}</strong><p>{status.description}</p></div>
        <div className="zakatStatusDate"><small>تاريخ المراجعة المتوقع</small><b>{dateLabel(schedule.dueDate)}</b></div>
      </section>

      <section className="zakatMetricGrid">
        <article className="zakatMetric" style={{boxSizing:'border-box',height:70,minHeight:70,padding:'4px 10px',display:'flex',flexDirection:'column',alignItems:'stretch',justifyContent:'center',gap:6}}>
          <div style={{display:'flex',alignItems:'center',gap:9,minWidth:0}}>
            <span className="zakatMetricIcon" style={{width:28,height:28,minWidth:28,minHeight:28,display:'inline-flex',alignItems:'center',justifyContent:'center'}}><Package size={15}/></span>
            <small style={{fontSize:11,lineHeight:1.35,textAlign:'right'}}>قيمة المخزون بسعر البيع</small>
          </div>
          <strong style={{fontSize:17,lineHeight:1.2,textAlign:'right',paddingRight:37}}>{money(valuation.stockValue)}</strong>
        </article>
        <article className="zakatMetric" style={{boxSizing:'border-box',height:70,minHeight:70,padding:'4px 10px',display:'flex',flexDirection:'column',alignItems:'stretch',justifyContent:'center',gap:6}}>
          <div style={{display:'flex',alignItems:'center',gap:9,minWidth:0}}>
            <span className="zakatMetricIcon" style={{width:28,height:28,minWidth:28,minHeight:28,display:'inline-flex',alignItems:'center',justifyContent:'center'}}><Users size={15}/></span>
            <small style={{fontSize:11,lineHeight:1.35,textAlign:'right'}}>ديون العملاء القابلة للتحصيل</small>
          </div>
          <strong style={{fontSize:17,lineHeight:1.2,textAlign:'right',paddingRight:37}}>{money(valuation.customerReceivables)}</strong>
        </article>
        <article className="zakatMetric" style={{boxSizing:'border-box',height:70,minHeight:70,padding:'4px 10px',display:'flex',flexDirection:'column',alignItems:'stretch',justifyContent:'center',gap:6}}>
          <div style={{display:'flex',alignItems:'center',gap:9,minWidth:0}}>
            <span className="zakatMetricIcon" style={{width:28,height:28,minWidth:28,minHeight:28,display:'inline-flex',alignItems:'center',justifyContent:'center'}}><Truck size={15}/></span>
            <small style={{fontSize:11,lineHeight:1.35,textAlign:'right'}}>ديون الموردين المستحقة</small>
          </div>
          <strong style={{fontSize:17,lineHeight:1.2,textAlign:'right',paddingRight:37}}>{money(valuation.supplierPayables)}</strong>
        </article>
        <article className="zakatMetric zakatMetricTotal" style={{boxSizing:'border-box',height:70,minHeight:70,padding:'4px 10px',display:'flex',flexDirection:'column',alignItems:'stretch',justifyContent:'center',gap:6}}>
          <div style={{display:'flex',alignItems:'center',gap:9,minWidth:0}}>
            <span className="zakatMetricIcon" style={{width:28,height:28,minWidth:28,minHeight:28,display:'inline-flex',alignItems:'center',justifyContent:'center'}}><Wallet size={15}/></span>
            <small style={{fontSize:11,lineHeight:1.35,textAlign:'right'}}>صافي الوعاء الزكوي</small>
          </div>
          <strong style={{fontSize:17,lineHeight:1.2,textAlign:'right',paddingRight:37}}>{money(valuation.netBase)}</strong>
        </article>
      </section>

      <div className="zakatDetailsAndAction">
      <section className="zakatDetailsGrid">
        <article className="zakatPanel" style={{padding:12}}>
          <div className="zakatPanelHead" style={{marginBottom:6}}><h2>متابعة النصاب والحول</h2><span>حسب الإعدادات المحفوظة</span></div>
          <div className="zakatDetailRows zakatCompactDetailRows" style={{gap:0}}>
            <div><span>قيمة النصاب</span><b>{money(settings.nisab)}</b></div>
            <div><span>نسبة الزكاة</span><b>{Number(settings.rate||2.5).toLocaleString('en-US')}%</b></div>
            <div><span>مدة الحول</span><b>{settings.hawlDays} يومًا</b></div>
            <div><span>بداية الحول</span><b>{dateLabel(settings.startDate)}</b></div>
            <div><span>تاريخ اليوم</span><b>{dateLabel(schedule.today)}</b></div>
            <div><span>حالة النصاب</span><b className={schedule.nisabReached?'zakatGood':'zakatMuted'}>{schedule.nisabReached?'متحقق':'غير متحقق'}</b></div>
          </div>
          {!settings.startDate&&<p className="zakatHint">ابدأ بتحديد تاريخ بداية الحول من زر إعدادات الزكاة.</p>}
          {schedule.status==='approaching'&&<p className="zakatHint zakatHintWarning">سيظهر خيار الحساب بعد اكتمال الحول والتحقق من النصاب.</p>}
        </article>

        <article className="zakatPanel zakatFormulaPanel">
          <div className="zakatPanelHead"><h2>طريقة احتساب الوعاء</h2><span>تقييم حالي</span></div>
          <div className="zakatFormula">
            <div><span>قيمة المخزون بسعر البيع</span><b>{money(valuation.stockValue)}</b></div>
            <div><span>+</span><b>{money(valuation.customerReceivables)}</b></div>
            <div><span>−</span><b>{money(valuation.supplierPayables)}</b></div>
            <div className="zakatFormulaResult"><span>صافي الوعاء</span><b>{money(valuation.netBase)}</b></div>
          </div>
          <p className="zakatHint">يُعرض هنا رصيد المخزون الحالي والديون المسجلة في النظام. راجع قابلية تحصيل ديون العملاء واستحقاق ديون الموردين قبل اعتماد الحساب الشرعي النهائي.</p>
        </article>
      </section>

      <section className="zakatActionArea">
        {calculation.canCalculate?<button type="button" className="zakatCalculateBtn" onClick={()=>setShowCalculation(v=>!v)}><Calculator size={19}/>{showCalculation?'إخفاء نتيجة الحساب':'حساب الزكاة'}</button>:<div className="zakatLocked"><Clock3 size={18}/><span>زر حساب الزكاة سيظهر عند اكتمال الحول وتحقق النصاب.</span></div>}
        {showCalculation&&calculation.canCalculate&&<>
          <div className="zakatCalculationResult"><small>مبلغ الزكاة المستحق وفق النسبة المحددة ({settings.rate}%)</small><strong>{money(calculation.zakatAmount)}</strong><p>الحساب مبني على صافي الوعاء المعروض أعلاه بتاريخ {dateLabel(schedule.today)}.</p></div>
          <div className="zakatExportActions" style={{
            display:'flex', flexWrap:'wrap', alignItems:'center', gap:12,
            justifyContent:'flex-start', width:'100%', marginTop:14
          }}>
            <button
              type="button"
              onClick={exportExcel}
              style={{
                appearance:'none', WebkitAppearance:'none', border:'1px solid #16a34a',
                background:'#16a34a', color:'#fff', borderRadius:9, padding:'6px 12px',
                minHeight:32, display:'inline-flex', alignItems:'center', justifyContent:'center',
                gap:6, fontSize:13, fontWeight:700, lineHeight:1.2, cursor:'pointer',
                textDecoration:'none', boxShadow:'0 2px 5px rgba(22,163,74,.18)'
              }}
            ><FileSpreadsheet size={17}/> تصدير Excel</button>
            <button
              type="button"
              onClick={exportPdf}
              style={{
                appearance:'none', WebkitAppearance:'none', border:'1px solid #2563eb',
                background:'#2563eb', color:'#fff', borderRadius:9, padding:'6px 12px',
                minHeight:32, display:'inline-flex', alignItems:'center', justifyContent:'center',
                gap:6, fontSize:13, fontWeight:700, lineHeight:1.2, cursor:'pointer',
                textDecoration:'none', boxShadow:'0 2px 5px rgba(37,99,235,.18)'
              }}
            ><FileText size={17}/> تصدير PDF</button>
          </div>
        </>}
      </section>
      </div>
    </>}
    {showZakatSettings&&<div
      role="presentation"
      onMouseDown={e=>{if(e.target===e.currentTarget&&!savingZakat)setShowZakatSettings(false);}}
      style={{position:'fixed',inset:0,zIndex:1000,background:'rgba(15,23,42,.48)',display:'flex',alignItems:'center',justifyContent:'center',padding:16}}
    >
      <section role="dialog" aria-modal="true" aria-labelledby="zakatSettingsTitle" dir="rtl" style={{width:'min(520px,100%)',maxHeight:'90vh',overflowY:'auto',background:'#fff',borderRadius:16,padding:22,boxShadow:'0 20px 60px rgba(0,0,0,.25)'}}>
        <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',gap:12,marginBottom:18}}>
          <h2 id="zakatSettingsTitle" style={{margin:0,fontSize:20}}>إعدادات الزكاة والنصاب</h2>
          <button type="button" onClick={()=>setShowZakatSettings(false)} disabled={savingZakat} aria-label="إغلاق" style={{border:0,background:'#f1f5f9',borderRadius:8,width:34,height:34,fontSize:20,cursor:'pointer'}}>×</button>
        </div>
        <div style={{display:'grid',gridTemplateColumns:'1fr',gap:13}}>
          <label style={{display:'grid',gap:6,fontSize:14}}>قيمة النصاب (دج)
            <input type="number" min="1" step="1000" value={zakatForm.nisab} onChange={e=>setZakatForm(v=>({...v,nisab:e.target.value}))} style={{width:'100%',boxSizing:'border-box',padding:10,border:'1px solid #cbd5e1',borderRadius:8}}/>
            <small style={{color:'#64748b'}}>قيمة قابلة للتعديل حسب تقدير سعر الذهب المعتمد للنصاب.</small>
          </label>
          <label style={{display:'grid',gap:6,fontSize:14}}>نسبة الزكاة (%)
            <input type="number" min="0.1" max="10" step="0.1" value={zakatForm.rate} onChange={e=>setZakatForm(v=>({...v,rate:e.target.value}))} style={{width:'100%',boxSizing:'border-box',padding:10,border:'1px solid #cbd5e1',borderRadius:8}}/>
          </label>
          <label style={{display:'grid',gap:6,fontSize:14}}>مدة الحول (بالأيام)
            <input type="number" min="300" max="400" step="1" value={zakatForm.hawlDays} onChange={e=>setZakatForm(v=>({...v,hawlDays:e.target.value}))} style={{width:'100%',boxSizing:'border-box',padding:10,border:'1px solid #cbd5e1',borderRadius:8}}/>
            <small style={{color:'#64748b'}}>المدة الافتراضية المعتمدة في النظام: 354 يوماً.</small>
          </label>
          <label style={{display:'grid',gap:6,fontSize:14}}>تاريخ بداية الحول
            <input type="date" value={zakatForm.startDate||''} onChange={e=>setZakatForm(v=>({...v,startDate:e.target.value}))} style={{width:'100%',boxSizing:'border-box',padding:10,border:'1px solid #cbd5e1',borderRadius:8}}/>
            <small style={{color:'#64748b'}}>يُحسب موعد المراجعة بإضافة مدة الحول إلى هذا التاريخ.</small>
          </label>
        </div>
        {zakatMessage&&<p role="status" style={{margin:'14px 0 0',fontSize:13,color:zakatMessage.startsWith('تم')?'#15803d':'#475569'}}>{zakatMessage}</p>}
        <div style={{display:'flex',gap:9,justifyContent:'flex-start',flexWrap:'wrap',marginTop:20}}>
          <button type="button" onClick={saveZakatSettings} disabled={savingZakat} style={{border:0,borderRadius:9,padding:'10px 16px',background:'#4f46e5',color:'#fff',fontWeight:700,cursor:'pointer',display:'inline-flex',alignItems:'center',gap:7}}>
            {savingZakat?<RefreshCw size={16} className="zakatSpin"/>:<CheckCircle2 size={16}/>} {savingZakat?'جاري الحفظ...':'حفظ الإعدادات'}
          </button>
          <button type="button" onClick={()=>setShowZakatSettings(false)} disabled={savingZakat} style={{border:'1px solid #cbd5e1',borderRadius:9,padding:'10px 16px',background:'#fff',color:'#334155',fontWeight:600,cursor:'pointer'}}>إلغاء</button>
        </div>
      </section>
    </div>}
  </div>;
}
