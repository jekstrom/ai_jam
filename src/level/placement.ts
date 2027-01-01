import { SeededRng, hashSeed } from '../engine/rng.ts';
import type { ContentEntry, WeightedTable } from '../content/schemas.ts';
import { reachableInstances, toSeedNumber } from './generator.ts';
import {
  LEVEL_SCHEMA_VERSION,
  type GeneratedFloor,
  type Marker,
  type Placement,
  type PlacementRule,
  type PlacementSpec,
  type PopulatedFloor,
  type RoomChunk,
  type ShrinePlacement,
  type ShrinePlacementSpec,
  type UnfilledMarkerSchema,
} from './schemas.ts';
import type { z } from 'zod';

type Unfilled = z.infer<typeof UnfilledMarkerSchema>;

export interface PopulateInput {
  floor: GeneratedFloor;
  rooms: readonly RoomChunk[];
  tables: readonly WeightedTable[];
  /** Optional content entries, used for entry tag filters. */
  entries?: readonly ContentEntry[];
  placement?: PlacementSpec;
  /** Optional guaranteed shrine placement spec (ENG-C3). */
  shrinePlacement?: ShrinePlacementSpec;
  seed: number | string;
  /** Overrides placement.budget. */
  budget?: number;
}

interface FloorMarker {
  instanceId: string;
  room: RoomChunk;
  marker: Marker;
  x: number;
  y: number;
}

function cellSize(rooms: readonly RoomChunk[]): { w: number; h: number } {
  return {
    w: Math.max(1, ...rooms.map((r) => r.width)),
    h: Math.max(1, ...rooms.map((r) => r.height)),
  };
}

function ruleApplies(rule: PlacementRule, fm: FloorMarker): boolean {
  if (!rule.markerKinds.includes(fm.marker.kind)) return false;
  if (!rule.markerTags.every((t) => fm.marker.tags.includes(t))) return false;
  if (!rule.roomTags.every((t) => fm.room.tags.includes(t))) return false;
  if (rule.excludeRoomTags.some((t) => fm.room.tags.includes(t))) return false;
  return true;
}

function pickWeighted<T extends { weight: number }>(entries: readonly T[], rng: SeededRng): T {
  let total = 0;
  for (const e of entries) total += e.weight;
  let roll = rng.nextFloat() * total;
  for (const e of entries) {
    roll -= e.weight;
    if (roll < 0) return e;
  }
  return entries[entries.length - 1];
}

/**
 * Populates a generated floor from weighted tables under a per-floor difficulty budget.
 * Deterministic for the same floor, tables, rules and seed.
 */
export function populateFloor(input: PopulateInput): PopulatedFloor {
  const seedUsed = toSeedNumber(input.seed);
  const spec: PlacementSpec = input.placement ?? { budget: 0, rules: [] };
  const totalBudget = input.budget ?? spec.budget;
  const roomsById = new Map(input.rooms.map((r) => [r.id, r]));
  const tablesById = new Map(input.tables.map((t) => [t.id as string, t]));
  const entriesById = new Map((input.entries ?? []).map((e) => [e.id as string, e]));
  const cell = cellSize(input.rooms);

  const markers: FloorMarker[] = [];
  for (const placed of input.floor.rooms) {
    const room = roomsById.get(placed.roomId);
    if (!room) continue;
    for (const marker of room.markers) {
      markers.push({
        instanceId: placed.instanceId,
        room,
        marker,
        x: placed.gx * cell.w + marker.x,
        y: placed.gy * cell.h + marker.y,
      });
    }
  }
  markers.sort(
    (a, b) => a.instanceId.localeCompare(b.instanceId, undefined, { numeric: true }) || a.marker.id.localeCompare(b.marker.id),
  );

  const placements: Placement[] = [];
  const unfilled: Unfilled[] = [];
  let used = 0;
  const ruleSpend = new Map<string, number>();
  const claimed = new Set<string>();

  const rules = spec.rules.length > 0
    ? spec.rules
    : [{
        id: 'default',
        markerKinds: ['spawn', 'loot'] as Marker['kind'][],
        markerTags: [],
        roomTags: [],
        excludeRoomTags: [],
        requireEntryTags: [],
        excludeEntryTags: [],
        minDistance: 0,
        maxPerMarker: 1,
      } satisfies PlacementRule];

  for (const rule of rules) {
    const rng = new SeededRng(hashSeed(`${seedUsed}:${input.floor.seedUsed}:${rule.id}`));
    const ruleCap = rule.budgetShare !== undefined ? totalBudget * rule.budgetShare : totalBudget;
    for (const fm of markers) {
      const mkey = `${fm.instanceId}:${fm.marker.id}`;
      if (claimed.has(mkey)) continue;
      if (!ruleApplies(rule, fm)) continue;
      claimed.add(mkey);
      const tableId = fm.marker.tableId ?? rule.tableId;
      if (!tableId) {
        unfilled.push({ instanceId: fm.instanceId, markerId: fm.marker.id, reason: 'no_table' });
        continue;
      }
      const table = tablesById.get(tableId);
      if (!table) {
        unfilled.push({ instanceId: fm.instanceId, markerId: fm.marker.id, reason: 'no_table' });
        continue;
      }
      const minDist = Math.max(rule.minDistance, fm.marker.minDistance ?? 0);
      if (minDist > 0) {
        const tooClose = placements.some(
          (p) => p.ruleId === rule.id && Math.abs(p.x - fm.x) + Math.abs(p.y - fm.y) < minDist,
        );
        if (tooClose) {
          unfilled.push({ instanceId: fm.instanceId, markerId: fm.marker.id, reason: 'min_distance' });
          continue;
        }
      }
      const eligibleBase = table.entries.filter((e) => {
        if (rule.tier !== undefined) {
          if (e.minTier !== undefined && rule.tier < e.minTier) return false;
          if (e.maxTier !== undefined && rule.tier > e.maxTier) return false;
        }
        const entry = entriesById.get(e.refId);
        if (rule.requireEntryTags.length > 0) {
          if (!entry || !rule.requireEntryTags.every((t) => entry.tags.includes(t))) return false;
        }
        if (rule.excludeEntryTags.length > 0 && entry && rule.excludeEntryTags.some((t) => entry.tags.includes(t))) {
          return false;
        }
        return true;
      });
      const want = Math.min(fm.marker.count, rule.maxPerMarker);
      let made = 0;
      let reason: Unfilled['reason'] = 'no_eligible_entries';
      for (let i = 0; i < want; i++) {
        const spentByRule = ruleSpend.get(rule.id) ?? 0;
        const affordable = eligibleBase.filter(
          (e) => used + e.cost <= totalBudget && spentByRule + e.cost <= ruleCap,
        );
        if (eligibleBase.length === 0) {
          reason = 'no_eligible_entries';
          break;
        }
        if (affordable.length === 0) {
          reason = 'budget_exhausted';
          break;
        }
        const chosen = pickWeighted(affordable, rng);
        placements.push({
          instanceId: fm.instanceId,
          roomId: fm.room.id,
          markerId: fm.marker.id,
          markerKind: fm.marker.kind,
          ruleId: rule.id,
          tableId: table.id,
          refId: chosen.refId,
          cost: chosen.cost,
          x: fm.x,
          y: fm.y,
        });
        used += chosen.cost;
        ruleSpend.set(rule.id, spentByRule + chosen.cost);
        made++;
      }
      if (made === 0) unfilled.push({ instanceId: fm.instanceId, markerId: fm.marker.id, reason });
    }
  }

  for (const fm of markers) {
    const mkey = `${fm.instanceId}:${fm.marker.id}`;
    if (!claimed.has(mkey) && (fm.marker.kind === 'spawn' || fm.marker.kind === 'loot')) {
      unfilled.push({ instanceId: fm.instanceId, markerId: fm.marker.id, reason: 'no_rule' });
    }
  }

  let shrinePlacements: ShrinePlacement[] | undefined;
  if (input.shrinePlacement) {
    const shrineTable = tablesById.get(input.shrinePlacement.tableId);
    const reachable = reachableInstances(input.floor);
    const reachableRooms = input.floor.rooms
      .filter((r) => reachable.has(r.instanceId))
      .sort((a, b) => a.instanceId.localeCompare(b.instanceId, undefined, { numeric: true }));

    // Prefer reachable non-start, non-end rooms first; fall back to any reachable room.
    const preferred = reachableRooms.filter((r) => r.role !== 'start' && r.role !== 'end');
    const fallback = reachableRooms.filter((r) => r.role === 'start' || r.role === 'end');
    const orderedCandidates = [...preferred, ...fallback];

    const wantShrines = Math.min(
      orderedCandidates.length,
      Math.max(1, input.shrinePlacement.minPerFloor) + Math.max(0, input.shrinePlacement.extraShrines ?? 0),
    );
    shrinePlacements = [];
    if (shrineTable && shrineTable.entries.length > 0 && wantShrines > 0) {
      const shrineRng = new SeededRng(hashSeed(`${seedUsed}:${input.floor.seedUsed}:shrines:${shrineTable.id}`));
      const pool = shrineRng.shuffle(preferred).concat(shrineRng.shuffle(fallback));
      for (let i = 0; i < wantShrines; i += 1) {
        const roomSlot = pool[i];
        const chosen = pickWeighted(shrineTable.entries, shrineRng);
        shrinePlacements.push({
          instanceId: roomSlot.instanceId,
          roomId: roomSlot.roomId,
          shrineId: chosen.refId,
          tableId: shrineTable.id,
        });
      }
      shrinePlacements.sort((a, b) => a.instanceId.localeCompare(b.instanceId, undefined, { numeric: true }));
    }
  }

  return {
    schemaVersion: LEVEL_SCHEMA_VERSION,
    floor: input.floor,
    seed: input.seed,
    seedUsed,
    placements,
    unfilled,
    ...(shrinePlacements !== undefined ? { shrinePlacements } : {}),
    budget: {
      total: totalBudget,
      used,
      remaining: Math.max(0, totalBudget - used),
      usage: totalBudget > 0 ? used / totalBudget : 0,
    },
  };
}
