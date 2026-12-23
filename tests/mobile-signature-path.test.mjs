import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const relay = readFileSync(new URL('../supabase/functions/payzina-sync-relay/index.ts', import.meta.url), 'utf8');

test('relay verifies the same public path the phone signs', () => {
  const line = relay.split('\n').find(l => l.includes('const path = "/functions/v1"'));
  assert.ok(line, 'signed path must be rebuilt with the public prefix');
  const build = new Function('requestUrl', `${line.trim()} return path;`);
  const signed = '/functions/v1/payzina-sync-relay';
  assert.equal(build(new URL('http://edge/payzina-sync-relay')), signed);
  assert.equal(build(new URL('https://x.supabase.co/functions/v1/payzina-sync-relay')), signed);
  assert.equal(build(new URL('http://edge/payzina-sync-relay/api/reports/dashboard?from=1')), signed + '/api/reports/dashboard?from=1');
});
