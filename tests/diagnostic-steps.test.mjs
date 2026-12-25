import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const preload = readFileSync(new URL('../electron/preload.cjs', import.meta.url), 'utf8');
const apiClient = readFileSync(new URL('../src/api-client.js', import.meta.url), 'utf8');

test('desktop diagnostics retain four recent operational steps instead of click history', () => {
  assert.match(preload, /const diagnosticSteps = \\[\\]/);
  assert.match(preload, /while \\(diagnosticSteps\\.length > 4\\)/);
  assert.match(preload, /diagnosticSteps\\.filter\\([\\s\\S]*?\\.slice\\(-4\\)/);
  assert.doesNotMatch(preload, /kind:\\s*'click'/);
  assert.match(preload, /recordDiagnosticStep:\\s*\\(step\\)/);
});

test('desktop API requests record safe operation and section labels', () => {
  assert.match(apiClient, /function recordApiDiagnosticStep\\(path, method\\)/);
  assert.match(apiClient, /recordApiDiagnosticStep\\(path, options\\.method \\|\\| 'GET'\\)/);
  assert.match(apiClient, /const labels = \\{/);
});
