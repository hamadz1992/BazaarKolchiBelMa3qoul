import assert from 'node:assert/strict';
import test from 'node:test';
import crypto from 'node:crypto';

const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl) throw new Error('TEST_DATABASE_URL is required for sync integration tests');
process.env.DATABASE_URL = databaseUrl;

const { query, pool } = await import('../server/db.mjs');
const { applySyncOperation } = await import('../server/sync.mjs');
const { getMobileChanges } = await import('../server/mobile-sync.mjs');

const tag = `SYNC-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
let productId;
let saleId;
let relayProductId;
let relayCustomerId;\nlet relayCreateProductId;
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
    await query(`DELETE FROM sync_events WHERE device_id=$1 OR operation_id=$2`, [tag, operationId]);
    if (relayCustomerId) await query('DELETE FROM customers WHERE id=$1', [relayCustomerId]);\n    if (relayCreateProductId) {\n      await query('DELETE FROM stock_movements WHERE product_id=$1', [relayCreateProductId]);\n      await query('DELETE FROM products WHERE id=$1', [relayCreateProductId]);\n    }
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

test.after(cleanup);


test('full incremental sync returns a newly applied sale and remains idempotent on retry', async () => {
  const localProduct = (await query(`
    INSERT INTO products(name,barcode,purchase_price,sale_price,current_stock,minimum_stock,active)
    VALUES($1,$2,10,75,2,0,true) RETURNING id`, [`${tag}-incremental-product`, `${tag}-incremental-barcode`])).rows[0];
  const localProductId = localProduct.id;
  const localOperationId = `${tag}-INCREMENTAL-SALE`;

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
  });
  assert.equal(changes.fullSyncRequired, false);
  assert(changes.sales.some(s => String(s.id) === String(localSaleId)));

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
});
