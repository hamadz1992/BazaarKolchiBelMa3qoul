import test from 'node:test';
import assert from 'node:assert/strict';
import {
  requestApproval, confirmApproval, executeOwnerAction, hashPassword,
  CODE_TTL_MS, MAX_CODE_ATTEMPTS,
} from '../server/owner-control-service.mjs';

const OWNER = 'owner-1';
const STORE = 'store-1';

function fakeStore({ active = true, codes = [], accounts = {}, devices = {} } = {}) {
  const audit = [];
  const s = {
    audit, codes, accounts, devices,
    async getOwner(id, storeId) { return { ownerSourceUserId: OWNER, active }; },
    async countRecentCodes(owner, sinceIso) { return codes.filter(c => c.owner_source_user_id === owner && c.created_at_test >= sinceIso).length; },
    async insertCode(row) { const r = { id: 'c' + (codes.length + 1), attempts: 0, used_at: null, consumed_at: null, created_at_test: new Date().toISOString(), ...row }; codes.push(r); return r; },
    async latestOpenCode(owner, purpose, nowIso) {
      return codes.filter(c => c.owner_source_user_id === owner && c.purpose === purpose && !c.used_at && c.expires_at > nowIso)
        .sort((a, b) => b.expires_at.localeCompare(a.expires_at))[0] ?? null;
    },
    async bumpAttempts(id, current) { codes.find(c => c.id === id).attempts = current + 1; },
    async markCodeUsed(id, at) { codes.find(c => c.id === id).used_at = at; },
    async getUsedCode(id) { return codes.find(c => c.id === id) ?? null; },
    async consumeCode(id, at) { const c = codes.find(x => x.id === id); if (!c || c.consumed_at) return false; c.consumed_at = at; return true; },
    async getAccount(storeId, id) { return accounts[id] ?? null; },
    async updateAccount(storeId, id, patch) { Object.assign(accounts[id], patch); },
    async getDevice(storeId, id) { return devices[id] ?? null; },
    async updateDevice(storeId, id, patch) { Object.assign(devices[id], patch); },
    async insertAudit(entry) { audit.push(entry); },
  };
  return s;
}

function fakeNotifier() {
  const sent = [];
  return { sent, async sendCode(m) { sent.push(m); } };
}

async function approve(store, notifier, action, code, now = new Date()) {
  await requestApproval({ store, notifier, ownerId: OWNER, storeId: STORE, action, now, random: () => 123456 });
  return confirmApproval({ store, ownerId: OWNER, storeId: STORE, action, code: code ?? '123456', now });
}

test('code is sent to the owner, never returned to the caller', async () => {
  const store = fakeStore(); const n = fakeNotifier();
  const res = await requestApproval({ store, notifier: n, ownerId: OWNER, storeId: STORE, action: 'disable_user', random: () => 42 });
  assert.equal(res.sent, true);
  assert.equal(JSON.stringify(res).includes('000042'), false);
  assert.equal(n.sent[0].code, '000042');
  assert.notEqual(store.codes[0].code_hash, '000042');
});

test('wrong code counts attempts and locks after the limit', async () => {
  const store = fakeStore(); const n = fakeNotifier();
  await requestApproval({ store, notifier: n, ownerId: OWNER, storeId: STORE, action: 'disable_user', random: () => 1 });
  for (let i = 0; i < MAX_CODE_ATTEMPTS; i++) {
    await assert.rejects(confirmApproval({ store, ownerId: OWNER, storeId: STORE, action: 'disable_user', code: '999999' }), (e) => e.statusCode === 400);
  }
  await assert.rejects(confirmApproval({ store, ownerId: OWNER, storeId: STORE, action: 'disable_user', code: '000001' }), (e) => e.statusCode === 429);
});

test('code is bound to its target', async () => {
  const store = fakeStore({ accounts: { u1: { active: true }, u2: { active: true } } });
  const n = fakeNotifier();
  await requestApproval({ store, notifier: n, ownerId: OWNER, storeId: STORE, action: 'disable_user', targetId: 'u1', random: () => 123456 });
  await assert.rejects(confirmApproval({ store, ownerId: OWNER, storeId: STORE, action: 'disable_user', targetId: 'u2', code: '123456' }), (e) => e.statusCode === 400);
  const ok = await confirmApproval({ store, ownerId: OWNER, storeId: STORE, action: 'disable_user', targetId: 'u1', code: '123456' });
  assert.ok(ok.verificationId);
});

test('owner cannot act on own account', async () => {
  const store = fakeStore({ accounts: { [OWNER]: { active: true } } });
  await assert.rejects(requestApproval({ store, notifier: fakeNotifier(), ownerId: OWNER, storeId: STORE, action: 'disable_user', targetId: OWNER }), (e) => e.statusCode === 400);
});

test('code requests are limited per owner', async () => {
  const store = fakeStore(); const n = fakeNotifier();
  for (let i = 0; i < 5; i++) await requestApproval({ store, notifier: n, ownerId: OWNER, storeId: STORE, action: 'disable_user', targetId: 'u1', random: () => i });
  await assert.rejects(requestApproval({ store, notifier: n, ownerId: OWNER, storeId: STORE, action: 'disable_user', targetId: 'u1' }), (e) => e.statusCode === 429);
});

test('expired code is rejected', async () => {
  const store = fakeStore(); const n = fakeNotifier();
  const old = new Date('2026-12-22T00:00:00Z');
  await requestApproval({ store, notifier: n, ownerId: OWNER, storeId: STORE, action: 'disable_user', now: old, random: () => 5 });
  const later = new Date(old.getTime() + CODE_TTL_MS + 1000);
  await assert.rejects(confirmApproval({ store, ownerId: OWNER, storeId: STORE, action: 'disable_user', code: '000005', now: later }), (e) => e.statusCode === 400);
});

test('reset password: returns a temporary digit password once, stores only its hash, writes audit', async () => {
  const store = fakeStore({ accounts: { u9: { active: true, password_hash: 'old' } } });
  const { verificationId } = await approve(store, fakeNotifier(), 'reset_password', '123456');
  const res = await executeOwnerAction({ store, ownerId: OWNER, storeId: STORE, action: 'reset_password', targetId: 'u9', verificationId, pinGenerator: () => '40281937' });
  assert.equal(res.temporaryPassword, '40281937');
  assert.match(store.accounts.u9.password_hash, /^scrypt:[0-9a-f]{32}:[0-9a-f]{128}$/);
  assert.equal(store.accounts.u9.password_hash.includes('40281937'), false);
  assert.equal(store.audit.length, 1);
  assert.equal(store.audit[0].action, 'reset_password');
  assert.equal(JSON.stringify(store.audit[0]).includes('40281937'), false);
});

test('verification cannot be reused', async () => {
  const store = fakeStore({ accounts: { u9: { active: true } } });
  const { verificationId } = await approve(store, fakeNotifier(), 'disable_user', '123456');
  await executeOwnerAction({ store, ownerId: OWNER, storeId: STORE, action: 'disable_user', targetId: 'u9', verificationId });
  assert.equal(store.accounts.u9.active, false);
  await assert.rejects(executeOwnerAction({ store, ownerId: OWNER, storeId: STORE, action: 'enable_user', targetId: 'u9', verificationId }), (e) => e.statusCode === 403);
});

test('verification is tied to the same action', async () => {
  const store = fakeStore({ accounts: { u9: { active: true } } });
  const { verificationId } = await approve(store, fakeNotifier(), 'disable_user', '123456');
  await assert.rejects(executeOwnerAction({ store, ownerId: OWNER, storeId: STORE, action: 'enable_user', targetId: 'u9', verificationId }), (e) => e.statusCode === 403);
});

test('verification expires for execution after the consume window', async () => {
  const store = fakeStore({ accounts: { u9: { active: true } } });
  const t0 = new Date('2026-12-22T10:00:00Z');
  const { verificationId } = await approve(store, fakeNotifier(), 'disable_user', '123456', t0);
  const late = new Date(t0.getTime() + 11 * 60 * 1000);
  await assert.rejects(executeOwnerAction({ store, ownerId: OWNER, storeId: STORE, action: 'disable_user', targetId: 'u9', verificationId, now: late }), (e) => e.statusCode === 403);
  assert.equal(store.accounts.u9.active, true);
});

test('revoke device marks it revoked and audits', async () => {
  const store = fakeStore({ devices: { d1: { status: 'approved' } } });
  const { verificationId } = await approve(store, fakeNotifier(), 'revoke_device', '123456');
  await executeOwnerAction({ store, ownerId: OWNER, storeId: STORE, action: 'revoke_device', targetId: 'd1', verificationId });
  assert.equal(store.devices.d1.status, 'revoked');
  assert.equal(store.audit[0].action, 'revoke_device');
});

test('inactive owner is refused at every step', async () => {
  const store = fakeStore({ active: false, accounts: { u9: { active: true } } });
  await assert.rejects(requestApproval({ store, notifier: fakeNotifier(), ownerId: OWNER, storeId: STORE, action: 'disable_user' }), (e) => e.statusCode === 403);
  await assert.rejects(confirmApproval({ store, ownerId: OWNER, storeId: STORE, action: 'disable_user', code: '1' }), (e) => e.statusCode === 403);
});

test('unknown action is rejected', async () => {
  const store = fakeStore();
  await assert.rejects(requestApproval({ store, notifier: fakeNotifier(), ownerId: OWNER, storeId: STORE, action: 'delete_user' }), (e) => e.statusCode === 400);
});

test('hashPassword output verifies with scrypt default parameters', async () => {
  const { scryptSync } = await import('node:crypto');
  const h = hashPassword('12345678');
  const [, salt, key] = h.split(':');
  assert.equal(scryptSync('12345678', salt, 64).toString('hex'), key);
});
