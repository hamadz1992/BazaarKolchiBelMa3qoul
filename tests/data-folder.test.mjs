import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import fs from 'node:fs';

const require = createRequire(import.meta.url);
const { LEGACY_DATA_FOLDER_NAME, pinnedUserDataPath } = require('../electron/data-folder.cjs');

test('data folder name matches the product name customers installed with', () => {
  const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(LEGACY_DATA_FOLDER_NAME, pkg.build.productName);
});

test('pinned data path sits under appData and keeps the legacy name', () => {
  assert.equal(pinnedUserDataPath('C:\\Users\\x\\AppData\\Roaming'), path.join('C:\\Users\\x\\AppData\\Roaming', LEGACY_DATA_FOLDER_NAME));
});
