import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root=process.cwd();
const read=relative=>fs.readFileSync(path.join(root,relative),'utf8');

test('zakat overview API is authenticated and uses its dedicated service',()=>{
  const api=read('server/index.mjs');
  assert.match(api,/path==='\/api\/zakat\/overview'[\s\S]{0,180}requireAuth\(req\)[\s\S]{0,180}getZakatOverview\(\)/);
  assert.match(api,/import \{getZakatOverview\} from '\.\/zakat\.mjs'/);
});

test('zakat valuation follows the configured Bazaar formula',()=>{
  const service=read('server/zakat.mjs');
  assert.match(service,/current_stock[\s\S]{0,120}sale_price/);
  assert.match(service,/customer_payments/);
  assert.match(service,/supplier_debts[\s\S]{0,180}supplier_payments/);
  assert.match(service,/stockValue \+ customerReceivables - supplierPayables/);
});

test('zakat calculation is locked until hawl is complete and nisab is reached',()=>{
  const service=read('server/zakat.mjs');
  const view=read('src/ZakatView.jsx');
  assert.match(service,/const canCalculate = hawlComplete && nisabReached/);
  assert.match(view,/calculation\.canCalculate/);
  assert.match(view,/حساب الزكاة/);
  assert.match(read('src/main.jsx'),/ZakatReminderBanner/);
});

test('zakat settings are validated and persisted without overwriting store identity',()=>{
  const settings=read('server/settings.mjs');
  const migration=read('database/migrations/030_zakat_settings.sql');
  assert.match(settings,/قيمة النصاب يجب أن تكون أكبر من صفر/);
  assert.match(settings,/نسبة الزكاة يجب أن تكون أكبر من صفر/);
  assert.match(settings,/مدة الحول يجب أن تكون بين 300 و400/);
  assert.doesNotMatch(settings,/VALUES\(1,'كل شيء بالمعقول'/);
  for(const column of ['zakat_nisab','zakat_rate','zakat_hawl_days','zakat_start_date']) assert.match(migration,new RegExp(column));
});
