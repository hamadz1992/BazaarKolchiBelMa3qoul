const path = require('path');
const fs = require('fs');

// One permanent data folder for every installation. It must never follow the product name,
// because the cloud installation key is encrypted with a key stored inside this folder.
const PERMANENT_FOLDER_NAME = 'bazaar-kolchi-belma3qoul';

// Folders that earlier builds may have used. They are copied from, never deleted.
const LEGACY_FOLDER_NAMES = ['BazaarKolchiBelMa3qoul', 'بازار كل شيء بالمعقول'];

function permanentUserDataPath(appDataDir) {
  return path.join(appDataDir, PERMANENT_FOLDER_NAME);
}

// Returns the folder the app should use. Copies once from the first legacy folder that exists,
// and never deletes anything. If the copy fails, it returns the legacy folder so no new,
// empty key is created by accident.
function resolveUserDataPath(appDataDir, deps = {}) {
  const exists = deps.exists || fs.existsSync;
  const copy = deps.copy || ((from, to) => fs.cpSync(from, to, { recursive: true }));
  const log = deps.log || (() => {});
  const permanent = permanentUserDataPath(appDataDir);
  if (exists(permanent)) return permanent;
  const legacy = [PERMANENT_FOLDER_NAME, ...LEGACY_FOLDER_NAMES]
    .map(name => path.join(appDataDir, name))
    .find(dir => exists(dir));
  if (!legacy) return permanent;
  try {
    copy(legacy, permanent);
    log('info', 'Copied data folder once from legacy location');
    return permanent;
  } catch (error) {
    log('error', 'Copy of legacy data folder failed; keeping the legacy folder');
    return legacy;
  }
}

module.exports = { PERMANENT_FOLDER_NAME, LEGACY_FOLDER_NAMES, permanentUserDataPath, resolveUserDataPath };
