const { app, BrowserWindow, ipcMain, shell, dialog, session, safeStorage } = require('electron');
const { spawn } = require('child_process');
const http = require('http');
const { checkForUpdates } = require('./auto-updater.cjs');
const { queueThermalPrint, disposeThermalRenderer } = require('./thermal-print.cjs');
const { listPreviousVersions, rollbackVersion } = require('./updater.cjs');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const isDev = !app.isPackaged;
let appCloseApproved = false;
let mainWindow = null;
let authToken = '';
const authTokenFile = () => path.join(app.getPath('userData'), 'auth-token.enc');
function loadEncryptedAuthToken() {
  try {
    if (!safeStorage.isEncryptionAvailable()) return '';
    const file = authTokenFile();
    if (!fs.existsSync(file)) return '';
    return safeStorage.decryptString(fs.readFileSync(file));
  } catch (error) {
    console.warn('[desktop] Encrypted session could not be restored; requiring login.');
    try { fs.unlinkSync(authTokenFile()); } catch {}
    return '';
  }
}
const installationSecretFile = () => path.join(app.getPath('userData'), 'cloud-installation-secret.enc');
function loadOrCreateInstallationSyncSecret() {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('Windows secure storage is unavailable; cloud sync is disabled to protect installation credentials.');
  }
  const file = installationSecretFile();
  if (fs.existsSync(file)) {
    // Do not silently rotate a lost/corrupt credential: the server is bound to it.
    const secret = safeStorage.decryptString(fs.readFileSync(file));
    if (!/^[A-Za-z0-9_-]{43}$/.test(secret)) throw new Error('Stored cloud installation credential is invalid.');
    return secret;
  }
  const secret = crypto.randomBytes(32).toString('base64url');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = file + '.tmp';
  fs.writeFileSync(temporary, safeStorage.encryptString(secret), { mode: 0o600, flag: 'wx' });
  fs.renameSync(temporary, file);
  return secret;
}
function persistEncryptedAuthToken(token) {
  const file = authTokenFile();
  if (!token) {
    try { fs.unlinkSync(file); } catch (error) { if (error?.code !== 'ENOENT') throw error; }
    return;
  }
  if (!safeStorage.isEncryptionAvailable()) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const encrypted = safeStorage.encryptString(token);
  const temporary = file + '.tmp';
  fs.writeFileSync(temporary, encrypted, { mode: 0o600 });
  fs.renameSync(temporary, file);
}
function isTrustedAuthIpc(event) {
  return Boolean(mainWindow && !mainWindow.isDestroyed() &&
    event.sender === mainWindow.webContents &&
    event.senderFrame === event.sender.mainFrame);
}
let startupUpdateCheckState = 'idle';
let startupUpdateCheckTimer = null;

let apiProcess = null;
let apiStarting = false;
let appQuitting = false;

const singleInstanceLock = app.requestSingleInstanceLock();
if (!singleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });
}

// تسجيل تشغيل Bazaar عند تسجيل الدخول للمستخدم الحالي (Startup Apps في Windows).
function registerWindowsStartup() {
  if (!app.isPackaged || process.platform !== 'win32') return;
  const { execFile } = require('child_process');
  const registryKey = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
  const executablePath = app.getPath('exe');

  execFile('reg.exe', [
    'add', registryKey,
    '/v', 'Bazaar',
    '/t', 'REG_SZ',
    '/d', executablePath,
    '/f'
  ], { windowsHide: true }, (error, stdout, stderr) => {
    if (error) console.warn('[desktop] Could not register Windows startup:', (stderr || error.message).trim());
    else console.log('[desktop] Windows startup registered: Bazaar');
  });
}

function apiScriptPath() {
  if (app.isPackaged) return path.join(process.resourcesPath, 'app.asar.unpacked', 'server', 'index.mjs');
  return path.join(__dirname, '..', 'server', 'index.mjs');
}

function checkLocalApi() {
  return new Promise((resolve) => {
    const req = http.get('http://127.0.0.1:8787/api/health', { timeout: 1200 }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
  });
}

function ensureProductionEnv() {
  if (!app.isPackaged) return;

  const userData = app.getPath('userData');
  const envPath = path.join(userData, '.env');
  const dbConfigPath = path.join(process.env.ProgramData || 'C:\\ProgramData', 'Bazaar', 'database.json');

  fs.mkdirSync(userData, { recursive: true });

  // Load the same persisted environment into Electron's main process.
  // The API child process already loads this file via DOTENV_CONFIG_PATH,
  // but close-time backups run in the main process and read process.env directly.
  const loadProductionEnv = () => {
    require('dotenv').config({ path: envPath, override: true });
  };

  let existing = '';
  if (fs.existsSync(envPath)) existing = fs.readFileSync(envPath, 'utf8');

  if (!fs.existsSync(dbConfigPath)) {
    if (!fs.existsSync(envPath)) {
      const defaults = [
        '# Generated by BazaarKolchiBelMa3qoul',
        'DATABASE_URL=',
        'DB_POOL_MAX=10',
        'PORT=8787',
        'HOST=0.0.0.0',
        'CORS_ORIGIN=http://localhost:5173,http://127.0.0.1:5173,https://appassets.androidplatform.net',
        'SESSION_DAYS=30',
        'ADMIN_PASSWORD=',
        'VITE_API_URL=http://127.0.0.1:8787/api',
        'PUBLIC_BASE_URL=',
        ''
      ].join('\\n');
      fs.writeFileSync(envPath, defaults, 'utf8');
    } else {
      // Preserve database credentials; expose only the API listener to LAN clients.
      let current = fs.readFileSync(envPath, 'utf8');
      if (/^HOST=.*$/m.test(current)) current = current.replace(/^HOST=.*$/m, 'HOST=0.0.0.0');
      else current += (current.endsWith('\\n') || !current ? '' : '\\n') + 'HOST=0.0.0.0\\n';
      fs.writeFileSync(envPath, current, 'utf8');
    }
    loadProductionEnv();
    return;
  }

  const dbText = fs.readFileSync(dbConfigPath, 'utf8').replace(/^\uFEFF/, '');
  const db = JSON.parse(dbText);
  const databaseUrl = 'postgresql://' +
    encodeURIComponent(db.username) + ':' +
    encodeURIComponent(db.password) + '@' +
    db.host + ':' + db.port + '/' +
    encodeURIComponent(db.database);

  const values = {
    DATABASE_URL: databaseUrl,
    DB_POOL_MAX: '10',
    PORT: '8787',
    HOST: '0.0.0.0',
    SESSION_DAYS: '30',
    ADMIN_PASSWORD: String(db.adminPassword || ''),
    VITE_API_URL: 'http://127.0.0.1:8787/api'
  };

  for (const [key, value] of Object.entries(values)) {
    const line = new RegExp('^' + key + '=.*$', 'm');
    if (line.test(existing)) existing = existing.replace(line, key + '=' + value);
    else existing += (existing.endsWith('\n') || !existing ? '' : '\n') + key + '=' + value + '\n';
  }

  fs.writeFileSync(envPath, existing, 'utf8');
  loadProductionEnv();
}

async function cleanupInitialAdminPassword() {
  if (!app.isPackaged) return;
  const configPath = path.join(process.env.ProgramData || 'C:\\ProgramData', 'Bazaar', 'database.json');
  if (!fs.existsSync(configPath)) return;

  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    if (await checkLocalApi()) {
      const raw = fs.readFileSync(configPath, 'utf8').replace(/^\uFEFF/, '');
      const config = JSON.parse(raw);
      if (Object.prototype.hasOwnProperty.call(config, 'adminPassword')) {
        delete config.adminPassword;
        fs.writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf8');
        const envPath = path.join(app.getPath('userData'), '.env');
        if (fs.existsSync(envPath)) {
          const envText = fs.readFileSync(envPath, 'utf8')
            .replace(/^ADMIN_PASSWORD=.*(?:\r?\n|$)/m, 'ADMIN_PASSWORD=\n');
          fs.writeFileSync(envPath, envText, 'utf8');
        }
        console.log('[desktop] Initial admin bootstrap password removed.');
      }
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  console.warn('[desktop] API did not become healthy; bootstrap password was retained.');
}
function logApiStartupError(error) {
  try {
    const logPath = path.join(app.getPath('userData'), 'api-startup.log');
    const message = `[${new Date().toISOString()}] ${error?.stack || error}\n\n`;
    fs.appendFileSync(logPath, message, 'utf8');
    console.error('[desktop] API startup error:', error?.stack || error);
  } catch (logError) {
    console.error('[desktop] Could not write API startup log:', logError);
  }
}

async function startApiServer() {
  if (apiStarting || apiProcess) return;
  apiStarting = true;
  try {
    const script = apiScriptPath();
    if (!fs.existsSync(script)) return;
    const apiRoot = path.dirname(path.dirname(script));
   const env = {
  ...process.env,
  BAZAAR_INSTALLATION_SYNC_SECRET: loadOrCreateInstallationSyncSecret(),
  PORT: String(process.env.PORT || 8787),
  ELECTRON_RUN_AS_NODE: '1',
  DOTENV_CONFIG_PATH: app.isPackaged ? path.join(app.getPath('userData'), '.env') : path.join(apiRoot, '.env'),
  FIREBASE_SERVICE_ACCOUNT_PATH: process.env.FIREBASE_SERVICE_ACCOUNT_PATH || (
    app.isPackaged
      ? path.join(process.resourcesPath, 'firebase-fcm-sender.json')
      : ''
  )
};
    const nodePath = app.isPackaged ? path.join(process.resourcesPath, 'node', 'node.exe') : process.execPath;
    const migrationScript = path.join(apiRoot, 'server', 'migrate.mjs');
    if (!fs.existsSync(migrationScript)) {
      throw new Error('Database migration script was not found: ' + migrationScript);
    }

    await new Promise((resolve, reject) => {
      const migration = spawn(nodePath, [migrationScript], {
        cwd: apiRoot,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true
      });
      let output = '';
      migration.stdout.on('data', chunk => { output += chunk.toString(); });
      migration.stderr.on('data', chunk => { output += chunk.toString(); });
      migration.once('error', reject);
      migration.once('close', code => {
        if (output) console.log('[db:migrate]', output);
        if (code === 0) resolve();
        else reject(new Error('Database migrations failed. Exit code: ' + code + '\n' + output));
      });
    });

    // Always run database migrations before reusing an already-running local API.
    if (await checkLocalApi()) return;

    const apiLogPath = path.join(app.getPath('userData'), 'api-startup.log');

    function writeApiLog(message) {
      try {
        fs.appendFileSync(
          apiLogPath,
          `[${new Date().toISOString()}] ${message}\n`,
          'utf8'
        );
      } catch (error) {
        console.error('[desktop] Cannot write API log:', error.message);
      }
    }

    writeApiLog('Starting API process');
    writeApiLog(`Node path: ${nodePath}`);
    writeApiLog(`API script: ${script}`);
    writeApiLog(`API root: ${apiRoot}`);
    writeApiLog(`Packaged: ${app.isPackaged}`);

    apiProcess = spawn(nodePath, [script], {
      cwd: apiRoot,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    });

    apiProcess.once('spawn', () => {
      writeApiLog(`API process spawned. PID: ${apiProcess.pid}`);
      cleanupInitialAdminPassword().catch(error => {
        writeApiLog(`Bootstrap cleanup error: ${error?.stack || error}`);
      });
    });

    apiProcess.stdout?.on('data', chunk => {
      const output = String(chunk).trimEnd();
      writeApiLog(`[API STDOUT] ${output}`);
      console.log(`[api] ${output}`);
    });

    apiProcess.stderr?.on('data', chunk => {
      const output = String(chunk).trimEnd();
      writeApiLog(`[API STDERR] ${output}`);
      console.error(`[api] ${output}`);
    });

    apiProcess.on('error', error => {
      writeApiLog(`[PROCESS ERROR] ${error?.stack || error}`);
      console.error('[desktop] API process error:', error?.message || error);
      apiProcess = null;
    });

    apiProcess.on('exit', (code, signal) => {
      writeApiLog(`API PROCESS EXITED. Code: ${code}, Signal: ${signal}`);

      apiProcess = null;

      if (!appQuitting) {
        setTimeout(() => {
          startApiServer().catch(logApiStartupError);
        }, 1200);
      }
    });
  } finally {
    apiStarting = false;
  }
}

function stopApiServer() {
  appQuitting = true;
  if (apiProcess && !apiProcess.killed) {
    try { apiProcess.kill(); } catch {}
    apiProcess = null;
  }
}

function installProductionCSP() {
  if (!app.isPackaged) return;
  const policy = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self' http://127.0.0.1:8787",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "media-src 'self' blob:"
  ].join('; ');
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    const headers = { ...details.responseHeaders };
    headers['Content-Security-Policy'] = [policy];
    callback({ responseHeaders: headers });
  });
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1100,
    minHeight: 700,
    show: false,
    backgroundColor: '#061426',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  win.once('ready-to-show', () => win.show());
  if (!mainWindow) mainWindow = win;
  let closeBackupPromptInProgress = false;

  // Closing the application must never trigger an update dialog or another
  // update check. The update check is available explicitly from Settings.
  const closeAfterBackup = () => {
    appCloseApproved = true;
    if (!win.isDestroyed()) win.close();
  };

  win.on('close', (event) => {
    if (win !== mainWindow || appCloseApproved) {
      if (win === mainWindow || !mainWindow) appCloseApproved = true;
      return;
    }
    event.preventDefault();
    if (closeBackupPromptInProgress) return;
    closeBackupPromptInProgress = true;

    (async () => {
      try {
        // Create and validate a full database backup on every normal app close.
        const { createBackup } = await import('../server/backup.mjs');
        const backup = await createBackup();
        console.log('[desktop] Automatic close backup completed:', backup.path);
        closeBackupPromptInProgress = false;
        closeAfterBackup();
      } catch (error) {
        closeBackupPromptInProgress = false;
        console.error('[desktop] Automatic close backup failed:', error?.stack || error);
        const choice = await dialog.showMessageBox(win, {
          type: 'error',
          title: 'تعذر إنشاء النسخة الاحتياطية',
          message: 'لم يتم إغلاق  لأن النسخة الاحتياطية لم تكتمل.',
          detail: String(error?.message || error),
          buttons: ['إعادة المحاولة', 'الخروج دون نسخة', 'إلغاء'],
          defaultId: 0,
          cancelId: 2,
          noLink: true
        });
        if (choice.response === 0) {
          // Re-trigger the close flow; the next attempt creates a fresh backup.
          if (!win.isDestroyed()) win.close();
        } else if (choice.response === 1) {
          closeAfterBackup();
        }
      }
    })().catch(error => {
      closeBackupPromptInProgress = false;
      console.error('[desktop] Close backup flow failed:', error?.stack || error);
    });
  });
  win.on('closed', () => { if (win === mainWindow) mainWindow = null; });
    win.webContents.setWindowOpenHandler(({ url }) => {
    const isPosWindow = isDev
      ? (() => { try { const parsed = new URL(url); return (parsed.origin === 'http://127.0.0.1:5173' || parsed.origin === 'http://localhost:5173') && parsed.searchParams.get('pos') === '1'; } catch { return false; } })()
      : url.startsWith('file://') && /index\.html\?pos=1(?:#.*)?$/.test(url);
    if (isPosWindow) {
      return {
        action: 'allow',
        outlivesOpener: false,
        overrideBrowserWindowOptions: {
          width: 1400,
          height: 850,
          minWidth: 900,
          minHeight: 600,
          title: 'ظ†ظ‚ط·ط© ط§ظ„ط¨ظٹط¹ â€” ظƒظ„ ط´ظٹط، ط¨ط§ظ„ظ…ط¹ظ‚ظˆظ„',
          backgroundColor: '#061426',
          autoHideMenuBar: true,
          resizable: true,
          maximizable: true,
          minimizable: true,
          fullscreen: true,
          webPreferences: {
            preload: path.join(__dirname, 'preload.cjs'),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true
          }
        }
      };
    }
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  if (isDev) win.loadURL('http://127.0.0.1:5173');
  else win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
}

ipcMain.handle('desktop:set-auth-token', async (event, token) => {
  if (!isTrustedAuthIpc(event)) return false;
  authToken = typeof token === 'string' ? token.trim().slice(0, 8192) : '';
  try { persistEncryptedAuthToken(authToken); }
  catch (error) {
    authToken = '';
    console.error('[desktop] Could not persist encrypted session token:', error?.message || error);
    return false;
  }

  // React may send the saved token on mount and send it again after login.
  // Schedule at most one automatic update check per Electron process.
  if (!authToken) {
    if (startupUpdateCheckState === 'scheduled' && startupUpdateCheckTimer) {
      clearTimeout(startupUpdateCheckTimer);
      startupUpdateCheckTimer = null;
      startupUpdateCheckState = 'idle';
    }
    return true;
  }

  if (app.isPackaged && startupUpdateCheckState === 'idle') {
    startupUpdateCheckState = 'scheduled';
    startupUpdateCheckTimer = setTimeout(() => {
      startupUpdateCheckTimer = null;
      if (!authToken) {
        startupUpdateCheckState = 'idle';
        return;
      }
      startupUpdateCheckState = 'done';
      checkForUpdates({ silent: true, token: authToken }).catch(() => {});
    }, 8000);
  }
  return true;
});
ipcMain.handle('desktop:update-check', async () => checkForUpdates({ silent: false, token: authToken }));
ipcMain.handle('desktop:update-versions', async () => listPreviousVersions());
ipcMain.handle('desktop:rollback-version', async (_event, version) => rollbackVersion(version, authToken));

ipcMain.on('desktop:cash-updated', () => {
  for (const win of BrowserWindow.getAllWindows()) if (!win.isDestroyed()) win.webContents.send('desktop:cash-updated');
});
ipcMain.on('desktop:inventory-updated', () => {
  for (const win of BrowserWindow.getAllWindows()) if (!win.isDestroyed()) win.webContents.send('desktop:inventory-updated');
});
ipcMain.on('desktop:reports-updated', () => {
  for (const win of BrowserWindow.getAllWindows()) if (!win.isDestroyed()) win.webContents.send('desktop:reports-updated');
});
ipcMain.on('desktop:data-changed', (_event, payload = {}) => {
  const domains = Array.isArray(payload.domains) ? [...new Set(payload.domains.map(String).filter(Boolean))] : [];
  if (!domains.length) return;
  const message = { domains, at: Number(payload.meta?.at || Date.now()), source: payload.meta?.source || 'ui' };
  // The originating renderer already received the local CustomEvent; echoing
  // IPC back to it causes a duplicate refresh. Notify only other windows.
  for (const win of BrowserWindow.getAllWindows()) if (!win.isDestroyed() && win.webContents !== _event.sender) win.webContents.send('desktop:data-changed', message);
});
ipcMain.on('desktop:confirm-app-close', () => {
  appCloseApproved = true;
  for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.close();
  app.quit();
});
ipcMain.handle('desktop:focus-window', (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || win.isDestroyed()) return false;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  if (typeof win.moveTop === 'function') win.moveTop();
  return true;
});
ipcMain.handle('desktop:get-auth-token', (event) => {
  if (!isTrustedAuthIpc(event)) return '';
  return authToken;
});
ipcMain.handle('desktop:get-info', () => ({ platform: process.platform, arch: process.arch, version: app.getVersion(), isPackaged: app.isPackaged }));

const posLayoutFile = () => path.join(app.getPath('userData'), 'pos-layout.json');
ipcMain.handle('desktop:pos-layout-load', async () => {
  try {
    const value = JSON.parse(await fs.promises.readFile(posLayoutFile(), 'utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    return Object.fromEntries(Object.entries(value).filter(([key, point]) =>
      ['posSearchSection', 'posCartSection', 'posFavoritesSection', 'posSideActions', 'posSaleDetails', 'posPriceBar', 'posCartTabs'].includes(key) &&
      point && Number.isFinite(Number(point.x)) && Number.isFinite(Number(point.y))
    ).map(([key, point]) => [key, { x: Math.max(-1200, Math.min(1200, Number(point.x))), y: Math.max(-900, Math.min(900, Number(point.y))) }]));
  } catch { return {}; }
});
ipcMain.handle('desktop:pos-layout-save', async (_event, layout) => {
  if (!layout || typeof layout !== 'object' || Array.isArray(layout)) throw new Error('Invalid POS layout');
  const safe = Object.fromEntries(Object.entries(layout).filter(([key, point]) =>
    ['posSearchSection', 'posCartSection', 'posFavoritesSection', 'posSideActions', 'posSaleDetails', 'posPriceBar', 'posCartTabs'].includes(key) &&
    point && Number.isFinite(Number(point.x)) && Number.isFinite(Number(point.y))
  ).map(([key, point]) => [key, { x: Math.max(-1200, Math.min(1200, Number(point.x))), y: Math.max(-900, Math.min(900, Number(point.y))) }]));
  await fs.promises.mkdir(app.getPath('userData'), { recursive: true });
  await fs.promises.writeFile(posLayoutFile(), JSON.stringify(safe, null, 2), 'utf8');
  return true;
});

ipcMain.handle('desktop:printers', async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win) return [];
  const printers = await win.webContents.getPrintersAsync();
  return printers.map((printer) => ({ name: printer.name, displayName: printer.displayName, description: printer.description || '', status: printer.status, isDefault: Boolean(printer.isDefault), options: printer.options || {} }));
});

ipcMain.handle('desktop:print-thermal-html', async (event, payload = {}) => {
  if (!payload || typeof payload.html !== 'string' || !payload.html.trim()) return { ok: false, error: 'ظ…ط­طھظˆظ‰ ط§ظ„ظپط§طھظˆط±ط© ط؛ظٹط± طµط§ظ„ط­.' };
  if (process.platform !== 'win32') return { ok: false, error: 'ط§ظ„ط·ط¨ط§ط¹ط© ط§ظ„ط­ط±ط§ط±ظٹط© ط§ظ„ظ…ط¨ط§ط´ط±ط© ظ…طھط§ط­ط© ظپظٹ Windows ظپظ‚ط·.' };
  const printerName = typeof payload.deviceName === 'string' ? payload.deviceName.trim() : '';
  if (!printerName || printerName === '__AUTO__') return { ok: false, error: 'ط§ط®طھط± ط·ط§ط¨ط¹ط© ظ…ط­ط¯ط¯ط© ظ‚ط¨ظ„ ط§ط®طھط¨ط§ط± ط§ظ„ط·ط¨ط§ط¹ط© ط§ظ„ظ…ط¨ط§ط´ط±ط©.' };
  try {
    const result = await queueThermalPrint({
      html: payload.html,
      deviceName: printerName,
      copies: payload.copies,
      printWidthDots: payload.printWidthDots || 576
    });
    return result;
  } catch (error) {
    console.error('[thermal-print] error:', error?.stack || error);
    return { ok: false, error: error?.message || 'طھط¹ط°ط±طھ ط§ظ„ط·ط¨ط§ط¹ط© ط§ظ„ط­ط±ط§ط±ظٹط© ط§ظ„ظ…ط¨ط§ط´ط±ط©.' };
  }
});

ipcMain.handle('desktop:print-html', async (event, payload = {}) => {
  if (!payload || typeof payload.html !== 'string' || !payload.html.trim()) return { ok: false, error: 'ظ…ط­طھظˆظ‰ ط§ظ„ط·ط¨ط§ط¹ط© ط؛ظٹط± طµط§ظ„ط­.' };
  const sourceWindow = BrowserWindow.fromWebContents(event.sender);
  if (!sourceWindow) return { ok: false, error: 'ظ†ط§ظپط°ط© ط§ظ„ط¨ط±ظ†ط§ظ…ط¬ ط؛ظٹط± ظ…طھط§ط­ط©.' };
  const requestedDevice = typeof payload.deviceName === 'string' ? payload.deviceName.trim() : '';
  if (process.platform !== 'win32') return { ok: false, error: 'ظ…ط³ط§ط± ط§ظ„ط·ط¨ط§ط¹ط© ط§ظ„ط­ط§ظ„ظٹ ظ…ط®طµطµ ظ„ظ€ Windows.' };
  let printWindow;
  try {
    const printers = await sourceWindow.webContents.getPrintersAsync();
    if (!Array.isArray(printers) || !printers.length) return { ok: false, error: 'ظ„ظ… ظٹطھظ… ط§ظ„ط¹ط«ظˆط± ط¹ظ„ظ‰ ط£ظٹ ط·ط§ط¨ط¹ط© ظ…ط«ط¨طھط© ظپظٹ Windows.' };
    const printer = requestedDevice && requestedDevice !== '__AUTO__' ? printers.find((item) => item.name === requestedDevice) : (printers.find((item) => item.isDefault) || printers[0]);
    if (!printer) return { ok: false, error: requestedDevice ? `ط§ظ„ط·ط§ط¨ط¹ط© ط§ظ„ظ…ط­ط¯ط¯ط© ط؛ظٹط± ظ…ظˆط¬ظˆط¯ط© ظپظٹ Windows: ${requestedDevice}` : 'طھط¹ط°ط± ط§ط®طھظٹط§ط± ط·ط§ط¨ط¹ط© طھظ„ظ‚ط§ط¦ظٹظ‹ط§.' };
    printWindow = new BrowserWindow({
      show: false,
      width: 800,
      height: 1100,
      backgroundColor: '#ffffff',
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true }
    });
    await printWindow.loadURL(`data:text/html;charset=UTF-8,${encodeURIComponent(payload.html)}`);
    await new Promise((resolve, reject) => {
      if (!printWindow.webContents.isLoading()) return resolve();
      const done = () => { printWindow.webContents.removeListener('did-fail-load', failed); resolve(); };
      const failed = (_event, errorCode, errorDescription) => { printWindow.webContents.removeListener('did-finish-load', done); reject(new Error(`ظپط´ظ„ طھط­ظ…ظٹظ„ ظ…ط­طھظˆظ‰ ط§ظ„ط·ط¨ط§ط¹ط©: ${errorDescription || errorCode}`)); };
      printWindow.webContents.once('did-finish-load', done);
      printWindow.webContents.once('did-fail-load', failed);
      setTimeout(() => { printWindow.webContents.removeListener('did-finish-load', done); printWindow.webContents.removeListener('did-fail-load', failed); resolve(); }, 5000);
    });
    await printWindow.webContents.executeJavaScript(`(async () => { if (document.fonts?.ready) await document.fonts.ready; await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); await Promise.all(Array.from(document.images || []).map(img => img.complete ? Promise.resolve() : new Promise(resolve => { img.onload = img.onerror = resolve; }))); return true; })()`);
    const copies = Math.max(1, Number(payload.copies) || 1);
    // Thermal receipts must use a page height that follows the actual receipt content.
    // A fixed 200mm page can clip the final barcode on longer receipts.
    let pageSize;
    {
      const width = 80000;

      // Measure the invoice element itself, not document.scrollHeight.
      // The hidden BrowserWindow has a 1100px viewport, so document.scrollHeight
      // can report the viewport height even when the receipt is much shorter.
      // That creates an oversized custom page and can confuse roll-paper drivers.
      const receiptMetrics = await printWindow.webContents.executeJavaScript(`(() => {
        const receipt = document.querySelector('.receipt');
        if (!receipt) return { found: false, heightPx: 0 };
        const rect = receipt.getBoundingClientRect();
        // Include the receipt's actual document offset in the custom page height.
        const topPx = Math.max(0, Math.floor(rect.top + window.scrollY));
        const bottomPx = Math.max(
          rect.bottom + window.scrollY,
          topPx + receipt.scrollHeight,
          topPx + receipt.offsetHeight
        );
        const heightPx = Math.ceil(bottomPx);
        return {
          found: true,
          heightPx,
          topPx,
          bottomPx: Math.ceil(bottomPx),
          itemRows: receipt.querySelectorAll('tbody tr').length,
          hasBarcode: Boolean(receipt.querySelector('.barcode'))
        };
      })()`);

      if (
  !receiptMetrics.found ||
  !Number.isFinite(Number(receiptMetrics.heightPx)) ||
  Number(receiptMetrics.heightPx) <= 0
) {
  throw new Error('تعذّر قياس ارتفاع الفاتورة قبل الطباعة.');
}

      const measuredPx = Number(receiptMetrics.heightPx);
      const contentHeightMicrons = Math.ceil(measuredPx * (25400 / 96));
      // Add a 5mm safety allowance after the actual invoice content, including the barcode.
      // The top print padding is removed in pos-print.js, so this is a tail allowance.
      const printSafetyMicrons = 5000;
const height = Math.max(
  30000,
  Math.min(1000000, contentHeightMicrons + printSafetyMicrons)
);
      console.log('[receipt-print] receipt metrics:', JSON.stringify(receiptMetrics));
      console.log('[receipt-print] page:', JSON.stringify({ width, height, measuredPx, contentHeightMicrons }));

      pageSize = { width, height };
    }
    const result = await new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => { if (settled) return; settled = true; reject(new Error('ط§ظ†طھظ‡طھ ظ…ظ‡ظ„ط© ط§ظ„ط·ط¨ط§ط¹ط© ط§ظ„طµط§ظ…طھط© ظپظٹ Electron.')); }, 15000);
      printWindow.webContents.print({ silent: true, printBackground: true, deviceName: printer.name, copies, margins: { marginType: 'none' }, pageSize }, (success, failureReason) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (success) resolve({ success: true });
        else reject(new Error(failureReason || 'ط±ظپط¶ Electron ط¹ظ…ظ„ظٹط© ط§ظ„ط·ط¨ط§ط¹ط©.'));
      });
    });
    return { ok: true, printer: printer.name, ...result };
  } catch (error) {
    return { ok: false, error: error?.message || 'طھط¹ط°ط± طھظ†ظپظٹط° ط§ظ„ط·ط¨ط§ط¹ط©.' };
  } finally {
    if (printWindow && !printWindow.isDestroyed()) printWindow.close();
  }
});

ipcMain.handle('desktop:save-pdf', async (event, payload = {}) => {
  if (!payload || typeof payload.html !== 'string' || !payload.html.trim() || payload.html.length > 20_000_000) {
    return { ok: false, error: 'محتوى ملف PDF غير صالح.' };
  }
  const sourceWindow = BrowserWindow.fromWebContents(event.sender);
  if (!sourceWindow) return { ok: false, error: 'نافذة البرنامج غير متاحة.' };
  let pdfWindow;
  try {
    pdfWindow = new BrowserWindow({
      show: false,
      width: 1100,
      height: 800,
      backgroundColor: '#ffffff',
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true }
    });
    await pdfWindow.loadURL(`data:text/html;charset=UTF-8,${encodeURIComponent(payload.html)}`);
    await pdfWindow.webContents.executeJavaScript(`(async()=>{if(document.fonts?.ready)await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));return true})()`);
    const pdf = await pdfWindow.webContents.printToPDF({
      printBackground: true,
      landscape: true,
      pageSize: 'A4',
      margins: { top: 0.35, bottom: 0.35, left: 0.35, right: 0.35 },
      preferCSSPageSize: true
    });
    const defaultName = typeof payload.defaultPath === 'string' && payload.defaultPath.trim()
      ? path.basename(payload.defaultPath).replace(/[\\/:*?"<>|]/g, '_')
      : 'جرد-المخزون.pdf';
    const choice = await dialog.showSaveDialog(sourceWindow, {
      title: 'حفظ تقرير الجرد PDF',
      defaultPath: path.join(app.getPath('documents'), defaultName),
      buttonLabel: 'حفظ PDF',
      filters: [{ name: 'PDF', extensions: ['pdf'] }]
    });
    if (choice.canceled || !choice.filePath) return { ok: false, canceled: true };
    await fs.promises.writeFile(choice.filePath, pdf);
    return { ok: true, filePath: choice.filePath };
  } catch (error) {
    console.error('[stocktake-pdf] error:', error?.stack || error);
    return { ok: false, error: error?.message || 'تعذر إنشاء ملف PDF.' };
  } finally {
    if (pdfWindow && !pdfWindow.isDestroyed()) pdfWindow.close();
  }
});

ipcMain.handle('desktop:open-path', async (_event, target) => {
  if (typeof target !== 'string') return false;
  await shell.openPath(target);
  return true;
});

app.whenReady().then(() => {
  authToken = loadEncryptedAuthToken();
  registerWindowsStartup();
  ensureProductionEnv();
  installProductionCSP();
  createWindow();
  // Do not block the first window on the local API startup/health check.
  // The API starts in the background while the UI becomes interactive.
  setImmediate(() => startApiServer().catch(logApiStartupError));
});

app.on('before-quit', () => { disposeThermalRenderer(); });

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
app.on('before-quit', () => { stopApiServer(); });
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
