import 'dotenv/config';
import { spawnSync } from 'node:child_process';
import { mkdirSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const databaseUrl = String(process.env.DATABASE_URL || '').trim();
if (!databaseUrl) {
  console.error('DATABASE_URL is missing. Check the local .env file.');
  process.exit(1);
}

const candidates = [
  process.env.PG_DUMP_PATH,
  'C:\\Program Files\\PostgreSQL\\18\\bin\\pg_dump.exe',
  'C:\\Program Files\\PostgreSQL\\17\\bin\\pg_dump.exe',
  'C:\\Program Files\\PostgreSQL\\16\\bin\\pg_dump.exe',
  'pg_dump'
].filter(Boolean);

const output = resolve(process.cwd(), 'backups', 'bazaar_schema_only.sql');
mkdirSync(dirname(output), { recursive: true });

let lastError = null;
let result = null;
let executable = null;
for (const candidate of candidates) {
  const attempt = spawnSync(candidate, [
    '--schema-only',
    '--schema=public',
    '--no-owner',
    '--no-privileges',
    '--file', output,
    databaseUrl
  ], { encoding: 'utf8', windowsHide: true });

  if (!attempt.error && attempt.status === 0) {
    result = attempt;
    executable = candidate;
    break;
  }
  lastError = attempt.error?.message || attempt.stderr || `exit code ${attempt.status}`;
  if (candidate !== 'pg_dump' && attempt.error?.code !== 'ENOENT') break;
}

if (!result) {
  console.error('Could not run pg_dump. Set PG_DUMP_PATH or install PostgreSQL client tools.');
  console.error(String(lastError || 'Unknown pg_dump error').slice(0, 1200));
  process.exit(1);
}

const size = statSync(output).size;
if (size < 1000) {
  console.error('Schema export is unexpectedly small; do not use it.');
  process.exit(1);
}

console.log('Schema-only export completed.');
console.log(`pg_dump: ${executable}`);
console.log(`Output: ${output}`);
console.log(`Size: ${size} bytes`);
console.log('Scope: public schema definitions only; no table rows were exported.');
