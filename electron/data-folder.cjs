const path = require('path');
const fs = require('fs');

const PRODUCT_DATA_FOLDER_NAME = 'PayZina';
const LEGACY_DATA_FOLDER_NAME = 'بازار كل شيء بالمعقول';

function pinnedUserDataPath(appDataDir, fileSystem = fs) {
  const target = path.join(appDataDir, PRODUCT_DATA_FOLDER_NAME);
  const legacy = path.join(appDataDir, LEGACY_DATA_FOLDER_NAME);

  if (fileSystem.existsSync(legacy)) {
    if (!fileSystem.existsSync(target)) {
      fileSystem.renameSync(legacy, target);
    } else {
      // Merge only files that do not already exist in the new folder.
      // Existing PayZina files win; the legacy folder is retained as a backup.
      fileSystem.cpSync(legacy, target, {
        recursive: true,
        force: false,
        errorOnExist: false
      });
    }
  }

  return target;
}

module.exports = {
  PRODUCT_DATA_FOLDER_NAME,
  LEGACY_DATA_FOLDER_NAME,
  pinnedUserDataPath
};
