import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default defineConfig(
  globalIgnores(['dist/**', 'dist-zip/**', '**/node_modules/**', 'captures/**', '.scratch/**']),
  {
    files: ['**/*.{js,mjs,cjs,ts,mts}'],
    extends: [js.configs.recommended, tseslint.configs.recommended],
    languageOptions: { ecmaVersion: 2023, sourceType: 'module', globals: { ...globals.browser, ...globals.node } },
  },
  {
    files: ['tools/**/*.ts', 'src/content/**/*.ts', 'src/level/**/*.ts', 'src/assets/**/*.ts', 'src/devloop/**/*.ts', 'src/tuning/**/*.ts', 'tests/**/*.ts', 'scripts/*.ts'],
    languageOptions: { parserOptions: { tsconfigRootDir: import.meta.dirname, projectService: { allowDefaultProject: ['scripts/*.ts'] } } },
    rules: {
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
      '@typescript-eslint/await-thenable': 'error',
    },
  },
);
