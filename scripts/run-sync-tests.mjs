import { spawn } from 'node:child_process';
import pg from 'pg';
import "dotenv/config";

const { Client } = pg;
const sourceUrl = process.env.DATABASE_URL;
if (!sourceUrl) throw new Error('DATABASE_URL is required to create the sync test database');

const source = new URL(sourceUrl);
const sourceDb = decodeURIComponent(source.pathname.slice(1));
if (!sourceDb) throw new Error('DATABASE_URL must include a database name');
const testDb = `${sourceDb}_test`;

const admin = new URL(sourceUrl);
admin.pathname = '/postgres';
const client = new Client({ connectionString: admin.toString() });
await client.connect();
try {
  const exists = await client.query('SELECT 1 FROM pg_database WHERE datname=$1', [testDb]);
  if (!exists.rowCount) {
    const quoted = '"' + testDb.replaceAll('"', '""') + '"';
    await client.query(`CREATE DATABASE ${quoted}`);
    console.log(`[sync:test] Created ${testDb}`);
  } else {
    console.log(`[sync:test] Using ${testDb}`);
  }
} finally {
  await client.end();
}

const testUrl = new URL(sourceUrl);
testUrl.pathname = '/' + encodeURIComponent(testDb);
// Both the migration process and test process must target the isolated
// *_test database. Leaving DATABASE_URL unchanged would migrate the user's
// development/production database before the tests even start.
const isolatedTestUrl = testUrl.toString();
const env = {
  ...process.env,
  DATABASE_URL: isolatedTestUrl,
  TEST_DATABASE_URL: isolatedTestUrl
};

const migrate = spawn(process.execPath, ['server/migrate.mjs'], { stdio: 'inherit', env });
const migrateCode = await new Promise(resolve => migrate.on('exit', code => resolve(code ?? 1)));
if (migrateCode !== 0) process.exit(migrateCode);

const test = spawn(process.execPath, ['--test', 'tests/sync.integration.test.mjs', 'tests/sync-inbox.integration.test.mjs'], { stdio: 'inherit', env });
const testCode = await new Promise(resolve => test.on('exit', code => resolve(code ?? 1)));
process.exit(testCode);
