import crypto from 'node:crypto';

// An identical snapshot is still re-uploaded in full after this long, so a lost
// or stale cloud copy repairs itself.
export const SNAPSHOT_MAX_AGE_MS = 60 * 60 * 1000;

// serverTime changes on every read and is not store content.
export function snapshotFingerprint(storeId, snapshot) {
  const { serverTime, ...content } = snapshot;
  return crypto.createHash('sha256').update(JSON.stringify([String(storeId), content])).digest('hex');
}

export function createUploadTracker() {
  let last = null;
  return {
    isCurrent(fingerprint, now = Date.now()) {
      return Boolean(last) && last.fingerprint === fingerprint && now - last.at < SNAPSHOT_MAX_AGE_MS;
    },
    matches(fingerprint) { return last?.fingerprint === fingerprint; },
    remember(fingerprint, now = Date.now()) { last = { fingerprint, at: now }; }
  };
}
