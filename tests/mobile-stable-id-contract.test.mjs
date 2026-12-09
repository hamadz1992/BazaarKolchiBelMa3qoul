import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const products = await readFile(new URL('../server/products.mjs', import.meta.url), 'utf8');
const customers = await readFile(new URL('../server/customers.mjs', import.meta.url), 'utf8');

test('mobile product creation accepts a caller-assigned UUID and keeps it in the outbox snapshot', () => {
  assert.match(products, /INSERT INTO products\(id,barcode,name,[\s\S]*?COALESCE\(\$1::uuid,gen_random_uuid\(\)\)/);
  assert.match(products, /\[d\.id\|\|null,barcode,d\.name/);
  assert.match(products, /product:r\.rows\[0\]/);
});

test('mobile customer creation accepts a caller-assigned UUID and keeps it in the outbox snapshot', () => {
  assert.match(customers, /INSERT INTO customers\(id,name,phone,address,note,is_default,active\)[\s\S]*?COALESCE\(\$1::uuid,gen_random_uuid\(\)\)/);
  assert.match(customers, /d\.id \|\| null,[\s\S]*?JSON\.stringify\(\{ customer \}\)/);
});


test('cloud product create records its opening stock movement idempotently without incrementing stock twice', async () => {
  const processor = await readFile(new URL('../server/sync-inbox-processor.mjs', import.meta.url), 'utf8');
  assert.match(processor, /const opening=event\.payload\?\.openingStockMovement/);
  assert.match(processor, /SELECT product_id,type,quantity FROM stock_movements WHERE id=\$1 FOR UPDATE/);
  assert.match(processor, /INSERT INTO stock_movements\(id,product_id,type,quantity,note,created_at\)/);
  assert.match(processor, /Opening stock movement ID already exists with different data/);
});

test('Windows consumes cloud sales, customer payments and returns through transactional inbox handlers', async () => {
  const processor = await readFile(new URL('../server/sync-inbox-processor.mjs', import.meta.url), 'utf8');
  const worker = await readFile(new URL('../server/supabase-sync-worker.mjs', import.meta.url), 'utf8');
  assert.match(processor, /case 'sale\.created': return applySaleCreated\(client,event\)/);
  assert.match(processor, /case 'customer_payment\.created':[\s\S]*?return applyCustomerPayment\(client,event\)/);
  assert.match(processor, /case 'return\.created': return applyReturnCreated\(client,event\)/);
  assert.match(processor, /ON CONFLICT\(id\) DO NOTHING RETURNING id/);
  assert.match(processor, /Sale payment snapshot is invalid/);
  assert.match(processor, /Return quantity exceeds the remaining sold quantity/);
  assert.match(worker, /await receiveBatch\(config\);[\s\S]*?await processSyncInbox\(BATCH_SIZE\)/);
});

test('Windows inbound relay failures block later events rather than skipping financial history', async () => {
  const processor = await readFile(new URL('../server/sync-inbox-processor.mjs', import.meta.url), 'utf8');
  assert.match(processor, /ORDER BY sequence LIMIT 1/);
  assert.match(processor, /if\(isConflict\)conflicts\+\+; else failed\+\+;[\s\S]*?break;/);
});
