/**
 * ENG-03: Pure, deterministic, content-table-driven host generator.
 *
 * Follows docs/SLICE.md §5.4 and §8.1 ENG-03:
 * - Reads ONLY content tables (`host_classes`, `host_traits_boon`, `host_traits_flaw`,
 *   `host_names_first`, `host_names_epithet`, `host_looks_head`, `host_looks_body`,
 *   `host_looks_cloak`, `host_looks_palette`) and their referenced entries.
 * - Uses the isolated `hosts` PRNG stream from runStreams.ts so host generation
 *   never affects dice, offers, or rooms streams.
 * - Same (seed, index) always generates the exact same host.
 * - Candidate batches guarantee distinct full names across candidates.
 */
import { z } from 'zod';
import type { SeededRng } from '../../engine/rng.ts';
import {
  RunSeedSchema,
  createRunStreams,
  forkRunStream,
  type RunSeed,
} from './runStreams.ts';

export const REQUIRED_HOST_TABLES = [
  'host_classes',
  'host_traits_boon',
  'host_traits_flaw',
  'host_names_first',
  'host_names_epithet',
  'host_looks_head',
  'host_looks_body',
  'host_looks_cloak',
  'host_looks_palette',
] as const;

export type RequiredHostTableId = (typeof REQUIRED_HOST_TABLES)[number];

export const GeneratedHostClassIdSchema = z.enum([
  'warrior',
  'thief',
  'ranger',
  'sorceress',
]);
export type GeneratedHostClassId = z.infer<typeof GeneratedHostClassIdSchema>;

export const GeneratedHostLookSchema = z.strictObject({
  head: z.string().min(1),
  body: z.string().min(1),
  cloak: z.string().min(1),
  palette: z.string().min(1),
});
export type GeneratedHostLook = z.infer<typeof GeneratedHostLookSchema>;

export const GeneratedHostTraitSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string().min(1),
  kind: z.enum(['boon', 'flaw']),
});
export type GeneratedHostTrait = z.infer<typeof GeneratedHostTraitSchema>;

export const GeneratedHostSchema = z.strictObject({
  index: z.number().int().min(0),
  classId: GeneratedHostClassIdSchema,
  classEntryId: z.string().min(1),
  className: z.string().min(1),
  firstNameId: z.string().min(1),
  firstName: z.string().min(1),
  epithetId: z.string().min(1),
  epithet: z.string().min(1),
  name: z.string().min(1),
  look: GeneratedHostLookSchema,
  hp: z.number().int().min(1),
  maxHp: z.number().int().min(1),
  level: z.number().int().min(1).max(20),
  xp: z.number().int().min(0),
  ego: z.number().int().min(0),
  mapDrive: z.number().int().min(0),
  shrineDriveWeight: z.number().int().min(1).optional(),
  parryStyle: z.string().min(1),
  trayBonus: z.string().min(1),
  classPassive: z.string().min(1),
  traits: z.array(GeneratedHostTraitSchema).min(2).max(2),
});
export type GeneratedHost = z.infer<typeof GeneratedHostSchema>;

export interface HostWeightedEntryLike {
  refId: string;
  weight: number;
}

export interface HostTableLike {
  id: string;
  entries: readonly HostWeightedEntryLike[];
}

export interface HostEntryLike {
  id: string;
  name: string;
  hostClass?: {
    class: GeneratedHostClassId;
    hp: number;
    ego: number;
    mapDrive: number;
    shrineDriveWeight?: number;
    startLevel?: number;
    startXp?: number;
    parryStyle: string;
    trayBonus: string;
    passive: string;
  };
  hostPart?: {
    kind: string;
    trait?: 'boon' | 'flaw';
    modifier?: {
      kind: string;
      amount?: number;
      percent?: number;
    };
  };
  stats?: Readonly<Record<string, number>>;
  refs?: readonly string[];
}

export interface HostGeneratorContent {
  tablesById: Readonly<Record<string, HostTableLike>>;
  entriesById: Readonly<Record<string, HostEntryLike>>;
}

function requireTable(content: HostGeneratorContent, tableId: RequiredHostTableId): HostTableLike {
  const table = content.tablesById[tableId];
  if (!table) {
    throw new Error(`Missing required host content table "${tableId}".`);
  }
  const positive = table.entries.filter((e) => Number.isFinite(e.weight) && e.weight > 0);
  if (positive.length === 0) {
    throw new Error(`Host content table "${tableId}" has no positive-weight entries.`);
  }
  return table;
}

function requireEntry(content: HostGeneratorContent, id: string, context: string): HostEntryLike {
  const entry = content.entriesById[id];
  if (!entry) {
    throw new Error(`Missing content entry "${id}" referenced by ${context}.`);
  }
  return entry;
}

function pickWeightedRefId(table: HostTableLike, rng: SeededRng): string {
  const candidates = table.entries.filter((e) => Number.isFinite(e.weight) && e.weight > 0);
  if (candidates.length === 0) {
    throw new Error(`Table "${table.id}" has no selectable entries.`);
  }
  let totalWeight = 0;
  for (const item of candidates) {
    totalWeight += item.weight;
  }
  const target = rng.nextFloat() * totalWeight;
  let acc = 0;
  for (const item of candidates) {
    acc += item.weight;
    if (target < acc) {
      return item.refId;
    }
  }
  return candidates[candidates.length - 1].refId;
}

function traitHpDelta(entry: HostEntryLike): number {
  if (entry.hostPart?.modifier?.kind === 'host_hp' && typeof entry.hostPart.modifier.amount === 'number') {
    return Math.trunc(entry.hostPart.modifier.amount);
  }
  const statVal = entry.stats?.['body_hp'] ?? entry.stats?.['host_hp'];
  if (typeof statVal === 'number' && Number.isFinite(statVal)) {
    return Math.trunc(statVal);
  }
  return 0;
}

function pickUniqueNamePair(
  firstTable: HostTableLike,
  epithetTable: HostTableLike,
  content: HostGeneratorContent,
  rng: SeededRng,
  excludeNames?: ReadonlySet<string>,
): { first: HostEntryLike; epithet: HostEntryLike; fullName: string } {
  const maxRandomAttempts = 32;
  for (let attempt = 0; attempt < maxRandomAttempts; attempt += 1) {
    const firstId = pickWeightedRefId(firstTable, rng);
    const epithetId = pickWeightedRefId(epithetTable, rng);
    const first = requireEntry(content, firstId, firstTable.id);
    const epithet = requireEntry(content, epithetId, epithetTable.id);
    const fullName = `${first.name} ${epithet.name}`;
    if (!excludeNames || !excludeNames.has(fullName)) {
      return { first, epithet, fullName };
    }
  }

  // Deterministic scan over all table pairs from a seeded offset to guarantee uniqueness when possible.
  const firstPool = firstTable.entries.filter((e) => Number.isFinite(e.weight) && e.weight > 0);
  const epithetPool = epithetTable.entries.filter((e) => Number.isFinite(e.weight) && e.weight > 0);
  const totalPairs = firstPool.length * epithetPool.length;
  const startOffset = rng.intRange(0, Math.max(0, totalPairs - 1));

  for (let step = 0; step < totalPairs; step += 1) {
    const pairIdx = (startOffset + step) % totalPairs;
    const firstIdx = Math.floor(pairIdx / epithetPool.length);
    const epithetIdx = pairIdx % epithetPool.length;
    const first = requireEntry(content, firstPool[firstIdx].refId, firstTable.id);
    const epithet = requireEntry(content, epithetPool[epithetIdx].refId, epithetTable.id);
    const fullName = `${first.name} ${epithet.name}`;
    if (!excludeNames || !excludeNames.has(fullName)) {
      return { first, epithet, fullName };
    }
  }

  throw new Error('Exhausted all unique host name combinations from host_names_first and host_names_epithet.');
}

/**
 * Generates a single deterministic host from content tables for (seed, index).
 */
export function generateHost(
  seed: RunSeed,
  index: number,
  content: HostGeneratorContent,
  options?: { excludeNames?: ReadonlySet<string> },
): GeneratedHost {
  const parsedSeed = RunSeedSchema.parse(seed);
  if (!Number.isInteger(index) || index < 0) {
    throw new RangeError(`Host index must be a non-negative integer; received ${String(index)}.`);
  }

  const classesTable = requireTable(content, 'host_classes');
  const boonTable = requireTable(content, 'host_traits_boon');
  const flawTable = requireTable(content, 'host_traits_flaw');
  const firstTable = requireTable(content, 'host_names_first');
  const epithetTable = requireTable(content, 'host_names_epithet');
  const headTable = requireTable(content, 'host_looks_head');
  const bodyTable = requireTable(content, 'host_looks_body');
  const cloakTable = requireTable(content, 'host_looks_cloak');
  const paletteTable = requireTable(content, 'host_looks_palette');

  const streams = createRunStreams(parsedSeed);
  const rng = forkRunStream(streams, 'hosts', `candidate:${index}`);

  // 1. Pick class
  const classEntryId = pickWeightedRefId(classesTable, rng);
  const classEntry = requireEntry(content, classEntryId, classesTable.id);
  const hc = classEntry.hostClass;
  if (!hc) {
    throw new Error(`Host class entry "${classEntryId}" is missing required "hostClass" field.`);
  }

  // 2. Pick one boon and one flaw
  const boonId = pickWeightedRefId(boonTable, rng);
  const flawId = pickWeightedRefId(flawTable, rng);
  const boonEntry = requireEntry(content, boonId, boonTable.id);
  const flawEntry = requireEntry(content, flawId, flawTable.id);

  // 3. Pick first name and epithet (avoiding duplicates in batch)
  const { first, epithet, fullName } = pickUniqueNamePair(
    firstTable,
    epithetTable,
    content,
    rng,
    options?.excludeNames,
  );

  // 4. Pick rigged look parts from the four host_looks_* tables
  const headId = pickWeightedRefId(headTable, rng);
  const bodyId = pickWeightedRefId(bodyTable, rng);
  const cloakId = pickWeightedRefId(cloakTable, rng);
  const paletteId = pickWeightedRefId(paletteTable, rng);
  requireEntry(content, headId, headTable.id);
  requireEntry(content, bodyId, bodyTable.id);
  requireEntry(content, cloakId, cloakTable.id);
  requireEntry(content, paletteId, paletteTable.id);

  // 5. Compute stats from class + trait HP deltas (minimum 1 HP)
  const maxHp = Math.max(1, Math.trunc(hc.hp) + traitHpDelta(boonEntry) + traitHpDelta(flawEntry));

  // 6. Read parry style, tray bonus, and class passive from class entry
  const parryStyle = hc.parryStyle || classEntry.refs?.[0] || '';
  const trayBonus = hc.trayBonus || classEntry.refs?.[1] || '';
  const classPassive = hc.passive || classEntry.refs?.[2] || '';
  requireEntry(content, parryStyle, `${classEntryId}.parryStyle`);
  requireEntry(content, trayBonus, `${classEntryId}.trayBonus`);
  requireEntry(content, classPassive, `${classEntryId}.passive`);

  return GeneratedHostSchema.parse({
    index,
    classId: hc.class,
    classEntryId: classEntry.id,
    className: classEntry.name,
    firstNameId: first.id,
    firstName: first.name,
    epithetId: epithet.id,
    epithet: epithet.name,
    name: fullName,
    look: {
      head: headId,
      body: bodyId,
      cloak: cloakId,
      palette: paletteId,
    },
    hp: maxHp,
    maxHp,
    level: hc.startLevel ?? 1,
    xp: hc.startXp ?? 0,
    ego: Math.trunc(hc.ego),
    mapDrive: Math.trunc(hc.mapDrive),
    shrineDriveWeight: hc.shrineDriveWeight ?? (hc.class === 'sorceress' ? 3 : 1),
    parryStyle,
    trayBonus,
    classPassive,
    traits: [
      { id: boonEntry.id, name: boonEntry.name, kind: 'boon' },
      { id: flawEntry.id, name: flawEntry.name, kind: 'flaw' },
    ],
  });
}

/**
 * Generates `count` deterministic host candidates with guaranteed distinct full names.
 */
export function generateHostCandidates(
  seed: RunSeed,
  count: number,
  content: HostGeneratorContent,
  options?: { startIndex?: number },
): GeneratedHost[] {
  const parsedSeed = RunSeedSchema.parse(seed);
  if (!Number.isInteger(count) || count < 1) {
    throw new RangeError(`Candidate count must be a positive integer; received ${String(count)}.`);
  }
  const startIndex = options?.startIndex ?? 0;
  if (!Number.isInteger(startIndex) || startIndex < 0) {
    throw new RangeError(`startIndex must be a non-negative integer; received ${String(startIndex)}.`);
  }

  const usedNames = new Set<string>();
  const out: GeneratedHost[] = [];
  for (let i = 0; i < count; i += 1) {
    const host = generateHost(parsedSeed, startIndex + i, content, { excludeNames: usedNames });
    usedNames.add(host.name);
    out.push(host);
  }
  return out;
}
