const path = require('path');

// The folder that holds this installation's data (settings, .env, cloud keys, layouts).
// It must stay the same name forever: it used to be derived from the product name,
// so renaming the product would silently make existing data look missing.
// Keep this constant equal to the productName the existing customers installed with.
const LEGACY_DATA_FOLDER_NAME = 'بازار كل شيء بالمعقول';

function pinnedUserDataPath(appDataDir) {
  return path.join(appDataDir, LEGACY_DATA_FOLDER_NAME);
}

module.exports = { LEGACY_DATA_FOLDER_NAME, pinnedUserDataPath };
