
import React from "react";
import {
  code128Data,
  formatInvoiceNumber,
  money,
  normalizeInvoiceForDisplay,
  countDistinctInvoiceProducts
} from "../pos-utils.js";

import "./invoice-receipt-preview.css";

import { useShopName } from "../../useShopName.js";
export default function InvoiceReceiptPreview({
  sale = {},
  printSettings = {},
  storeSettings = {}
}) {
  const savedShopName = useShopName();
  const s = normalizeInvoiceForDisplay(sale);

  const ps = {
    showLogo: true,
    showInvoice: true,
    showDate: true,
    showItems: true,
    shopName: "",
    shopSubtitle: "نقطة بيع",
    address: "",
    phone: "",
    footer: "شكراً لتسوقكم معنا\nنتمنى لكم يوماً سعيداً",
    logo: "",
    barcodeEnabled: true,
    ...printSettings
  };

  const shopName =
    storeSettings.store_name || savedShopName || ps.shopName || "";

  const address = storeSettings.address || ps.address || "";
  const phone = storeSettings.phone || ps.phone || "";

  const date = new Date(s.createdAt);

  const dateText = Number.isNaN(date.getTime())
    ? ""
    : `${date.toLocaleDateString("ar-DZ")} ${date.toLocaleTimeString(
        "ar-DZ",
        { hour: "2-digit", minute: "2-digit" }
      )}`;

  const invoiceNumber = formatInvoiceNumber(s.invoice);
  const barcode = code128Data(invoiceNumber);
  const productCount = countDistinctInvoiceProducts(s.items || []);

  const customer = !s.isDefaultCustomer ? s.customer : null;
  const title = s.isDefaultCustomer ? "زبون" : "عميل";

  // المبالغ داخل جدول المنتجات: الرقم فقط دون العملة
  const moneyValue = (value) => (
    <span dir="ltr">{money(value)}</span>
  );

  // Keep the literal amount in an isolated RTL run, matching the printed Arabic receipt.
  const moneyTotal = (value) => (
    <bdi className="rpMoney" dir="rtl">{money(value)}دج</bdi>
  );
  const footerLines = String(ps.footer || "").split("\n");

  return (
    <div className="receiptPreview receipt80" dir="rtl">

      <div className="rpTop">
        {ps.showLogo && (
          <div className="rpLogo">
            {ps.logo &&
            /^data:image\/(png|jpeg|webp);base64,/i.test(ps.logo) ? (
              <img src={ps.logo} alt="شعار المحل" />
            ) : (
              <span>▰</span>
            )}
          </div>
        )}

        <div className="rpStore">{shopName}</div>
        <div className="rpPos">{ps.shopSubtitle || "نقطة بيع"}</div>

        {address && <div className="rpSmall">{address}</div>}
        {phone && <div className="rpSmall">☎ {phone}</div>}
      </div>

      <div className="rpDash" />

      <div className="rpTitle">{title}</div>

      <div className="rpMeta">
        {ps.showInvoice && (
          <div>
            <span>رقم الفاتورة:</span>
            <b>{invoiceNumber}</b>
          </div>
        )}

        {ps.showDate && (
          <div>
            <span>التاريخ:</span>
            <b>{dateText}</b>
          </div>
        )}

        {customer && (
          <div>
            <span>العميل:</span>
            <b>{customer}</b>
          </div>
        )}

        {s.customerPhone && (
          <div>
            <span>الهاتف:</span>
            <b>{s.customerPhone}</b>
          </div>
        )}
      </div>

      {ps.showItems && (
        <>
          <div className="rpDash" />

          <div className="rpTable">
            <div className="rpRow rpHead">
              <span>المنتج</span>
              <span>الكمية</span>
              <span>السعر</span>
              <span>الإجمالي</span>
            </div>

            {(s.items || []).map((item, idx) => (
              <div
                className="rpRow"
                key={
                  item.product_id ||
                  item.productId ||
                  item.id ||
                  idx
                }
              >
                <span className="rpName">
                  {item.name || "سلعة"}
                </span>

                <span className="rpQty">
                  {Number(item.quantity || 1)}
                </span>

                {moneyValue(item.price ?? item.unit_price)}

                {moneyValue(
                  (Number(item.price ?? item.unit_price) || 0) *
                  (Number(item.quantity) || 1)
                )}
              </div>
            ))}
          </div>
        </>
      )}

      <div className="rpCount">
        عدد المنتجات: {productCount}
      </div>

      <div className="rpDash" />

      <div className="rpTotals">
        {s.isDefaultCustomer ? (
          <div className="rpFinal">
            <span>المجموع النهائي:</span>
            {moneyTotal(s.total)}
          </div>
        ) : (
          <>
            <div>
              <span>المجموع الفرعي:</span>
              {moneyTotal(s.subtotal)}
            </div>

            <div>
              <span>المبلغ المدفوع:</span>
              {moneyTotal(s.paid)}
            </div>

            <div>
              <span>المتبقي:</span>
              {moneyTotal(s.remaining)}
            </div>

            <div className="rpFinal">
              <span>المجموع النهائي:</span>
              {moneyTotal(s.total)}
            </div>

            <div>
              <span>الدين السابق:</span>
              {moneyTotal(s.customerPreviousDebt)}
            </div>

            <div className="rpDebtNew">
              <span>الدين الجديد:</span>
              {moneyTotal(
                s.customerTotalDebt ||
                (s.customerPreviousDebt + s.remaining)
              )}
            </div>
          </>
        )}
      </div>

      {ps.barcodeEnabled && barcode.width > 0 && (
        <div className="rpBarcodeBox">
          <svg
            className="rpBarcode"
            viewBox={`0 0 ${barcode.width} 82`}
            preserveAspectRatio="xMidYMid meet"
            role="img"
            aria-label="باركود الفاتورة"
            shapeRendering="crispEdges"
          >
            <rect
              className="rpBarcodeBg"
              width={barcode.width}
              height="82"
            />

            {barcode.bars.map((b, idx) => (
              <rect
                className="rpBarcodeBar"
                key={`${b.x}-${idx}`}
                x={b.x}
                y="4"
                width={b.width}
                height="70"
              />
            ))}
          </svg>
        </div>
      )}

      <div className="rpThanks">
        {footerLines.map((line, i) => (
          <React.Fragment key={i}>
            {line}
            {i < footerLines.length - 1 ? <br /> : null}
          </React.Fragment>
        ))}

        <div>شكراً على زيارتكم</div>
      </div>

    </div>
  );
}
