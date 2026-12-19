import test from 'node:test';
import assert from 'node:assert/strict';
import { createWatchdogState, evaluateChecks, evaluatePhone, formatDuration, FAILURES_BEFORE_ALERT } from '../server/watchdog-core.mjs';
import { sanitizeAlertText, sendTelegramAlert, resetAlertDedupe } from '../server/telegram-alert.mjs';

const down = (key = 'db') => ({ key, label: key, ok: false, critical: true, text: 'x' });
const up = (key = 'db') => ({ key, label: key, ok: true, critical: true });

test('alerts only after consecutive failures, once', () => {
  let s = createWatchdogState();
  let r = evaluateChecks(s, [down()], 0); s = r.state;
  assert.equal(r.alerts.length, 0);
  r = evaluateChecks(s, [down()], 60000); s = r.state;
  assert.equal(r.alerts.length, 1);
  assert.equal(r.alerts[0].type, 'down');
  r = evaluateChecks(s, [down()], 120000);
  assert.equal(r.alerts.length, 0, 'same outage must not repeat');
  assert.ok(FAILURES_BEFORE_ALERT >= 2);
});

test('sends one recovery with the outage duration', () => {
  let s = createWatchdogState();
  for (const t of [0, 60000]) s = evaluateChecks(s, [down()], t).state;
  const r = evaluateChecks(s, [up()], 10 * 60000);
  assert.equal(r.alerts.length, 1);
  assert.equal(r.alerts[0].type, 'recovered');
  assert.match(r.alerts[0].text, /10 دقيقة/);
});

test('a single failed check followed by success sends nothing', () => {
  let s = createWatchdogState();
  s = evaluateChecks(s, [down()], 0).state;
  const r = evaluateChecks(s, [up()], 60000);
  assert.equal(r.alerts.length, 0);
});

test('phone silence alerts only during active hours and recovers once', () => {
  const base = { silenceMs: 30 * 60000, now: 100 * 60000 };
  let r = evaluatePhone(createWatchdogState(), { ...base, lastPhoneSyncAt: 0, inActiveHours: false });
  assert.equal(r.alerts.length, 0);
  r = evaluatePhone(r.state, { ...base, lastPhoneSyncAt: 0, inActiveHours: true });
  assert.equal(r.alerts[0].type, 'phone_silent');
  r = evaluatePhone(r.state, { ...base, lastPhoneSyncAt: 0, inActiveHours: true });
  assert.equal(r.alerts.length, 0);
  r = evaluatePhone(r.state, { ...base, now: 100 * 60000, lastPhoneSyncAt: 99 * 60000, inActiveHours: true });
  assert.equal(r.alerts[0].type, 'phone_back');
});

test('duration formatting is readable', () => {
  assert.equal(formatDuration(5 * 60000), '5 دقيقة');
  assert.equal(formatDuration(90 * 60000), 'ساعة و30 دقيقة'.replace('ساعة', '1 ساعة'));
});

test('alert text never carries URLs, tokens or passwords', () => {
  const t = sanitizeAlertText('failed postgresql://u:secret@h/db password=abc 123456:ABCDEFGHIJKLMNOPQRSTUVWXYZ');
  assert.doesNotMatch(t, /postgresql:\/\//);
  assert.doesNotMatch(t, /secret|abc/);
  assert.doesNotMatch(t, /ABCDEFGHIJ/);
  assert.ok(sanitizeAlertText('x'.repeat(1000)).length <= 300);
});

test('telegram sending is skipped without config and deduplicated within 5 minutes', async () => {
  resetAlertDedupe();
  const none = await sendTelegramAlert('hi', { env: {}, fetchImpl: async () => { throw new Error('should not call'); } });
  assert.equal(none.reason, 'not-configured');
  let calls = 0;
  const fetchImpl = async () => { calls++; return { ok: true, status: 200 }; };
  const env = { TELEGRAM_BOT_TOKEN: 'a', TELEGRAM_CHAT_ID: '1' };
  await sendTelegramAlert('same', { env, fetchImpl, now: 0 });
  const second = await sendTelegramAlert('same', { env, fetchImpl, now: 60000 });
  assert.equal(second.reason, 'deduplicated');
  assert.equal(calls, 1);
});
