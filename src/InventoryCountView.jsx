import { dzd } from "./pos/pos-utils.js";
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { CalendarDays, ClipboardCheck, Download, FileSpreadsheet, Package, Printer, RefreshCw, Search, Scale } from 'lucide-react';
import { api } from './api-client.js';
import { subscribeDataChanged, affectsDomains, DATA_DOMAINS } from './data-events.js';
import './inventory-count.css';

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
};
const shiftDate = (value, days) => { const d = new Date(`${value}T12:00:00`); d.setDate(d.getDate()+days); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`; };
const money = value => Number(value||0).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2,useGrouping:false});
const escapeXml = value => String(value??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&apos;');

export default function InventoryCountView(){
  const [period,setPeriod]=useState('daily');
  const [from,setFrom]=useState(today());
  const [to,setTo]=useState(today());
  const [rows,setRows]=useState([]);
  const [loading,setLoading]=useState(false);
  const [pdfLoading,setPdfLoading]=useState(false);
  const [error,setError]=useState('');
  const [query,setQuery]=useState('');
  const [asOf,setAsOf]=useState(today());

  const range=useMemo(()=>{
    const end=today();
    if(period==='daily')return {from:end,to:end};
    if(period==='weekly')return {from:shiftDate(end,-6),to:end};
    if(period==='monthly'){const d=new Date();return {from:`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-01`,to:end};}
    if(period==='yearly'){const d=new Date();return {from:`${d.getFullYear()}-01-01`,to:end};}
    return {from,to};
  },[period,from,to]);

  const load=useCallback(async()=>{
    if(!range.to || (period==='custom' && (!range.from || range.from>range.to))){setError('يرجى تحديد فترة صحيحة.');return;}
    setLoading(true);setError('');
    try{const data=await api(`/inventory/stocktake?asOf=${encodeURIComponent(range.to)}`,{timeoutMs:30000});setRows(Array.isArray(data)?data:[]);setAsOf(range.to);}
    catch(e){setError(e.message||'تعذر تحميل بيانات الجرد.');}
    finally{setLoading(false);}
  },[range.from,range.to,period]);
  useEffect(()=>{load();},[load]);
  useEffect(()=>subscribeDataChanged(event=>{if(affectsDomains(event,[DATA_DOMAINS.SALES,DATA_DOMAINS.INVENTORY,DATA_DOMAINS.PRODUCTS]))load();}),[load]);

  const visible=useMemo(()=>rows.filter(r=>String(r.name||'').toLowerCase().includes(query.toLowerCase())),[rows,query]);
  const totalQty=rows.reduce((sum,r)=>sum+Number(r.quantity||0),0);
  const pricedRows=rows.filter(r=>Number(r.purchasePrice)>0);
  const unpricedCount=rows.length-pricedRows.length;
  const totalValue=pricedRows.reduce((sum,r)=>sum+Number(r.quantity||0)*Number(r.purchasePrice||0),0);
  const totalSaleValue=rows.reduce((sum,r)=>sum+Number(r.quantity||0)*Number(r.salePrice||0),0);
  const label=period==='daily'?'يومي':period==='weekly'?'أسبوعي':period==='monthly'?'شهري':period==='yearly'?'سنوي':'فترة مخصصة';

  const exportExcel=()=>{
    if(!rows.length)return;
    const escXml=value=>String(value??'')
      .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
      .replace(/"/g,'&quot;').replace(/'/g,'&apos;');
    const colName=n=>{let s='';while(n>0){const r=(n-1)%26;s=String.fromCharCode(65+r)+s;n=Math.floor((n-1)/26)}return s};
    const inlineCell=(ref,value,style='')=>`<c r="${ref}" t="inlineStr"${style?` s="${style}"`:''}><is><t xml:space="preserve">${escXml(value)}</t></is></c>`;
    const numberCell=(ref,value,style='')=>`<c r="${ref}"${style?` s="${style}"`:''}><v>${Number.isFinite(Number(value))?Number(value):0}</v></c>`;
    const headers=['الرقم','اسم السلعة','الكمية','سعر الشراء','سعر البيع','قيمة المخزون'];
    const dataRows=rows.map((r,i)=>{
      const n=i+2, priced=Number(r.purchasePrice)>0;
      return `<row r="${n}">${[
        numberCell(`A${n}`,i+1),
        inlineCell(`B${n}`,r.name),
        numberCell(`C${n}`,r.quantity,'2'),
        priced?numberCell(`D${n}`,r.purchasePrice,'3'):inlineCell(`D${n}`,'غير محدد','4'),
        numberCell(`E${n}`,r.salePrice,'3'),
        priced?numberCell(`F${n}`,Number(r.quantity||0)*Number(r.purchasePrice||0),'3'):inlineCell(`F${n}`,'غير محدد','4')
      ].join('')}</row>`;
    }).join('');
    const lastRow=rows.length+1, summaryRow=lastRow+1;
    const headerCells=headers.map((h,i)=>inlineCell(`${colName(i+1)}1`,h,'1')).join('');
    const summary=`<row r="${summaryRow}">${inlineCell(`A${summaryRow}`,'إجمالي قيمة المخزون بسعر الشراء','5')}${inlineCell(`B${summaryRow}`,'السلع غير المسعّرة: '+unpricedCount,'5')}${inlineCell(`C${summaryRow}`,'','5')}${inlineCell(`D${summaryRow}`,'','5')}${inlineCell(`E${summaryRow}`,'','5')}${numberCell(`F${summaryRow}`,totalValue,'6')}</row>`;
    const sheet=`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:F${summaryRow}"/><sheetViews><sheetView rightToLeft="1" workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="21"/><cols><col min="1" max="1" width="9" customWidth="1"/><col min="2" max="2" width="34" customWidth="1"/><col min="3" max="6" width="18" customWidth="1"/></cols><sheetData><row r="1" ht="27" customHeight="1">${headerCells}</row>${dataRows}${summary}</sheetData><autoFilter ref="A1:F${lastRow}"/><pageSetup orientation="landscape" fitToWidth="1" fitToHeight="0"/></worksheet>`;
    const files={
      '[Content_Types].xml':`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>`,
      '_rels/.rels':`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/></Relationships>`,
      'xl/workbook.xml':`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><bookViews><workbookView/></bookViews><sheets><sheet name="الجرد" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      'xl/_rels/workbook.xml.rels':`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
      'xl/worksheets/sheet1.xml':sheet,
      'xl/styles.xml':`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="3"><font><sz val="11"/><name val="Arial"/></font><font><b/><color rgb="FFFFFFFF"/><sz val="11"/><name val="Arial"/></font><font><b/><color rgb="FF173D70"/><sz val="11"/><name val="Arial"/></font></fonts><fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF173D70"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFEAF2FC"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left style="thin"><color rgb="FFD9E5F3"/></left><right style="thin"><color rgb="FFD9E5F3"/></right><top style="thin"><color rgb="FFD9E5F3"/></top><bottom style="thin"><color rgb="FFD9E5F3"/></bottom><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="7"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf><xf numFmtId="4" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1"><alignment horizontal="center"/></xf><xf numFmtId="4" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1"><alignment horizontal="center"/></xf><xf numFmtId="0" fontId="2" fillId="3" borderId="1" xfId="0"><alignment horizontal="center"/></xf><xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0"><alignment horizontal="right"/></xf><xf numFmtId="4" fontId="1" fillId="2" borderId="1" xfId="0" applyNumberFormat="1"><alignment horizontal="center"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`,
      'docProps/core.xml':`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>جرد المخزون</dc:title><dc:creator>Bazaar</dc:creator></cp:coreProperties>`,
      'docProps/app.xml':`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Bazaar</Application></Properties>`
    };
    const crc32=bytes=>{let table=crc32.table;if(!table){table=crc32.table=new Uint32Array(256);for(let i=0;i<256;i++){let c=i;for(let j=0;j<8;j++)c=(c&1)?(0xEDB88320^(c>>>1)):(c>>>1);table[i]=c>>>0}}let c=0xFFFFFFFF;for(const b of bytes)c=table[(c^b)&255]^(c>>>8);return (c^0xFFFFFFFF)>>>0};
    const enc=new TextEncoder(),chunks=[],central=[];let offset=0;
    const u16=v=>{const a=new Uint8Array(2);new DataView(a.buffer).setUint16(0,v,true);return a};
    const u32=v=>{const a=new Uint8Array(4);new DataView(a.buffer).setUint32(0,v>>>0,true);return a};
    const concat=(...arrs)=>{const out=new Uint8Array(arrs.reduce((n,a)=>n+a.length,0));let o=0;for(const a of arrs){out.set(a,o);o+=a.length}return out};
    for(const [name,content] of Object.entries(files)){
      const nb=enc.encode(name),data=enc.encode(content),crc=crc32(data);
      const local=concat(new Uint8Array([0x50,0x4b,0x03,0x04]),u16(20),u16(0),u16(0),u16(0),u16(0),u32(crc),u32(data.length),u32(data.length),u16(nb.length),u16(0),nb,data);
      chunks.push(local);
      central.push(concat(new Uint8Array([0x50,0x4b,0x01,0x02]),u16(20),u16(20),u16(0),u16(0),u16(0),u16(0),u32(crc),u32(data.length),u32(data.length),u16(nb.length),u16(0),u16(0),u16(0),u16(0),u32(0),u32(offset),nb));
      offset+=local.length;
    }
    const cd=concat(...central),body=concat(...chunks,cd,new Uint8Array([0x50,0x4b,0x05,0x06]),new Uint8Array(18));
    new DataView(body.buffer).setUint16(body.length-22,0,true);new DataView(body.buffer).setUint16(body.length-20,central.length,true);new DataView(body.buffer).setUint16(body.length-18,central.length,true);new DataView(body.buffer).setUint32(body.length-16,cd.length,true);new DataView(body.buffer).setUint32(body.length-12,offset,true);
    const blob=new Blob([body],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});
    const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=`جرد-المخزون-${asOf}.xlsx`;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
  };
  const buildPdfHtml=()=>{
    const tableRows=rows.map((r,i)=>`<tr><td>${i+1}</td><td>${escapeXml(r.name)}</td><td>${escapeXml(`${money(r.quantity)} ${r.unit||''}`)}</td><td>${Number(r.purchasePrice)>0?`${dzd(r.purchasePrice)}`:'غير محدد'}</td><td>${dzd(r.salePrice)}</td><td>${Number(r.purchasePrice)>0?`${dzd(Number(r.quantity)*Number(r.purchasePrice))}`:'غير محدد'}</td></tr>`).join('');
    return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>جرد المخزون</title><style>
      @page{size:A4 landscape;margin:10mm}*{box-sizing:border-box}body{font-family:Arial,Tahoma,sans-serif;color:#17345d;margin:0;font-size:11px}h1{font-size:22px;margin:0 0 5px;color:#12345f}.meta{color:#64748b;margin-bottom:14px}.stats{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-bottom:14px}.stat{border:1px solid #dce8f7;border-radius:9px;padding:9px;background:#f7fbff}.stat span{display:block;color:#64748b;font-size:10px}.stat strong{display:block;font-size:15px;margin-top:5px;color:#123c70}table{width:100%;border-collapse:collapse}th{background:#173d70;color:white;padding:8px;text-align:right}td{border-bottom:1px solid #e5edf6;padding:7px;text-align:right}tr:nth-child(even){background:#f8fbff}.foot{margin-top:12px;padding:9px;background:#f1f6fd;border:1px solid #dce8f7;border-radius:8px;font-weight:bold}.note{margin-top:8px;color:#64748b;font-size:9px}
      </style></head><body><h1>تقرير جرد المخزون</h1><div class="meta">الفترة: ${escapeXml(label)} · تاريخ احتساب الكميات: ${escapeXml(asOf)}</div><div class="stats"><div class="stat"><span>عدد السلع</span><strong>${rows.length}</strong></div><div class="stat"><span>إجمالي الكميات</span><strong>${money(totalQty)}</strong></div><div class="stat"><span>قيمة المخزون بسعر الشراء</span><strong>${dzd(totalValue)}</strong><small>${unpricedCount} سلعة دون سعر شراء</small></div><div class="stat"><span>القيمة بسعر البيع</span><strong>${dzd(totalSaleValue)}</strong></div></div><table><thead><tr><th>الرقم</th><th>اسم السلعة</th><th>الكمية</th><th>سعر الشراء</th><th>سعر البيع</th><th>قيمة المخزون</th></tr></thead><tbody>${tableRows}</tbody></table><div class="foot">إجمالي قيمة المخزون بسعر الشراء: ${dzd(totalValue)}</div><div class="note">الأسعار المعروضة هي الأسعار الحالية، والكميات التاريخية يعاد بناؤها من سجل حركات المخزون.</div></body></html>`;
  };
  const downloadPdf=async()=>{
    if(!rows.length||pdfLoading)return;
    setPdfLoading(true);
    try{
      if(typeof window.desktopAPI?.savePdf==='function'){
        const result=await window.desktopAPI.savePdf({html:buildPdfHtml(),defaultPath:`جرد-المخزون-${asOf}.pdf`});
        if(!result?.ok&&!result?.canceled)throw new Error(result?.error||'تعذر حفظ ملف PDF.');
      }else{
        // Compatibility fallback for desktop builds that do not expose the PDF-save bridge yet.
        const printWindow=window.open('', '_blank');
        if(!printWindow)throw new Error('تعذر فتح نافذة حفظ PDF. اسمح بالنوافذ المنبثقة ثم أعد المحاولة.');
        printWindow.document.open();
        printWindow.document.write(buildPdfHtml());
        printWindow.document.close();
        printWindow.onload=()=>{
          printWindow.focus();
          setTimeout(()=>printWindow.print(),300);
        };
        setError('اختر «حفظ كملف PDF» من نافذة الطباعة لحفظ التقرير.');
      }
    }catch(e){setError(e?.message||'تعذر تنزيل PDF.');}
    finally{setPdfLoading(false);}
  };
  const print=()=>window.print();

  return <div className="stocktakeView" dir="rtl">
    <header className="stocktakeHeader"><div><h1><ClipboardCheck size={27}/> الجرد</h1><p>جرد السلع المتوفرة ومطابقة الكميات وقيمة المخزون</p></div><div className="stocktakeActions"><button type="button" onClick={()=>window.dispatchEvent(new CustomEvent("app:navigate",{detail:{key:"zakat"}}))}><Scale size={17}/> الزكاة</button><button onClick={load} disabled={loading}><RefreshCw size={17}/> تحديث</button><button onClick={exportExcel} disabled={!rows.length}><FileSpreadsheet size={17}/> تصدير Excel</button><button onClick={downloadPdf} disabled={!rows.length||pdfLoading}><Download size={17}/> {pdfLoading?"جاري التحميل...":"تحميل PDF"}</button><button onClick={print} disabled={!rows.length}><Printer size={17}/> طباعة</button></div></header>
    <section className="stocktakeFilters"><div className="stocktakePeriod"><span>نوع الجرد</span>{[['daily','يومي'],['weekly','أسبوعي'],['monthly','شهري'],['yearly','سنوي'],['custom','فترة مخصصة']].map(([key,title])=><button key={key} className={period===key?'active':''} onClick={()=>setPeriod(key)}>{title}</button>)}</div>{period==='custom'&&<div className="stocktakeDates"><label>من <input type="date" value={from} max={to||today()} onChange={e=>setFrom(e.target.value)}/></label><label>إلى <input type="date" value={to} min={from} max={today()} onChange={e=>setTo(e.target.value)}/></label><button onClick={load} disabled={loading}><CalendarDays size={16}/> تطبيق</button></div>}<div className="stocktakeAsOf">تاريخ احتساب الكميات: <strong>{new Date(`${range.to}T12:00:00`).toLocaleDateString('ar-DZ')}</strong></div></section>
    <section className="stocktakeStats"><article><span>عدد السلع</span><strong>{rows.length}</strong><small>سلعة متوفرة</small></article><article><span>إجمالي الكميات</span><strong>{money(totalQty)}</strong><small>وحدة</small></article><article><span>قيمة المخزون</span><strong>{dzd(totalValue)}</strong><small>بسعر الشراء · {unpricedCount} سلعة دون سعر شراء</small></article><article><span>القيمة بسعر البيع</span><strong>{dzd(totalSaleValue)}</strong><small>للمقارنة فقط</small></article></section>
    <section className="stocktakePanel"><div className="stocktakeToolbar"><div className="stocktakeSearch"><Search size={17}/><input value={query} onChange={e=>setQuery(e.target.value)} placeholder="ابحث باسم السلعة..."/></div><span>{label} · {asOf}</span></div>{error&&<div className="stocktakeError">{error}<button onClick={load}>إعادة المحاولة</button></div>}<div className="stocktakeTableWrap"><table className="stocktakeTable"><thead><tr><th>الرقم</th><th>اسم السلعة</th><th>الكمية</th><th>سعر الشراء</th><th>سعر البيع</th><th>قيمة المخزون</th></tr></thead><tbody>{loading?<tr><td colSpan="6" className="stocktakeEmpty">جاري تحميل بيانات الجرد...</td></tr>:visible.map((r,i)=><tr key={r.id}><td>{i+1}</td><td className="stocktakeName"><Package size={16}/>{r.name}</td><td>{money(r.quantity)} {r.unit}</td><td>{Number(r.purchasePrice)>0?`${dzd(r.purchasePrice)}`:'غير محدد'}</td><td>{dzd(r.salePrice)}</td><td className="stocktakeValue">{Number(r.purchasePrice)>0?`${dzd(r.quantity*r.purchasePrice)}`:'غير محدد'}</td></tr>)}</tbody></table>{!loading&&!error&&!visible.length&&<div className="stocktakeEmpty">لا توجد سلع متوفرة في الفترة المحددة.</div>}</div><footer className="stocktakeFoot"><span>إجمالي قيمة المخزون (بسعر الشراء)</span><strong>{dzd(totalValue)}</strong></footer></section>
    <p className="stocktakeNote">تُعاد بناء الكميات التاريخية من سجل حركات المخزون حتى نهاية التاريخ المحدد. أسعار الشراء والبيع المعروضة هي الأسعار الحالية، لأن سجل الأسعار التاريخية غير متوفر في قاعدة البيانات الحالية.</p>
  </div>;
}
