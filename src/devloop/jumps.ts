/**
 * Debug jumps: start the game directly in a chosen scene / seed / state preset.
 *
 * Two equivalent entry points share one schema:
 *
 * This module is imported by vite.config.ts (through the dev bridge plugin), so it must
 * not import game modules: a change to those would restart the dev server. Applying a
 * jump to scene state lives in jumpState.ts.
 *
 * - URL query: ?scene=test&seed=42&preset=corner
 * - typed API: parseJumpRequest({ scene, seed, preset }) and runtime.jump(...)
 *
 * Invalid input never throws into the game loop: parsing returns a structured
 * error that the runtime shows in an overlay while continuing with defaults.
 */
import { z } from 'zod';
import { hashSeed } from '../engine/rng.ts';
import { formatIssues, type ToolError } from './errors.ts';

export const SCENE_IDS = ['test'] as const;
export type SceneId = (typeof SCENE_IDS)[number];

export const PRESET_IDS = ['default', 'center', 'topLeft', 'bottomRight'] as const;
export type PresetId = (typeof PRESET_IDS)[number];

const seedSchema = z.union([
  z.int().min(0).max(0xffffffff),
  z.string().min(1).max(64),
]);

export const JumpRequestSchema = z.strictObject({
  scene: z.enum(SCENE_IDS).optional().describe('Scene id. Only "test" exists before kickoff.'),
  seed: seedSchema.optional().describe('Integer seed 0..4294967295, or a string hashed to a seed.'),
  preset: z.enum(PRESET_IDS).optional().describe('Named starting state.'),
});

export type JumpRequest = z.infer<typeof JumpRequestSchema>;

export interface ResolvedJump {
  scene: SceneId;
  seed: number | null;
  preset: PresetId | null;
}

export type JumpParseResult =
  | { ok: true; present: boolean; jump: ResolvedJump; request: JumpRequest }
  | { ok: false; present: true; error: ToolError };

export function resolveSeed(seed: number | string): number {
  return typeof seed === 'number' ? seed >>> 0 : hashSeed(seed);
}

/** Validates an already-structured request (bridge, API). */
export function parseJumpRequest(input: unknown): JumpParseResult {
  const parsed = JumpRequestSchema.safeParse(input ?? {});
  if (!parsed.success) {
    return {
      ok: false,
      present: true,
      error: { code: 'INVALID_JUMP', message: 'Invalid jump: ' + formatIssues(parsed.error).join('; '), details: formatIssues(parsed.error) },
    };
  }
  const r = parsed.data;
  return {
    ok: true,
    present: r.scene !== undefined || r.seed !== undefined || r.preset !== undefined,
    request: r,
    jump: {
      scene: r.scene ?? 'test',
      seed: r.seed === undefined ? null : resolveSeed(r.seed),
      preset: r.preset ?? null,
    },
  };
}

const URL_KEYS = ['scene', 'seed', 'preset'] as const;

/**
 * Parses URL search params. Only scene/seed/preset are read; other params are ignored.
 * Numeric seeds must be decimal integers; anything else is treated as a string seed
 * unless it looks numeric but is out of range.
 */
export function parseJumpSearch(search: string): JumpParseResult {
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  const raw: Record<string, string> = {};
  for (const key of URL_KEYS) {
    const all = params.getAll(key);
    if (all.length > 1) {
      return { ok: false, present: true, error: { code: 'INVALID_JUMP', message: `Invalid jump: "${key}" given ${all.length} times` } };
    }
    if (all.length === 1) raw[key] = all[0];
  }
  if (Object.keys(raw).length === 0) return { ok: true, present: false, jump: { scene: 'test', seed: null, preset: null }, request: {} };
  const input: Record<string, unknown> = { ...raw };
  if (raw.seed !== undefined && /^\d+$/.test(raw.seed)) input.seed = Number(raw.seed);
  if (raw.seed !== undefined && /^-?\d+(\.\d+)?$/.test(raw.seed) && !/^\d+$/.test(raw.seed)) input.seed = Number(raw.seed);
  const result = parseJumpRequest(input);
  if (!result.ok) {
    // Make unknown scene/preset errors specific.
    const details = result.error.details;
    const text = JSON.stringify(details ?? '');
    if (raw.scene !== undefined && !(SCENE_IDS as readonly string[]).includes(raw.scene)) {
      return { ok: false, present: true, error: { code: 'UNKNOWN_SCENE', message: `Unknown scene "${raw.scene}". Known scenes: ${SCENE_IDS.join(', ')}`, details } };
    }
    if (raw.preset !== undefined && !(PRESET_IDS as readonly string[]).includes(raw.preset)) {
      return { ok: false, present: true, error: { code: 'UNKNOWN_PRESET', message: `Unknown preset "${raw.preset}". Known presets: ${PRESET_IDS.join(', ')}`, details } };
    }
    void text;
  }
  return result;
}

