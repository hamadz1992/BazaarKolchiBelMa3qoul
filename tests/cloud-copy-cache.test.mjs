import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createCloudCopyCache } from '../server/cloud-copy-cache.mjs';

test('cloud comparison base survives process recreation and is scoped to its store', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'bazaar-cloud-copy-'));
  const filePath = path.join(directory, 'copy.json.gz');
  try {
    const first = createCloudCopyCache({ filePath });
    const snapshot = { products: [{ id: 'p1', current_stock: 4 }], sales: [], serverTime: 'ignored' };
    await first.save({ storeId: 'store-a', version: 17, snapshot });
    const restarted = createCloudCopyCache({ filePath });
    assert.deepEqual(await restarted.load('store-a'), { storeId: 'store-a', version: 17, snapshot });
    assert.equal(await restarted.load('store-b'), null);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('corrupt or incomplete cloud comparison cache fails closed', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'bazaar-cloud-copy-'));
  const filePath = path.join(directory, 'copy.json.gz');
  try {
    const cache = createCloudCopyCache({ filePath });
    await cache.save({ storeId: 'store-a', version: 2, snapshot: { products: [] } });
    await fs.writeFile(filePath, Buffer.from('not a gzip file'));
    assert.equal(await cache.load('store-a'), null);
    await assert.rejects(() => cache.save({ storeId: '', version: 0, snapshot: {} }));
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});
