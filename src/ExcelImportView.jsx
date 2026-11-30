import React,{useMemo,useState} from 'react';
import {ArrowRight,FileSpreadsheet,Upload,CheckCircle2,AlertTriangle,Download,RefreshCw} from 'lucide-react';
import {api,apiEnabled} from './api-client.js';
import {emitDataChanged,DATA_DOMAINS} from './data-events.js';
import './products.css';

export default function ExcelImportView(){
  const[file,setFile]=useState(null),[preview,setPreview]=useState(null),[result,setResult]=useState(null),[busy,setBusy]=useState(false),[exporting,setExporting]=useState(false),[error,setError]=useState('');
  const onFile=e=>{setFile(e.target.files?.[0]||null);setPreview(null);setResult(null);setError('')};
  const toBase64=()=>new Promise((res,rej)=>{if(!file)return rej(new Error('اختر ملف Excel.'));const r=new FileReader();r.onload=()=>res(String(r.result).split(',')[1]||'');r.onerror=()=>rej(r.error||new Error('تعذر قراءة الملف.'));r.readAsDataURL(file)});
  const runPreview=async()=>{if(!file||!apiEnabled())return;setBusy(true);setError('');setResult(null);try{const base64=await toBase64();setPreview(await api('/import/xlsx/preview',{method:'POST',body:JSON.stringify({base64})}));}catch(e){setError(e?.message||'تعذر تحليل ملف Excel.')}finally{setBusy(false)}};
  const importFile=async()=>{if(!file||!preview||preview.errorCount>0||!apiEnabled())return;setBusy(true);setError('');try{const base64=await toBase64();const x=await api('/import/xlsx',{method:'POST',body:JSON.stringify({base64})});setResult(x);emitDataChanged([DATA_DOMAINS.PRODUCTS,DATA_DOMAINS.INVENTORY,DATA_DOMAINS.REPORTS],{source:'excel-import'});setPreview(null);}catch(e){setError(e?.message||'تعذر استيراد الملف.')}finally{setBusy(false)}};
  const exportExcel=async()=>{
    if(!apiEnabled())return;
    setExporting(true);setError('');
    try{
      const rows=await api('/products');
      if(!rows?.length){setError('لا توجد سلع لتصديرها.');return;}

      // إنشاء ملف XLSX حديث (Office Open XML) بدون الاعتماد على صيغة XLS القديمة.
      const escXml=v=>String(v??'')
        .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
        .replace(/"/g,'&quot;').replace(/'/g,'&apos;');
      const colName=n=>{let s='';while(n>0){const r=(n-1)%26;s=String.fromCharCode(65+r)+s;n=Math.floor((n-1)/26)}return s};
      const textCell=(c,v)=>`<c r="${c}" t="inlineStr"><is><t xml:space="preserve">${escXml(v)}</t></is></c>`;
      const numCell=(c,v)=>`<c r="${c}"><v>${Number.isFinite(Number(v))?Number(v):0}</v></c>`;
      const headers=['اسم السلعة','الباركود','الباركودات الإضافية','التصنيف','الوحدة','سعر الشراء','سعر البيع','المخزون','الحد الأدنى'];
      const cells=[];
      headers.forEach((h,i)=>cells.push(textCell(`${colName(i+1)}1`,h)));
      rows.forEach((p,r)=>{
        const n=r+2;
        cells.push(textCell(`A${n}`,p.name));
        cells.push(textCell(`B${n}`,p.barcode||''));
        cells.push(textCell(`C${n}`,Array.isArray(p.barcodes)?p.barcodes.filter(code=>code&&code!==p.barcode).join('; '):''));
        cells.push(textCell(`D${n}`,p.category||''));
        cells.push(textCell(`E${n}`,p.unit||''));
        cells.push(numCell(`F${n}`,p.purchase_price??p.purchase??0));
        cells.push(numCell(`G${n}`,p.sale_price??p.price??0));
        cells.push(numCell(`H${n}`,p.current_stock??p.stock??0));
        cells.push(numCell(`I${n}`,p.minimum_stock??p.min??0));
      });
      const sheet=`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:I${rows.length+1}"/><sheetViews><sheetView workbookViewId="0" rightToLeft="1"/></sheetViews><sheetFormatPr defaultRowHeight="20"/><cols><col min="1" max="5" width="22" customWidth="1"/><col min="6" max="9" width="15" customWidth="1"/></cols><sheetData><row r="1" ht="24" customHeight="1">${cells.slice(0,9).join('')}</row>${rows.map((_,r)=>`<row r="${r+2}">${cells.slice(9+r*9,18+r*9).join('')}</row>`).join('')}</sheetData><autoFilter ref="A1:I${rows.length+1}"/><pageSetup orientation="landscape"/></worksheet>`;
      const files={
        '[Content_Types].xml':`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>`,
        '_rels/.rels':`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/></Relationships>`,
        'xl/workbook.xml':`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><bookViews><workbookView/></bookViews><sheets><sheet name="السلع" sheetId="1" r:id="rId1"/></sheets></workbook>`,
        'xl/_rels/workbook.xml.rels':`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
        'xl/worksheets/sheet1.xml':sheet,
        'docProps/core.xml':`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>تصدير السلع</dc:title><dc:creator>Bazaar</dc:creator><cp:lastModifiedBy>Bazaar</cp:lastModifiedBy></cp:coreProperties>`,
        'docProps/app.xml':`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Bazaar</Application></Properties>`
      };
      const crc32=bytes=>{let table=crc32.table;if(!table){table=crc32.table=new Uint32Array(256);for(let i=0;i<256;i++){let c=i;for(let j=0;j<8;j++)c=(c&1)?(0xEDB88320^(c>>>1)):(c>>>1);table[i]=c>>>0}}let c=0xFFFFFFFF;for(const b of bytes)c=table[(c^b)&255]^(c>>>8);return (c^0xFFFFFFFF)>>>0};
      const enc=new TextEncoder(), chunks=[], central=[];let offset=0;
      const u16=(v)=>{const a=new Uint8Array(2);new DataView(a.buffer).setUint16(0,v,true);return a}, u32=(v)=>{const a=new Uint8Array(4);new DataView(a.buffer).setUint32(0,v>>>0,true);return a};
      const concat=(...arrs)=>{const out=new Uint8Array(arrs.reduce((n,a)=>n+a.length,0));let o=0;for(const a of arrs){out.set(a,o);o+=a.length}return out};
      for(const [name,content] of Object.entries(files)){
        const nb=enc.encode(name), data=enc.encode(content), crc=crc32(data);
        const local=concat(new Uint8Array([0x50,0x4b,0x03,0x04]),u16(20),u16(0),u16(0),u16(0),u16(0),u32(crc),u32(data.length),u32(data.length),u16(nb.length),u16(0),nb,data);
        chunks.push(local);
        central.push(concat(new Uint8Array([0x50,0x4b,0x01,0x02]),u16(20),u16(20),u16(0),u16(0),u16(0),u16(0),u32(crc),u32(data.length),u32(data.length),u16(nb.length),u16(0),u16(0),u16(0),u16(0),u32(0),u32(offset),nb));
        offset+=local.length;
      }
      const cd=concat(...central), body=concat(...chunks,cd,new Uint8Array([0x50,0x4b,0x05,0x06]),new Uint8Array(18));
      const eocd=new DataView(body.buffer);eocd.setUint16(body.length-18,0,true);eocd.setUint16(body.length-16,0,true);eocd.setUint16(body.length-14,central.length,true);eocd.setUint16(body.length-12,central.length,true);eocd.setUint32(body.length-10,cd.length,true);eocd.setUint32(body.length-6,offset,true);eocd.setUint16(body.length-2,0,true);
      const blob=new Blob([body],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});
      const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=`السلع-${new Date().toISOString().slice(0,10)}.xlsx`;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
    }catch(e){setError(e?.message||'تعذر تصدير السلع إلى Excel.')}finally{setExporting(false)}
  };
  const downloadErrors=()=>{if(!preview?.errors?.length)return;const rows=[['السطر','الخطأ'],...preview.errors.flatMap(e=>e.errors.map(msg=>[e.row,msg]))];const csv='\ufeff'+rows.map(r=>r.map(v=>`"${String(v).replaceAll('"','""')}"`).join(',')).join('\n');const url=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));const a=document.createElement('a');a.href=url;a.download=`excel-errors-${Date.now()}.csv`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000)};
  const summary=useMemo(()=>preview?`${preview.validRows||0} صالح من أصل ${preview.rows||0}`:'', [preview]);
  return <div className="productsView" dir="rtl">
    <div className="productsHeader"><button className="backToProducts" onClick={() => window.dispatchEvent(new CustomEvent('app:navigate',{detail:{key:'products'}}))}><ArrowRight size={17}/> العودة إلى السلع</button><div><h1><FileSpreadsheet/> Excel — استيراد وتصدير</h1><p>استيراد السلع من Excel أو تصدير جميع السلع الحالية إلى ملف Excel.</p></div></div>
    <section className="productsPanel" style={{padding:24}}>
      <label style={{display:'grid',gap:10,border:'2px dashed #cbd6e4',borderRadius:12,padding:30,textAlign:'center',cursor:'pointer'}}><Upload size={30} style={{margin:'0 auto'}}/><strong>{file?file.name:'اختر ملف Excel'}</strong><input type="file" accept=".xlsx" onChange={onFile} hidden/></label>
      <p style={{marginTop:14,color:'#830404',fontSize:12}}>الأعمدة المدعومة: اسم السلعة، الباركود، الباركودات الإضافية (مفصولة بـ ;)، التصنيف، الوحدة، أسعار الشراء والبيع، المخزون، الحد الأدنى.</p>
      <div style={{display:'flex',gap:10,flexWrap:'wrap',marginTop:12}}>
        <button className="primaryAction" disabled={!file||busy||exporting} onClick={runPreview}>{busy?<><RefreshCw size={16}/> جاري التحليل...</>:<>معاينة الملف</>}</button>
        <button className="primaryAction" disabled={!preview||busy||exporting||preview.errorCount>0} onClick={importFile}>{busy?'جاري الاستيراد...':'إضافة / تحديث'}</button>
        <button className="primaryAction" disabled={busy||exporting} onClick={exportExcel}>{exporting?<><RefreshCw size={16}/> جاري التصدير...</>:<><Download size={16}/> تصدير Excel</>}</button>
      </div>
      {error&&<div style={{marginTop:12,color:'#b42318',display:'flex',gap:6,alignItems:'center'}}><AlertTriangle size={17}/>{error}</div>}
      {preview&&<>
        <div style={{marginTop:18,display:'grid',gridTemplateColumns:'repeat(4,minmax(0,1fr))',gap:10}}>
          <div><strong>الصفوف</strong><div>{preview.rows}</div></div><div><strong>صحيحة</strong><div>{preview.validRows}</div></div><div><strong>أخطاء</strong><div>{preview.errorCount}</div></div><div><strong>الحالة</strong><div>{summary}</div></div>
        </div>
        {preview.errors?.length>0&&<div style={{marginTop:16,padding:14,border:'1px solid #f0c8c8',borderRadius:10,background:'#fff7f7'}}><div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:10}}><strong style={{color:'#b42318'}}>تم العثور على أخطاء — لم يتم السماح بالاستيراد حتى تصحيحها.</strong><button className="secondaryAction" onClick={downloadErrors}><Download size={16}/> تنزيل تقرير الأخطاء</button></div><div style={{marginTop:10,display:'grid',gap:6}}>{preview.errors.slice(0,10).map(e=><div key={e.row}><b>السطر {e.row}:</b> {e.errors.join('، ')}</div>)}{preview.errors.length>10&&<div>وأخطاء أخرى...</div>}</div></div>}
        <div style={{marginTop:18,overflow:'auto',border:'1px solid #e5e7eb',borderRadius:10}}><table style={{width:'100%',borderCollapse:'collapse',minWidth:900}}><thead><tr>{['السطر','السلعة','الباركود','الباركودات الإضافية','التصنيف','الوحدة','الشراء','البيع','المخزون','الحد الأدنى','الحالة'].map(h=><th key={h} style={{padding:9,textAlign:'right',borderBottom:'1px solid #e5e7eb'}}>{h}</th>)}</tr></thead><tbody>{preview.preview?.slice(0,50).map(r=><tr key={r.row} style={{background:r.valid?'transparent':'#fff7f7'}}><td style={{padding:8}}>{r.row}</td><td style={{padding:8}}>{r.name||'—'}</td><td style={{padding:8}}>{r.barcode||'—'}</td><td style={{padding:8}}>{(r.additionalBarcodes||[]).join('; ')||'—'}</td><td style={{padding:8}}>{r.category||'—'}</td><td style={{padding:8}}>{r.unit||'—'}</td><td style={{padding:8}}>{r.purchase}</td><td style={{padding:8}}>{r.price}</td><td style={{padding:8}}>{r.stock}</td><td style={{padding:8}}>{r.min}</td><td style={{padding:8}}>{r.valid?<span style={{color:'#067647'}}>صالح</span>:<span style={{color:'#b42318'}}>خطأ</span>}</td></tr>)}</tbody></table></div>
      </>}
      {result&&<div style={{marginTop:16,padding:14,border:'1px solid #b7e0c2',borderRadius:10,background:'#f2fbf4',display:'flex',gap:8,alignItems:'center'}}><CheckCircle2 size={20}/><span>تمت العملية: {result.created||0} مضاف، {result.updated||0} محدث، {result.skipped||0} متجاوز بسبب أخطاء.</span></div>}
    </section>
  </div>
}
