export function validateSnapshotIntegrity(snapshot: Record<string, unknown>): string | null {
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const rows = (key: string) => Array.isArray(snapshot[key]) ? snapshot[key] as Record<string, unknown>[] : [];
  const ids = (key: string, list: Record<string, unknown>[], idKey = "id") => {
    const result = new Set<string>();
    for (const row of list) {
      const id = String(row[idKey] || "");
      if (!uuid.test(id) || result.has(id)) return null;
      result.add(id);
    }
    return result;
  };
  const categories = ids("categories", rows("categories"));
  const units = ids("units", rows("units"));
  const products = ids("products", rows("products"));
  const customers = ids("customers", rows("customers"));
  const sales = ids("sales", rows("sales"));
  const expenses = ids("expenses", rows("expenses"));
  const payments = ids("payments", rows("payments"));
  const returns = ids("returns", rows("returns"));
  const customerPayments = ids("customerPayments", rows("customerPayments"));
  const inventoryMovements = ids("inventoryMovements", rows("inventoryMovements"));
  const cashSessions = ids("cashSessions", rows("cashSessions"));
  const cashMovements = ids("cashMovements", rows("cashMovements"));
  const suppliers = ids("suppliers", rows("suppliers"));
  const supplierDebts = ids("supplierDebts", rows("supplierDebts"));
  const supplierPayments = ids("supplierPayments", rows("supplierPayments"));
  const saleRevisions = ids("saleRevisions", rows("saleRevisions"));
  const uniqueSets = [categories, units, products, customers, sales, expenses, payments, returns, customerPayments,
    inventoryMovements, cashSessions, cashMovements, suppliers, supplierDebts, supplierPayments, saleRevisions];
  if (uniqueSets.some(set => set === null)) return "توجد معرّفات مفقودة أو مكررة في النسخة.";
  const has = (set: Set<string> | null, value: unknown) => value == null || value === "" || Boolean(set?.has(String(value)));
  const requires = (set: Set<string> | null, value: unknown) => value != null && value !== "" && Boolean(set?.has(String(value)));
  for (const row of rows("products")) {
    if (!has(categories, row.category_id) || !has(units, row.unit_id)) return "مرجع تصنيف أو وحدة غير موجود لسلعة.";
  }
  const saleItems = new Set<string>();
  for (const sale of rows("sales")) {
    if (!has(customers, sale.customer_id)) return "مرجع زبون غير موجود في فاتورة.";
    if (!Array.isArray(sale.items)) return "عناصر فاتورة مفقودة.";
    for (const item of sale.items as Record<string, unknown>[]) {
      const id = String(item.id || "");
      if (!uuid.test(id) || saleItems.has(id) || !has(products, item.product_id))
        return "معرّف أو مرجع عنصر فاتورة غير صالح.";
      saleItems.add(id);
    }
  }
  for (const row of rows("payments")) if (!requires(sales, row.sale_id)) return "مرجع فاتورة غير موجود في تسديد.";
  const barcodeKeys = new Set<string>();
  for (const row of rows("productBarcodes")) {
    const key = String(row.product_id || "") + "|" + String(row.barcode || "");
    if (!requires(products, row.product_id) || !String(row.barcode || "").trim() || barcodeKeys.has(key))
      return "باركود مكرر أو مرتبط بسلعة غير موجودة.";
    barcodeKeys.add(key);
  }
  for (const row of rows("returns")) {
    if (!requires(sales, row.sale_id) || !has(customers, row.customer_id) || !Array.isArray(row.items))
      return "مرجع أو عناصر إرجاع غير صالحة.";
    for (const item of row.items as Record<string, unknown>[]) {
      if (!saleItems.has(String(item.sale_item_id || "")) || !has(products, item.product_id))
        return "مرجع عنصر فاتورة غير موجود في الإرجاع.";
    }
  }
  for (const row of rows("customerPayments")) {
    if (!requires(customers, row.customer_id) || !Array.isArray(row.allocations)) return "مرجع أو توزيعات تسديد زبون غير صالحة.";
    for (const allocation of row.allocations as Record<string, unknown>[]) {
      if (!requires(sales, allocation.sale_id)) return "مرجع فاتورة غير موجود في توزيع تسديد زبون.";
    }
  }
  for (const row of rows("inventoryMovements")) if (!requires(products, row.product_id)) return "مرجع سلعة غير موجود في حركة مخزون.";
  for (const row of rows("cashMovements")) if (!has(cashSessions, row.session_id)) return "مرجع جلسة نقدية غير موجود في حركة صندوق.";
  for (const row of rows("supplierDebts")) if (!requires(suppliers, row.supplier_id)) return "مرجع مورد غير موجود في دين مورد.";
  for (const row of rows("supplierPayments")) if (!requires(suppliers, row.supplier_id)) return "مرجع مورد غير موجود في تسديد مورد.";
  for (const row of rows("saleRevisions")) if (!requires(sales, row.sale_id)) return "مرجع فاتورة غير موجود في سجل تعديل.";
  for (const row of rows("productBarcodes")) if (!has(products, row.product_id)) return "مرجع سلعة غير موجود في باركود.";
  for (const row of rows("favoriteProducts")) {
    const product = row.product && typeof row.product === "object" ? row.product as Record<string, unknown> : {};
    if (!requires(products, product.id)) return "مرجع سلعة غير موجود في المفضلة.";
  }
  return null;
}
