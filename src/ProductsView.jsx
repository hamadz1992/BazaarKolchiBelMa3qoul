import { dzd } from "./pos/pos-utils.js";
import React, { memo, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Boxes, Edit3, FileSpreadsheet, Plus, Ruler, ScanBarcode, Search, Tags, Trash2, X, Star } from "lucide-react";
import "./products.css";
import { api, apiEnabled } from "./api-client.js";
import { normalizeBarcodeInput, matchesBarcodeOrText } from "./barcode-utils.js";
import { handleBarcodeInput } from "./barcode-scanner.js";
import Pagination from "./Pagination.jsx";
import { subscribeDataChanged, affectsDomains, DATA_DOMAINS, emitDataChanged } from "./data-events.js";

const emptyProduct = { name: "", barcode: "", category: "", unit: "قطعة", purchase: "", price: "", stock: "", min: "" };

const ProductSearch = memo(function ProductSearch({ onSearch }) {
  const [value, setValue] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => onSearch(value), 180);
    return () => clearTimeout(timer);
  }, [value, onSearch]);
  return <div className="searchBox" style={{flex:"1 1 180px",minWidth:180}}><Search size={18}/><input style={{width:"100%",minWidth:0}} value={value} onChange={e => setValue(handleBarcodeInput(e.target.value))} placeholder="ابحث باسم السلعة أو الباركود..." /></div>;
});



// قارئات الباركود التي تعمل كلوحة مفاتيح قد ترسل صف الأرقام كرموز
// عند استعمال تخطيط لوحة AZERTY (مثل: &é"'( -è_çà). نحولها إلى أرقام.
const productErrorMessage = (err, fallback = "تعذر تنفيذ العملية على السلعة") => {
  const message = String(err?.message || "");
  if (/products_barcode_key|duplicate key value.*barcode|duplicate.*barcode/i.test(message)) {
    return "الباركود موجود مسبقًا. يرجى إدخال باركود مختلف.";
  }
  if (/unique constraint|duplicate key value/i.test(message)) {
    return "هذه البيانات موجودة مسبقًا ولا يمكن تكرارها.";
  }
  if (/not-null|violates not-null/i.test(message)) return "يوجد حقل مطلوب لم يتم إدخاله.";
  if (/foreign key|violates foreign key/i.test(message)) return "لا يمكن تنفيذ العملية لأن البيانات المرتبطة غير صحيحة.";
  if (/timeout|timed out|انتهت مهلة/i.test(message)) return "انتهت مهلة الاتصال بالخادم. حاول مرة أخرى.";
  return message && !/^HTTP \d+$/i.test(message) ? message : fallback;
};

export default function ProductsView({ autoOpen = false }) {
  const [products, setProducts] = useState([]);
  const [categories, setCategories] = useState([]);
  const [units, setUnits] = useState([]);
  const [query, setQuery] = useState("");
  const [modal, setModal] = useState(autoOpen ? "add" : null);
  const [form, setForm] = useState(autoOpen ? { ...emptyProduct, barcode: "" } : emptyProduct);
  const [barcodeList, setBarcodeList] = useState([]);
  const [barcodeEntry, setBarcodeEntry] = useState("");
  const [loading, setLoading] = useState(false);
  const [page, setPage] = useState(1);
  const pageSize = 10;
  const [favorites, setFavorites] = useState([]);
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [selectedIds, setSelectedIds] = useState([]);
  const [deleteConfirm, setDeleteConfirm] = useState(null);
  const refreshSequenceRef = useRef(0);
  const remote = apiEnabled();

  const refreshFavorites = async () => {
    if (!remote) { setProducts([]); return; }
    try {
      const rows = await api("/favorites");
      setFavorites((rows || []).map(x => String(x.id)));
    } catch {}
  };

  const refresh = async () => {
    if (!remote) return;
    const requestId = ++refreshSequenceRef.current;
    setLoading(true);
    try {
      const rows = await api(`/products${query.trim() ? `?search=${encodeURIComponent(query.trim())}` : ""}`);
      if (requestId !== refreshSequenceRef.current) return;
      setProducts(rows.map(p => ({ id:p.id, name:p.name, barcode:p.barcode||"", barcodes:Array.isArray(p.barcodes) ? p.barcodes.map(String) : (p.barcode ? [String(p.barcode)] : []), category:p.category||"", categoryId:p.category_id, unit:p.unit||"", unitId:p.unit_id, purchase:Number(p.purchase_price||0), price:Number(p.sale_price||0), stock:Number(p.current_stock||0), min:Number(p.minimum_stock||0) })));
      await refreshFavorites();
    } catch {} finally { if (requestId === refreshSequenceRef.current) setLoading(false); }
  };
  useEffect(()=>{
    setPage(1);
    const timer = setTimeout(() => refresh(), 250);
    return () => clearTimeout(timer);
  },[query, favoritesOnly]);
  // Keep cross-device polling, but never refresh while the search field/modal is being used.
  useEffect(()=>{
    const unsub = subscribeDataChanged(e=>{ if (affectsDomains(e,[DATA_DOMAINS.PRODUCTS, DATA_DOMAINS.INVENTORY])) refresh(); });
    const timer = setInterval(()=>{
      if (document.visibilityState === "hidden") return;
      if (modal) return;
      refresh();
    }, 15000);
    return ()=>{ unsub?.(); clearInterval(timer); };
  },[query, favoritesOnly, modal]);
  const isFavorite = product => favorites.includes(String(product.id));
  const toggleFavorite = async product => {
    if (!remote) return;
    try {
      await api("/favorites/toggle", {
        method: "POST",
        body: JSON.stringify({ productId: product.id }),
      });
      await refreshFavorites();
    } catch {}
  };

const filtered = useMemo(() => {
  const baseRows = products.filter(p =>
    matchesBarcodeOrText(
      query,
      [p.name, p.category],
      [p.barcode, ...(p.barcodes || [])]
    )
  );

  return favoritesOnly ? baseRows.filter(p => isFavorite(p)) : baseRows;
}, [products, query, favorites, favoritesOnly]);
  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const pageRows = filtered.slice((page - 1) * pageSize, page * pageSize);
  const toggleSelected = id => {
    const key = String(id);
    setSelectedIds(current => current.includes(key) ? current.filter(x => x !== key) : [...current, key]);
  };
  const toggleSelectPage = () => {
    const ids = pageRows.map(p => String(p.id));
    setSelectedIds(current => ids.every(id => current.includes(id))
      ? current.filter(id => !ids.includes(id))
      : [...new Set([...current, ...ids])]);
  };

  // تحميل التصنيفات والوحدات من قاعدة البيانات عند فتح نافذة السلعة
  useEffect(() => {
    if (!modal || !remote) return;
    let cancelled = false;
    Promise.all([api("/catalog/categories"), api("/catalog/units")]).then(([cats, uns]) => {
      if (!cancelled) { setCategories(Array.isArray(cats) ? cats : []); setUnits(Array.isArray(uns) ? uns : []); }
    }).catch(() => { if (!cancelled) { setCategories([]); setUnits([]); } });
    return () => { cancelled = true; };
  }, [modal, remote]);
  const openAdd = () => { setForm({ ...emptyProduct, category: "", unit: "" }); setBarcodeList([]); setBarcodeEntry(""); setModal("add"); };
  const openEdit = product => { setForm({ ...product, category: product.categoryId ? String(product.categoryId) : (categories.find(c=>c.name===product.category)?.id ? String(categories.find(c=>c.name===product.category).id) : ""), unit: product.unitId ? String(product.unitId) : (units.find(u=>u.name===product.unit)?.id ? String(units.find(u=>u.name===product.unit).id) : "") }); setBarcodeList(Array.isArray(product.barcodes) && product.barcodes.length ? product.barcodes.map(String) : (product.barcode ? [String(product.barcode)] : [])); setBarcodeEntry(""); setModal(product.id); };
  const save = async e => {
    e.preventDefault();
    if (!form.name.trim() || !form.price) return;
    const selectedCategory = categories.find(c => String(c.id) === String(form.category));
    const selectedUnit = units.find(u => String(u.id) === String(form.unit));
    const payload = { name:form.name.trim(), barcode:barcodeList[0]||form.barcode||null, barcodes:barcodeList.map(String), categoryId:selectedCategory?.id ?? null, unitId:selectedUnit?.id ?? null, category:selectedCategory?.name || null, unit:selectedUnit?.name || null, purchasePrice:Number(form.purchase)||0, salePrice:Number(form.price)||0, stock:Number(form.stock)||0, minimumStock:Number(form.min)||0, ...(modal === "add" ? { active:true } : {}) };
    try {
     if (modal === "add") {
  await api("/products", {
    method: "POST",
    body: JSON.stringify(payload)
  });
} else {
  await api(`/products/${encodeURIComponent(modal)}`, {
    method: "PUT",
    body: JSON.stringify(payload)
  });
}

setModal(null);

// تحديث قائمة المنتجات مباشرة بعد نجاح الحفظ
await refresh();

emitDataChanged(
  [DATA_DOMAINS.PRODUCTS, DATA_DOMAINS.INVENTORY],
  { source: "products-save" }
);
    } catch (err) { window.alert(productErrorMessage(err, "تعذر حفظ السلعة.")); }
  };
  const requestRemove = id => setDeleteConfirm({ type: "single", ids: [String(id)] });
  const requestRemoveSelected = () => {
    if (selectedIds.length) setDeleteConfirm({ type: "bulk", ids: [...selectedIds] });
  };
  const confirmRemove = async () => {
    const ids = deleteConfirm?.ids || [];
    setDeleteConfirm(null);
    const failed = [];
    let deleted = 0;
    for (const id of ids) {
      try { await api(`/products/${encodeURIComponent(id)}`, { method: "DELETE" }); deleted++; }
      catch { failed.push(id); }
    }
    const deletedIds = ids.filter(id => !failed.includes(id));
    if (deletedIds.length) {
      setProducts(current => current.filter(product => !deletedIds.includes(String(product.id))));
      setSelectedIds(current => current.filter(selectedId => !deletedIds.includes(String(selectedId))));
      emitDataChanged([DATA_DOMAINS.PRODUCTS, DATA_DOMAINS.INVENTORY], {source: ids.length > 1 ? "products-bulk-delete" : "products-delete"});
    }
    if (failed.length) window.alert(`تعذر حذف ${failed.length} سلعة. بقيت محددة للمحاولة مجدداً.`);
  };


  return <div className="productsView" dir="rtl">
    <div className="productsControlsRow" style={{display:"flex",alignItems:"center",gap:8,flexWrap:"nowrap",width:"100%",overflowX:"auto",whiteSpace:"nowrap",boxSizing:"border-box"}}>
      <div className="catalogQuickMenu" style={{position:"relative",flex:"0 0 auto"}}>
        <button type="button" className="quickAction" style={{flex:"0 0 auto"}} onClick={e=>{const menu=e.currentTarget.nextElementSibling;menu.hidden=!menu.hidden;}} aria-haspopup="true" aria-expanded="false"><Tags size={16}/> إدارة التصنيفات والوحدات</button>
        <div className="catalogQuickMenuItems" hidden style={{position:"absolute",top:"calc(100% + 6px)",right:0,zIndex:20,minWidth:190,padding:6,background:"#fff",border:"1px solid #dfe4ec",borderRadius:10,boxShadow:"0 8px 24px #14203420"}}>
          <button type="button" className="quickAction" style={{display:"flex",width:"100%",justifyContent:"flex-start",border:0}} onClick={()=>window.dispatchEvent(new CustomEvent("app:navigate",{detail:{key:"categories"}}))}><Tags size={16}/> التصنيفات</button>
          <button type="button" className="quickAction" style={{display:"flex",width:"100%",justifyContent:"flex-start",border:0}} onClick={()=>window.dispatchEvent(new CustomEvent("app:navigate",{detail:{key:"units"}}))}><Ruler size={16}/> الوحدات</button>
        </div>
      </div>
      <button className="quickAction" style={{flex:"0 0 auto"}} onClick={()=>window.dispatchEvent(new CustomEvent("app:navigate",{detail:{key:"barcode"}}))}><ScanBarcode size={16}/> الباركود</button>
      <button className="quickAction" style={{flex:"0 0 auto"}} onClick={()=>window.dispatchEvent(new CustomEvent("app:navigate",{detail:{key:"excel-import"}}))}><FileSpreadsheet size={16}/> Excel</button>
      <button className="primaryAction" style={{flex:"0 0 auto"}} onClick={openAdd}><Plus size={18}/> إضافة سلعة</button>
      <ProductSearch onSearch={setQuery}/><button
        type="button"
        className={favoritesOnly ? "quickAction favoritesFilter active" : "quickAction favoritesFilter"} style={{flex:"0 0 auto",display:"inline-flex",alignItems:"center",justifyContent:"center",gap:6,minHeight:42,padding:"0 14px",borderRadius:10,whiteSpace:"nowrap",boxSizing:"border-box"}}
        onClick={() => setFavoritesOnly(v => !v)}
        disabled={!remote}
        title={remote ? "عرض السلع المفضلة فقط" : "المفضلة تتطلب الاتصال بقاعدة البيانات"}
      >
        <Star size={16} fill={favoritesOnly ? "currentColor" : "none"} /> المفضلة
      </button>
      <button type="button" className={selectedIds.length ? "bulkDeleteBtn bulkDeleteBtnActive" : "bulkDeleteBtn"} style={{flex:"0 0 auto",display:"inline-flex",alignItems:"center",justifyContent:"center",gap:6,height:42,minHeight:42,padding:"0 14px",borderRadius:10,whiteSpace:"nowrap",boxSizing:"border-box",lineHeight:1,background:selectedIds.length ? "#dc2626" : "#f5f6f8",border:`1px solid ${selectedIds.length ? "#dc2626" : "#dce2ea"}`,color:selectedIds.length ? "#fff" : "#536174",fontWeight:600,transition:"background .18s,color .18s,border-color .18s"}} onClick={requestRemoveSelected} disabled={selectedIds.length === 0}><Trash2 size={15}/> حذف المحدد ({selectedIds.length})</button>
</div>
    <section className="productsPanel"><div className="productsTableWrap"><table className="productsTable"><thead><tr><th><input type="checkbox" checked={pageRows.length > 0 && pageRows.every(p => selectedIds.includes(String(p.id)))} onChange={toggleSelectPage} aria-label="تحديد سلع الصفحة" /></th><th>السلعة</th><th>الباركود</th><th>التصنيف</th><th>الوحدة</th><th>سعر الشراء</th><th>سعر البيع</th><th>المخزون</th><th>إجراءات</th></tr></thead><tbody>{pageRows.map(p=><tr key={p.id}><td><input type="checkbox" checked={selectedIds.includes(String(p.id))} onChange={()=>toggleSelected(p.id)} aria-label="تحديد السلعة" /></td><td><div className="productName"><span className="productIcon"><Boxes size={18}/></span><strong>{p.name}</strong></div></td><td>{p.barcode||"—"}</td><td>{p.category||"—"}</td><td>{p.unit||"—"}</td><td>{dzd(p.purchase)}</td><td className="salePrice">{dzd(p.price)}</td><td><span className={Number(p.stock)<=Number(p.min)?"stockLow":"stockOk"}>{p.stock}</span></td><td>
          <div className="rowActions">
            <button
              className={isFavorite(p) ? "favoriteRow active" : "favoriteRow"}
              onClick={()=>toggleFavorite(p)}
              title={isFavorite(p) ? "إزالة من المفضلة" : "إضافة إلى المفضلة"}
              disabled={!remote}
            >
              <Star size={16} fill={isFavorite(p) ? "currentColor" : "none"} />
            </button>
            <button onClick={()=>openEdit(p)} title="تعديل"><Edit3 size={16}/></button>
            <button onClick={()=>requestRemove(p.id)} title="حذف"><Trash2 size={16}/></button>
          </div>
        </td></tr>)}</tbody></table>{!filtered.length&&<div className="emptyProducts">لا توجد سلع مطابقة للبحث.</div>}{filtered.length>0&&<Pagination page={page} totalPages={totalPages} totalItems={filtered.length} onChange={setPage} pageSize={pageSize}/>}</div></section>
    {deleteConfirm && <div className="modalBackdrop" onMouseDown={() => setDeleteConfirm(null)}>
      <div className="productModal deleteConfirmModal" role="dialog" aria-modal="true" aria-labelledby="deleteConfirmTitle" onMouseDown={e => e.stopPropagation()}>
        <div className="modalHead"><h2 id="deleteConfirmTitle">تأكيد الحذف</h2><button type="button" onClick={() => setDeleteConfirm(null)} aria-label="إغلاق"><X size={20}/></button></div>
        <p>{deleteConfirm.ids.length === 1 ? "هل تريد حذف هذه السلعة؟" : `هل تريد حذف ${deleteConfirm.ids.length} سلعة محددة؟`}</p>
        <div className="modalActions"><button type="button" className="cancelBtn" onClick={() => setDeleteConfirm(null)}>إلغاء</button><button type="button" className="primaryAction" onClick={confirmRemove}>تأكيد الحذف</button></div>
      </div>
    </div>}
    {modal&&createPortal(<div className="modalBackdrop" onMouseDown={()=>setModal(null)}><form className="productModal productModalSplit" onSubmit={save} onMouseDown={e=>e.stopPropagation()}>
      <div className="modalHead"><h2>{modal==="add"?"إضافة سلعة":"تعديل السلعة"}</h2><button type="button" onClick={()=>setModal(null)} aria-label="إغلاق"><X size={20}/></button></div>
      <div className="productModalColumns">
        <section className="barcodeSection" aria-label="الباركود">
          <h3>الباركود</h3>
<div className="barcodeEntryWrap"><ScanBarcode size={18}/><input autoFocus value={barcodeEntry} onChange={e=>setBarcodeEntry(normalizeBarcodeInput(e.target.value))} onKeyDown={e=>{if(e.key==="Enter"){e.preventDefault();const code=normalizeBarcodeInput(barcodeEntry).trim();if(code&&!barcodeList.includes(code)){setBarcodeList(prev=>[...prev,code]);setBarcodeEntry("");}}}} placeholder="أدخل الباركود  " dir="ltr" inputMode="numeric"/></div>
          <div className="barcodeListCard">{barcodeList.length ? barcodeList.map((code,index)=><div className="barcodeListRow" key={`${code}-${index}`}><button type="button" onClick={()=>setBarcodeList(prev=>prev.filter((_,i)=>i!==index))} aria-label="حذف الباركود"><X size={16}/></button><span dir="ltr">{code}</span></div>) : <div className="barcodeEmpty">امسح الباركود أو أدخله في الحقل أعلاه</div>}</div>
        </section>
        <section className="productDataSection">
          <h3>بيانات السلعة</h3>
          <div className="productDataGrid"><label>اسم السلعة<input required type="text" value={form.name??""} onChange={e=>setForm({...form,name:e.target.value})}/></label><label>التصنيف<select value={form.category??""} onChange={e=>setForm({...form,category:e.target.value})}><option value="">اختر التصنيف</option>{categories.map(c=><option key={c.id} value={String(c.id)}>{c.name}</option>)}</select></label><label>الوحدة<select value={form.unit??""} onChange={e=>setForm({...form,unit:e.target.value})}><option value="">اختر الوحدة</option>{units.map(u=><option key={u.id} value={String(u.id)}>{u.name}</option>)}</select></label>{[["purchase","سعر الشراء","number"],["price","سعر البيع","number"],["stock","الكمية الحالية","number"],["min","الحد الأدنى للمخزون","number"]].map(([key,label,type])=><label key={key}>{label}<input required={key==="price"} type={type} value={form[key]??""} onChange={e=>setForm({...form,[key]:e.target.value})}/></label>)}</div>
        </section>
      </div>
      <div className="modalActions"><button type="button" className="cancelBtn" onClick={()=>setModal(null)}>إلغاء</button><button className="primaryAction" type="submit">حفظ السلعة</button></div>
    </form></div> , document.body)}  </div>;
}
