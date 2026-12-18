import assert from 'node:assert/strict';
import test from 'node:test';
import crypto from 'node:crypto';

const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl) throw new Error('TEST_DATABASE_URL is required for financial tests');
process.env.DATABASE_URL = databaseUrl;

const { query, pool } = await import('../server/db.mjs');
const { createSale, cancelSale, updateSale } = await import('../server/sales.mjs');
const { createReturn } = await import('../server/returns.mjs');

const tag = `RETURN-GUARD-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
let productId;
let saleId;

async function cleanup() {
  await query('BEGIN');
  try {
    if (saleId) {
      await query('DELETE FROM audit_logs WHERE entity_type=$1 AND entity_id IN (SELECT id FROM returns WHERE sale_id=$2)', ['return', saleId]);
      await query('DELETE FROM return_items WHERE return_id IN (SELECT id FROM returns WHERE sale_id=$1)', [saleId]);
      await query('DELETE FROM returns WHERE sale_id=$1', [saleId]);
      await query('DELETE FROM payments WHERE sale_id=$1', [saleId]);
      await query('DELETE FROM sale_items WHERE sale_id=$1', [saleId]);
      await query('DELETE FROM sales WHERE id=$1', [saleId]);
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

test('return rejects an empty item list without creating a zero-value return', async () => {
  const product = (await query(`
    INSERT INTO products(name,barcode,purchase_price,sale_price,current_stock,minimum_stock,active)
    VALUES($1,$2,10,100,2,0,true) RETURNING id
  `, [`${tag}-product`, `${tag}-barcode`])).rows[0];
  productId = product.id;

  const sale = await createSale({
    invoiceNumber: `${tag}-SALE`,
    customerId: null,
    items: [{ productId, quantity: 1, price: 100, itemType: 'product' }],
    paid: 100,
    discount: 0,
    paymentMethod: 'cash',
    userId: null,
  });
  saleId = sale.id;

  const beforeStock = Number((await query(
    'SELECT current_stock FROM products WHERE id=$1', [productId]
  )).rows[0].current_stock);

  await assert.rejects(
    createReturn(saleId, [], 'empty return', null, null, null, 'cash'),
    error => error?.statusCode === 400
  );

  const saleRow = (await query(
    'SELECT status FROM sales WHERE id=$1', [saleId]
  )).rows[0];
  assert.equal(saleRow.status, 'completed');

  const returnCount = Number((await query(
    'SELECT COUNT(*) AS n FROM returns WHERE sale_id=$1', [saleId]
  )).rows[0].n);
  assert.equal(returnCount, 0);

  const afterStock = Number((await query(
    'SELECT current_stock FROM products WHERE id=$1', [productId]
  )).rows[0].current_stock);
  assert.equal(afterStock, beforeStock);
});


test('return rejects non-finite and duplicate item quantities before changing stock', async () => {
  const itemId = (await query(
    'SELECT id FROM sale_items WHERE sale_id=$1', [saleId]
  )).rows[0].id;
  const beforeStock = Number((await query(
    'SELECT current_stock FROM products WHERE id=$1', [productId]
  )).rows[0].current_stock);

  await assert.rejects(
    createReturn(saleId, [{ saleItemId: itemId, quantity: Number.NaN }], 'invalid quantity', null, null, null, 'cash'),
    error => error?.statusCode === 400
  );
  await assert.rejects(
    createReturn(saleId, [
      { saleItemId: itemId, quantity: 0.6 },
      { saleItemId: itemId, quantity: 0.6 },
    ], 'duplicate item rows', null, null, null, 'cash'),
    error => error?.statusCode === 409
  );

  assert.equal(Number((await query(
    'SELECT COUNT(*) AS n FROM returns WHERE sale_id=$1', [saleId]
  )).rows[0].n), 0);
  assert.equal(Number((await query(
    'SELECT current_stock FROM products WHERE id=$1', [productId]
  )).rows[0].current_stock), beforeStock);
});

test('return accepts the remaining quantity once and rejects a second over-return', async () => {
  const itemId = (await query(
    'SELECT id FROM sale_items WHERE sale_id=$1', [saleId]
  )).rows[0].id;
  const beforeStock = Number((await query(
    'SELECT current_stock FROM products WHERE id=$1', [productId]
  )).rows[0].current_stock);

  const created = await createReturn(
    saleId, [{ saleItemId: itemId, quantity: 1 }], 'valid return', null, null, null, 'cash'
  );
  assert.equal(Number(created.total), 100);
  assert.equal(Number((await query(
    'SELECT current_stock FROM products WHERE id=$1', [productId]
  )).rows[0].current_stock), beforeStock + 1);

  await assert.rejects(
    createReturn(saleId, [{ saleItemId: itemId, quantity: 1 }], 'over return', null, null, null, 'cash'),
    error => error?.statusCode === 409
  );
  assert.equal(Number((await query(
    'SELECT COUNT(*) AS n FROM returns WHERE sale_id=$1', [saleId]
  )).rows[0].n), 1);

  await assert.rejects(
    cancelSale(saleId, { reason: 'cancel after return' }),
    error => error?.statusCode === 409
  );
  await assert.rejects(
    updateSale(saleId, {
      items: [{ productId, quantity: 1, price: 100, itemType: 'product' }],
      paid: 100,
      discount: 0,
    }),
    error => error?.statusCode === 409
  );
  assert.equal((await query(
    'SELECT status FROM sales WHERE id=$1', [saleId]
  )).rows[0].status, 'returned');
});

test.after(cleanup);
