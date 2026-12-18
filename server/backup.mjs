import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import pg from 'pg';
import { query } from './db.mjs';
import { fileURLToPath } from 'node:url';

function getBackupDir() {
  const base = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return path.join(base, 'BazaarKolchiBelMa3qoul', 'Backups');
}

async function ensureBackupDir() {
  const dir = getBackupDir();
  await fs.mkdir(dir, { recursive: true });
  return dir;
}

function databaseConfig() {
  const raw = process.env.DATABASE_URL;
  if (!raw) throw new Error('DATABASE_URL غير مضبوط.');
  const u = new URL(raw);
  return {
    host: u.hostname || 'localhost',
    port: u.port || '5432',
    user: decodeURIComponent(u.username || ''),
    password: decodeURIComponent(u.password || ''),
    database: decodeURIComponent((u.pathname || '').replace(/^\//, '')),
  };
}

function candidateBinDirs() {
  const out = [];
  if (process.env.PG_BIN_DIR) out.push(process.env.PG_BIN_DIR);
  if (process.env.PGROOT) out.push(path.join(process.env.PGROOT, 'bin'));
  if (process.platform === 'win32') {
    for (const v of ['18', '17', '16', '15', '14']) {
      out.push(path.join(process.env.ProgramFiles || 'C:\\Program Files', 'PostgreSQL', v, 'bin'));
    }
  }
  out.push('');
  return [...new Set(out)];
}

function findBinary(name) {
  const exe = process.platform === 'win32' ? `${name}.exe` : name;
  for (const dir of candidateBinDirs()) {
    const candidate = dir ? path.join(dir, exe) : exe;
    if (!dir || fsSync.existsSync(candidate)) return candidate;
  }
  throw new Error(`${name} غير موجود. تأكد من تثبيت PostgreSQL 18 أو اضبط PG_BIN_DIR.`);
}

function runBinary(binary, args, envExtra = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, {
      windowsHide: true,
      env: { ...process.env, ...envExtra },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) return resolve({ stdout, stderr });
      reject(new Error((stderr || stdout || `exit code ${code}`).trim()));
    });
  });
}

function timestamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
}

function safeFilename(filename) {
  return typeof filename === 'string' && path.basename(filename) === filename && /^[\w.-]+\.dump$/i.test(filename);
}

export async function getBackupInfo() {
  const directory = await ensureBackupDir();
  const names = (await fs.readdir(directory)).filter((name) => /\.dump$/i.test(name));
  const files = [];
  for (const name of names) {
    try {
      const stat = await fs.stat(path.join(directory, name));
      files.push({ name, size: stat.size, createdAt: stat.birthtime.toISOString(), modifiedAt: stat.mtime.toISOString() });
    } catch {}
  }
  files.sort((a, b) => new Date(b.modifiedAt) - new Date(a.modifiedAt));
  return { directory, files };
}

async function validateBackupFile(file, cfg) {
  const binary = findBinary('pg_restore');
  const stat = await fs.stat(file);
  if (!stat.size) throw new Error('النسخة الاحتياطية فارغة.');
  await runBinary(binary, [
    '--list',
    '--no-owner',
    '--host', cfg.host,
    '--port', cfg.port,
    '--username', cfg.user,
    '--dbname', cfg.database,
    file
  ], { PGPASSWORD: cfg.password });
  return stat;
}

export async function createBackup() {
  const directory = await ensureBackupDir();
  const cfg = databaseConfig();
  const name = `Backup_${timestamp()}_${process.pid}.dump`;
  const file = path.join(directory, name);
  const tempFile = path.join(directory, `.${name}.tmp`);
  const binary = findBinary('pg_dump');
  try {
    await runBinary(binary, [
      '--format=custom',
      '--no-owner',
      '--file', tempFile,
      '--host', cfg.host,
      '--port', cfg.port,
      '--username', cfg.user,
      '--dbname', cfg.database
    ], { PGPASSWORD: cfg.password });

    const stat = await validateBackupFile(tempFile, cfg);
    await fs.rename(tempFile, file);

    // Keep the seven newest verified backups; never prune before the new dump is valid.
    const completed = (await fs.readdir(directory))
      .filter(entry => /^Backup_.*\.dump$/i.test(entry))
      .map(async entry => {
        const fullPath = path.join(directory, entry);
        try { return { fullPath, mtime: (await fs.stat(fullPath)).mtimeMs }; }
        catch { return null; }
      });
    const backups = (await Promise.all(completed)).filter(Boolean).sort((a, b) => b.mtime - a.mtime);
    await Promise.all(backups.slice(7).map(item => fs.rm(item.fullPath, { force: true }).catch(() => {})));

    return { name, path: file, size: stat.size, createdAt: new Date().toISOString(), directory };
  } catch (error) {
    await fs.rm(tempFile, { force: true }).catch(() => {});
    await fs.rm(file, { force: true }).catch(() => {});
    throw error;
  }
}

function quoteIdentifier(value) {
  return '"' + String(value).replace(/"/g, '""') + '"';
}

function getPostgresAdminPasswordPath() {
  const programData = process.env.ProgramData || (process.platform === 'win32' ? 'C:\\ProgramData' : '');
  if (!programData) return '';
  return path.join(programData, 'Bazaar', 'postgres-password.txt');
}

async function readPostgresAdminPassword() {
  if (process.env.BAZAAR_PG_ADMIN_PASSWORD) return process.env.BAZAAR_PG_ADMIN_PASSWORD;
  const file = getPostgresAdminPasswordPath();
  if (!file) {
    throw new Error('لا يتوفر مسار كلمة مرور PostgreSQL الإدارية. اختبار الاستعادة يحتاج حساباً بصلاحية إنشاء قواعد بيانات مؤقتة.');
  }
  try {
    return (await fs.readFile(file, 'utf8')).trim();
  } catch {
    throw new Error('تعذر قراءة بيانات PostgreSQL الإدارية المحفوظة. لم يتم تعديل قاعدة البيانات الأصلية.');
  }
}

async function inspectRestoredDatabase(client) {
  const tablesResult = await client.query(`
    SELECT n.nspname AS schema_name, c.relname AS table_name
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE c.relkind IN ('r', 'p')
       AND n.nspname NOT IN ('pg_catalog', 'information_schema')
       AND n.nspname NOT LIKE 'pg_toast%'
     ORDER BY n.nspname, c.relname
  `);

  if (!tablesResult.rows.length) {
    throw new Error('الاستعادة انتهت دون إنشاء أي جدول مستخدم.');
  }

  const requiredTables = await client.query(`
    SELECT
      to_regclass('public.users') IS NOT NULL AS users,
      to_regclass('public.products') IS NOT NULL AS products,
      to_regclass('public.sales') IS NOT NULL AS sales
  `);
  const required = requiredTables.rows[0] || {};
  if (!required.users || !required.products || !required.sales) {
    throw new Error('النسخة المستعادة لا تحتوي على أحد الجداول الأساسية: users أو products أو sales.');
  }

  let totalRows = 0n;
  for (const table of tablesResult.rows) {
    const qualified = `${quoteIdentifier(table.schema_name)}.${quoteIdentifier(table.table_name)}`;
    const result = await client.query(`SELECT count(*)::text AS row_count FROM ${qualified}`);
    totalRows += BigInt(result.rows[0]?.row_count || '0');
  }

  if (totalRows === 0n) {
    throw new Error('الاستعادة أنشأت الجداول لكن لم تستعد أي سجلات.');
  }

  const constraints = await client.query(`
    SELECT
      count(*) FILTER (WHERE contype = 'f')::int AS foreign_keys,
      count(*) FILTER (WHERE contype = 'p')::int AS primary_keys,
      count(*) FILTER (WHERE contype = 'u')::int AS unique_constraints,
      count(*) FILTER (WHERE contype = 'f' AND NOT convalidated)::int AS unvalidated_foreign_keys
    FROM pg_constraint
    WHERE connamespace NOT IN (
      SELECT oid FROM pg_namespace
       WHERE nspname IN ('pg_catalog', 'information_schema')
          OR nspname LIKE 'pg_toast%'
    )
  `);

  const indexes = await client.query(`
    SELECT count(*)::int AS invalid_indexes
      FROM pg_index i
      JOIN pg_class t ON t.oid = i.indrelid
      JOIN pg_namespace n ON n.oid = t.relnamespace
     WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
       AND n.nspname NOT LIKE 'pg_toast%'
       AND (NOT i.indisvalid OR NOT i.indisready)
  `);

  const schema = await client.query(`
    SELECT count(*)::int AS columns
      FROM information_schema.columns
     WHERE table_schema NOT IN ('pg_catalog', 'information_schema')
  `);

  if (Number(indexes.rows[0]?.invalid_indexes || 0) > 0) {
    throw new Error('تم العثور على فهارس غير صالحة بعد الاستعادة.');
  }
  if (Number(constraints.rows[0]?.unvalidated_foreign_keys || 0) > 0) {
    throw new Error('توجد علاقات خارجية غير متحقق منها بعد الاستعادة.');
  }
  if (Number(schema.rows[0]?.columns || 0) === 0) {
    throw new Error('الاستعادة لا تحتوي على أعمدة جداول قابلة للفحص.');
  }

  return {
    tableCount: tablesResult.rows.length,
    rowCount: totalRows.toString(),
    columnCount: Number(schema.rows[0].columns),
    foreignKeyCount: Number(constraints.rows[0]?.foreign_keys || 0),
    primaryKeyCount: Number(constraints.rows[0]?.primary_keys || 0),
    uniqueConstraintCount: Number(constraints.rows[0]?.unique_constraints || 0),
    unvalidatedForeignKeyCount: Number(constraints.rows[0]?.unvalidated_foreign_keys || 0),
    invalidIndexCount: Number(indexes.rows[0]?.invalid_indexes || 0)
  };
}

export async function verifyBackupRestore(filename) {
  if (!safeFilename(filename)) {
    throw Object.assign(new Error('اسم النسخة الاحتياطية غير صالح.'), { statusCode: 400 });
  }

  const directory = await ensureBackupDir();
  const file = path.join(directory, filename);
  try { await fs.access(file); } catch {
    throw Object.assign(new Error('ملف النسخة الاحتياطية غير موجود.'), { statusCode: 404 });
  }

  const cfg = databaseConfig();
  await validateBackupFile(file, cfg);

  const adminPassword = await readPostgresAdminPassword();
  const { Client } = pg;
  const admin = new Client({
    host: cfg.host,
    port: cfg.port,
    user: process.env.BAZAAR_PG_ADMIN_USER || 'postgres',
    password: adminPassword,
    database: 'postgres',
    connectionTimeoutMillis: 10000
  });

  const testDatabase = `bazaar_restore_verify_${process.pid}_${Date.now()}`;
  let databaseCreated = false;
  let restoreClient = null;

  try {
    await admin.connect();
    const privileges = await admin.query(
      'SELECT rolsuper, rolcreatedb FROM pg_roles WHERE rolname = current_user'
    );
    const adminRole = privileges.rows[0];
    if (!adminRole || (!adminRole.rolsuper && !adminRole.rolcreatedb)) {
      throw new Error('حساب PostgreSQL المخصص لا يملك صلاحية إنشاء قاعدة اختبار. لم يتم المساس بقاعدة البيانات الأصلية.');
    }

    await admin.query(`CREATE DATABASE ${quoteIdentifier(testDatabase)} TEMPLATE template0`);
    databaseCreated = true;

    const binary = findBinary('pg_restore');
    await runBinary(binary, [
      '--exit-on-error',
      '--single-transaction',
      '--no-owner',
      '--no-privileges',
      '--host', cfg.host,
      '--port', cfg.port,
      '--username', process.env.BAZAAR_PG_ADMIN_USER || 'postgres',
      '--dbname', testDatabase,
      file
    ], { PGPASSWORD: adminPassword });

    restoreClient = new Client({
      host: cfg.host,
      port: cfg.port,
      user: process.env.BAZAAR_PG_ADMIN_USER || 'postgres',
      password: adminPassword,
      database: testDatabase,
      connectionTimeoutMillis: 10000
    });
    await restoreClient.connect();
    const inspection = await inspectRestoredDatabase(restoreClient);

    return {
      ok: true,
      name: filename,
      testedAt: new Date().toISOString(),
      tableCount: inspection.tableCount,
      rowCount: inspection.rowCount,
      columnCount: inspection.columnCount,
      foreignKeyCount: inspection.foreignKeyCount,
      primaryKeyCount: inspection.primaryKeyCount,
      uniqueConstraintCount: inspection.uniqueConstraintCount,
      unvalidatedForeignKeyCount: inspection.unvalidatedForeignKeyCount,
      invalidIndexCount: inspection.invalidIndexCount
    };
  } finally {
    if (restoreClient) {
      await restoreClient.end().catch(() => {});
      restoreClient = null;
    }
    if (databaseCreated) {
      await admin.query(
        'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1',
        [testDatabase]
      ).catch(() => {});
      await admin.query(`DROP DATABASE IF EXISTS ${quoteIdentifier(testDatabase)}`).catch((error) => {
        console.error('[backup-restore-test] temporary database cleanup failed:', error?.message || error);
      });
    }
    await admin.end().catch(() => {});
  }
}

export async function restoreBackup(filename) {
  if (!safeFilename(filename)) throw Object.assign(new Error('اسم النسخة الاحتياطية غير صالح.'), { statusCode: 400 });
  const directory = await ensureBackupDir();
  const file = path.join(directory, filename);
  try { await fs.access(file); } catch { throw Object.assign(new Error('ملف النسخة الاحتياطية غير موجود.'), { statusCode: 404 }); }

  const cfg = databaseConfig();

  // Validate the dump before terminating any database sessions. A corrupt or
  // truncated backup must never cause an avoidable database outage.
  await validateBackupFile(file, cfg);

  // The API itself keeps a PostgreSQL pool open. Terminate other sessions
  // before pg_restore so --clean can drop/recreate objects reliably.
  await query(
    `SELECT pg_terminate_backend(pid)
       FROM pg_stat_activity
      WHERE datname = $1
        AND pid <> pg_backend_pid()`,
    [cfg.database]
  );

  const binary = findBinary('pg_restore');
  // pg_restore applies every restore command in one PostgreSQL transaction.
  // If any statement fails, PostgreSQL rolls back the whole restore and the
  // pre-restore database objects remain intact. This is compatible here because
  // the restore does not use --create or parallel --jobs.
  await runBinary(binary, [
    '--exit-on-error',
    '--single-transaction',
    '--clean',
    '--if-exists',
    '--no-owner',
    '--no-privileges',
    '--host', cfg.host,
    '--port', cfg.port,
    '--username', cfg.user,
    '--dbname', cfg.database,
    file
  ], { PGPASSWORD: cfg.password });

  return { ok: true, name: filename, directory };
}


const scheduleFileName = 'backup-schedule.json';
const DEFAULT_SCHEDULE = { enabled: false, frequency: 'daily', times: ['02:00'], lastRuns: {}, lastRestoreTests: {} };
let schedulerTimer = null;
let backupInProgress = false;

async function scheduleFilePath() {
  return path.join(await ensureBackupDir(), scheduleFileName);
}

function normalizeTimes(times) {
  const list = Array.isArray(times) ? times : [];
  return [...new Set(list.map(v => String(v || '').trim()).filter(v => /^([01]\d|2[0-3]):[0-5]\d$/.test(v)))].sort();
}

export async function getBackupSchedule() {
  const file = await scheduleFilePath();
  try {
    const raw = JSON.parse(await fs.readFile(file, 'utf8'));
    return { ...DEFAULT_SCHEDULE, ...raw, times: normalizeTimes(raw.times), lastRestoreTests: raw.lastRestoreTests || {} };
  } catch {
    return { ...DEFAULT_SCHEDULE, times: [...DEFAULT_SCHEDULE.times], lastRuns: {} };
  }
}

export async function saveBackupSchedule(input = {}) {
  const current = await getBackupSchedule();
  const schedule = {
    enabled: Boolean(input.enabled),
    frequency: ['daily', 'weekly', 'monthly'].includes(input.frequency) ? input.frequency : 'daily',
    times: normalizeTimes(input.times).length ? normalizeTimes(input.times) : ['02:00'],
    lastRuns: current.lastRuns || {},
    lastRestoreTests: current.lastRestoreTests || {}
  };
  await fs.writeFile(await scheduleFilePath(), JSON.stringify(schedule, null, 2), 'utf8');
  return schedule;
}

function isoWeekKey(date) {
  const value = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  value.setUTCDate(value.getUTCDate() + 4 - (value.getUTCDay() || 7));
  const yearStart = new Date(Date.UTC(value.getUTCFullYear(), 0, 1));
  const week = Math.ceil((((value - yearStart) / 86400000) + 1) / 7);
  return `${value.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

function scheduleKey(now, time) {
  const day = `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}-${String(now.getDate()).padStart(2,'0')}`;
  return `${day}_${time}`;
}

function scheduleMatches(now, frequency) {
  if (frequency === 'daily') return true;
  if (frequency === 'weekly') return now.getDay() === 1;
  if (frequency === 'monthly') return now.getDate() === 1;
  return false;
}

export function startBackupScheduler() {
  if (schedulerTimer) return;
  const tick = async () => {
    if (backupInProgress) return;
    try {
      backupInProgress = true;
      const schedule = await getBackupSchedule();
      const now = new Date();
      const hhmm = `${String(now.getHours()).padStart(2,'0')}:${String(now.getMinutes()).padStart(2,'0')}`;
      const key = scheduleKey(now, hhmm);
      let latest = schedule;
      let changed = false;
      let backupForTest = null;

      // Keep scheduled backups independent from restore verification. A
      // weekly restore test also runs when automatic backup scheduling is off.
      if (schedule.enabled && schedule.times?.includes(hhmm) && scheduleMatches(now, schedule.frequency) && !schedule.lastRuns?.[key]) {
        backupForTest = await createBackup();
        latest.lastRuns = { ...(latest.lastRuns || {}), [key]: new Date().toISOString() };
        const keys = Object.keys(latest.lastRuns).sort().slice(-200);
        latest.lastRuns = Object.fromEntries(keys.map(k => [k, latest.lastRuns[k]]));
        changed = true;
      }

      const restoreWeek = isoWeekKey(now);
      if (!latest.lastRestoreTests?.[restoreWeek]) {
        if (!backupForTest) {
          const backups = await getBackupInfo();
          backupForTest = backups.files[0] ? { name: backups.files[0].name } : null;
        }

        if (backupForTest?.name) {
          try {
            const verification = await verifyBackupRestore(backupForTest.name);
            latest.lastRestoreTests = {
              ...(latest.lastRestoreTests || {}),
              [restoreWeek]: verification
            };
            console.info('[backup-restore-test] weekly restore verification passed:', verification);
          } catch (restoreError) {
            latest.lastRestoreTests = {
              ...(latest.lastRestoreTests || {}),
              [restoreWeek]: {
                ok: false,
                name: backupForTest.name,
                testedAt: new Date().toISOString(),
                error: String(restoreError?.message || restoreError).slice(0, 1000)
              }
            };
            console.error('[backup-restore-test] weekly restore verification failed:', restoreError?.message || restoreError);
          }
          const testKeys = Object.keys(latest.lastRestoreTests).sort().slice(-52);
          latest.lastRestoreTests = Object.fromEntries(testKeys.map(k => [k, latest.lastRestoreTests[k]]));
          changed = true;
        }
      }

      if (changed) {
        await fs.writeFile(await scheduleFilePath(), JSON.stringify(latest, null, 2), 'utf8');
      }
    } catch (error) {
      console.error('Automatic backup or restore verification failed:', error?.message || error);
    } finally {
      backupInProgress = false;
    }
  };
  schedulerTimer = setInterval(tick, 20000);
  tick();
}

export function stopBackupScheduler() {
  if (schedulerTimer) clearInterval(schedulerTimer);
  schedulerTimer = null;
}
