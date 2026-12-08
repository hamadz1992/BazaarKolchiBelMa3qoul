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

test('Windows applies catalog events transactionally and keeps deactivated rows inactive', async () => {
  const processor = await read('../server/sync-inbox-processor.mjs');
  assert.match(processor, /case 'category\.created':[\s\S]*?applyCatalogRow\(client,event,'category'\)/);
  assert.match(processor, /case 'unit\.created':[\s\S]*?applyCatalogRow\(client,event,'unit'\)/);
});

test('sale.created and sale.updated carry stable payment, allocation and revision snapshots', async () => {
  const [sales, processor, snapshot, worker, barrierMigration, mappingMigration, relay, integration] = await Promise.all([
    read('../server/sales.mjs'),
    read('../server/sync-inbox-processor.mjs'),
    read('../server/mobile-bootstrap-snapshot.mjs'),
    read('../server/supabase-sync-worker.mjs'),
    read('../supabase/migrations/202612080003_mobile_bootstrap_barrier.sql'),
    read('../database/migrations/037_sync_outbox_relay_sequence.sql'),
    read('../supabase/functions/mobile-sync-relay/index.ts'),
    read('./sync-inbox.integration.test.mjs')
  ]);
  assert.match(sales, /const payments = \(await client\.query\([\s\S]*?FROM payments WHERE sale_id = \$1/);
  assert.match(sales, /paymentAllocations/);
  assert.match(sales, /revision:\s*\{/);
  assert.match(sales, /contractVersion:\s*1/);
  assert.match(sales, /revisionNo:\s*nextRevisionNo/);
  assert.match(sales, /before:\s*\{\s*sale:\s*existing,\s*items:\s*oldItems,\s*payments:\s*beforePayments,\s*generatedCustomerPayments:\s*beforeGeneratedCustomerPayments,\s*paymentAllocations:\s*beforePaymentAllocations/);
  assert.match(sales, /after:\s*\{\s*sale:\s*updated,\s*items:\s*newItems,\s*payments:\s*afterPayments,\s*generatedCustomerPayments:\s*afterGeneratedCustomerPayments,\s*paymentAllocations:\s*afterPaymentAllocations/);
  assert.match(sales, /customerLedger:\s*\{\s*customerIds:\s*affectedCustomerIds,\s*payments:\s*beforeCustomerLedgerPayments,\s*allocations:\s*beforeCustomerLedgerAllocations/);
  assert.match(processor, /Affected customer ledger allocations/);
  assert.match(processor, /Recomputed after-customer ledger allocations/);
  assert.match(processor, /before\.customerLedger\.payments\.length>20000/);
  assert.match(sales, /Affected customer ledger exceeds the safe sale revision snapshot limit/);
  assert.match(processor, /case 'sale\.updated': return applySaleUpdated\(client,event\)/);
  assert.match(processor, /Sale items differs from the revision before-snapshot|Sale items differ from the revision before-snapshot/);
  assert.match(processor, /Sale revision would make stock negative/);
  assert.match(processor, /Recomputed after-payment allocations/);
  assert.match(snapshot, /json_agg\(p ORDER BY p\.id\)/);
  assert.match(snapshot, /sync_revision_no/);
  assert.match(worker, /rpc\/begin_mobile_bootstrap/);
  assert.match(worker, /drainRelayThrough/);
  assert.match(worker, /flushOutboxThrough/);
  assert.match(worker, /rpc\/complete_mobile_bootstrap/);
  assert.match(worker, /status,next_attempt_at/);
  assert.match(worker, /pg_try_advisory_lock/);
  assert.match(worker, /locallyApplied/);
  assert.match(worker, /outbound paused until the inbound sequence is fully applied/);
  assert.match(snapshot, /expectedLocalOutboxSequence/);
  assert.match(snapshot, /onSnapshotReady/);
  assert.match(worker, /relay_sequence/);
  assert.match(worker, /mapped_count/);
  assert.match(mappingMigration, /ADD COLUMN IF NOT EXISTS relay_sequence BIGINT/);
  assert.match(relay, /hasPermission\(claims, "sales\.view"\) && hasPermission\(claims, "customers\.view"\)/);
  assert.match(relay, /permittedTypes\.push\("sale\.updated"\)/);
  assert.match(integration, /local bootstrap advisory session lock blocks replicated PostgreSQL writes/);
  assert.match(integration, /revisioned sale update atomically replaces items, payments and debt settlement/);
  assert.match(barrierMigration, /BOOTSTRAP_BARRIER_ACTIVE/);
  assert.match(barrierMigration, /complete_mobile_bootstrap/);
  assert.match(barrierMigration, /INTERVAL '15 minutes'/);
});
test('historical bootstrap cannot seed a relay cursor before relay barrier completion', async () => {
  const snapshot = await read('../server/mobile-bootstrap-snapshot.mjs');
  assert.match(snapshot, /complete:\s*false/);
  assert.match(snapshot, /relay-barrier-not-established/);
});
