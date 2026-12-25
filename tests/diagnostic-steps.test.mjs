import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const preload = readFileSync(new URL('../electron/preload.cjs', import.meta.url), 'utf8');
const apiClient = readFileSync(new URL('../src/api-client.js', import.meta.url), 'utf8');

test('desktop diagnostics retain four recent operational steps instead of click history', () => {
  assert.ok(preload.includes('const diagnosticSteps = []'));
  assert.ok(preload.includes('while (diagnosticSteps.length > 4)'));
  assert.ok(preload.includes('diagnosticSteps.filter'));
  assert.ok(preload.includes('.slice(-4)'));
  assert.ok(!preload.includes("kind: 'click'"));
  assert.ok(preload.includes('recordDiagnosticStep:'));
});

test('desktop API requests record safe operation and section labels', () => {
  assert.ok(apiClient.includes('function recordApiDiagnosticStep(path, method)'));
  assert.ok(apiClient.includes("recordApiDiagnosticStep(path, options.method || 'GET')"));
  assert.ok(apiClient.includes('const labels = {'));
});
