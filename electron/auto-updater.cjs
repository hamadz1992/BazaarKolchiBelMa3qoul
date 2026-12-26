const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const https = require('https');
const http = require('http');
const { app, dialog, BrowserWindow } = require('electron');
const { autoUpdater } = require('electron-updater');
const { prepareCurrentVersionBackup } = require('./updater.cjs');

const API_BASE = (process.env.VITE_API_URL || 'http://127.0.0.1:8787/api').replace(/\/$/, '');
const UPDATE_LOG = path.join(app.getPath('userData'), 'update.log');
const UPDATE_INSTALL_MARKER = path.join(app.getPath('userData'), 'update-install.marker.json');
let updateCheckInFlight = null;

function writeInstallMarker(version) {
  try {
    fs.writeFileSync(UPDATE_INSTALL_MARKER, JSON.stringify({ version, startedAt: new Date().toISOString(), pid: process.pid }), 'utf8');
  } catch {}
}

function recordPreviousInstallTiming() {
  try {
    if (!fs.existsSync(UPDATE_INSTALL_MARKER)) return;
    const marker = JSON.parse(fs.readFileSync(UPDATE_INSTALL_MARKER, 'utf8'));
    const started = Date.parse(marker.startedAt);
    if (!Number.isFinite(started)) return;
    const elapsedSeconds = Math.max(0, (Date.now() - started) / 1000);
    log('INFO', `Previous update installation timing: ${marker.version || 'unknown'} -> current ${app.getVersion()} in ${elapsedSeconds.toFixed(1)}s`);
    fs.unlinkSync(UPDATE_INSTALL_MARKER);
  } catch (error) {
    log('WARN', 'Could not process previous update install marker', error);
  }
}

process.once('exit', () => {
  try { log('INFO', `Electron process exiting for update/install. PID: ${process.pid}`); } catch {}
});

function log(level, message, error) {
  const text = `[${new Date().toISOString()}] [${level}] ${message}${error ? ` ${error.stack || error.message || error}` : ''}\n`;
  try {
    fs.mkdirSync(path.dirname(UPDATE_LOG), { recursive: true });
    fs.appendFileSync(UPDATE_LOG, text, 'utf8');
  } catch {}
  if (level === 'ERROR') console.error(text.trim());
  else console.log(text.trim());
}

recordPreviousInstallTiming();

autoUpdater.logger = {
  info: (message) => log('INFO', String(message)),
  warn: (message) => log('WARN', String(message)),
  error: (message, error) => log('ERROR', String(message), error),
  debug: (message) => log('DEBUG', String(message))
};

autoUpdater.autoDownload = false;
autoUpdater.autoInstallOnAppQuit = false;
autoUpdater.autoRunAppAfterInstall = true;
autoUpdater.disableDifferentialDownload = false;

function publishDownloadProgress(progress) {
  const payload = {
    state: 'downloading',
    percent: Number.isFinite(Number(progress?.percent)) ? Math.max(0, Math.min(100, Number(progress.percent))) : 0,
    transferred: Number.isFinite(Number(progress?.transferred)) ? Math.max(0, Number(progress.transferred)) : 0,
    total: Number.isFinite(Number(progress?.total)) ? Math.max(0, Number(progress.total)) : 0,
    bytesPerSecond: Number.isFinite(Number(progress?.bytesPerSecond)) ? Math.max(0, Number(progress.bytesPerSecond)) : 0
  };
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
      win.webContents.send('desktop:update-progress', payload);
    }
  }
}

autoUpdater.on('download-progress', publishDownloadProgress);

function requestJson(url, token) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const transport = u.protocol === 'https:' ? https : http;
    const req = transport.request(u, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      },
      timeout: 15000
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let data = {};
        try { data = text ? JSON.parse(text) : {}; } catch {}
        if (res.statusCode < 200 || res.statusCode >= 300) {
          reject(new Error(data.error || data.message || `API HTTP ${res.statusCode}`));
          return;
        }
        resolve(data.data ?? data);
      });
    });
    req.on('timeout', () => req.destroy(new Error('انتهت مهلة الاتصال بخدمة النسخ الاحتياطي.')));
    req.on('error', reject);
    req.end();
  });
}


function waitForDownloadedUpdate() {
  return new Promise((resolve, reject) => {
    const onDownloaded = (info) => {
      cleanup();
      resolve(info);
    };
    const onError = (error) => {
      cleanup();
      reject(error);
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('انتهت مهلة تنزيل التحديث.'));
    }, 30 * 60 * 1000);
    function cleanup() {
      clearTimeout(timer);
      autoUpdater.removeListener('update-downloaded', onDownloaded);
      autoUpdater.removeListener('error', onError);
    }
    autoUpdater.once('update-downloaded', onDownloaded);
    autoUpdater.once('error', onError);
  });
}

async function performUpdateCheck(options = {}) {
  if (!app.isPackaged || process.platform !== 'win32') {
    return { ok: true, available: false, skipped: true, current: app.getVersion() };
  }

  try {
    log('INFO', `Checking for updates. Current version: ${app.getVersion()}`);
    const result = await autoUpdater.checkForUpdates();
    if (!result?.isUpdateAvailable) {
      return {
        ok: true,
        available: false,
        current: app.getVersion(),
        remote: result?.updateInfo?.version || null
      };
    }

    const remoteVersion = result.updateInfo.version;

    // Startup checks are deliberately silent: report availability to the caller
    // without opening a confirmation dialog. The user can update from Settings.
    if (options.silent) {
      return { ok: true, available: true, version: remoteVersion, silent: true };
    }

    const token = options.token || '';
    if (!token) {
      return { ok: true, available: true, version: remoteVersion, requiresLogin: true };
    }

    const confirm = await dialog.showMessageBox({
      type: 'info',
      title: 'تحديث جديد متاح',
      message: `يتوفر إصدار جديد ${remoteVersion}.`,
      detail: `الإصدار الحالي: ${app.getVersion()}\n\nسيتم حفظ نسخة من قاعدة البيانات، ثم تنزيل التحديث الرسمي وتثبيته وإعادة تشغيل البرنامج تلقائيًا.`,
      buttons: ['تحديث الآن', 'لاحقًا'],
      defaultId: 0,
      cancelId: 1
    });

    if (confirm.response !== 0) {
      return { ok: true, available: true, postponed: true, version: remoteVersion };
    }

    // Snapshot the current installer and matching database before updating.
    const tBackup = Date.now();
    log('INFO', 'Timing: backup started');
    await prepareCurrentVersionBackup(token);
    log('INFO', `Timing: backup finished in ${Math.round((Date.now() - tBackup) / 1000)}s`);
    log('INFO', `Starting official electron-updater download: ${remoteVersion}`);

    const tDownload = Date.now();
    publishDownloadProgress({ percent: 0, transferred: 0, total: 0, bytesPerSecond: 0 });
    const downloadedPromise = waitForDownloadedUpdate();
    await autoUpdater.downloadUpdate();
    const info = await downloadedPromise;
    log('INFO', `Update downloaded: ${info?.version || remoteVersion} in ${Math.round((Date.now() - tDownload) / 1000)}s`);

    // electron-updater 6.x: silent NSIS install + force relaunch after installation.
    // This replaces the custom PowerShell installer that previously failed to relaunch.
    writeInstallMarker(remoteVersion);
    log('INFO', `Calling quitAndInstall for ${remoteVersion}; installer handoff starts now.`);
    autoUpdater.quitAndInstall(true, true);
    return { ok: true, available: true, updated: true, version: remoteVersion };
  } catch (error) {
    log('ERROR', 'Update failed', error);
    if (options.silent) return { ok: false, error: 'تعذر تحديث البرنامج حاليًا. تحقق من اتصال الإنترنت وحاول مرة أخرى لاحقًا.' };
    await dialog.showMessageBox({
      type: 'warning',
      title: 'تعذر تحديث البرنامج',
      message: 'تعذر تحديث البرنامج حاليًا. تحقق من اتصال الإنترنت وحاول مرة أخرى لاحقًا.',
      buttons: ['حسنًا']
    });
    return { ok: false, error: 'تعذر تحديث البرنامج حاليًا. تحقق من اتصال الإنترنت وحاول مرة أخرى لاحقًا.' };
  }
}

function checkForUpdates(options = {}) {
  // Coalesce simultaneous startup/login/close checks into one updater request.
  if (updateCheckInFlight) return updateCheckInFlight;
  updateCheckInFlight = performUpdateCheck(options).finally(() => {
    updateCheckInFlight = null;
  });
  return updateCheckInFlight;
}

module.exports = { checkForUpdates, updateLogPath: UPDATE_LOG };
