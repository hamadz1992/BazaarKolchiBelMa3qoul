import assert from 'node:assert/strict';
import test from 'node:test';
import crypto from 'node:crypto';

const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl) throw new Error('TEST_DATABASE_URL is required for sync concurrency tests');
process.env.DATABASE_URL = databaseUrl;

const { query, pool } = await import('../server/db.mjs');
const { applySyncOperation } = await import('../server/sync.mjs');

const tag = `SYNC-STRESS-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
let productId;
let shortageProductId;
const operationId = `${tag}-SALE`;

async function cleanup() {
  await query('BEGIN');
  try {
    await query(`DELETE FROM audit_logs WHERE entity_type='sale' AND entity_id IN (SELECT id FROM sales WHERE invoice_number LIKE $1)`, [`${tag}-%`]);
    await query(`DELETE FROM payments WHERE sale_id IN (SELECT id FROM sales WHERE invoice_number LIKE $1)`, [`${tag}-%`]);
    await query(`DELETE FROM sale_items WHERE sale_id IN (SELECT id FROM sales WHERE invoice_number LIKE $1)`, [`${tag}-%`]);
    await query(`DELETE FROM sync_events WHERE device_id=$1 OR operation_id=$2`, [tag, operationId]);
    await query(`DELETE FROM sales WHERE invoice_number LIKE $1`, [`${tag}-%`]);
    for (const id of [productId, shortageProductId].filter(Boolean)) {
      await query('DELETE FROM stock_movements WHERE product_id=$1', [id]);
      await query('DELETE FROM products WHERE id=$1', [id]);
    }
    await query('COMMIT');
  } catch (error) {
    await query('ROLLBACK');
    throw error;
  } finally {
    await pool.end();
  }
}

test('10 concurrent retries of the same sale produce one sale and one stock decrement', async () => {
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

  const results = await Promise.all(
    Array.from({ length: 10 }, () =>
      applySyncOperation({
        deviceId: tag,
        operationId,
        entityType: 'sale',
        payload,
        userId: null,
      })
    )
  );

  const applied = results.filter((r) => r.data.applied);
  const duplicates = results.filter((r) => r.data.duplicate);
  assert.equal(applied.length, 1);
  assert.equal(duplicates.length, 9);

  const saleCount = Number(
    (await query(`SELECT COUNT(*) n FROM sales WHERE invoice_number LIKE $1`, [`${tag}-%`])).rows[0].n
  );
  assert.equal(saleCount, 1);

  const stock = Number(
    (await query('SELECT current_stock FROM products WHERE id=$1', [productId])).rows[0].current_stock
  );
  assert.equal(stock, 0);

  const eventCount = Number(
    (await query(`SELECT COUNT(*) n FROM sync_events WHERE device_id=$1 AND operation_id=$2`, [tag, operationId])).rows[0].n
  );
  assert.equal(eventCount, 1);
});

test.after(cleanup);


test('a phone sale cannot create stock to cover a shortage', async () => {
  const product = (await query(`
    INSERT INTO products(name,barcode,purchase_price,sale_price,current_stock,minimum_stock,active)
    VALUES($1,$2,10,100,0,0,true) RETURNING id`, [`${tag}-shortage-product`, `${tag}-shortage-barcode`])).rows[0];
  shortageProductId = product.id;
  const saleId = crypto.randomUUID();

  await assert.rejects(
    applySyncOperation({
      deviceId: tag,
      operationId: `${tag}-SHORTAGE-SALE`,
      entityType: 'sale',
      payload: {
        id: saleId,
        items: [{ productId: shortageProductId, quantity: 1, price: 100, itemType: 'product' }],
        paid: 100,
        discount: 0,
        paymentMethod: 'cash',
      },
      userId: null,
    }),
    error => error.statusCode === 409
  );

  const stock = Number((await query('SELECT current_stock FROM products WHERE id=$1', [shortageProductId])).rows[0].current_stock);
  assert.equal(stock, 0);
  const movements = Number((await query('SELECT COUNT(*) n FROM stock_movements WHERE product_id=$1', [shortageProductId])).rows[0].n);
  assert.equal(movements, 0);
  const sales = Number((await query('SELECT COUNT(*) n FROM sales WHERE id=$1', [saleId])).rows[0].n);
  assert.equal(sales, 0);
});
