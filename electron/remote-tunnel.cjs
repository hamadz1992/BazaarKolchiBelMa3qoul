const cp = require('node:child_process');
const https = require('node:https');
const { loadGitHubCredential } = require('./github-credential.cjs');
const fs = require('node:fs');
const path = require('node:path');

function log(message) { console.log(`[remote] ${message}`); }
function checkPublicApi(publicUrl) {
  return new Promise((resolve) => {
    let settled = false;

    const finish = (ok) => {
      if (settled) return;
      settled = true;
      resolve(ok);
    };

    try {
      const url = new URL('/api/health', publicUrl);

      const req = https.get(url, {
        timeout: 8000,
        headers: {
          'Cache-Control': 'no-cache'
        }
      }, (res) => {
        res.resume();
        finish(res.statusCode === 200);
      });

      req.on('error', () => finish(false));
      req.on('timeout', () => {
        req.destroy();
        finish(false);
      });
    } catch {
      finish(false);
    }
  });
}

async function waitForPublicApi(publicUrl, {
  attempts = 12,
  intervalMs = 5000
} = {}) {
  for (let i = 0; i < attempts; i++) {
    if (await checkPublicApi(publicUrl)) {
      return true;
    }

    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }

  return false;
}


const DATA_DIR = path.join(process.env.ProgramData || 'C:\\ProgramData', 'BazaarKolchiBelMa3qoul');
const CONFIG_FILE = path.join(DATA_DIR, 'cloudflared-config.yml');
const INFO_FILE = path.join(DATA_DIR, 'remote.json');
const QUICK_URL_RE = /https:\/\/[-a-z0-9]+\.trycloudflare\.com/i;

// `api.trycloudflare.com` is Cloudflare's API endpoint, not a Quick Tunnel
// hostname. Never publish it as the desktop rendezvous URL. Real Quick Tunnel
// hostnames currently contain a generated hyphenated name.
function isValidQuickTunnelUrl(value) {
  try {
    const parsed = new URL(String(value).trim());
    const hostname = parsed.hostname.toLowerCase();
    return parsed.protocol === 'https:'
      && hostname.endsWith('.trycloudflare.com')
      && hostname !== 'api.trycloudflare.com'
      && hostname.slice(0, -'.trycloudflare.com'.length).includes('-');
  } catch {
    return false;
  }
}

function ensureDataDir() { fs.mkdirSync(DATA_DIR, { recursive: true }); }

const GITHUB_REPOSITORY = String(process.env.BAZAAR_GITHUB_REPOSITORY || 'hamadz1992/BazaarKolchiBelMa3qoul').trim();
const GITHUB_REMOTE_PATH = String(process.env.BAZAAR_GITHUB_REMOTE_PATH || 'remote.json').trim();

async function updateGitHubRendezvous(publicUrl) {
  const GITHUB_TOKEN = String(process.env.BAZAAR_GITHUB_TOKEN || loadGitHubCredential() || '').trim();
  if (!GITHUB_TOKEN) {
    log('لم يتم ضبط BAZAAR_GITHUB_TOKEN؛ سيتم حفظ remote.json محليًا فقط.');
    return false;
  }
  try {
    const apiUrl = `https://api.github.com/repos/${GITHUB_REPOSITORY}/contents/${GITHUB_REMOTE_PATH}`;
    const headers = {
      'Accept': 'application/vnd.github+json',
      'Authorization': `Bearer ${GITHUB_TOKEN}`,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'BazaarKolchiBelMa3qoul-Desktop'
    };
    let sha = '';
    const get = await fetch(apiUrl, { headers, cache: 'no-store' });
    if (get.ok) {
      const current = await get.json();
      sha = String(current?.sha || '');
    } else if (get.status !== 404) {
      throw new Error(`GitHub GET ${get.status}`);
    }
    const body = JSON.stringify({
      url: String(publicUrl).replace(/\/$/, ''),
      updatedAt: new Date().toISOString()
    }, null, 2) + '\n';
    const putBody = {
      message: 'Update cloud rendezvous URL',
      content: Buffer.from(body, 'utf8').toString('base64'),
      branch: 'main'
    };
    if (sha) putBody.sha = sha;
    const put = await fetch(apiUrl, {
      method: 'PUT', headers,
      body: JSON.stringify(putBody)
    });
    if (!put.ok) {
      const text = await put.text().catch(() => '');
      throw new Error(`GitHub PUT ${put.status}${text ? `: ${text.slice(0, 300)}` : ''}`);
    }
    log('تم تحديث remote.json على GitHub تلقائيًا.');
    return true;
  } catch (err) {
    log(`تعذر تحديث GitHub remote.json: ${err?.message || err}`);
    return false;
  }
}

function findCloudflared() {
  const candidates = [
    process.env.CLOUDFLARED_PATH,
    path.join(process.cwd(), 'tools', 'cloudflared.exe'),
    path.join(process.cwd(), 'runtime', 'cloudflared', 'cloudflared.exe'),
    path.join(DATA_DIR, 'cloudflared.exe'),
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'cloudflared', 'cloudflared.exe')
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  // Only return a PATH command when Windows can actually resolve it.
  // Otherwise the caller can bootstrap the official binary automatically.
  try {
    const result = cp.spawnSync(process.platform === 'win32' ? 'where.exe' : 'which', ['cloudflared'], {
      encoding: 'utf8', windowsHide: true
    });
    if (result.status === 0) {
      const resolved = String(result.stdout || '').split(/\r?\n/).map(s => s.trim()).find(Boolean);
      if (resolved && fs.existsSync(resolved)) return resolved;
    }
  } catch {}
  return null;
}
function readRemoteInfo() {
  try {
    if (!fs.existsSync(INFO_FILE)) return null;
    const data = JSON.parse(fs.readFileSync(INFO_FILE, 'utf8'));
    if (!data || typeof data !== 'object' || !/^https:\/\//i.test(String(data.publicUrl || ''))) return null;
    return data;
  } catch { return null; }
}

function saveRemoteInfo(publicUrl, extra = {}) {
  ensureDataDir();
  const data = { mode: 'quick-tunnel', publicUrl: String(publicUrl).replace(/\/$/, ''), configuredAt: new Date().toISOString(), sessionScoped: true, ...extra };
  fs.writeFileSync(INFO_FILE, JSON.stringify(data, null, 2), 'utf8');
  return data;
}

function startQuickTunnel({ onUrl } = {}) {
  ensureDataDir();
  const bin = findCloudflared();
  const tunnelArgs = ['tunnel', '--no-autoupdate', '--protocol', 'http2', '--url', 'http://127.0.0.1:8787'];
  let child;
  if (!bin) {
    // Packaged Electron apps do not necessarily have the project cwd, and
    // resources may live under app.asar/app.asar.unpacked. Prefer an
    // existing bundled/bootstrap script, but keep a self-contained fallback
    // so the installed desktop build can bootstrap cloudflared even when the
    // PowerShell helper was not copied as an extra resource.
    const scriptCandidates = [
      path.join(process.cwd(), 'scripts', 'setup-quick-tunnel.ps1'),
      process.resourcesPath ? path.join(process.resourcesPath, 'setup-quick-tunnel.ps1') : null,
      process.resourcesPath ? path.join(process.resourcesPath, 'scripts', 'setup-quick-tunnel.ps1') : null,
      process.resourcesPath ? path.join(process.resourcesPath, 'app.asar.unpacked', 'scripts', 'setup-quick-tunnel.ps1') : null,
      path.join(__dirname, '..', 'scripts', 'setup-quick-tunnel.ps1'),
      path.join(__dirname, 'scripts', 'setup-quick-tunnel.ps1')
    ].filter(Boolean);
    const script = scriptCandidates.find(candidate => fs.existsSync(candidate));
    if (script) {
      log(`cloudflared غير موجود؛ سيتم استخدام أداة التثبيت: ${script}`);
      child = cp.spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, ...tunnelArgs], {
        cwd: DATA_DIR, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, shell: false, env: { ...process.env }
      });
    } else {
      // Final packaged-app fallback: download the official Windows x64
      // cloudflared binary directly into ProgramData, then run the tunnel.
      // This removes the dependency on process.cwd() or an extraResources
      // PowerShell file in the installed application.
      const target = path.join(DATA_DIR, 'cloudflared.exe');
      const bootstrap = [
        "$ErrorActionPreference = 'Stop'",
        `$target = '${target.replace(/'/g, "''")}'`,
        "$uri = 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe'",
        'if (!(Test-Path -LiteralPath $target)) {',
        "  Write-Output 'Downloading official cloudflared binary...'",
        '  Invoke-WebRequest -UseBasicParsing -Uri $uri -OutFile $target',
        '}',
        `& $target ${tunnelArgs.map(arg => `'${String(arg).replace(/'/g, "''")}'`).join(' ')}`
      ].join('; ');
      log('cloudflared غير موجود؛ سيتم تنزيل النسخة الرسمية مباشرة للنسخة المثبتة ثم تشغيلها.');
      child = cp.spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', bootstrap], {
        cwd: DATA_DIR, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, shell: false, env: { ...process.env }
      });
    }
  } else {
    log('تشغيل Cloudflare Quick Tunnel؛ لا يحتاج نطاقًا أو حساب Cloudflare.');
    child = cp.spawn(bin, tunnelArgs, {
      cwd: DATA_DIR, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, shell: false, env: { ...process.env }
    });
  }
  let found = false;
  let startupTimer = null;

  const stopChildTree = () => {
    if (!child || child.killed) return;
    try {
      if (process.platform === 'win32' && child.pid) {
        cp.spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
          stdio: 'ignore', windowsHide: true
        });
      } else {
        child.kill('SIGTERM');
      }
    } catch {}
  };

  // If Cloudflare stays alive without announcing a hostname, do not leave
  // the desktop app stuck on an old/dead rendezvous URL. Let the outer retry
  // controller launch a fresh Quick Tunnel.
  startupTimer = setTimeout(() => {
    if (found) return;
    log('لم يتم الحصول على عنوان Quick Tunnel خلال 25 ثانية؛ سيتم إعادة المحاولة.');
    stopChildTree();
  }, 25000);

  const handle = chunk => {
  const output = String(chunk);

  for (const line of output.split(/\r?\n/)) {
    const match = line.match(QUICK_URL_RE);
    const candidateUrl = match?.[0] || '';

    if (candidateUrl && !isValidQuickTunnelUrl(candidateUrl)) {
      log(`تم تجاهل عنوان Cloudflare غير صالح كرابط Quick Tunnel: ${candidateUrl}`);
    }

    if (match && !found && isValidQuickTunnelUrl(candidateUrl)) {
      found = true;

      if (startupTimer) {
        clearTimeout(startupTimer);
        startupTimer = null;
      }

      const publicUrl = new URL(candidateUrl).origin;

      log(`تم العثور على رابط Quick Tunnel: ${publicUrl}`);
      log('جارٍ التحقق من إمكانية الوصول إلى API عبر الرابط العام...');

      void (async () => {
        const healthy = await waitForPublicApi(publicUrl);

        if (child.exitCode !== null || child.signalCode !== null) {
          return;
        }

        if (!healthy) {
          log('الرابط العام لم يصل إلى API خلال 30 ثانية؛ سيتم إنشاء نفق جديد.');
          stopChildTree();
          return;
        }

        saveRemoteInfo(publicUrl);
        void updateGitHubRendezvous(publicUrl);

        log(`Remote API: ${publicUrl}/api`);
        log(`عنوان الاتصال البعيد جاهز: ${publicUrl}`);

        if (typeof onUrl === 'function') {
          onUrl(publicUrl);
        }
      })();
    }

    if (line.trim()) log(line.trim());
  }
};

  child.stdout?.on('data', handle);
  child.stderr?.on('data', handle);
  child.on('error', err => {
    if (startupTimer) {
      clearTimeout(startupTimer);
      startupTimer = null;
    }
    log(`Tunnel error: ${err.message}`);
  });
  child.on('exit', (code, signal) => {
    if (startupTimer) {
      clearTimeout(startupTimer);
      startupTimer = null;
    }
    if (!found) log('لم يتم الحصول على عنوان Quick Tunnel.');
    if (code !== 0 && code !== null) log(`Tunnel stopped (code ${code}${signal ? `, ${signal}` : ''}).`);
  });
  return child;
}

function startManagedTunnel() {
  const bin = findCloudflared();
  if (!bin || !fs.existsSync(CONFIG_FILE)) return startQuickTunnel();
  const info = readRemoteInfo();
  if (info?.publicUrl) log(`Remote API: ${info.publicUrl}/api`);
  const child = cp.spawn(bin, ['tunnel', '--no-autoupdate', '--config', CONFIG_FILE, 'run'], {
    cwd: DATA_DIR, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, shell: false, env: { ...process.env }
  });
  child.stdout?.on('data', chunk => log(String(chunk).trimEnd()));
  child.stderr?.on('data', chunk => log(String(chunk).trimEnd()));
  child.on('error', err => log(`Tunnel error: ${err.message}`));
  child.on('exit', (code, signal) => { if (code !== 0 && code !== null) log(`Tunnel stopped (code ${code}${signal ? `, ${signal}` : ''}).`); });
  log('Cloudflare Named Tunnel بدأ.');
  return child;
}

function startTunnel({ token, publicUrl } = {}) {
  const tunnelToken = String(token || process.env.CLOUDFLARE_TUNNEL_TOKEN || '').trim();
  const url = String(publicUrl || process.env.PUBLIC_BASE_URL || '').trim().replace(/\/$/, '');

  if (tunnelToken) {
    const bin = findCloudflared();
    if (!bin) {
      log('cloudflared غير موجود.');
      return null;
    }
    if (url) log(`Remote API: ${url}/api`);
    return cp.spawn(bin, ['tunnel', '--no-autoupdate', 'run', '--token', tunnelToken], {
      cwd: process.cwd(),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      shell: false,
      env: { ...process.env }
    });
  }

  const retryBaseDelayMs = 15000;
const retryMaxDelayMs = 300000;
  const healthIntervalMs = 30000;
  const maxHealthFailures = 3;

  let stopped = false;
  let activeChild = null;
  let attempts = 0;
  let retryTimer = null;
  let healthTimer = null;
  let healthCheckRunning = false;
  let consecutiveFailures = 0;
  let currentPublicUrl = null;

  const clearHealthMonitor = () => {
    if (healthTimer) {
      clearInterval(healthTimer);
      healthTimer = null;
    }
    healthCheckRunning = false;
    consecutiveFailures = 0;
    currentPublicUrl = null;
  };

  const stopChild = (child) => {
  if (!child || child.exitCode !== null || child.signalCode !== null) {
    return;
  }

  try {
    if (process.platform === 'win32' && child.pid) {
      cp.spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true
      });
    } else {
      child.kill('SIGTERM');
    }
  } catch (err) {
    log(`تعذر إيقاف Tunnel: ${err.message}`);
  }
};

   const retry = () => {
    if (stopped) return;

    if (retryTimer) {
      clearTimeout(retryTimer);
    }

    const delay = Math.min(
      retryBaseDelayMs * (2 ** Math.max(0, attempts - 1)),
      retryMaxDelayMs
    );

    log(`إعادة المحاولة بعد ${Math.round(delay / 1000)} ثانية.`);

    retryTimer = setTimeout(() => {
      retryTimer = null;
      launch();
    }, delay);
  };

  const startHealthMonitor = (child, publicUrl) => {
    if (stopped || child !== activeChild) return;

    clearHealthMonitor();
    currentPublicUrl = publicUrl;

    log('بدأت مراقبة صحة الاتصال عبر رابط Cloudflare.');

    healthTimer = setInterval(async () => {
      if (
        stopped ||
        child !== activeChild ||
        healthCheckRunning ||
        !currentPublicUrl
      ) {
        return;
      }

      healthCheckRunning = true;

      try {
        const healthy = await checkPublicApi(currentPublicUrl);

        if (stopped || child !== activeChild) return;

        if (healthy) {
          if (consecutiveFailures > 0) {
            log('عاد الاتصال عبر Cloudflare إلى العمل.');
          }
          consecutiveFailures = 0;
        } else {
          consecutiveFailures += 1;
          log(`فشل فحص الاتصال العام (${consecutiveFailures}/${maxHealthFailures}).`);

          if (consecutiveFailures >= maxHealthFailures) {
            log('تعطل الاتصال العام؛ سيتم إعادة إنشاء Quick Tunnel تلقائيًا.');
            stopChild(child);
          }
        }
      } catch (err) {
        log(`خطأ أثناء فحص الاتصال العام: ${err.message}`);
      } finally {
        healthCheckRunning = false;
      }
    }, healthIntervalMs);
  };

  const launch = () => {
    if (stopped) return;

    attempts += 1;
    log(`محاولة تشغيل Cloudflare Quick Tunnel ${attempts}...`);

    const child = startQuickTunnel({
      onUrl: (publicUrl) => {
        if (stopped || child !== activeChild) return;
        startHealthMonitor(child, publicUrl);
      }
    });

    if (!child) {
      retry();
      return;
    }

    activeChild = child;

    const handleChildFailure = (reason) => {
  if (child !== activeChild) return;

  activeChild = null;
  clearHealthMonitor();

  if (stopped) return;

  log(`Cloudflare Quick Tunnel توقف (${reason})؛ سيتم إنشاء Tunnel جديد تلقائيًا.`);
  retry();
};

child.once('error', (err) => {
  handleChildFailure(`error: ${err.message}`);
});

child.once('exit', (code, signal) => {
  handleChildFailure(`code ${code ?? 'null'}${signal ? `, ${signal}` : ''}`);
});
  };
  const controller = {
    get pid() {
      return activeChild?.pid || null;
    },

    get killed() {
      return stopped;
    },

    kill() {
      stopped = true;

      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }

      clearHealthMonitor();
      stopChild(activeChild);
    }
  };

  launch();
  return controller;
}

module.exports = { startTunnel, startManagedTunnel, startQuickTunnel, findCloudflared, readRemoteInfo, CONFIG_FILE, INFO_FILE };
