import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const backup = fs.readFileSync(path.join(root, 'server/backup.mjs'), 'utf8');

test('backups are written to a temporary file and validated before publish', () => {
  assert.match(backup, /const tempFile = path\.join\(directory, `\.\$\{name\}\.tmp`\)/);
  assert.match(backup, /await runBinary\(binary, \[\s*'--format=custom'/);
  assert.match(backup, /const stat = await validateBackupFile\(tempFile, cfg\)/);
  assert.match(backup, /await fs\.rename\(tempFile, file\)/);
});

test('restore validates the dump before terminating database sessions', () => {
  const validatePos = backup.indexOf('await validateBackupFile(file, cfg);');
  const terminatePos = backup.indexOf('await query(');
  assert.ok(validatePos >= 0, 'restore validation is missing');
  assert.ok(terminatePos >= 0, 'session termination is missing');
  assert.ok(validatePos < terminatePos, 'restore must validate before terminating sessions');
});

test('failed backups clean up temporary and published files', () => {
  assert.match(backup, /await fs\.rm\(tempFile, \{ force: true \}\)/);
  assert.match(backup, /await fs\.rm\(file, \{ force: true \}\)/);
});
