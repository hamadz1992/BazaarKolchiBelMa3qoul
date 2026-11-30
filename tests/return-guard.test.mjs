import assert from 'node:assert/strict';
import test from 'node:test';
import crypto from 'node:crypto';

const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl) throw new Error('TEST_DATABASE_URL is required for financial tests');
process.env.DATABASE_URL = databaseUrl;

const { query, pool } = await import('../server/db.mjs');
const { createSale } = await import('../server/sales.mjs');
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
    createReturn(saleId, [], 'empty return', null),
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

test.after(cleanup);
