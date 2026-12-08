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
const customerId = crypto.randomUUID();
const priorSaleId = crypto.randomUUID();
const generatedPaymentId = crypto.randomUUID();
const stockMovementId = crypto.randomUUID();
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
    await query('DELETE FROM customer_payment_allocations WHERE customer_payment_id=$1', [generatedPaymentId]);
    await query('DELETE FROM customer_payments WHERE id=$1', [generatedPaymentId]);
    await query('DELETE FROM return_items WHERE return_id=$1', [returnId]);
    await query('DELETE FROM returns WHERE id=$1', [returnId]);
    await query('DELETE FROM stock_movements WHERE id=$1 OR reference_id IN ($2,$3)', [stockMovementId,saleId,returnId]);
    await query('DELETE FROM payments WHERE sale_id=$1', [saleId]);
    await query('DELETE FROM sale_items WHERE sale_id=$1', [saleId]);
    await query('DELETE FROM sales WHERE id IN ($1,$2)', [saleId,priorSaleId]);
    await query('DELETE FROM customers WHERE id=$1', [customerId]);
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
    INSERT INTO customers(id,name,is_default,active)
    VALUES($1,$2,false,true)
  `, [customerId, `${tag}-customer`]);
  await query(`
    INSERT INTO sales(id,invoice_number,customer_id,subtotal,total,paid,status)
    VALUES($1,$2,$3,100,100,0,'completed')
  `, [priorSaleId, `${tag}-prior-invoice`, customerId]);

  await query(`
    INSERT INTO products(id,name,barcode,purchase_price,sale_price,current_stock,minimum_stock,active)
    VALUES($1,$2,$3,10,100,4,0,true)
  `, [productId, `${tag}-product`, `${tag}-barcode`]);

  await enqueue(1, saleOperationId, 'sale.created', 'sale', saleId, {
    sale: {
      id: saleId,
      invoice_number: `${tag}-invoice`,
      customer_id: customerId,
      created_at: new Date().toISOString(),
      payment_method: 'cash',
      subtotal: 200,
      discount: 0,
      total: 200,
      paid: 250,
      change_amount: 0,
      status: 'completed'
    },
    generatedCustomerPayments: [{
      id: generatedPaymentId,
      customer_id: customerId,
      source_sale_id: saleId,
      amount: 50,
      note: 'sync generated settlement',
      created_at: new Date().toISOString()
    }],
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

  const generatedPayment = (await query(
    'SELECT id,customer_id,source_sale_id,amount FROM customer_payments WHERE id=$1',
    [generatedPaymentId]
  )).rows[0];
  assert.ok(generatedPayment, 'sale-generated customer payment must be replicated');
  assert.equal(String(generatedPayment.customer_id), customerId);
  assert.equal(String(generatedPayment.source_sale_id), saleId);
  assert.equal(Number(generatedPayment.amount), 50);
  const allocation = (await query(
    'SELECT sale_id,amount FROM customer_payment_allocations WHERE customer_payment_id=$1',
    [generatedPaymentId]
  )).rows[0];
  assert.equal(String(allocation.sale_id), priorSaleId);
  assert.equal(Number(allocation.amount), 50);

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

  // A cancellation arriving after a return must be quarantined: restoring the
  // full sale quantity would duplicate stock already restored by the return.
  await enqueue(3, tag + '-cancel-after-return', 'sale.cancelled', 'sale', saleId, {
    sale: { id: saleId, cancel_reason: 'sync test cancellation after return' }
  });
  const cancellationResult = await processSyncInbox(10);
  assert.deepEqual(cancellationResult, { applied: 0, conflicts: 1, failed: 0 });

  stock = Number((await query('SELECT current_stock FROM products WHERE id=$1', [productId])).rows[0].current_stock);
  assert.equal(stock, 3, 'rejected cancellation must not restore the sold quantity again');
  const afterRejectedCancellation = (await query('SELECT status FROM sales WHERE id=$1', [saleId])).rows[0].status;
  assert.equal(afterRejectedCancellation, 'partially_returned');
  const retainedPayment = (await query('SELECT id FROM customer_payments WHERE id=$1', [generatedPaymentId])).rows[0];
  assert.ok(retainedPayment, 'rejected cancellation must not reverse the sale-generated customer payment');
  const finalInboxStatuses = (await query(
    'SELECT status FROM sync_inbox WHERE store_id=$1 ORDER BY sequence',
    [storeId]
  )).rows.map(row => row.status);
  assert.deepEqual(finalInboxStatuses, ['applied', 'applied', 'conflict']);

  // The stable stock-movement ID prevents the same physical adjustment from
  // being applied twice even if it arrives under a different operation ID.
  const adjustment = {
    productId,
    quantity: 2,
    movement: {
      id: stockMovementId,
      product_id: productId,
      type: 'ADJUSTMENT_IN',
      quantity: 2,
      note: 'idempotency integration test'
    }
  };
  await enqueue(4, tag + '-stock-adjustment-a', 'stock.adjusted', 'stock_movement', stockMovementId, adjustment);
  const firstAdjustment = await processSyncInbox(10);
  assert.deepEqual(firstAdjustment, { applied: 1, conflicts: 0, failed: 0 });
  stock = Number((await query('SELECT current_stock FROM products WHERE id=$1', [productId])).rows[0].current_stock);
  assert.equal(stock, 5);

  await enqueue(5, tag + '-stock-adjustment-b', 'stock.adjusted', 'stock_movement', stockMovementId, adjustment);
  const duplicateAdjustment = await processSyncInbox(10);
  assert.deepEqual(duplicateAdjustment, { applied: 1, conflicts: 0, failed: 0 });
  stock = Number((await query('SELECT current_stock FROM products WHERE id=$1', [productId])).rows[0].current_stock);
  assert.equal(stock, 5, 'duplicate movement ID must not change stock a second time');

  const movementCount = Number((await query(
    'SELECT COUNT(*) AS count FROM stock_movements WHERE id=$1',
    [stockMovementId]
  )).rows[0].count);
  assert.equal(movementCount, 1);

  // Reusing a movement ID with altered financial/stock data is a conflict,
  // not a second adjustment and not a silent duplicate.
  const tamperedAdjustment = {
    ...adjustment,
    quantity: 3,
    movement: { ...adjustment.movement, quantity: 3 }
  };
  await enqueue(6, tag + '-stock-adjustment-tampered', 'stock.adjusted', 'stock_movement', stockMovementId, tamperedAdjustment);
  const tamperedResult = await processSyncInbox(10);
  assert.deepEqual(tamperedResult, { applied: 0, conflicts: 1, failed: 0 });
  stock = Number((await query('SELECT current_stock FROM products WHERE id=$1', [productId])).rows[0].current_stock);
  assert.equal(stock, 5, 'conflicting movement reuse must leave stock unchanged');
  const finalStatuses = (await query(
    'SELECT status FROM sync_inbox WHERE store_id=$1 ORDER BY sequence',
    [storeId]
  )).rows.map(row => row.status);
  assert.deepEqual(finalStatuses, ['applied', 'applied', 'conflict', 'applied', 'applied', 'conflict']);
});

test.after(cleanup);
