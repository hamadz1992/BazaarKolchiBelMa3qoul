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
import { validateStrongPassword } from '../server/auth.mjs';

test('password validation accepts exactly six digits', () => {
  assert.equal(validateStrongPassword('123456'), '123456');
});

test('password validation rejects fewer than six digits', () => {
  assert.throws(() => validateStrongPassword('12345'), /6 أرقام فقط/);
});

test('password validation rejects more than six digits', () => {
  assert.throws(() => validateStrongPassword('1234567'), /6 أرقام فقط/);
});

test('password validation rejects non-numeric characters', () => {
  assert.throws(() => validateStrongPassword('12ab56'), /6 أرقام فقط/);
});

test('password validation rejects empty values', () => {
  assert.throws(() => validateStrongPassword(''), /6 أرقام فقط/);
});