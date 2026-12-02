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
