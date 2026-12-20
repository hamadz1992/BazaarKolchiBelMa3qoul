import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';

const require = createRequire(import.meta.url);
const { PRODUCT_DATA_FOLDER_NAME, LEGACY_DATA_FOLDER_NAME, pinnedUserDataPath } = require('../electron/data-folder.cjs');

test('user data folder uses the PayZina product name', () => {
  assert.equal(PRODUCT_DATA_FOLDER_NAME, 'PayZina');
});

test('appId is unchanged, so existing installations keep their update identity', () => {
  const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.build.appId, 'com.belma3qoul.bazaar');
  assert.equal(pkg.build.productName, 'PayZina');
});

test('legacy user data is moved to PayZina without losing files', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'payzina-data-'));
  try {
    const legacy = path.join(root, LEGACY_DATA_FOLDER_NAME);
    fs.mkdirSync(legacy, { recursive: true });
    fs.writeFileSync(path.join(legacy, '.env'), 'DATABASE_URL=preserve-me');
    const target = pinnedUserDataPath(root);
    assert.equal(target, path.join(root, 'PayZina'));
    assert.equal(fs.readFileSync(path.join(target, '.env'), 'utf8'), 'DATABASE_URL=preserve-me');
    assert.equal(fs.existsSync(legacy), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('when both folders exist, PayZina files win and missing legacy files are copied', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'payzina-merge-'));
  try {
    const legacy = path.join(root, LEGACY_DATA_FOLDER_NAME);
    const target = path.join(root, 'PayZina');
    fs.mkdirSync(legacy, { recursive: true });
    fs.mkdirSync(target, { recursive: true });
    fs.writeFileSync(path.join(legacy, 'settings.json'), 'legacy');
    fs.writeFileSync(path.join(legacy, 'only-legacy.txt'), 'keep');
    fs.writeFileSync(path.join(target, 'settings.json'), 'newer');
    pinnedUserDataPath(root);
    assert.equal(fs.readFileSync(path.join(target, 'settings.json'), 'utf8'), 'newer');
    assert.equal(fs.readFileSync(path.join(target, 'only-legacy.txt'), 'utf8'), 'keep');
    assert.equal(fs.existsSync(legacy), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
