import { dzd } from "./pos/pos-utils.js";
import React,{useCallback,useEffect,useMemo,useState} from "react";
import {BarChart3,Boxes,Package,TrendingUp,ShoppingCart,AlertTriangle,WalletCards,UsersRound,ReceiptText,CalendarDays,Clock3} from "lucide-react";
import {api,apiEnabled} from "./api-client.js";
import {subscribeDataChanged,affectsDomains,DATA_DOMAINS} from "./data-events.js";
import "./reports.css";

function rangeFor(period,fromDate,toDate){
  const now=new Date();
  if(period==='custom'){
    const from=fromDate?new Date(`${fromDate}T00:00:00`):null;
    const to=toDate?new Date(`${toDate}T23:59:59.999`):null;
    return {from:from&&!Number.isNaN(from.getTime())?from.toISOString():null,to:to&&!Number.isNaN(to.getTime())?to.toISOString():null};
  }
  if(period==='all')return {from:null,to:null};
  const start=new Date(now); start.setHours(0,0,0,0);
  if(period==='7')start.setDate(start.getDate()-6);
  else if(period==='30')start.setDate(start.getDate()-29);
  return {from:start.toISOString(),to:now.toISOString()};
}

const money=v=>Number(v||0).toLocaleString("en-US",{minimumFractionDigits:2,maximumFractionDigits:2,useGrouping:false});

function SalesChart({daily}){
  const rows=useMemo(()=> (Array.isArray(daily)?daily:[]).slice(0,14).reverse(),[daily]);
  const values=rows.map(r=>Number(r.total||0));
  const total=values.reduce((a,b)=>a+b,0);
  if(!rows.length || total<=0) return <div className="emptyReport">لا توجد مبيعات في الفترة المحددة.</div>;
  const slices=rows.map((r,i)=>({r,value:values[i]}));
  const radius=72, cx=100, cy=100, circumference=2*Math.PI*radius;
  let offset=0;
  return <div className="salesDonutLayout">
    <div className="salesDonut">
      <svg viewBox="0 0 200 200" aria-label="توزيع المبيعات">
        <circle cx={cx} cy={cy} r={radius} className="donutTrack"/>
        {slices.map(({r,value},i)=>{
          const len=circumference*(value/total);
          const dash=len;
          const gap=Math.max(circumference-dash,0);
          const current=offset;
          offset+=len;
          return <circle key={i} cx={cx} cy={cy} r={radius} className="donutSlice" strokeDasharray={`${dash} ${gap}`} strokeDashoffset={-current} transform="rotate(-90 100 100)"/>;
        })}
        <text x="100" y="94" textAnchor="middle" className="donutCenterValue">{money(total)}</text>
        <text x="100" y="112" textAnchor="middle" className="donutCenterLabel">دج إجمالي</text>
      </svg>
    </div>
    <div className="salesDonutLegend">
      {slices.slice(0,7).map(({r,value},i)=><div className="donutLegendRow" key={i}>
        <span className="donutLegendDot" style={{'--donut-index':i}}></span>
        <span>{new Date(r.sale_day).toLocaleDateString("ar-DZ",{day:"2-digit",month:"2-digit"})}</span>
        <b>{((value/total)*100).toFixed(1)}%</b>
      </div>)}
    </div>
  </div>;
}

function TopSellingDonut({topProducts}){
const rows=(Array.isArray(topProducts)?topProducts:[])
  .slice(0,5)
  .map(r=>({name:r.product_name||'منتج',value:Number(r.revenue||0)}))
  .filter(r=>r.value>0);  const total=rows.reduce((a,r)=>a+r.value,0);
  if(!rows.length||total<=0) return <div className="emptyReport">لا توجد مبيعات في الفترة المحددة.</div>;
  const radius=62,cx=90,cy=90,circ=2*Math.PI*radius;
  let offset=0;
  return <div className="topSellingDonutWrap">
    <div className="topSellingDonut">
      <svg viewBox="0 0 180 180" aria-label="نسب المنتجات الأكثر مبيعًا">
        <circle cx={cx} cy={cy} r={radius} className="topDonutTrack"/>
        {rows.map((r,i)=>{
          const len=circ*(r.value/total); const current=offset; offset+=len;
          return <circle key={i} cx={cx} cy={cy} r={radius} className={`topDonutSlice topDonutSlice-${i}`} strokeDasharray={`${len} ${circ-len}`} strokeDashoffset={-current} transform="rotate(-90 90 90)"/>;
        })}
        <text x="90" y="84" textAnchor="middle" className="topDonutValue">{money(total)}</text>
        <text x="90" y="101" textAnchor="middle" className="topDonutLabel">إجمالي الأعلى مبيعًا</text>
      </svg>
    </div>
    <div className="topSellingDonutLegend">
      {rows.map((r,i)=><div className="topDonutLegendRow" key={i}>
        <span className={`topDonutDot topDonutDot-${i}`}></span>
        <span title={r.name}>{r.name}</span>
        <b>{((r.value/total)*100).toFixed(1)}%</b>
      </div>)}
    </div>
  </div>;
}

function TopDebtorsDonut({debtors}){
  const rows=(Array.isArray(debtors)?debtors:[]).slice(0,5).map(r=>({name:r.name||'عميل',value:Math.max(Number(r.balance||0),0)})).filter(r=>r.value>0);
  const total=rows.reduce((a,r)=>a+r.value,0);
  if(!rows.length||total<=0) return <div className="emptyReport">لا توجد ديون مستحقة.</div>;
  const radius=62,cx=90,cy=90,circ=2*Math.PI*radius;
  let offset=0;
  return <div className="topDebtorsDonutWrap">
    <div className="topDebtorsDonut">
      <svg viewBox="0 0 180 180" aria-label="نسب أعلى المدينين">
        <circle cx={cx} cy={cy} r={radius} className="debtorsDonutTrack"/>
        {rows.map((r,i)=>{
          const len=circ*(r.value/total); const current=offset; offset+=len;
          return <circle key={i} cx={cx} cy={cy} r={radius} className={`debtorsDonutSlice debtorsDonutSlice-${i}`} strokeDasharray={`${len} ${circ-len}`} strokeDashoffset={-current} transform="rotate(-90 90 90)"/>;
        })}
        <text x="90" y="84" textAnchor="middle" className="debtorsDonutValue">{money(total)}</text>
        <text x="90" y="101" textAnchor="middle" className="debtorsDonutLabel">إجمالي الديون</text>
      </svg>
    </div>
    <div className="topDebtorsDonutLegend">
      {rows.map((r,i)=><div className="debtorsLegendRow" key={i}>
        <span className={`debtorsDonutDot debtorsDonutDot-${i}`}></span>
        <div><b title={r.name}>{r.name}</b><small>{dzd(r.value)}</small></div>
        <strong>{((r.value/total)*100).toFixed(1)}%</strong>
      </div>)}
    </div>
  </div>;
}

function FinancialDonut({paid,debt}){
  const paidValue=Math.max(Number(paid||0),0);
  const debtValue=Math.max(Number(debt||0),0);
  const total=paidValue+debtValue;
  if(!total) return <div className="emptyReport">لا توجد بيانات مالية حالية.</div>;
  const radius=62,cx=90,cy=90,circ=2*Math.PI*radius;
  const paidLen=circ*(paidValue/total);
  const debtLen=circ-paidLen;
  return <div className="financialDonutWrap">
    <div className="financialDonut">
      <svg viewBox="0 0 180 180" aria-label="نسبة المدفوعات وديون العملاء">
        <circle cx={cx} cy={cy} r={radius} className="financialDonutTrack"/>
        <circle cx={cx} cy={cy} r={radius} className="financialDonutDebt" strokeDasharray={`${debtLen} ${circ-debtLen}`} strokeDashoffset={0} transform="rotate(-90 90 90)"/>
        <circle cx={cx} cy={cy} r={radius} className="financialDonutPaid" strokeDasharray={`${paidLen} ${circ-paidLen}`} strokeDashoffset={-debtLen} transform="rotate(-90 90 90)"/>
        <text x="90" y="84" textAnchor="middle" className="financialDonutValue">{money(total)}</text>
        <text x="90" y="101" textAnchor="middle" className="financialDonutLabel">إجمالي الوضع المالي</text>
      </svg>
    </div>
    <div className="financialDonutLegend">
      <div className="financialLegendRow"><span className="financialLegendDot paid"></span><div><b>المدفوعات</b><small>{dzd(paidValue)}</small></div><strong>{((paidValue/total)*100).toFixed(1)}%</strong></div>
      <div className="financialLegendRow"><span className="financialLegendDot debt"></span><div><b>ديون العملاء</b><small>{dzd(debtValue)}</small></div><strong>{((debtValue/total)*100).toFixed(1)}%</strong></div>
    </div>
  </div>;
}

function ExpenseDonut({items}) {
  const colors=["#e05248","#2f7fe0","#d49a1f","#10b981","#7a63d1"];
  const rows=(Array.isArray(items)?items:[]).slice(0,5).map(x=>({name:x.category||"عام",value:Math.max(Number(x.amount||0),0)})).filter(x=>x.value>0);
  const total=rows.reduce((n,x)=>n+x.value,0);
  if(!total)return <div className="emptyReport compactMessage">لا توجد مصاريف في الفترة المحددة.</div>;
  const radius=62,circ=2*Math.PI*radius; let offset=0;
  return <div className="expenseDonutWrap">
    <svg viewBox="0 0 180 180" role="img" aria-label="توزيع المصاريف حسب النوع">
      <circle cx="90" cy="90" r={radius} fill="none" stroke="#e8edf2" strokeWidth="18"/>
      {rows.map((r,i)=>{const len=circ*r.value/total,old=offset;offset+=len;return <circle key={i} cx="90" cy="90" r={radius} fill="none" stroke={colors[i]} strokeWidth="18" strokeDasharray={`${len} ${circ-len}`} strokeDashoffset={-old} transform="rotate(-90 90 90)"/>;})}
      <text x="90" y="86" textAnchor="middle" fontSize="13" fontWeight="700" fill="#172b3a">{dzd(total)}</text>
      <text x="90" y="104" textAnchor="middle" fontSize="10" fill="#687d8d">إجمالي المصاريف</text>
    </svg>
    <div className="expenseDonutLegend">{rows.map((r,i)=><div key={i} style={{display:"flex",alignItems:"center",gap:8,margin:"7px 0",fontSize:12}}><i style={{width:9,height:9,borderRadius:"50%",background:colors[i],flex:"0 0 auto"}}/><span style={{flex:1,minWidth:0}}>{r.name}</span><b>{((r.value/total)*100).toFixed(1)}%</b></div>)}</div>
  </div>;
}

function PeriodSummaryDonut({salesTotal,topProducts}){
  const rows=Array.isArray(topProducts)?topProducts:[];
  const topRevenue=Number(rows[0]?.revenue||0);
  const safeTotal=Math.max(Number(salesTotal||0),0);
  const top=Math.min(Math.max(topRevenue,0),safeTotal);
  const rest=Math.max(safeTotal-top,0);
  const total=safeTotal;
  if(!total) return <div className="emptyReport">لا توجد مبيعات في الفترة المحددة.</div>;
  const radius=62,cx=90,cy=90,circ=2*Math.PI*radius;
  const topLen=circ*(top/total);
  const restLen=circ-topLen;
  return <div className="periodSummaryDonutWrap">
    <div className="periodSummaryDonut">
      <svg viewBox="0 0 180 180" aria-label="نسبة مبيعات الأكثر مبيعًا من إجمالي المبيعات">
        <circle cx={cx} cy={cy} r={radius} className="periodDonutTrack"/>
        <circle cx={cx} cy={cy} r={radius} className="periodDonutRest" strokeDasharray={`${restLen} ${circ-restLen}`} strokeDashoffset={0} transform="rotate(-90 90 90)"/>
        <circle cx={cx} cy={cy} r={radius} className="periodDonutTop" strokeDasharray={`${topLen} ${circ-topLen}`} strokeDashoffset={0} transform="rotate(-90 90 90)"/>
        <text x="90" y="85" textAnchor="middle" className="periodDonutValue">{money(total)}</text>
        <text x="90" y="102" textAnchor="middle" className="periodDonutLabel">إجمالي المبيعات</text>
      </svg>
    </div>
    <div className="periodSummaryLegend">
      <div className="periodLegendRow"><span className="periodLegendDot top"></span><div><b>الأكثر مبيعًا</b><small>{rows[0]?.product_name||'لا يوجد'}</small></div><strong>{total?((top/total)*100).toFixed(1):'0.0'}%</strong></div>
      <div className="periodLegendRow"><span className="periodLegendDot rest"></span><div><b>باقي المبيعات</b><small>جميع المنتجات الأخرى</small></div><strong>{total?((rest/total)*100).toFixed(1):'0.0'}%</strong></div>
    </div>
  </div>;
}

export default function ReportsView(){
  const[period,setPeriod]=useState("today");
  const[fromDate,setFromDate]=useState(""); const[toDate,setToDate]=useState("");
  const[remoteData,setRemoteData]=useState(null); const[daily,setDaily]=useState([]); const[expenseBreakdown,setExpenseBreakdown]=useState([]); const[debtors,setDebtors]=useState([]);
  const[products,setProducts]=useState([]);
const[stagnant,setStagnant]=useState([]);
const[stagnantSettings,setStagnantSettings]=useState({days:30}); const[loadError,setLoadError]=useState("");
  const remote=apiEnabled();

  const loadReports=useCallback(async()=>{
    if(!remote)return;
    const {from,to}=rangeFor(period,fromDate,toDate); const q=new URLSearchParams(); if(from)q.set('from',from); if(to)q.set('to',to); const suffix=q.toString()?`?${q.toString()}`:'';
    setLoadError("");
    const results=await Promise.allSettled([
      api(`/reports/dashboard${suffix}`),
      api(`/reports/top-products?limit=10${suffix?`&${q.toString()}`:''}`),
      api(`/reports/daily-sales${suffix}`),
      api(`/reports/expense-summary${suffix}`),
      api('/reports/debtors?limit=10'),
      api('/reports/stagnant-products?limit=20'),
      api('/products'),
      api('/settings')
    ]);
    const [d,t,ds,es,db,sp,ps,settings]=results;

    if(d.status==='fulfilled'){
      const dashboardData=d.value&&typeof d.value==='object' ? d.value : {};
      setRemoteData(prev=>({...((prev)||{}),...dashboardData}));
    } else {
      setLoadError(d.reason?.message||'تعذر تحميل ملخص التقارير.');
    }

    if(t.status==='fulfilled'){
      const topRows=Array.isArray(t.value) ? t.value : [];
      setRemoteData(prev=>({...((prev)||{}),topProducts:topRows}));
    }

    if(ds.status==='fulfilled'){
      setDaily(Array.isArray(ds.value)?ds.value:[]);
    } else {
      setDaily([]);
    }

    if(es.status==='fulfilled'){
      setExpenseBreakdown(Array.isArray(es.value)?es.value:[]);
    } else {
      setExpenseBreakdown([]);
    }

    if(db.status==='fulfilled'){
      setDebtors(Array.isArray(db.value)?db.value:[]);
    } else {
      setDebtors([]);
    }

    if(sp.status==='fulfilled'){
      setStagnant(Array.isArray(sp.value)?sp.value:[]);
    } else {
      setStagnant([]);
    }

    if(ps.status==='fulfilled'){
      const productRows=Array.isArray(ps.value)?ps.value:[];
      setProducts(productRows.map(p=>({
        id:p.id,
        name:p.name,
        stock:Number(p.current_stock||0),
        unit:p.unit||'',
        min:Number(p.minimum_stock||0),
        purchase:Number(p.purchase_price||0)
      })));
    }

    if(settings.status==='fulfilled'){
      const storeSettings=settings.value?.stagnant||{};
      setStagnantSettings({
        days:Number(storeSettings.days||30),
        minProfitPercent:Number(storeSettings.minProfitPercent??5),
        discountFirst:Number(storeSettings.discountFirst??10),
        discountSecond:Number(storeSettings.discountSecond??15),
        discountThird:Number(storeSettings.discountThird??20)
      });
    }
  },[remote,period,fromDate,toDate]);

  useEffect(()=>{loadReports(); if(!remote)return; const off=subscribeDataChanged((event)=>{if(affectsDomains(event,[DATA_DOMAINS.SALES,DATA_DOMAINS.INVENTORY,DATA_DOMAINS.CUSTOMERS,DATA_DOMAINS.EXPENSES,DATA_DOMAINS.REPORTS]))loadReports();}); return()=>off?.();},[loadReports,remote]);
  // مزامنة دورية (فترة أطول لأن التقارير تستدعي عدة استعلامات مجمّعة دفعة واحدة).
  useEffect(()=>{ if(!remote)return; const timer=setInterval(()=>{ if(document.visibilityState!=='hidden') loadReports(); },20000); return()=>clearInterval(timer); },[loadReports,remote]);

  const salesTotal=Number((remoteData?.netSales ?? remoteData?.sales?.total) || 0), grossSales=Number(remoteData?.grossSales||remoteData?.sales?.gross_total||salesTotal), returnedSales=Number(remoteData?.returnedSales||remoteData?.sales?.returned_total||0), profit=Number((remoteData?.grossProfit ?? remoteData?.profit) || 0), netProfit=Number(remoteData?.netProfit ?? (profit-Number(remoteData?.expenses||0))), count=Number(remoteData?.sales?.count||0), items=Number(remoteData?.items?.quantity||0);
  const cost=Number(remoteData?.items?.cost||0), expenses=Number(remoteData?.expenses||0), debt=Number(remoteData?.debt||0), paid=Number(remoteData?.totalPaid||0);
  const low=products.filter(p=>p.stock>0&&p.stock<=p.min), empty=products.filter(p=>p.stock<=0);
  const avg=count?salesTotal/count:0, margin=salesTotal?profit/salesTotal*100:0;
  const chartTotal=daily.reduce((s,r)=>s+Number(r.total||0),0);

  return <div className="reportsView" dir="rtl">
    <div className="reportsHeader">
      <div><h1><BarChart3/> التقرير</h1><p>{remote?"بيانات مباشرة من PostgreSQL":"ملخص المبيعات والمخزون والأداء"}</p></div>
      <div className="periodControls">
        <div className="periods">{[["today","اليوم"],["7","7 أيام"],["30","30 يوم"],["all","الكل"]].map(([v,t])=><button className={period===v?"active":""} onClick={()=>setPeriod(v)} key={v}>{t}</button>)}</div>
        <div className="customRange"><CalendarDays size={16}/><input type="date" value={fromDate} onChange={e=>{setFromDate(e.target.value);setPeriod('custom')}}/><span>إلى</span><input type="date" value={toDate} onChange={e=>{setToDate(e.target.value);setPeriod('custom')}}/></div>
      </div>
    </div>

    {loadError&&<div className="emptyReport reportError">تعذر تحميل جزء من البيانات: {loadError}</div>}

    <div className="dashboardSectionLabel">الملخص العام</div>
    <section className="reportStats compactStats dashboardKpis">
      <article><span><ShoppingCart/></span><small>صافي المبيعات</small><strong>{dzd(salesTotal)}</strong></article>
      <article><span><TrendingUp/></span><small>مجمل الربح</small><strong>{dzd(profit)}</strong></article>
      <article className="operationsItemsKpi"><span><Package/></span><small>العمليات والقطع المباعة</small><div className="operationsItemsValues"><div><strong>{count}</strong><em>عملية</em></div><i></i><div><strong>{items}</strong><em>قطعة</em></div></div></article>
    </section>

    <details className="reportAccordion">
      <summary className="dashboardSectionLabel">المبيعات والأداء</summary>
      <section className="reportsGrid dashboardSalesCircles">
      <div className="reportPanel circlePanel periodSummaryPanel"><h2>ملخص الفترة</h2><PeriodSummaryDonut salesTotal={salesTotal} topProducts={remoteData?.topProducts||[]} /></div>
      <div className="reportPanel circlePanel chartPanel"><div className="panelTitleRow"><h2>المبيعات خلال الفترة</h2><span>{dzd(chartTotal)}</span></div><SalesChart daily={daily}/></div>
      <div className="reportPanel circlePanel topSellingPanel"><div className="panelTitleRow"><h2>الأكثر مبيعًا</h2><span>أعلى 5 منتجات</span></div><TopSellingDonut topProducts={remoteData?.topProducts||[]} /></div>
      </section>
    </details>

    <details className="reportAccordion">
      <summary className="dashboardSectionLabel">الوضع المالي والمصاريف</summary>
      <section className="reportsGrid dashboardFinancialPeople">

  <div className="reportPanel financialPanel">
    <h2><WalletCards/> المدفوعات والديون</h2>
    <FinancialDonut paid={paid} debt={debt} />
  </div>

  <div className="reportPanel topDebtorsPanel">
    <h2>أعلى المدينين</h2>
    <TopDebtorsDonut debtors={debtors}/>
  </div>

  <div className="reportPanel">
    <h2>المصاريف حسب النوع</h2>
    <ExpenseDonut items={expenseBreakdown}/>
  </div>

</section>
    </details>

    <details className="reportAccordion">
      <summary className="dashboardSectionLabel">المخزون وتنبيهاته</summary>
      <section className="reportsGrid dashboardInventoryOverview">
    <section className="stagnantPanel reportPanel">
      <div className="stagnantHeader">
  <div>
    <h2>
      <AlertTriangle /> سلع لم تُبع منذ {stagnantSettings.days} يومًا
    </h2>
    <p>
      اقتراحات تلقائية لتصريف المخزون الراكد مع الحفاظ على حد أدنى من الربح.
    </p>
  </div>
  <span className="stagnantCount">{stagnant.length} سلعة</span>
</div>
      {stagnant.length ? <div className="stagnantList">{stagnant.slice(0,8).map(p=>{
        const days=Number(p.days_since_sale||0), pct=Number(p.suggested_discount_percent||0), price=Number(p.sale_price||0), suggested=Number(p.suggested_sale_price||0);
        return <article className="stagnantItem" key={p.id}>
          <div className="stagnantProductIcon"><Package size={21}/></div>
          <div className="stagnantProductInfo"><strong title={p.name}>{p.name}</strong><small><Clock3 size={13}/> آخر بيع منذ {days} يوم · الكمية {Number(p.current_stock||0)} {p.unit||''}</small></div>
          <div className="stagnantPrices"><span>{dzd(price)}</span><b>{dzd(suggested)}</b><em>-{pct}%</em></div>
          <button type="button" className="stagnantApply" onClick={async()=>{if(!window.confirm(`تطبيق سعر ${dzd(suggested)} على «${p.name}»؟`))return; try{await api(`/products/${p.id}/suggested-price`,{method:'POST',body:JSON.stringify({suggestedSalePrice:suggested,reason:`تصريف مخزون راكد: ${days} يوم دون بيع`})}); setStagnant(prev=>prev.filter(x=>x.id!==p.id));}catch(e){alert(e?.message||'تعذر تطبيق التخفيض.');}}}>تطبيق التخفيض</button>
        </article>;
      })}</div> : <div className="stagnantEmpty"><TrendingUp size={22}/><div><strong>ممتاز، لا توجد سلع راكدة</strong><span>لا توجد سلع نشطة ذات مخزون لم تُبع خلال آخر {stagnantSettings.days} يومًا.</span></div></div>}
      {stagnant.length>8&&<div className="stagnantMore">يوجد {stagnant.length-8} سلع أخرى تحتاج إلى مراجعة.</div>}
    </section>
<div className="reportPanel"><h2>تنبيهات المخزون</h2><div className="stockAlert"><AlertTriangle/><div><strong>منخفضة المخزون</strong><span>{low.length} سلع</span></div></div><div className="stockAlert empty"><Boxes/><div><strong>نافدة</strong><span>{empty.length} سلع</span></div></div><div className="reportTable compact">{[...low,...empty].slice(0,5).map(p=><div key={p.id}><strong>{p.name}</strong><b>{p.stock} {p.unit}</b></div>)}</div></div>
      </section>
    </details>
  </div>;
}
