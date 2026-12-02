const cp = require('node:child_process');
loadGitHubCredential();
const fs = require('node:fs');
const path = require('node:path');

function log(message) { console.log(`[remote] ${message}`); }

const DATA_DIR = path.join(process.env.ProgramData || 'C:\\ProgramData', 'BazaarKolchiBelMa3qoul');
const CONFIG_FILE = path.join(DATA_DIR, 'cloudflared-config.yml');
const INFO_FILE = path.join(DATA_DIR, 'remote.json');
const QUICK_URL_RE = /https:\/\/[-a-z0-9]+\.trycloudflare\.com/i;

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
    const scriptCandidates = [
      path.join(process.cwd(), 'scripts', 'setup-quick-tunnel.ps1'),
      process.resourcesPath ? path.join(process.resourcesPath, 'setup-quick-tunnel.ps1') : null
    ].filter(Boolean);
    const script = scriptCandidates.find(candidate => fs.existsSync(candidate));
    if (!script) {
      log('cloudflared غير موجود ولم يتم العثور على أداة التثبيت المدمجة.');
      return null;
    }
    log('cloudflared غير موجود؛ سيتم تنزيل النسخة الرسمية تلقائيًا ثم تشغيلها.');
    child = cp.spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, ...tunnelArgs], {
      cwd: DATA_DIR, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, shell: false, env: { ...process.env }
    });
  } else {
    log('تشغيل Cloudflare Quick Tunnel؛ لا يحتاج نطاقًا أو حساب Cloudflare.');
    child = cp.spawn(bin, tunnelArgs, {
      cwd: DATA_DIR, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, shell: false, env: { ...process.env }
    });
  }
  let found = false;
  const handle = chunk => {
    const output = String(chunk);
    for (const line of output.split(/\r?\n/)) {
      const match = line.match(QUICK_URL_RE);
      if (match && !found) {
        found = true;
        const publicUrl = match[0];
        saveRemoteInfo(publicUrl);
        void updateGitHubRendezvous(publicUrl);
        log(`Remote API: ${publicUrl}/api`);
        log(`عنوان الاتصال البعيد: ${publicUrl}`);
        if (typeof onUrl === 'function') onUrl(publicUrl);
      }
      if (line.trim()) log(line.trim());
    }
  };
  child.stdout?.on('data', handle);
  child.stderr?.on('data', handle);
  child.on('error', err => log(`Tunnel error: ${err.message}`));
  child.on('exit', (code, signal) => {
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
    if (!bin) { log('cloudflared غير موجود.'); return null; }
    if (url) log(`Remote API: ${url}/api`);
    return cp.spawn(bin, ['tunnel', '--no-autoupdate', 'run', '--token', tunnelToken], {
      cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, shell: false, env: { ...process.env }
    });
  }

  // Quick Tunnel can occasionally time out while requesting a hostname.
  // Retry automatically so a temporary Cloudflare failure does not stop
  // the desktop app or local Wi-Fi/Hotspot access.
  const maxAttempts = 5;
  const retryDelayMs = 3000;
  let stopped = false;
  let activeChild = null;
  let attempts = 0;
  let retryTimer = null;

  const retry = () => {
    if (stopped || attempts >= maxAttempts) {
      if (!stopped) log('انتهت محاولات Cloudflare؛ الاتصال المحلي يبقى متاحًا.');
      return;
    }
    retryTimer = setTimeout(launch, retryDelayMs);
  };

  const launch = () => {
    if (stopped) return;
    attempts += 1;
    log(`محاولة تشغيل Cloudflare Quick Tunnel ${attempts}/${maxAttempts}...`);

    activeChild = startQuickTunnel();
    if (!activeChild) {
      retry();
      return;
    }

    activeChild.once('exit', (code, signal) => {
      activeChild = null;
      if (stopped) return;
      if (code !== 0 && code !== null) retry();
    });
  };

  const controller = {
    get pid() { return activeChild?.pid || null; },
    get killed() { return stopped; },
    kill() {
      stopped = true;
      if (retryTimer) clearTimeout(retryTimer);
      if (activeChild && !activeChild.killed) {
        try {
          if (process.platform === 'win32' && activeChild.pid) {
            cp.spawnSync('taskkill', ['/pid', String(activeChild.pid), '/T', '/F'], {
              stdio: 'ignore', windowsHide: true
            });
          } else {
            activeChild.kill('SIGTERM');
          }
        } catch {}
      }
    }
  };

  launch();
  return controller;
}

module.exports = { startTunnel, startManagedTunnel, startQuickTunnel, findCloudflared, readRemoteInfo, CONFIG_FILE, INFO_FILE };
