
import assert from 'node:assert/strict';
import test from 'node:test';
import crypto from 'node:crypto';

const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl) throw new Error("TEST_DATABASE_URL is required for financial tests");
  process.env.DATABASE_URL = databaseUrl;

  const { query, pool } = await import('../server/db.mjs');
  const { createSale, updateSale, cancelSale } = await import('../server/sales.mjs');
  const { createReturn } = await import('../server/returns.mjs');
  const { addCustomerPayment, getCustomerBalanceTx, customerDetails } = await import('../server/customers.mjs');
  const { dashboard } = await import('../server/reports.mjs');

  const tag = `TEST-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  let productId, customerId;
  const customerIds = [];
  const saleIds = [];
  const returnIds = [];

  async function cleanup() {
    await query('BEGIN');
    try {
      if (returnIds.length) {
        await query(`DELETE FROM cash_movements WHERE reference_type='return' AND reference_id = ANY($1::uuid[])`, [returnIds]);
        await query('DELETE FROM audit_logs WHERE entity_type=$1 AND entity_id = ANY($2::uuid[])', ['return', returnIds]);
        await query('DELETE FROM return_items WHERE return_id = ANY($1::uuid[])', [returnIds]);
        await query('DELETE FROM returns WHERE id = ANY($1::uuid[])', [returnIds]);
      }
      if (saleIds.length) {
        await query('DELETE FROM customer_payment_allocations WHERE sale_id = ANY($1::uuid[])', [saleIds]);
        await query('DELETE FROM customer_payment_allocations WHERE customer_payment_id IN (SELECT id FROM customer_payments WHERE customer_id = ANY($1::uuid[]))', [customerIds]);
        await query('DELETE FROM audit_logs WHERE entity_type=$1 AND entity_id = ANY($2::uuid[])', ['sale', saleIds]);
        await query('DELETE FROM sale_revisions WHERE sale_id = ANY($1::uuid[])', [saleIds]);
        await query('DELETE FROM payments WHERE sale_id = ANY($1::uuid[])', [saleIds]);
        await query('DELETE FROM sale_items WHERE sale_id = ANY($1::uuid[])', [saleIds]);
        await query('DELETE FROM sales WHERE id = ANY($1::uuid[])', [saleIds]);
      }
      for (const cid of customerIds) {
        await query('DELETE FROM customer_payment_allocations WHERE customer_payment_id IN (SELECT id FROM customer_payments WHERE customer_id=$1)', [cid]);
        await query('DELETE FROM customer_payments WHERE customer_id=$1', [cid]);
      }
      if (productId) {
        await query('DELETE FROM stock_movements WHERE product_id=$1', [productId]);
        await query('DELETE FROM favorite_products WHERE product_id=$1', [productId]);
        await query('DELETE FROM products WHERE id=$1', [productId]);
      }
      for (const cid of customerIds) await query('DELETE FROM customers WHERE id=$1', [cid]);
      await query('COMMIT');
    } catch (e) {
      await query('ROLLBACK');
      throw e;
    } finally {
      await pool.end();
    }
  }

  test('sale -> payment -> partial return keeps debt and allocations consistent', async () => {
    const p = (await query(`
      INSERT INTO products(name,barcode,purchase_price,sale_price,current_stock,minimum_stock,active)
      VALUES($1,$2,10,100,10,0,true) RETURNING id
    `, [`${tag}-product`, `${tag}-barcode`])).rows[0];
    productId = p.id;
    const c = (await query(`
      INSERT INTO customers(name,phone,is_default,active) VALUES($1,$2,false,true) RETURNING id
    `, [`${tag}-customer`, tag])).rows[0];
    customerId = c.id;
    customerIds.push(customerId);

    const sale = await createSale({
      invoiceNumber: `${tag}-SALE-1`,
      customerId,
      items: [{ productId, quantity: 1, price: 100, itemType: 'product' }],
      paid: 50,
      discount: 0,
      paymentMethod: 'cash',
      userId: null,
    });
    saleIds.push(sale.id);
    assert.equal(Number(sale.total), 100);
    assert.equal(Number(sale.paid), 50);
    assert.equal(Number(sale.customer_invoice_debt), 50);
    assert.equal(Number((await query('SELECT current_stock FROM products WHERE id=$1',[productId])).rows[0].current_stock), 9);

    const payment = await addCustomerPayment(customerId, 30, 'test payment', null);
    assert(payment.id);

    const afterPayment = Number(await getCustomerBalanceTx({ query }, customerId));
    assert.equal(afterPayment, 20);

    const itemId = (await query('SELECT id FROM sale_items WHERE sale_id=$1 LIMIT 1',[sale.id])).rows[0].id;
    const ret = await createReturn(sale.id, [{ saleItemId: itemId, quantity: 0.3 }], 'partial test', null, null, null, 'cash');
    returnIds.push(ret.id);
    assert.equal(Number(ret.total), 30);
    assert.equal(Number(ret.debt_reduction), 20);
    assert.equal(Number(ret.refund_amount), 10);

    const balanceAfterReturn = Number(await getCustomerBalanceTx({ query }, customerId));
    assert.equal(balanceAfterReturn, 0);

    const allocation = Number((await query(
      'SELECT COALESCE(SUM(amount),0) AS v FROM customer_payment_allocations WHERE customer_payment_id=$1',[payment.id]
    )).rows[0].v);
    assert.equal(allocation, 30);

    const returnedStock = Number((await query('SELECT current_stock FROM products WHERE id=$1',[productId])).rows[0].current_stock);
    assert.equal(returnedStock, 9.3);
  });

  test('updating an overpaid customer sale rebalances debt without leaving stale generated payment', async () => {
    // Keep this scenario isolated from the previous test's payments/allocations.
    const debtCustomer = (await query(`
      INSERT INTO customers(name,phone,is_default,active) VALUES($1,$2,false,true) RETURNING id
    `, [`${tag}-debt-customer`, `${tag}-debt-phone`])).rows[0].id;
    customerIds.push(debtCustomer);
    const debtSale = await createSale({
      invoiceNumber: `${tag}-SALE-UPDATE-DEBT`,
      customerId: debtCustomer,
      items: [{ productId, quantity: 1, price: 100, itemType: 'product' }],
      paid: 50,
      discount: 0,
      paymentMethod: 'cash',
      userId: null,
    });
    saleIds.push(debtSale.id);
    assert.equal(Number(await getCustomerBalanceTx({ query }, debtCustomer)), 50);

    const sale = await createSale({
      invoiceNumber: `${tag}-SALE-UPDATE`,
      customerId: debtCustomer,
      items: [{ productId, quantity: 1, price: 100, itemType: 'product' }],
      paid: 150,
      discount: 0,
      paymentMethod: 'cash',
      userId: null,
    });
    saleIds.push(sale.id);
    assert.equal(Number(sale.customer_debt_paid_from_overpayment), 50);
    assert.equal(Number((await query('SELECT COUNT(*) AS n FROM customer_payments WHERE source_sale_id=$1',[sale.id])).rows[0].n), 1);
    assert.equal(Number(await getCustomerBalanceTx({ query }, debtCustomer)), 0);

    const updated = await updateSale(sale.id, {
      customerId: debtCustomer,
      items: [{ productId, quantity: 1, price: 100, itemType: 'product' }],
      paid: 100,
      discount: 0,
      paymentMethod: 'cash',
      userId: null,
    });
    assert.equal(Number(updated.change_amount), 0);
    assert.equal(Number((await query('SELECT COUNT(*) AS n FROM customer_payments WHERE source_sale_id=$1',[sale.id])).rows[0].n), 0);
    assert.equal(Number(await getCustomerBalanceTx({ query }, debtCustomer)), 50);
  });

  test('historical returns remain unchanged and preserve the old customer debt calculation', async () => {
  await query('UPDATE products SET current_stock=2, updated_at=now() WHERE id=$1', [productId]);

  const customer = (await query(
    'INSERT INTO customers(name,phone,is_default,active) VALUES($1,$2,false,true) RETURNING id',
    [`${tag}-hist`, `${tag}-hist-phone`]
  )).rows[0];
  customerIds.push(customer.id);

  const sale = await createSale({
    invoiceNumber: `${tag}-HISTORICAL-RETURN`,
    customerId: customer.id,
    items: [{ productId, quantity: 1, price: 100, itemType: 'product' }],
    paid: 0,
    discount: 0,
    paymentMethod: 'credit',
    userId: null
  });
  saleIds.push(sale.id);

  // Model a pre-settlement historical return explicitly: legacy records have
  // no split-settlement metadata, so the three fields remain NULL.
  const legacyReturn = (await query(`
    INSERT INTO returns(sale_id,customer_id,total,reason,debt_reduction,refund_amount,refund_method)
    VALUES($1,$2,30,'historical return',NULL,NULL,NULL)
    RETURNING id
  `, [sale.id, customer.id])).rows[0];
  returnIds.push(legacyReturn.id);

  const payment = await addCustomerPayment(customer.id, 40, 'historical return test', null);
  assert(payment.id);

  // Old behavior: 100 invoice debt - 30 old return - 40 customer payment = 30.
  assert.equal(Number(await getCustomerBalanceTx({ query }, customer.id)), 30);

  const details = await customerDetails(customer.id);
  const ledgerSale = details.sales.find(row => row.id === sale.id);

  assert.equal(Number(ledgerSale.debt_reduction_total), 30);
  assert.equal(Number(ledgerSale.refunded_total), 0);
  assert.equal(Number(ledgerSale.remaining), 30);

  const allocation = Number((await query(`
    SELECT COALESCE(SUM(amount),0) AS amount
    FROM customer_payment_allocations
    WHERE customer_payment_id=$1 AND sale_id=$2
  `, [payment.id, sale.id])).rows[0].amount);

  assert.equal(allocation, 40);

  const storedReturn = (await query(`
    SELECT debt_reduction,refund_amount,refund_method
    FROM returns WHERE id=$1
  `, [legacyReturn.id])).rows[0];

  assert.equal(storedReturn.debt_reduction, null);
  assert.equal(storedReturn.refund_amount, null);
  assert.equal(storedReturn.refund_method, null);
});
test('inventory concurrency allows only one sale when stock is one', async () => {
    const row = (await query(`
      UPDATE products SET current_stock=1, updated_at=now() WHERE id=$1 RETURNING id
    `, [productId])).rows[0];
    assert(row.id);

    const results = await Promise.allSettled([
      createSale({invoiceNumber:`${tag}-CON-1`,items:[{productId,quantity:1,price:100,itemType:'product'}],paid:100,paymentMethod:'cash'}),
      createSale({invoiceNumber:`${tag}-CON-2`,items:[{productId,quantity:1,price:100,itemType:'product'}],paid:100,paymentMethod:'cash'})
    ]);
    const fulfilled = results.filter(x=>x.status==='fulfilled');
    const rejected = results.filter(x=>x.status==='rejected');
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    saleIds.push(fulfilled[0].value.id);
    const stock = Number((await query('SELECT current_stock FROM products WHERE id=$1',[productId])).rows[0].current_stock);
    assert.equal(stock, 0);
  });

  test.after(async () => {
    await cleanup();
  });

test('returns allocate invoice discount and persist the actual refund amount', async () => {
  await query('UPDATE products SET current_stock=3, updated_at=now() WHERE id=$1', [productId]);
  const sale = await createSale({
    invoiceNumber: `${tag}-SALE-DISCOUNT-RETURN`,
    customerId: null,
    items: [
      { productId, quantity: 1, price: 100, itemType: 'product' },
    ],
    paid: 90,
    discount: 10,
    paymentMethod: 'cash',
    userId: null,
  });
  saleIds.push(sale.id);
  const itemId = (await query('SELECT id FROM sale_items WHERE sale_id=$1 LIMIT 1',[sale.id])).rows[0].id;
  const ret = await createReturn(sale.id, [{ saleItemId:itemId, quantity:1 }], 'discounted return', null, null, null, 'cash');
  returnIds.push(ret.id);
  assert.equal(Number(ret.total), 90);
  const ri = (await query('SELECT line_total,refund_total FROM return_items WHERE return_id=$1',[ret.id])).rows[0];
  assert.equal(Number(ri.line_total), 100);
  assert.equal(Number(ri.refund_total), 90);
});

test('legacy cash return is recorded as a refund without reducing customer debt', async () => {
  await query('UPDATE products SET current_stock=5, updated_at=now() WHERE id=$1', [productId]);
  const customer = (await query(
    'INSERT INTO customers(name,phone,is_default,active) VALUES($1,$2,false,true) RETURNING id',
    [`${tag}-legacy`, `${tag}-legacy-phone`]
  )).rows[0];
  customerIds.push(customer.id);

  const sale = await createSale({
    invoiceNumber: `${tag}-SALE-LEGACY-RETURN`,
    customerId: customer.id,
    items: [{ productId, quantity: 1, price: 100, itemType: 'product' }],
    paid: 50,
    discount: 0,
    paymentMethod: 'cash',
    userId: null,
  });
  saleIds.push(sale.id);
  const itemId = (await query('SELECT id FROM sale_items WHERE sale_id=$1 LIMIT 1', [sale.id])).rows[0].id;

  const legacyReturn = await createReturn(
    sale.id, [{ saleItemId: itemId, quantity: 0.3 }], 'legacy cash refund', null, null, null, 'legacy'
  );
  returnIds.push(legacyReturn.id);
  assert.equal(Number(legacyReturn.debt_reduction), 0);
  assert.equal(Number(legacyReturn.refund_amount), 30);
  assert.equal(legacyReturn.refund_method, 'legacy');
  assert.equal(Number(await getCustomerBalanceTx({ query }, customer.id)), 50);

  const debtReturn = await createReturn(
    sale.id, [{ saleItemId: itemId, quantity: 0.3 }], 'cash return offsets debt', null, null, null, 'cash'
  );
  returnIds.push(debtReturn.id);
  assert.equal(Number(debtReturn.debt_reduction), 30);
  assert.equal(Number(debtReturn.refund_amount), 0);
  assert.equal(Number(await getCustomerBalanceTx({ query }, customer.id)), 20);

  const finalReturn = await createReturn(
    sale.id, [{ saleItemId: itemId, quantity: 0.4 }], 'cash refund after debt cleared', null, null, null, 'cash'
  );
  returnIds.push(finalReturn.id);
  assert.equal(Number(finalReturn.debt_reduction), 20);
  assert.equal(Number(finalReturn.refund_amount), 20);
  assert.equal(Number(await getCustomerBalanceTx({ query }, customer.id)), 0);

  const details = await customerDetails(customer.id);
  const ledgerSale = details.sales.find(row => row.id === sale.id);
  assert.equal(Number(ledgerSale.returned_total), 100);
  assert.equal(Number(ledgerSale.debt_reduction_total), 50);
  assert.equal(Number(ledgerSale.refunded_total), 50);

  const settlement = (await query(`
    SELECT COALESCE(SUM(debt_reduction),0) debt_reduction,
      COALESCE(SUM(refund_amount),0) refund_amount
    FROM returns WHERE sale_id=$1
  `, [sale.id])).rows[0];
  assert.equal(Number(settlement.debt_reduction), 50);
  assert.equal(Number(settlement.refund_amount), 50);

  const cashRefund = Number((await query(`
    SELECT COALESCE(SUM(cm.amount),0) amount
    FROM cash_movements cm
    JOIN returns r ON r.id=cm.reference_id
    WHERE cm.reference_type='return' AND r.sale_id=$1
  `, [sale.id])).rows[0].amount);
  assert.equal(cashRefund, 50);
});

test('dashboard profit includes discounted direct amounts with zero cost', async () => {
  await query('UPDATE products SET current_stock=10, updated_at=now() WHERE id=$1', [productId]);
  const start = new Date(Date.now() - 1000).toISOString();
  const end = new Date(Date.now() + 5000).toISOString();
  const before = await dashboard(start, end);
  const sale = await createSale({
    invoiceNumber: `${tag}-SALE-DIRECT-AMOUNT`,
    items: [
      { productId, quantity: 1, itemType: 'product' },
      { name: 'خدمة مباشرة', quantity: 1, price: 50, itemType: 'direct_amount' },
    ],
    paid: 135,
    discount: 15,
    paymentMethod: 'cash',
    userId: null,
  });
  saleIds.push(sale.id);
  const after = await dashboard(start, end);
  assert.equal(Number(sale.total), 135);
  assert.equal(Number(after.items.revenue) - Number(before.items.revenue), 135);
  assert.equal(Number(after.items.cost) - Number(before.items.cost), 10);
  assert.equal(Number(after.grossProfit) - Number(before.grossProfit), 125);
});

test('return settlement subtracts customer payments allocated after the invoice', async () => {
  await query('UPDATE products SET current_stock=10, updated_at=now() WHERE id=$1', [productId]);
  const customer = (await query(
    'INSERT INTO customers(name,phone,is_default,active) VALUES($1,$2,false,true) RETURNING id',
    [`${tag}-postpay`, `${tag}-postpay-phone`]
  )).rows[0];
  customerIds.push(customer.id);

  const sale = await createSale({
    invoiceNumber: `${tag}-SALE-POSTPAY-RETURN`,
    customerId: customer.id,
    items: [{ productId, quantity: 1, price: 100, itemType: 'product' }],
    paid: 50,
    discount: 0,
    paymentMethod: 'cash',
    userId: null,
  });
  saleIds.push(sale.id);

  const payment = await addCustomerPayment(customer.id, 20, 'payment after invoice', null);
  assert(payment.id);
  const allocatedBefore = Number((await query(
    'SELECT COALESCE(SUM(amount),0) amount FROM customer_payment_allocations WHERE customer_payment_id=$1 AND sale_id=$2',
    [payment.id, sale.id]
  )).rows[0].amount);
  assert.equal(allocatedBefore, 20);

  const itemId = (await query('SELECT id FROM sale_items WHERE sale_id=$1 LIMIT 1', [sale.id])).rows[0].id;
  const ret = await createReturn(
    sale.id, [{ saleItemId: itemId, quantity: 0.5 }], 'return after later payment', null, null, null, 'cash'
  );
  returnIds.push(ret.id);

  assert.equal(Number(ret.total), 50);
  assert.equal(Number(ret.debt_reduction), 30);
  assert.equal(Number(ret.refund_amount), 20);
  assert.equal(Number(await getCustomerBalanceTx({ query }, customer.id)), 0);
});
