import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { latestPhoneSeenAt } from '../server/watchdog-core.mjs';

const relay = readFileSync(new URL('../supabase/functions/mobile-sync-relay/index.ts', import.meta.url), 'utf8');

test('phone seen time uses only approved android devices and the newest timestamp', () => {
  const devices = [
    { platform: 'android', status: 'approved', last_seen_at: '2026-12-19T10:00:00Z' },
    { platform: 'android', status: 'approved', last_seen_at: '2026-12-19T10:30:00Z' },
    { platform: 'android', status: 'pending', last_seen_at: '2026-12-19T11:00:00Z' },
    { platform: 'android', status: 'rejected', last_seen_at: '2026-12-19T11:00:00Z' },
    { platform: 'windows', status: 'approved', last_seen_at: '2026-12-19T11:30:00Z' },
  ];
  assert.equal(latestPhoneSeenAt(devices), Date.parse('2026-12-19T10:30:00Z'));
  assert.equal(latestPhoneSeenAt([]), null);
});

test('relay touches only the device row, and only after the device is approved', () => {
  const start = relay.indexOf('async function authenticatedSession(');
  const end = relay.indexOf('async function appendEvent(', start);
  const fn = relay.slice(start, end);
  const approvedCheck = fn.indexOf('device?.status!=="approved"');
  const touch = fn.indexOf('last_seen_at:new Date().toISOString()');
  assert.ok(approvedCheck >= 0 && touch > approvedCheck, 'last-seen update must come after the approval check');
  const touchLine = fn.split('\n').find(line => line.includes('last_seen_at:new Date()'));
  assert.match(touchLine, /from\("cloud_devices"\)|db\.from\("cloud_devices"\)/);
  assert.doesNotMatch(touchLine, /sales|sync_events|sale_items/);
});


test('mobile heartbeat endpoint requires an approved authenticated session and updates only device last-seen', () => {
  const start = relay.indexOf('async function mobileHeartbeat(');
  const end = relay.indexOf('async function mobileSettings(', start);
  const fn = relay.slice(start, end);
  assert.ok(start >= 0 && end > start);
  assert.match(fn, /authenticatedSession\(req\)/);
  assert.match(fn, /receivedAt/);
  assert.match(relay, /req\.method === "POST" && requestUrl\.pathname\.endsWith\("\/api\/mobile\/heartbeat"\)/);
  const authStart = relay.indexOf('async function authenticatedSession(');
  const authEnd = relay.indexOf('async function appendEvent(', authStart);
  const auth = relay.slice(authStart, authEnd);
  assert.match(auth, /last_seen_at:new Date\(\)\.toISOString\(\)/);
  assert.match(auth, /device\?\.status!==\\"approved\\"[\s\S]*?last_seen_at/);
});
