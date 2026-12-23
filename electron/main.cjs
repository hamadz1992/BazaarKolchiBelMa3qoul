const { app, BrowserWindow, ipcMain, shell, dialog, session, safeStorage } = require('electron');
// Must run before any module reads app.getPath('userData'), e.g. auto-updater.cjs.
// Keep existing data where it already is, even if the product name changes.
// Applies to both the installed app and `npm run desktop:dev`.
{
  const { resolveUserDataPath } = require('./data-folder.cjs');
  app.setPath('userData', resolveUserDataPath(app.getPath('appData')));
}
const { spawn, execFileSync } = require('child_process');
const http = require('http');
const { checkForUpdates } = require('./auto-updater.cjs');
const { queueThermalPrint, disposeThermalRenderer } = require('./thermal-print.cjs');
const { listPreviousVersions, rollbackVersion } = require('./updater.cjs');
const path = require('path');
const { fileURLToPath } = require('url');
const fs = require('fs');
const os = require('os');
const { net } = require('electron');
const ERROR_REPORT_URL = 'https://bazaar-error-relay-production.up.railway.app/api/report';
function getDesktopDeviceInfo() {
  return {
    os: process.platform,
    osVersion: os.release(),
    architecture: process.arch,
    network: net.isOnline() ? 'online' : 'offline'
  };
}
const DESKTOP_ERROR_QUEUE_LIMIT = 60;
const DESKTOP_ERROR_DEDUPE_MS = 60 * 60 * 1000;
let desktopErrorFlushBusy = false;
let desktopErrorRetryTimer = null;
function scheduleDesktopErrorRetry() {
  if (desktopErrorRetryTimer) return;
  desktopErrorRetryTimer = setTimeout(() => { desktopErrorRetryTimer = null; void flushDesktopErrorQueue(); }, 60000);
  desktopErrorRetryTimer.unref?.();
}
function sanitizeDiagnosticText(value, max = 1800) {
  return String(value ?? '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ')
    .replace(/(password|passwd|passcode|authorization|access[_-]?token|refresh[_-]?token|api[_-]?key|secret|bot[_-]?token)\s*[:=]\s*[^\s,;]+/gi, '$1=[REDACTED]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+\b/gi, 'Bearer [REDACTED]')
    .replace(/\b\d{8,}:[A-Za-z0-9_-]{20,}\b/g, '[REDACTED_BOT_TOKEN]')
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[REDACTED_EMAIL]')
    .replace(/\b\d{8,}\b/g, '[REDACTED_NUMBER]')
    .slice(0, max);
}
function desktopErrorQueueFile() {
  if (!app.isReady()) return '';
  return path.join(app.getPath('userData'), 'error-report-queue.json');
}
function readDesktopErrorQueue() {
  try {
    const file = desktopErrorQueueFile();
    const rows = file ? JSON.parse(fs.readFileSync(file, 'utf8')) : [];
    return Array.isArray(rows) ? rows : [];
  } catch { return []; }
}
function writeDesktopErrorQueue(rows) {
  try {
    const file = desktopErrorQueueFile();
    if (!file) return;
    const temp = file + '.tmp';
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(temp, JSON.stringify(rows.slice(-DESKTOP_ERROR_QUEUE_LIMIT)), { mode: 0o600 });
    fs.renameSync(temp, file);
  } catch {}
}
function desktopErrorFingerprint(payload) {
  const context = payload.context || {};
  return [payload.type, payload.message, String(payload.stack || '').split('\n').slice(0, 2).join('\n'), context.section, context.operation].join('|');
}
async function flushDesktopErrorQueue() {
  if (desktopErrorFlushBusy || !app.isReady() || !net.isOnline()) return;
  desktopErrorFlushBusy = true;
  try {
    let rows = readDesktopErrorQueue();
    while (rows.length && net.isOnline()) {
      const item = rows[0];
      const payload = {
        ...item.payload,
        occurrenceCount: item.count || 1,
        firstSeen: new Date(item.createdAt).toISOString(),
        lastSeen: new Date(item.lastAt).toISOString()
      };
      let response;
      try {
        response = await fetch(ERROR_REPORT_URL, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(7000)
        });
      } catch { scheduleDesktopErrorRetry(); break; }
      if (!response.ok) { scheduleDesktopErrorRetry(); break; }
      rows = rows.filter(row => row.id !== item.id);
      writeDesktopErrorQueue(rows);
      if (rows.length) await new Promise(resolve => setTimeout(resolve, 3200));
    }
  } finally { desktopErrorFlushBusy = false; }
}
function reportDesktopError(type, error, context = {}) {
  try {
    const payload = {
      platform: 'desktop',
      appVersion: app.getVersion(),
      deviceInfo: getDesktopDeviceInfo(),
      type: String(type || 'desktop_error').slice(0, 60),
      message: sanitizeDiagnosticText(error?.message || error || 'Unknown error', 1800),
      stack: sanitizeDiagnosticText(error?.stack || '', 2200),
      context: {
        section: sanitizeDiagnosticText(context.section || '', 80),
        operation: sanitizeDiagnosticText(context.operation || '', 40),
        status: Number.isFinite(Number(context.status)) ? Number(context.status) : null,
        severity: String(context.severity || 'error').slice(0, 16),
        screen: sanitizeDiagnosticText(context.screen || '', 60)
      },
      breadcrumbs: Array.isArray(context.breadcrumbs) ? context.breadcrumbs.slice(-15).map(item => ({
        at: sanitizeDiagnosticText(item?.at || '', 32),
        kind: sanitizeDiagnosticText(item?.kind || '', 24),
        target: sanitizeDiagnosticText(item?.target || '', 60),
        screen: sanitizeDiagnosticText(item?.screen || '', 50)
      })) : []
    };
    const rows = readDesktopErrorQueue();
    const now = Date.now();
    const fingerprint = desktopErrorFingerprint(payload);
    const existing = rows.find(row => row.fingerprint === fingerprint && now - Number(row.lastAt || row.createdAt || 0) < DESKTOP_ERROR_DEDUPE_MS);
    if (existing) {
      existing.count = Math.min(9999, Number(existing.count || 1) + 1);
      existing.lastAt = now;
    } else {
      rows.push({ id: require('crypto').randomUUID(), fingerprint, createdAt: now, lastAt: now, count: 1, payload });
    }
    writeDesktopErrorQueue(rows);
    void flushDesktopErrorQueue();
  } catch {}
}
process.on('uncaughtExceptionMonitor', (error, origin) => {
  reportDesktopError('uncaught_exception_' + String(origin || 'unknown'), error);
});
const isDev = !app.isPackaged;
let appCloseApproved = false;
let mainWindow = null;
let authToken = '';
const authTokenFile = () => path.join(app.getPath('userData'), 'auth-token.enc');
function loadEncryptedAuthToken() {
  const file = authTokenFile();

  try {
    console.log('[desktop-auth] User data:', app.getPath('userData'));
    console.log('[desktop-auth] Token file:', file);
    console.log('[desktop-auth] File exists:', fs.existsSync(file));
    console.log('[desktop-auth] Encryption available:', safeStorage.isEncryptionAvailable());

    if (!safeStorage.isEncryptionAvailable()) {
      console.error('[desktop-auth] Encryption unavailable during startup.');
      return '';
    }

    if (!fs.existsSync(file)) {
      console.warn('[desktop-auth] No saved token file found.');
      return '';
    }

    const encrypted = fs.readFileSync(file);
    const token = safeStorage.decryptString(encrypted);

    console.log('[desktop-auth] Token restored:', !!token);
    return token;

  } catch (error) {
    console.error('[desktop-auth] Restore failed:', error?.stack || error);
    return '';
  }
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
const posWindows = new Set();

function isTrustedIpcSource(rawUrl, requirePos = false) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.username || parsed.password) return false;

    if (isDev) {
      if (
        parsed.protocol !== 'http:' ||
        parsed.origin !== 'http://127.0.0.1:5173' ||
        parsed.pathname !== '/'
      ) return false;
    } else if (!isTrustedBazaarUrl(parsed.href) || parsed.protocol !== 'file:') {
      return false;
    }

    return requirePos
      ? parsed.searchParams.get('pos') === '1'
      : parsed.searchParams.get('pos') !== '1';
  } catch {
    return false;
  }
}

function isTrustedMainIpc(event) {
  try {
    const sender = event?.sender;
    if (!sender || sender.isDestroyed() || !event.senderFrame || event.senderFrame !== sender.mainFrame) return false;
    const senderWindow = BrowserWindow.fromWebContents(sender);
    return Boolean(senderWindow && !senderWindow.isDestroyed() && senderWindow === mainWindow &&
      isTrustedIpcSource(event.senderFrame.url, false));
  } catch { return false; }
}

function isTrustedRendererIpc(event) {
  return isTrustedAuthIpc(event);
}

function isTrustedAuthIpc(event) {
  try {
    const sender = event?.sender;
    if (!sender || sender.isDestroyed()) return false;
    if (!event.senderFrame || event.senderFrame !== sender.mainFrame) return false;

    const senderWindow = BrowserWindow.fromWebContents(sender);
    if (!senderWindow || senderWindow.isDestroyed()) return false;

    if (senderWindow === mainWindow) {
      return isTrustedIpcSource(event.senderFrame.url, false);
    }

    if (posWindows.has(senderWindow)) {
      return isTrustedIpcSource(event.senderFrame.url, true);
    }

    return false;
  } catch (error) {
    console.error('[desktop-auth] IPC source validation failed:', error?.message || error);
    return false;
  }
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

// Windows startup is opt-in. Set BAZAAR_AUTO_START=1 in the packaged
// user's Electron userData .env file to enable it; otherwise remove legacy
// auto-start entries so upgrades do not preserve the old implicit behavior.
function configureWindowsStartup() {
  if (!app.isPackaged || process.platform !== 'win32') return;
  const { execFile } = require('child_process');
  const registryKey = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
  const enabled = String(process.env.BAZAAR_AUTO_START || '').trim() === '1';
  const args = enabled
    ? ['add', registryKey, '/v', 'Bazaar', '/t', 'REG_SZ', '/d', app.getPath('exe'), '/f']
    : ['delete', registryKey, '/v', 'Bazaar', '/f'];

  execFile('reg.exe', args, { windowsHide: true }, (error, stdout, stderr) => {
    if (error && !( !enabled && /unable to find|cannot find/i.test(String(stderr || error.message)))) {
      console.warn('[desktop] Could not configure Windows startup:', (stderr || error.message).trim());
    } else {
      console.log(enabled ? '[desktop] Windows startup enabled by user setting.' : '[desktop] Windows startup disabled.');
    }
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
  const programData = process.env.ProgramData || 'C:\\ProgramData';
  // Prefer the PayZina location, but keep reading the Bazaar file used by existing installs.
  const dbConfigCandidates = [
    path.join(programData, 'PayZina', 'database.json'),
    path.join(programData, 'Bazaar', 'database.json')
  ];
  const dbConfigPath = dbConfigCandidates.find(candidate => fs.existsSync(candidate)) || dbConfigCandidates[0];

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
        'HOST=127.0.0.1',
        'CORS_ORIGIN=http://localhost:5173,http://127.0.0.1:5173,https://appassets.androidplatform.net',
        'SESSION_DAYS=30',
        'ADMIN_PASSWORD=',
        'VITE_API_URL=http://127.0.0.1:8787/api',
        'SUPABASE_URL=https://sfkexloenuyjkofkrktl.supabase.co',
        'BAZAAR_CLOUD_SYNC_SECRET=',
        'PUBLIC_BASE_URL=',
        ''
      ].join('\n');
      fs.writeFileSync(envPath, defaults, 'utf8');
    } else {
      // Preserve an explicitly configured listener. Default to loopback only
      // when HOST is absent; never silently widen the API to the LAN.
      let current = fs.readFileSync(envPath, 'utf8');
      if (!/^\s*HOST\s*=/mi.test(current)) {
        current += (current.endsWith('\n') || !current ? '' : '\n') + 'HOST=127.0.0.1\n';
      }
      for (const [key, value] of Object.entries({
        SUPABASE_URL: 'https://sfkexloenuyjkofkrktl.supabase.co',
        BAZAAR_CLOUD_SYNC_SECRET: ''
      })) {
        if (!new RegExp('^\\s*' + key + '\\s*=', 'mi').test(current)) {
          current += (current.endsWith('\n') || !current ? '' : '\n') + key + '=' + value + '\n';
        }
      }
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

    SESSION_DAYS: '30',
    ADMIN_PASSWORD: String(db.adminPassword || ''),
    VITE_API_URL: 'http://127.0.0.1:8787/api'
  };

  // Keep a user-selected HOST unchanged; add a safe local default only if missing.
  if (!/^\s*HOST\s*=/mi.test(existing)) {
    existing += (existing.endsWith('\n') || !existing ? '' : '\n') + 'HOST=127.0.0.1\n';
  }

  for (const [key, value] of Object.entries(values)) {
    const line = new RegExp('^' + key + '=.*$', 'm');
    if (line.test(existing)) existing = existing.replace(line, key + '=' + value);
    else existing += (existing.endsWith('\n') || !existing ? '' : '\n') + key + '=' + value + '\n';
  }

  for (const [key, value] of Object.entries({
    SUPABASE_URL: 'https://sfkexloenuyjkofkrktl.supabase.co',
    BAZAAR_CLOUD_SYNC_SECRET: ''
  })) {
    if (!new RegExp('^\\s*' + key + '\\s*=', 'mi').test(existing)) {
      existing += (existing.endsWith('\n') || !existing ? '' : '\n') + key + '=' + value + '\n';
    }
  }

  fs.writeFileSync(envPath, existing, 'utf8');
  loadProductionEnv();
}

async function cleanupInitialAdminPassword() {
  if (!app.isPackaged) return;
  const programData = process.env.ProgramData || 'C:\\ProgramData';
  const configPath = [
    path.join(programData, 'PayZina', 'database.json'),
    path.join(programData, 'Bazaar', 'database.json')
  ].find(candidate => fs.existsSync(candidate));
  if (!configPath) return;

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

function getCloudInstallationSecret() {
  try {
    if (!safeStorage.isEncryptionAvailable()) {
      console.warn('[cloud-sync] OS-backed secure storage is unavailable; per-installation enrollment is disabled.');
      return '';
    }
    const secretPath = path.join(app.getPath('userData'), 'cloud-installation-secret.bin');
    if (fs.existsSync(secretPath)) {
      const encrypted = fs.readFileSync(secretPath);
      const secret = safeStorage.decryptString(encrypted);
      if (!/^[A-Za-z0-9_-]{40,128}$/.test(secret)) {
        console.error('[cloud-sync] Stored installation credential is invalid; refusing to replace it automatically.');
        return '';
      }
      return secret;
    }
    const secret = require('node:crypto').randomBytes(32).toString('base64url');
    const encrypted = safeStorage.encryptString(secret);
    fs.mkdirSync(path.dirname(secretPath), { recursive: true });
    fs.writeFileSync(secretPath, encrypted, { mode: 0o600, flag: 'wx' });
    return secret;
  } catch (error) {
    console.error('[cloud-sync] Could not load the protected installation credential:', error?.message || error);
    return '';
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
  HOST: '127.0.0.1',
  PORT: String(process.env.PORT || 8787),
  BAZAAR_CLOUD_INSTALLATION_SECRET: getCloudInstallationSecret(),
  ELECTRON_RUN_AS_NODE: '1',
  DOTENV_CONFIG_PATH: app.isPackaged ? path.join(app.getPath('userData'), '.env') : path.join(apiRoot, '.env'),
  FIREBASE_SERVICE_ACCOUNT_PATH: process.env.FIREBASE_SERVICE_ACCOUNT_PATH || (
    app.isPackaged
      ? path.join(process.resourcesPath, 'firebase-fcm-sender.json')
      : ''
  )
};
    const nodePath = app.isPackaged ? path.join(process.resourcesPath, 'node', 'node.exe') : process.execPath;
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

    // Apply only the known forward migration sequence 038-045.
    // Retired versions 034-037 stay untouched; older migrations are never replayed.
    const forwardMigration = path.join(apiRoot, 'server', 'ensure-cloud-store-identity.mjs');
    try {
      const migrationOutput = execFileSync(nodePath, [forwardMigration], {
        cwd: apiRoot,
        env,
        encoding: 'utf8',
        timeout: 180000,
        windowsHide: true
      });
      if (migrationOutput && migrationOutput.trim()) {
        writeApiLog(`[DB MIGRATION] ${migrationOutput.trim()}`);
      }
    } catch (error) {
      const detail = [error?.message, error?.stdout, error?.stderr].filter(Boolean).join('\n').slice(0, 6000);
      const safeDetail = detail
        .replace(/(postgres(?:ql)?:\/\/)[^\s]+/gi, '$1[REDACTED]')
        .replace(/(password|passwd|secret|token)\s*[:=]\s*[^\s,;]+/gi, '$1=[REDACTED]');
      writeApiLog(\`[DB MIGRATION FAILED] \${safeDetail}\`);
      throw new Error('تعذر إكمال تحديثات قاعدة البيانات المحلية 038-045. لم يتم تشغيل API لتجنب أخطاء المزامنة.\\n' + safeDetail, { cause: error });
    }

    // Migrations must run even when an API process is already listening on the
    // local port; otherwise a healthy-but-stale API bypasses the schema upgrade.
    if (await checkLocalApi()) {
      writeApiLog('Existing local API is healthy; database forward migrations completed before reusing it.');
      return;
    }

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

function isTrustedBazaarUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (isDev) {
      return parsed.protocol === 'http:' &&
        (parsed.origin === 'http://127.0.0.1:5173' || parsed.origin === 'http://localhost:5173');
    }
    if (parsed.protocol !== 'file:' || parsed.host) return false;

    // Resolve both paths through the filesystem so encoded paths and symlinks
    // cannot make an external HTML file appear to be the packaged app entry.
    const expectedFile = path.resolve(__dirname, '..', 'dist', 'index.html');
    const candidateFile = path.resolve(fileURLToPath(parsed));
    if (!fs.existsSync(expectedFile) || !fs.existsSync(candidateFile)) return false;
    const expectedPath = fs.realpathSync.native(expectedFile);
    const actualPath = fs.realpathSync.native(candidateFile);

    return process.platform === 'win32'
      ? actualPath.toLowerCase() === expectedPath.toLowerCase()
      : actualPath === expectedPath;
  } catch {
    return false;
  }
}

function openExternalUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      void shell.openExternal(parsed.href).catch(error =>
        console.error('[desktop] Could not open external URL:', error?.message || error)
      );
    }
  } catch {}
}

function installWindowSecurityPolicy(contents) {
  contents.on('did-create-window', (childWindow, details = {}) => {
    if (!isTrustedIpcSource(details.url, true)) {
      childWindow.close();
      return;
    }
    posWindows.add(childWindow);
    childWindow.once('closed', () => posWindows.delete(childWindow));
  });
  contents.on('will-navigate', (event, detailsOrUrl) => {
    const url = typeof detailsOrUrl === 'string' ? detailsOrUrl : detailsOrUrl?.url;
    if (isTrustedBazaarUrl(url)) return;
    event.preventDefault();
    openExternalUrl(url);
  });
  contents.on('will-redirect', (event, detailsOrUrl, _isInPlace, legacyIsMainFrame) => {
    const url = typeof detailsOrUrl === 'string' ? detailsOrUrl : detailsOrUrl?.url;
    const isMainFrame = typeof detailsOrUrl === 'object' && detailsOrUrl !== null
      ? detailsOrUrl.isMainFrame
      : legacyIsMainFrame;
    if (isMainFrame === false || isTrustedBazaarUrl(url)) return;
    event.preventDefault();
    openExternalUrl(url);
  });
  contents.setWindowOpenHandler(({ url }) => {
    let parsed;
    try { parsed = new URL(url); } catch { return { action: 'deny' }; }
    const isPosWindow = isTrustedBazaarUrl(url) && parsed.searchParams.get('pos') === '1';
    if (isPosWindow) {
      return {
        action: 'allow',
        outlivesOpener: false,
        overrideBrowserWindowOptions: {
          width: 1400,
          height: 850,
          minWidth: 900,
          minHeight: 600,
          title: 'نقطة البيع — PayZina',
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
    openExternalUrl(url);
    return { action: 'deny' };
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
  win.webContents.on('render-process-gone', (_event, details = {}) => {
    reportDesktopError('renderer_process_gone', new Error(
      'Renderer process exited: ' + String(details.reason || 'unknown') +
      ' (exitCode ' + String(details.exitCode ?? 'unknown') + ')'
    ));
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
          message: 'لم يتم إغلاق Bazaar لأن النسخة الاحتياطية لم تكتمل.',
          detail: String(error?.message || error),
          buttons: ['إعادة المحاولة', 'الخروج دون نسخة احتياطية', 'إلغاء'],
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
  if (isDev) win.loadURL('http://127.0.0.1:5173');
  else win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
}

ipcMain.handle('desktop:set-auth-token', async (event, token) => {
  try {
    if (!isTrustedAuthIpc(event)) {
      console.error('[desktop-auth] Rejected IPC sender:', event.senderFrame?.url);
      return false;
    }

    const nextToken = typeof token === 'string'
      ? token.trim().slice(0, 8192)
      : '';

    persistEncryptedAuthToken(nextToken);
    authToken = nextToken;

    console.log('[desktop-auth] Token saved:', !!authToken);
    return true;
  } catch (error) {
    authToken = '';
    console.error('[desktop-auth] Token save failed:', error?.stack || error);
    return false;
  }
});
ipcMain.handle('desktop:update-check', async (event) => {
  if (!isTrustedMainIpc(event)) return { ok: false, error: 'Untrusted renderer' };
  return checkForUpdates({ silent: false, token: authToken });
});
ipcMain.handle('desktop:update-versions', async (event) => {
  if (!isTrustedMainIpc(event)) return [];
  return listPreviousVersions();
});
ipcMain.handle('desktop:rollback-version', async (event, version) => {
  if (!isTrustedMainIpc(event)) return { ok: false, error: 'Untrusted renderer' };
  if (typeof version !== 'string' || version.length > 100 || !/^[A-Za-z0-9._-]+$/.test(version)) {
    return { ok: false, error: 'Invalid version identifier' };
  }
  return rollbackVersion(version, authToken);
});

ipcMain.on('desktop:cash-updated', (event) => {
  if (!isTrustedRendererIpc(event)) return;
  for (const win of BrowserWindow.getAllWindows()) if (!win.isDestroyed()) win.webContents.send('desktop:cash-updated');
});
ipcMain.on('desktop:inventory-updated', (event) => {
  if (!isTrustedRendererIpc(event)) return;
  for (const win of BrowserWindow.getAllWindows()) if (!win.isDestroyed()) win.webContents.send('desktop:inventory-updated');
});
ipcMain.on('desktop:reports-updated', (event) => {
  if (!isTrustedRendererIpc(event)) return;
  for (const win of BrowserWindow.getAllWindows()) if (!win.isDestroyed()) win.webContents.send('desktop:reports-updated');
});
ipcMain.on('desktop:data-changed', (_event, payload = {}) => {
  if (!isTrustedRendererIpc(_event)) return;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return;
  const allowedDomains = new Set(['sales', 'products', 'customers', 'expenses', 'suppliers', 'cash', 'settings', 'returns', 'inventory']);
  const domains = Array.isArray(payload.domains)
    ? [...new Set(payload.domains.slice(0, 20).filter(value => typeof value === 'string' && allowedDomains.has(value)))]
    : [];
  if (!domains.length) return;
  const requestedAt = Number(payload.meta?.at);
  const message = {
    domains,
    at: Number.isFinite(requestedAt) && requestedAt > 0 ? requestedAt : Date.now(),
    source: typeof payload.meta?.source === 'string' ? payload.meta.source.slice(0, 40) : 'ui'
  };
  // The originating renderer already received the local CustomEvent; echoing
  // IPC back to it causes a duplicate refresh. Notify only other windows.
  for (const win of BrowserWindow.getAllWindows()) if (!win.isDestroyed() && win.webContents !== _event.sender) win.webContents.send('desktop:data-changed', message);
});
ipcMain.on('desktop:confirm-app-close', (event) => {
  if (!isTrustedMainIpc(event)) return;
  appCloseApproved = true;
  for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.close();
  app.quit();
});
ipcMain.handle('desktop:focus-window', (event) => {
  if (!isTrustedRendererIpc(event)) return false;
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
ipcMain.handle('desktop:get-info', (event) => {
  if (!isTrustedRendererIpc(event)) return null;
  return { platform: process.platform, arch: process.arch, version: app.getVersion(), isPackaged: app.isPackaged, deviceName: os.hostname(), osVersion: os.release() };
});
ipcMain.on('desktop:network-online', (event) => {
  if (!isTrustedRendererIpc(event)) return;
  void flushDesktopErrorQueue();
});
ipcMain.handle('desktop:report-error', (event, report = {}) => {
  if (!isTrustedAuthIpc(event)) return { ok: false, error: 'Untrusted renderer' };
  reportDesktopError(
    String(report.type || 'renderer_error').slice(0, 60),
    new Error(sanitizeDiagnosticText(report.message || 'Renderer diagnostic error', 1800)),
    {
      section: report.section,
      operation: report.operation,
      status: report.status,
      severity: report.severity,
      screen: report.screen,
      breadcrumbs: report.breadcrumbs
    }
  );
  return { ok: true, queued: true };
});
const posLayoutFile = () => path.join(app.getPath('userData'), 'pos-layout.json');
ipcMain.handle('desktop:pos-layout-load', async (event) => {
  if (!isTrustedAuthIpc(event)) return {};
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
  if (!isTrustedAuthIpc(_event)) return false;
  if (!layout || typeof layout !== 'object' || Array.isArray(layout) || Object.keys(layout).length > 20) return false;
  const safe = Object.fromEntries(Object.entries(layout).filter(([key, point]) =>
    ['posSearchSection', 'posCartSection', 'posFavoritesSection', 'posSideActions', 'posSaleDetails', 'posPriceBar', 'posCartTabs'].includes(key) &&
    point && Number.isFinite(Number(point.x)) && Number.isFinite(Number(point.y))
  ).map(([key, point]) => [key, { x: Math.max(-1200, Math.min(1200, Number(point.x))), y: Math.max(-900, Math.min(900, Number(point.y))) }]));
  await fs.promises.mkdir(app.getPath('userData'), { recursive: true });
  await fs.promises.writeFile(posLayoutFile(), JSON.stringify(safe, null, 2), 'utf8');
  return true;
});

ipcMain.handle('desktop:printers', async (event) => {
  if (!isTrustedRendererIpc(event)) return [];
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win) return [];
  try {
    const printers = await win.webContents.getPrintersAsync();
    return printers.map((printer) => ({ name: printer.name, displayName: printer.displayName, description: printer.description || '', status: printer.status, isDefault: Boolean(printer.isDefault), options: printer.options || {} }));
  } catch (error) {
    reportDesktopError('printer_discovery_failed', error, { section: 'printing', operation: 'list_printers', severity: 'warning' });
    throw error;
  }
});

ipcMain.handle('desktop:print-thermal-html', async (event, payload = {}) => {
  if (!isTrustedRendererIpc(event)) return { ok: false, error: 'Untrusted renderer' };
  if (!payload || typeof payload !== 'object' || typeof payload.html !== 'string' || !payload.html.trim() || payload.html.length > 5_000_000) return { ok: false, error: 'محتوى الفاتورة غير صالح.' };
  if (payload.copies !== undefined && (!Number.isInteger(Number(payload.copies)) || Number(payload.copies) < 1 || Number(payload.copies) > 20)) return { ok: false, error: 'عدد النسخ غير صالح.' };
  if (payload.printWidthDots !== undefined && ![384, 576, 640, 832].includes(Number(payload.printWidthDots))) return { ok: false, error: 'عرض الطباعة غير صالح.' };
  if (typeof payload.deviceName !== 'string' || !payload.deviceName.trim() || payload.deviceName.length > 256) return { ok: false, error: 'اسم الطابعة غير صالح.' };
  if (process.platform !== 'win32') return { ok: false, error: 'الطباعة الحرارية المباشرة متاحة على Windows فقط.' };
  const printerName = typeof payload.deviceName === 'string' ? payload.deviceName.trim() : '';
  if (!printerName || printerName === '__AUTO__') return { ok: false, error: 'اختر طابعة محددة قبل اختبار الطباعة المباشرة.' };
  try {
    const result = await queueThermalPrint({
      html: payload.html,
      deviceName: printerName,
      copies: payload.copies,
      printWidthDots: payload.printWidthDots || 576
    });
    return result;
  } catch (error) {
    reportDesktopError('print_thermal_failed', error, { section: 'printing', operation: 'thermal', severity: 'high' });
    console.error('[thermal-print] error:', error?.stack || error);
    return { ok: false, error: error?.message || 'تعذرت الطباعة الحرارية المباشرة.' };
  }
});

ipcMain.handle('desktop:print-html', async (event, payload = {}) => {
  if (!isTrustedRendererIpc(event)) return { ok: false, error: 'Untrusted renderer' };
  if (!payload || typeof payload !== 'object' || typeof payload.html !== 'string' || !payload.html.trim() || payload.html.length > 10_000_000) return { ok: false, error: 'محتوى الطباعة غير صالح.' };
  if (payload.copies !== undefined && (!Number.isInteger(Number(payload.copies)) || Number(payload.copies) < 1 || Number(payload.copies) > 20)) return { ok: false, error: 'عدد النسخ غير صالح.' };
  const sourceWindow = BrowserWindow.fromWebContents(event.sender);
  if (!sourceWindow) return { ok: false, error: 'نافذة البرنامج غير متاحة.' };
  const requestedDevice = typeof payload.deviceName === 'string' ? payload.deviceName.trim() : '';
  if (process.platform !== 'win32') return { ok: false, error: 'مسار الطباعة الحالي مخصص لنظام Windows.' };
  let printWindow;
  try {
    const printers = await sourceWindow.webContents.getPrintersAsync();
    if (!Array.isArray(printers) || !printers.length) return { ok: false, error: 'لم يتم العثور على أي طابعة مثبتة في Windows.' };
    const printer = requestedDevice && requestedDevice !== '__AUTO__' ? printers.find((item) => item.name === requestedDevice) : (printers.find((item) => item.isDefault) || printers[0]);
    if (!printer) return { ok: false, error: requestedDevice ? `الطابعة المحددة غير موجودة في Windows: ${requestedDevice}` : 'تعذر اختيار طابعة تلقائيًا.' };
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
      const failed = (_event, errorCode, errorDescription) => { printWindow.webContents.removeListener('did-finish-load', done); reject(new Error(`فشل تحميل محتوى الطباعة: ${errorDescription || errorCode}`)); };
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
      const timer = setTimeout(() => { if (settled) return; settled = true; reject(new Error('انتهت مهلة الطباعة الصامتة في Electron.')); }, 15000);
      printWindow.webContents.print({ silent: true, printBackground: true, deviceName: printer.name, copies, margins: { marginType: 'none' }, pageSize }, (success, failureReason) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (success) resolve({ success: true });
        else reject(new Error(failureReason || 'رفض Electron عملية الطباعة.'));
      });
    });
    return { ok: true, printer: printer.name, ...result };
  } catch (error) {
    reportDesktopError('print_document_failed', error, { section: 'printing', operation: 'document', severity: 'high' });
    return { ok: false, error: error?.message || 'تعذر تنفيذ الطباعة.' };
  } finally {
    if (printWindow && !printWindow.isDestroyed()) printWindow.close();
  }
});

ipcMain.handle('desktop:save-pdf', async (event, payload = {}) => {
  if (!isTrustedMainIpc(event)) return { ok: false, error: 'Untrusted renderer' };
  if (!payload || typeof payload !== 'object' || typeof payload.html !== 'string' || !payload.html.trim() || payload.html.length > 10_000_000) {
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
    reportDesktopError('print_pdf_failed', error, { section: 'printing', operation: 'pdf', severity: 'high' });
    console.error('[stocktake-pdf] error:', error?.stack || error);
    return { ok: false, error: error?.message || 'تعذر إنشاء ملف PDF.' };
  } finally {
    if (pdfWindow && !pdfWindow.isDestroyed()) pdfWindow.close();
  }
});

ipcMain.handle('desktop:open-path', async (_event, target) => {
  if (!isTrustedMainIpc(_event)) return false;
  if (typeof target !== 'string' || !target.trim() || target.length > 2048 || /^(?:\\\\|\/\/)/.test(target)) return false;
  try {
    const resolved = await fs.promises.realpath(target);
    const roots = [app.getPath('userData'), app.getPath('documents'), app.getPath('downloads')];
    let allowed = false;
    for (const root of roots) {
      try {
        const realRoot = await fs.promises.realpath(root);
        const relative = path.relative(realRoot, resolved);
        if (relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative))) {
          allowed = true;
          break;
        }
      } catch {}
    }
    if (!allowed) return false;
    const stat = await fs.promises.stat(resolved);
    if (!stat.isFile() && !stat.isDirectory()) return false;
    const error = await shell.openPath(resolved);
    return error ? false : true;
  } catch { return false; }
});

app.on('web-contents-created', (_event, contents) => {
  installWindowSecurityPolicy(contents);
});

app.whenReady().then(async () => {
  authToken = loadEncryptedAuthToken();
  ensureProductionEnv();
  configureWindowsStartup();
  installProductionCSP();
  createWindow();
  void flushDesktopErrorQueue();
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
