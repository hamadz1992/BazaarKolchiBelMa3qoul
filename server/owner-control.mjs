// Pure logic for the owner control panel. No database, network or Supabase
// calls here: the edge function that uses it is added only after approval.
import crypto from 'node:crypto';

export const OWNER_ACTIONS = Object.freeze(['reset_password', 'disable_user', 'enable_user', 'revoke_device']);

// Same digits-only policy as the app: 4 to 15 digits.
export function isValidPin(value) {
  return /^\d{4,15}$/.test(String(value ?? ''));
}

// Temporary password: digits only, 8 digits, generated with a CSPRNG.
export function generateTemporaryPin(length = 8) {
  if (!Number.isInteger(length) || length < 4 || length > 15) throw new Error('invalid length');
  let out = '';
  while (out.length < length) out += String(crypto.randomInt(0, 10));
  return out;
}

// The owner may act only on accounts and devices of stores they own.
export function canOwnerActOn({ ownerSourceUserId, targetStoreOwnerId, isActiveOwner }) {
  if (!isActiveOwner) return false;
  if (!ownerSourceUserId || !targetStoreOwnerId) return false;
  return String(ownerSourceUserId) === String(targetStoreOwnerId);
}

export function validateAction(action) {
  if (!OWNER_ACTIONS.includes(action)) throw Object.assign(new Error('unknown action'), { statusCode: 400 });
  return action;
}

// Audit entry shape. Never includes passwords, pins or secrets.
export function buildAuditEntry({ ownerSourceUserId, action, storeId, targetId, at = new Date() }) {
  validateAction(action);
  return {
    owner_source_user_id: String(ownerSourceUserId),
    action,
    store_id: String(storeId),
    target_id: String(targetId),
    at: at.toISOString(),
  };
}
