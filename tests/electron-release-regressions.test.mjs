import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const main = fs.readFileSync(path.join(root, 'electron/main.cjs'), 'utf8');
const preload = fs.readFileSync(path.join(root, 'electron/preload.cjs'), 'utf8');
const barcodeMigration = fs.readFileSync(path.join(root, 'database/migrations/002_product_multiple_barcodes.sql'), 'utf8');

test('database migrations run before reusing an already healthy local API', () => {
  const migrationStart = main.indexOf('Always run migrations before reusing');
  const migrationComplete = main.indexOf("if (await checkLocalApi()) return;", migrationStart);
  assert.ok(migrationStart >= 0, 'startup migration guard is missing');
  assert.ok(migrationComplete > migrationStart, 'API health check must happen after migrations');
});

test('backup prompt uses a preload bridge instead of require inside a data URL', () => {
  assert.match(main, /prompt\.loadFile\(promptFile\)/);
  assert.match(main, /window\.bazaarClosePrompt\?\.choose\(c\)/);
  assert.doesNotMatch(main, /const \{ipcRenderer\}=require\('electron'\)/);
  assert.match(preload, /exposeInMainWorld\('bazaarClosePrompt'/);
  assert.match(preload, /ipcRenderer\.send\('close-backup-choice', choice\)/);
});

test('extra barcode migration grants the application role access to the table and sequence', () => {
  assert.match(barcodeMigration, /GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public\.product_barcodes TO bazaar_app/);
  assert.match(barcodeMigration, /GRANT USAGE, SELECT ON SEQUENCE public\.product_barcodes_id_seq TO bazaar_app/);
});
