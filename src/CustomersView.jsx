import { displayInvoiceNumber } from "./invoice-display.js";
import React,{useEffect,useMemo,useState} from "react";
import {Search,Plus,UserRound,Phone,MapPin,Edit3,Trash2,X,FileText,WalletCards,CalendarDays,ArrowRight,RefreshCw,Eye,ReceiptText,HandCoins,Printer,UserX,UserCheck} from "lucide-react";
import "./customers.css";
import {useShopName} from "./useShopName.js";
import Pagination from "./Pagination.jsx";
import {api,apiEnabled} from "./api-client.js";
import {subscribeDataChanged,affectsDomains,DATA_DOMAINS,emitDataChanged} from "./data-events.js";
function moneyText(v){return moneyHtml(v)}
function money(v){return <span className="currencyAmount" dir="ltr"><span className="currencyNumber">{Number(v||0).toFixed(2)}</span><span className="currencyUnit">دج</span></span>}
function moneyHtml(v){return `<span class="currencyAmount" dir="ltr"><span class="currencyNumber">${Number(v||0).toFixed(2)}</span><span class="currencyUnit">دج</span></span>`}
function dateTime(v){if(!v)return "—";try{return new Date(v).toLocaleString("ar-DZ",{dateStyle:"short",timeStyle:"short"})}catch{return v}}

function CustomerDetails({customer,onClose}){
 const shopName=useShopName();
 const [data,setData]=useState(null);const [loading,setLoading]=useState(true);const [error,setError]=useState("");
 const [paymentOpen,setPaymentOpen]=useState(false);const [paymentEditing,setPaymentEditing]=useState(null);const [paymentAmount,setPaymentAmount]=useState("");const [paymentNote,setPaymentNote]=useState("");const [paymentSaving,setPaymentSaving]=useState(false);
 const [receipt,setReceipt]=useState(null);const [receiptLoading,setReceiptLoading]=useState(false);const [statementOpen,setStatementOpen]=useState(false);const [pendingCancel,setPendingCancel]=useState(null);const [pendingDeletePayment,setPendingDeletePayment]=useState(null);const [deletingPayment,setDeletingPayment]=useState(false);const [activeTab,setActiveTab]=useState("invoices");const [activityQuery,setActivityQuery]=useState("");
 const refresh=async()=>{if(!apiEnabled())return;setLoading(true);setError("");try{setData(await api(`/customers/${encodeURIComponent(customer.id)}`))}catch(e){setError(e?.message||"تعذر تحميل تقرير العميل")}finally{setLoading(false)}};
 useEffect(()=>{refresh();const unsub=subscribeDataChanged(e=>{if(affectsDomains(e,[DATA_DOMAINS.SALES,DATA_DOMAINS.CUSTOMERS,DATA_DOMAINS.REPORTS]))refresh()});return()=>unsub?.()},[customer.id]);
 const sales=[...(data?.sales||[])].sort((a,b)=>new Date(b.created_at||0)-new Date(a.created_at||0));const payments=[...(data?.payments||[])];const activeSales=sales.filter(s=>s.status!=="cancelled");
 const totalSales=activeSales.reduce((n,s)=>n+Number(s.total||0),0);const paid=activeSales.reduce((n,s)=>n+Number(s.paid||0),0);const paymentTotal=payments.reduce((n,p)=>n+Number(p.amount||0),0);const balance=Math.max(0,Number(data?.balance||0));
 const invoiceCount=sales.length;const paymentCount=payments.length;const filteredSales=sales.filter(s=>{const q=activityQuery.trim().toLowerCase();if(!q)return true;return [s.invoice_number,s.id,s.status,dateTime(s.created_at),s.total,s.paid,s.remaining].some(v=>String(v??"").toLowerCase().includes(q))});const filteredPayments=payments.filter(p=>{const q=activityQuery.trim().toLowerCase();if(!q)return true;return [p.amount,p.note,dateTime(p.created_at),p.id].some(v=>String(v??"").toLowerCase().includes(q))});const cancelled=sales.filter(s=>s.status==='cancelled').length;
 const openPaymentEditor=p=>{setPaymentEditing(p);setPaymentAmount(String(p.amount??""));setPaymentNote(p.note||"");setError("");setPaymentOpen(true)};
 const submitPayment=async e=>{e?.preventDefault();const amount=Number(paymentAmount);const maxAllowed=balance+Number(paymentEditing?.amount||0);if(!Number.isFinite(amount)||amount<=0||amount>maxAllowed+0.009){setError(amount>maxAllowed?"مبلغ الدفعة أكبر من الدين المسموح به.":"أدخل مبلغ دفعة صحيح.");return}setPaymentSaving(true);setError("");try{const editing=paymentEditing;const endpoint=editing?`/customers/${encodeURIComponent(customer.id)}/payments/${encodeURIComponent(editing.id)}`:`/customers/${encodeURIComponent(customer.id)}/payments`;await api(endpoint,{method:editing?"PATCH":"POST",body:JSON.stringify({amount,note:paymentNote.trim()||null})});setPaymentAmount("");setPaymentNote("");setPaymentEditing(null);setPaymentOpen(false);emitDataChanged([DATA_DOMAINS.CUSTOMERS,DATA_DOMAINS.REPORTS],{source:editing?"customer-payment-update":"customer-payment",customerId:customer.id});await refresh()}catch(err){setError(err?.message||(paymentEditing?"تعذر تعديل الدفعة":"تعذر تسجيل دفعة العميل"))}finally{setPaymentSaving(false)}};
 const requestDeletePayment=p=>setPendingDeletePayment(p);
 const confirmDeletePayment=async()=>{const p=pendingDeletePayment;if(!p||deletingPayment)return;setDeletingPayment(true);setError("");try{await api(`/customers/${encodeURIComponent(customer.id)}/payments/${encodeURIComponent(p.id)}`,{method:"DELETE"});setPendingDeletePayment(null);emitDataChanged([DATA_DOMAINS.CUSTOMERS,DATA_DOMAINS.REPORTS],{source:"customer-payment-delete",customerId:customer.id});await refresh()}catch(err){setError(err?.message||"تعذر حذف الدفعة")}finally{setDeletingPayment(false)}};
 const cancelInvoice=sale=>{if(!apiEnabled()||sale.status==='cancelled')return;setPendingCancel(sale)};
 const confirmCancelInvoice=async()=>{const sale=pendingCancel;if(!sale)return;setPendingCancel(null);try{await api(`/sales/${sale.id}/cancel`,{method:'POST',body:JSON.stringify({reason:'إلغاء من تقرير العميل'})});emitDataChanged([DATA_DOMAINS.SALES,DATA_DOMAINS.INVENTORY,DATA_DOMAINS.CUSTOMERS,DATA_DOMAINS.REPORTS],{source:'customer-sale-cancel'});await refresh()}catch(err){setError(err?.message||'تعذر إلغاء الفاتورة')}};
 const openEditor=sale=>{const w=window.open(`${window.location.origin}${window.location.pathname}?pos=1&edit=${encodeURIComponent(sale.id)}`,'bazaar-pos-edit','width=1400,height=850,resizable=yes,scrollbars=yes');w?.focus?.()};
 const openReceipt=async sale=>{setReceiptLoading(true);try{const rows=await api(`/sales?limit=500&search=${encodeURIComponent(sale.invoice_number||sale.id)}`);setReceipt((rows||[]).find(r=>String(r.id)===String(sale.id))||sale)}catch{setReceipt(sale)}finally{setReceiptLoading(false)}};
 const paymentBalances=useMemo(()=>{const map=new Map();let running=0;for(const row of (data?.ledger||[])){running=Math.max(0,Number(running)+Number(row.debit||0)-Number(row.credit||0));if(row.type==='payment')map.set(String(row.id),running)}return map},[data?.ledger]);
 const printPaymentReceipt=p=>{const afterBalance=paymentBalances.get(String(p.id));const w=window.open('','_blank','width=520,height=700');if(!w)return;const esc=v=>String(v??'').replace(/[&<>"']/g,m=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#039;'}[m]));w.document.write(`<html dir="rtl"><head><meta charset="utf-8"><title>إيصال دفعة</title><style>body{font-family:Arial;text-align:center;padding:25px}.box{text-align:right;border:1px solid #ddd;padding:16px;margin-top:18px}b{font-size:18px}.currencyAmount{display:inline-flex;flex-direction:row;direction:ltr;unicode-bidi:isolate;align-items:baseline;gap:.25em;white-space:nowrap}.currencyNumber,.currencyUnit{display:inline-block;direction:ltr;unicode-bidi:isolate}</style></head><body><h2>إيصال دفعة نقدية</h2><div class="box"><p>العميل: <b>${esc(customer.name)}</b></p><p>التاريخ: ${esc(dateTime(p.created_at))}</p><p>المبلغ المدفوع: <b>${moneyText(p.amount)}</b></p><p>الملاحظة: ${esc(p.note||'—')}</p><p>الرصيد بعد الدفعة: <b>${moneyText(afterBalance??balance)}</b></p></div><p>${esc(shopName)}</p></body></html>`);w.document.close();setTimeout(()=>w.print(),250)};
 const printCustomerStatement=async()=>{
   const rows=data?.ledger||[];
   const esc=v=>String(v??"").replace(/[&<>"']/g,m=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#039;"}[m]));
   const tableRows=rows.map(row=>{
     const kind=row.type==="payment"?"دفعة":"فاتورة";
     const details=row.status==="cancelled"?"فاتورة ملغاة":(row.description||kind);
     return `<tr><td>${esc(dateTime(row.created_at))}</td><td>${kind}</td><td>${esc(details)}${row.note?`<small>${esc(row.note)}</small>`:""}</td><td>${moneyText(row.debit||0)}</td><td>${moneyText(row.credit||0)}</td><td>${moneyText(row.balance||0)}</td></tr>`;
   }).join("");
   const html=`<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>كشف حساب ${esc(customer.name)}</title><style>
     *{box-sizing:border-box}body{font-family:Arial,Tahoma,sans-serif;color:#172033;margin:0;padding:28px;direction:rtl}
     h1{font-size:22px;margin:0 0 5px}.sub{color:#667085;font-size:12px;margin-bottom:20px}
     .stats{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin:18px 0}
     .stat{border:1px solid #cbdaf0;border-radius:8px;padding:8px 10px;background:#f0f6ff;display:flex;flex-direction:row;align-items:center;justify-content:space-between;gap:6px;min-height:42px}.stat:nth-child(2){border-color:#a9dfc4;background:#e9f8ef}.stat:nth-child(3){border-color:#f0d18a;background:#fff5df}.stat span{display:inline;color:#405775;font-size:11px;font-weight:700;margin:0;white-space:nowrap}.stat strong{font-size:13px;color:#18345b;white-space:nowrap}
     table{width:100%;border-collapse:collapse;margin-top:18px;font-size:12px}
     th{background:#e8eff9;color:#29466e;text-align:right;padding:10px;border:1px solid #d5dfed}
     td{padding:9px 10px;border:1px solid #e5e9ef;vertical-align:top}td small{display:block;color:#667085;margin-top:4px}
     .currencyAmount{display:inline-flex;direction:ltr;unicode-bidi:isolate;gap:3px;white-space:nowrap}.currencyNumber,.currencyUnit{direction:ltr;unicode-bidi:isolate}
     .foot{margin-top:24px;text-align:center;color:#667085;font-size:11px}
     @page{size:A4 landscape;margin:10mm}
     @media print{body{padding:0}.stats{break-inside:avoid}tr{break-inside:avoid}}
   </style></head><body>
   <h1>كشف حساب العميل</h1><div class="sub">العميل: ${esc(customer.name)} · تاريخ الطباعة: ${esc(new Date().toLocaleString("ar-DZ"))}</div>
   <div class="stats">
    <div class="stat"><span>إجمالي الفواتير</span><strong>${moneyText(totalSales)}</strong></div>
    <div class="stat"><span>إجمالي المدفوع</span><strong>${moneyText(paid+paymentTotal)}</strong></div>
    <div class="stat"><span>الرصيد المتبقي</span><strong>${moneyText(balance)}</strong></div>
   </div>
   <table><thead><tr><th>التاريخ</th><th>العملية</th><th>التفاصيل</th><th>مدين</th><th>دائن</th><th>الرصيد بعد العملية</th></tr></thead><tbody>${tableRows||'<tr><td colspan="6" style="text-align:center">لا توجد حركات مسجلة</td></tr>'}</tbody></table>
   <div class="foot">${shopName?`${esc(shopName)} · `:""}كشف حساب العميل</div>
   </body></html>`;
   try{
     if(window.desktopAPI?.savePdf){
       const result=await window.desktopAPI.savePdf({html,defaultPath:`كشف حساب ${customer.name}.pdf`});
       if(result?.ok||result?.canceled)return;
       throw new Error(result?.error||"تعذر إنشاء ملف PDF.");
     }
     const printWindow=window.open("","_blank","width=980,height=760");
     if(!printWindow)throw new Error("تعذر فتح نافذة الطباعة. اسمح بالنوافذ المنبثقة ثم حاول مجدداً.");
     printWindow.document.open();
     printWindow.document.write(html);
     printWindow.document.close();
     printWindow.onload=()=>{printWindow.focus();printWindow.print()};
   }catch(error){
     const message=error?.message||"تعذرت طباعة كشف الحساب أو حفظه PDF.";
     setError(message);
     window.alert(message);
   }
 };
 const invoiceStats=useMemo(()=>({complete:activeSales.filter(s=>s.status==='completed').length,returned:activeSales.filter(s=>s.status==='returned'||s.status==='partially_returned').length,cancelled}),[activeSales,cancelled]);
 return <div className="customerReportPage">
  <section className="customerReport" onMouseDown={e=>e.stopPropagation()}>
   <div className="customerReportHead">
    <div className="customerReportTitle"><h2><UserRound size={20}/> تقرير العميل</h2><p><strong>{customer.name}</strong>{customer.phone?` · ${customer.phone}`:""}</p></div>
    <div className="customerReportHeadActions"><button className="customerBackBtn" onClick={onClose}><ArrowRight size={15}/> العودة إلى العملاء</button><button className="iconGhost" onClick={refresh} title="تحديث"><RefreshCw size={14}/></button><button className="iconGhost" onClick={onClose} title="إغلاق"><X size={16}/></button></div>
   </div>
   {loading?<div className="customerReportLoading">جاري تحميل تقرير العميل...</div>:error?<div className="customerReportError">{error}<button className="customerPrimary" onClick={refresh}>إعادة المحاولة</button></div>:<>
    <div className="customerStats">
      <div className="customerStat"><span>إجمالي المشتريات</span><strong>{money(totalSales)}</strong><small>{invoiceCount} فاتورة · {invoiceStats.complete} مكتملة</small></div>
      <div className="customerStat paid"><span>المدفوع عند الشراء</span><strong>{money(paid)}</strong><small>المبالغ المسددة مباشرة ضمن الفواتير</small></div>
      <div className="customerStat"><span>التسديدات اللاحقة</span><strong>{money(paymentTotal)}</strong><small>{paymentCount} دفعة مسجلة بعد الشراء</small></div>
      <div className="customerStat debt"><span>الدين المتبقي</span><strong>{money(balance)}</strong><small>{balance>0?"مبلغ مستحق على العميل":"لا يوجد دين"}</small></div>
    </div>
    <div className="customerDebtActionBar"><div><strong>إدارة حساب العميل</strong><span>سجّل دفعة أو راجع كشف الحساب الكامل للعميل.</span></div><div className="customerActionGroup"><button className="customerPrimary customerPayBtn" disabled={balance<=0} onClick={()=>{setPaymentEditing(null);setPaymentAmount("");setPaymentNote("");setPaymentOpen(true)}}><HandCoins size={17}/> تسجيل دفعة</button><button className="customerSecondaryBtn" onClick={()=>setStatementOpen(true)}><FileText size={16}/> كشف حساب العميل</button></div></div>
    <div className="customerReportPanel customerActivityPanel">
      <div className="customerTabsHead">
        <div className="customerTabs" role="tablist" aria-label="حركات العميل">
          <button type="button" className={activeTab==="invoices"?"active":""} onClick={()=>setActiveTab("invoices")}><FileText size={16}/> الفواتير <span>{invoiceCount}</span></button>
          <button type="button" className={activeTab==="payments"?"active":""} onClick={()=>setActiveTab("payments")}><WalletCards size={16}/> الدفعات <span>{paymentCount}</span></button>
        </div>
        <div className="customerActivityToolbar"><div className="customerActivityMeta">{activeTab==="invoices"?`${invoiceCount} فاتورة${cancelled?` · ${cancelled} ملغاة`:""}`:`${paymentCount} دفعة مسجلة`}</div><div className="customerActivitySearch"><Search size={13}/><input value={activityQuery} onChange={e=>setActivityQuery(e.target.value)} placeholder={activeTab==="invoices"?"ابحث في الفواتير...":"ابحث في الدفعات..."}/>{activityQuery&&<button type="button" onClick={()=>setActivityQuery("")} aria-label="مسح البحث"><X size={12}/></button>}</div></div>
      </div>
      {activeTab==="invoices"?<div className="customerInvoiceTableWrap"><table className="customerInvoiceTable" aria-label="فواتير العميل"><thead><tr><th>الفاتورة</th><th>التاريخ</th><th>الإجمالي</th><th>المدفوع</th><th>المتبقي</th><th>الحالة</th><th>الأدوات</th></tr></thead><tbody>{filteredSales.map(s=>{const debt=Math.max(0,Number(s.remaining||0));return <tr key={s.id}><td className="invoiceNumberCell">{displayInvoiceNumber(s.invoice_number)||`#${s.id}`}</td><td className="invoiceDateCell">{dateTime(s.created_at)}</td><td>{money(s.total)}</td><td className="isPaid">{money(s.paid)}</td><td className={debt>0?"isDebt":"isZero"}>{money(debt)}</td><td><span className={`customerStatus ${s.status==='cancelled'?'cancelled':''}`}>{s.status==='cancelled'?"ملغاة":s.status==='returned'?"مرتجعة":s.status==='partially_returned'?"مرتجع جزئي":"مكتملة"}</span></td><td><div className="customerInvoiceActionsRow"><button title="مشاهدة الوصل" onClick={()=>openReceipt(s)}><Eye size={15}/></button><button title="تعديل الفاتورة" disabled={s.status==='cancelled'} onClick={()=>openEditor(s)}><Edit3 size={15}/></button><button className="dangerIcon" title="إلغاء الفاتورة" disabled={s.status==='cancelled'} onClick={()=>cancelInvoice(s)}><Trash2 size={15}/></button></div></td></tr>})}{!filteredSales.length&&<tr><td className="customerInvoiceTableEmpty" colSpan={7}>{activityQuery?"لا توجد فواتير مطابقة للبحث.":"لا توجد فواتير لهذا العميل."}</td></tr>}</tbody></table></div>:<div className="customerPaymentTableWrap"><table className="customerPaymentTable" aria-label="دفعات العميل"><thead><tr><th>الدفعة</th><th>التاريخ</th><th>الملاحظة</th><th>الرصيد بعد الدفعة</th><th>الأدوات</th></tr></thead><tbody>{filteredPayments.map(p=><tr key={p.id}><td className="paymentAmountCell">{money(p.amount)}</td><td className="paymentDateCell">{dateTime(p.created_at)}</td><td className="paymentNoteCell">{p.note||"دفع من العميل"}</td><td className="paymentBalanceCell">{money(paymentBalances.get(String(p.id))??balance)}</td><td><div className="customerInvoiceActionsRow"><button type="button" title="تعديل الدفعة" onClick={()=>openPaymentEditor(p)}><Edit3 size={15}/></button><button type="button" className="dangerIcon" title="حذف الدفعة" onClick={()=>requestDeletePayment(p)}><Trash2 size={15}/></button><button type="button" className="customerReceiptIcon" title="طباعة إيصال الدفعة" onClick={()=>printPaymentReceipt(p)}><ReceiptText size={15}/></button></div></td></tr>)}{!filteredPayments.length&&<tr><td className="customerPaymentTableEmpty" colSpan={5}>{activityQuery?"لا توجد دفعات مطابقة للبحث.":"لا توجد دفعات مسجلة."}</td></tr>}</tbody></table></div>}
    </div>
   </>}
   {paymentOpen&&<div className="customerBackdrop customerInnerBackdrop" onMouseDown={()=>!paymentSaving&&setPaymentOpen(false)}><form className="customerModal customerPaymentModal" onSubmit={submitPayment} onMouseDown={e=>e.stopPropagation()}><div className="customerModalHead"><h2><HandCoins size={19}/> {paymentEditing?"تعديل الدفعة":"تسجيل دفعة من العميل"}</h2><button type="button" onClick={()=>{setPaymentOpen(false);setPaymentEditing(null)}} disabled={paymentSaving}><X size={20}/></button></div><div className="customerPaymentDebt"><span>الدين الحالي</span><strong>{money(balance)}</strong></div><label>مبلغ الدفعة<input autoFocus type="number" min="0.01" max={Math.max(0,balance+Number(paymentEditing?.amount||0))} step="0.01" value={paymentAmount} onChange={e=>setPaymentAmount(e.target.value)} placeholder="أدخل المبلغ المدفوع يدويًا" required/></label><label>ملاحظة<input value={paymentNote} onChange={e=>setPaymentNote(e.target.value)} placeholder="مثال: دفع نقدي"/></label><div className="customerModalActions"><button type="button" onClick={()=>{setPaymentOpen(false);setPaymentEditing(null)}} disabled={paymentSaving}>إلغاء</button><button className="customerPrimary" type="submit" disabled={paymentSaving}>{paymentSaving?"جاري الحفظ...":paymentEditing?"حفظ التعديلات":"حفظ الدفعة"}</button></div></form></div>}
   {statementOpen&&<div className="customerBackdrop customerInnerBackdrop" onMouseDown={()=>setStatementOpen(false)}><section className="customerModal customerStatementModal" onMouseDown={e=>e.stopPropagation()}><div className="customerModalHead customerStatementHead"><div><h2><FileText size={19}/> كشف حساب العميل</h2><p>{customer.name}</p></div><button type="button" onClick={()=>setStatementOpen(false)}><X size={20}/></button></div><div className="customerStatementBody"><div className="customerStatementStats"><div><span>إجمالي الفواتير</span><strong>{money(totalSales)}</strong></div><div className="statementPaidTotal"><span>إجمالي المدفوع</span><strong>{money(paid+paymentTotal)}</strong></div><div><span>الرصيد المتبقي</span><strong>{money(balance)}</strong></div></div><div className="customerStatementTableWrap"><table className="customerStatementTable"><thead><tr><th>التاريخ</th><th>العملية</th><th>التفاصيل</th><th>مدين</th><th>دائن</th><th>الرصيد بعد العملية</th></tr></thead><tbody>{(data?.ledger||[]).map((row,i)=><tr key={`${row.type}-${row.id}-${i}`}><td>{dateTime(row.created_at)}</td><td><span className={`customerStatementType ${row.type==="payment"?"payment":"invoice"}`}>{row.type==="payment"?"دفعة":"فاتورة"}</span></td><td>{row.status==="cancelled"?"فاتورة ملغاة":row.description||"—"}{row.note&&<small>{row.note}</small>}</td><td>{money(row.debit||0)}</td><td>{money(row.credit||0)}</td><td className="statementBalance">{money(row.balance||0)}</td></tr>)}{!(data?.ledger||[]).length&&<tr><td colSpan={6} className="customerStatementEmpty">لا توجد حركات مسجلة لهذا العميل.</td></tr>}</tbody></table></div></div><div className="customerStatementFooter"><button type="button" onClick={()=>setStatementOpen(false)}>إغلاق</button><button type="button" className="customerPrimary" onClick={printCustomerStatement}><Printer size={16}/> طباعة / حفظ PDF</button></div></section></div>}{receipt&&(receiptLoading?<div className="customerBackdrop customerInnerBackdrop"><div className="customerReceiptModal"><div className="customerReceiptBody">جاري تحميل الوصل...</div></div></div>:<div className="customerBackdrop customerInnerBackdrop" onMouseDown={()=>setReceipt(null)}><section className="customerReceiptModal" onMouseDown={e=>e.stopPropagation()}><div className="customerReceiptHead"><div><h2><ReceiptText size={19}/> مشاهدة الوصل</h2><span>{displayInvoiceNumber(receipt.invoice_number)||`#${receipt.id}`}</span></div><button className="iconGhost" onClick={()=>setReceipt(null)}><X size={19}/></button></div><div className="customerReceiptBody"><div className="receiptStoreName">{shopName}</div><div className="receiptMeta">{String(customer.name||"").trim()==="زبون"||String(customer.name||"").trim()==="زبون نقدي"?<div>رقم الفاتورة: <strong>{displayInvoiceNumber(receipt.invoice_number)||`#${receipt.id}`}</strong></div>:<div>العميل: <strong>{customer.name}</strong></div>}<div>التاريخ: {dateTime(receipt.created_at)}</div></div>{receipt.items?.length>0&&<div className="receiptItems">{receipt.items.map((it,i)=><div key={i}><span>{it.name||'سلعة'} × {it.quantity||1}</span><strong>{Number((it.price||it.unit_price||0)*(it.quantity||1)).toFixed(2)}</strong></div>)}</div>}<div className="receiptTotals"><div><span>مبلغ الفاتورة</span><strong>{money(receipt.total)}</strong></div><div><span>المدفوع</span><strong>{money(receipt.paid)}</strong></div><div><span>المتبقي من الفاتورة</span><strong>{money(receipt.remaining ?? Math.max(0,Number(receipt.total||0)-Number(receipt.paid||0)))}</strong></div>{Number(data?.balance||0)>0&&<div><span>إجمالي الدين الحالي</span><strong>{money(data.balance)}</strong></div>}</div></div><div className="customerModalActions"><button onClick={()=>setReceipt(null)}>إغلاق</button></div></section></div>)}
   {pendingDeletePayment&&<div className="customerBackdrop customerInnerBackdrop" onMouseDown={()=>!deletingPayment&&setPendingDeletePayment(null)}><section className="customerModal customerConfirmModal" onMouseDown={e=>e.stopPropagation()}><div className="customerModalHead"><h2>حذف الدفعة</h2><button type="button" onClick={()=>setPendingDeletePayment(null)} disabled={deletingPayment}><X size={20}/></button></div><p className="customerConfirmText">هل تريد حذف هذه الدفعة بقيمة <strong>{money(pendingDeletePayment.amount)}</strong>؟ سيُعاد احتساب رصيد العميل وتوزيع الدفعات على الفواتير بعد الحذف.</p><div className="customerModalActions"><button type="button" onClick={()=>setPendingDeletePayment(null)} disabled={deletingPayment}>تراجع</button><button type="button" className="customerPrimary customerDangerBtn" onClick={confirmDeletePayment} disabled={deletingPayment}>{deletingPayment?"جارٍ الحذف...":"تأكيد الحذف"}</button></div></section></div>}{pendingCancel&&<div className="customerBackdrop customerInnerBackdrop" onMouseDown={()=>setPendingCancel(null)}><section className="customerModal customerConfirmModal" onMouseDown={e=>e.stopPropagation()}><div className="customerModalHead"><h2>إلغاء الفاتورة</h2><button onClick={()=>setPendingCancel(null)}><X size={20}/></button></div><p className="customerConfirmText">هل تريد إلغاء الفاتورة <strong>{displayInvoiceNumber(pendingCancel.invoice_number)||`#${pendingCancel.id}`}</strong>؟ سيتم عكس أثرها على المخزون والدفعات المرتبطة بها.</p><div className="customerModalActions"><button onClick={()=>setPendingCancel(null)}>إلغاء</button><button className="customerPrimary customerDangerBtn" onClick={confirmCancelInvoice}>تأكيد الإلغاء</button></div></section></div>}
  </section>
 </div>
}

export default function CustomersView(){const[customers,setCustomers]=useState([]);const[q,setQ]=useState("");const[showInactive,setShowInactive]=useState(false);const[page,setPage]=useState(1);const pageSize=10;const[modal,setModal]=useState(null);const[saving,setSaving]=useState(false);const[detailsCustomer,setDetailsCustomer]=useState(null);const[form,setForm]=useState({name:"",phone:"",address:"",note:""});const remote=apiEnabled();
 const refresh=async()=>{
   if(!remote){setCustomers([]);return;}
   try{
     const [rows,debtors]=await Promise.all([
       api(`/customers?status=${showInactive?"inactive":"active"}${q.trim()?`&search=${encodeURIComponent(q.trim())}`:""}`),
       api(`/customers/debts${showInactive?"?includeInactive=true":""}`)
     ]);
     const debtMap=new Map((Array.isArray(debtors)?debtors:[]).map(c=>[String(c.id),Number(c.balance||0)]));
     setCustomers((Array.isArray(rows)?rows:[]).map(c=>({...c,balance:debtMap.get(String(c.id))||0})));
   }catch{setCustomers([])}
 };
 useEffect(()=>{setPage(1);refresh()},[q,showInactive]);
 useEffect(()=>{const unsub=subscribeDataChanged(e=>{if(affectsDomains(e,[DATA_DOMAINS.CUSTOMERS,DATA_DOMAINS.SALES,DATA_DOMAINS.REPORTS]))refresh()});const timer=setInterval(()=>{if(document.visibilityState!=="hidden")refresh()},5000);return()=>{unsub?.();clearInterval(timer)}},[q,showInactive]);
 const filtered=useMemo(()=>customers,[customers]);
 const totalPages=Math.max(1,Math.ceil(filtered.length/pageSize)); const pageRows=filtered.slice((page-1)*pageSize,page*pageSize);
 const open=c=>{setForm(c?{name:c.name,phone:c.phone||"",address:c.address||"",note:c.note||""}:{name:"",phone:"",address:"",note:""});setModal(c||"new")};
 const submit=async e=>{
   e?.preventDefault();
   if(!remote){window.alert("يتطلب هذا القسم اتصال PostgreSQL/API.");return;}
   const name=String(form.name||"").trim();
   if(!name){window.alert("أدخل اسم العميل.");return;}
   if(saving)return;
   setSaving(true);
   try{
     const payload={name,phone:String(form.phone||"").trim()||null,address:String(form.address||"").trim()||null,note:String(form.note||"").trim()||null};
     const result=modal==="new"
       ? await api("/customers",{method:"POST",body:JSON.stringify(payload)})
       : await api(`/customers/${encodeURIComponent(modal.id)}`,{method:"PUT",body:JSON.stringify(payload)});
     if(!result)throw new Error("لم يتم حفظ بيانات العميل.");
     setModal(null);
     setForm({name:"",phone:"",address:"",note:""});
     emitDataChanged([DATA_DOMAINS.CUSTOMERS,DATA_DOMAINS.REPORTS],{source:modal==="new"?"customer-created":"customer-updated"});
     await refresh();
   }catch(err){
     window.alert(err?.message||"تعذر حفظ العميل");
   }finally{
     setSaving(false);
   }
 };
 const toggleCustomerActive=async customer=>{
   if(!remote||!customer||customer.is_default)return;
   const nextActive=!customer.active;
   const prompt=nextActive
     ? `هل تريد إعادة تفعيل العميل "${customer.name}"؟ سيظهر مجدداً في شاشة المبيعات.`
     : `هل تريد تعطيل العميل "${customer.name}"؟ ستبقى فواتيره ودفعاته وديونه محفوظة، ولن يظهر في شاشة المبيعات.`;
   if(!window.confirm(prompt))return;
   try{
     await api(`/customers/${encodeURIComponent(customer.id)}/status`,{method:"PATCH",body:JSON.stringify({active:nextActive})});
     emitDataChanged([DATA_DOMAINS.CUSTOMERS,DATA_DOMAINS.REPORTS],{source:nextActive?"customer-reactivated":"customer-deactivated",customerId:customer.id});
     await refresh();
   }catch(err){window.alert(err?.message||(nextActive?"تعذر تفعيل العميل":"تعذر تعطيل العميل"))}
 };
 return <div className="customersView" dir="rtl">{detailsCustomer ? <CustomerDetails customer={detailsCustomer} onClose={()=>setDetailsCustomer(null)}/> : <><div className="customersHeader"><div><h1><UserRound size={28}/> العملاء</h1><p>{remote?"جميع العملاء من PostgreSQL — اضغط على أي عميل لعرض تقريره الكامل":"إدارة بيانات العملاء والبحث عنهم بسهولة"}</p></div><button type="button" className="customerPrimary" onClick={()=>open(null)}><Plus size={18}/> إضافة عميل</button></div><section className="customerPanel"><div className="customerToolbar"><div className="customerSearch"><Search size={18}/><input value={q} onChange={e=>{setQ(e.target.value);setPage(1)}} placeholder="ابحث باسم العميل أو رقم الهاتف..."/></div><div className="customerListFilters"><button type="button" className={!showInactive?"active":""} onClick={()=>setShowInactive(false)}>العملاء النشطون</button><button type="button" className={showInactive?"active":""} onClick={()=>setShowInactive(true)}>العملاء المعطّلون</button><span>{filtered.length} عميل</span></div></div><div className="customerTableWrap"><table className="customerTable"><thead><tr><th>العميل</th><th>رقم الهاتف</th><th>العنوان</th><th>الدين الحالي</th><th>ملاحظات</th><th>إجراء</th></tr></thead><tbody>{pageRows.map(c=><tr key={c.id} className={`customerRow ${!c.active?"customerInactiveRow":""}`} onDoubleClick={()=>setDetailsCustomer(c)}><td><button className="customerName customerNameLink" onClick={()=>setDetailsCustomer(c)} title="عرض تقرير العميل"><span><UserRound size={17}/></span><strong>{c.name}</strong>{!c.active&&<span className="customerInactiveBadge">معطّل</span>}</button></td><td>{c.phone?<><Phone size={14}/> {c.phone}</>:"—"}</td><td>{c.address?<><MapPin size={14}/> {c.address}</>:"—"}</td><td><strong className={Number(c.balance||0)>0?"customerDebtAmount":"customerDebtZero"}>{money(c.balance)}</strong></td><td>{c.note||"—"}</td><td><div className="customerActions"><button onClick={()=>setDetailsCustomer(c)} title="تقرير العميل"><FileText size={16}/></button><button onClick={()=>open(c)} title="تعديل"><Edit3 size={16}/></button>{!c.is_default&&<button className={c.active?"deactivate":"activate"} onClick={()=>toggleCustomerActive(c)} title={c.active?"تعطيل العميل":"إعادة تفعيل العميل"}>{c.active?<UserX size={16}/>:<UserCheck size={16}/>}</button>}</div></td></tr>)}</tbody></table>{filtered.length>0&&<Pagination page={page} totalPages={totalPages} totalItems={filtered.length} onChange={setPage} pageSize={pageSize}/>}</div>{!filtered.length&&<div className="customerEmpty">لا توجد نتائج مطابقة.</div>}</section>{modal&&<div className="customerBackdrop" onMouseDown={()=>setModal(null)}><form className="customerModal" onSubmit={submit} onMouseDown={e=>e.stopPropagation()}><div className="customerModalHead"><h2>{modal==="new"?"إضافة عميل":"تعديل العميل"}</h2><button type="button" onClick={()=>setModal(null)}><X size={20}/></button></div><label>اسم العميل<input autoFocus value={form.name} onChange={e=>setForm({...form,name:e.target.value})} required/></label><label>رقم الهاتف<input type="tel" value={form.phone} onChange={e=>setForm({...form,phone:e.target.value})}/></label><label>العنوان<input value={form.address} onChange={e=>setForm({...form,address:e.target.value})}/></label><label>ملاحظات<input value={form.note} onChange={e=>setForm({...form,note:e.target.value})}/></label><div className="customerModalActions"><button type="button" onClick={()=>setModal(null)}>إلغاء</button><button className="customerPrimary" type="submit" disabled={saving}>{saving?"جاري الحفظ...":"حفظ"}</button></div></form></div>}</> }</div>}
