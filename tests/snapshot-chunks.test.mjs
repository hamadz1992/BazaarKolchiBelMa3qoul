import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createSnapshotUploadPlan,
  iterateSnapshotUploadChunks,
  SNAPSHOT_UPLOAD_COLLECTIONS
} from '../server/snapshot-chunks.mjs';

function snapshot(overrides = {}) {
  return Object.fromEntries(SNAPSHOT_UPLOAD_COLLECTIONS.map(name => [name, []]).concat([
    ['recordCounts', {}], ['settings', {}], ['serverTime', '2026-12-18T00:00:00.000Z']
  ]).map(([key, value]) => [key, overrides[key] ?? value]));
}

test('snapshot upload plan emits bounded, ordered, verifiable collection chunks', () => {
  const data = snapshot({ products: Array.from({ length: 40 }, (_, id) => ({ id, name: 'x'.repeat(80) })) });
  const plan = createSnapshotUploadPlan(data, { maxChunkBytes: 1200 });
  const chunks = [...iterateSnapshotUploadChunks(data, plan)];
  assert.equal(chunks.length, plan.totalChunks);
  assert.equal(chunks[0].collection, '__meta');
  assert.deepEqual(chunks[0].payload.products, []);
  const productChunks = chunks.filter(chunk => chunk.collection === 'products');
  assert.equal(productChunks.reduce((sum, chunk) => sum + chunk.rowCount, 0), 40);
  assert.deepEqual(productChunks.map(chunk => chunk.chunkIndex), productChunks.map((_, i) => i));
  assert.ok(productChunks.every(chunk => Buffer.byteLength(JSON.stringify(chunk.payload)) <= 1200));
  assert.ok(chunks.every(chunk => /^[0-9a-f]{64}$/.test(chunk.payloadSha256)));
  assert.equal(plan.manifest.find(item => item.collection === 'products').rowCount, 40);
});

test('snapshot upload plan rejects missing collections and oversized individual rows', () => {
  const missing = snapshot();
  delete missing.products;
  assert.throws(() => createSnapshotUploadPlan(missing), /collection products is missing/);
  const oversized = snapshot({ products: [{ description: 'x'.repeat(2000) }] });
  assert.throws(() => createSnapshotUploadPlan(oversized, { maxChunkBytes: 1000 }), /single snapshot row/);
});

test('snapshot upload plan enforces aggregate byte, chunk and row limits', () => {
  const data = snapshot({ products: [{ id: 1 }, { id: 2 }] });
  assert.throws(() => createSnapshotUploadPlan(data, { maxTotalBytes: 10 }), /256 MB upload limit/);
  assert.throws(() => createSnapshotUploadPlan(data, { maxChunks: 0 }), /too many upload chunks/);
  assert.throws(() => createSnapshotUploadPlan(data, { maxRows: 1 }), /safe limit/);
});
