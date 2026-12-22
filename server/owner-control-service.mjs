// Owner control panel: operations with injected storage and notifier.
// No network or database access here. The edge function supplies the real
// store and the FCM notifier. Codes and temporary passwords are never returned
// to the caller except the temporary password, which is shown once to the owner.
import crypto from 'node:crypto';
import {
  OWNER_ACTIONS, validateAction, canOwnerActOn, generateTemporaryPin, buildAuditEntry,
} from './owner-control.mjs';

export const CODE_TTL_MS = 5 * 60 * 1000;
export const CONSUME_WINDOW_MS = 10 * 60 * 1000;
export const MAX_CODE_ATTEMPTS = 5;
export const MAX_CODE_REQUESTS = 5;
export const CODE_REQUEST_WINDOW_MS = 15 * 60 * 1000;

// Same format as the relay's verifyPassword: scrypt:<32 hex salt>:<128 hex key>.
export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

// The code is bound to owner, action and target, so it cannot be used on another target.
function digestCode(code, ownerId, action, targetId) {
  return crypto.createHash('sha256').update(`${ownerId}|${action}|${targetId ?? ''}|${code}`, 'utf8').digest('hex');
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a), 'utf8');
  const y = Buffer.from(String(b), 'utf8');
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

// The owner cannot disable, reset or revoke his own account or device through the panel.
function assertNotSelf(action, ownerId, targetId) {
  if (action !== 'revoke_device' && String(targetId) === String(ownerId)) throw fail(400, 'لا يمكن تنفيذ هذا الإجراء على حساب المالك نفسه.');
}

function fail(statusCode, message) {
  return Object.assign(new Error(message), { statusCode });
}

// Step 1: owner asks for an action. A 6-digit code is created and sent to the
// owner's phone. The code itself is never returned.
export async function requestApproval({ store, notifier, ownerId, storeId, action, targetId, now = new Date(), random = () => crypto.randomInt(0, 1_000_000) }) {
  validateAction(action);
  const owner = await store.getOwner(ownerId, storeId);
  if (!canOwnerActOn({ ownerSourceUserId: ownerId, targetStoreOwnerId: owner?.ownerSourceUserId, isActiveOwner: !!owner?.active })) {
    throw fail(403, 'غير مسموح.');
  }
  assertNotSelf(action, ownerId, targetId);
  const since = new Date(now.getTime() - CODE_REQUEST_WINDOW_MS).toISOString();
  if ((await store.countRecentCodes(String(ownerId), since)) >= MAX_CODE_REQUESTS) {
    throw fail(429, 'طلبات كثيرة. حاول بعد قليل.');
  }
  const code = String(random()).padStart(6, '0');
  await store.insertCode({
    owner_source_user_id: String(ownerId),
    purpose: action,
    code_hash: digestCode(code, ownerId, action, targetId),
    expires_at: new Date(now.getTime() + CODE_TTL_MS).toISOString(),
  });
  await notifier.sendCode({ ownerId: String(ownerId), code, action });
  return { sent: true, expiresInSeconds: CODE_TTL_MS / 1000 };
}

// Step 2: owner enters the code. Each wrong try counts; after 5 tries the code is dead.
export async function confirmApproval({ store, ownerId, storeId, action, targetId, code, now = new Date() }) {
  validateAction(action);
  const owner = await store.getOwner(ownerId, storeId);
  if (!canOwnerActOn({ ownerSourceUserId: ownerId, targetStoreOwnerId: owner?.ownerSourceUserId, isActiveOwner: !!owner?.active })) {
    throw fail(403, 'غير مسموح.');
  }
  const row = await store.latestOpenCode(String(ownerId), action, now.toISOString());
  if (!row) throw fail(400, 'لا يوجد رمز صالح. اطلب رمزاً جديداً.');
  if (row.attempts >= MAX_CODE_ATTEMPTS) throw fail(429, 'تجاوزت عدد المحاولات. اطلب رمزاً جديداً.');
  await store.bumpAttempts(row.id, row.attempts);
  if (!safeEqual(digestCode(String(code || ''), ownerId, action, targetId), row.code_hash)) {
    throw fail(400, 'الرمز غير صحيح.');
  }
  await store.markCodeUsed(row.id, now.toISOString());
  return { verificationId: row.id };
}

// Step 3: the action itself. Needs a verification used within the last 10 minutes
// for the same action. Writes one audit row. Returns the temporary password once.
export async function executeOwnerAction({ store, ownerId, storeId, action, targetId, verificationId, now = new Date(), pinGenerator = () => generateTemporaryPin(8) }) {
  validateAction(action);
  const owner = await store.getOwner(ownerId, storeId);
  if (!canOwnerActOn({ ownerSourceUserId: ownerId, targetStoreOwnerId: owner?.ownerSourceUserId, isActiveOwner: !!owner?.active })) {
    throw fail(403, 'غير مسموح.');
  }
  assertNotSelf(action, ownerId, targetId);
  const verified = await store.getUsedCode(verificationId);
  if (!verified || verified.owner_source_user_id !== String(ownerId) || verified.purpose !== action ||
      !verified.used_at || verified.consumed_at ||
      now.getTime() - new Date(verified.used_at).getTime() > CONSUME_WINDOW_MS) {
    throw fail(403, 'التحقق منتهٍ. أعد طلب الإجراء.');
  }
  // Consume the verification before acting, so a retry cannot repeat the action.
  if (!await store.consumeCode(verificationId, now.toISOString())) throw fail(409, 'تم استخدام التحقق مسبقاً.');

  const result = {};
  if (action === 'reset_password') {
    const account = await store.getAccount(storeId, targetId);
    if (!account) throw fail(404, 'المستخدم غير موجود.');
    const temporary = pinGenerator();
    await store.updateAccount(storeId, targetId, { password_hash: hashPassword(temporary) });
    result.temporaryPassword = temporary; // shown once in the panel, never stored in plain text
  } else if (action === 'disable_user' || action === 'enable_user') {
    const account = await store.getAccount(storeId, targetId);
    if (!account) throw fail(404, 'المستخدم غير موجود.');
    await store.updateAccount(storeId, targetId, { active: action === 'enable_user' });
  } else if (action === 'revoke_device') {
    const device = await store.getDevice(storeId, targetId);
    if (!device) throw fail(404, 'الجهاز غير موجود.');
    await store.updateDevice(storeId, targetId, { status: 'revoked', decided_at: now.toISOString(), decided_by: String(ownerId) });
  }

  await store.insertAudit(buildAuditEntry({ ownerSourceUserId: ownerId, action, storeId, targetId, at: now }));
  return { ok: true, ...result };
}

export { OWNER_ACTIONS };
