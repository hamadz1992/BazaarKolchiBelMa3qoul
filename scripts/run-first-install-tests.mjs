import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import 'dotenv/config';

const { Client } = pg;
const sourceUrl = process.env.DATABASE_URL;
if (!sourceUrl) throw new Error('DATABASE_URL is required for first-install integration tests');

const adminUrl = new URL(sourceUrl);
adminUrl.pathname = '/postgres';
const admin = new Client({ connectionString: adminUrl.toString() });
const suffix = randomBytes(5).toString('hex');
const freshDb = `payzina_first_install_${process.pid}_${suffix}_test`;
const partialDb = `payzina_partial_install_${process.pid}_${suffix}_test`;
const quoteIdentifier = value => '"' + value.replaceAll('"', '""') + '"';

await admin.connect();
try {
  for (const name of [freshDb, partialDb]) {
    await admin.query(`CREATE DATABASE ${quoteIdentifier(name)}`);
  }
} finally {
  await admin.end();
}

const withDatabase = name => {
  const url = new URL(sourceUrl);
  url.pathname = '/' + encodeURIComponent(name);
  return url.toString();
};

let exitCode = 1;
try {
  const env = {
    ...process.env,
    DATABASE_URL: withDatabase(freshDb),
    PARTIAL_TEST_DATABASE_URL: withDatabase(partialDb)
  };
  const child = spawn(process.execPath, ['--test', 'tests/first-install-postgres.integration.test.mjs'], {
    cwd: process.cwd(),
    env,
    stdio: 'inherit',
    windowsHide: true
  });
  exitCode = await new Promise(resolve => {
    child.once('error', error => {
      console.error('[first-install:test] Could not start Node test process:', error);
      resolve(1);
    });
    child.once('exit', code => resolve(code ?? 1));
  });
} finally {
  const cleanup = new Client({ connectionString: adminUrl.toString() });
  await cleanup.connect();
  try {
    for (const name of [freshDb, partialDb]) {
      await cleanup.query(
        'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=$1 AND pid <> pg_backend_pid()',
        [name]
      );
      await cleanup.query(`DROP DATABASE IF EXISTS ${quoteIdentifier(name)}`);
    }
  } finally {
    await cleanup.end();
  }
}
process.exit(exitCode);
