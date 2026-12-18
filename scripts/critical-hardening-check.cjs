const fs = require('node:fs');
const path = require('node:path');
const assert = (condition, message) => { if (!condition) throw new Error(message); };
const root = path.resolve(__dirname, '..');

function filesUnder(dir, predicate = () => true) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  const walk = (p) => {
    for (const entry of fs.readdirSync(p, { withFileTypes: true })) {
      const full = path.join(p, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (predicate(full, entry.name)) out.push(full);
    }
  };
  walk(dir);
  return out;
}

const migrationsDir = path.join(root, 'database', 'migrations');
const migrations = fs.readdirSync(migrationsDir);
assert(!migrations.some((name) => /^011_.*\.sql$/.test(name)), 'Retired migration 011 must not be reused.');
for (const name of [
  '038_sync_outbox.sql',
  '039_multi_device_push_tokens.sql',
  '040_sync_inbox.sql',
  '041_mobile_bootstrap_write_barrier.sql',
  '042_sync_outbox_relay_sequence.sql',
  '043_cloud_store_identity.sql',
  '044_return_settlement_split.sql'
]) {
  assert(migrations.includes(name), `Required forward migration is missing: ${name}`);
}
assert(migrations.includes('012_security_hardening.sql'), 'Migration 012 security hardening is missing.');

const sourceFiles = [
  ...filesUnder(path.join(root, 'src'), (f, n) => /\.(jsx?|html|css)$/.test(n)),
  ...filesUnder(path.join(root, 'server'), (f, n) => /\.mjs$/.test(n)),
  ...filesUnder(path.join(root, 'electron'), (f, n) => /\.cjs$/.test(n)),
];
for (const full of sourceFiles) {
  const text = fs.readFileSync(full, 'utf8');
  assert(!/\.bak$/.test(full), `Backup source file present: ${path.relative(root, full)}`);
  if (/\/(?:PrinterManager\.jsx|pos-ui-fix\.js)$/.test(full.replaceAll('\\', '/'))) {
    assert(!/innerHTML|dangerouslySetInnerHTML/.test(text), `${path.relative(root, full)} still contains unsafe HTML injection APIs.`);
  }
}

const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
const electronVersion = pkg.devDependencies?.electron;
assert(typeof electronVersion === 'string' && /^43\.9\.2$/.test(electronVersion), 'package.json Electron version changed unexpectedly; update the approved baseline and lockfile together.');
assert(lock.packages?.['']?.devDependencies?.electron === electronVersion, 'package-lock root Electron version does not match package.json.');
assert(lock.packages?.['node_modules/electron']?.version === electronVersion, 'package-lock Electron node does not match package.json.');
assert(fs.readFileSync(path.join(root, 'server/auth.mjs'), 'utf8').includes('auth_login_attempts'), 'Login rate limiting is missing.');

const main = fs.readFileSync(path.join(root, 'electron/main.cjs'), 'utf8');
assert(main.includes('function configureWindowsStartup()'), 'Windows startup must be explicitly configurable.');
assert(main.includes("String(process.env.BAZAAR_AUTO_START || '').trim() === '1'"), 'Windows startup must be opt-in.');
assert(!main.includes('registerWindowsStartup();'), 'Legacy unconditional Windows startup registration remains.');
assert(pkg.scripts?.['dist:win']?.includes('--publish never'), 'Local Windows packaging must explicitly disable GitHub publishing.');
const createWindowMatch = main.match(/function createWindow\(\) \{([\s\S]*?)\n\}/);
assert(createWindowMatch, 'Main BrowserWindow factory could not be located.');
const createWindowBody = createWindowMatch[1];
assert(/webPreferences\s*:\s*\{[\s\S]*?sandbox\s*:\s*true/.test(createWindowBody), 'Electron sandbox is not enabled in the main window configuration.');
assert(/webPreferences\s*:\s*\{[\s\S]*?contextIsolation\s*:\s*true/.test(createWindowBody), 'Electron contextIsolation is not enabled in the main window.');
assert(/webPreferences\s*:\s*\{[\s\S]*?nodeIntegration\s*:\s*false/.test(createWindowBody), 'Electron nodeIntegration is not disabled in the main window.');
const posWindowBlocks = [...main.matchAll(/overrideBrowserWindowOptions:\s*\{([\s\S]*?)\n\s*\}/g)].map(m => m[1]);
assert(posWindowBlocks.some(block => /sandbox\s*:\s*true/.test(block)), 'POS child window sandbox is not enabled.');

const serverIndex = fs.readFileSync(path.join(root, 'server/index.mjs'), 'utf8');
assert(!/CORS_ORIGIN\s*\|\|\s*'\*'/.test(serverIndex), 'Wildcard CORS is present.');
assert(serverIndex.includes('CORS_ORIGIN'), 'Explicit CORS allowlist handling is missing.');

const legacyRuntimeNames = [
  'reset-invoices.mjs',
  'import-localstorage.mjs',
  'validate-localstorage.mjs',
];
for (const name of legacyRuntimeNames) {
  assert(!fs.existsSync(path.join(root, 'scripts', name)) && !fs.existsSync(path.join(root, 'server/tools', name)),
    `Unused legacy runtime tool remains: ${name}`);
}
assert(!fs.existsSync(path.join(root, 'database/migrations/002_legacy_import.sql')), 'Legacy import migration remains in production migrations.');

const runtimeText = sourceFiles.map(f => fs.readFileSync(f, 'utf8')).join('\n');
const localStorageViolations = runtimeText
  .split(/\r?\n/)
  .filter(line =>
    /localStorage\./.test(line) &&
    !/bazaar_api_token|TOKEN_KEY|apiToken|setAuthToken|bazaar_current_user|bazaar:cash-updated|bazaar:inventory-updated/.test(line)
  );
assert(localStorageViolations.length === 0, 'Operational localStorage usage remains in runtime sources.');

const cssFiles = filesUnder(path.join(root, 'src'), (f, n) => n.endsWith('.css'));
const importText = [...sourceFiles, path.join(root, 'index.html')]
  .filter(fs.existsSync)
  .map(f => fs.readFileSync(f, 'utf8')).join('\n');
const deadCss = cssFiles.filter(file => {
  const name = path.basename(file);
  return !importText.includes(name) && !['styles.css'].includes(name);
});
assert(deadCss.length === 0, `Unused CSS files remain: ${deadCss.map(f => path.relative(root, f)).join(', ')}`);

const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
assert(readme.includes('PostgreSQL') && readme.includes('npm run test:financial'), 'README.md is not the current project guide.');

console.log('Critical hardening checks: PASS');
