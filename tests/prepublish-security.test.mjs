import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import zlib from 'node:zlib';
import { unzipEntries } from '../server/excel.mjs';
import { publicError } from '../server/http.mjs';

function zip(name, content) {
  const data = zlib.deflateRawSync(content);
  const n = Buffer.from(name);
  const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8); local.writeUInt32LE(data.length, 18); local.writeUInt16LE(n.length, 26);
  const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(8, 10); central.writeUInt32LE(data.length, 20); central.writeUInt16LE(n.length, 28);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 10); end.writeUInt32LE(local.length + n.length + data.length, 16);
  return Buffer.concat([local, n, data, central, n, end]);
}

test('XLSX decompression is bounded', () => {
  assert.equal(unzipEntries(zip('a.xml', 'hello')).get('a.xml'), 'hello');
  assert.throws(() => unzipEntries(zip('a.xml', Buffer.alloc(41 * 1024 * 1024))), error => error.statusCode === 413);
});

test('database and system errors are not shown to clients', () => {
  const dbError = (code, message) => Object.assign(new Error(message), { code, severity: 'ERROR' });
  for (const error of [dbError('22P02', 'invalid input syntax for type uuid: "x"'), dbError('23514', 'violates check constraint "products_sale_price_check"'), dbError('42P01', 'relation "secret" does not exist')]) {
    assert.doesNotMatch(publicError(error).message, /uuid|constraint|relation/);
  }
  assert.equal(publicError(dbError('22P02', 'x')).status, 400);
  assert.equal(publicError(dbError('23505', 'x')).status, 409);
  assert.equal(publicError(Object.assign(new Error("ENOENT: open 'C:\\\\x'"), { code: 'ENOENT', syscall: 'open' })).message, 'حدث خطأ غير متوقع.');
  assert.deepEqual(publicError(Object.assign(new Error('الخصم غير صالح.'), { statusCode: 400 })), { status: 400, message: 'الخصم غير صالح.' });
});

test('notification function takes the store from the sending installation', () => {
  const fcm = fs.readFileSync('supabase/functions/payzina-fcm/index.ts', 'utf8');
  assert.doesNotMatch(fcm, /cloud_store_config/);
  assert.match(fcm, /const storeId = sender\.storeId/);
  assert.match(fcm, /"\/functions\/v1" \+ requestUrl\.pathname/);
});
