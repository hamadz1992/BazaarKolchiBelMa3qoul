import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const server = fs.readFileSync(new URL('../server/index.mjs', import.meta.url), 'utf8');
const updater = fs.readFileSync(new URL('../electron/updater.cjs', import.meta.url), 'utf8');

test('shop name helper is module-level so the UDP listener can reach it', () => {
  const helperLine = server.search(/^async function currentShopName\(/m);
  const handlerLine = server.search(/^async function handler\(/m);
  const udpLine = server.search(/discoverySocket\.on\('message'/);
  assert.ok(helperLine > 0, 'currentShopName must be declared at column 0');
  assert.ok(helperLine < handlerLine, 'helper must be declared before handler');
  assert.ok(udpLine > helperLine, 'UDP listener must come after the helper');
});

test('discovery responses use the stored shop name, not a fixed string', () => {
  assert.match(server, /name:await currentShopName\(\)/);
  assert.doesNotMatch(server, /name:'بازار كل شيء بالمعقول'/);
});

test('installer lookup never falls back to an arbitrary .exe asset', () => {
  assert.match(updater, /\(PayZina\|BazaarKolchiBelMa3qoul\)-Setup-/);
  assert.doesNotMatch(updater, /assets\.find\(\(a\) => \/\\\.exe\$\/i/);
});
