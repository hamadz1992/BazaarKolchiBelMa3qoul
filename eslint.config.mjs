// Baseline lint configuration. Every rule is a warning, so CI reports problems
// without failing the build. Tighten rules to "error" in a later PR once the
// baseline is clean.
import js from '@eslint/js';
import globals from 'globals';

const warnAll = Object.fromEntries(
  Object.keys(js.configs.recommended.rules).map(rule => [rule, 'warn'])
);

export default [
  {
    ignores: [
      'node_modules/**',
      'dist/**',
      'release/**',
      'build/**',
      'android/**',
      'supabase/functions/**',
      'coverage/**',
    ],
  },
  {
    files: ['**/*.{js,mjs,cjs,jsx}'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: { ...globals.node, ...globals.browser },
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    rules: warnAll,
  },
];
