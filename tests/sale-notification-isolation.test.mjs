import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = file => fs.readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const fcm = read('supabase/functions/payzina-fcm/index.ts');
const sender = read('server/firebase-notifications.mjs');

test('sale notifications go to the sending installation\'s own store', () => {
  assert.doesNotMatch(fcm, /cloud_store_config|CLOUD_SYNC_SECRET/);
  assert.match(fcm, /const storeId = sender\.storeId;/);
  assert.match(sender, /BAZAAR_CLOUD_INSTALLATION_SECRET/);
  assert.match(sender, /installationId,/);
});
