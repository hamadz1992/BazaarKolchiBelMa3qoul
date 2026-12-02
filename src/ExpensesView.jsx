import React,{useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {Receipt,Plus,Trash2,Search,Filter,X,Users,Wallet,BookOpen,ArrowDownLeft,ArrowUpRight} from 'lucide-react';
import './expenses.css';
import {subscribeDataChanged,affectsDomains,emitDataChanged,DATA_DOMAINS} from './data-events.js';
import {api,apiEnabled} from './api-client.js';

const formatRows=rows=>rows.map(x=>({...x,date:new Date(x.created_at).toLocaleString('ar-DZ')}));
const money=value=>`\u2066${Number(value||0).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2,useGrouping:false})} دج\u2069`;

export default function ExpensesView(){
  const [tab,setTab]=useState('expenses');
  const tabsRef=useRef(null);
  const pendingScrollRef=useRef(null);
  const switchTab=nextTab=>{
    if(nextTab===tab)return;
    const positions=[];
    let node=tabsRef.current;
    while(node){
      if(node.scrollTop>0||node.scrollHeight>node.clientHeight)positions.push({node,top:node.scrollTop,left:node.scrollLeft});
      node=node.parentElement;
    }
    pendingScrollRef.current={windowY:window.scrollY,positions};
    setTab(nextTab);
  };
  useLayoutEffect(()=>{
    const saved=pendingScrollRef.current;
    if(!saved)return;
    window.scrollTo(0,saved.windowY);
    saved.positions.forEach(({node,top,left})=>{if(node?.isConnected){node.scrollTop=top;node.scrollLeft=left;}});
    pendingScrollRef.current=null;
  },[tab]);
  const [items,setItems]=useState([]);
  const remote=apiEnabled();
  const [form,setForm]=useState({amount:'',category:'عام',note:''});
  const [search,setSearch]=useState('');
  const [from,setFrom]=useState('');
  const [to,setTo]=useState('');
  const [loading,setLoading]=useState(false);

  const [suppliers,setSuppliers]=useState([]);
  const [supplierSummary,setSupplierSummary]=useState({suppliersCount:0,totalDebt:0});
  const [supplierForm,setSupplierForm]=useState({name:'',phone:''});
  const [selectedSupplier,setSelectedSupplier]=useState(null);
  const [ledger,setLedger]=useState(null);
  const [debtForm,setDebtForm]=useState({amount:'',note:''});
  const [paymentForm,setPaymentForm]=useState({amount:'',note:''});
  const [supplierBusy,setSupplierBusy]=useState(false);
  const [supplierSearch,setSupplierSearch]=useState('');

  const loadExpenses=useCallback(async (fromValue=from,toValue=to)=>{
    if(!remote)return;
    setLoading(true);
    try{
      const params=new URLSearchParams();
      if(fromValue)params.set('from',fromValue);
      if(toValue){const end=new Date(`${toValue}T00:00:00`);end.setDate(end.getDate()+1);params.set('to',end.toISOString());}
      const rows=await api(`/expenses${params.toString()?`?${params.toString()}`:''}`);
      setItems(formatRows(rows));
    }catch(err){window.alert(err?.message||'تعذر تحميل المصاريف')}finally{setLoading(false)}
  },[remote,from,to]);

  const loadSuppliers=useCallback(async()=>{
    if(!remote)return;
    try{
      const [rows,summary]=await Promise.all([api('/suppliers'),api('/suppliers/summary')]);
      setSuppliers(rows||[]);setSupplierSummary(summary||{suppliersCount:0,totalDebt:0});
      if(selectedSupplier){
        const fresh=(rows||[]).find(x=>x.id===selectedSupplier.id);
        if(fresh)setSelectedSupplier(fresh);
      }
    }catch(err){window.alert(err?.message||'تعذر تحميل الموردين')}
  },[remote,selectedSupplier?.id]);

  const loadLedger=useCallback(async id=>{
    if(!id)return;
    try{const data=await api(`/suppliers/${id}/ledger`);setLedger(data);}
    catch(err){window.alert(err?.message||'تعذر تحميل كشف الحساب')}
  },[]);

  useEffect(()=>{loadExpenses();},[loadExpenses]);
  useEffect(()=>{loadSuppliers();},[loadSuppliers]);

  // Keep the supplier list stationary while the ledger dialog is open.
  useEffect(()=>{
    if(!selectedSupplier)return;
    const previousOverflow=document.body.style.overflow;
    const onKeyDown=event=>{
      if(event.key==='Escape'){
        setSelectedSupplier(null);
        setLedger(null);
      }
    };
    document.body.style.overflow='hidden';
    window.addEventListener('keydown',onKeyDown);
    return()=>{
      document.body.style.overflow=previousOverflow;
      window.removeEventListener('keydown',onKeyDown);
    };
  },[selectedSupplier?.id]);
  useEffect(()=>{
    const unsub=subscribeDataChanged(event=>{
      if(affectsDomains(event,[DATA_DOMAINS.EXPENSES,DATA_DOMAINS.REPORTS])&&remote)loadExpenses();
    });
    return()=>unsub?.();
  },[loadExpenses,remote]);

  const save=async()=>{
    const amount=Number(String(form.amount).replace(',','.'));
    if(!Number.isFinite(amount)||amount<=0)return;
    try{await api('/expenses',{method:'POST',body:JSON.stringify({amount,category:form.category,note:form.note})});setForm({amount:'',category:'عام',note:''});emitDataChanged([DATA_DOMAINS.EXPENSES,DATA_DOMAINS.REPORTS],{source:'expense-created'});await loadExpenses();}
    catch(err){window.alert(err?.message||'تعذر حفظ المصروف')}
  };
  const remove=async id=>{try{await api(`/expenses/${id}`,{method:'DELETE'});emitDataChanged([DATA_DOMAINS.EXPENSES,DATA_DOMAINS.REPORTS],{source:'expense-deleted'});await loadExpenses();}catch(err){window.alert(err?.message||'تعذر حذف المصروف')}};

  const createSupplierRow=async()=>{
    if(!supplierForm.name.trim())return;
    setSupplierBusy(true);
    try{await api('/suppliers',{method:'POST',body:JSON.stringify(supplierForm)});setSupplierForm({name:'',phone:''});await loadSuppliers();}
    catch(err){window.alert(err?.message||'تعذر إضافة المورد')}finally{setSupplierBusy(false)}
  };
  const addDebt=async()=>{
    const amount=Number(String(debtForm.amount).replace(',','.'));
    if(!selectedSupplier||!Number.isFinite(amount)||amount<=0)return;
    try{await api(`/suppliers/${selectedSupplier.id}/debts`,{method:'POST',body:JSON.stringify({...debtForm,amount})});setDebtForm({amount:'',note:''});await Promise.all([loadSuppliers(),loadLedger(selectedSupplier.id)]);}
    catch(err){window.alert(err?.message||'تعذر تسجيل الدين')}
  };
  const addPayment=async()=>{
    const amount=Number(String(paymentForm.amount).replace(',','.'));
    if(!selectedSupplier||!Number.isFinite(amount)||amount<=0)return;
    try{await api(`/suppliers/${selectedSupplier.id}/payments`,{method:'POST',body:JSON.stringify({...paymentForm,amount})});setPaymentForm({amount:'',note:''});await Promise.all([loadSuppliers(),loadLedger(selectedSupplier.id)]);}
    catch(err){window.alert(err?.message||'تعذر تسجيل الدفعة')}
  };

  const filtered=useMemo(()=>items.filter(x=>(x.category+' '+x.note).toLowerCase().includes(search.toLowerCase())),[items,search]);
  const total=filtered.reduce((s,x)=>s+Number(x.amount||0),0);
  const monthTotal=filtered.filter(x=>{const d=new Date(x.created_at);const n=new Date();return d.getMonth()===n.getMonth()&&d.getFullYear()===n.getFullYear()}).reduce((s,x)=>s+Number(x.amount||0),0);
  const filteredSuppliers=useMemo(()=>suppliers.filter(s=>(s.name+' '+(s.phone||'')).toLowerCase().includes(supplierSearch.toLowerCase())),[suppliers,supplierSearch]);

  return <div className={`expensesView ${tab==='suppliers'?'supplierMode':''}`}>
    <div className="expensesHeader"><h1><Receipt/> المصاريف</h1><p>تسجيل ومتابعة مصاريف المحل والموردين.</p></div>
    <div className="supplierTabs" ref={tabsRef}>
      <button className={tab==='expenses'?'active':''} onClick={()=>switchTab('expenses')}><Receipt size={16}/> المصاريف</button>
      <button className={tab==='suppliers'?'active':''} onClick={()=>switchTab('suppliers')}><Users size={16}/> الموردون وديونهم</button>
    </div>
    {tab==='expenses'?<>
      <section className="expenseStats">
        <article><span>إجمالي المصاريف</span><strong>{money(total)}</strong></article>
        <article><span>عدد العمليات</span><strong>{filtered.length}</strong></article>
        <article><span>هذا الشهر</span><strong>{money(monthTotal)}</strong></article>
      </section>
      <section className="expenseCard">
        <h2>إضافة مصروف</h2>
        <div className="expenseForm"><input type="text" inputMode="decimal" min="0" placeholder="المبلغ" value={form.amount} onChange={e=>setForm({...form,amount:e.target.value.replace(/[^0-9.,]/g,'').replace(',', '.')})}/><select value={form.category} onChange={e=>setForm({...form,category:e.target.value})}><option>عام</option><option>كهرباء</option><option>ماء</option><option>إيجار</option><option>نقل</option><option>أجور</option><option>شراء مستلزمات</option><option>أخرى</option></select><input placeholder="ملاحظة" value={form.note} onChange={e=>setForm({...form,note:e.target.value})}/><button onClick={save}><Plus size={18}/> إضافة</button></div>
      </section>
      <section className="expenseCard">
        <div className="expenseListHead"><h2>سجل المصاريف</h2><label><Search size={16}/><input placeholder="بحث" value={search} onChange={e=>setSearch(e.target.value)}/></label></div>
        <div className="expenseFilters">
          <div className="expenseDateField"><span>من</span><input type="date" value={from} onChange={e=>setFrom(e.target.value)}/></div>
          <div className="expenseDateField"><span>إلى</span><input type="date" value={to} min={from||undefined} onChange={e=>setTo(e.target.value)}/></div>
          <button className="expenseFilterBtn" onClick={()=>loadExpenses(from,to)} disabled={loading}><Filter size={16}/> تطبيق</button>
          <button className="expenseResetBtn" onClick={()=>{setFrom('');setTo('');loadExpenses('','')}} disabled={!from&&!to}><X size={16}/> إظهار الكل</button>
        </div>
        {filtered.length===0?<div className="expenseEmpty">{loading?'جاري التحميل...':'لا توجد مصاريف ضمن الفترة المحددة.'}</div>:<div className="expenseTableWrap"><div className="expenseTableHeader"><span>المصروف</span><span>التاريخ</span><span>المبلغ</span><span>الإجراء</span></div>{filtered.map(x=><div className="expenseTableRow" key={x.id}><span className="expenseTableCategory"><strong>{x.category}</strong>{x.note&&<small>{x.note}</small>}</span><span className="expenseTableDate">{x.date}</span><b className="expenseTableAmount">{money(x.amount)}</b><span className="expenseTableAction"><button onClick={()=>remove(x.id)} title="حذف"><Trash2 size={17}/></button></span></div>)}</div>}
      </section>
    </>:<>
      <section className="expenseStats supplierStats">
        <article><span>إجمالي الموردين</span><strong>{suppliers.length}</strong></article>
        <article><span>إجمالي الديون المستحقة</span><strong>{money(supplierSummary.totalDebt)}</strong></article>
        <article><span>الموردون الذين لديهم ديون</span><strong>{supplierSummary.suppliersCount}</strong></article>
      </section>
      <section className="expenseCard">
        <h2>إضافة مورد</h2>
        <div className="supplierForm">
          <input placeholder="اسم المورد" value={supplierForm.name} onChange={e=>setSupplierForm({...supplierForm,name:e.target.value})}/>
          <input placeholder="رقم الهاتف" inputMode="tel" value={supplierForm.phone} onChange={e=>setSupplierForm({...supplierForm,phone:e.target.value})}/>
          <button onClick={createSupplierRow} disabled={supplierBusy}><Plus size={16}/> إضافة المورد</button>
        </div>
      </section>
      <section className="expenseCard">
        <div className="expenseListHead"><h2>قائمة الموردين</h2><label><Search size={16}/><input placeholder="بحث عن مورد" value={supplierSearch} onChange={e=>setSupplierSearch(e.target.value)}/></label></div>
        {filteredSuppliers.length===0?<div className="expenseEmpty">لا يوجد موردون مسجلون.</div>:<div className="supplierTableWrap"><div className="supplierTableHeader"><span>المورد</span><span>رقم الهاتف</span><span>إجمالي الدين</span><span>المدفوع</span><span>المتبقي</span></div>{filteredSuppliers.map(s=><button type="button" className={`supplierTableRow ${selectedSupplier?.id===s.id?'selected':''}`} key={s.id} onClick={()=>{setLedger(null);setSelectedSupplier(s);loadLedger(s.id);}}><span className="supplierTableName"><strong>{s.name}</strong></span><span>{s.phone||'—'}</span><span>{money(s.total_debt)}</span><span className="supplierTablePaid">{money(s.total_paid)}</span><strong className={`supplierTableBalance ${Number(s.balance)>0?'hasDebt':''}`}>{money(s.balance)}</strong></button>)}</div>}
      </section>

    </>}
    {selectedSupplier&&<div className="supplierModalBackdrop" onMouseDown={event=>{
      if(event.target===event.currentTarget){setSelectedSupplier(null);setLedger(null);}
    }}>
      <section className="supplierModal" role="dialog" aria-modal="true" aria-labelledby="supplierLedgerTitle">
        <div className="supplierModalHeader">
          <div>
            <h2 id="supplierLedgerTitle"><BookOpen size={19}/> كشف حساب المورد</h2>
            <p>{selectedSupplier.name}{selectedSupplier.phone?` · ${selectedSupplier.phone}`:''}</p>
          </div>
          <button type="button" className="supplierModalClose" aria-label="إغلاق كشف الحساب" onClick={()=>{setSelectedSupplier(null);setLedger(null);}}><X size={20}/></button>
        </div>
        {!ledger?<div className="supplierModalLoading">جاري تحميل كشف الحساب...</div>:<>
          <div className="supplierBalance">
            <span>الرصيد المتبقي</span>
            <strong>{money(ledger.balance)}</strong>
            <small>إجمالي الديون: {money(ledger.totalDebt)} · إجمالي الدفعات: {money(ledger.totalPaid)}</small>
          </div>
          <div className="supplierTransactionForms">
            <div>
              <h3><ArrowDownLeft size={16}/> تسجيل دين</h3>
              <input inputMode="decimal" placeholder="مبلغ الدين" value={debtForm.amount} onChange={e=>setDebtForm({...debtForm,amount:e.target.value})}/>
              <input placeholder="ملاحظة (اختياري)" value={debtForm.note} onChange={e=>setDebtForm({...debtForm,note:e.target.value})}/>
              <button onClick={addDebt}>حفظ الدين</button>
            </div>
            <div>
              <h3><ArrowUpRight size={16}/> تسجيل دفعة</h3>
              <input inputMode="decimal" placeholder="مبلغ الدفعة" value={paymentForm.amount} onChange={e=>setPaymentForm({...paymentForm,amount:e.target.value})}/>
              <input placeholder="ملاحظة (اختياري)" value={paymentForm.note} onChange={e=>setPaymentForm({...paymentForm,note:e.target.value})}/>
              <button onClick={addPayment}>حفظ الدفعة</button>
            </div>
          </div>
          <div className="supplierLedgerHistory">
            <h3>الديون والدفعات</h3>
            {ledger.entries.length===0?<div className="expenseEmpty">لا توجد حركات لهذا المورد.</div>:ledger.entries.map(e=>
              <div className="expenseRow" key={`${e.type}-${e.id}`}>
                <div><strong>{e.type==='debt'?'دين مسجل':'دفعة للمورد'}</strong><small>{e.note||'بدون ملاحظة'} · {new Date(e.created_at).toLocaleString('ar-DZ')}</small></div>
                <b className={e.type==='debt'?'supplierDebtAmount':'supplierPaymentAmount'}>{e.type==='debt'?'+':'−'}{money(e.amount)}</b>
              </div>
            )}
          </div>
        </>}
      </section>
    </div>}
  </div>
}
