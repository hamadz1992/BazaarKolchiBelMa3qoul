import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  ArrowRight,
  CheckSquare,
  Copy,
  Printer,
  Search,
  ScanBarcode,
  Square,
  X,
  RefreshCw,
  Ruler,
  Package,
  AlertCircle,
  CheckCircle2,
} from "lucide-react";
import "./barcode.css";
import { api, apiEnabled } from "./api-client.js";
import { normalizeBarcode, isLikelyScannerBarcode, matchesBarcodeOrText } from "./barcode-utils.js";
import { handleBarcodeInput } from "./barcode-scanner.js";
import { subscribeDataChanged, affectsDomains, DATA_DOMAINS } from "./data-events.js";

const CODE128_PATTERNS = [
  "212222","222122","222221","121223","121322","131222","122213","122312","132212","221213","221312","231212",
  "112232","122132","122231","113222","123122","123221","223211","221132","221231","213212","223112","312131",
  "311222","321122","321221","312212","322112","322211","212123","212321","232121","111323","131123","131321",
  "112313","132113","132311","211313","231113","231311","112133","112331","132131","113123","113321","133121",
  "313121","211331","231131","213113","213311","213131","311123","311321","331121","312113","312311","332111",
  "314111","221411","431111","111224","111422","121124","121421","141122","141221","112214","112412","122114",
  "122411","142112","142211","241211","221114","413111","241112","134111","111242","121142","121241","114212",
  "124112","124211","411212","421112","421211","212141","214121","412121","111143","111341","131141","114113",
  "114311","411113","114131","311141","411131","211412","211214","211232","2331112"
];

const EAN_L = ["0001101","0011001","0010011","0111101","0100011","0110001","0101111","0111011","0110111","0001011"];
const EAN_G = ["0100111","0110011","0011011","0100001","0011101","0111001","0000101","0010001","0001001","0010111"];
const EAN_R = ["1110010","1100110","1101100","1000010","1011100","1001110","1010000","1000100","1001000","1110100"];
const EAN_PARITY = ["LLLLLL","LLGLGG","LLGGLG","LLGGGL","LGLLGG","LGGLLG","LGGGLL","LGLGLG","LGLGGL","LGGLGL"];

const PRESETS = [
  { label: "30 × 20 مم", width: 30, height: 20 },
  { label: "40 × 20 مم", width: 40, height: 20 },
  { label: "40 × 30 مم", width: 40, height: 30 },
  { label: "50 × 25 مم", width: 50, height: 25 },
  { label: "50 × 30 مم", width: 50, height: 30 },
  { label: "60 × 40 مم", width: 60, height: 40 },
  { label: "80 × 50 مم", width: 80, height: 50 },
];

function numericBarcode(value) {
  const clean = normalizeBarcode(value).replace(/\s+/g, "");
  return /^\d+$/.test(clean) ? clean : null;
}

function isValidCheckDigit(digits) {
  if (!/^\d+$/.test(digits) || digits.length < 2) return false;
  let sum = 0;
  for (let i = digits.length - 1, weight = 1; i >= 0; i -= 1, weight = weight === 1 ? 3 : 1) {
    sum += Number(digits[i]) * weight;
  }
  return sum % 10 === 0;
}

function ean13Bits(ean) {
  const parity = EAN_PARITY[Number(ean[0])];
  return `101${ean.slice(1, 7).split("").map((d, i) => parity[i] === "L" ? EAN_L[Number(d)] : EAN_G[Number(d)]).join("")}01010${ean.slice(7).split("").map(d => EAN_R[Number(d)]).join("")}101`;
}

function getStandardBarcode(value) {
  const digits = numericBarcode(value);
  if (!digits || !isValidCheckDigit(digits)) return null;
  if (digits.length === 8) {
    const bits = `101${digits.slice(0, 4).split("").map(d => EAN_L[Number(d)]).join("")}01010${digits.slice(4).split("").map(d => EAN_R[Number(d)]).join("")}101`;
    return { type: "EAN-8", bits };
  }
  if (digits.length === 12) return { type: "UPC-A", bits: ean13Bits(`0${digits}`) };
  if (digits.length === 13) return { type: "EAN-13", bits: ean13Bits(digits) };
  return null;
}

function code128Values(text) {
  const clean = normalizeBarcode(text);
  if (!clean || !/^[\x20-\x7E]+$/.test(clean)) return null;
  const values = Array.from(clean).map(ch => ch.charCodeAt(0) - 32);
  let checksum = 104;
  values.forEach((value, index) => { checksum += value * (index + 1); });
  return [104, ...values, checksum % 103, 106];
}

function BarcodeSvg({ value }) {
  const label = normalizeBarcode(value);
  const standard = getStandardBarcode(label);

  if (standard) {
    const bits = standard.bits;
    const barWidth = 2;
    // EAN-13/UPC-A require 11 X-dimensions on the left and 7 on the right.
    // EAN-8 requires at least 7 X-dimensions on both sides.
    const isEan13Family = standard.type === "EAN-13" || standard.type === "UPC-A";
    const quietLeft = (isEan13Family ? 11 : 7) * barWidth;
    const quietRight = 7 * barWidth;
    const width = bits.length * barWidth + quietLeft + quietRight;
    const centerGuardStart = bits.length === 67 ? 31 : 45;
    const guardBars = new Set([0, 2, centerGuardStart, centerGuardStart + 2, centerGuardStart + 4, bits.length - 3, bits.length - 1]);
    return (
      <svg className="barcodeSvg" viewBox={`0 0 ${width} 96`} role="img" aria-label={`${standard.type} ${label}`} preserveAspectRatio="none">
        <rect x="0" y="0" width={width} height="96" fill="#fff" />
        <g fill="#111">
          {Array.from(bits).map((bit, index) => bit === "1" ? (
            <rect key={index} x={quietLeft + index * barWidth} y={guardBars.has(index) ? 3 : 8} width={barWidth} height={guardBars.has(index) ? 90 : 80} />
          ) : null)}
        </g>
      </svg>
    );
  }

  const codes = code128Values(label);
  if (!codes) return <div className="barcodeInvalid">باركود غير صالح</div>;

  let x = 8;
  const bars = [];
  codes.forEach((code, codeIndex) => {
    const pattern = CODE128_PATTERNS[code];
    if (!pattern) return;
    let black = true;
    for (const unit of pattern) {
      const barWidth = Number(unit) * 2;
      if (black) bars.push(<rect key={`${codeIndex}-${x}`} x={x} y="3" width={barWidth} height="84" />);
      x += barWidth;
      black = !black;
    }
  });
  return (
    <svg className="barcodeSvg" viewBox={`0 0 ${x + 8} 90`} role="img" aria-label={`Code 128 ${label}`} preserveAspectRatio="none">
      <rect x="0" y="0" width={x + 8} height="90" fill="#fff" />
      <g fill="#111">{bars}</g>
    </svg>
  );
}

function formatPrice(value) {
  const amount = Number(value);
  return (Number.isFinite(amount) ? amount : 0).toFixed(2);
}

function normalizeProductRows(rows) {
  if (!Array.isArray(rows)) return [];
  return rows.map((product, index) => ({
    id: product.id ?? product.product_id ?? `product-${index}`,
    name: String(product.name ?? product.product_name ?? "بدون اسم"),
    barcode: String(product.barcode ?? product.bar_code ?? ""),
    barcodes: Array.isArray(product.barcodes) ? product.barcodes.map(value => String(value ?? "")) : [],
    category: String(product.category ?? product.category_name ?? ""),
    price: Number(product.sale_price ?? product.price ?? 0),
  }));
}

export default function BarcodeView() {
  const remote = apiEnabled();
  // The shop name comes from the store settings, never from a fixed string.
  const [shopName, setShopName] = useState("");
  const [products, setProducts] = useState([]);
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [message, setMessage] = useState("");
  const [printQty, setPrintQty] = useState({});
  const [printSelected, setPrintSelected] = useState(() => new Set());
  const [labelWidth, setLabelWidth] = useState("40");
  const [labelHeight, setLabelHeight] = useState("20");
  const [innerMargin, setInnerMargin] = useState("1");
  const [labelMode, setLabelMode] = useState("barcode");
  const [showName, setShowName] = useState(true);
  const [showBarcodeNumber, setShowBarcodeNumber] = useState(false);
  const [showPrice, setShowPrice] = useState(true);
  const [printing, setPrinting] = useState(false);
  const messageTimer = useRef(null);
  const printFrame = useRef(null);

  const notify = useCallback((text) => {
    setMessage(text);
    if (messageTimer.current) window.clearTimeout(messageTimer.current);
    messageTimer.current = window.setTimeout(() => setMessage(""), 2200);
  }, []);

  useEffect(() => {
    if (!remote) return;
    api("/settings")
      .then(data => setShopName(String(data?.store?.store_name || "").trim()))
      .catch(() => setShopName(""));
  }, [remote]);

  const loadProducts = useCallback(async (quiet = false) => {
    if (!remote) return;
    if (!quiet) setLoading(true);
    try {
      const rows = await api("/products");
      const normalized = normalizeProductRows(rows);
      setProducts(normalized);
      setLoadError("");
      setSelectedId(previous => normalized.some(product => product.id === previous) ? previous : (normalized[0]?.id ?? null));
      setPrintQty(previous => {
        const next = { ...previous };
        normalized.forEach(product => {
          if (!Number.isFinite(Number(next[product.id])) || Number(next[product.id]) < 1) next[product.id] = 1;
        });
        return next;
      });
      setPrintSelected(previous => new Set([...previous].filter(id => normalized.some(product => product.id === id))));
    } catch (error) {
      setLoadError(error?.message || "تعذر تحميل السلع من الخادم.");
    } finally {
      if (!quiet) setLoading(false);
    }
  }, [remote]);

  useEffect(() => {
    loadProducts();
    if (!remote) return undefined;
    const unsubscribe = subscribeDataChanged(event => {
      if (affectsDomains(event, [DATA_DOMAINS.PRODUCTS])) loadProducts(true);
    });
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "hidden") loadProducts(true);
    }, 30000);
    return () => {
      unsubscribe?.();
      window.clearInterval(timer);
    };
  }, [remote, loadProducts]);

  useEffect(() => () => {
    if (messageTimer.current) window.clearTimeout(messageTimer.current);
    printFrame.current?.remove();
  }, []);

  // Unified search normalization: Arabic, French, English and localized digits.
  const normalizeSearchText = value => String(value ?? "")
    .normalize("NFKD")
    .replace(/[\u064B-\u065F\u0670\u06D6-\u06ED]/g, "") // Arabic diacritics
    .replace(/\u0640/g, "") // tatweel
    .replace(/[\u0660-\u0669]/g, digit => String(digit.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, digit => String(digit.charCodeAt(0) - 0x06F0))
    .replace(/[\u0622\u0623\u0624\u0625]/g, "ا")
    .replace(/\u0649/g, "ي")
    .replace(/\u0629/g, "ه")
    .replace(/[\u0300-\u036f]/g, "") // French/Latin accents
    .toLocaleLowerCase()
    .replace(/\s+/g, "");

  const filtered = useMemo(() => {
    return products.filter(product =>
      matchesBarcodeOrText(
        query,
        [product.name, product.category],
        [product.barcode, ...(product.barcodes || [])]
      )
    );
  }, [products, query]);

  const selected = products.find(product => product.id === selectedId) || filtered[0] || products[0] || null;
  const exactMatch = useMemo(() => {
    const raw = String(query ?? "").trim();
    if (raw.replace(/[\s\u00A0]+/g, "").length < 4 || !isLikelyScannerBarcode(raw)) return null;

    const needle = normalizeBarcode(raw).toLowerCase();
    return products.find(product =>
      [product.barcode, ...(product.barcodes || [])].some(value =>
        normalizeBarcode(value).toLowerCase() === needle
      )
    ) || null;
  }, [products, query]);

   useEffect(() => {
    if (exactMatch) setSelectedId(exactMatch.id);
  }, [exactMatch]);

  const widthValue = Number.parseFloat(labelWidth);
  const heightValue = Number.parseFloat(labelHeight);
  const marginValue = Number.parseFloat(innerMargin);
  const validDimensions = Number.isFinite(widthValue) && Number.isFinite(heightValue)
    && widthValue >= 20 && widthValue <= 82 && heightValue >= 10 && heightValue <= 1000;
  const safeMargin = Number.isFinite(marginValue) ? Math.max(0, Math.min(8, marginValue)) : 0;

  const printItems = useMemo(() => products
    .filter(product => printSelected.has(product.id))
    .flatMap(product => Array.from({ length: Math.max(1, Math.min(999, Number.parseInt(printQty[product.id], 10) || 1)) }, () => product)),
  [products, printSelected, printQty]);

  const selectedCount = printSelected.size;
  const allFilteredSelected = filtered.length > 0 && filtered.every(product => printSelected.has(product.id));
  const totalLabels = printItems.length;
  const kind = selected ? (getStandardBarcode(selected.barcode)?.type || "Code 128") : "—";

  const choosePreset = value => {
    if (value === "custom") return;
    const [width, height] = value.split("x");
    setLabelWidth(width);
    setLabelHeight(height);
  };

  const togglePrintSelected = id => setPrintSelected(previous => {
    const next = new Set(previous);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });

  const selectAllForPrint = () => setPrintSelected(new Set(filtered.map(product => product.id)));
  const clearPrintSelection = () => setPrintSelected(new Set());
  const setQty = (id, value) => {
    const parsed = Number.parseInt(value, 10);
    const qty = value === "" ? "" : Math.max(1, Math.min(999, Number.isFinite(parsed) ? parsed : 1));
    setPrintQty(previous => ({ ...previous, [id]: qty }));
  };

  const copyBarcode = async () => {
    if (!selected?.barcode) {
      notify("هذه السلعة لا تحتوي على باركود");
      return;
    }
    try {
      await navigator.clipboard.writeText(selected.barcode);
      notify("تم نسخ الباركود");
    } catch {
      notify("تعذر النسخ من المتصفح");
    }
  };

  const startPrint = () => {
    if (!printItems.length) {
      notify("حدد سلعة واحدة على الأقل قبل الطباعة");
      return;
    }
    if (!validDimensions) {
      notify("العرض يجب أن يكون 20–82 مم والارتفاع 10–1000 مم");
      return;
    }
    if (printing) return;

    const labelHtml = printItems.map(product => renderToStaticMarkup(
      <div className={`barcodePrintLabel ${labelMode === "price" ? "priceOnlyLabel" : ""}`} style={{ width: `${widthValue}mm`, height: `${heightValue}mm` }}>
        <div className={`barcodePrintContent ${labelMode === "price" ? "priceOnlyContent" : ""}`} style={{ width: `${contentWidth}mm`, height: `${contentHeight}mm` }}>
          {labelContent(product)}
        </div>
      </div>
    )).join("");

    const frame = document.createElement("iframe");
    frame.title = "معاينة طباعة ملصقات الباركود";
    frame.style.cssText = "position:fixed;left:0;bottom:0;width:1px;height:1px;border:0;opacity:0;pointer-events:none;";
    document.body.appendChild(frame);
    printFrame.current = frame;

    const printCss = `
      @page { size: ${widthValue}mm ${heightValue}mm; margin: 0mm; }
      * { box-sizing: border-box; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
      html, body { width: auto; height: auto; min-width: 0; min-height: 0; margin: 0 !important; padding: 0 !important; overflow: visible; background: #fff; }
      body { color: #000; direction: rtl; font-family: Arial, Tahoma, sans-serif; }
      .printRoot { display: block; margin: 0; padding: 0; }
      .barcodePrintLabel { display: flex; flex-direction: column; justify-content: center; align-items: center; box-sizing: border-box; margin: 0; padding: 0; border: 0; overflow: hidden; background: #fff; color: #000; direction: rtl; break-inside: avoid; page-break-inside: avoid; break-after: page; page-break-after: always; }
      .barcodePrintLabel:last-child { break-after: auto; page-break-after: auto; }
      .barcodePrintContent { display: flex; flex-direction: column; justify-content: center; align-items: center; gap: .55mm; overflow: hidden; direction: rtl; }
      .barcodeShopName { display: block; flex: 0 0 auto; width: 100%; margin: 0; padding: 0; color: #000; font-family: Arial, Tahoma, sans-serif; font-size: clamp(5.5pt, 2.6mm, 11pt); font-weight: 900; line-height: 1.08; text-align: center; white-space: nowrap; }
      .printProductName { display: block; flex: 0 0 auto; width: 100%; max-height: 2.2em; margin: 0; padding: 0; overflow: hidden; color: #000; font-family: Arial, Tahoma, sans-serif; font-size: clamp(5.5pt, 2.6mm, 11pt); font-weight: 800; line-height: 1.08; text-align: center; white-space: normal; overflow-wrap: anywhere; }
      .barcodeSvg { display: block; flex: 0 0 7.5mm; width: 100%; height: 7.5mm; min-width: 0; min-height: 7.5mm; max-height: 7.5mm; margin: 0; padding: 0; overflow: hidden; shape-rendering: crispEdges; }
      .barcodeNumberPreview { display: block; flex: 0 0 auto; width: 100%; margin: 0; padding: 0; color: #000; font-family: Arial, sans-serif; font-size: clamp(5pt, 2.1mm, 9pt); font-weight: 800; line-height: 1; text-align: center; direction: ltr; white-space: nowrap; }
      .barcodePrice { display: inline-block; flex: 0 0 auto; width: auto; margin: 0; padding: 0; color: #000; font-family: Arial, Tahoma, sans-serif; font-size: clamp(8pt, 4mm, 16pt); font-weight: 900; line-height: 1; direction: rtl; unicode-bidi: isolate; writing-mode: horizontal-tb; text-align: center; white-space: nowrap; font-variant-numeric: tabular-nums; }
      .barcodeInvalid { display: flex; flex: 1 1 auto; align-items: center; justify-content: center; width: 100%; min-height: 2mm; color: #000; text-align: center; font-size: 7pt; font-weight: 700; }
      .priceOnlyContent { gap: 1mm; }
      .priceOnlyContent .printProductName { max-height: none; font-size: clamp(7pt, 3.3mm, 13pt); font-weight: 900; }
      .priceOnlyContent .barcodePrice { font-size: clamp(10pt, 5mm, 20pt); }
    `;

    let finished = false;
    const finishPrint = () => {
      if (finished) return;
      finished = true;
      window.removeEventListener("afterprint", finishPrint);
      frame.remove();
      if (printFrame.current === frame) printFrame.current = null;
      setPrinting(false);
    };

    try {
      const doc = frame.contentDocument;
      if (!doc) throw new Error("تعذر إنشاء صفحة الطباعة");
      doc.open();
      doc.write(`<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>ملصقات الباركود</title><style>${printCss}</style></head><body><main class="printRoot">${labelHtml}</main></body></html>`);
      doc.close();
      frame.contentWindow?.addEventListener("afterprint", finishPrint, { once: true });
      window.addEventListener("afterprint", finishPrint, { once: true });
      setPrinting(true);
      frame.contentWindow?.focus();
      frame.contentWindow?.print();
    } catch (error) {
      finishPrint();
      notify(error?.message || "تعذر فتح نافذة الطباعة");
    }
  };

  const handleSearchKeyDown = event => {
    if (event.key !== "Enter") return;
    if (exactMatch) {
      setSelectedId(exactMatch.id);
      setPrintSelected(previous => new Set(previous).add(exactMatch.id));
      notify("تم اختيار السلعة وإضافتها للطباعة");
      return;
    }
    if (filtered.length === 1) {
      setSelectedId(filtered[0].id);
      setPrintSelected(previous => new Set(previous).add(filtered[0].id));
      notify("تم اختيار السلعة وإضافتها للطباعة");
    }
  };

  const contentWidth = validDimensions ? Math.max(1, Math.min(widthValue - (safeMargin * 2), 76)) : 1;
  const contentHeight = validDimensions ? Math.max(1, heightValue - (safeMargin * 2)) : 1;
  const previewStyle = validDimensions ? { width: `${widthValue}mm`, height: `${heightValue}mm` } : {};
  const contentStyle = validDimensions ? { width: `${contentWidth}mm`, height: `${contentHeight}mm` } : {};
  const matchingPreset = PRESETS.find(preset => preset.width === widthValue && preset.height === heightValue);

  const labelContent = product => labelMode === "price" ? (
    <>
      <strong className="printProductName priceOnlyName">{product?.name || "اسم السلعة"}</strong>
      {product && <bdi className="barcodePrice priceOnlyPrice" dir="rtl">{`${formatPrice(product.price)}دج`}</bdi>}
    </>
  ) : (
    <>
      {shopName && <strong className="barcodeShopName">{shopName}</strong>}
      {showName && <strong className="printProductName">{product?.name || "اسم السلعة"}</strong>}
      {product?.barcode ? <BarcodeSvg value={product.barcode} /> : <div className="barcodeInvalid">لا يوجد باركود</div>}
      {showBarcodeNumber && product?.barcode && <div className="barcodeNumberPreview">{normalizeBarcode(product.barcode)}</div>}
      {showPrice && product && (
        <bdi className="barcodePrice" dir="rtl">{`${formatPrice(product.price)}دج`}</bdi>
      )}
    </>
  );

  return (
    <div className={`barcodeView ${printing ? "barcodePrinting" : ""}`} dir="rtl">
      <header className="barcodeHeader">
        <button className="barcodeBack" onClick={() => window.dispatchEvent(new CustomEvent("app:navigate", { detail: { key: "products" } }))}>
          <ArrowRight size={17} /> العودة إلى السلع
        </button>
        <div className="barcodePageTitle">
          <span className="barcodeTitleIcon"><ScanBarcode size={23} /></span>
          <div><h1>طباعة الباركود</h1><p>تصميم ملصق المنتج وضبط مقاسه قبل الطباعة</p></div>
        </div>
        <button className="barcodeRefresh" onClick={() => loadProducts()} disabled={loading} title="تحديث قائمة السلع">
          <RefreshCw size={16} className={loading ? "barcodeSpin" : ""} /> تحديث
        </button>
      </header>

      <div className="barcodeLayout">
        <section className="barcodePanel productPanel">
          <div className="barcodePanelHead">
            <div className="barcodePanelTitleLine"><h2><Package size={18} /> السلع</h2><span className="barcodeCount">{products.length}</span></div>
          </div>

          <label className="barcodeSearch">
            <Search size={18} />
            <input value={query} onChange={event => setQuery(handleBarcodeInput(event.target.value))} onKeyDown={handleSearchKeyDown}
              placeholder="ابحث باسم السلعة أو امسح الباركود..." aria-label="البحث عن سلعة" autoComplete="off" />
            {query && <button className="barcodeClearSearch" onClick={() => setQuery("")} aria-label="مسح البحث"><X size={15} /></button>}
          </label>
          <p className="barcodeSearchHint"></p>

          <div className="barcodeBulkActions">
            <button onClick={allFilteredSelected ? clearPrintSelection : selectAllForPrint}>{allFilteredSelected ? <X size={15} /> : <CheckSquare size={15} />} {allFilteredSelected ? "إلغاء التحديد" : "تحديد النتائج"}</button>
          </div>

          <div className="barcodeProducts">
            {filtered.map(product => {
              const checked = printSelected.has(product.id);
              return (
                <div key={product.id} className={`barcodeProductRow ${product.id === selected?.id ? "active" : ""} ${checked ? "checked" : ""}`} style={{display:"flex",alignItems:"center",gap:6,padding:"5px 8px",minHeight:44}}>
                  <button className="barcodeSelectBox" style={{flex:"0 0 24px",padding:0,margin:0}} onClick={() => togglePrintSelected(product.id)} aria-label={checked ? "إلغاء تحديد السلعة" : "تحديد السلعة"}>
                    {checked ? <CheckSquare size={19} /> : <Square size={19} />}
                  </button>
                  <button className="barcodeProduct" style={{display:"flex",flex:"1 1 auto",minWidth:0,alignItems:"center",justifyContent:"space-between",gap:8,padding:"0 4px",flexDirection:"row"}} onClick={() => { setSelectedId(product.id); setPrintSelected(previous => new Set(previous).add(product.id)); }}>
                    <span className="barcodeProductInfo" style={{display:"flex",flexDirection:"row",alignItems:"center",gap:6,minWidth:0,whiteSpace:"nowrap"}}><strong style={{overflow:"hidden",textOverflow:"ellipsis"}}>{product.name}</strong><small style={{whiteSpace:"nowrap"}}>{product.barcode || "بدون باركود"}</small></span>
                    <bdi className="barcodeProductPrice" dir="rtl" style={{whiteSpace:"nowrap",flex:"0 0 auto"}}>{`${formatPrice(product.price)}دج`}</bdi>
                  </button>
                  <label className="barcodeQty" style={{display:"flex",flexDirection:"row",alignItems:"center",gap:4,flex:"0 0 auto",margin:0,whiteSpace:"nowrap"}}><span>الكمية</span><input style={{width:44,minWidth:44,height:30,margin:0}} type="number" min="1" max="999" value={printQty[product.id] ?? 1}
                    onChange={event => setQty(product.id, event.target.value)} onClick={event => event.stopPropagation()} /></label>
                </div>
              );
            })}
            {!filtered.length && !loading && <div className="barcodeEmpty"><Package size={24} /><strong>لا توجد سلع مطابقة</strong><span>جرّب اسمًا أو باركودًا آخر.</span></div>}
          </div>

          {loadError && <div className="barcodeError"><AlertCircle size={16} /> {loadError}</div>}
        </section>

        <section className="barcodePanel designPanel">
          <div className="barcodePanelHead">
            <div><h2>إعداد الملصق</h2><p>اضبط المقاس والمحتوى ثم عاين النتيجة</p></div>
            <span className="barcodeTypeBadge">{kind}</span>
          </div>

          <div className="barcodeSettingsBlock">
            <div className="barcodeSettingsTitle"><Ruler size={17} /><strong>حجم الورق</strong><span>كل القياسات بالميليمتر</span></div>
            <div className="barcodePresetRow">
              <label className="barcodeField presetField"><span>مقاسات جاهزة</span>
                <select value={matchingPreset ? `${matchingPreset.width}x${matchingPreset.height}` : "custom"} onChange={event => choosePreset(event.target.value)}>
                  {PRESETS.map(preset => <option key={`${preset.width}x${preset.height}`} value={`${preset.width}x${preset.height}`}>{preset.label}</option>)}
                  <option value="custom">مقاس مخصص</option>
                </select>
              </label>
              <label className="barcodeField"><span>العرض (مم)</span><input type="number" min="20" max="82" step="0.1" value={labelWidth} onChange={event => setLabelWidth(event.target.value)} /></label>
              <label className="barcodeField"><span>الارتفاع (مم)</span><input type="number" min="10" max="1000" step="0.1" value={labelHeight} onChange={event => setLabelHeight(event.target.value)} /></label>
              <label className="barcodeField"><span>الهامش الداخلي (مم)</span><input type="number" min="0" max="8" step="0.1" value={innerMargin} onChange={event => setInnerMargin(event.target.value)} /></label>
            </div>
            {!validDimensions && <div className="barcodeValidation"><AlertCircle size={14} /> العرض يجب أن يكون 20–82 مم والارتفاع 10–1000 مم.</div>}
          </div>

          <div className="barcodeSettingsBlock">
            <div className="barcodeSettingsTitle"><CheckCircle2 size={17} /><strong>محتوى الملصق</strong><span>يمكنك إخفاء أي عنصر</span></div>
            <div className="barcodeChecks">
              <label><input type="checkbox" checked={showName} onChange={event => setShowName(event.target.checked)} /> اسم السلعة</label>
              <label><input type="checkbox" checked={showBarcodeNumber} onChange={event => setShowBarcodeNumber(event.target.checked)} /> رقم الباركود</label>
              <label><input type="checkbox" checked={showPrice} onChange={event => setShowPrice(event.target.checked)} /> السعر</label>
            </div>
          </div>

          <div className="barcodePreviewHeader">
            <div><h3>معاينة الملصق</h3><p>{validDimensions ? `${labelWidth} × ${labelHeight} مم` : "تحقق من المقاس"} · {selected?.name || "لا توجد سلعة مختارة"}</p></div>
            <div className="barcodePreviewActions">
              <div className="barcodeModeSwitch" role="group" aria-label="نوع الملصق">
                <button type="button" className={labelMode === "barcode" ? "active" : ""} onClick={() => setLabelMode("barcode")}>ملصق الباركود</button>
                <button type="button" className={labelMode === "price" ? "active" : ""} onClick={() => setLabelMode("price")}>اسم + سعر</button>
              </div>
              {labelMode === "barcode" && <button onClick={copyBarcode} disabled={!selected?.barcode}><Copy size={15} /> نسخ الرقم</button>}
            </div>
          </div>

          <div className="barcodePreviewStage">
            {selected && validDimensions ? (
              <div className={`barcodePreviewLabel ${labelMode === "price" ? "priceOnlyLabel" : ""}`} style={previewStyle}>
                <div className={`barcodePrintContent ${labelMode === "price" ? "priceOnlyContent" : ""}`} style={contentStyle}>{labelContent(selected)}</div>
              </div>
            ) : (
              <div className="barcodePreviewEmpty"><ScanBarcode size={34} /><strong>{selected ? "أدخل مقاسًا صحيحًا" : "اختر سلعة لمعاينة الملصق"}</strong></div>
            )}
          </div>

          <div className="barcodePrintFooter">
            <div className="barcodePrintSummary"><span>السلع المحددة <b>{selectedCount}</b></span><span>عدد الملصقات <b>{totalLabels}</b></span></div>
            <button className="barcodePrintButton" onClick={startPrint} disabled={printing || !printItems.length || !validDimensions}>
              <Printer size={18} /> {printing ? "جارٍ فتح الطباعة..." : `طباعة ${totalLabels} ملصق`}
            </button>
          </div>
          <p className="barcodePrintNote">في نافذة الطباعة اختر XP-365B، واضبط مقاس الورق بنفس العرض والارتفاع، والمقياس 100% والهوامش بلا هوامش. عرض الوسيط المدعوم 20–82 مم، وعرض الطباعة الأقصى 76 مم.</p>
        </section>
      </div>

      {message && <div className="barcodeToast" role="status">{message}</div>}

    </div>
  );
}
