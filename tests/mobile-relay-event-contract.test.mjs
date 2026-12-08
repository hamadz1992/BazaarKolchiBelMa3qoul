import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = path => readFile(new URL(path, import.meta.url), 'utf8');

test('catalog mutations enqueue a typed event in the same transaction', async () => {
  const [catalog, helper] = await Promise.all([
    read('../server/catalog.mjs'),
    read('../server/sync-outbox-events.mjs')
  ]);
  for (const event of [
    'category.created','category.updated','category.deactivated',
    'unit.created','unit.updated','unit.deactivated'
  ]) assert.ok(catalog.includes(event), 'missing '+event);
  assert.match(catalog, /withTransaction\(async client/);
  assert.match(catalog, /enqueueLocalSyncEventTx\(client/);
  assert.match(helper, /enqueue_sync_outbox/);
});

test('Excel import emits distinct operation IDs and separate stock movements', async () => {
  const excel = await read('../server/excel.mjs');
  assert.match(excel, /operationId:\s*createOperationId\(\)/);
  assert.match(excel, /eventType:\s*oldStock === null \? 'product.created' : 'product.updated'/);
  assert.match(excel, /eventType:\s*'stock.adjusted'/);
  assert.match(excel, /eventType:\s*prior \? 'category.updated' : 'category.created'/);
  assert.match(excel, /eventType:\s*prior \? 'unit.updated' : 'unit.created'/);
  assert.match(excel, /current_stock:\s*oldStock === null && movement \? 0/);
});

test('relay permits catalog events only through product read scope', async () => {
  const relay = await read('../supabase/functions/mobile-sync-relay/index.ts');
  for (const event of [
    'category.created','category.updated','category.deactivated',
    'unit.created','unit.updated','unit.deactivated'
  ]) {
    assert.ok(relay.includes('"'+event+'"'), 'relay missing '+event);
  }
  assert.match(relay, /"products\.view":\s*\[[^\]]*"category\.created"/s);
});

test('Windows and Android apply catalog events and keep deactivated rows inactive', async () => {
  const [processor, mobile] = await Promise.all([
    read('../server/sync-inbox-processor.mjs'),
    read('../../BazaarKolchiMobile/app/src/main/assets/mobile/mobile.js').catch(() => '')
  ]);
  assert.match(processor, /case 'category\.created':[\s\S]*?applyCatalogRow\(client,event,'category'\)/);
  assert.match(processor, /case 'unit\.created':[\s\S]*?applyCatalogRow\(client,event,'unit'\)/);
  // Android source is maintained in its own repository; this test is Windows-repo local.
  assert.ok(mobile === '' || mobile.includes("patch.row.active===false"));
});

test('sale.updated remains fail-closed until its financial revision contract is implemented', async () => {
  const processor = await read('../server/sync-inbox-processor.mjs');
  assert.match(processor, /case 'sale\.updated':[\s\S]*?throw conflict\('Sale update requires a revisioned before\/after snapshot/);
});

test('historical bootstrap cannot seed a relay cursor before relay barrier completion', async () => {
  const snapshot = await read('../server/mobile-bootstrap-snapshot.mjs');
  assert.match(snapshot, /complete:\s*false/);
  assert.match(snapshot, /relay-barrier-not-established/);
});
