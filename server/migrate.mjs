import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import 'dotenv/config';

const { Client } = pg;
const dir = fileURLToPath(new URL('../database/migrations/', import.meta.url));
const files = (await fs.readdir(dir))
  .filter(name => /^\d+_.*\.sql$/.test(name))
  .sort((a, b) => Number(a.split('_', 1)[0]) - Number(b.split('_', 1)[0]));

if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL غير مضبوط.');

const client = new Client({
  connectionString: process.env.DATABASE_URL,
  connectionTimeoutMillis: 10000,
  statement_timeout: 120000,
  query_timeout: 125000
});

await client.connect();
try {
  let appliedRows = [];
  try {
    const result = await client.query('SELECT version FROM schema_migrations ORDER BY version');
    appliedRows = result.rows;
  } catch (error) {
    if (error.code !== '42P01') throw error;
  }

  // These version numbers were used by older, different migrations.
  // Never reuse them; forward replacements live under versions 038+.
  const retiredVersions = new Set(['011', '034', '035', '036', '037']);
  const knownVersions = new Set(files.map(name => name.split('_', 1)[0]));
  const applied = new Set(appliedRows.map(row => String(row.version)));
  const unknown = [...applied].filter(version => !knownVersions.has(version) && !retiredVersions.has(version));
  if (unknown.length) {
    throw new Error(`Database contains migration versions absent from this application: ${unknown.join(', ')}. Refusing to continue.`);
  }

  const pending = files.filter(name => !applied.has(name.split('_', 1)[0]));
  const currentVersion = [...applied].sort((a, b) => Number(b) - Number(a))[0] || null;

  if (process.argv.includes('--plan')) {
    console.log(JSON.stringify({
      currentVersion,
      latestAvailableVersion: files.length ? files.at(-1).split('_', 1)[0] : null,
      appliedCount: applied.size,
      pending: pending.map(name => ({ version: name.split('_', 1)[0], name }))
    }));
  } else {
    if (!applied.size) {
      await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (version VARCHAR(40) PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())');
    }
    for (const name of pending) {
      const version = name.split('_', 1)[0];
      const sql = await fs.readFile(path.join(dir, name), 'utf8');
      console.log(`Applying ${name}...`);
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations(version) VALUES($1)', [version]);
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw new Error(`Migration ${name} failed and its transaction was rolled back: ${error.message}`, { cause: error });
      }
    }
    console.log('PostgreSQL migrations completed successfully.');
  }
} finally {
  await client.end();
}
