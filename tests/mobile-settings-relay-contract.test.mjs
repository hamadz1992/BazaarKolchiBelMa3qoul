import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = path => readFile(new URL(path, import.meta.url), 'utf8');

test('mobile settings are queued as permission-checked relay events', async () => {
  const [edge, sync, cloud] = await Promise.all([
    read('../supabase/functions/mobile-sync-relay/index.ts'),
    read('../server/sync.mjs'),
    read('../server/cloud-account-sync.mjs')
  ]);
  assert.match(edge, /settings: "settings\.manage"/);
  assert.match(edge, /"settings\.store\.updated", "settings\.stagnant\.updated"/);
  assert.match(edge, /entityType === "settings" && entityId === "store-settings"/);
  assert.match(sync, /settings_update: 'settings\.manage'/);
  assert.match(sync, /entityType === 'settings_update'[\s\S]*?UPDATE store_settings[\s\S]*?stagnant_days/);
  assert.match(cloud, /entityType === 'settings'[\s\S]*?settings\.store\.updated[\s\S]*?settings\.stagnant\.updated/);
  assert.match(cloud, /entityType === 'settings' \? 'settings\.manage'/);
});
