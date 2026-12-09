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
