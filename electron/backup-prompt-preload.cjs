const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('backupPromptAPI', {
  choose: (choice) => {
    if (['save', 'exit', 'cancel', 'retry'].includes(choice)) {
      ipcRenderer.send('close-backup-choice', choice);
    }
  },
  onStatus: (callback) => {
    if (typeof callback !== 'function') return;
    ipcRenderer.on('close-backup-status', (_event, payload) => callback(payload));
  }
});
