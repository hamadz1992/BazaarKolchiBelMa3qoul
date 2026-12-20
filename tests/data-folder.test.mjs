import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { PERMANENT_FOLDER_NAME, permanentUserDataPath, resolveUserDataPath } = require('../electron/data-folder.cjs');
const base = path.join('C:', 'Users', 'PC', 'AppData', 'Roaming');
const permanent = path.join(base, PERMANENT_FOLDER_NAME);

test('the permanent folder name does not follow the product name', () => {
  assert.equal(PERMANENT_FOLDER_NAME, 'bazaar-kolchi-belma3qoul');
  assert.equal(permanentUserDataPath(base), permanent);
});

test('an existing permanent folder is used as is, with no copy', () => {
  let copied = false;
  const dir = resolveUserDataPath(base, { exists: p => p === permanent, copy: () => { copied = true; } });
  assert.equal(dir, permanent);
  assert.equal(copied, false);
});

test('when missing, it copies once from the first legacy folder that exists', () => {
  const legacy = path.join(base, 'BazaarKolchiBelMa3qoul');
  const calls = [];
  const dir = resolveUserDataPath(base, {
    exists: p => p === legacy,
    copy: (from, to) => calls.push([from, to]),
  });
  assert.equal(dir, permanent);
  assert.deepEqual(calls, [[legacy, permanent]]);
});

test('if the copy fails, it keeps using the legacy folder and creates nothing new', () => {
  const legacy = path.join(base, 'BazaarKolchiBelMa3qoul');
  const dir = resolveUserDataPath(base, {
    exists: p => p === legacy,
    copy: () => { throw new Error('disk full'); },
  });
  assert.equal(dir, legacy);
});

test('with no folder at all, it returns the permanent path without copying', () => {
  let copied = false;
  const dir = resolveUserDataPath(base, { exists: () => false, copy: () => { copied = true; } });
  assert.equal(dir, permanent);
  assert.equal(copied, false);
});
