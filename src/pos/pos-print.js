import { esc, formatInvoiceNumber, money, normalizeInvoiceForDisplay, code128Data, countDistinctInvoiceProducts } from "./pos-utils.js";

// The invoice is Arabic (RTL). Keep the logical amount order as number then currency,
// and let the RTL bidi run place the number on the right and "دج" after it when read RTL.
// Do not use flex or LTR marks here: both reverse the intended order in the Arabic receipt.
const moneyHtml = (value) =>
  `<bdi class="invoiceMoney" dir="rtl">${money(value)}دج</bdi>`;
export function buildInvoiceHtml(sale, printSettings = {}, storeSettings = {}) {
  sale = normalizeInvoiceForDisplay(sale);
  const ps = {
    showLogo: true, showInvoice: true, showDate: true, showEmployee: true, showItems: true,
    showDiscount: true, showPaid: true, showChange: true,
    shopName: "كل شيء بالمعقول", shopSubtitle: "للتجارة العامة", address: "", phone: "",
    footer: "شكراً على زيارتكم", logo: "", barcodeEnabled: true, barcodeText: "رقم الفاتورة",
    ...printSettings, paper: "80mm"
  };
  const ss = { store_name: ps.shopName || "كل شيء بالمعقول", address: ps.address || "", phone: ps.phone || "", ...storeSettings };
  const invoiceNumber = formatInvoiceNumber(sale.invoice);
  const d = new Date(sale.createdAt);
  const dateText = Number.isNaN(d.getTime()) ? "" : `${d.toLocaleDateString("ar-DZ")} ${d.toLocaleTimeString("ar-DZ", {hour:"2-digit", minute:"2-digit"})}`;
  const rows = (sale.items || []).map((i) => `
    <tr><td class="product">${esc(i.name || "سلعة")}</td><td class="qty">${Number(i.quantity || 1)}</td><td class="price">${money(i.price ?? i.unit_price)}</td><td class="amount">${money((Number(i.price ?? i.unit_price) || 0) * (Number(i.quantity) || 1))}</td></tr>`).join("");
  const productCount = countDistinctInvoiceProducts(sale.items || []);
  const barcodeData = code128Data(invoiceNumber);
  const barcode = ps.barcodeEnabled ? `<div class="barcode-wrap"><svg class="barcode" viewBox="0 0 ${barcodeData.width} 82" preserveAspectRatio="none" role="img" aria-label="باركود الفاتورة" shape-rendering="crispEdges"><rect width="${barcodeData.width}" height="82" fill="#fff"/>${barcodeData.bars.map(b => `<rect x="${b.x}" y="2" width="${b.width}" height="76" fill="#000"/>`).join("")}</svg></div>` : "";
  const title = sale.isDefaultCustomer ? "زبون" : "عميل";
  const paymentLabel = sale.paymentMethod ? esc(sale.paymentMethod) : (Number(sale.remaining || 0) > 0 ? "آجل" : "نقداً");
  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>
    @page{size:80mm auto;margin:0}
    *{box-sizing:border-box}
    html,body{margin:0!important;padding:0!important;background:#fff;color:#111;font-family:Tahoma,Arial,"Noto Naskh Arabic",sans-serif}
    html{width:80mm} body{width:80mm;min-width:0;max-width:none;font-size:12px;-webkit-print-color-adjust:exact;print-color-adjust:exact}
    .receipt{width:74mm;max-width:100%;margin:0 auto!important;padding:2mm 0!important;direction:rtl;text-align:right}
    .header{text-align:center;padding:0 1mm 2mm}.brand-row{display:flex;align-items:center;justify-content:center;gap:5px}
    .logo{width:28px;height:28px;display:flex;align-items:center;justify-content:center;flex-shrink:0;font-size:17px;font-weight:900}.logo img{max-width:100%;max-height:100%;object-fit:contain}
    .brand{font-size:21px;font-weight:900;line-height:1.35}.subtitle{font-size:11px;font-weight:700;margin-top:2px}.contact{font-size:11px;font-weight:700;line-height:1.5;margin-top:2px}
    .rule,.dashed{border-top:1px dashed #111;margin:6px 0}.title{text-align:center;font-weight:900;font-size:18px;padding:2px 0;margin:5px auto;width:100%}
    .meta{font-size:11px;line-height:1.7}.meta-row{display:flex;gap:5px;justify-content:space-between;align-items:flex-start}.meta-row span{white-space:nowrap;font-weight:700}.meta-row b{font-weight:700;overflow-wrap:anywhere;text-align:left}
    .table{width:100%;border-collapse:collapse;table-layout:fixed;font-size:11px;margin-top:5px}.table thead{background:#dedede;color:#111}.table th{border:1px solid #111;font-weight:900;padding:6px 3px;text-align:center;white-space:normal;line-height:1.35}.table td{border:1px solid #111;padding:6px 3px;vertical-align:middle;text-align:center;line-height:1.45;overflow-wrap:anywhere}
    .table th:nth-child(1),.table td:nth-child(1){width:43%;text-align:right}.table th:nth-child(2),.table td:nth-child(2){width:13%}.table th:nth-child(3),.table td:nth-child(3){width:22%}.table th:nth-child(4),.table td:nth-child(4){width:22%}
    .product{font-size:12px;font-weight:800;text-align:right!important;word-break:normal;overflow-wrap:anywhere}.qty{font-size:11px;font-weight:700}.invoiceMoney{display:inline-block!important;direction:rtl!important;unicode-bidi:isolate!important;text-align:right!important;white-space:nowrap!important;writing-mode:horizontal-tb!important;font-variant-numeric:tabular-nums}
    .totals{margin-top:4px}.total-row{display:flex;justify-content:space-between;gap:5px;align-items:flex-start;margin:3px 0;font-size:11px;font-weight:700;line-height:1.5}.total-row .value{direction:rtl;unicode-bidi:isolate;text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums;display:inline-block}
    .count-row{font-size:11px;font-weight:800;margin:5px 0}.grand{border-bottom:1px dashed #111;padding:6px 0;font-size:14px;font-weight:900}.debt-new{font-weight:900;border-top:1px dashed #111;padding-top:5px;margin-top:5px}
    .barcode-wrap{margin-top:7px;padding-top:6px;text-align:center;break-inside:avoid;page-break-inside:avoid}.barcode{display:block;width:65mm;max-width:100%;height:38px;margin:0 auto}
    .footer{margin-top:7px;text-align:center;font-size:11px;font-weight:800;line-height:1.6}.end-thanks{display:flex;align-items:center;gap:7px;justify-content:center;font-size:11px;font-weight:900;margin-top:5px}.end-thanks:before,.end-thanks:after{content:"";height:1px;background:#111;flex:1}
    .keep{break-inside:avoid;page-break-inside:avoid}@media print{html,body{margin:0!important;padding:0!important}body{width:80mm!important}.receipt{margin:0 auto!important;padding:2mm 0!important}}
</style></head><body><main class="receipt">
      <header class="header"><div class="brand-row">${ps.showLogo ? `<div class="logo">${ps.logo && /^data:image\/(png|jpeg|webp);base64,/i.test(ps.logo) ? `<img src="${esc(ps.logo)}" alt="شعار المحل">` : "▰"}</div>` : ""}<div><div class="brand">${esc(ss.store_name || ps.shopName)}</div><div class="subtitle">${esc(ps.shopSubtitle || "للتجارة العامة")}</div></div></div>${ss.address ? `<div class="contact">📍 ${esc(ss.address).replace(/\n/g,"<br>")}</div>` : ""}${ss.phone ? `<div class="contact">☎ ${esc(ss.phone)}</div>` : ""}</header>
      <div class="rule"></div><div class="title">${title}</div>
      <section class="meta"><div class="meta-row"><span>رقم الفاتورة:</span><b>${esc(invoiceNumber)}</b></div>${ps.showDate ? `<div class="meta-row"><span>التاريخ:</span><b>${esc(dateText)}</b></div>` : ""}${!sale.isDefaultCustomer ? `<div class="meta-row"><span>العميل:</span><b>${esc(sale.customer || "")}</b></div>` : ""}${sale.customerPhone ? `<div class="meta-row"><span>الهاتف:</span><b>${esc(sale.customerPhone)}</b></div>` : ""}</section>
      <div class="dashed"></div>${ps.showItems ? `<table class="table"><thead><tr><th>المنتج</th><th>الكمية</th><th>السعر</th><th>الإجمالي</th></tr></thead><tbody>${rows}</tbody></table>` : ""}
      <div class="count-row">عدد المنتجات: ${productCount}</div>
      <div class="dashed"></div><section class="totals keep">${sale.isDefaultCustomer
        ? `<div class="total-row grand"><span>المجموع النهائي:</span><span class="value">${moneyHtml(sale.total)}</span></div>`
        : `<div class="total-row"><span>المجموع الفرعي:</span><span class="value">${moneyHtml(sale.subtotal)}</span></div>
           <div class="total-row"><span>المبلغ المدفوع:</span><span class="value">${moneyHtml(sale.paid)}</span></div>
           <div class="total-row"><span>المتبقي:</span><span class="value">${moneyHtml(sale.remaining)}</span></div>
           <div class="total-row grand"><span>المجموع النهائي:</span><span class="value">${moneyHtml(sale.total)}</span></div>
           <div class="total-row"><span>الدين السابق:</span><span class="value">${moneyHtml(sale.customerPreviousDebt)}</span></div>
           <div class="total-row debt-new"><span>الدين الجديد:</span><span class="value">${moneyHtml(sale.customerTotalDebt || (sale.customerPreviousDebt + sale.remaining))}</span></div>`
          }</section>
      ${barcode}<footer class="footer">${esc(String(ps.footer || "شكراً على زيارتكم")).replace(/\n/g,"<br>")}<div class="end-thanks">شكراً على زيارتكم</div></footer>
    </main></body></html>`;
}

let cachedPrintConfig = null;
let cachedPrintConfigAt = 0;
let cachedPrinterList = null;
let cachedPrinterListAt = 0;

async function getPrintConfig() {
  const now = Date.now();
  if (cachedPrintConfig && now - cachedPrintConfigAt < 15000) return cachedPrintConfig;
  const { api, apiEnabled } = await import("../api-client.js");
  let config = { print: {}, store: {} };
  if (apiEnabled()) {
    try {
      const cfg = await api('/settings');
      config = { print: cfg?.print || {}, store: cfg?.store || {} };
    } catch {}
  }
  cachedPrintConfig = config;
  cachedPrintConfigAt = now;
  return config;
}

async function getAvailablePrinters() {
  const now = Date.now();
  if (cachedPrinterList && now - cachedPrinterListAt < 30000) return cachedPrinterList;
  if (!window.desktopAPI?.getPrinters) return [];
  const list = await window.desktopAPI.getPrinters();
  cachedPrinterList = Array.isArray(list) ? list : [];
  cachedPrinterListAt = now;
  return cachedPrinterList;
}

export async function printInvoice(sale) {
  if (!window.desktopAPI?.printHtml) throw new Error("خدمة الطباعة في Desktop غير متاحة");
  const config = await getPrintConfig();
  const printSettings = { ...(config.print || {}), paper: "80mm" };
  const storeSettings = config.store || {};
  let printer = printSettings.printer || "";
  const list = await getAvailablePrinters();
  if (list.length) {
    if (printer && printer !== '__AUTO__' && !list.some(p => p.name === printer)) {
      printer = list.find(p => p.isDefault)?.name || list[0]?.name || '__AUTO__';
    }
    if (!printer || printer === '__AUTO__') printer = list.find(p => p.isDefault)?.name || list[0]?.name || '__AUTO__';
  } else {
    printer = printer || '__AUTO__';
  }

  const copies = Math.max(1, Number(printSettings.copies || 1));
  const html = buildInvoiceHtml(sale, printSettings, storeSettings);
  const directEnabled = printSettings.thermalDirect === true;
  const printMethod = directEnabled ? window.desktopAPI.printThermalHtml : window.desktopAPI.printHtml;
  if (directEnabled && typeof printMethod !== "function") throw new Error("محرك الطباعة الحرارية المباشرة غير متاح في هذا الإصدار.");
  const result = await printMethod({ html, deviceName: printer, copies, paper: "80mm", printWidthDots: 576 });
  if (!result?.ok) throw new Error(result?.error || "تعذرت طباعة الفاتورة");
  return result;
}
