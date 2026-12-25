import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = path => readFile(new URL(path, import.meta.url), 'utf8');

test('mobile settings are queued as permission-checked relay events', async () => {
  const [edge, sync, cloud] = await Promise.all([
    read('../supabase/functions/payzina-sync-relay/index.ts'),
    read('../server/sync.mjs'),
    read('../server/cloud-account-sync.mjs')
  ]);
  assert.match(edge, /settings: "settings\.manage"/);
  assert.match(edge, /"settings\.store\.updated", "settings\.stagnant\.updated", "settings\.zakat\.updated"/);
  assert.match(edge, /entityType === "settings" && entityId === ""/);
  assert.match(sync, /settings_update: 'settings\.manage'/);
  assert.match(sync, /entityType === 'settings_update'[\s\S]*?UPDATE store_settings[\s\S]*?stagnant_days/);
  assert.match(sync, /payload.section === 'zakat'[\s\S]*?zakat_nisab/);
  assert.match(cloud, /entityType === 'settings'[\s\S]*?settings\.store\.updated[\s\S]*?settings\.stagnant\.updated[\s\S]*?settings\.zakat\.updated/);
});


test('PayZina function names preserve relay compatibility without legacy FCM secret fallback', async () => {
  const [cloud, notifications, relay, fcm] = await Promise.all([
    read('../server/cloud-account-sync.mjs'), read('../server/firebase-notifications.mjs'),
    read('../supabase/functions/payzina-sync-relay/index.ts'), read('../supabase/functions/payzina-fcm/index.ts')
  ]);
  assert.ok(cloud.includes('/functions/v1/payzina-sync-relay'));
  assert.ok(cloud.includes('PAYZINA_CLOUD_SYNC_SECRET || process.env.BAZAAR_CLOUD_SYNC_SECRET'));
  assert.ok(notifications.includes("const FUNCTION_NAME = 'payzina-fcm'"));
  assert.ok(notifications.includes('BAZAAR_CLOUD_INSTALLATION_SECRET'));
  assert.ok(!notifications.includes('PAYZINA_CLOUD_SYNC_SECRET || process.env.BAZAAR_CLOUD_SYNC_SECRET'));
  assert.ok(relay.includes('PAYZINA_CLOUD_SYNC_SECRET') && relay.includes('BAZAAR_CLOUD_SYNC_SECRET'));
  assert.ok(fcm.includes('PAYZINA_FIREBASE_SERVICE_ACCOUNT_JSON') && fcm.includes('FIREBASE_SERVICE_ACCOUNT_JSON'));
});

test('mobile zakat and stocktake relay routes are permission checked and support PUT', async () => {
  const edge = await read('../supabase/functions/payzina-sync-relay/index.ts');
  assert.match(edge, /GET, POST, PUT, DELETE, OPTIONS/);
  assert.match(edge, /\/api\/zakat\/overview/);
  assert.match(edge, /\/api\/inventory\/stocktake/);
  assert.match(edge, /includes\("inventory\.view"\)/);
  assert.match(edge, /\/api\/settings\/zakat/);
  assert.match(edge, /products\.view[\s\S]*sales\.view[\s\S]*customers\.view[\s\S]*expenses\.view/);
  assert.match(edge, /settings\.zakat\.updated/);
  assert.match(edge, /relaySnapshot\?\.complete !== true/);
  assert.ok(edge.includes('if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(text)) return "";'));
  assert.match(edge, /asOf !== rawDate/);
});

test('mobile product deletion is permission checked and applied through an idempotent Relay event', async () => {
  const [edge, sync, cloud] = await Promise.all([
    read('../supabase/functions/payzina-sync-relay/index.ts'),
    read('../server/sync.mjs'), read('../server/cloud-account-sync.mjs')
  ]);
  assert.match(edge, /GET, POST, PUT, DELETE, OPTIONS/);
  assert.match(edge, /productDeleteMatch/);
  assert.match(edge, /products\.delete/);
  assert.match(edge, /event_type: "product\.deleted"/);
  assert.match(edge, /product: \["product\.created", "product\.updated", "product\.deleted"\]/);
  assert.match(cloud, /event\.event_type === 'product\.deleted'[\s\S]*?product_delete/);
  assert.match(sync, /product_delete: 'products\.delete'/);
  assert.match(sync, /deleteProduct\(payload\.id, userId, client\)/);
});
