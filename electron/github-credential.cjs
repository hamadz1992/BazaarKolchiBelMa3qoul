const cp = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const APP_DATA = process.env.APPDATA || path.join(process.env.USERPROFILE || process.cwd(), 'AppData', 'Roaming');
const CREDENTIAL_DIR = path.join(APP_DATA, 'BazaarKolchiBelMa3qoul');
const CREDENTIAL_FILE = path.join(CREDENTIAL_DIR, 'github-token.dat');

function readStoredGitHubToken() {
  if (process.platform !== 'win32' || !fs.existsSync(CREDENTIAL_FILE)) return '';
  try {
    // The credential file is a Base64 wrapper around Windows DPAPI
    // (CurrentUser scope). We deliberately do not use ConvertTo-SecureString
    // because Windows PowerShell 5.1 on this machine cannot round-trip it.
    const encoded = fs.readFileSync(CREDENTIAL_FILE, 'utf8').trim();
    if (!encoded) return '';

    const ps = [
      '$ErrorActionPreference = "Stop"',
      'Add-Type -AssemblyName System.Security',
      `$raw = ${JSON.stringify(encoded)}`,
      '$encrypted = [Convert]::FromBase64String($raw)',
      '$plain = [System.Security.Cryptography.ProtectedData]::Unprotect($encrypted, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)',
      '[Text.Encoding]::UTF8.GetString($plain)'
    ].join('; ');

    const result = cp.spawnSync('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', ps
    ], {
      encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']
    });

    if (result.status !== 0) return '';
    return String(result.stdout || '').trim();
  } catch {
    return '';
  }
}

function loadGitHubCredential() {
  const existing = String(process.env.BAZAAR_GITHUB_TOKEN || '').trim();
  if (existing) return existing;
  const stored = readStoredGitHubToken();
  if (stored) process.env.BAZAAR_GITHUB_TOKEN = stored;
  return stored;
}

module.exports = { loadGitHubCredential, CREDENTIAL_FILE };
