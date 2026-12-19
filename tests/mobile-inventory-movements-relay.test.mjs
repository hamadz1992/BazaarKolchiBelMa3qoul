import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('cloud relay serves inventory movements to authorized mobile users', async () => {
  const edge = await readFile(new URL('../supabase/functions/mobile-sync-relay/index.ts', import.meta.url), 'utf8');
  assert.match(edge, /requestUrl\.pathname\.endsWith\("\/api\/inventory\/movements"\)\) return await mobileInventoryMovements\(req\)/);
  assert.match(edge, /async function mobileInventoryMovements\(req: Request\)/);
  assert.match(edge, /permissions\.includes\("inventory\.view"\)/);
  assert.match(edge, /snapshot\.inventoryMovements/);
  assert.match(edge, /product_name:/);
});
