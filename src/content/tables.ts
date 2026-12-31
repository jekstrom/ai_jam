import { SeededRng, hashSeed } from '../engine/rng.ts';
import type { ContentId } from './ids.ts';
import type { WeightedTable, WeightedTableEntry } from './schemas.ts';

export interface TableSampleOptions {
  seed: number | string;
  count?: number;
  budget?: number;
  tier?: number;
  allowDuplicates?: boolean;
}

export interface TableSamplePick {
  refId: ContentId;
  cost: number;
  weight: number;
}

export interface TableSampleResult {
  tableId: string;
  seedUsed: number;
  picks: TableSamplePick[];
  totalCost: number;
  remainingBudget: number | null;
}

function pickWeightedIndex(entries: readonly WeightedTableEntry[], rng: SeededRng): number {
  let totalWeight = 0;
  for (const e of entries) totalWeight += e.weight;
  let roll = rng.nextFloat() * totalWeight;
  for (let i = 0; i < entries.length; i++) {
    roll -= entries[i].weight;
    if (roll < 0) return i;
  }
  return entries.length - 1;
}

export function sampleWeightedTable(
  table: WeightedTable,
  options: TableSampleOptions,
): TableSampleResult {
  const seedUsed = typeof options.seed === 'string' ? hashSeed(options.seed) : options.seed >>> 0;
  const rng = new SeededRng(seedUsed);
  const allowDuplicates = options.allowDuplicates ?? true;
  const budget = options.budget ?? table.defaultBudget;
  const maxCount = options.count ?? (budget !== undefined ? Number.MAX_SAFE_INTEGER : 1);

  const tierFiltered = table.entries.filter((entry) => {
    if (options.tier === undefined) return true;
    if (entry.minTier !== undefined && options.tier < entry.minTier) return false;
    if (entry.maxTier !== undefined && options.tier > entry.maxTier) return false;
    return true;
  });

  const pool = [...tierFiltered];
  const picks: TableSamplePick[] = [];
  let totalCost = 0;
  let remainingBudget = budget !== undefined ? budget : null;

  while (picks.length < maxCount && pool.length > 0) {
    const budgetCap = remainingBudget;
    const eligible =
      budgetCap === null
        ? pool
        : pool.filter((entry) => entry.cost <= budgetCap);
    if (eligible.length === 0) break;

    const idx = pickWeightedIndex(eligible, rng);
    const chosen = eligible[idx];
    picks.push({ refId: chosen.refId, cost: chosen.cost, weight: chosen.weight });
    totalCost += chosen.cost;

    if (remainingBudget !== null) {
      remainingBudget = Math.max(0, remainingBudget - chosen.cost);
      // Guard against infinite loops if cost is 0 and count wasn't explicitly set.
      if (chosen.cost === 0 && options.count === undefined) {
        const poolIndex = pool.indexOf(chosen);
        if (poolIndex >= 0) pool.splice(poolIndex, 1);
        continue;
      }
    }

    if (!allowDuplicates) {
      const poolIndex = pool.indexOf(chosen);
      if (poolIndex >= 0) pool.splice(poolIndex, 1);
    }
  }

  return {
    tableId: table.id,
    seedUsed,
    picks,
    totalCost,
    remainingBudget,
  };
}
