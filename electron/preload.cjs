const { contextBridge, ipcRenderer } = require('electron');
window.addEventListener('online', () => ipcRenderer.send('desktop:network-online'));
const diagnosticSteps = [];
function recordDiagnosticStep(step = {}) {
  const target = String(step.target || 'عملية غير محددة').slice(0, 80);
  diagnosticSteps.push({
    at: new Date().toISOString(),
    kind: 'step',
    target,
    screen: String(document.querySelector('[data-screen].active')?.id || '').slice(0, 60)
  });
  while (diagnosticSteps.length > 4) diagnosticSteps.shift();
}

// Wire the backup/exit dialog from preload. Inline scripts are blocked by CSP.
window.addEventListener('DOMContentLoaded', () => {
  const sendChoice = (choice) => {
    if (['save', 'exit', 'cancel', 'retry'].includes(choice)) ipcRenderer.send('close-backup-choice', choice);
  };
  document.addEventListener('click', (event) => {
    const button = event.target?.closest?.('[data-choice]');
    if (button) sendChoice(button.getAttribute('data-choice'));
  });
  const setBusy = () => {
    document.getElementById('root')?.classList.add('busy');
    const message = document.querySelector('.msg');
    if (message) message.textContent = 'يرجى الانتظار، يتم حفظ بياناتك بأمان. لن يغلق البرنامج حتى اكتمال العملية.';
  };
  const renderButtons = (items) => {
    const actions = document.querySelector('.actions');
    if (!actions) return;
    actions.replaceChildren();
    for (const [choice, label, className] of items) {
      const button = document.createElement('button');
      button.type = 'button'; button.className = className;
      button.dataset.choice = choice; button.textContent = label;
      actions.appendChild(button);
    }
  };
  ipcRenderer.on('close-prompt:busy', setBusy);
  ipcRenderer.on('close-prompt:failure', (_event, errorMessage) => {
    document.getElementById('root')?.classList.remove('busy');
    const message = document.querySelector('.msg');
    if (message) message.textContent = 'تعذر إنشاء النسخة الاحتياطية: ' + String(errorMessage || 'خطأ غير معروف');
    renderButtons([['retry','إعادة المحاولة','btn primary'],['exit','خروج بدون نسخة','btn secondary'],['cancel','إلغاء','btn ghost']]);
  });
  ipcRenderer.on('close-prompt:retry-busy', () => {
    renderButtons([['save','حفظ نسخة والخروج','btn primary'],['exit','خروج بدون حفظ','btn secondary'],['cancel','إلغاء','btn ghost']]);
    setBusy();
  });
});


function withTimeout(promise, ms, message) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

contextBridge.exposeInMainWorld('desktopAPI', {
  focusWindow: () => withTimeout(
    ipcRenderer.invoke('desktop:focus-window'),
    3000,
    'تعذر إعادة تركيز نافذة نقطة البيع.'
  ),
  getInfo: () => ipcRenderer.invoke('desktop:get-info'),
  recordDiagnosticStep: (step) => { recordDiagnosticStep(step); return true; },
  reportError: (report) => ipcRenderer.invoke('desktop:report-error', {
    ...report,
    breadcrumbs: diagnosticSteps.filter(item => Date.now() - Date.parse(item.at) <= 10 * 60 * 1000).slice(-4)
  }),
  loadPOSLayout: () => ipcRenderer.invoke('desktop:pos-layout-load'),
  savePOSLayout: (layout) => ipcRenderer.invoke('desktop:pos-layout-save', layout),
  getAuthToken: () => ipcRenderer.invoke('desktop:get-auth-token'),
  setAuthToken: (token) => ipcRenderer.invoke('desktop:set-auth-token', token),
  checkForUpdates: () => ipcRenderer.invoke('desktop:update-check'),
  onUpdateProgress: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, progress) => callback(progress);
    ipcRenderer.on('desktop:update-progress', listener);
    return () => ipcRenderer.removeListener('desktop:update-progress', listener);
  },
  listPreviousVersions: () => ipcRenderer.invoke('desktop:update-versions'),
  rollbackVersion: (version) => ipcRenderer.invoke('desktop:rollback-version', version),
  getPrinters: () => withTimeout(
    ipcRenderer.invoke('desktop:printers'),
    10000,
    'انتهت مهلة اكتشاف الطابعات.'
  ),
  printThermalHtml: (payload) => withTimeout(
    ipcRenderer.invoke('desktop:print-thermal-html', payload),
    60000,
    'انتهت مهلة الطباعة الحرارية المباشرة.'
  ),
  printHtml: (payload) => withTimeout(
    ipcRenderer.invoke('desktop:print-html', payload),
    18000,
    'انتهت مهلة الطباعة. لم يستجب نظام الطباعة في Windows.'
  ),
  savePdf: (payload) => withTimeout(
    ipcRenderer.invoke('desktop:save-pdf', payload),
    30000,
    'انتهت مهلة حفظ ملف PDF.'
  ),
  openPath: (target) => ipcRenderer.invoke('desktop:open-path', target),
  notifyCashUpdated: () => ipcRenderer.send('desktop:cash-updated'),
  notifyInventoryUpdated: () => ipcRenderer.send('desktop:inventory-updated'),
  notifyReportsUpdated: () => ipcRenderer.send('desktop:reports-updated'),
  notifyDataChanged: (domains, meta = {}) => ipcRenderer.send('desktop:data-changed', { domains, meta }),
  onInventoryUpdated: (callback) => {
    const listener = () => callback();
    ipcRenderer.on('desktop:inventory-updated', listener);
    return () => ipcRenderer.removeListener('desktop:inventory-updated', listener);
  },
  onReportsUpdated: (callback) => {
    const listener = () => callback();
    ipcRenderer.on('desktop:reports-updated', listener);
    return () => ipcRenderer.removeListener('desktop:reports-updated', listener);
  },
  onDataChanged: (callback) => {
    const listener = (_event, payload) => callback(payload || {});
    ipcRenderer.on('desktop:data-changed', listener);
    return () => ipcRenderer.removeListener('desktop:data-changed', listener);
  },
  onCashUpdated: (callback) => {
    const listener = () => callback();
    ipcRenderer.on('desktop:cash-updated', listener);
    return () => ipcRenderer.removeListener('desktop:cash-updated', listener);
  },
  onAppCloseRequest: (callback) => {
    const listener = () => callback();
    ipcRenderer.on('desktop:app-close-request', listener);
    return () => ipcRenderer.removeListener('desktop:app-close-request', listener);
  },
  confirmAppClose: () => ipcRenderer.send('desktop:confirm-app-close')
});
