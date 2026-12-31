/**
 * Shared run parameters for property tests and the fuzzer.
 *
 * - PROP_SEED / FUZZ_SEED: integer seed (default fixed, so CI is reproducible).
 *   Set it to "random" to draw a fresh seed; the seed in use is printed.
 * - PROP_RUNS / FUZZ_RUNS: number of generated cases per property.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as fc from 'fast-check';

export const DEFAULT_SEED = 20270101;
export const FAILURE_DIR = 'test-failures';

function readSeed(names: string[], fallback: number): number {
  for (const n of names) {
    const raw = process.env[n];
    if (raw === undefined || raw === '') continue;
    if (raw === 'random') return (Date.now() ^ Math.floor(Math.random() * 0xffffffff)) >>> 0;
    const v = Number(raw);
    if (!Number.isFinite(v)) throw new Error(`${n} must be an integer or "random", got "${raw}"`);
    return v | 0;
  }
  return fallback;
}

function readRuns(names: string[], fallback: number): number {
  for (const n of names) {
    const raw = process.env[n];
    if (raw === undefined || raw === '') continue;
    const v = Number(raw);
    if (!Number.isInteger(v) || v <= 0) throw new Error(`${n} must be a positive integer, got "${raw}"`);
    return v;
  }
  return fallback;
}

export const PROP_SEED = readSeed(['PROP_SEED'], DEFAULT_SEED);
export const PROP_RUNS = readRuns(['PROP_RUNS'], 100);
export const FUZZ_SEED = readSeed(['FUZZ_SEED'], DEFAULT_SEED);
export const FUZZ_RUNS = readRuns(['FUZZ_RUNS'], 10);

const announced = new Set<string>();
function announce(label: string, seed: number, runs: number, envName: string): void {
  if (announced.has(label)) return;
  announced.add(label);
  console.log(`[${label}] seed=${seed} runs=${runs} (reproduce with ${envName}=${seed})`);
}

export function recordFailure(label: string, seed: number, details: unknown): void {
  try {
    mkdirSync(FAILURE_DIR, { recursive: true });
    const safe = label.replace(/[^a-zA-Z0-9_.-]+/g, '_').slice(0, 80);
    writeFileSync(join(FAILURE_DIR, `${safe}.json`), JSON.stringify({ label, seed, details }, null, 2) + '\n');
  } catch {
    // Recording is best effort; the assertion error is what fails the run.
  }
}

interface FailureDetails {
  counterexample: unknown;
  counterexamplePath: string | null;
  errorInstance: unknown;
}

function fail(kind: string, label: string, seed: number, envName: string, thrown: unknown): never {
  const result = (thrown && typeof thrown === 'object' && 'counterexample' in thrown ? thrown : { counterexample: undefined, counterexamplePath: null, errorInstance: thrown }) as FailureDetails;
  const counterexample = fc.stringify(result.counterexample);
  const err = result.errorInstance instanceof Error ? (result.errorInstance.stack ?? result.errorInstance.message) : String(result.errorInstance);
  console.error(`[${kind}] FAILED "${label}" seed=${seed} path=${result.counterexamplePath}`);
  console.error(`[${kind}] shrunk counterexample: ${counterexample}`);
  recordFailure(label, seed, { path: result.counterexamplePath, counterexample, error: err });
  throw new Error(
    `Property "${label}" failed (${envName}=${seed}, path=${result.counterexamplePath}). Counterexample: ${counterexample}\n${err}`,
  );
}

/** Run a synchronous property with the shared seed and failure reporting. */
export async function check<Ts extends [unknown, ...unknown[]]>(label: string, prop: fc.Property<Ts>, params: fc.Parameters<Ts> = {}): Promise<void> {
  const seed = params.seed ?? PROP_SEED;
  const numRuns = params.numRuns ?? PROP_RUNS;
  announce('properties', seed, numRuns, 'PROP_SEED');
  try {
    await fc.assert(prop, { ...params, seed, numRuns });
  } catch (e) {
    fail('properties', label, seed, 'PROP_SEED', e as FailureDetails);
  }
}

/** Run an asynchronous property with the shared seed and failure reporting. */
export async function checkAsync<Ts extends [unknown, ...unknown[]]>(label: string, prop: fc.Property<Ts>, params: fc.Parameters<Ts> = {}): Promise<void> {
  const seed = params.seed ?? PROP_SEED;
  const numRuns = params.numRuns ?? PROP_RUNS;
  announce('properties', seed, numRuns, 'PROP_SEED');
  try {
    await fc.assert(prop, { ...params, seed, numRuns });
  } catch (e) {
    fail('properties', label, seed, 'PROP_SEED', e as FailureDetails);
  }
}

/** Run a fuzzer property (async) with FUZZ_SEED / FUZZ_RUNS. */
export async function fuzzCheck<Ts extends [unknown, ...unknown[]]>(label: string, prop: fc.Property<Ts> | fc.Property<Ts>, params: fc.Parameters<Ts> = {}): Promise<void> {
  const seed = params.seed ?? FUZZ_SEED;
  const numRuns = params.numRuns ?? FUZZ_RUNS;
  announce('fuzz', seed, numRuns, 'FUZZ_SEED');
  try {
    await fc.assert(prop as fc.Property<Ts>, { ...params, seed, numRuns });
  } catch (e) {
    fail('fuzz', label, seed, 'FUZZ_SEED', e as FailureDetails);
  }
}
