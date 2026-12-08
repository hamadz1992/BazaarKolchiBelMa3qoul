import assert from 'node:assert/strict';
import test from 'node:test';
import crypto from 'node:crypto';

const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl) throw new Error('TEST_DATABASE_URL is required for sync inbox integration tests');
process.env.DATABASE_URL = databaseUrl;

const { query, pool } = await import('../server/db.mjs');
const { processSyncInbox } = await import('../server/sync-inbox-processor.mjs');

const tag = `SYNC-INBOX-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
const storeId = crypto.randomUUID();
const deviceId = `${tag}-device`;
const productId = crypto.randomUUID();
const saleId = crypto.randomUUID();
const saleItemId = crypto.randomUUID();
const returnId = crypto.randomUUID();
const saleOperationId = `${tag}-sale`;
const returnOperationId = `${tag}-return`;

async function enqueue(sequence, operationId, eventType, entityType, entityId, payload) {
  await query(`
    INSERT INTO sync_inbox(
      store_id,source_device_id,operation_id,sequence,entity_type,entity_id,
      event_type,schema_version,payload,status
    ) VALUES($1,$2,$3,$4,$5,$6,$7,1,$8::jsonb,'received')
  `, [storeId,deviceId,operationId,sequence,entityType,entityId,eventType,JSON.stringify(payload)]);
}

async function cleanup() {
  try {
    await query('BEGIN');
    await query('DELETE FROM sync_inbox WHERE store_id=$1', [storeId]);
    await query('DELETE FROM return_items WHERE return_id=$1', [returnId]);
    await query('DELETE FROM returns WHERE id=$1', [returnId]);
    await query('DELETE FROM stock_movements WHERE reference_id IN ($1,$2)', [saleId,returnId]);
    await query('DELETE FROM payments WHERE sale_id=$1', [saleId]);
    await query('DELETE FROM sale_items WHERE sale_id=$1', [saleId]);
    await query('DELETE FROM sales WHERE id=$1', [saleId]);
    await query('DELETE FROM products WHERE id=$1', [productId]);
    await query('COMMIT');
  } catch (error) {
    await query('ROLLBACK');
    throw error;
  } finally {
    await pool.end();
  }
}

test('inbound sale preserves sale-item ID so a later return applies on another device', async () => {
  await query(`
    INSERT INTO products(id,name,barcode,purchase_price,sale_price,current_stock,minimum_stock,active)
    VALUES($1,$2,$3,10,100,4,0,true)
  `, [productId, `${tag}-product`, `${tag}-barcode`]);

  await enqueue(1, saleOperationId, 'sale.created', 'sale', saleId, {
    sale: {
      id: saleId,
      invoice_number: `${tag}-invoice`,
      customer_id: null,
      created_at: new Date().toISOString(),
      payment_method: 'cash',
      subtotal: 200,
      discount: 0,
      total: 200,
      paid: 200,
      change_amount: 0,
      status: 'completed'
    },
    items: [{
      saleItemId,
      productId,
      name: 'Sync test product',
      barcode: `${tag}-barcode`,
      unitPrice: 100,
      purchasePrice: 10,
      quantity: 2,
      lineTotal: 200,
      itemType: 'product'
    }]
  });

  const saleResult = await processSyncInbox(10);
  assert.deepEqual(saleResult, { applied: 1, conflicts: 0, failed: 0 });

  const copiedItem = (await query(
    'SELECT id,product_id,quantity FROM sale_items WHERE sale_id=$1',
    [saleId]
  )).rows[0];
  assert.equal(String(copiedItem.id), saleItemId);
  assert.equal(String(copiedItem.product_id), productId);
  assert.equal(Number(copiedItem.quantity), 2);

  let stock = Number((await query('SELECT current_stock FROM products WHERE id=$1', [productId])).rows[0].current_stock);
  assert.equal(stock, 2);

  await enqueue(2, returnOperationId, 'return.created', 'return', returnId, {
    saleId,
    return: {
      id: returnId,
      sale_id: saleId,
      reason: 'sync integration test',
      total: 100
    },
    items: [{
      saleItemId,
      productId,
      quantity: 1,
      unitPrice: 100,
      lineTotal: 100,
      refundTotal: 100
    }]
  });

  const returnResult = await processSyncInbox(10);
  assert.deepEqual(returnResult, { applied: 1, conflicts: 0, failed: 0 });

  const returned = (await query(
    'SELECT sale_item_id,quantity,refund_total FROM return_items WHERE return_id=$1',
    [returnId]
  )).rows[0];
  assert.equal(String(returned.sale_item_id), saleItemId);
  assert.equal(Number(returned.quantity), 1);
  assert.equal(Number(returned.refund_total), 100);

  stock = Number((await query('SELECT current_stock FROM products WHERE id=$1', [productId])).rows[0].current_stock);
  assert.equal(stock, 3);

  const status = (await query('SELECT status FROM sales WHERE id=$1', [saleId])).rows[0].status;
  assert.equal(status, 'partially_returned');

  const inboxStatuses = (await query(
    'SELECT status FROM sync_inbox WHERE store_id=$1 ORDER BY sequence',
    [storeId]
  )).rows.map(row => row.status);
  assert.deepEqual(inboxStatuses, ['applied', 'applied']);
});

test.after(cleanup);
