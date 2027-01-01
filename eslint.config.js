import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import dicePerf from './tools/lint/noHotpathAllocations.js';

const PURE_CORE_RESTRICTED_GLOBALS = [
  'window',
  'document',
  'navigator',
  'location',
  'localStorage',
  'sessionStorage',
  'HTMLElement',
  'HTMLCanvasElement',
  'CanvasRenderingContext2D',
  'WebGLRenderingContext',
  'WebGL2RenderingContext',
  'AudioContext',
  'Worker',
  'SharedArrayBuffer',
  'requestAnimationFrame',
  'cancelAnimationFrame',
  'performance',
  'fetch',
  'WebSocket',
];

const PURE_CORE_RULES = {
  'no-restricted-globals': ['error', ...PURE_CORE_RESTRICTED_GLOBALS],
  'no-restricted-properties': [
    'error',
    {
      object: 'Math',
      property: 'random',
      message: 'Use SeededRng instead of Math.random() in src/game/core/.',
    },
  ],
  'no-restricted-imports': [
    'error',
    {
      paths: [
        { name: '@dimforge/rapier3d-compat', message: 'Pure core must not import Rapier or WASM physics.' },
        { name: 'three', message: 'Pure core must not import Three.js or rendering libraries.' },
        { name: 'lil-gui', message: 'Pure core must not import UI libraries.' },
        { name: 'ws', message: 'Pure core must not import networking libraries.' },
      ],
      patterns: [
        { group: ['@dimforge/*'], message: 'Pure core must not import physics or WASM packages.' },
        { group: ['three/*'], message: 'Pure core must not import rendering libraries.' },
        { group: ['node:*'], message: 'Pure core must stay runtime-neutral (no node:* imports).' },
        { group: ['**/ui/*', '**/ui/**'], message: 'Pure core must not import DOM or UI modules.' },
        { group: ['**/dev/*', '**/dev/**', '**/devloop/*', '**/devloop/**'], message: 'Pure core must not import dev-loop modules.' },
        { group: ['**/dice/*', '**/dice/**'], message: 'Pure core must not import physics worker or rendering handoff modules.' },
        { group: ['**/audio*', '**/*Audio*', '**/*Canvas*', '**/*Renderer*'], message: 'Pure core must not import audio or renderer modules.' },
        { group: ['**/tools/*', '**/tools/**', '**/scripts/*', '**/scripts/**', '**/schemas/*', '**/schemas/**'], message: 'Game code must not import tools, scripts or schemas.' },
      ],
    },
  ],
};

export default defineConfig(
  globalIgnores(['dist/**', 'dist-zip/**', '**/node_modules/**', 'captures/**']),
  {
    files: ['**/*.{js,mjs,cjs,ts,mts}'],
    extends: [js.configs.recommended, tseslint.configs.recommended],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'module',
      globals: { ...globals.browser, ...globals.node },
    },
  },
  {
    files: ['src/game/core/**/*.ts'],
    rules: PURE_CORE_RULES,
  },
  {
    files: ['src/dice/**/*.ts', 'src/game/core/**/*.ts'],
    plugins: { 'dice-perf': dicePerf },
    rules: {
      'dice-perf/no-hotpath-allocations': ['error', {"required":{"src/dice/physicsCore.ts":["DicePhysicsEngine.step"],"src/dice/granularTier.ts":["GranularDiceTier.step","GranularDiceTier.packInto"],"src/game/core/fixedStep.ts":["FixedStepAccumulator.advance"],"src/dice/polyhedra.ts":["slerpQuatInto"],"src/dice/frameDriver.ts":["DiceFrameDriver.tick","DiceFrameDriver.advance","interpolateDiceFrame"]}}],
    },
  },
);
