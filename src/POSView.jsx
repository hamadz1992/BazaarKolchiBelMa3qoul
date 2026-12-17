import { dzd } from "./pos/pos-utils.js";
import React, { useLayoutEffect, useMemo, useRef, useState, useEffect } from "react";
import { createPortal } from "react-dom";
import { CheckCircle2, XCircle, AlertTriangle, Bell, Minus, Plus, Search, ShoppingCart, Trash2, X, UserRound, UserPlus, Printer, Barcode, Clock, Banknote, ChevronDown, ArrowLeft, ArrowRight, Edit3, Package, Save, Star, FileText, LogOut } from "lucide-react";
import { api, apiEnabled } from "./api-client.js";
import "./pos.css";
import "./pos-extra.css";
import "./products.css";

import { money, normalizeBarcode, emptyBarcodeEdit, formatInvoiceNumber, normalizeInvoiceForDisplay } from "./pos/pos-utils.js";
import { handleBarcodeInput } from "./barcode-scanner.js";
import { useBarcodeFocus } from "./pos/hooks/useBarcodeFocus.js";
import BarcodeModal from "./pos/components/BarcodeModal.jsx";
import { printInvoice } from "./pos/pos-print.js";
import { RotateCcw } from "lucide-react";
import successSound from "./sounds/success.wav";
import errorSound from "./sounds/error.wav";
import warningSound from "./sounds/warning.wav";
import InvoiceReceiptPreview from "./pos/components/InvoiceReceiptPreview.jsx";

export default function POSView() {
  const remote = apiEnabled();
  const [layoutEditMode, setLayoutEditMode] = useState(false);
  const [layoutRevision, setLayoutRevision] = useState(0);
  const [products, setProducts] = useState([]);
  const [carts, setCarts] = useState(() => Array.from({ length: 5 }, () => []));
  const [activeCart, setActiveCart] = useState(0);
  const [query, setQuery] = useState("");
  const [message, setMessage] = useState("");
  const [notification, setNotification] = useState(null);
  const notificationTimerRef = useRef(null);
  const [customers, setCustomers] = useState([]);
  const createCartMeta = () => ({
    customer: "زبون",
    customerId: null,
    discountValue: 0,
    paidValue: 0,
    paidEdited: false,
    editingInvoice: null
  });
  const [cartMeta, setCartMeta] = useState(() => Array.from({ length: 5 }, createCartMeta));
  const activeCartMeta = cartMeta[activeCart] || createCartMeta();
  const updateActiveCartMeta = patch => setCartMeta(current => current.map((meta, index) =>
    index === activeCart
      ? { ...meta, ...(typeof patch === "function" ? patch(meta) : patch) }
      : meta
  ));
  const customer = activeCartMeta.customer;
  const customerId = activeCartMeta.customerId;
  const setCustomer = value => updateActiveCartMeta({ customer: value });
  const setCustomerId = value => updateActiveCartMeta({ customerId: value });
  const [customerModalOpen, setCustomerModalOpen] = useState(false);
  const [newCustomerName, setNewCustomerName] = useState("");
  const [customerSearch, setCustomerSearch] = useState("");
  const [amountModalOpen, setAmountModalOpen] = useState(false);
  const [directAmountValue, setDirectAmountValue] = useState("");
  const [quantityModalOpen, setQuantityModalOpen] = useState(false);
  const [directQuantityValue, setDirectQuantityValue] = useState("");
  const discountValue = activeCartMeta.discountValue;
  const paidValue = activeCartMeta.paidValue;
  const paidEdited = activeCartMeta.paidEdited;
  const editingInvoice = activeCartMeta.editingInvoice;
  const setDiscountValue = value => updateActiveCartMeta({ discountValue: value });
  const setPaidValue = value => updateActiveCartMeta({ paidValue: value });
  const setPaidEdited = value => updateActiveCartMeta({ paidEdited: value });
  const setEditingInvoice = value => updateActiveCartMeta({ editingInvoice: value });
  const [customerDebts, setCustomerDebts] = useState([]);
  // One ticker copy must be wider than the visible bar, otherwise a gap appears at the loop point.
  // The copy is repeated until it holds enough items for the measured width (150px is a safe lower bound per item).
  const debtTickerViewportRef = useRef(null);
  const debtTickerTrackRef = useRef(null);
  const [debtTickerWidth, setDebtTickerWidth] = useState(0);
  useLayoutEffect(() => {
    const el = debtTickerViewportRef.current;
    if (!el) return undefined;
    const update = () => setDebtTickerWidth(el.clientWidth);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const debtTickerCopy = useMemo(() => {
    if (customerDebts.length === 0) return [];
    const needed = Math.max(8, Math.ceil((debtTickerWidth || 1600) / 150) + 1);
    const repeat = Math.ceil(needed / customerDebts.length);
    return Array.from({ length: repeat }, () => customerDebts).flat();
  }, [customerDebts, debtTickerWidth]);
  // Constant speed (about 70px per second): the loop length follows the rendered copy width.
  useLayoutEffect(() => {
    const track = debtTickerTrackRef.current;
    if (!track) return;
    const copyWidth = track.scrollWidth / 2;
    const seconds = Math.min(120, Math.max(20, copyWidth / 70));
    track.style.setProperty("--ticker-duration", seconds + "s");
  }, [debtTickerCopy]);
  const [customerDebtLoading, setCustomerDebtLoading] = useState(false);
  const [debtModalOpen, setDebtModalOpen] = useState(false);
  const [debtPaymentCustomer, setDebtPaymentCustomer] = useState(null);
  const [debtPaymentValue, setDebtPaymentValue] = useState("");
  const [favorites, setFavorites] = useState([]);
  const [lastSale, setLastSale] = useState(null);
  const [addProductOpen, setAddProductOpen] = useState(false);
  const [savingProduct, setSavingProduct] = useState(false);
  const [productCategories, setProductCategories] = useState([]);
  const [productUnits, setProductUnits] = useState([]);
  const [newProductBarcodes, setNewProductBarcodes] = useState([]);
  const [newProductBarcodeEntry, setNewProductBarcodeEntry] = useState("");

const [newProduct, setNewProduct] = useState({
  name: "",
  barcode: "",
  category: "",
  unit: "",
  purchasePrice: "",
  salePrice: "",
  stock: "0",
  minimumStock: "0",
});
  const [printingInvoice, setPrintingInvoice] = useState(false);
  const [completingSale, setCompletingSale] = useState(false);
  const [todayInvoicesOpen, setTodayInvoicesOpen] = useState(false);
  const [returnModalOpen, setReturnModalOpen] = useState(false);
const [returnableProducts, setReturnableProducts] = useState([]);
const [returnProductsLoading, setReturnProductsLoading] = useState(false);
const [selectedReturnProduct, setSelectedReturnProduct] = useState(null);
const [returnQuantity, setReturnQuantity] = useState("1");
const [returnSubmitting, setReturnSubmitting] = useState(false);
  const [todayInvoices, setTodayInvoices] = useState([]);
  const [pendingCancelInvoice, setPendingCancelInvoice] = useState(null);
  const [clearCartConfirmOpen, setClearCartConfirmOpen] = useState(false);
  const [todayInvoiceSearch, setTodayInvoiceSearch] = useState("");
  const [todayInvoicesLoading, setTodayInvoicesLoading] = useState(false);
  const [todayInvoicePrintingId, setTodayInvoicePrintingId] = useState(null);
  const [todayInvoicePrintError, setTodayInvoicePrintError] = useState("");
  const [printError, setPrintError] = useState("");
  const [invoiceDetailsSale, setInvoiceDetailsSale] = useState(null);
  const [invoicePrintSettings, setInvoicePrintSettings] = useState({});
  const [invoiceStoreSettings, setInvoiceStoreSettings] = useState({});
  const [selectedIndex, setSelectedIndex] = useState(-1);
  const [barcodeModalOpen, setBarcodeModalOpen] = useState(false);
  const [barcodeValue, setBarcodeValue] = useState("");
  const [barcodeProduct, setBarcodeProduct] = useState(null);
  const [barcodeEditMode, setBarcodeEditMode] = useState(false);
  const [barcodeEditForm, setBarcodeEditForm] = useState(emptyBarcodeEdit);
  const barcodeInputRef = useRef(null);
  const [liveClock, setLiveClock] = useState(new Date());
  const lastSoundAtRef = useRef(0);
  const barcodeModalInputRef = useRef(null);
  useEffect(() => {
  if (!barcodeModalOpen) return;

  const timer = setTimeout(() => {
    barcodeModalInputRef.current?.focus();
  }, 150);

  return () => clearTimeout(timer);
}, [barcodeModalOpen]);
  const cartTableRef = useRef(null);
  const posRootRef = useRef(null);
  const cart = carts[activeCart] || [];
  useEffect(() => {
    if (cart.length <= 5 || selectedIndex < 0) return;

    requestAnimationFrame(() => {
      const table = cartTableRef.current;
      const rows = table ? table.querySelectorAll(".posCartRow") : null;
      const row = rows?.[selectedIndex];
      if (!table || !row) return;

      const tableRect = table.getBoundingClientRect();
      const rowRect = row.getBoundingClientRect();
      const header = table.querySelector(".posCartHead");
      const headerHeight = header?.getBoundingClientRect().height || 44;

      // Keep the selected row visible with the smallest possible movement.
      const topLimit = tableRect.top + headerHeight;
      const bottomLimit = tableRect.bottom;

      if (rowRect.bottom > bottomLimit) {
        table.scrollTop += rowRect.bottom - bottomLimit;
      } else if (rowRect.top < topLimit) {
        table.scrollTop -= topLimit - rowRect.top;
      }
    });
  }, [selectedIndex, activeCart, cart.length]);

  const notify = (text, explicitType = null) => {
    const value = String(text || "").trim();
    if (!value) {
      setMessage("");
      setNotification(null);
      return;
    }
    let type = explicitType;
    if (!type) {
      if (/جاري|تحديث|تجهيز|تحميل|مزامن/.test(value)) type = "info";
      else if (/تم|✓|بنجاح|نجاح|استعادة|البيع|إتمام البيع/.test(value)) type = "success";
      else if (/غير موجود|غير متوفر|نافد|خطأ|تعذر|فشل|مطلوب|غير متصل|غير متاحة|غير متاحة|أكبر من المخزون|فارغة|لا توجد/.test(value)) type = "error";
      else if (/منخفض|تحذير|تنبيه|دين|تأكيد/.test(value)) type = "warning";
      else type = "info";
    }
    setMessage(value);
    setNotification({ text: value, type, id: Date.now() });
    if (notificationTimerRef.current) clearTimeout(notificationTimerRef.current);
    if (!/جاري|تحميل|تحديث|تجهيز|مزامن/.test(value)) {
      notificationTimerRef.current = setTimeout(() => setNotification(null), type === "error" ? 5500 : 3200);
    }
  };

  useEffect(() => () => {
    if (notificationTimerRef.current) clearTimeout(notificationTimerRef.current);
  }, []);

  useEffect(() => {
    if (!remote) { notify('قاعدة البيانات PostgreSQL/API غير متصلة. البيانات التشغيلية لا تُحفظ محليًا.'); return; }
    let cancelled = false;
    let catalogRequestInFlight = false;
    const loadCatalog = async () => {
      // لا نسمح بتداخل طلبات المزامنة الدورية حتى لا تستبدل استجابة أقدم بيانات أحدث.
      if (cancelled || catalogRequestInFlight) return;
      catalogRequestInFlight = true;
      try {
        const [ps, cs, favs] = await Promise.all([api('/products'), api('/customers'), api('/favorites')]);
        if (cancelled) return;
        setProducts(ps.map(p => ({ id:p.id, name:p.name, barcode:p.barcode||"", barcodes:Array.isArray(p.barcodes)?p.barcodes.map(String):[String(p.barcode||"")], category:p.category||"", unit:p.unit||"", purchase:Number(p.purchase_price||0), price:Number(p.sale_price||0), stock:Number(p.current_stock||0), min:Number(p.minimum_stock||0) })));
        setCustomers(cs);
        setFavorites(favs.map(p => String(p.id)));
      } catch (err) {
        if (!cancelled) notify(err?.message || 'تعذر تحميل بيانات نقطة البيع');
      } finally {
        catalogRequestInFlight = false;
      }
    };
    loadCatalog();
    // مزامنة دورية للأسعار/المخزون/الزبائن (مثلاً بعد تعديل من تطبيق الهاتف) دون
    // لمس الفاتورة الحالية التي يجهّزها الكاشير.
    const syncTimer = setInterval(() => { if (document.visibilityState !== 'hidden') loadCatalog(); }, 5000);
    return () => { cancelled = true; clearInterval(syncTimer); };
  }, [remote]);

  useEffect(() => {
    const timer = setInterval(() => setLiveClock(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);

  const setCart = updater => setCarts(cs => cs.map((c, i) => i === activeCart ? (typeof updater === "function" ? updater(c) : updater) : c));
  useEffect(() => {
    if (!addProductOpen || !remote) return;
    let cancelled = false;
    Promise.all([api("/catalog/categories"), api("/catalog/units")])
      .then(([categories, units]) => {
        if (!cancelled) {
          setProductCategories(Array.isArray(categories) ? categories : []);
          setProductUnits(Array.isArray(units) ? units : []);
        }
      })
      .catch(() => {
        if (!cancelled) { setProductCategories([]); setProductUnits([]); }
      });
    return () => { cancelled = true; };
  }, [addProductOpen, remote]);

  const openReturnModal = async () => {
  if (!remote) {
    notify("الاتصال بالخادم مطلوب لتنفيذ المرتجع.", "error");
    return;
  }

  setReturnModalOpen(true);
  setReturnProductsLoading(true);
  setReturnableProducts([]);
  setSelectedReturnProduct(null);

  try {
    const products = await api("/returns/eligible-products");
    setReturnableProducts(Array.isArray(products) ? products : []);
  } catch (err) {
    notify(err?.message || "تعذر تحميل المنتجات القابلة للإرجاع.", "error");
  } finally {
    setReturnProductsLoading(false);
  }
};

const submitProductReturn = async () => {
  const quantity = Number(returnQuantity);
  const maxQuantity = Number(selectedReturnProduct?.remaining_quantity || 0);

  if (!selectedReturnProduct) {
    notify("اختر المنتج المراد إرجاعه.", "error");
    return;
  }

  if (!Number.isInteger(quantity) || quantity <= 0 || quantity > maxQuantity) {
    notify(`الكمية يجب أن تكون بين 1 و ${maxQuantity}.`, "error");
    return;
  }

  setReturnSubmitting(true);

  try {
    await api("/returns/product", {
      method: "POST",
      body: JSON.stringify({
        productId: selectedReturnProduct.product_id,
        quantity,
        reason: "مرتجع من نقطة البيع"
      })
    });

    notify("تم تسجيل المرتجع بنجاح.");

    setSelectedReturnProduct(null);
    setReturnQuantity("1");

    const products = await api("/returns/eligible-products");
    setReturnableProducts(Array.isArray(products) ? products : []);
  } catch (err) {
    notify(err?.message || "تعذر تنفيذ المرتجع.", "error");
  } finally {
    setReturnSubmitting(false);
  }
};

  const openPOSAddProduct = () => {
    setNewProduct({ name: "", barcode: "", category: "", unit: "", purchasePrice: "", salePrice: "", stock: "0", minimumStock: "0" });
    setNewProductBarcodes([]);
    setNewProductBarcodeEntry("");
    setAddProductOpen(true);
  };

  const saveNewProduct = async e => {
  e.preventDefault();

  const name = String(newProduct.name || "").trim();

  if (!name) {
    notify("أدخل اسم المنتج.");
    return;
  }

  if (!remote) {
    notify("الاتصال بالخادم مطلوب لحفظ المنتج.");
    return;
  }

  const purchasePrice = Number(newProduct.purchasePrice || 0);
  const salePrice = Number(newProduct.salePrice || 0);
  const stock = Number(newProduct.stock || 0);
  const minimumStock = Number(newProduct.minimumStock || 0);

  if (
    ![purchasePrice, salePrice, stock, minimumStock].every(Number.isFinite) ||
    purchasePrice < 0 ||
    salePrice < 0 ||
    stock < 0 ||
    minimumStock < 0
  ) {
    notify("تحقق من الأسعار وكميات المخزون.");
    return;
  }

  try {
    setSavingProduct(true);

    const created = await api("/products", {
      method: "POST",
      body: JSON.stringify({
        name,
        barcode: newProductBarcodes[0] || String(newProduct.barcode || "").trim() || undefined,
        barcodes: newProductBarcodes.map(String),
        categoryId: productCategories.find(c => String(c.id) === String(newProduct.category))?.id ?? null,
        unitId: productUnits.find(u => String(u.id) === String(newProduct.unit))?.id ?? null,
        category: productCategories.find(c => String(c.id) === String(newProduct.category))?.name || undefined,
        unit: productUnits.find(u => String(u.id) === String(newProduct.unit))?.name || undefined,
        purchasePrice,
        salePrice,
        stock,
        minimumStock,
        active: true,
      }),
    });

    const product = {
      id: created.id,
      name: created.name,
      barcode: created.barcode || newProductBarcodes[0] || "",
      barcodes: Array.isArray(created.barcodes) ? created.barcodes.map(String) : newProductBarcodes,
      category: created.category || productCategories.find(c => String(c.id) === String(newProduct.category))?.name || "",
      unit: created.unit || productUnits.find(u => String(u.id) === String(newProduct.unit))?.name || "",
      purchase: Number(created.purchase_price ?? purchasePrice),
      price: Number(created.sale_price ?? salePrice),
      stock: Number(created.current_stock ?? stock),
      min: Number(created.minimum_stock ?? minimumStock),
    };

    setProducts(current => {
      const exists = current.some(
        p => String(p.id) === String(product.id)
      );

      if (exists) {
        return current.map(p =>
          String(p.id) === String(product.id) ? product : p
        );
      }

      return [...current, product];
    });

    setNewProduct({
      name: "",
      barcode: "",
      category: "",
      unit: "",
      purchasePrice: "",
      salePrice: "",
      stock: "0",
      minimumStock: "0",
    });

    setNewProductBarcodes([]);
    setNewProductBarcodeEntry("");
    setAddProductOpen(false);
    notify(`تمت إضافة المنتج: ${product.name}`);
  } catch (err) {
    notify(err?.message || "تعذر حفظ المنتج.");
  } finally {
    setSavingProduct(false);
  }
};
  const filtered = useMemo(() => {
    const raw = query.trim();
    if (!raw) return [];
    const q = raw.toLowerCase();
    // البحث النصي يبقى كما هو، لكن باركود القارئ يُطبّع داخليًا
    // حتى تعمل رموز AZERTY/العربية/الفارسية مثل الأرقام الصحيحة.
    const qDigits = normalizeBarcode(raw);
    return products.filter(p => {
      const allBarcodes = Array.isArray(p.barcodes) ? p.barcodes : [p.barcode];
      if (`${p.name} ${p.barcode} ${allBarcodes.join(" ")} ${p.category}`.toLowerCase().includes(q)) return true;

      if (qDigits) {
        if (allBarcodes.some(code => { const digits = normalizeBarcode(code); return digits && digits.includes(qDigits); })) return true;
      }

      return false;
    });
  }, [products, query]);
  const total = cart.reduce((s, i) => s + Number(i.price) * i.quantity, 0);
  const discount = Math.max(0, Math.min(Number(discountValue) || 0, total));
  const netTotal = Math.max(0, total - discount);
  const paid = Math.max(0, Number(paidValue) || 0);
  const changeAmount = Math.max(0, paid - netTotal);
  const debtAmount = Math.max(0, netTotal - paid);

  // النقدي الافتراضي: عند بدء فاتورة جديدة يكون المدفوع مساويًا للصافي،
  // مع السماح للمستخدم بتغييره يدويًا إلى دفع جزئي أو صفر.
  useEffect(() => {
    if (!cart.length || paidEdited) return;
    setPaidValue(netTotal);
  }, [activeCart, cart.length, netTotal, paidEdited]);
  const isFavorite = p => favorites.includes(String(p.id));
  const toggleFavorite = async p => {
    if (!remote) { notify('الاتصال بـ PostgreSQL/API مطلوب لإدارة المفضلة.'); return; }
    try { await api('/favorites/toggle',{method:'POST',body:JSON.stringify({productId:p.id})}); const rows=await api('/favorites'); setFavorites(rows.map(x=>String(x.id))); }
    catch(err){notify(err?.message||'تعذر تعديل المفضلة');}
  };
  const favoriteProducts = useMemo(() => products.filter(p => favorites.includes(String(p.id))), [products, favorites]);
  const openDebtModal = async () => {
    await loadCustomerDebts();
    setDebtPaymentCustomer(null);
    setDebtPaymentValue("");
    setDebtModalOpen(true);
  };

  const payCustomerDebt = async e => {
    e?.preventDefault?.();
    if (!debtPaymentCustomer?.id) return;
    const amount = Number(String(debtPaymentValue || "").replace(/,/g, "."));
    if (!Number.isFinite(amount) || amount <= 0) { notify("أدخل مبلغًا صحيحًا"); return; }
    if (amount > Number(debtPaymentCustomer.balance || 0)) { notify("المبلغ أكبر من دين العميل", "error"); return; }
    if (!remote) { notify("الاتصال بـ PostgreSQL/API مطلوب لتسجيل الدفعة."); return; }
    try {
      await api(`/customers/${debtPaymentCustomer.id}/payments`, { method: "POST", body: JSON.stringify({ amount, note: "دفعة من نقطة البيع" }) });
      notify(`تم تسجيل دفعة ${dzd(amount)} للعميل ${debtPaymentCustomer.name}`, "success");
      setDebtModalOpen(false);
      setDebtPaymentCustomer(null);
      setDebtPaymentValue("");
      await loadCustomerDebts();
      focusBarcode();
    } catch (err) { notify(err?.message || "تعذر تسجيل دفعة الدين", "error"); }
  };

  const loadCustomerDebts = async () => {
    setCustomerDebtLoading(true);
    try {
      if (!remote) { setCustomerDebts([]); return; }
      const data = await api('/customers/debts');
      setCustomerDebts(Array.isArray(data) ? data : []);
    } catch { setCustomerDebts([]); }
    finally { setCustomerDebtLoading(false); }
  };

  useEffect(() => { loadCustomerDebts(); }, [remote]);

  // تحديث ديون العملاء فور العودة إلى نافذة POS بعد تسجيل دفعة من شاشة أخرى.
  // لا نعتمد على إضافة منتج أو أي تغيير آخر في السلة لإظهار الرصيد الجديد.
  useEffect(() => {
    if (!remote) return;

    const refreshOnResume = () => {
      if (document.visibilityState !== "hidden") {
        loadCustomerDebts().catch(() => {});
      }
    };

    window.addEventListener("focus", refreshOnResume);
    document.addEventListener("visibilitychange", refreshOnResume);

    return () => {
      window.removeEventListener("focus", refreshOnResume);
      document.removeEventListener("visibilitychange", refreshOnResume);
    };
  }, [remote]);
  const playPOSSound = type => {
    try {
      const nowMs = Date.now();
      const minGap = type === "new" || type === "repeat" ? 70 : 0;
      if (minGap && nowMs - lastSoundAtRef.current < minGap) return;
      lastSoundAtRef.current = nowMs;

      const soundMap = {
        success: successSound,
        new: successSound,
        repeat: successSound,
        error: errorSound,
        warning: warningSound
      };
      const src = soundMap[type];
      if (!src) return;

      const audio = new Audio(src);
      audio.preload = "auto";
      audio.volume = 1;
      const result = audio.play();

      if (result && typeof result.catch === "function") {
        result.catch(() => {
          if (type !== "error") return;
          try {
            const AudioContextClass = window.AudioContext || window.webkitAudioContext;
            if (!AudioContextClass) return;

            const ctx = new AudioContextClass();
            const oscillator = ctx.createOscillator();
            const gain = ctx.createGain();
            oscillator.type = "square";
            oscillator.frequency.value = 880;
            gain.gain.setValueAtTime(0.0001, ctx.currentTime);
            gain.gain.exponentialRampToValueAtTime(0.22, ctx.currentTime + 0.015);
            gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.22);
            oscillator.connect(gain);
            gain.connect(ctx.destination);
            oscillator.onended = () => ctx.close().catch(() => {});
            oscillator.start();
            oscillator.stop(ctx.currentTime + 0.23);
          } catch (err) {
            console.warn("تعذر تشغيل صوت الخطأ:", err);
          }
        });
      }
    } catch (err) {
      console.warn("تعذر تشغيل صوت نقطة البيع:", err);
    }
  };
  useEffect(() => { setSelectedIndex(cart.length ? Math.min(selectedIndex, cart.length - 1) : -1); }, [activeCart, cart.length]);
  const focusBarcode = useBarcodeFocus(barcodeInputRef);

  const openBarcodeModal = () => {
    setBarcodeModalOpen(true);
    setBarcodeValue("");
    setBarcodeProduct(null);
    setBarcodeEditMode(false);
    setBarcodeEditForm(emptyBarcodeEdit);
    requestAnimationFrame(() => barcodeModalInputRef.current?.focus());
  };

  const closeBarcodeModal = () => {
    setBarcodeModalOpen(false);
    setBarcodeValue("");
    setBarcodeProduct(null);
    setBarcodeEditMode(false);
    setBarcodeEditForm(emptyBarcodeEdit);
    focusBarcode();
  };
const lookupBarcode = value => {
  const code = normalizeBarcode(value);

  if (!code) {
    setBarcodeProduct(null);
    return null;
  }

  const found =
    products.find(p => (Array.isArray(p.barcodes) ? p.barcodes : [p.barcode]).some(b => normalizeBarcode(b) === code)) || null;

  setBarcodeProduct(found);
  setBarcodeEditMode(false);

  if (!found) {
    playPOSSound("error");
    notify("الباركود غير متوفر", "error");
  } else {
    notify("");
  }

  return found;
};

  const handleBarcodeModalChange = e => {
    const value = handleBarcodeInput(e.target.value);
    setBarcodeValue(value);
    const code = normalizeBarcode(value);
    if (!code) {
      setBarcodeProduct(null);
      setBarcodeEditMode(false);
      return;
    }
    const found = products.find(p => (Array.isArray(p.barcodes) ? p.barcodes : [p.barcode]).some(b => normalizeBarcode(b) === code)) || null;
    // لا نترك بيانات نتيجة سابقة ظاهرة عندما لا يطابق الإدخال الحالي أي باركود.
    setBarcodeProduct(found);
    setBarcodeEditMode(false);
    if (found) notify("");
  };

  const handleBarcodeModalKeyDown = e => {
    if (e.key === "Enter") {
      e.preventDefault();
      lookupBarcode(barcodeValue);
    } else if (e.key === "Escape") {
      e.preventDefault();
      closeBarcodeModal();
    }
  };

  const openBarcodeEdit = () => {
    if (!barcodeProduct) return;
    setBarcodeEditForm({
      name: barcodeProduct.name ?? "",
      barcode: barcodeProduct.barcode ?? "",
      category: barcodeProduct.category ?? "",
      unit: barcodeProduct.unit ?? "قطعة",
      purchase: barcodeProduct.purchase ?? "",
      price: barcodeProduct.price ?? "",
      stock: barcodeProduct.stock ?? "",
      min: barcodeProduct.min ?? ""
    });
    setBarcodeEditMode(true);
  };

  const saveBarcodeEdit = async e => {
    e.preventDefault();
    if (!remote) { notify('الاتصال بـ PostgreSQL/API مطلوب لتعديل السلع.'); return; }
    if (!barcodeProduct || !String(barcodeEditForm.name).trim() || barcodeEditForm.price === '') return;
    const stockText = String(barcodeEditForm.stock ?? '').trim();
    const stockValue = Number(stockText);
    if (!stockText || !Number.isFinite(stockValue) || stockValue < 0) {
      notify('أدخل كمية مخزون صحيحة وغير سالبة.', 'error');
      return;
    }
    try {
      const nextBarcode=String(barcodeEditForm.barcode||'').trim()||null;
      const existingBarcodes=Array.isArray(barcodeProduct.barcodes)
        ? barcodeProduct.barcodes.map(String)
        : [String(barcodeProduct.barcode||'')].filter(Boolean);
      const extraBarcodes=existingBarcodes.filter(code =>
        normalizeBarcode(code)!==normalizeBarcode(barcodeProduct.barcode) &&
        normalizeBarcode(code)!==normalizeBarcode(nextBarcode)
      );
      const updated=await api(`/products/${barcodeProduct.id}`,{method:'PUT',body:JSON.stringify({
        name:String(barcodeEditForm.name).trim(),
        barcode:nextBarcode,
        barcodes:extraBarcodes,
        category:String(barcodeEditForm.category||'').trim(),
        unit:String(barcodeEditForm.unit||'').trim(),
        purchasePrice:Number(barcodeEditForm.purchase)||0,
        salePrice:Number(barcodeEditForm.price)||0,
        stock:Number(barcodeEditForm.stock),
        minimumStock:Number(barcodeEditForm.min)||0
      })});
      const p={id:updated.id,name:updated.name,barcode:updated.barcode||'',barcodes:Array.isArray(updated.barcodes)?updated.barcodes.map(String):[String(updated.barcode||'')],category:updated.category||'',unit:updated.unit||'',purchase:Number(updated.purchase_price||0),price:Number(updated.sale_price||0),stock:Number(updated.current_stock||0),min:Number(updated.minimum_stock||0)};
      setProducts(v=>v.map(x=>x.id===p.id?p:x));setBarcodeProduct(p);setBarcodeValue(p.barcode);setBarcodeEditMode(false);notify('تم تعديل السلعة بنجاح');
    } catch(err){notify(err?.message||'تعذر تعديل السلعة');}
  };

  const openQuantityInput = () => {
    setDirectQuantityValue("");
    setQuantityModalOpen(true);
  };

  const addQuantityToSelectedProduct = e => {
    e?.preventDefault?.();

    const quantity = Math.floor(Number(String(directQuantityValue || "").replace(/[^0-9]/g, "")));

    if (!Number.isFinite(quantity) || quantity <= 0) {
      notify("أدخل كمية صحيحة");
return;
    }

    // الاختصار * يعمل على السلعة المحددة داخل السلة، وليس على نتائج البحث.
    // إذا لم يوجد تحديد، نستخدم آخر منتج حقيقي في السلة.
    const selectedCartItem = selectedIndex >= 0 ? cart[selectedIndex] : null;
    const fallbackIndex = [...cart].map((item, index) => ({ item, index }))
      .reverse()
      .find(({ item }) => !item.isDirectAmount)?.index;
    const targetIndex = selectedCartItem && !selectedCartItem.isDirectAmount
      ? selectedIndex
      : fallbackIndex;
    const target = targetIndex === undefined ? null : cart[targetIndex];

    if (!target || target.isDirectAmount) {
      notify("حدد سلعة من السلة أولًا ثم اضغط *");
return;
    }

    const stock = Number(target.max ?? 0);
    const currentQty = Number(target.quantity || 0);
    const available = Math.max(0, stock - currentQty);

    if (quantity > available) {
      notify(`الكمية الإضافية أكبر من المخزون المتوفر (${available})`);
return;
    }
setCart(c => c.map((item, index) =>
  index === targetIndex
    ? { ...item, quantity: quantity }
    : item
));
    setSelectedIndex(targetIndex);
    setQuantityModalOpen(false);
    setDirectQuantityValue("");
    notify(`تمت إضافة ${quantity} إلى ${target.name}`);
setTimeout(() => focusBarcode(), 0);
  };

  const openDirectAmount = () => {
    setDirectAmountValue("");
    setAmountModalOpen(true);
  };

  const addDirectAmount = e => {
    e?.preventDefault?.();
    const normalized = String(directAmountValue || "").replace(/,/g, ".").replace(/[^0-9.]/g, "");
    const amount = Number(normalized);
    if (!Number.isFinite(amount) || amount <= 0) {
      notify("أدخل مبلغًا صحيحًا");
return;
    }
    const item = {
      id: `direct-amount-${Date.now()}`,
      name: "سلعة",
      barcode: "",
      itemType: "direct_amount",
      price: amount,
      quantity: 1,
      max: Infinity,
      isDirectAmount: true
    };
    setCart(c => [...c, item]);
    setAmountModalOpen(false);
    setDirectAmountValue("");
    notify(`تمت إضافة مبلغ ${dzd(amount)} إلى السلة`);
setTimeout(() => focusBarcode(), 0);
  };

  const add = p => {
    if (Number(p.stock) <= 0) {
      notify("المنتج غير متوفر في المخزون");
setQuery("");
      focusBarcode();
      return false;
    }

    const alreadyInCart = cart.find(i => i.id === p.id);

    if (alreadyInCart && alreadyInCart.quantity >= Number(p.stock)) {
      notify("لا توجد كمية إضافية متوفرة من هذا المنتج");
setQuery("");
      focusBarcode();
      return false;
    }

    notify("");
    setCart(c => {
      const f = c.find(i => i.id === p.id);
      if (f) {
        return c.map(i => i.id === p.id ? { ...i, quantity: i.quantity + 1 } : i);
      }
      return [...c, {
        id: p.id,
        name: p.name,
        barcode: p.barcode,
        price: p.price,
        quantity: 1,
        max: Number(p.stock)
      }];
    });
setQuery("");
    setSelectedIndex(c => {
      const idx = cart.findIndex(i => i.id === p.id);
      return idx >= 0 ? idx : cart.length;
    });
    focusBarcode();
    return true;
  };

  const changeQty = (id, d) => setCart(c => c.map(i => i.id === id ? { ...i, quantity: Math.max(1, Math.min(i.max, i.quantity + d)) } : i));

  const setQty = (id, value) => setCart(c => c.map(i => {
    if (i.id !== id) return i;
    const n = Number(value);
    if (!Number.isFinite(n) || n < 1) return { ...i, quantity: 1 };
    return { ...i, quantity: Math.min(i.max, Math.floor(n)) };
  }));

  const remove = id => {
    setCart(c => c.filter(i => i.id !== id));
};

  const switchCart = index => {
    if (index < 0 || index >= carts.length) return;
    setActiveCart(index);
    setSelectedIndex(-1);
    focusBarcode();
  };

  const startNewCart = () => {
    const idx = carts.findIndex((c, i) => i !== activeCart && c.length === 0);
    if (idx >= 0) switchCart(idx);
    else notify("جميع السلات الخمس مستخدمة");
  };

  const handleBarcodeChange = e => setQuery(handleBarcodeInput(e.target.value));

  const handleBarcodeKeyDown = e => {
    if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      const code = normalizeBarcode(query);
      if (!code) {
        requestAnimationFrame(() => barcodeInputRef.current?.focus());
        return;
      }
      const exact = products.find(p => (Array.isArray(p.barcodes) ? p.barcodes : [p.barcode]).some(b => normalizeBarcode(b) === code));
      if (exact) { add(exact); return; }
      // Never treat an unknown scanner code as a text search and add the first result.
      // A numeric scanner input (6+ digits) must match a product barcode exactly.
      if (/^\d{6,}$/.test(code)) {
        setQuery("");
        playPOSSound("error");
        notify("الباركود غير معروف", "error");
        requestAnimationFrame(() => {
          barcodeInputRef.current?.focus();
          barcodeInputRef.current?.select?.();
        });
        return;
      }
      const first = filtered[0];
      if (first) { add(first); return; }
      setQuery("");
      playPOSSound("error");
      requestAnimationFrame(() => {
        barcodeInputRef.current?.focus();
        barcodeInputRef.current?.select?.();
      });
      setTimeout(() => barcodeInputRef.current?.focus(), 40);
    }
  };

  useEffect(() => {
    const onKey = e => {
      if (barcodeModalOpen) return;

      const isInput = ["INPUT", "TEXTAREA", "SELECT"].includes(e.target?.tagName);
      const isBarcodeInput = e.target === barcodeInputRef.current;

      const isPlusShortcut =
        e.key === "+" ||
        e.code === "NumpadAdd" ||
        e.keyCode === 107 ||
        e.which === 107 ||
        ((e.code === "Equal" || e.key === "=" || e.keyCode === 187 || e.which === 187) && e.shiftKey);

      const isMultiplyShortcut =
        e.key === "*" ||
        e.code === "NumpadMultiply" ||
        e.keyCode === 106 ||
        e.which === 106 ||
        ((e.code === "Digit8" || e.key === "8" || e.keyCode === 56 || e.which === 56) && e.shiftKey);

      // في نقطة البيع، حقل البحث/الباركود هو الحقل الرئيسي، لذلك يجب أن
      // تعمل + و * منه أيضًا. أما بقية حقول الإدخال فتظل طبيعية.
      if (isPlusShortcut && (!isInput || isBarcodeInput)) {
        e.preventDefault();
        e.stopPropagation();
        openDirectAmount();
        return;
      }

      if (isMultiplyShortcut && (!isInput || isBarcodeInput)) {
        e.preventDefault();
        e.stopPropagation();
        openQuantityInput();
        return;
      }
if (e.key === "ArrowLeft") {
  e.preventDefault();
  switchCart(activeCart >= carts.length - 1 ? 0 : activeCart + 1);
  return;
}

if (e.key === "ArrowRight") {
  e.preventDefault();
  switchCart(activeCart <= 0 ? carts.length - 1 : activeCart - 1);
  return;
}
if (e.key === "F3") {
  e.preventDefault();
  e.stopPropagation();
  complete();
  return;
}

if (e.key === "F4") {
  e.preventDefault();
  e.stopPropagation();

  if (lastSale) handlePrint();
  else notify("لا توجد فاتورة لطباعتها بعد");

  return;
}
      // لا نتدخل في بقية حقول الإدخال.
        if (isInput) return;

      if (e.key === "Escape") {
        if (amountModalOpen) {
          e.preventDefault();
          setAmountModalOpen(false);
          setDirectAmountValue("");
          return;
        }
        if (quantityModalOpen) {
          e.preventDefault();
          setQuantityModalOpen(false);
          setDirectQuantityValue("");
          return;
        }
      }
        if (e.key === "F6") {
        e.preventDefault();
        openCustomerSelector();
        return;
      }
if (e.key === "F7") {
  e.preventDefault();
  setTodayInvoiceSearch("");
  setTodayInvoicesOpen(true);
  loadTodayInvoices();
  return;
}
if (e.key === "F8") {
  e.preventDefault();
  openBarcodeModal();
  return;
}

      if (e.key === "F9") {
        e.preventDefault();
        setTodayInvoiceSearch(""); setTodayInvoicesOpen(true); loadTodayInvoices();
        return;
      }
      if (e.key === "F2") {
        e.preventDefault();

        if (!cart.length) {
          notify("السلة فارغة");
          return;
        }

        setClearCartConfirmOpen(true);
        return;
      }

      if (e.key === "ArrowLeft") {
        e.preventDefault();
        switchCart(activeCart >= carts.length - 1 ? 0 : activeCart + 1);
        return;
      }
      if (e.key === "ArrowRight") {
        e.preventDefault();
        switchCart(activeCart <= 0 ? carts.length - 1 : activeCart - 1);
        return;
      }

      if (e.key === "ArrowDown" && cart.length) {
        e.preventDefault();
        setSelectedIndex(i => Math.min(cart.length - 1, i < 0 ? 0 : i + 1));
        return;
      }

      if (e.key === "ArrowUp" && cart.length) {
        e.preventDefault();
        setSelectedIndex(i => Math.max(0, i < 0 ? cart.length - 1 : i - 1));
        return;
      }

      if (e.key === "Delete") {
        if (selectedIndex < 0 || !cart.length || isInput) return;
        e.preventDefault();
        remove(cart[selectedIndex].id);
        setSelectedIndex(i => Math.max(-1, Math.min(i, cart.length - 2)));
        return;
      }

      if (isInput) return;

      if (e.key === "Escape") {
        e.preventDefault();
        focusBarcode();
      }
    };

    // capture=true حتى لا يمنع onKeyDown الموجود في شريط البحث الاختصار.
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [
    cart,
    carts.length,
    activeCart,
    selectedIndex,
    barcodeModalOpen,
    lastSale,
    amountModalOpen,
    quantityModalOpen
  ]);

  const complete = async (customerOverride = customer, customerIdOverride = customerId) => {
    if (completingSale) return;
    if (!cart.length) { notify("السلة فارغة — أضف منتجًا أولًا"); focusBarcode(); return; }
    if (!remote) { notify("الاتصال بـ PostgreSQL/API مطلوب لإتمام البيع."); return; }
    try {
      setCompletingSale(true);
      notify('جاري إتمام البيع...');
      const selectedCustomer = customers.find(c => String(c.id) === String(customerIdOverride)) || null;
      const payload={customerId:selectedCustomer?.id || null,customerName:selectedCustomer?.name || 'زبون',items:cart.map(i=>({id:i.id,productId:i.isDirectAmount?null:i.id,name:i.name,price:Number(i.price||0),quantity:Number(i.quantity||1),itemType:i.isDirectAmount?'direct_amount':'product',isDirectAmount:!!i.isDirectAmount})),paymentMethod:'cash',discount,paid};
      const saved=editingInvoice
        ? await api(`/sales/${editingInvoice.id}`,{method:'PATCH',body:JSON.stringify(payload)})
        : await api('/sales',{method:'POST',body:JSON.stringify(payload)});
      const sale={id:saved.id,invoice:saved.invoice_number,createdAt:saved.created_at??new Date().toISOString(),customer:saved.customer_name??customerOverride??'زبون',customerId:saved.customer_id??customerIdOverride??null,customerIsDefault:Boolean(saved.customer_is_default ?? ((saved.customer_name??customerOverride??'زبون')==='زبون'||(saved.customer_name??customerOverride??'زبون')==='زبون نقدي')),customerPreviousDebt:Number(saved.customer_previous_debt??0),customerInvoiceDebt:Number(saved.customer_invoice_debt??Math.max(0,Number(saved.total??total)-Number(saved.paid??0))),customerDebtPaidFromOverpayment:Number(saved.customer_debt_paid_from_overpayment??0),customerTotalDebt:Number(saved.customer_total_debt??0),paymentMethod:saved.payment_method??'cash',subtotal:Number(saved.subtotal??total),discount:Number(saved.discount??0),total:Number(saved.total??total),paid:Number(saved.paid??0),change:Number(saved.change_amount??0),items:(saved.items||cart.map(i=>({id:i.id,name:i.name,barcode:i.barcode,price:i.price,quantity:i.quantity,isDirectAmount:!!i.isDirectAmount}))).map(i=>({id:i.product_id||i.id,name:i.name,barcode:i.barcode,price:Number(i.price??i.unit_price??0),quantity:Number(i.quantity??1),isDirectAmount:i.item_type==='direct_amount'||i.isDirectAmount})),status:'مكتملة'};
      // إظهار الفاتورة فورًا بمجرد نجاح تسجيل البيع، دون انتظار أي طلبات خلفية
      // (تحديث قائمة المنتجات، الإشعارات...) حتى لا يؤدي بطء أو تعطل أحدها
      // إلى بقاء الفاتورة بلا ظهور دون أي رسالة خطأ.
      setCart([]);
      updateActiveCartMeta({
        customer: "زبون",
        customerId: null,
        discountValue: 0,
        paidValue: 0,
        paidEdited: false,
        editingInvoice: null
      });
      notify(`✓ تم تسجيل البيع بنجاح — ${sale.invoice}`, "success");
playPOSSound("success");setPrintError('');setLastSale(sale);setEditingInvoice(null);setSelectedIndex(-1);focusBarcode();
      try {
        const cfg = await api('/settings');
      } catch (e) { console.error('autoPrint settings fetch failed', e); }
      try {
        const ps=await api('/products');
        setProducts(ps.map(p=>({id:p.id,name:p.name,barcode:p.barcode||'',category:p.category||'',unit:p.unit||'',purchase:Number(p.purchase_price||0),price:Number(p.sale_price||0),stock:Number(p.current_stock||0),min:Number(p.minimum_stock||0)})));
        await loadCustomerDebts();
        emitDataChanged([DATA_DOMAINS.SALES,DATA_DOMAINS.CASH,DATA_DOMAINS.INVENTORY,DATA_DOMAINS.CUSTOMERS,DATA_DOMAINS.REPORTS], {source:'sale-completed'});
        const inventoryEventAt=Date.now();
        try{localStorage.setItem('bazaar:cash-updated',String(inventoryEventAt));localStorage.setItem('bazaar:inventory-updated',String(inventoryEventAt));}catch{}
        window.dispatchEvent(new Event('bazaar:cash-updated'));window.dispatchEvent(new Event('bazaar:inventory-updated'));
        try{window.desktopAPI?.notifyCashUpdated?.();window.desktopAPI?.notifyInventoryUpdated?.();window.desktopAPI?.notifyReportsUpdated?.();try{window.__reportsBroadcastChannel ??= ('BroadcastChannel' in window ? new BroadcastChannel('bazaar-reports-updates') : null);window.__reportsBroadcastChannel?.postMessage({type:'reports-updated',at:inventoryEventAt});}catch{}}catch{}
        try{window.__cashBroadcastChannel ??= ('BroadcastChannel' in window ? new BroadcastChannel('bazaar-cash-updates') : null);window.__cashBroadcastChannel?.postMessage({type:'cash-updated',at:inventoryEventAt});}catch{}
        try{window.__inventoryBroadcastChannel ??= ('BroadcastChannel' in window ? new BroadcastChannel('bazaar-inventory-updates') : null);window.__inventoryBroadcastChannel?.postMessage({type:'inventory-updated',at:inventoryEventAt});}catch{}
        try{window.opener?.postMessage({type:'bazaar-cash-updated',at:inventoryEventAt}, window.location.origin);window.opener?.postMessage({type:'bazaar-inventory-updated',at:inventoryEventAt}, window.location.origin);}catch{}
      } catch (e) {
        console.error('post-sale background refresh failed', e);
      }
    } catch(err){notify(err?.message||'تعذر تسجيل العملية');focusBarcode();}
    finally { setCompletingSale(false); }
  };

  const handlePrint = async () => {
    if (!lastSale || printingInvoice) return;
    setPrintingInvoice(true); setPrintError("");
    try {
      await printInvoice(lastSale);
} catch (e) {
setPrintError(e?.message || "تعذرت طباعة الفاتورة");
    } finally {
      setPrintingInvoice(false);
    }
  };

  const handleTopPrint = () => {
    if (!lastSale) { notify("لا توجد فاتورة لطباعتها بعد"); return; }
    handlePrint();
  };

// تحويل رموز AZERTY والأرقام العربية/الفارسية قبل البحث في فواتير اليوم.
const normalizeTodayInvoiceSearch = value => normalizeBarcode(value);

const getTodayInvoices = () => todayInvoices.filter(sale => {
  const q = normalizeTodayInvoiceSearch(todayInvoiceSearch).trim().toLowerCase();
  if (!q) return true;

  const blob = `${sale.invoice_number || sale.invoice || ''} ${sale.customer_name || sale.customer || ''} ${(sale.items || []).map(i => i.barcode || '').join(' ')}`.toLowerCase();

  if (blob.includes(q)) return true;

  const qDigits = normalizeBarcode(q);

  if (qDigits) {
    const barcodeDigits = normalizeBarcode(
      (sale.items || []).map(i => i.barcode || '').join(' ')
    );

    const invoiceDigits = normalizeBarcode(
      sale.invoice_number || sale.invoice || ''
    );

    if (barcodeDigits.includes(qDigits) || invoiceDigits.includes(qDigits)) {
      return true;
    }
  }

  return false;
});
  const loadTodayInvoices = async () => {
    if (!remote) { notify('الاتصال بـ PostgreSQL/API مطلوب لعرض فواتير اليوم.'); return; }
    setTodayInvoicesLoading(true);
    try {
      const now = new Date();
      const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString();
      const end = new Date(now.getFullYear(), now.getMonth(), now.getDate()+1).toISOString();
      const searchValue = normalizeTodayInvoiceSearch(todayInvoiceSearch);
      const rows = await api(`/sales?from=${encodeURIComponent(start)}&to=${encodeURIComponent(end)}&search=${encodeURIComponent(searchValue)}`);
      setTodayInvoices(rows);
    } catch (e) { notify(e?.message || 'تعذر تحميل فواتير اليوم'); }
    finally { setTodayInvoicesLoading(false); }
  };
  const loadSaleForTodayAction = async sale => {
    if (!remote || !sale?.id) return normalizeInvoiceForDisplay(sale);
    try {
      const search = sale.invoice_number || sale.invoice || String(sale.id);
      const rows = await api(`/sales?limit=500&search=${encodeURIComponent(search)}`);
      const fresh = (rows || []).find(x => String(x.id) === String(sale.id));
      return normalizeInvoiceForDisplay(fresh || sale);
    } catch {
      return normalizeInvoiceForDisplay(sale);
    }
  };

  const loadInvoiceSettings = async () => {
    try {
      const cfg = await api('/settings');
      return {
        print: cfg?.print || {},
        store: cfg?.store || {}
      };
    } catch {
      return { print: {}, store: {} };
    }
  };

  const openInvoiceView = async sale => {
    setPrintError("");
    setTodayInvoicePrintError("");
    // أظهر الوصل فورًا ثم حدّثه ببيانات الفاتورة الكاملة دون تعطيل النافذة.
    setInvoiceDetailsSale(normalizeInvoiceForDisplay(sale));
    if (!remote) return;

    const [freshSale, settings] = await Promise.all([
      loadSaleForTodayAction(sale),
      loadInvoiceSettings()
    ]);
    setInvoiceDetailsSale(freshSale);
    setInvoicePrintSettings(settings.print);
    setInvoiceStoreSettings(settings.store);
  };
   const editTodayInvoice = sale => {
    if (!remote) { notify('الاتصال بـ PostgreSQL/API مطلوب لتعديل الفاتورة.'); return; }
    const byId = new Map(products.map(p => [String(p.id), p]));
    const invoiceCart = (sale.items || []).map(item => {
      if (item.item_type === 'direct_amount') return { id:`direct-${item.id}`, name:'سلعة', price:Number(item.price||item.unit_price||0), quantity:Number(item.quantity||1), isDirectAmount:true };
      const p = byId.get(String(item.product_id));
      if (!p) return null;
      return { id:p.id, name:p.name, barcode:p.barcode, price:p.price, quantity:Number(item.quantity||1), max:Number(p.stock||0)+Number(item.quantity||0) };
    }).filter(Boolean);
    setCart(invoiceCart);
    setCustomer(sale.customer_name || sale.customer || 'زبون');setCustomerId(sale.customer_id || null);
    setDiscountValue(Number(sale.discount||0));
    setPaidValue(Number(sale.paid||0));
    setPaidEdited(true);
    setEditingInvoice({id:sale.id,invoice:sale.invoice_number||sale.invoice});
    setTodayInvoicesOpen(false);
    setLastSale(null);
    setSelectedIndex(-1);
    notify(`جاري تعديل الفاتورة ${sale.invoice_number||sale.invoice}`);
    focusBarcode();
  };

  useEffect(() => {
    const editId = new URLSearchParams(window.location.search).get("edit");
    if (!remote || !editId) return;
    let cancelled = false;
    (async () => {
      try {
        const rows = await api(`/sales?limit=500&search=${encodeURIComponent(editId)}`);
        const sale = (rows || []).find(x => String(x.id) === String(editId));
        if (!cancelled && sale) editTodayInvoice(sale);
        else if (!cancelled) notify("تعذر العثور على الفاتورة المطلوب تعديلها.");
      } catch (e) {
        if (!cancelled) notify(e?.message || "تعذر تحميل الفاتورة للتعديل.");
      }
    })();
    return () => { cancelled = true; };
  }, [remote]);

  const printTodayInvoice = async sale => {
    const printId = sale?.id ?? sale?.invoice_number ?? sale?.invoice ?? `sale-${Date.now()}`;
    setTodayInvoicePrintingId(printId);
    setTodayInvoicePrintError("");
    setPrintError("");
    notify("جاري تجهيز الفاتورة للطباعة...");
    try {
      const fullSale = await loadSaleForTodayAction(sale);
      await printInvoice(fullSale);
notify(`تم إرسال الفاتورة ${formatInvoiceNumber(fullSale.invoice_number || fullSale.invoice)} إلى الطابعة.`);
    } catch (e) {
const msg = e?.message || "تعذرت طباعة الفاتورة";
      setTodayInvoicePrintError(msg);
      setPrintError(msg);
      notify(msg);
    } finally {
      setTodayInvoicePrintingId(null);
    }
  };

  const handleExitPOS = () => { window.close(); };

  const openCustomerSelector = () => {
    setCustomerSearch("");
    setNewCustomerName("");
    setCustomerModalOpen(true);
  };

  const selectCustomer = async (name, id = null) => {
    const cleanName = String(name || "").trim();
    if (!cleanName) return;
    setCustomer(cleanName);
    setCustomerId(id || null);
    setCustomerSearch("");
    setNewCustomerName("");
    setCustomerModalOpen(false);
if (cart.length && cleanName !== 'زبون') {
      await complete(cleanName, id || null);
    } else {
      notify(`تم اختيار العميل: ${cleanName}`);
      setTimeout(() => focusBarcode(), 0);
    }
  };

  const saveAndSelectCustomer = async e => {
    e?.preventDefault?.();
    const name = String(customerSearch || newCustomerName).trim();
    if (!name) return;

    const existing = customers.find(
      c => String(c.name || "").trim().toLowerCase() === name.toLowerCase()
    );

    if (existing) {
      selectCustomer(existing.name, existing.id);
      return;
    }

    if (remote) {
      try { const created=await api('/customers',{method:'POST',body:JSON.stringify({name})}); setCustomers(v=>[...v,created]); selectCustomer(created.name, created.id); }
      catch(err){notify(err?.message||'تعذر حفظ العميل');}
      return;
    }
    notify('الاتصال بـ PostgreSQL/API مطلوب لحفظ العميل.');
  };

  const filteredCustomers = customers.filter(c =>
    String(c.name || "").toLowerCase().includes(customerSearch.trim().toLowerCase())
  );

  const cancelTodayInvoice = async sale => {
    if (!sale) return;
    if (!remote) {
      notify('الاتصال بـ PostgreSQL/API مطلوب لإلغاء الفاتورة.');
      return;
    }

    // أغلق نافذة الفواتير فورًا، وأزل أي حالة واجهة قد تمنع التفاعل.
    setTodayInvoicesOpen(false);
    setTodayInvoices(prev => prev.filter(item => String(item.id) !== String(sale.id)));
    setTodayInvoicesLoading(false);
    setQuery('');
    setSelectedIndex(-1);
    setBarcodeModalOpen(false);
    setAmountModalOpen(false);
    setQuantityModalOpen(false);
    setCustomerModalOpen(false);
    notify('جاري إلغاء الفاتورة...');

    try {
      await api(`/sales/${sale.id}/cancel`, {
        method: 'POST',
        body: JSON.stringify({ reason: 'إلغاء الفاتورة' })
      });

      // أعد تحميل المنتجات من PostgreSQL حتى يعكس POS المخزون الذي عاد بعد الإلغاء.
      const ps = await api('/products');
      setProducts(ps.map(p => ({
        id: p.id, name: p.name, barcode: p.barcode || '',
        category: p.category || '', unit: p.unit || '',
        purchase: Number(p.purchase_price || 0), price: Number(p.sale_price || 0),
        stock: Number(p.current_stock || 0), min: Number(p.minimum_stock || 0)
      })));

      // جدد بيانات العميل في الخلفية فقط؛ لا تنتظر فواتير اليوم حتى لا تحبس الإدخال.
      loadCustomerDebts().catch(() => {});
      loadTodayInvoices().catch(() => {});
      notify(`تم إلغاء ${sale.invoice_number || sale.invoice}`);
// إعادة تركيز حقيقية بعد اكتمال تحديث الحالة والـDOM.
      const restoreFocus = () => {
        try { window.desktopAPI?.focusWindow?.().catch?.(() => {}); } catch {}
        try { window.focus?.(); } catch {}
        try { document.activeElement?.blur?.(); } catch {}
        const focusBarcode = () => {
          try {
            barcodeInputRef.current?.focus();
            barcodeInputRef.current?.select?.();
          } catch {}
        };
        requestAnimationFrame(focusBarcode);
        setTimeout(focusBarcode, 20);
        setTimeout(focusBarcode, 80);
      };
      restoreFocus();
      setTimeout(restoreFocus, 40);
      setTimeout(restoreFocus, 120);
    } catch (e) {
      notify(e?.message || 'تعذر إلغاء الفاتورة');
try { window.desktopAPI?.focusWindow?.().catch?.(() => {}); } catch {}
      setTimeout(() => barcodeInputRef.current?.focus(), 0);
    } finally {
      setPendingCancelInvoice(null);
    }
  };
const confirmClearCart = () => {
  setCart([]);
  setSelectedIndex(-1);
  setCustomer("زبون");
  setCustomerId(null);
  setDiscountValue(0);
  setPaidEdited(false);
  setPaidValue(0);
  setEditingInvoice(null);
  setQuery("");
  setClearCartConfirmOpen(false);

  notify("تم مسح السلة");

  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      barcodeInputRef.current?.focus();
    });
  });
};
  const requestCancelTodayInvoice = sale => {
    if (!sale) return;
    setTodayInvoicesOpen(false);
    setPendingCancelInvoice(sale);
  };

  return <div ref={posRootRef} className="posView" dir="rtl">
  {amountModalOpen && (
    <div className="amountOverlay" role="dialog" aria-modal="true" onMouseDown={e => {
      if (e.target === e.currentTarget) {
        setAmountModalOpen(false);
        setDirectAmountValue("");
      }
    }}>
      <form className="amountModal" onSubmit={addDirectAmount}>
        <button type="button" className="amountModalClose" onClick={() => {
          setAmountModalOpen(false);
          setDirectAmountValue("");
        }} aria-label="إغلاق"><X size={18} /></button>
        <h3>إضافة سلعة بالمبلغ</h3>
        <p>أدخل مبلغ السلعة ثم اضغط Enter</p>
        <input autoFocus inputMode="decimal" type="text" value={directAmountValue}
          onChange={e => setDirectAmountValue(e.target.value)}
          onKeyDown={e => {
            if (e.key === "Enter") {
              e.preventDefault();
              addDirectAmount(e);
            }
          }}
          placeholder="500" />
        <div className="amountModalActions">
          <button type="button" className="customerCancelBtn" onClick={() => {
            setAmountModalOpen(false);
            setDirectAmountValue("");
          }}>إلغاء</button>
          <button type="submit" className="customerSaveBtn">إضافة إلى السلة</button>
        </div>
      </form>
    </div>
  )}

    {quantityModalOpen && (
      <div
        className="amountOverlay quantityOverlay"
        role="dialog"
        aria-modal="true"
        onMouseDown={e => {
          if (e.target === e.currentTarget) {
            setQuantityModalOpen(false);
            setDirectQuantityValue("");
          }
        }}
      >
        <form className="amountModal" onSubmit={addQuantityToSelectedProduct}>
          <button
            type="button"
            className="amountModalClose"
            onClick={() => {
              setQuantityModalOpen(false);
              setDirectQuantityValue("");
            }}
            aria-label="إغلاق"
          >
            <X size={18} />
          </button>

          <h3>إدخال الكمية</h3>
          <p>
            {selectedIndex >= 0 && filtered[selectedIndex]
              ? filtered[selectedIndex].name
              : "اختر المنتج أولًا"}
          </p>

          <input
            autoFocus
            inputMode="numeric"
            type="text"
            value={directQuantityValue}
            onChange={e => setDirectQuantityValue(e.target.value.replace(/\D/g, ""))}
            onKeyDown={e => {
              if (e.key === "Enter") {
                e.preventDefault();
                addQuantityToSelectedProduct(e);
              }
            }}
            placeholder="1"
            aria-label="الكمية"
          />

          <div className="amountModalActions">
            <button
              type="button"
              className="customerCancelBtn"
              onClick={() => {
                setQuantityModalOpen(false);
                setDirectQuantityValue("");
              }}
            >
              إلغاء
            </button>
            <button type="submit" className="customerSaveBtn">
              إضافة الكمية
            </button>
          </div>
        </form>
      </div>
    )}

    <main className="posWorkspace">
      <section className="posSalesArea">
        <div className="posPriceBar" data-pos-layout="posPriceBar">
          <div className="posProductCount">
            <span>عدد المنتجات</span>
            <strong>{cart.reduce((sum, item) => sum + Number(item.quantity || 1), 0)}</strong>
          </div>
          <div className="posGrandTotal">
            <strong>{dzd(total)}</strong>
          </div>
        </div>

        <div className="posCartTabs" data-pos-layout="posCartTabs">
          {carts.slice(0, 5).map((c, i) => (
            <button key={i} type="button" className={i === activeCart ? "posCartTab active" : "posCartTab"} onClick={() => switchCart(i)} aria-label={`السلة ${i + 1}`}>
              سلة {i + 1}
            </button>
          ))}
        </div>

        <div className="posSearchSection" data-pos-layout="posSearchSection">
          <button type="button" className="posBarcodeButton" onClick={openBarcodeModal}><Barcode size={23} /><span>باركود</span></button>
          <div className="posSearchBox">
            <input ref={barcodeInputRef} autoFocus value={query} onChange={handleBarcodeChange} onKeyDown={handleBarcodeKeyDown} onFocus={e => e.currentTarget.setSelectionRange?.(e.currentTarget.value.length, e.currentTarget.value.length)} placeholder="إبحث باسم السلعة أو الكود أو الباركود" aria-label="بحث عن منتج" />
            <Search size={24} />
          </div>
        </div>

        <div className="posProductResults">
          {query.trim() && filtered.map(p => {
            const unavailable = Number(p.stock) <= 0;
            return (
              <button type="button" className="posSearchResult" key={p.id} onClick={() => add(p)} disabled={unavailable}>
                <span className="posSearchResultName">{p.name}</span>
                {unavailable ? <strong className="posSearchResultOut">نفد</strong> : <strong className="posSearchResultPrice">{dzd(p.price)}</strong>}
              </button>
            );
          })}
        </div>

        <section className="posCartSection" data-pos-layout="posCartSection">
          <div ref={cartTableRef} className="posCartTable">
            <div className="posCartHead"><span>#</span><span>اسم المنتج</span><span>السعر</span><span>الكمية</span><span>الإجمالي</span></div>
            {cart.length ? cart.map((item, index) => (
              <div className={index === selectedIndex ? "posCartRow selected" : "posCartRow"} key={item.id} onClick={() => setSelectedIndex(index)}>
                <span>{index + 1}</span>
                <strong>{item.isDirectAmount ? "مبلغ مباشر" : item.name}</strong>
                <span>{dzd(item.price)}</span>
                <span>{item.isDirectAmount ? "—" : item.quantity}</span>
                <strong>{dzd(Number(item.price) * Number(item.quantity || 1))}</strong>
              </div>
            )) : (
              <div className="posCartEmpty"><ShoppingCart size={70} /><strong>السلة فارغة</strong><span>ابحث عن المنتج أو امسح الباركود لإضافته</span></div>
            )}
          </div>
        </section>

        <section className="posFavoritesSection" data-pos-layout="posFavoritesSection">
          <div className="posFavoritesHeader"><strong>المفضلة</strong><Star size={18} fill="currentColor" /></div>
          <div className="posFavoritesGrid">
            {favoriteProducts.map(p => (
              <button type="button" className="posFavoriteCard" key={p.id} onClick={() => add(p)} disabled={Number(p.stock) <= 0}>
                <span>{p.name}</span><strong>{dzd(p.price)}</strong>
              </button>
            ))}
            {!favoriteProducts.length && <div className="posFavoritesEmpty">لا توجد منتجات مفضلة حاليًا</div>}
          </div>
        </section>
      </section>

      <aside className="posSidePanel">
        <section className="posSideActions" data-pos-layout="posSideActions">
          <button
  type="button"
  className="posAction addProduct"
  onClick={openPOSAddProduct}
>
  <Package size={18} />
  <span>إضافة منتج</span>
</button>

          <button
            type="button"
            className="posAction clear"
            onClick={() => {
              if (!cart.length) {
                notify("السلة فارغة");
                return;
              }
              setClearCartConfirmOpen(true);
            }}
          >
            <Trash2 size={18} />
            <span>مسح السلة</span>
          </button>

          <button type="button" className="posAction customers" onClick={openCustomerSelector}>
            <UserRound size={18} />
            <span>العملاء</span>
          </button>

          <button type="button" className="posAction debts" onClick={openDebtModal}>
            <Banknote size={18} />
            <span>الديون</span>
          </button>

          <button
            type="button"
            className="posAction returns"
            onClick={openReturnModal}
          >
            <Package size={18} />
            <span>المرتجعات</span>
          </button>

          <button
            type="button"
            className="posAction invoices"
            onClick={() => {
              setTodayInvoiceSearch("");
              setTodayInvoicesOpen(true);
              loadTodayInvoices();
            }}
          >
            <FileText size={18} />
            <span>فواتير اليوم</span>
          </button>

          <button type="button" className="posAction exit" onClick={handleExitPOS}>
            <LogOut size={18} />
            <span>الخروج</span>
          </button>
        </section>
        <section className="posSaleDetails" data-pos-layout="posSaleDetails">
          <div className="posPanelTitle"><span>تفاصيل البيع</span><Banknote size={19} /></div>
          <div className="posPayLine"><span>المجموع الكلي</span><strong>{dzd(total)}</strong></div>
          <div className="posPayLine"><label>المدفوع</label><input type="number" min="0" value={paidValue} onChange={e => { setPaidEdited(true); setPaidValue(e.target.value); }} /></div>
          <div className="posPayLine"><span>{changeAmount > 0 ? "الباقي" : "المتبقي"}</span><strong>{dzd(changeAmount > 0 ? changeAmount : debtAmount)}</strong></div>
          <button className="posCompleteSale" onClick={() => complete()} disabled={!cart.length || completingSale}><CheckCircle2 size={22} />{completingSale ? "جاري الإتمام..." : "إتمام البيع"}</button>
          <div className="posKeyboardShortcuts" dir="rtl">
  <div className="posKeyboardShortcutsTitle">⌨ اختصارات</div>

  <div className="posKeyboardShortcutsGrid">
    <div className="posKeyboardShortcut">
      <kbd>F2</kbd><span>إفراغ السلة</span>
    </div>
    <div className="posKeyboardShortcut">
      <kbd>F3</kbd><span>إتمام البيع</span>
    </div>

    <div className="posKeyboardShortcut">
      <kbd>F4</kbd><span>طباعة آخر فاتورة</span>
    </div>
    <div className="posKeyboardShortcut">
      <kbd>F6</kbd><span>اختيار الزبون</span>
    </div>

    <div className="posKeyboardShortcut">
      <kbd>F7</kbd><span>فواتير اليوم</span>
    </div>
    <div className="posKeyboardShortcut">
      <kbd>F8</kbd><span>فتح نافذة الباركود</span>
    </div>

    <div className="posKeyboardShortcut">
      <kbd>+</kbd><span>إضافة سعر مباشر</span>
    </div>
    <div className="posKeyboardShortcut">
      <kbd>*</kbd><span>تعديل الكمية</span>
    </div>

    <div className="posKeyboardShortcut">
      <kbd>↑ ↓</kbd><span>التنقل بين المنتجات</span>
    </div>
    <div className="posKeyboardShortcut">
      <kbd>← →</kbd><span>التنقل بين السلات</span>
    </div>

    <div className="posKeyboardShortcut">
      <kbd>Delete</kbd><span>حذف منتج محدد</span>
    </div>
  </div>
</div>
        </section>

{notification &&
          createPortal(
            <div
              className={`appNotification ${notification.type}${
                notification.type === "error" ? " center" : ""
              }`}
              role="alert"
              aria-live="assertive"
            >
              <div className="appNotificationIcon">
                {notification.type === "error" ? (
                  <XCircle size={25} />
                ) : notification.type === "warning" ? (
                  <AlertTriangle size={25} />
                ) : (
                  <CheckCircle2 size={25} />
                )}
              </div>
              <div className="appNotificationBody">
                <strong>
                  {notification.type === "error"
                    ? "خطأ"
                    : notification.type === "warning"
                    ? "تنبيه"
                    : notification.type === "success"
                    ? "تمت العملية"
                    : "إشعار"}
                </strong>
                <span>{notification.text}</span>
              </div>
              <button
                type="button"
                className="appNotificationClose"
                onClick={() => setNotification(null)}
                aria-label="إغلاق"
              >
                <X size={18} />
              </button>
            </div>,
            document.body
          )}

      </aside>
    </main>
    {/* شريط ديون العملاء المتحرك */}
<section className="posDebtTicker" dir="rtl">
  <div className="posDebtTickerLabel">
    ديون العملاء
  </div>

  <div className="posDebtTickerViewport" ref={debtTickerViewportRef}>
    {customerDebts.length > 0 ? (
      <div className="posDebtTickerTrack" ref={debtTickerTrackRef}>
        {debtTickerCopy.concat(debtTickerCopy).map((c, index) => (
          <button
            type="button"
            className="posDebtTickerItem"
            key={`${c.id || c.name}-${index}`}
            onClick={() => {
              setDebtPaymentCustomer(c);
              setDebtPaymentValue("");
              setDebtModalOpen(true);
            }}
          >
            <span className="posDebtTickerName">{c.name}</span>
            <strong className="posDebtTickerAmount">
              {dzd(c.balance)}
            </strong>
          </button>
        ))}
      </div>
    ) : (
      <div className="posDebtTickerEmpty">
        لا توجد حسابات دين حاليًا
      </div>
    )}
  </div>
</section>
          {pendingCancelInvoice && (
  <div
    className="cancelConfirmOverlay"
    role="dialog"
    aria-modal="true"
    aria-labelledby="cancelConfirmTitle"
  >
    <div className="cancelConfirmModal" dir="rtl">
      <h3 id="cancelConfirmTitle">تأكيد إلغاء الفاتورة</h3>

      <p>
        هل تريد إلغاء الفاتورة{" "}
        <strong>
          {pendingCancelInvoice.invoice_number || pendingCancelInvoice.invoice}
        </strong>؟
      </p>

      <div className="cancelConfirmActions">
        <button
          type="button"
          className="cancelConfirmNo"
          onClick={() => setPendingCancelInvoice(null)}
        >
          إلغاء
        </button>

        <button
          type="button"
          className="cancelConfirmYes"
          onClick={() => cancelTodayInvoice(pendingCancelInvoice)}
        >
          تأكيد الإلغاء
        </button>
      </div>
    </div>
  </div>
)}

{clearCartConfirmOpen && (
  <div
    className="cancelConfirmOverlay"
    role="dialog"
    aria-modal="true"
    aria-labelledby="clearCartConfirmTitle"
  >
    <div className="cancelConfirmModal" dir="rtl">
      <h3 id="clearCartConfirmTitle">تأكيد مسح السلة</h3>

      <p>هل تريد مسح جميع المنتجات من السلة؟</p>

      <div className="cancelConfirmActions">
        <button
          type="button"
          className="cancelConfirmNo"
          onClick={() => setClearCartConfirmOpen(false)}
        >
          إلغاء
        </button>

        <button
          type="button"
          className="cancelConfirmYes"
          onClick={confirmClearCart}
        >
          نعم، امسح السلة
        </button>
      </div>
    </div>
  </div>
)}
    {todayInvoicesOpen && createPortal(<div className="todayInvoicesOverlay" role="dialog" aria-modal="true" onMouseDown={e => { if (e.target === e.currentTarget) setTodayInvoicesOpen(false); }}>
      <div className="todayInvoicesModal">
        <div className="todayInvoicesHeader">
          <div className="todayInvoicesClock" aria-label="الساعة">
            <Clock size={18} />
            <strong>{liveClock.toLocaleTimeString("ar-DZ", { hour: "2-digit", minute: "2-digit", second: "2-digit" })}</strong>
          </div>
          <div className="todayInvoicesTitle">
            <h2>فواتير اليوم</h2>
            <span>{liveClock.toLocaleDateString("ar-DZ")}</span>
          </div>
          <button type="button" className="todayInvoicesClose" onClick={() => setTodayInvoicesOpen(false)} aria-label="إغلاق">
            <X size={22} />
          </button>
        </div>
        <div style={{padding:'10px 12px',borderBottom:'1px solid #e5eaf1',display:'flex',gap:'8px',alignItems:'center'}}>
          <Search size={17}/>
          <input value={todayInvoiceSearch} onChange={e=>{setTodayInvoiceSearch(normalizeTodayInvoiceSearch(e.target.value));}} onKeyDown={e=>{if(e.key==='Enter')loadTodayInvoices();}} placeholder="بحث برقم الفاتورة أو العميل أو الباركود" style={{flex:1,minHeight:36,border:'1px solid #dce4ef',borderRadius:8,padding:'0 10px'}}/>
          <button type="button" onClick={loadTodayInvoices} disabled={todayInvoicesLoading} style={{minHeight:36,padding:'0 12px'}}>{todayInvoicesLoading?'...':'بحث'}</button>
        </div>
        {todayInvoicePrintError && (
          <div role="alert" style={{margin:'10px 12px 0',padding:'9px 11px',border:'1px solid #f2b8b5',background:'#fff4f2',color:'#b42318',borderRadius:8,fontSize:12,lineHeight:1.5,whiteSpace:'pre-wrap'}}>
            {todayInvoicePrintError}
          </div>
        )}
        <div
  className="todayInvoicesList"
  style={{
    backgroundColor: '#fff9c4',
    color: '#000000',
    padding: '8px',
    borderRadius: '8px'
  }}
>
          {getTodayInvoices().length ? getTodayInvoices().map(sale => {
            const d = new Date(sale.created_at || sale.createdAt);
            return (
              <div
                className="todayInvoiceCard"
                key={sale.id}
                style={{
  backgroundColor: '#ffeb3b',
  color: '#000000',
  border: '1px solid #000000',
  borderRadius: '4px',
  display: 'grid',
  gridTemplateColumns: '150px minmax(0, 1fr) 105px 92px 80px',
  direction: 'ltr',
  alignItems: 'stretch',
  columnGap: '0',
  width: '100%',
  minHeight: '48px',
  padding: '0',
  boxSizing: 'border-box',
  overflow: 'hidden'
}}
              >
                {/* الأزرار — أقصى اليسار */}
                <div style={{
  gridColumn: '1',
display: 'flex',
alignItems: 'center',
justifyContent: 'center',
gap: '4px',
width: '100%',
minWidth: '0',
height: '100%',
padding: '0 4px',
boxSizing: 'border-box',
                }}>
                  <button type="button" className="invoiceViewBtn" onClick={e => { e.stopPropagation(); openInvoiceView(sale); }} title="تفاصيل الوصل" aria-label="تفاصيل الوصل"
                    style={{width:'31px',height:'31px',minWidth:'31px',maxWidth:'31px',flex:'0 0 31px',margin:0,padding:0,boxSizing:'border-box',display:'inline-flex',alignItems:'center',justifyContent:'center'}}>
                    <FileText size={15} />
                  </button>
                  <button type="button" className="invoiceEditBtn" onClick={() => editTodayInvoice(sale)} title="تعديل الوصل" aria-label="تعديل الوصل"
                    style={{width:'31px',height:'31px',minWidth:'31px',maxWidth:'31px',flex:'0 0 31px',margin:0,padding:0,boxSizing:'border-box',display:'inline-flex',alignItems:'center',justifyContent:'center'}}>
                    <Edit3 size={15} />
                  </button>
                  <button type="button" className="invoicePrintBtn" onClick={e => { e.stopPropagation(); printTodayInvoice(sale); }} disabled={todayInvoicePrintingId === sale.id} title="طباعة الفاتورة" aria-label="طباعة الفاتورة"
                    style={{width:'31px',height:'31px',minWidth:'31px',maxWidth:'31px',flex:'0 0 31px',margin:0,padding:0,boxSizing:'border-box',display:'inline-flex',alignItems:'center',justifyContent:'center',position:'relative'}}>
                    <Printer size={15} />
                    {todayInvoicePrintingId === sale.id ? <span style={{fontSize:9,position:'absolute',bottom:1,right:1}}>...</span> : null}
                  </button>
                  <button type="button" className="invoiceCancelBtn" onClick={() => requestCancelTodayInvoice(sale)} title="إلغاء الفاتورة" aria-label="إلغاء الفاتورة"
                    style={{width:'31px',height:'31px',minWidth:'31px',maxWidth:'31px',flex:'0 0 31px',margin:0,padding:0,boxSizing:'border-box',display:'inline-flex',alignItems:'center',justifyContent:'center'}}>
                    <X size={15}/>
                  </button>
                </div>

                {/* العميل / الزبون */}
                <span style={{
                  gridColumn:'2',
                  minWidth:0,
                  textAlign:'right',
                  direction:'rtl',
                  whiteSpace:'nowrap',
                  overflow:'hidden',
                  textOverflow:'ellipsis'
                }}>
                  {sale.customer_name || sale.customer || "زبون"}
                </span>

                {/* الإجمالي / السعر */}
                <b style={{
                  gridColumn:'3',
                  textAlign:'right',
                  direction:'rtl',
                  whiteSpace:'nowrap'
                }}>
                  {dzd(sale.total)}
                </b>

                {/* التاريخ */}
                <span style={{
                  gridColumn:'4',
                  textAlign:'right',
                  direction:'rtl',
                  whiteSpace:'nowrap'
                }}>
                  {d.toLocaleDateString("ar-DZ")}
                </span>

                {/* رقم الفاتورة — أقصى اليمين */}
                <strong style={{
                  gridColumn:'5',
                  textAlign:'right',
                  direction:'rtl',
                  whiteSpace:'nowrap',
                  overflow:'hidden',
                  textOverflow:'ellipsis'
                }}>
                  {formatInvoiceNumber(sale.invoice_number || sale.invoice)}
                </strong>
              </div>
                                  );
          }) : (
            <div className="todayInvoicesEmpty">
              <FileText size={42} />
              <strong>لا توجد فواتير اليوم</strong>
              <span>ستظهر الفواتير هنا بعد إتمام عمليات البيع.</span>
            </div>
          )}
        </div>
      </div>
    </div>, document.body)}

{returnModalOpen && createPortal(
  <div
    role="dialog"
    aria-modal="true"
    dir="rtl"
    onMouseDown={e => {
      if (e.target === e.currentTarget) {
        setReturnModalOpen(false);
        setSelectedReturnProduct(null);
      }
    }}
    style={{
      position: "fixed",
      inset: 0,
      zIndex: 100001,
      background: "rgba(15,23,42,.55)",
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      padding: 16
    }}
  >
    <div style={{
      width: "min(400px, 94%)",
      maxHeight: "85vh",
      overflowY: "auto",
      background: "#fff",
      borderRadius: 16,
      padding: 20,
      boxSizing: "border-box"
    }}>
      <div style={{
        display: "flex",
        justifyContent: "space-between",
        alignItems: "center",
        marginBottom: 16
      }}>
        <h2 style={{margin: 0}}>مرتجع المنتجات</h2>

        <button
          type="button"
          onClick={() => {
            setReturnModalOpen(false);
            setSelectedReturnProduct(null);
          }}
        >
          <X size={20} />
        </button>
      </div>

      {returnProductsLoading ? (
        <p>جاري تحميل المنتجات...</p>
      ) : returnableProducts.length === 0 ? (
        <p style={{textAlign: "center", padding: 20}}>
          لا توجد منتجات قابلة للإرجاع خلال آخر 72 ساعة.
        </p>
      ) : (
 <div style={{
  display: "grid",
  gap: 8,
  maxHeight: "320px",
  overflowY: "scroll",
  overflowX: "hidden",
  direction: "rtl",
  padding: "4px 8px 4px 2px",
  border: "1px solid #e5e7eb",
  borderRadius: 8,
  scrollbarWidth: "thin",
  scrollbarColor: "#64748b #e2e8f0",
  overscrollBehavior: "contain"
}}>
          {returnableProducts.map(product => (
            <button
              key={product.product_id}
              type="button"
              onClick={() => {
                setSelectedReturnProduct(product);
                setReturnQuantity("1");
              }}
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                padding: 12,
                border: selectedReturnProduct?.product_id === product.product_id
                  ? "2px solid #2563eb"
                  : "1px solid #ddd",
                borderRadius: 10,
                background: selectedReturnProduct?.product_id === product.product_id
                  ? "#eff6ff"
                  : "#fff",
                cursor: "pointer",
                textAlign: "right",
                color: "#111"
              }}
            >
              <span>
                <strong>{product.product_name}</strong>
                <br />
                <small>{product.barcode || "بدون باركود"}</small>
              </span>

<strong>
  المتاح: {Number(product.remaining_quantity).toLocaleString("en-US", {
    maximumFractionDigits: 3
  })}
</strong>            </button>
          ))}
        </div>
      )}

     {selectedReturnProduct && createPortal(
  <div
    role="dialog"
    aria-modal="true"
    dir="rtl"
    style={{
      position: "fixed",
      inset: 0,
      zIndex: 100002,
      background: "rgba(15,23,42,.65)",
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      padding: 16
    }}
  >
    <div style={{
      width: "min(360px, 94%)",
      background: "#fff",
      borderRadius: 16,
      padding: 16,
      boxSizing: "border-box",
      color: "#111"
    }}>
      <h2 style={{margin: "0 0 10px", fontSize: 20}}>
  تأكيد مرتجع المنتج
</h2>

<strong style={{display: "block", marginBottom: 4}}>
  {selectedReturnProduct.product_name}
</strong>
<p style={{margin: "4px 0 12px"}}>
  الكمية المتاحة للإرجاع: {
    Number(selectedReturnProduct.remaining_quantity).toLocaleString("en-US", {
      maximumFractionDigits: 3
    })
  }
</p>
      <label style={{display: "block", marginBottom: 8}}>
        كمية المرتجع:
      </label>

      <input
        type="number"
        min="1"
        max={selectedReturnProduct.remaining_quantity}
        step="1"
        value={returnQuantity}
        onChange={e => setReturnQuantity(e.target.value)}
        style={{
          width: "100%",
          padding: 12,
          fontSize: 18,
          border: "2px solid #2563eb",
          borderRadius: 8,
          boxSizing: "border-box"
        }}
      />

      <button
        type="button"
        onClick={submitProductReturn}
        disabled={returnSubmitting}
        style={{
          width: "100%",
          marginTop: 14,
          padding: 13,
          border: 0,
          borderRadius: 8,
          background: "#15803d",
          color: "#fff",
          fontWeight: "bold"
        }}
      >
        {returnSubmitting ? "جاري تنفيذ المرتجع..." : "تأكيد المرتجع"}
      </button>

      <button
        type="button"
        onClick={() => setSelectedReturnProduct(null)}
        disabled={returnSubmitting}
        style={{
          width: "100%",
          marginTop: 8,
          padding: 12,
          border: "1px solid #ccc",
          borderRadius: 8,
          background: "#fff",
          color: "#111"
        }}
      >
        رجوع إلى قائمة المنتجات
      </button>
    </div>
  </div>,
  document.body
)}
    </div>
  </div>,
  document.body
)}
    {barcodeModalOpen &&
  createPortal(
    <BarcodeModal
      open={barcodeModalOpen}
      inputRef={barcodeModalInputRef}
      value={barcodeValue}
      product={barcodeProduct}
      editMode={barcodeEditMode}
      editForm={barcodeEditForm}
      onChange={handleBarcodeModalChange}
      onKeyDown={handleBarcodeModalKeyDown}
      onClose={closeBarcodeModal}
      onOpenEdit={openBarcodeEdit}
      onSaveEdit={saveBarcodeEdit}
      onCancelEdit={() => setBarcodeEditMode(false)}
      onEditFormChange={setBarcodeEditForm}
    />,
    document.body
  )}
    {invoiceDetailsSale && createPortal(<div className="invoiceDetailsOverlay" role="dialog" aria-modal="true" aria-labelledby="invoiceDetailsTitle" onMouseDown={e=>{if(e.target===e.currentTarget)setInvoiceDetailsSale(null);}}>
      <div className="invoiceDetailsModal" onMouseDown={e=>e.stopPropagation()}>
        <div className="invoiceDetailsHeader">
          <div><h2 id="invoiceDetailsTitle">تفاصيل الوصل</h2><span>{formatInvoiceNumber(invoiceDetailsSale.invoice)}</span></div>
          <button type="button" onClick={()=>setInvoiceDetailsSale(null)} aria-label="إغلاق"><X size={20}/></button>
        </div>
        <div className="invoiceDetailsBody invoiceDetailsBodyHtml">
          <InvoiceReceiptPreview sale={invoiceDetailsSale} printSettings={invoicePrintSettings} storeSettings={invoiceStoreSettings} />
        </div>
        {printError && (
          <div className="invoiceDetailsPrintError" role="alert">
            {printError}
          </div>
        )}
        <div className="invoiceDetailsActions">
          <button type="button" className="invoiceDetailsPrint" onClick={()=>printTodayInvoice(invoiceDetailsSale)}><Printer size={17}/> طباعة الفاتورة</button>
          <button type="button" className="invoiceDetailsClose" onClick={()=>setInvoiceDetailsSale(null)}>إغلاق</button>
        </div>
      </div>
    </div>, document.body)}

    {debtModalOpen && createPortal(
      <div
        className="posDebtOverlay"
        role="dialog"
        aria-modal="true"
        onMouseDown={e => {
          if (e.target === e.currentTarget) {
            setDebtModalOpen(false);
            setDebtPaymentCustomer(null);
          }
        }}
        style={{
          position: "fixed",
          inset: 0,
          zIndex: 100000,
          width: "100vw",
          height: "100vh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: "20px",
          boxSizing: "border-box",
          background: "rgba(15, 23, 42, .52)",
          backdropFilter: "blur(8px)",
          WebkitBackdropFilter: "blur(8px)"
        }}
      >
        <div
          className="posDebtModal"
          dir="rtl"
          onMouseDown={e => e.stopPropagation()}
          style={{
            position: "relative",
            width: "min(560px, calc(100vw - 40px))",
            maxHeight: "min(720px, calc(100vh - 40px))",
            overflow: "auto",
            boxSizing: "border-box",
            padding: "24px",
            borderRadius: "24px",
            background: "#fff",
            border: "1px solid rgba(148, 163, 184, .25)",
            boxShadow: "0 30px 90px rgba(15, 23, 42, .30)",
            animation: "debtModalModernIn .2s ease-out"
          }}
        >
          <button type="button" className="posDebtClose" onClick={() => setDebtModalOpen(false)} aria-label="إغلاق"><X size={20} /></button>
          <div className="posDebtModalTitle"><Banknote size={22} /><strong>ديون العملاء</strong></div>
          {!debtPaymentCustomer ? (
            <div className="posDebtModalList">
              {customerDebts.map(c => <button type="button" className="posDebtModalItem" key={c.id || c.name} onClick={() => { setDebtPaymentCustomer(c); setDebtPaymentValue(""); }}><UserRound size={18} /><span>{c.name}</span><strong>{dzd(c.balance)}</strong></button>)}
              {!customerDebts.length && <div className="posDebtEmpty">لا توجد حسابات دين حاليًا</div>}
            </div>
          ) : (
            <form className="posDebtPaymentForm" onSubmit={payCustomerDebt}>
              <div className="posDebtSelected"><UserRound size={20} /><strong>{debtPaymentCustomer.name}</strong><span>الدين: {dzd(debtPaymentCustomer.balance)}</span></div>
              <input autoFocus type="text" inputMode="decimal" value={debtPaymentValue} onChange={e => setDebtPaymentValue(e.target.value)} placeholder="أدخل المبلغ" aria-label="مبلغ دفعة الدين" />
              <div className="posDebtFormActions"><button type="button" onClick={() => setDebtPaymentCustomer(null)}>رجوع</button><button type="submit">تسجيل الدفعة</button></div>
            </form>
          )}
        </div>
      </div>, document.body)}

    <style>{`
      @keyframes debtModalModernIn {
        from { opacity: 0; transform: translateY(10px) scale(.97); }
        to { opacity: 1; transform: translateY(0) scale(1); }
      }

      .posViewCustomerModern.customerOverlay {
        background: rgba(2, 6, 23, .58) !important;
        backdrop-filter: blur(10px) !important;
        -webkit-backdrop-filter: blur(10px) !important;
        padding: 18px !important;
      }
      .posViewCustomerModern .customerModal {
        width: min(520px, calc(100vw - 32px)) !important;
        max-height: min(720px, calc(100vh - 32px)) !important;
        padding: 24px !important;
        border: 1px solid rgba(148, 163, 184, .28) !important;
        border-radius: 26px !important;
        background: linear-gradient(180deg, #ffffff 0%, #f8fafc 100%) !important;
        box-shadow: 0 30px 90px rgba(15, 23, 42, .30), 0 8px 28px rgba(15, 23, 42, .12) !important;
        animation: customerModernIn .22s ease-out !important;
      }
      .posViewCustomerModern .customerModalHeader {
        display: flex !important;
        align-items: center !important;
        gap: 12px !important;
        margin: 2px 0 18px !important;
      }
      .posViewCustomerModern .customerModalIcon {
        width: 46px !important;
        height: 46px !important;
        min-width: 46px !important;
        display: grid !important;
        place-items: center !important;
        border-radius: 14px !important;
        background: #eff6ff !important;
        color: #2563eb !important;
        border: 1px solid #dbeafe !important;
      }
      .posViewCustomerModern .customerModalHeader h3 {
        margin: 0 !important;
        font-size: 23px !important;
        font-weight: 850 !important;
        color: #0f172a !important;
      }
      .posViewCustomerModern .customerModalClose {
        width: 40px !important;
        height: 40px !important;
        border-radius: 12px !important;
        border: 1px solid #e2e8f0 !important;
        background: #fff !important;
        color: #475569 !important;
        box-shadow: 0 4px 12px rgba(15, 23, 42, .06) !important;
        transition: .16s ease !important;
      }
      .posViewCustomerModern .customerModalClose:hover {
        background: #f8fafc !important;
        color: #ef4444 !important;
        transform: translateY(-1px) !important;
      }
      .posViewCustomerModern .customerSearchBox {
        min-height: 52px !important;
        border: 1px solid #dbe3ee !important;
        border-radius: 15px !important;
        background: #fff !important;
        box-shadow: 0 6px 18px rgba(15, 23, 42, .05) !important;
        transition: .16s ease !important;
      }
      .posViewCustomerModern .customerSearchBox:focus-within {
        border-color: #60a5fa !important;
        box-shadow: 0 0 0 4px rgba(59, 130, 246, .10) !important;
      }
      .posViewCustomerModern .customerSearchBox input {
        font-size: 15px !important;
      }
      .posViewCustomerModern .customerList {
        gap: 9px !important;
        max-height: 390px !important;
        padding: 4px 2px !important;
      }
      .posViewCustomerModern .customerOption {
        min-height: 52px !important;
        padding: 0 14px !important;
        border: 1px solid #e2e8f0 !important;
        border-radius: 14px !important;
        background: #fff !important;
        color: #0f172a !important;
        box-shadow: 0 3px 10px rgba(15, 23, 42, .035) !important;
        transition: .16s ease !important;
      }
      .posViewCustomerModern .customerOption:hover {
        border-color: #93c5fd !important;
        background: #f8fbff !important;
        transform: translateY(-1px) !important;
      }
      .posViewCustomerModern .customerOption.active {
        border-color: #60a5fa !important;
        background: #eff6ff !important;
        box-shadow: 0 5px 16px rgba(37, 99, 235, .10) !important;
      }
      .posViewCustomerModern .customerModalActions {
        gap: 10px !important;
        margin-top: 16px !important;
      }
      .posViewCustomerModern .customerModalActions button {
        min-height: 48px !important;
        border-radius: 13px !important;
        font-weight: 800 !important;
        transition: .16s ease !important;
      }
      .posViewCustomerModern .customerCancelBtn {
        background: #fff !important;
        border: 1px solid #dbe3ee !important;
        color: #475569 !important;
      }
      .posViewCustomerModern .customerSaveBtn {
        background: linear-gradient(135deg, #2563eb, #1d4ed8) !important;
        border: 1px solid #2563eb !important;
        color: #fff !important;
        box-shadow: 0 8px 18px rgba(37, 99, 235, .20) !important;
      }
      .posViewCustomerModern .customerSaveBtn:hover:not(:disabled) {
        transform: translateY(-1px) !important;
        box-shadow: 0 11px 22px rgba(37, 99, 235, .25) !important;
      }
      @keyframes customerModernIn {
        from { opacity: 0; transform: translateY(8px) scale(.97); }
        to { opacity: 1; transform: translateY(0) scale(1); }
      }
      @media (max-width: 560px) {
        .posViewCustomerModern .customerModal {
          width: calc(100vw - 20px) !important;
          padding: 18px !important;
          border-radius: 21px !important;
        }
        .posViewCustomerModern .customerModalHeader h3 { font-size: 20px !important; }
      }
    `}</style>

    {customerModalOpen && createPortal(
      <div
        className="customerOverlay posViewCustomerModern"
        role="dialog"
        aria-modal="true"
        aria-labelledby="customerDialogTitle"
        onMouseDown={e => { if (e.target === e.currentTarget) setCustomerModalOpen(false); }}
        style={{
          position: "fixed",
          inset: 0,
          zIndex: 99999,
          width: "100vw",
          height: "100vh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          boxSizing: "border-box"
        }}
      >
      <div className="customerModal customerSelectorModal">
        <button className="customerModalClose" onClick={() => setCustomerModalOpen(false)} aria-label="إغلاق"><X size={20} /></button>

        <div className="customerModalHeader">
          <span className="customerModalIcon"><UserRound size={22} /></span>
          <h3 id="customerDialogTitle">اختيار العميل</h3>
        </div>

        <div className="customerSearchBox">
          <Search size={18} />
          <input
            autoFocus
            value={customerSearch}
            onChange={e => {
              setCustomerSearch(e.target.value);
              setNewCustomerName(e.target.value);
            }}
            placeholder="ابحث عن اسم العميل أو اكتب اسمًا جديدًا..."
          />
          {customerSearch && (
            <button type="button" onClick={() => { setCustomerSearch(""); setNewCustomerName(""); }} aria-label="مسح البحث">
              <X size={16} />
            </button>
          )}
        </div>

        <div className="customerList">
          {filteredCustomers.map(c => (
            <button
              type="button"
              className={`customerOption ${customer === c.name ? "active" : ""}`}
              key={c.id || c.name}
              onClick={() => selectCustomer(c.name, c.id)}
            >
              <UserRound size={18} />
              <span>{c.name}</span>
              {customer === c.name && <CheckCircle2 size={18} />}
            </button>
          ))}

          {!filteredCustomers.length && customerSearch.trim() && (
            <div className="customerNoResult">
              لا يوجد عميل بهذا الاسم. يمكنك حفظه مباشرة.
            </div>
          )}
        </div>

        <form onSubmit={saveAndSelectCustomer}>
          <div className="customerModalActions">
            <button type="button" className="customerCancelBtn" onClick={() => setCustomerModalOpen(false)}>
              إلغاء
            </button>
            <button type="submit" className="customerSaveBtn" disabled={!customerSearch.trim()}>
              <Save size={16} /> حفظ واختيار العميل
            </button>
          </div>
        </form>
      </div>
    </div>, document.body)}
        {addProductOpen && createPortal(
          <div className="modalBackdrop" onMouseDown={() => !savingProduct && setAddProductOpen(false)}>
            <form className="productModal productModalSplit" dir="rtl" onSubmit={saveNewProduct} onMouseDown={e => e.stopPropagation()}>
              <div className="modalHead">
                <h2>إضافة سلعة</h2>
                <button type="button" onClick={() => !savingProduct && setAddProductOpen(false)} aria-label="إغلاق"><X size={20}/></button>
              </div>
              <div className="productModalColumns">
                <section className="barcodeSection" aria-label="الباركود">
                  <h3>الباركود</h3>
                  <div className="barcodeEntryWrap">
                    <Barcode size={18}/>
                    <input autoFocus value={newProductBarcodeEntry}
                      onChange={e => setNewProductBarcodeEntry(handleBarcodeInput(e.target.value))}
                      onKeyDown={e => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          const code = normalizeBarcode(newProductBarcodeEntry).trim();
                          if (code && !newProductBarcodes.includes(code)) setNewProductBarcodes(prev => [...prev, code]);
                          setNewProductBarcodeEntry("");
                        }
                      }} placeholder="أدخل الباركود" dir="ltr" inputMode="numeric" disabled={savingProduct}/>
                  </div>
                  <div className="barcodeListCard">
                    {newProductBarcodes.length ? newProductBarcodes.map((code, index) => (
                      <div className="barcodeListRow" key={`${code}-${index}`}>
                        <button type="button" onClick={() => setNewProductBarcodes(prev => prev.filter((_, i) => i !== index))} aria-label="حذف الباركود"><X size={16}/></button>
                        <span dir="ltr">{code}</span>
                      </div>
                    )) : <div className="barcodeEmpty">امسح الباركود أو أدخله في الحقل أعلاه</div>}
                  </div>
                </section>
                <section className="productDataSection">
                  <h3>بيانات السلعة</h3>
                  <div className="productDataGrid">
                    <label>اسم السلعة<input required value={newProduct.name} onChange={e => setNewProduct(v => ({...v, name:e.target.value}))} disabled={savingProduct}/></label>
                    <label>التصنيف<select value={newProduct.category} onChange={e => setNewProduct(v => ({...v, category:e.target.value}))} disabled={savingProduct}><option value="">اختر التصنيف</option>{productCategories.map(c => <option key={c.id} value={String(c.id)}>{c.name}</option>)}</select></label>
                    <label>الوحدة<select value={newProduct.unit} onChange={e => setNewProduct(v => ({...v, unit:e.target.value}))} disabled={savingProduct}><option value="">اختر الوحدة</option>{productUnits.map(u => <option key={u.id} value={String(u.id)}>{u.name}</option>)}</select></label>
                    {[["purchasePrice","سعر الشراء"],["salePrice","سعر البيع"],["stock","الكمية الحالية"],["minimumStock","الحد الأدنى للمخزون"]].map(([key,label]) => (
                      <label key={key}>{label}<input type="number" min="0" step="any" value={newProduct[key]} onChange={e => setNewProduct(v => ({...v,[key]:e.target.value}))} disabled={savingProduct} required={key==="salePrice"}/></label>
                    ))}
                  </div>
                </section>
              </div>
              <div className="modalActions">
                <button type="button" className="cancelBtn" onClick={() => setAddProductOpen(false)} disabled={savingProduct}>إلغاء</button>
                <button type="submit" className="primaryAction" disabled={savingProduct}>{savingProduct ? "جارٍ الحفظ..." : "حفظ السلعة"}</button>
              </div>
            </form>
          </div>, document.body
        )}
  </div>;
}
