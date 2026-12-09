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
const duplicateLineSaleId = crypto.randomUUID();
const duplicateLineSaleItemId1 = crypto.randomUUID();
const duplicateLineSaleItemId2 = crypto.randomUUID();
const revisionCustomerId = crypto.randomUUID();
const revisionPriorSaleId = crypto.randomUUID();
const revisionSaleId = crypto.randomUUID();
const revisionProductId = crypto.randomUUID();
const revisionOldItemId = crypto.randomUUID();
const revisionNewItemId = crypto.randomUUID();
const revisionOldPaymentId = crypto.randomUUID();
const revisionNewPaymentId = crypto.randomUUID();
const revisionOldCustomerPaymentId = crypto.randomUUID();
const revisionNewCustomerPaymentId = crypto.randomUUID();
const revisionOperationId = tag + '-sale-revision';
const revisionConflictOperationId = tag + '-sale-revision-negative-stock';
const revisionBlockedOperationId = tag + '-sale-revision-blocked-behind-conflict';
const saleOperationId = tag + '-sale';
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
    await query('DELETE FROM stock_movements WHERE id=$1 OR reference_id IN ($2,$3,$4)', [stockMovementId,saleId,returnId,duplicateLineSaleId]);
    await query('DELETE FROM payments WHERE sale_id=ANY($1::uuid[])', [[saleId,duplicateLineSaleId]]);
    await query('DELETE FROM sale_items WHERE sale_id=ANY($1::uuid[])', [[saleId,duplicateLineSaleId]]);
    await query('DELETE FROM sales WHERE id IN ($1,$2,$3)', [saleId,priorSaleId,duplicateLineSaleId]);
    await query('DELETE FROM sale_revisions WHERE sale_id=$1', [revisionSaleId]);
    await query('DELETE FROM customer_payment_allocations WHERE customer_payment_id=ANY($1::uuid[])', [[revisionOldCustomerPaymentId,revisionNewCustomerPaymentId]]);
    await query('DELETE FROM customer_payments WHERE id=ANY($1::uuid[])', [[revisionOldCustomerPaymentId,revisionNewCustomerPaymentId]]);
    await query('DELETE FROM payments WHERE sale_id=ANY($1::uuid[])', [[revisionSaleId,revisionPriorSaleId]]);
    await query('DELETE FROM sale_items WHERE sale_id=$1', [revisionSaleId]);
    await query('DELETE FROM sales WHERE id=ANY($1::uuid[])', [[revisionSaleId,revisionPriorSaleId]]);
    await query('DELETE FROM stock_movements WHERE product_id=$1', [revisionProductId]);
    await query('DELETE FROM customers WHERE id=ANY($1::uuid[])', [[customerId,revisionCustomerId]]);
    await query('DELETE FROM products WHERE id=ANY($1::uuid[])', [[productId,revisionProductId]]);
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

  const saleResult = await processSyncInbox(10,storeId);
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

  const returnResult = await processSyncInbox(10,storeId);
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

  // Duplicate inbound return lines must be aggregated before validating the
  // remaining returnable quantity. Individually each 0.6 line fits; together
  // they exceed the one unit remaining on this two-unit sale.
  const duplicateReturnOperationId=tag+'-duplicate-return-lines';
  await enqueue(3,duplicateReturnOperationId,'return.created','return',crypto.randomUUID(),{
    saleId,
    return:{id:crypto.randomUUID(),sale_id:saleId,reason:'duplicate return lines',total:120},
    items:[
      {saleItemId,productId,quantity:0.6,unitPrice:100,lineTotal:60,refundTotal:60},
      {saleItemId,productId,quantity:0.6,unitPrice:100,lineTotal:60,refundTotal:60}
    ]
  });
  const duplicateReturnResult=await processSyncInbox(10,storeId);
  assert.deepEqual(duplicateReturnResult,{applied:0,conflicts:1,failed:0});
  stock=Number((await query('SELECT current_stock FROM products WHERE id=$1',[productId])).rows[0].current_stock);
  assert.equal(stock,3,'rejected duplicate inbound return must not increase stock');
  assert.equal(Number((await query('SELECT SUM(quantity) AS q FROM return_items WHERE sale_item_id=$1',[saleItemId])).rows[0].q),1,
    'rejected duplicate inbound return must not persist extra return quantities');
  // Remove this deliberately quarantined test event to let the next independent
  // cancellation scenario exercise its own conflict path.
  await query('DELETE FROM sync_inbox WHERE operation_id=$1',[duplicateReturnOperationId]);

  // A cancellation arriving after a return must be quarantined: restoring the
  // full sale quantity would duplicate stock already restored by the return.
  await enqueue(3, tag + '-cancel-after-return', 'sale.cancelled', 'sale', saleId, {
    sale: { id: saleId, cancel_reason: 'sync test cancellation after return' }
  });
  const cancellationResult = await processSyncInbox(10,storeId);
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
  // Reset the isolated test inbox after verifying the conflict; production never deletes conflict history.
  await query('DELETE FROM sync_inbox WHERE store_id=$1',[storeId]);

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
  const firstAdjustment = await processSyncInbox(10,storeId);
  assert.deepEqual(firstAdjustment, { applied: 1, conflicts: 0, failed: 0 });
  stock = Number((await query('SELECT current_stock FROM products WHERE id=$1', [productId])).rows[0].current_stock);
  assert.equal(stock, 5);

  await enqueue(5, tag + '-stock-adjustment-b', 'stock.adjusted', 'stock_movement', stockMovementId, adjustment);
  const duplicateAdjustment = await processSyncInbox(10,storeId);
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
  const tamperedResult = await processSyncInbox(10,storeId);
  assert.deepEqual(tamperedResult, { applied: 0, conflicts: 1, failed: 0 });
  stock = Number((await query('SELECT current_stock FROM products WHERE id=$1', [productId])).rows[0].current_stock);
  assert.equal(stock, 5, 'conflicting movement reuse must leave stock unchanged');
  const finalStatuses = (await query(
    'SELECT status FROM sync_inbox WHERE store_id=$1 ORDER BY sequence',
    [storeId]
  )).rows.map(row => row.status);
  assert.deepEqual(finalStatuses, ['applied', 'applied', 'conflict']);

  // A remote sale containing duplicate lines for the same SKU must validate
  // total demand before inserting the invoice or decrementing any stock.
  await query('DELETE FROM sync_inbox WHERE store_id=$1',[storeId]);
  await query('UPDATE products SET current_stock=1 WHERE id=$1',[productId]);
  await enqueue(1,tag+'-duplicate-line-sale','sale.created','sale',duplicateLineSaleId,{
    sale:{
      id:duplicateLineSaleId,
      invoice_number:tag+'-duplicate-line-invoice',
      customer_id:null,
      created_at:new Date().toISOString(),
      payment_method:'cash',
      subtotal:200,
      discount:0,
      total:200,
      paid:200,
      change_amount:0,
      status:'completed'
    },
    payments:[],
    generatedCustomerPayments:[],
    paymentAllocations:[],
    items:[
      {saleItemId:duplicateLineSaleItemId1,productId,name:'duplicate-line product',barcode:tag+'-barcode',unitPrice:100,purchasePrice:10,quantity:1,lineTotal:100,itemType:'product'},
      {saleItemId:duplicateLineSaleItemId2,productId,name:'duplicate-line product',barcode:tag+'-barcode',unitPrice:100,purchasePrice:10,quantity:1,lineTotal:100,itemType:'product'}
    ]
  });
  const duplicateLineResult=await processSyncInbox(10,storeId);
  assert.deepEqual(duplicateLineResult,{applied:0,conflicts:1,failed:0});
  assert.equal(Number((await query('SELECT current_stock FROM products WHERE id=$1',[productId])).rows[0].current_stock),1,
    'rejected inbound sale must leave stock unchanged');
  assert.equal(Number((await query('SELECT COUNT(*) AS n FROM sales WHERE id=$1',[duplicateLineSaleId])).rows[0].n),0,
    'rejected inbound sale must not persist invoice');
  assert.equal(Number((await query('SELECT COUNT(*) AS n FROM sale_items WHERE sale_id=$1',[duplicateLineSaleId])).rows[0].n),0,
    'rejected inbound sale must not persist line items');
  assert.equal((await query('SELECT status FROM sync_inbox WHERE store_id=$1',[storeId])).rows[0].status,'conflict');

  // Decimal duplicate lines that exactly equal 0.300 stock must not be rejected
  // because binary floating point represents 0.1 + 0.2 as a slightly larger value.
  await query('DELETE FROM sync_inbox WHERE store_id=$1',[storeId]);
  await query('UPDATE products SET current_stock=0.3 WHERE id=$1',[productId]);
  await enqueue(1,tag+'-fractional-duplicate-sale','sale.created','sale',duplicateLineSaleId,{
    sale:{
      id:duplicateLineSaleId,
      invoice_number:tag+'-fractional-duplicate-invoice',
      customer_id:null,created_at:new Date().toISOString(),payment_method:'cash',
      subtotal:30,discount:0,total:30,paid:30,change_amount:0,status:'completed'
    },
    payments:[],generatedCustomerPayments:[],paymentAllocations:[],
    items:[
      {saleItemId:duplicateLineSaleItemId1,productId,name:'fractional product',barcode:tag+'-barcode',unitPrice:100,purchasePrice:10,quantity:0.1,lineTotal:10,itemType:'product'},
      {saleItemId:duplicateLineSaleItemId2,productId,name:'fractional product',barcode:tag+'-barcode',unitPrice:100,purchasePrice:10,quantity:0.2,lineTotal:20,itemType:'product'}
    ]
  });
  const fractionalResult=await processSyncInbox(10,storeId);
  assert.deepEqual(fractionalResult,{applied:1,conflicts:0,failed:0});
  assert.equal(Number((await query('SELECT current_stock FROM products WHERE id=$1',[productId])).rows[0].current_stock),0);
  assert.equal(Number((await query('SELECT SUM(quantity) AS q FROM sale_items WHERE sale_id=$1',[duplicateLineSaleId])).rows[0].q),0.3);
});


test('revisioned sale update atomically replaces items, payments and debt settlement; negative stock conflicts without writes', async () => {
  // Isolate this scenario from the prior test's intentionally retained conflict rows.
  await query('DELETE FROM sync_inbox WHERE store_id=$1',[storeId]);
  const createdAt = new Date(Date.now()-60000).toISOString();
  await query('INSERT INTO customers(id,name,is_default,active) VALUES($1,$2,false,true)',[revisionCustomerId,tag+'-revision-customer']);
  await query('INSERT INTO sales(id,invoice_number,customer_id,created_at,payment_method,subtotal,discount,total,paid,change_amount,status) VALUES($1,$2,$3,$4,$5,100,0,100,0,0,$6)',
    [revisionPriorSaleId,tag+'-revision-prior-invoice',revisionCustomerId,createdAt,'cash','completed']);
  const beforeSale=(await query('INSERT INTO sales(id,invoice_number,customer_id,created_at,payment_method,subtotal,discount,total,paid,change_amount,status) VALUES($1,$2,$3,$4,$5,200,0,200,250,0,$6) RETURNING *',
    [revisionSaleId,tag+'-revision-invoice',revisionCustomerId,new Date().toISOString(),'cash','completed'])).rows[0];
  await query('INSERT INTO products(id,name,barcode,purchase_price,sale_price,current_stock,minimum_stock,active) VALUES($1,$2,$3,10,100,8,0,true)',
    [revisionProductId,tag+'-revision-product',tag+'-revision-barcode']);
  await query('INSERT INTO sale_items(id,sale_id,product_id,product_name,barcode,unit_price,purchase_price,quantity,line_total,item_type) VALUES($1,$2,$3,$4,$5,100,10,2,200,$6)',
    [revisionOldItemId,revisionSaleId,revisionProductId,tag+'-revision-product',tag+'-revision-barcode','product']);
  await query('INSERT INTO payments(id,sale_id,method,amount,created_at) VALUES($1,$2,$3,250,$4)',
    [revisionOldPaymentId,revisionSaleId,'cash',createdAt]);
  await query('INSERT INTO customer_payments(id,customer_id,amount,note,source_sale_id,created_at) VALUES($1,$2,50,$3,$4,$5)',
    [revisionOldCustomerPaymentId,revisionCustomerId,'old invoice overpayment',revisionSaleId,createdAt]);
  await query('INSERT INTO customer_payment_allocations(customer_payment_id,sale_id,amount) VALUES($1,$2,50)',
    [revisionOldCustomerPaymentId,revisionPriorSaleId]);

  const beforeItems=(await query('SELECT * FROM sale_items WHERE sale_id=$1 ORDER BY id',[revisionSaleId])).rows;
  const beforePayments=(await query('SELECT * FROM payments WHERE sale_id=$1 ORDER BY id',[revisionSaleId])).rows;
  const beforeGenerated=(await query('SELECT * FROM customer_payments WHERE source_sale_id=$1 ORDER BY created_at,id',[revisionSaleId])).rows;
  const beforeAllocations=(await query('SELECT id,customer_payment_id,sale_id,amount FROM customer_payment_allocations WHERE customer_payment_id=$1 ORDER BY customer_payment_id,sale_id',[revisionOldCustomerPaymentId])).rows;

  const afterSale={...beforeSale,subtotal:'300.00',total:'300.00',paid:'400.00',change_amount:'0.00',updated_at:new Date().toISOString()};
  const afterItems=[{id:revisionNewItemId,sale_id:revisionSaleId,product_id:revisionProductId,
    product_name:tag+'-revision-product',barcode:tag+'-revision-barcode',unit_price:'100.00',
    purchase_price:'10.00',quantity:'3.000',line_total:'300.00',item_type:'product'}];
  const afterPayments=[{id:revisionNewPaymentId,sale_id:revisionSaleId,method:'cash',amount:'400.00',created_at:new Date().toISOString()}];
  const afterGenerated=[{id:revisionNewCustomerPaymentId,customer_id:revisionCustomerId,amount:'100.00',
    note:'new invoice overpayment',source_sale_id:revisionSaleId,created_at:new Date().toISOString()}];
  const afterAllocations=[{customer_payment_id:revisionNewCustomerPaymentId,sale_id:revisionPriorSaleId,amount:'100.00'}];
  await enqueue(7,revisionOperationId,'sale.updated','sale',revisionSaleId,{sale:afterSale,items:afterItems,
    revision:{contractVersion:1,revisionNo:1,
      before:{sale:beforeSale,items:beforeItems,payments:beforePayments,generatedCustomerPayments:beforeGenerated,paymentAllocations:beforeAllocations,
        customerLedger:{customerIds:[revisionCustomerId],payments:beforeGenerated,allocations:beforeAllocations}},
      after:{sale:afterSale,items:afterItems,payments:afterPayments,generatedCustomerPayments:afterGenerated,paymentAllocations:afterAllocations,
        customerLedger:{customerIds:[revisionCustomerId],payments:afterGenerated,allocations:afterAllocations}}}});

  const applied=await processSyncInbox(10,storeId);
  assert.deepEqual(applied,{applied:1,conflicts:0,failed:0});
  const stock=Number((await query('SELECT current_stock FROM products WHERE id=$1',[revisionProductId])).rows[0].current_stock);
  assert.equal(stock,7,'only the net difference between old and new sale quantities is applied');
  const updatedSale=(await query('SELECT total,paid FROM sales WHERE id=$1',[revisionSaleId])).rows[0];
  assert.equal(Number(updatedSale.total),300);
  assert.equal(Number(updatedSale.paid),400);
  const currentItem=(await query('SELECT id,quantity FROM sale_items WHERE sale_id=$1',[revisionSaleId])).rows[0];
  assert.equal(String(currentItem.id),revisionNewItemId);
  assert.equal(Number(currentItem.quantity),3);
  const currentPayment=(await query('SELECT id,amount FROM payments WHERE sale_id=$1',[revisionSaleId])).rows[0];
  assert.equal(String(currentPayment.id),revisionNewPaymentId);
  assert.equal(Number(currentPayment.amount),400);
  const currentGenerated=(await query('SELECT id,amount FROM customer_payments WHERE source_sale_id=$1',[revisionSaleId])).rows[0];
  assert.equal(String(currentGenerated.id),revisionNewCustomerPaymentId);
  assert.equal(Number(currentGenerated.amount),100);
  const currentAllocation=(await query('SELECT sale_id,amount FROM customer_payment_allocations WHERE customer_payment_id=$1',[revisionNewCustomerPaymentId])).rows[0];
  assert.equal(String(currentAllocation.sale_id),revisionPriorSaleId);
  assert.equal(Number(currentAllocation.amount),100);
  const revisionCount=Number((await query('SELECT COUNT(*) AS n FROM sale_revisions WHERE sale_id=$1',[revisionSaleId])).rows[0].n);
  assert.equal(revisionCount,1);
  const revisionRecord=(await query('SELECT old_payload,new_payload FROM sale_revisions WHERE sale_id=$1 AND revision_no=1',[revisionSaleId])).rows[0];
  assert.equal(revisionRecord.old_payload.customerLedger.payments.length,1);
  assert.equal(revisionRecord.old_payload.customerLedger.allocations.length,1);
  assert.equal(revisionRecord.new_payload.customerLedger.payments.length,1);
  assert.equal(revisionRecord.new_payload.customerLedger.allocations.length,1);

  const currentSale=(await query('SELECT * FROM sales WHERE id=$1',[revisionSaleId])).rows[0];
  const currentItems=(await query('SELECT * FROM sale_items WHERE sale_id=$1 ORDER BY id',[revisionSaleId])).rows;
  const currentPayments=(await query('SELECT * FROM payments WHERE sale_id=$1 ORDER BY id',[revisionSaleId])).rows;
  const currentGeneratedRows=(await query('SELECT * FROM customer_payments WHERE source_sale_id=$1 ORDER BY created_at,id',[revisionSaleId])).rows;
  const currentAllocations=(await query('SELECT id,customer_payment_id,sale_id,amount FROM customer_payment_allocations WHERE customer_payment_id=$1 ORDER BY customer_payment_id,sale_id',[revisionNewCustomerPaymentId])).rows;
  const impossibleItems=[{...currentItems[0],quantity:'11.000',line_total:'1100.00'}];
  await enqueue(8,revisionConflictOperationId,'sale.updated','sale',revisionSaleId,{sale:currentSale,items:impossibleItems,
    revision:{contractVersion:1,revisionNo:2,
      before:{sale:currentSale,items:currentItems,payments:currentPayments,generatedCustomerPayments:currentGeneratedRows,paymentAllocations:currentAllocations,
        customerLedger:{customerIds:[revisionCustomerId],payments:currentGeneratedRows,allocations:currentAllocations}},
      after:{sale:{...currentSale,subtotal:'1100.00',total:'1100.00'},items:impossibleItems,payments:currentPayments,
        generatedCustomerPayments:currentGeneratedRows,paymentAllocations:currentAllocations,
        customerLedger:{customerIds:[revisionCustomerId],payments:currentGeneratedRows,allocations:currentAllocations}}}});
  const rejected=await processSyncInbox(10,storeId);
  assert.deepEqual(rejected,{applied:0,conflicts:1,failed:0});
  const retainedStock=Number((await query('SELECT current_stock FROM products WHERE id=$1',[revisionProductId])).rows[0].current_stock);
  assert.equal(retainedStock,7,'a negative-stock revision must make no partial writes');
  const retainedTotal=Number((await query('SELECT total FROM sales WHERE id=$1',[revisionSaleId])).rows[0].total);
  assert.equal(retainedTotal,300,'a rejected revision must leave the prior invoice intact');

  await enqueue(9,revisionBlockedOperationId,'sale.updated','sale',revisionSaleId,{
    sale:currentSale,items:currentItems,
    revision:{contractVersion:1,revisionNo:3,
      before:{sale:currentSale,items:currentItems,payments:currentPayments,
        generatedCustomerPayments:currentGeneratedRows,paymentAllocations:currentAllocations,
        customerLedger:{customerIds:[revisionCustomerId],payments:currentGeneratedRows,allocations:currentAllocations}},
      after:{sale:currentSale,items:currentItems,payments:currentPayments,
        generatedCustomerPayments:currentGeneratedRows,paymentAllocations:currentAllocations,
        customerLedger:{customerIds:[revisionCustomerId],payments:currentGeneratedRows,allocations:currentAllocations}}}
  });
  const blocked=await processSyncInbox(10,storeId);
  assert.deepEqual(blocked,{applied:0,conflicts:0,failed:0});
  const laterStatus=(await query('SELECT status FROM sync_inbox WHERE operation_id=$1',[revisionBlockedOperationId])).rows[0].status;
  assert.equal(laterStatus,'received','later events must not pass an earlier conflict');
});

test('local bootstrap advisory session lock blocks replicated PostgreSQL writes until release', async () => {
  const productId=crypto.randomUUID();
  const identity=(await query('SELECT store_id FROM store_sync_identity WHERE singleton=TRUE LIMIT 1')).rows[0];
  assert.ok(identity?.store_id,'test database must have a stable store sync identity');
  const lockKey='bazaar-mobile-bootstrap:'+identity.store_id;
  const lockClient=await pool.connect();
  let lockHeld=false;
  let writeSettled=false;
  let writeError=null;
  let writePromise=null;
  try{
    await query(
      'INSERT INTO products(id,name,purchase_price,sale_price,current_stock) VALUES($1,$2,1,2,5)',
      [productId,tag+'-bootstrap-lock']
    );
    await lockClient.query('SELECT pg_advisory_lock(hashtextextended($1,0))',[lockKey]);
    lockHeld=true;
    writePromise=query('UPDATE products SET current_stock=current_stock+1 WHERE id=$1',[productId])
      .then(()=>{writeSettled=true;},error=>{writeError=error;writeSettled=true;});
    let waitingWriters=0;
    for(let attempt=0;attempt<20&&!waitingWriters;attempt++){
      const waiting=await lockClient.query(
        "SELECT COUNT(*)::int AS count FROM pg_stat_activity WHERE wait_event_type='Lock' AND query LIKE 'UPDATE products SET current_stock=current_stock+1%'"
      );
      waitingWriters=Number(waiting.rows[0]?.count||0);
      if(!waitingWriters)await new Promise(resolve=>setTimeout(resolve,50));
    }
    assert.equal(writeSettled,false,'replicated write must wait behind the bootstrap session lock');
    assert.ok(waitingWriters>0,'PostgreSQL must show the product update waiting on the advisory lock');
    const unlocked=await lockClient.query('SELECT pg_advisory_unlock(hashtextextended($1,0)) AS unlocked',[lockKey]);
    lockHeld=false;
    assert.equal(unlocked.rows[0].unlocked,true);
    await writePromise;
    if(writeError)throw writeError;
    assert.equal(writeSettled,true);
    assert.equal(Number((await query('SELECT current_stock FROM products WHERE id=$1',[productId])).rows[0].current_stock),6);
  }finally{
    if(lockHeld){
      await lockClient.query('SELECT pg_advisory_unlock(hashtextextended($1,0))',[lockKey]).catch(()=>{});
    }
    if(writePromise)await writePromise;
    lockClient.release();
    await query('DELETE FROM products WHERE id=$1',[productId]).catch(()=>{});
  }
});

test('inbox processor cannot apply or be blocked by another store events', async () => {
  await query('DELETE FROM sync_inbox WHERE store_id=$1',[storeId]);
  const foreignStoreId=crypto.randomUUID();
  const foreignOperationId=tag+'-foreign-store-event';
  await query(`
    INSERT INTO sync_inbox(store_id,source_device_id,operation_id,sequence,entity_type,entity_id,event_type,schema_version,payload,status)
    VALUES($1,$2,$3,1,'foreign_test','foreign_entity','unsupported.foreign.event',1,'{}'::jsonb,'received')
  `,[foreignStoreId,deviceId,foreignOperationId]);
  const processed=await processSyncInbox(10,storeId);
  assert.deepEqual(processed,{applied:0,conflicts:0,failed:0},
    'events belonging to another store must not enter this store processing batch');
  assert.equal((await query('SELECT status FROM sync_inbox WHERE store_id=$1 AND operation_id=$2',[foreignStoreId,foreignOperationId])).rows[0].status,'received',
    'foreign-store event must remain untouched');
  await query('DELETE FROM sync_inbox WHERE store_id=$1',[foreignStoreId]);
});

test('permanent database constraint violations are quarantined as conflicts, not retried', async () => {
  await query('DELETE FROM sync_inbox WHERE store_id=$1',[storeId]);
  const operationId=tag+'-invalid-expense-constraint';
  const expenseId=crypto.randomUUID();
  await enqueue(1,operationId,'expense.created','expense',expenseId,{
    expense:{id:expenseId,amount:-1,category:'invalid payload',created_at:new Date().toISOString()}
  });
  const result=await processSyncInbox(10,storeId);
  assert.deepEqual(result,{applied:0,conflicts:1,failed:0});
  assert.equal((await query('SELECT status FROM sync_inbox WHERE store_id=$1 AND operation_id=$2',[storeId,operationId])).rows[0].status,'conflict');
  assert.equal(Number((await query('SELECT COUNT(*) AS n FROM expenses WHERE id=$1',[expenseId])).rows[0].n),0,
    'invalid financial payload must not persist');
});

test.after(cleanup);
