import { spawnSync } from 'node:child_process';
import pg from 'pg';
import 'dotenv/config';

const { Client } = pg;
const source = process.env.DATABASE_URL;
if (!source) {
  console.error('[test:financial] DATABASE_URL is required.');
  process.exit(1);
}

const sourceUrl = new URL(source);
const sourceDb = decodeURIComponent(sourceUrl.pathname.replace(/^\//, ''));
const testDb = process.env.TEST_DATABASE_NAME || `${sourceDb}_financial_test`;

if (!testDb.toLowerCase().endsWith('_test')) {
  console.error('[test:financial] Refusing a test database name that does not end with _test.');
  process.exit(1);
}

function quoteIdentifier(value) {
  return '"' + value.replaceAll('"', '""') + '"';
}

const adminUrl = new URL(sourceUrl);
adminUrl.pathname = '/postgres';

const testUrl = new URL(sourceUrl);
testUrl.pathname = '/' + encodeURIComponent(testDb);

const admin = new Client({ connectionString: adminUrl.toString() });
try {
  await admin.connect();
  const exists = await admin.query('SELECT 1 FROM pg_database WHERE datname=$1', [testDb]);
  if (!exists.rowCount) {
    console.log(`[test:financial] Creating isolated database ${testDb}...`);
    await admin.query(`CREATE DATABASE ${quoteIdentifier(testDb)}`);
  } else {
    console.log(`[test:financial] Using existing isolated database ${testDb}.`);
  }
} catch (error) {
  console.error('[test:financial] Could not prepare the isolated test database.');
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await admin.end().catch(() => {});
}
if (process.exitCode) process.exit(process.exitCode);

const env = { ...process.env, DATABASE_URL: testUrl.toString(), TEST_DATABASE_URL: testUrl.toString() };

console.log('[test:financial] Applying migrations to the isolated test database...');
let result = spawnSync(process.execPath, ['server/migrate.mjs'], { stdio: 'inherit', env });
if (result.status !== 0) process.exit(result.status ?? 1);

const tests = ['tests/financial.integration.test.mjs'];
try {
  const fs = await import('node:fs');
  if (fs.existsSync('tests/return-guard.test.mjs')) tests.push('tests/return-guard.test.mjs');
} catch {}

console.log('[test:financial] Running financial tests against the isolated _test database...');
result = spawnSync(process.execPath, ['--test', ...tests], { stdio: 'inherit', env });
process.exit(result.status ?? 1);
