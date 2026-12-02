const cp = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

function log(message) { console.log(`[remote] ${message}`); }

function findCloudflared() {
  const candidates = [
    process.env.CLOUDFLARED_PATH,
    path.join(process.cwd(), 'tools', 'cloudflared.exe'),
    path.join(process.cwd(), 'runtime', 'cloudflared', 'cloudflared.exe'),
    path.join(process.env.ProgramData || 'C:\\ProgramData', 'BazaarKolchiBelMa3qoul', 'cloudflared.exe'),
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'cloudflared', 'cloudflared.exe'),
    'cloudflared'
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (candidate === 'cloudflared' || fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function startTunnel({ token, publicUrl } = {}) {
  const tunnelToken = String(token || process.env.CLOUDFLARE_TUNNEL_TOKEN || '').trim();
  const url = String(publicUrl || process.env.PUBLIC_BASE_URL || '').trim().replace(/\/$/, '');
  if (!tunnelToken) {
    log('Cloudflare Tunnel غير مفعّل: ضع CLOUDFLARE_TUNNEL_TOKEN في .env بعد إنشاء Tunnel دائم.');
    return null;
  }
  const bin = findCloudflared();
  if (!bin) {
    log('cloudflared غير موجود. شغّل scripts/setup-cloudflare-tunnel.ps1 لتثبيته.');
    return null;
  }
  if (!url) {
    log('تم العثور على Token لكن PUBLIC_BASE_URL فارغ. عيّن عنوان HTTPS العام للـTunnel.');
  } else {
    log(`Public API: ${url}`);
  }
  const child = cp.spawn(bin, ['tunnel', '--no-autoupdate', 'run', '--token', tunnelToken], {
    cwd: process.cwd(),
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    shell: false,
    env: { ...process.env }
  });
  child.stdout?.on('data', chunk => log(String(chunk).trimEnd()));
  child.stderr?.on('data', chunk => log(String(chunk).trimEnd()));
  child.on('error', err => log(`Tunnel error: ${err.message}`));
  child.on('exit', (code, signal) => {
    if (code !== 0 && code !== null) log(`Tunnel stopped (code ${code}${signal ? `, ${signal}` : ''}).`);
  });
  log('Cloudflare Tunnel بدأ. الاتصال الخارجي يمر عبر HTTPS إلى الكمبيوتر المحلي.');
  return child;
}

module.exports = { startTunnel, findCloudflared };
