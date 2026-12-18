import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mobile = fs.readFileSync(path.join(root, 'mobile', 'mobile.js'), 'utf8');
const index = fs.readFileSync(path.join(root, 'server', 'index.mjs'), 'utf8');
const mobileSync = fs.readFileSync(path.join(root, 'server', 'mobile-sync.mjs'), 'utf8');
const syncDocs = fs.readFileSync(path.join(root, 'docs', 'CROSS_DEVICE_SYNC.md'), 'utf8');

test('full bootstrap overlays pending creates and sales before replacing cached rows', () => {
  assert.match(mobile, /async function overlayPendingQueueOnSnapshot\(data\)/);
  assert.match(mobile, /row\.entityType==='product'/);
  assert.match(mobile, /row\.entityType==='customer'/);
  assert.match(mobile, /row\.entityType==='sale'/);
  assert.match(mobile, /row\.entityType==='customer_payment'/);
  assert.match(mobile, /row\.entityType==='expense'/);
  assert.match(mobile, /current_stock:Number\(product\.current_stock\|\|0\)-sold\.get/);
  assert.match(mobile, /const mergedSnapshot=await overlayPendingQueueOnSnapshot\(data\)/);
});

test('full bootstrap stores and cursor are committed in one IndexedDB transaction', () => {
  const helper = mobile.slice(mobile.indexOf('async function replaceBootstrapSnapshotAtomically'), mobile.indexOf('async function overlayPendingQueueOnSnapshot'));
  assert.match(helper, /db\.transaction\(transactionStores,'readwrite'\)/);
  assert.match(helper, /store\.clear\(\)/);
  assert.match(helper, /tx\.objectStore\('meta'\)\.put\(\{id:'bootstrap',at:data\.serverTime/);
  assert.match(mobile, /await replaceBootstrapSnapshotAtomically\(data,stores\)/);
});

test('local mobile bootstrap calls the incremental change reader for since cursors', () => {
  assert.match(index, /const changes=await getMobileChanges\(\{since,can,userId:u\.id,deviceId:pendingDeviceId,pendingOperationIds\}\)/);
  assert.match(mobileSync, /const fullSyncRequired=truncated\|\|ledgerChange/);
  assert.doesNotMatch(index, /if\(since\)return sendJson\(res,200,\{ok:true,data:\{mode:'incremental',fullSyncRequired:true/);
});

test('storage documentation distinguishes native Android encryption from browser PWA storage', () => {
  assert.match(syncDocs, /Browser\/PWA/);
  assert.match(syncDocs, /لا تستخدم Android Keystore/);
  assert.match(syncDocs, /OfflineDataCipher/);
});

test('bootstrap does not replay operations already committed by the server', () => {
  assert.match(mobile, /pendingQuery/);
  assert.match(mobile, /const alreadyApplied=new Set\(\(data\?\.appliedOperationIds\|\|\[\]\)\.map\(String\)\)/);
  assert.match(index, /getAppliedMobileOperationIds/);
  assert.match(mobileSync, /status='applied'/);
});

test('queue sync reports whether it already refreshed bootstrap to background callers', () => {
  assert.match(mobile, /refreshed:false/);
  assert.match(mobile, /summary\.refreshed=true/);
  assert.match(mobile, /if\(!report\.refreshed\)await bootstrap\(false,true\)/);
});
