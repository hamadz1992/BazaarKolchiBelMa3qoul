import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { discoveryInfo } from '../server/discovery.mjs';

const server = fs.readFileSync(new URL('../server/index.mjs', import.meta.url), 'utf8');
const printer = fs.readFileSync(new URL('../src/PrinterManager.jsx', import.meta.url), 'utf8');
const updater = fs.readFileSync(new URL('../electron/updater.cjs', import.meta.url), 'utf8');

test('discovery reports the stored shop name', async () => {
  const query = async () => ({ rows: [{ store_name: '  محل الاختبار  ' }] });
  assert.deepEqual(await discoveryInfo(query, 8787), { service: 'bazaar-pos', name: 'محل الاختبار', port: 8787, version: '1' });
});

test('discovery reports an empty name when there is no row or the database fails', async () => {
  assert.equal((await discoveryInfo(async () => ({ rows: [] }), 8787)).name, '');
  assert.equal((await discoveryInfo(async () => { throw new Error('db down'); }, 8787)).name, '');
});

test('HTTP and UDP discovery both use the shared helper', () => {
  assert.equal(server.match(/await discoveryInfo\(query,port\)/g)?.length, 2);
});

test('print settings ship without a built-in shop name, address or phone', () => {
  assert.match(printer, /const DEFAULTS=\{[^\n]*shopName:""[^\n]*address:""[^\n]*phone:""/);
});

test('installer lookup never falls back to an arbitrary .exe asset', () => {
  assert.match(updater, /\(PayZina\|BazaarKolchiBelMa3qoul\)-Setup-/);
  assert.doesNotMatch(updater, /assets\.find\(\(a\) => \/\\\.exe\$\/i/);
});

test('no screen or printout carries a fixed shop name', () => {
  for (const file of ['src/BarcodeView.jsx', 'src/CustomersView.jsx', 'src/PrinterManager.jsx', 'mobile/mobile.js', 'mobile/index.html', 'mobile/manifest.webmanifest']) {
    assert.doesNotMatch(fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'), /كل شيء بالمعقول/, file);
  }
});
