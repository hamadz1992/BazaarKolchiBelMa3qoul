import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cloudSync = fs.readFileSync(path.join(root, 'server', 'cloud-account-sync.mjs'), 'utf8');
const relay = fs.readFileSync(path.join(root, 'supabase', 'functions', 'payzina-sync-relay', 'index.ts'), 'utf8');

test('snapshot completeness counts are queried independently inside one repeatable-read transaction', () => {
  assert.match(cloudSync, /SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY/);
  assert.match(cloudSync, /const independentCountResult = await run\([\s\S]*?FROM products[\s\S]*?FROM sale_items[\s\S]*?FROM return_items[\s\S]*?FROM customer_payment_allocations/);
  for (const table of [
    'products', 'customers', 'sales', 'sale_items', 'payments', 'returns',
    'return_items', 'customer_payments', 'customer_payment_allocations',
    'stock_movements', 'expenses', 'categories', 'units', 'favorite_products',
    'cash_sessions', 'cash_movements', 'suppliers', 'supplier_debts',
    'supplier_payments', 'sale_revisions', 'product_barcodes'
  ]) {
    assert.match(cloudSync, new RegExp('FROM ' + table.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  }
  assert.match(cloudSync, /const countMismatch = Object\.entries\(actualCounts\)\.find/);
  assert.match(cloudSync, /if \(countMismatch\)\s*\{/);
  assert.match(cloudSync, /const recordCounts = \{\s*\.\.\.Object\.fromEntries\(Object\.entries\(independentCounts\)/);
});

test('cloud catalog snapshots include only active categories and units with matching independent counts', () => {
  assert.match(cloudSync, /FROM categories WHERE active=true\) AS categories/);
  assert.match(cloudSync, /FROM units WHERE active=true\) AS units/);
  assert.match(cloudSync, /SELECT \* FROM categories WHERE active=true ORDER BY name,id/);
  assert.match(cloudSync, /SELECT \* FROM units WHERE active=true ORDER BY name,id/);
  assert.match(cloudSync, /categories: categories\.length/);
  assert.match(cloudSync, /units: units\.length/);
});

test('nested sale, return and payment-allocation records are checked against source-table counts', () => {
  assert.match(cloudSync, /saleItems: saleItems\.length/);
  assert.match(cloudSync, /returnItems: returns\.reduce/);
  assert.match(cloudSync, /customerPaymentAllocations: customerPayments\.reduce/);
  assert.match(relay, /const expectedNestedCounts: Record<string, \{ countKey: string; actual: number \}>/);
  assert.match(relay, /returnItems: \{/);
  assert.match(relay, /customerPaymentAllocations: \{/);
  assert.match(relay, /expected !== check\.actual/);
});

test('a count mismatch aborts snapshot construction before payload return', () => {
  const mismatch = cloudSync.indexOf('if (countMismatch)');
  assert.notEqual(mismatch, -1, 'independent count mismatch guard must exist');
  const mismatchThrow = cloudSync.indexOf('throw new Error(`Cloud snapshot ${field} count mismatch:', mismatch);
  assert.notEqual(mismatchThrow, -1, 'count mismatch must throw before a snapshot can be returned');
  const returned = cloudSync.indexOf('return {', mismatchThrow);
  assert.notEqual(returned, -1, 'snapshot return must remain present after the validation guard');
  assert.match(cloudSync.slice(returned, returned + 120), /serverTime:/);
});
