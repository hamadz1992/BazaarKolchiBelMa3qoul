import { validateSnapshotIntegrity } from "./snapshot-validation.ts";

const ids = {
  category: "10000000-0000-4000-8000-000000000001",
  unit: "20000000-0000-4000-8000-000000000001",
  product: "30000000-0000-4000-8000-000000000001",
  customer: "40000000-0000-4000-8000-000000000001",
  sale: "50000000-0000-4000-8000-000000000001",
  saleItem: "60000000-0000-4000-8000-000000000001",
  payment: "70000000-0000-4000-8000-000000000001",
  supplier: "80000000-0000-4000-8000-000000000001",
  supplierDebt: "90000000-0000-4000-8000-000000000001"
};

function validSnapshot(): any {
  return {
    categories: [{ id: ids.category }],
    units: [{ id: ids.unit }],
    products: [{ id: ids.product, category_id: ids.category, unit_id: ids.unit }],
    customers: [{ id: ids.customer }],
    sales: [{ id: ids.sale, customer_id: ids.customer, items: [{ id: ids.saleItem, product_id: ids.product }] }],
    expenses: [],
    payments: [{ id: ids.payment, sale_id: ids.sale }],
    returns: [],
    customerPayments: [],
    inventoryMovements: [{ id: "a0000000-0000-4000-8000-000000000001", product_id: ids.product }],
    cashSessions: [{ id: "b0000000-0000-4000-8000-000000000001" }],
    cashMovements: [],
    suppliers: [{ id: ids.supplier }],
    supplierDebts: [{ id: ids.supplierDebt, supplier_id: ids.supplier }],
    supplierPayments: [],
    saleRevisions: [],
    productBarcodes: [{ product_id: ids.product, barcode: "123456789" }],
    favoriteProducts: [{ user_id: "c0000000-0000-4000-8000-000000000001", product: { id: ids.product } }]
  };
}

Deno.test("accepts a complete snapshot with valid IDs and foreign keys", () => {
  if (validateSnapshotIntegrity(validSnapshot()) !== null) throw new Error("valid snapshot was rejected");
});

Deno.test("rejects duplicate entity identifiers", () => {
  const snapshot = validSnapshot();
  snapshot.products.push({ ...snapshot.products[0] });
  if (!validateSnapshotIntegrity(snapshot)) throw new Error("duplicate product id was accepted");
});

Deno.test("rejects orphaned sale payment references", () => {
  const snapshot = validSnapshot();
  snapshot.payments[0].sale_id = "d0000000-0000-4000-8000-000000000001";
  if (!validateSnapshotIntegrity(snapshot)) throw new Error("orphan payment reference was accepted");
});

Deno.test("rejects return items that reference missing sale items", () => {
  const snapshot = validSnapshot();
  snapshot.returns.push({
    id: "e0000000-0000-4000-8000-000000000001",
    sale_id: ids.sale,
    customer_id: ids.customer,
    items: [{ sale_item_id: "f0000000-0000-4000-8000-000000000001", product_id: ids.product }]
  });
  if (!validateSnapshotIntegrity(snapshot)) throw new Error("orphan return item was accepted");
});

Deno.test("rejects supplier ledger rows with missing supplier references", () => {
  const snapshot = validSnapshot();
  snapshot.supplierDebts[0].supplier_id = "f0000000-0000-4000-8000-000000000001";
  if (!validateSnapshotIntegrity(snapshot)) throw new Error("orphan supplier debt was accepted");
});
