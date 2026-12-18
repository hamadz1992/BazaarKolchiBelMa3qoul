import { createBackup } from './backup.mjs';

try {
  const backup = await createBackup();
  console.log(JSON.stringify({
    ok: true,
    name: backup.name,
    size: backup.size,
    createdAt: backup.createdAt,
    validation: 'pg_restore --list'
  }));
} catch (error) {
  console.error('[db:migrate:backup] Backup creation or structural validation failed:', error?.stack || error);
  process.exitCode = 1;
}
