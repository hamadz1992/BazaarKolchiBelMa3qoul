import test from "node:test";
import assert from "node:assert/strict";
import { buildInvoiceHtml } from "../src/pos/pos-print.js";

const sale = {
  invoice: "123",
  createdAt: "2026-09-12T10:30:00Z",
  customer: "أحمد",
  isDefaultCustomer: false,
  items: [{ name: "حليب", quantity: 2, price: 100 }],
  subtotal: 200,
  discount: 20,
  total: 180,
  paid: 100,
  remaining: 80,
  customerPreviousDebt: 50,
  customerTotalDebt: 130,
};

test("invoice renderer is fixed to 80mm and preserves RTL, financial fields and barcode", () => {
  const html = buildInvoiceHtml(
    sale,
    { paper: "58mm", barcodeEnabled: true, footer: "شكراً لكم\nنتمنى لكم يوماً سعيداً" },
    { store_name: "بازار كلشي بالمعقول", address: "جيجل", phone: "0550000000" }
  );

  assert.match(html, /<html lang="ar" dir="rtl">/);
  assert.match(html, /charset="utf-8"/);
  assert.match(html, /@page\{size:80mm auto;margin:0\}/);
  assert.match(html, /width:74mm/);
  assert.match(html, /بازار كلشي بالمعقول/);
  assert.match(html, /حليب/);
  assert.match(html, /رقم الفاتورة:/);
  assert.match(html, /المجموع الفرعي/);
  assert.match(html, /التخفيض/);
  assert.match(html, /المجموع النهائي/);
  assert.match(html, /المبلغ المدفوع/);
  assert.match(html, /المتبقي \(دين\)/);
  assert.match(html, /الدين السابق/);
  assert.match(html, /إجمالي الدين/);
  assert.match(html, /class="barcode"/);
  assert.match(html, /شكراً لكم<br>نتمنى لكم يوماً سعيداً/);
  assert.doesNotMatch(html, /58mm|A4/);
});

test("receipt HTML escapes user-provided values", () => {
  const html = buildInvoiceHtml({
    ...sale,
    customer: '<script>alert("x")</script>',
    items: [{ name: "<b>danger</b>", quantity: 1, price: 10 }],
  });
  assert.doesNotMatch(html, /<script>alert/);
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /&lt;b&gt;danger&lt;\/b&gt;/);
});
