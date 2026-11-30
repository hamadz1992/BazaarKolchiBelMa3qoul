import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const server = fs.readFileSync(new URL('../server/index.mjs', import.meta.url), 'utf8');
const migration = fs.readFileSync(new URL('../database/migrations/014_permissions_alignment.sql', import.meta.url), 'utf8');
const removalMigration = fs.readFileSync(new URL('../database/migrations/020_remove_cash_register.sql', import.meta.url), 'utf8');
const view = fs.readFileSync(new URL('../src/PermissionsView.jsx', import.meta.url), 'utf8');

const protectedRoutes = [
  "'products.view'",
  "'customers.view'",
  "'customers.create'",
  "'customers.update'",
  "'customers.payment'",
  "'sales.update'",
  "'expenses.view'",
  "'expenses.create'",
  "'expenses.delete'",
  "'reports.view'",
  "'backup.manage'",
  "'settings.manage'",
];

test('sensitive API routes use dedicated permissions', () => {
  for (const code of protectedRoutes) assert.match(server, new RegExp(`requirePermission\\(req,${code.replace('.', '\\.')}`));
});

test('permission migration defines every dedicated permission', () => {
  const codes = ['sales.update','customers.create','customers.update','customers.payment','expenses.view','expenses.create','expenses.delete','backup.manage','settings.manage'];
  for (const code of codes) assert.match(migration, new RegExp(`'${code.replace('.', '\\.')}'`));
  assert.match(removalMigration, /cash\.view|cash\.open|cash\.movement|cash\.close/);
});

test('permissions UI reads its catalog from the API', () => {
  assert.match(view, /api\('\/permissions'\)/);
  assert.doesNotMatch(view, /const permissionMap\s*=/);
});
