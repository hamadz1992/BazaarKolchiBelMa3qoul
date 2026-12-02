import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root=fileURLToPath(new URL('..',import.meta.url));

test('stagnant settings are persisted and returned from the settings service',()=>{
  const src=fs.readFileSync(path.join(root,'server/settings.mjs'),'utf8');
  assert.match(src,/stagnant_days=EXCLUDED\.stagnant_days/);
  assert.match(src,/stagnant_min_profit_percent=EXCLUDED\.stagnant_min_profit_percent/);
  assert.match(src,/stagnant_discount_first=EXCLUDED\.stagnant_discount_first/);
  assert.match(src,/stagnant_discount_second=EXCLUDED\.stagnant_discount_second/);
  assert.match(src,/stagnant_discount_third=EXCLUDED\.stagnant_discount_third/);
  assert.match(src,/return getSettings\(\);/);
});

test('settings UI verifies the saved value with a fresh GET',()=>{
  const src=fs.readFileSync(path.join(root,'src/SettingsView.jsx'),'utf8');
  assert.match(src,/await api\('\/settings',\{method:'PUT'/);
  assert.match(src,/const saved=await api\('\/settings'\)/);
  assert.match(src,/const saved=\{[\s\S]*result\?\.days/);
});
