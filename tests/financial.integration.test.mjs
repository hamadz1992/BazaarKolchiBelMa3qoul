
import assert from 'node:assert/strict';
import test from 'node:test';
import crypto from 'node:crypto';

const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl) throw new Error("TEST_DATABASE_URL is required for financial tests");
  process.env.DATABASE_URL = databaseUrl;

  const { query, pool } = await import('../server/db.mjs');
  const { createSale, updateSale, cancelSale } = await import('../server/sales.mjs');
  const { createProduct, updateProduct } = await import('../server/products.mjs');
  const { createReturn } = await import('../server/returns.mjs');
  const { addCustomerPayment, getCustomerBalanceTx } = await import('../server/customers.mjs');

  const tag = `TEST-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  let productId, customerId;
  const customerIds = [];
  const saleIds = [];
  const returnIds = [];

  async function cleanup() {
    await query('BEGIN');
    try {
      if (returnIds.length) {
        await query('DELETE FROM audit_logs WHERE entity_type=$1 AND entity_id = ANY($2::uuid[])', ['return', returnIds]);
        await query('DELETE FROM return_items WHERE return_id = ANY($1::uuid[])', [returnIds]);
        await query('DELETE FROM returns WHERE id = ANY($1::uuid[])', [returnIds]);
      }
      if (saleIds.length) {
        await query('DELETE FROM customer_payment_allocations WHERE customer_payment_id IN (SELECT id FROM customer_payments WHERE customer_id=$1)', [customerId]);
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
    await assert.rejects(
      createProduct({name:`${tag}-negative-opening-stock`,stock:-1,purchasePrice:1,salePrice:2},null),
      error=>error.statusCode===400
    );
    await assert.rejects(
      updateProduct(productId,{stock:-1},null),
      error=>error.statusCode===400
    );
    assert.equal(Number((await query('SELECT current_stock FROM products WHERE id=$1',[productId])).rows[0].current_stock),10,
      'invalid negative product stock must leave the existing balance unchanged');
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
    const ret = await createReturn(sale.id, [{ saleItemId: itemId, quantity: 0.3 }], 'partial test', null);
    returnIds.push(ret.id);
    assert.equal(Number(ret.total), 30);

    const balanceAfterReturn = Number(await getCustomerBalanceTx({ query }, customerId));
    assert.equal(balanceAfterReturn, 0);

    const allocation = Number((await query(
      'SELECT COALESCE(SUM(amount),0) AS v FROM customer_payment_allocations WHERE customer_payment_id=$1',[payment.id]
    )).rows[0].v);
    assert.equal(allocation, 20);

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

  test('fractional duplicate cart lines reconcile at PostgreSQL three-decimal stock precision', async () => {
    await query('UPDATE products SET current_stock=0.3, updated_at=now() WHERE id=$1',[productId]);
    const sale=await createSale({
      invoiceNumber:`${tag}-FRACTIONAL-DUPLICATE-LINES`,
      items:[
        {productId,quantity:0.1,price:100,itemType:'product'},
        {productId,quantity:0.2,price:100,itemType:'product'}
      ],
      paid:30,discount:0,paymentMethod:'cash',userId:null
    });
    saleIds.push(sale.id);
    assert.equal(Number((await query('SELECT current_stock FROM products WHERE id=$1',[productId])).rows[0].current_stock),0);
    assert.equal(Number((await query('SELECT SUM(quantity) AS q FROM sale_items WHERE sale_id=$1',[sale.id])).rows[0].q),0.3);
  });

  test('duplicate cart lines cannot oversell a product with one unit in stock', async () => {
    await query('UPDATE products SET current_stock=1, updated_at=now() WHERE id=$1', [productId]);
    const invoiceNumber = `${tag}-DUPLICATE-LINES`;
    await assert.rejects(
      createSale({
        invoiceNumber,
        items: [
          { productId, quantity: 1, price: 100, itemType: 'product' },
          { productId, quantity: 1, price: 100, itemType: 'product' },
        ],
        paid: 200,
        discount: 0,
        paymentMethod: 'cash',
        userId: null,
      }),
      error => error.statusCode === 409
    );
    assert.equal(
      Number((await query('SELECT current_stock FROM products WHERE id=$1', [productId])).rows[0].current_stock),
      1,
      'rejected duplicate-line sale must not decrement stock'
    );
    assert.equal(
      Number((await query('SELECT COUNT(*) AS n FROM sales WHERE invoice_number=$1', [invoiceNumber])).rows[0].n),
      0,
      'rejected duplicate-line sale must not persist its invoice'
    );
  });
  
  test('editing an invoice with duplicate SKU lines cannot oversell restored stock', async () => {
    await query('UPDATE products SET current_stock=1, updated_at=now() WHERE id=$1', [productId]);
    const sale = await createSale({
      invoiceNumber: `${tag}-EDIT-DUPLICATE-LINES`,
      items: [{ productId, quantity: 1, price: 100, itemType: 'product' }],
      paid: 100,
      discount: 0,
      paymentMethod: 'cash',
      userId: null,
    });
    saleIds.push(sale.id);
    assert.equal(Number((await query('SELECT current_stock FROM products WHERE id=$1',[productId])).rows[0].current_stock),0);
    await assert.rejects(
      updateSale(sale.id, {
        items: [
          { productId, quantity: 1, price: 100, itemType: 'product' },
          { productId, quantity: 1, price: 100, itemType: 'product' },
        ],
        paid: 200,
        discount: 0,
        paymentMethod: 'cash',
        userId: null,
      }),
      error => error.statusCode === 409
    );
    assert.equal(Number((await query('SELECT current_stock FROM products WHERE id=$1',[productId])).rows[0].current_stock),0,
      'rejected invoice edit must roll back the restored stock');
    assert.equal(Number((await query('SELECT total FROM sales WHERE id=$1',[sale.id])).rows[0].total),100,
      'rejected invoice edit must retain the original invoice total');
    assert.equal(Number((await query('SELECT COUNT(*) AS n FROM sale_items WHERE sale_id=$1',[sale.id])).rows[0].n),1,
      'rejected invoice edit must retain the original invoice item');
  });

  test.after(async () => {
    await cleanup();
  });

test('duplicate return lines cannot return more than the sold quantity', async () => {
  await query('UPDATE products SET current_stock=1, updated_at=now() WHERE id=$1', [productId]);
  const sale=await createSale({
    invoiceNumber:`${tag}-DUPLICATE-RETURN`,
    items:[{productId,quantity:1,price:100,itemType:'product'}],
    paid:100,discount:0,paymentMethod:'cash',userId:null
  });
  saleIds.push(sale.id);
  const itemId=(await query('SELECT id FROM sale_items WHERE sale_id=$1 LIMIT 1',[sale.id])).rows[0].id;
  await assert.rejects(
    createReturn(sale.id,[
      {saleItemId:itemId,quantity:0.6},
      {saleItemId:itemId,quantity:0.6}
    ],'duplicate line over-return',null),
    error=>error.statusCode===409
  );
  assert.equal(Number((await query('SELECT current_stock FROM products WHERE id=$1',[productId])).rows[0].current_stock),0,
    'rejected over-return must not add stock');
  assert.equal(Number((await query('SELECT COUNT(*) AS n FROM returns WHERE sale_id=$1',[sale.id])).rows[0].n),0,
    'rejected over-return must not persist a return');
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
  const ret = await createReturn(sale.id, [{ saleItemId:itemId, quantity:1 }], 'discounted return', null);
  returnIds.push(ret.id);
  assert.equal(Number(ret.total), 90);
  const ri = (await query('SELECT line_total,refund_total FROM return_items WHERE return_id=$1',[ret.id])).rows[0];
  assert.equal(Number(ri.line_total), 100);
  assert.equal(Number(ri.refund_total), 90);
});
