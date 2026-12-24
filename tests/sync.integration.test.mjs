import assert from 'node:assert/strict';
import test from 'node:test';
import crypto from 'node:crypto';

const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl) throw new Error('TEST_DATABASE_URL is required for sync integration tests');
process.env.DATABASE_URL = databaseUrl;

const { query, pool } = await import('../server/db.mjs');
const { applySyncOperation } = await import('../server/sync.mjs');
const { createSale } = await import('../server/sales.mjs');
const { getMobileChanges } = await import('../server/mobile-sync.mjs');

const tag = `SYNC-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
let productId;
let saleId;
let relayProductId;
const relayDeleteProductIds = [];
const relayDeleteOperationIds = [];
let relayCustomerId;
let relayCreateProductId;
let relaySupplierId;
let relaySupplierDebtId;
let relaySupplierPaymentId;
const collisionSaleIds = [];
const collisionCustomerIds = [];
const collisionOperationIds = [];
const operationId = `${tag}-SALE`;

async function cleanup() {
  await query('BEGIN');
  try {
    if (saleId) {
      await query(`DELETE FROM audit_logs WHERE entity_type='sale' AND entity_id=$1`, [saleId]);
      await query(`DELETE FROM payments WHERE sale_id=$1`, [saleId]);
      await query(`DELETE FROM sale_items WHERE sale_id=$1`, [saleId]);
      await query(`DELETE FROM sale_revisions WHERE sale_id=$1`, [saleId]);
      await query(`DELETE FROM sales WHERE id=$1`, [saleId]);
    }
    for (const id of collisionSaleIds) {
      await query(`DELETE FROM audit_logs WHERE entity_type='sale' AND entity_id=$1`, [id]);
      await query('DELETE FROM customer_payments WHERE source_sale_id=$1', [id]);
      await query('DELETE FROM payments WHERE sale_id=$1', [id]);
      await query('DELETE FROM sale_items WHERE sale_id=$1', [id]);
      await query('DELETE FROM sale_revisions WHERE sale_id=$1', [id]);
      await query('DELETE FROM sales WHERE id=$1', [id]);
    }
    for (const id of collisionCustomerIds) {
      await query('DELETE FROM customer_payments WHERE customer_id=$1', [id]);
      await query('DELETE FROM customers WHERE id=$1', [id]);
    }
    for (const id of collisionOperationIds) {
      await query('DELETE FROM sync_events WHERE device_id=$1 AND operation_id=$2', [tag, id]);
    }
    await query(`DELETE FROM sync_events WHERE device_id=$1 OR operation_id=$2`, [tag, operationId]);
    if (relayCustomerId) await query('DELETE FROM customers WHERE id=$1', [relayCustomerId]);
    if (relaySupplierId) {
      await query('DELETE FROM supplier_payments WHERE supplier_id=$1',[relaySupplierId]);
      await query('DELETE FROM supplier_debts WHERE supplier_id=$1',[relaySupplierId]);
      await query('DELETE FROM suppliers WHERE id=$1',[relaySupplierId]);
    }
    if (relayCreateProductId) {
      await query('DELETE FROM stock_movements WHERE product_id=$1', [relayCreateProductId]);
      await query('DELETE FROM products WHERE id=$1', [relayCreateProductId]);
    }
    for (const operation of relayDeleteOperationIds) await query('DELETE FROM sync_events WHERE device_id=$1 AND operation_id=$2', [tag, operation]);
    for (const id of relayDeleteProductIds) {
      await query('DELETE FROM stock_movements WHERE product_id=$1', [id]);
      await query('DELETE FROM products WHERE id=$1', [id]);
    }
    if (relayProductId) {
      await query('DELETE FROM stock_movements WHERE product_id=$1', [relayProductId]);
      await query('DELETE FROM products WHERE id=$1', [relayProductId]);
    }
    if (productId) {
      await query('DELETE FROM stock_movements WHERE product_id=$1', [productId]);
      await query('DELETE FROM products WHERE id=$1', [productId]);
    }
    await query('COMMIT');
  } catch (error) {
    await query('ROLLBACK');
    throw error;
  } finally {
    await pool.end();
  }
}

test('concurrent identical sync operations apply the sale exactly once', async () => {
  const product = (await query(`
    INSERT INTO products(name,barcode,purchase_price,sale_price,current_stock,minimum_stock,active)
    VALUES($1,$2,10,100,1,0,true) RETURNING id`, [`${tag}-product`, `${tag}-barcode`])).rows[0];
  productId = product.id;

  const payload = {
    invoiceNumber: `${tag}-ignored`,
    items: [{ productId, quantity: 1, price: 100, itemType: 'product' }],
    paid: 100,
    discount: 0,
    paymentMethod: 'cash',
  };

  const results = await Promise.all([
    applySyncOperation({ deviceId: tag, operationId, entityType: 'sale', payload, userId: null }),
    applySyncOperation({ deviceId: tag, operationId, entityType: 'sale', payload, userId: null }),
  ]);

  const applied = results.filter(r => r.data.applied);
  const duplicates = results.filter(r => r.data.duplicate);
  assert.equal(applied.length, 1);
  assert.equal(duplicates.length, 1);
  assert.equal(duplicates[0].data.entityId, applied[0].data.entityId);

  saleId = applied[0].data.entityId;
  const saleCount = Number((await query(`SELECT COUNT(*) n FROM sales WHERE id=$1`, [saleId])).rows[0].n);
  assert.equal(saleCount, 1);

  const event = (await query(`SELECT status,entity_id,result FROM sync_events WHERE device_id=$1 AND operation_id=$2`, [tag, operationId])).rows[0];
  assert.equal(event.status, 'applied');
  assert.equal(String(event.entity_id), String(applied[0].data.entityId));
  assert(event.result);

  const stock = Number((await query('SELECT current_stock FROM products WHERE id=$1', [productId])).rows[0].current_stock);
  assert.equal(stock, 0);
});


test('relay product and customer update operations persist changes exactly once', async () => {
  const product = (await query(`
    INSERT INTO products(name,barcode,purchase_price,sale_price,current_stock,minimum_stock,active)
    VALUES($1,$2,10,100,3,0,true) RETURNING id`, [`${tag}-relay-product`, `${tag}-relay-barcode`])).rows[0];
  relayProductId = product.id;

  const customer = (await query(`
    INSERT INTO customers(name,phone,address,note,active)
    VALUES($1,$2,$3,$4,true) RETURNING id`,
    [`${tag}-relay-customer`, '0550000000', 'old address', 'old note'])).rows[0];
  relayCustomerId = customer.id;

  const productOperationId = `${tag}-PRODUCT-UPDATE`;
  const productPayload = {
    id: relayProductId,
    name: `${tag}-relay-product-updated`,
    barcode: `${tag}-relay-barcode-updated`,
    purchasePrice: 12,
    salePrice: 125,
    stock: 3,
    minimumStock: 1,
    active: true,
  };
  const productResult = await applySyncOperation({
    deviceId: tag, operationId: productOperationId,
    entityType: 'product_update', payload: productPayload, userId: null,
  });
  assert.equal(productResult.data.applied, true);
  const productRetry = await applySyncOperation({
    deviceId: tag, operationId: productOperationId,
    entityType: 'product_update', payload: productPayload, userId: null,
  });
  assert.equal(productRetry.data.duplicate, true);
  const savedProduct = (await query(
    'SELECT name,barcode,purchase_price,sale_price,current_stock,minimum_stock FROM products WHERE id=$1',
    [relayProductId])).rows[0];
  assert.equal(savedProduct.name, productPayload.name);
  assert.equal(savedProduct.barcode, productPayload.barcode);
  assert.equal(Number(savedProduct.purchase_price), 12);
  assert.equal(Number(savedProduct.sale_price), 125);
  assert.equal(Number(savedProduct.current_stock), 3);
  assert.equal(Number(savedProduct.minimum_stock), 1);

  const customerOperationId = `${tag}-CUSTOMER-UPDATE`;
  const customerPayload = {
    id: relayCustomerId,
    name: `${tag}-relay-customer-updated`,
    phone: '0661112233',
    address: 'new address',
    note: 'updated from mobile relay',
  };
  const customerResult = await applySyncOperation({
    deviceId: tag, operationId: customerOperationId,
    entityType: 'customer_update', payload: customerPayload, userId: null,
  });
  assert.equal(customerResult.data.applied, true);
  const customerRetry = await applySyncOperation({
    deviceId: tag, operationId: customerOperationId,
    entityType: 'customer_update', payload: customerPayload, userId: null,
  });
  assert.equal(customerRetry.data.duplicate, true);
  const savedCustomer = (await query(
    'SELECT name,phone,address,note FROM customers WHERE id=$1',
    [relayCustomerId])).rows[0];
  assert.equal(savedCustomer.name, customerPayload.name);
  assert.equal(savedCustomer.phone, customerPayload.phone);
  assert.equal(savedCustomer.address, customerPayload.address);
  assert.equal(savedCustomer.note, customerPayload.note);
});



test('relay product create reconciles an existing stable product ID instead of failing the primary key', async () => {
  relayCreateProductId = crypto.randomUUID();
  await query(`
    INSERT INTO products(id,name,barcode,purchase_price,sale_price,current_stock,minimum_stock,active)
    VALUES($1,$2,$3,10,50,1,0,true)`,
    [relayCreateProductId, `${tag}-existing-product`, `${tag}-existing-barcode`]);

  const operation = `${tag}-PRODUCT-CREATE-UPSERT`;
  const payload = {
    id: relayCreateProductId,
    name: `${tag}-mobile-product`,
    barcode: `${tag}-mobile-barcode`,
    purchasePrice: 15,
    salePrice: 75,
    stock: 4,
    minimumStock: 1,
    active: true,
  };
  const first = await applySyncOperation({
    deviceId: tag, operationId: operation,
    entityType: 'product', payload, userId: null,
  });
  assert.equal(first.data.applied, true);
  assert.equal(String(first.data.entityId), relayCreateProductId);

  const retry = await applySyncOperation({
    deviceId: tag, operationId: operation,
    entityType: 'product', payload, userId: null,
  });
  assert.equal(retry.data.duplicate, true);

  const saved = (await query(
    'SELECT name,barcode,purchase_price,sale_price,current_stock,minimum_stock FROM products WHERE id=$1',
    [relayCreateProductId])).rows[0];
  assert.equal(saved.name, payload.name);
  assert.equal(saved.barcode, payload.barcode);
  assert.equal(Number(saved.purchase_price), 15);
  assert.equal(Number(saved.sale_price), 75);
  assert.equal(Number(saved.current_stock), 4);
  assert.equal(Number(saved.minimum_stock), 1);
});


test('offline-created product keeps its client UUID and can be sold after reconnect sync', async () => {
  const offlineProductId = crypto.randomUUID();
  const createOperationId = `${tag}-OFFLINE-PRODUCT-${crypto.randomBytes(3).toString('hex')}`;
  const saleOperationId = `${tag}-OFFLINE-SALE-${crypto.randomBytes(3).toString('hex')}`;
  let offlineSaleId;
  try {
    const productPayload = {
      id: offlineProductId,
      name: `${tag}-offline-product`,
      barcode: `${tag}-offline-barcode`,
      purchasePrice: 10,
      salePrice: 80,
      stock: 2,
      minimumStock: 0,
      active: true,
    };
    const created = await applySyncOperation({
      deviceId: tag, operationId: createOperationId,
      entityType: 'product', payload: productPayload, userId: null,
    });
    assert.equal(created.data.applied, true);
    assert.equal(String(created.data.entityId), offlineProductId);

    const savedProduct = (await query(
      'SELECT id,current_stock,sale_price FROM products WHERE id=$1',
      [offlineProductId]
    )).rows[0];
    assert.equal(String(savedProduct.id), offlineProductId);
    assert.equal(Number(savedProduct.current_stock), 2);

    const sold = await applySyncOperation({
      deviceId: tag, operationId: saleOperationId,
      entityType: 'sale', userId: null,
      payload: {
        items: [{ productId: offlineProductId, quantity: 1, price: 80, itemType: 'product' }],
        paid: 80, discount: 0, paymentMethod: 'cash',
      },
    });
    assert.equal(sold.data.applied, true);
    offlineSaleId = sold.data.entityId;

    const saleItem = (await query(
      'SELECT product_id,quantity FROM sale_items WHERE sale_id=$1',
      [offlineSaleId]
    )).rows[0];
    assert.equal(String(saleItem.product_id), offlineProductId);
    assert.equal(Number(saleItem.quantity), 1);
    const remainingStock = Number((await query(
      'SELECT current_stock FROM products WHERE id=$1', [offlineProductId]
    )).rows[0].current_stock);
    assert.equal(remainingStock, 1);
  } finally {
    if (offlineSaleId) {
      await query("DELETE FROM audit_logs WHERE entity_type='sale' AND entity_id=$1", [offlineSaleId]);
      await query('DELETE FROM customer_payments WHERE source_sale_id=$1', [offlineSaleId]);
      await query('DELETE FROM payments WHERE sale_id=$1', [offlineSaleId]);
      await query('DELETE FROM sale_items WHERE sale_id=$1', [offlineSaleId]);
      await query('DELETE FROM sale_revisions WHERE sale_id=$1', [offlineSaleId]);
      await query('DELETE FROM sales WHERE id=$1', [offlineSaleId]);
    }
    await query('DELETE FROM sync_events WHERE device_id=$1 AND operation_id IN ($2,$3)', [tag, createOperationId, saleOperationId]);
    await query('DELETE FROM stock_movements WHERE product_id=$1', [offlineProductId]);
    await query('DELETE FROM products WHERE id=$1', [offlineProductId]);
  }
});


test('relay product deletion is idempotent and preserves historical products as inactive', async () => {
  const hardId = crypto.randomUUID();
  const softId = crypto.randomUUID();
  const hardOperation = `${tag}-PRODUCT-DELETE-HARD`;
  const softOperation = `${tag}-PRODUCT-DELETE-SOFT`;
  relayDeleteProductIds.push(hardId, softId);
  relayDeleteOperationIds.push(hardOperation, softOperation);
  await query(`
    INSERT INTO products(id,name,barcode,purchase_price,sale_price,current_stock,minimum_stock,active)
    VALUES($1,$2,$3,10,50,0,0,true)`,
    [hardId, `${tag}-delete-hard`, `${tag}-delete-hard-barcode`]);
  const hardResult = await applySyncOperation({ deviceId: tag, operationId: hardOperation, entityType: 'product_delete', payload: { id: hardId }, userId: null });
  assert.equal(hardResult.data.applied, true);
  assert.equal(hardResult.data.entity.deleted, 'hard');
  const hardRetry = await applySyncOperation({ deviceId: tag, operationId: hardOperation, entityType: 'product_delete', payload: { id: hardId }, userId: null });
  assert.equal(hardRetry.data.duplicate, true);
  assert.equal(Number((await query('SELECT COUNT(*) n FROM products WHERE id=$1', [hardId])).rows[0].n), 0);
  await query(`
    INSERT INTO products(id,name,barcode,purchase_price,sale_price,current_stock,minimum_stock,active)
    VALUES($1,$2,$3,10,50,2,0,true)`,
    [softId, `${tag}-delete-soft`, `${tag}-delete-soft-barcode`]);
  await query(`
    INSERT INTO stock_movements(product_id,type,quantity,note)
    VALUES($1,'OPENING',2,$2)`, [softId, `${tag}-historical-movement`]);
  const softResult = await applySyncOperation({ deviceId: tag, operationId: softOperation, entityType: 'product_delete', payload: { id: softId }, userId: null });
  assert.equal(softResult.data.applied, true);
  assert.equal(softResult.data.entity.deleted, 'soft');
  const saved = (await query('SELECT active,barcode FROM products WHERE id=$1', [softId])).rows[0];
  assert.equal(saved.active, false);
  assert.equal(saved.barcode, null);
  const softRetry = await applySyncOperation({ deviceId: tag, operationId: softOperation, entityType: 'product_delete', payload: { id: softId }, userId: null });
  assert.equal(softRetry.data.duplicate, true);
});

test('relay credit sale remaps a colliding sale item ID without overwriting the earlier sale', async () => {
  const customer = (await query(`
    INSERT INTO customers(name,phone,address,note,active)
    VALUES($1,$2,$3,$4,true) RETURNING id`,
    [`${tag}-credit-customer`, '0551112233', 'test address', 'credit collision test'])).rows[0];
  collisionCustomerIds.push(customer.id);

  const sharedItemId = crypto.randomUUID();
  const previousSale = (await query(`
    INSERT INTO sales(id,invoice_number,payment_method,subtotal,discount,total,paid,change_amount,status)
    VALUES($1,$2,'cash',10,0,10,10,0,'completed') RETURNING id`,
    [crypto.randomUUID(), `${tag}-previous-sale`])).rows[0];
  collisionSaleIds.push(previousSale.id);
  await query(`
    INSERT INTO sale_items(id,sale_id,product_id,product_name,barcode,unit_price,purchase_price,quantity,line_total,item_type)
    VALUES($1,$2,NULL,$3,NULL,10,0,1,10,'direct_amount')`,
    [sharedItemId, previousSale.id, `${tag}-previous-item`]);

  const operation = `${tag}-CREDIT-SALE-ITEM-COLLISION`;
  collisionOperationIds.push(operation);
  const result = await applySyncOperation({
    deviceId: tag,
    operationId: operation,
    entityType: 'sale',
    userId: null,
    payload: {
      customerId: customer.id,
      items: [{ id: sharedItemId, itemType: 'direct_amount', name: 'مبلغ مباشر', quantity: 1, price: 15 }],
      paid: 0,
      paymentMethod: 'credit',
      payments: [{ method: 'credit', amount: 0 }],
    },
  });

  assert.equal(result.data.applied, true);
  const newSaleId = result.data.entityId;
  collisionSaleIds.push(newSaleId);

  const oldItem = (await query('SELECT id,sale_id FROM sale_items WHERE id=$1', [sharedItemId])).rows[0];
  assert.equal(String(oldItem.sale_id), String(previousSale.id));

  const newItems = (await query('SELECT id,sale_id FROM sale_items WHERE sale_id=$1', [newSaleId])).rows;
  assert.equal(newItems.length, 1);
  assert.notEqual(String(newItems[0].id), sharedItemId);

  const savedSale = (await query('SELECT customer_id,total,paid FROM sales WHERE id=$1', [newSaleId])).rows[0];
  assert.equal(String(savedSale.customer_id), String(customer.id));
  assert.equal(Number(savedSale.total), 15);
  assert.equal(Number(savedSale.paid), 0);
});

test('supplier creation, debt and payment relay operations are idempotent and enforce balance atomically', async () => {
  relaySupplierId = crypto.randomUUID();
  relaySupplierDebtId = crypto.randomUUID();
  relaySupplierPaymentId = crypto.randomUUID();
  const created = await applySyncOperation({
    deviceId: tag, operationId: `${tag}-SUPPLIER-CREATE`, entityType: 'supplier',
    payload: { id: relaySupplierId, name: `${tag}-supplier`, phone: '0550000000' }, userId: null,
  });
  assert.equal(created.data.applied, true);
  assert.equal(String(created.data.entityId), relaySupplierId);

  const debtPayload = { id: relaySupplierDebtId, supplierId: relaySupplierId, amount: 1200, note: 'initial supplier debt' };
  const debt = await applySyncOperation({
    deviceId: tag, operationId: `${tag}-SUPPLIER-DEBT`, entityType: 'supplier_debt', payload: debtPayload, userId: null,
  });
  assert.equal(debt.data.applied, true);
  const debtRetry = await applySyncOperation({
    deviceId: tag, operationId: `${tag}-SUPPLIER-DEBT`, entityType: 'supplier_debt', payload: debtPayload, userId: null,
  });
  assert.equal(debtRetry.data.duplicate, true);

  const paymentPayload = { id: relaySupplierPaymentId, supplierId: relaySupplierId, amount: 500, note: 'partial payment' };
  const payment = await applySyncOperation({
    deviceId: tag, operationId: `${tag}-SUPPLIER-PAYMENT`, entityType: 'supplier_payment', payload: paymentPayload, userId: null,
  });
  assert.equal(payment.data.applied, true);
  const balance = Number((await query(`
    SELECT (SELECT COALESCE(SUM(amount),0) FROM supplier_debts WHERE supplier_id=$1 AND status='active')
         - (SELECT COALESCE(SUM(amount),0) FROM supplier_payments WHERE supplier_id=$1 AND status='active') AS balance
  `, [relaySupplierId])).rows[0].balance);
  assert.equal(balance, 700);

  await assert.rejects(
    applySyncOperation({
      deviceId: tag, operationId: `${tag}-SUPPLIER-OVERPAY`, entityType: 'supplier_payment',
      payload: { id: crypto.randomUUID(), supplierId: relaySupplierId, amount: 900, note: 'must be rejected' }, userId: null,
    }),
    /قيمة التسديد أكبر من الدين المتبقي/
  );
  const paymentCount = Number((await query('SELECT COUNT(*) n FROM supplier_payments WHERE supplier_id=$1',[relaySupplierId])).rows[0].n);
  assert.equal(paymentCount, 1);
});


test('cloud relay preserves and validates cash and non-cash return settlement methods', async () => {
  const { normalizeRelayOperation } = await import('../server/cloud-account-sync.mjs');
  const cases = [
    { method: 'cash', suffix: 'CASH', label: 'رد نقدي' },
    { method: 'card', suffix: 'CARD', label: 'البطاقة' },
    { method: 'transfer', suffix: 'TRANSFER', label: 'التحويل' },
  ];
  const created = [];
  try {
    for (const item of cases) {
      const productId = crypto.randomUUID();
      await query(`INSERT INTO products(id,name,barcode,purchase_price,sale_price,current_stock,minimum_stock,active)
        VALUES($1,$2,$3,10,100,1,0,true)`, [productId, `${tag}-return-${item.suffix}`, `${tag}-return-${item.suffix}-barcode`]);
      const saleOperationId = `${tag}-RETURN-SALE-${item.suffix}`;
      const sale = (await applySyncOperation({
        deviceId: tag, operationId: saleOperationId, entityType: 'sale', userId: null,
        payload: {
          items: [{ productId, name: `${tag}-return-${item.suffix}`, quantity: 1, price: 100, purchasePrice: 10, itemType: 'product' }],
          paid: 100, paymentMethod: item.method,
          payments: [{ method: item.method, amount: 100 }],
        },
      })).data.entity;
      const saleId = sale.id;
      const saleItem = (await query('SELECT id FROM sale_items WHERE sale_id=$1', [saleId])).rows[0];
      created.push({ saleId, productId, returnId: null });

      const returnId = crypto.randomUUID();
      const normalized = normalizeRelayOperation({
        entity_type: 'return', event_type: 'return.created',
        payload: {
          saleId, refundMethod: item.method,
          return: { id: returnId, sale_id: saleId, reason: `relay ${item.suffix}`, refund_method: item.method },
          items: [{ saleItemId: saleItem.id, quantity: 1 }],
        },
      });
      assert.equal(normalized.payload.refundMethod, item.method);
      const applied = await applySyncOperation({
        deviceId: tag, operationId: `${tag}-RETURN-${item.suffix}`,
        entityType: normalized.entityType, payload: normalized.payload, userId: null,
      });
      assert.equal(applied.data.applied, true);
      assert.equal(applied.data.entity.refund_method, item.method);
      created[created.length - 1].returnId = returnId;

      const saved = (await query('SELECT reason,total FROM returns WHERE id=$1', [returnId])).rows[0];
      assert.match(saved.reason, new RegExp(item.label));
      assert.equal(Number(saved.total), 100);
    }
    assert.throws(() => normalizeRelayOperation({
      entity_type: 'return', payload: { saleId: crypto.randomUUID(), return: { id: crypto.randomUUID() }, items: [] },
    }), /supported refund method/);
    assert.throws(() => normalizeRelayOperation({
      entity_type: 'return', payload: { refundMethod: 'bitcoin', saleId: crypto.randomUUID(), return: { id: crypto.randomUUID() }, items: [] },
    }), /supported refund method/);
  } finally {
    for (const row of created) {
      if (row.returnId) {
        await query('DELETE FROM audit_logs WHERE entity_type=$1 AND entity_id=$2', ['return', row.returnId]);
        await query('DELETE FROM return_items WHERE return_id=$1', [row.returnId]);
        await query('DELETE FROM returns WHERE id=$1', [row.returnId]);
        await query('DELETE FROM cash_movements WHERE reference_type=$1 AND reference_id=$2', ['return', row.returnId]);
      }
      await query('DELETE FROM stock_movements WHERE product_id=$1', [row.productId]);
      await query('DELETE FROM audit_logs WHERE entity_type=$1 AND entity_id=$2', ['sale', row.saleId]);
      await query('DELETE FROM payments WHERE sale_id=$1', [row.saleId]);
      await query('DELETE FROM sale_items WHERE sale_id=$1', [row.saleId]);
      await query('DELETE FROM sale_revisions WHERE sale_id=$1', [row.saleId]);
      await query('DELETE FROM sales WHERE id=$1', [row.saleId]);
      await query('DELETE FROM products WHERE id=$1', [row.productId]);
      await query('DELETE FROM sync_events WHERE device_id=$1 AND operation_id LIKE $2', [tag, `${tag}-RETURN-%`]);
    }
  }
});


test('incremental mobile sync requires a full snapshot after payment or return ledger audit changes', async () => {
  const cursor = new Date(Date.now() - 60_000).toISOString();
  const paymentId = crypto.randomUUID();
  const returnId = crypto.randomUUID();
  await query(`
    INSERT INTO audit_logs(user_id,action,entity_type,entity_id,payload)
    VALUES
      (NULL,'CUSTOMER_PAYMENT_UPDATE','customer_payment',$1,$3::jsonb),
      (NULL,'SALE_RETURN','return',$2,$3::jsonb)
  `, [paymentId, returnId, JSON.stringify({ testTag: tag })]);

  const changes = await getMobileChanges({
    since: new Date(cursor).toISOString(),
    limit: 100,
    can: permission => ['customers.view','reports.view','sales.view'].includes(permission),
  });
  assert.equal(changes.mode, 'incremental');
  assert.equal(changes.fullSyncRequired, true, `expected ledger fallback: ${changes.fullSyncReason}`);
});


test('relay sale applies against an inactive historical product without reactivating it', async () => {
  const inactiveProductId = crypto.randomUUID();
  const operation = `${tag}-INACTIVE-HISTORICAL-SALE`;
  let inactiveSaleId;
  await query(`
    INSERT INTO products(id,name,barcode,purchase_price,sale_price,current_stock,minimum_stock,active)
    VALUES($1,$2,NULL,12,55,3,0,false)
  `, [inactiveProductId, `${tag}-inactive-historical-product`]);
  try {
    await assert.rejects(
      createSale({
        items: [{ productId: inactiveProductId, name: 'historical product', quantity: 1, price: 55, itemType: 'product' }],
        paid: 55, paymentMethod: 'cash'
      }),
      /المنتج غير موجود/
    );

    const applied = await applySyncOperation({
      deviceId: tag,
      operationId: operation,
      entityType: 'sale',
      userId: null,
      payload: {
        id: crypto.randomUUID(),
        invoiceNumber: `${tag}-inactive-invoice`,
        items: [{
          productId: inactiveProductId,
          name: `${tag}-inactive-historical-product`,
          quantity: 1,
          price: 999,
          purchasePrice: 999,
          itemType: 'product'
        }],
        paid: 55,
        discount: 0,
        paymentMethod: 'cash',
        payments: [{ method: 'cash', amount: 55 }]
      }
    });
    assert.equal(applied.data.applied, true);
    inactiveSaleId = applied.data.entityId;

    const savedProduct = (await query(
      'SELECT active,current_stock,sale_price FROM products WHERE id=$1',
      [inactiveProductId]
    )).rows[0];
    assert.equal(savedProduct.active, false);
    assert.equal(Number(savedProduct.current_stock), 2);
    assert.equal(Number(savedProduct.sale_price), 55);

    const item = (await query(
      'SELECT product_id,product_name,unit_price,purchase_price,quantity FROM sale_items WHERE sale_id=$1',
      [inactiveSaleId]
    )).rows[0];
    assert.equal(String(item.product_id), inactiveProductId);
    assert.equal(item.product_name, `${tag}-inactive-historical-product`);
    assert.equal(Number(item.unit_price), 55);
    assert.equal(Number(item.purchase_price), 12);
    assert.equal(Number(item.quantity), 1);

    const visible = await query('SELECT id FROM products WHERE id=$1 AND active=true', [inactiveProductId]);
    assert.equal(visible.rows.length, 0);
    assert.equal((await applySyncOperation({
      deviceId: tag, operationId: operation, entityType: 'sale',
      userId: null, payload: { items: [] }
    })).data.duplicate, true);
    assert.equal(Number((await query('SELECT COUNT(*) n FROM sales WHERE id=$1', [inactiveSaleId])).rows[0].n), 1);
  } finally {
    if (inactiveSaleId) {
      await query("DELETE FROM audit_logs WHERE entity_type='sale' AND entity_id=$1", [inactiveSaleId]);
      await query('DELETE FROM payments WHERE sale_id=$1', [inactiveSaleId]);
      await query('DELETE FROM sale_items WHERE sale_id=$1', [inactiveSaleId]);
      await query('DELETE FROM sale_revisions WHERE sale_id=$1', [inactiveSaleId]);
      await query('DELETE FROM sales WHERE id=$1', [inactiveSaleId]);
    }
    await query('DELETE FROM sync_events WHERE device_id=$1 AND operation_id=$2', [tag, operation]);
    await query('DELETE FROM stock_movements WHERE product_id=$1', [inactiveProductId]);
    await query('DELETE FROM products WHERE id=$1', [inactiveProductId]);
  }
});

test.after(cleanup);


test('full incremental sync returns a newly applied sale and remains idempotent on retry', async () => {
  const localProduct = (await query(`
    INSERT INTO products(name,barcode,purchase_price,sale_price,current_stock,minimum_stock,active)
    VALUES($1,$2,10,75,2,0,true) RETURNING id`, [`${tag}-incremental-product`, `${tag}-incremental-barcode`])).rows[0];
  const localProductId = localProduct.id;
  const localOperationId = `${tag}-INCREMENTAL-SALE`;

  // Separate the cursor from the preceding audit-log test; JS ISO timestamps
  // have millisecond precision while PostgreSQL stores microseconds.
  await new Promise(resolve => setTimeout(resolve, 25));
  const cursor = (await query(`SELECT now() AS server_time`)).rows[0].server_time;
  await new Promise(resolve => setTimeout(resolve, 25));

  const payload = {
    invoiceNumber: `${tag}-ignored-incremental`,
    items: [{ productId: localProductId, quantity: 1, price: 75, itemType: 'product' }],
    paid: 75,
    discount: 0,
    paymentMethod: 'cash',
  };

  const first = await applySyncOperation({
    deviceId: tag,
    operationId: localOperationId,
    entityType: 'sale',
    payload,
    userId: null,
  });
  assert.equal(first.data.applied, true);
  const localSaleId = first.data.entityId;

  const changes = await getMobileChanges({
    since: new Date(cursor).toISOString(),
    limit: 100,
    can: () => true,
    deviceId: tag,
    pendingOperationIds: [localOperationId],
  });
  assert.equal(changes.fullSyncRequired, false, `unexpected full sync: ${changes.fullSyncReason}`);
  assert(changes.sales.some(s => String(s.id) === String(localSaleId)));
  assert.deepEqual(changes.appliedOperationIds, [localOperationId]);

  const retry = await applySyncOperation({
    deviceId: tag,
    operationId: localOperationId,
    entityType: 'sale',
    payload,
    userId: null,
  });
  assert.equal(retry.data.duplicate, true);
  assert.equal(String(retry.data.entityId), String(localSaleId));

  const saleCount = Number((await query(`SELECT COUNT(*) n FROM sales WHERE id=$1`, [localSaleId])).rows[0].n);
  assert.equal(saleCount, 1);

  const stock = Number((await query(`SELECT current_stock FROM products WHERE id=$1`, [localProductId])).rows[0].current_stock);
  assert.equal(stock, 1);

  await query(`DELETE FROM audit_logs WHERE entity_type='sale' AND entity_id=$1`, [localSaleId]);
  await query(`DELETE FROM payments WHERE sale_id=$1`, [localSaleId]);
  await query(`DELETE FROM sale_items WHERE sale_id=$1`, [localSaleId]);
  await query(`DELETE FROM sale_revisions WHERE sale_id=$1`, [localSaleId]);
  await query(`DELETE FROM sales WHERE id=$1`, [localSaleId]);
  await query(`DELETE FROM stock_movements WHERE product_id=$1`, [localProductId]);
  await query(`DELETE FROM products WHERE id=$1`, [localProductId]);
  await query('DELETE FROM sync_events WHERE device_id=$1 AND operation_id=$2',[tag,localOperationId]);
});

test('phone sale beyond recorded stock is accepted once with a shortage adjustment', async () => {
  const id = (await query(`
    INSERT INTO products(name,barcode,purchase_price,sale_price,current_stock,minimum_stock,active)
    VALUES($1,$2,10,50,1,0,true) RETURNING id`, [`${tag}-short-product`, `${tag}-short-barcode`])).rows[0].id;
  const request = {
    deviceId: tag,
    operationId: `${tag}-SHORTAGE-SALE`,
    entityType: 'sale',
    // Two lines for the same product: the shortage is on their total.
    payload: {
      items: [
        { productId: id, quantity: 2, price: 50, itemType: 'product' },
        { productId: id, quantity: 1, price: 50, itemType: 'product' },
      ],
      paid: 150, discount: 0, paymentMethod: 'cash',
    },
    userId: null,
  };
  let soldId;
  try {
    const first = await applySyncOperation(request);
    soldId = first.data.entityId;
    assert.equal(first.data.applied, true);
    assert.equal((await applySyncOperation(request)).data.duplicate, true);

    const stock = Number((await query('SELECT current_stock FROM products WHERE id=$1', [id])).rows[0].current_stock);
    assert.equal(stock, 0);
    const added = (await query(`SELECT quantity,note FROM stock_movements WHERE product_id=$1 AND type='ADJUSTMENT_IN'`, [id])).rows;
    assert.equal(added.length, 1);
    assert.equal(Number(added[0].quantity), 2);
    assert.match(added[0].note, /^تسوية عجز/);
  } finally {
    if (soldId) {
      await query(`DELETE FROM audit_logs WHERE entity_type='sale' AND entity_id=$1`, [soldId]);
      await query('DELETE FROM payments WHERE sale_id=$1', [soldId]);
      await query('DELETE FROM sale_items WHERE sale_id=$1', [soldId]);
      await query('DELETE FROM sale_revisions WHERE sale_id=$1', [soldId]);
      await query('DELETE FROM sales WHERE id=$1', [soldId]);
    }
    await query('DELETE FROM stock_movements WHERE product_id=$1', [id]);
    await query('DELETE FROM products WHERE id=$1', [id]);
  }
});
