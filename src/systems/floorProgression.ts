/**
 * Branching Floor Map, Host Map Drives, Willpower/Suspicion Whispers,
 * 4 Directional Blade Sockets (Pommel -> Crossguard -> Edge -> Tip),
 * Post-Fight 1-of-3 Rune Rewards, Campfires & Shrines for live playable runs.
 */
import { fromNumber } from '../game/core/bigNum.ts';
import type { AllHostClassId, FightEnemyConfig } from '../game/core/fightContentAdapter.ts';
import {
  DEFAULT_ACID_OOZE,
  DEFAULT_BARROW_THRALL_ROOM_1,
  DEFAULT_GRAVE_GOBLIN,
} from '../game/core/fightContentAdapter.ts';

export type BladeSocketId = 'pommel' | 'crossguard' | 'edge' | 'tip';

export interface BladeRuneDef {
  readonly id: string;
  readonly name: string;
  readonly socket: BladeSocketId;
  readonly icon: string;
  readonly summary: string;
  /** Optional native fightResolver edgeRuneId if this rune hooks directly into edge math. */
  readonly nativeEdgeRuneId?: 'rune_warrior_whetstone' | 'rune_thief_twin' | 'rune_sorceress_echo';
  /** Immediate run-bag / stat payload applied when socketed. */
  readonly immediateEffect?: {
    addHydraDice?: number;
    addStandardDice?: number;
    steelRepair?: number;
    addFacesAllDice?: number;
    healHost?: number;
  };
}

export const BLADE_RUNE_CATALOG: readonly BladeRuneDef[] = [
  // --- POMMEL (Passive / Bag Growth) ---
  {
    id: 'pommel_hydra_brood',
    name: 'Hydra Brood',
    socket: 'pommel',
    icon: '🐍',
    summary: 'Add +1 Hydra d6 into your Dice Bag (clones N copies of the next die).',
    immediateEffect: { addHydraDice: 1 },
  },
  {
    id: 'pommel_median_memory',
    name: 'Median Memory',
    socket: 'pommel',
    icon: '🎲',
    summary: 'Add +2 Memory d6 dice to your Bag and +1 face to all dice.',
    immediateEffect: { addStandardDice: 2, addFacesAllDice: 1 },
  },
  {
    id: 'pommel_oath_iron',
    name: 'Quenched Oath',
    socket: 'pommel',
    icon: '⚒',
    summary: 'Restore +4 Pip Steel durability and add +1 d6 to your Bag.',
    immediateEffect: { steelRepair: 4, addStandardDice: 1 },
  },
  // --- CROSSGUARD (Parry Triggers) ---
  {
    id: 'crossguard_temper',
    name: 'Temper',
    socket: 'crossguard',
    icon: '🛡',
    summary: 'Parry-forged edge: +2 faces to your dice now & +2 Steel restored.',
    immediateEffect: { addFacesAllDice: 2, steelRepair: 2 },
  },
  {
    id: 'crossguard_chapel_ward',
    name: 'Chapel Ward',
    socket: 'crossguard',
    icon: '✝',
    summary: 'Hardens guard: restores +5 Pip Steel durability immediately.',
    immediateEffect: { steelRepair: 5 },
  },
  // --- EDGE (Attack Triggers) ---
  {
    id: 'rune_warrior_whetstone',
    name: 'Whetstone',
    socket: 'edge',
    icon: '⚔',
    summary: 'Each die that hits permanently gains +1 face (up to 6 gains per fight).',
    nativeEdgeRuneId: 'rune_warrior_whetstone',
  },
  {
    id: 'rune_thief_twin',
    name: 'Twin Memory',
    socket: 'edge',
    icon: '♊',
    summary: 'Rolling 5+ on your leftmost Attack die copies a new die into your Bag.',
    nativeEdgeRuneId: 'rune_thief_twin',
  },
  {
    id: 'rune_sorceress_echo',
    name: 'Echoing Pip',
    socket: 'edge',
    icon: '✦',
    summary: 'Your leftmost Attack die echoes its rolled damage a second time.',
    nativeEdgeRuneId: 'rune_sorceress_echo',
  },
  // --- TIP (Finisher) ---
  {
    id: 'tip_crucible',
    name: 'Crucible Tip',
    socket: 'tip',
    icon: '🔥',
    summary: 'Superheats your pool: +2 faces to every die in your Bag.',
    immediateEffect: { addFacesAllDice: 2 },
  },
  {
    id: 'tip_blood_harvest',
    name: 'Blood Harvest',
    socket: 'tip',
    icon: '🩸',
    summary: 'Siphons enemy vitality: heals your Host +5 HP and adds +1 d6.',
    immediateEffect: { healHost: 5, addStandardDice: 1 },
  },
];

export type MapRoomKind = 'fight' | 'elite' | 'boss' | 'campfire' | 'shrine';

export interface FloorMapOption {
  readonly id: string;
  readonly roomIndex: number; // 1..5
  readonly branch: 'A' | 'B';
  readonly kind: MapRoomKind;
  readonly title: string;
  readonly subtitle: string;
  readonly enemyConfig?: FightEnemyConfig;
}

export interface FloorRunProgress {
  floor: number;
  currentRoomIndex: number; // 1..5
  clearedRooms: number[];
  sockets: Record<BladeSocketId, BladeRuneDef | null>;
  willpower: number;
  maxWillpower: number;
  suspicion: number;
  maxSuspicion: number;
  alignment: number; // -10 (Devour) .. +10 (Vow)
  hostXp: number;
  hostLevel: number;
  offeredRunes: BladeRuneDef[];
  activeOverlay: 'none' | 'rune_reward' | 'floor_map' | 'campfire' | 'shrine' | 'floor_clear';
}

const ELITE_RAIDER_CONFIG: FightEnemyConfig = {
  id: 'enemy_barrow_captain',
  name: 'Barrow Captain',
  maxHp: fromNumber(68),
  target: 'host',
  intentCycle: [
    { name: 'Cleave', amount: fromNumber(6), telegraph: 'heavy', warning: 'HEAVY BLOW' },
    { name: 'Guard Break', amount: fromNumber(5), telegraph: 'strike', warning: null },
    { name: 'Execution', amount: fromNumber(10), telegraph: 'leap', warning: 'LETHAL NEXT' },
  ],
};

const FLOOR1_BOSS_CONFIG: FightEnemyConfig = {
  id: 'enemy_barrow_keeper',
  name: 'The Barrow Keeper',
  maxHp: fromNumber(95),
  target: 'host',
  intentCycle: [
    { name: 'Tomb Sweep', amount: fromNumber(7), telegraph: 'heavy', warning: null },
    { name: 'Rust Curse', amount: fromNumber(4), telegraph: 'hiss', warning: 'CORRODES' },
    { name: 'Sovereign Slam', amount: fromNumber(11), telegraph: 'leap', warning: 'CRUSHING BLOW' },
  ],
};

/** Returns the 1 or 2 branching room choices for the given roomIndex (1..5). */
export function getRoomOptionsForStep(roomIndex: number): readonly FloorMapOption[] {
  switch (roomIndex) {
    case 1:
      return [
        {
          id: 'r1_forest',
          roomIndex: 1,
          branch: 'A',
          kind: 'fight',
          title: 'Dark Forest Pathway',
          subtitle: 'Grave Goblin · 45 HP',
          enemyConfig: DEFAULT_GRAVE_GOBLIN,
        },
      ];
    case 2:
      return [
        {
          id: 'r2_thrall',
          roomIndex: 2,
          branch: 'A',
          kind: 'fight',
          title: 'Barrow Ambush',
          subtitle: 'Barrow Thrall · 36 HP · +Rune & XP',
          enemyConfig: DEFAULT_BARROW_THRALL_ROOM_1,
        },
        {
          id: 'r2_campfire',
          roomIndex: 2,
          branch: 'B',
          kind: 'campfire',
          title: 'Smoldering Campfire',
          subtitle: 'Heal Host HP or Temper Dice (No Steel repair)',
        },
      ];
    case 3:
      return [
        {
          id: 'r3_acid',
          roomIndex: 3,
          branch: 'A',
          kind: 'fight',
          title: 'Oozing Crossroads',
          subtitle: 'Acid Ooze · 30 HP · HITS PIP STEEL!',
          enemyConfig: DEFAULT_ACID_OOZE,
        },
        {
          id: 'r3_shrine',
          roomIndex: 3,
          branch: 'B',
          kind: 'shrine',
          title: 'Shrine of Mercy',
          subtitle: 'Vow (+1) or Devour (−1) Alignment Choice',
        },
      ];
    case 4:
      return [
        {
          id: 'r4_elite',
          roomIndex: 4,
          branch: 'A',
          kind: 'elite',
          title: 'Crypt Watchpost',
          subtitle: 'Barrow Captain · 68 HP · Elite Rune Reward',
          enemyConfig: ELITE_RAIDER_CONFIG,
        },
        {
          id: 'r4_campfire',
          roomIndex: 4,
          branch: 'B',
          kind: 'campfire',
          title: 'Ashen Hollow',
          subtitle: 'Rest before the Barrow Keeper',
        },
      ];
    default:
      return [
        {
          id: 'r5_boss',
          roomIndex: 5,
          branch: 'A',
          kind: 'boss',
          title: 'Barrow Keeper’s Gate',
          subtitle: 'FLOOR 1 BOSS · 95 HP',
          enemyConfig: FLOOR1_BOSS_CONFIG,
        },
      ];
  }
}

/**
 * Determines which branch the Host's Map Drive naturally prefers:
 * - Warrior: seeks Fights / Elites
 * - Thief: seeks Campfires / opportunistic safe rooms
 * - Ranger: seeks Campfires
 * - Sorceress: seeks Shrines (then Fights)
 */
export function preferredBranchForHost(
  hostClass: AllHostClassId,
  options: readonly FloorMapOption[],
): 'A' | 'B' {
  if (options.length <= 1) return options[0]?.branch ?? 'A';
  const b = options[1];
  if (hostClass === 'warrior') {
    return options[0].kind === 'fight' || options[0].kind === 'elite' ? 'A' : 'B';
  }
  if (hostClass === 'sorceress') {
    return b.kind === 'shrine' ? 'B' : 'A';
  }
  // Thief & Ranger lean toward Campfire/Shrine when offered
  return b.kind === 'campfire' || b.kind === 'shrine' ? 'B' : 'A';
}

export function createInitialFloorProgress(): FloorRunProgress {
  return {
    floor: 1,
    currentRoomIndex: 1,
    clearedRooms: [],
    sockets: {
      pommel: null,
      crossguard: null,
      edge: null,
      tip: null,
    },
    willpower: 2,
    maxWillpower: 3,
    suspicion: 0,
    maxSuspicion: 3,
    alignment: 0,
    hostXp: 0,
    hostLevel: 1,
    offeredRunes: [],
    activeOverlay: 'none',
  };
}

/** Deterministically drafts 3 distinct runes across different sockets for post-fight selection. */
export function draftThreeRunes(seed: number, roomIndex: number, sockets: Record<BladeSocketId, BladeRuneDef | null>): BladeRuneDef[] {
  const alreadyEquipped = new Set(
    Object.values(sockets)
      .filter((r): r is BladeRuneDef => r !== null)
      .map((r) => r.id),
  );
  const pool = BLADE_RUNE_CATALOG.filter((r) => !alreadyEquipped.has(r.id));
  const candidates = pool.length >= 3 ? pool.slice() : BLADE_RUNE_CATALOG.slice();
  let s = ((seed * 1664525) ^ (roomIndex * 1013904223) ^ 0x51a7) >>> 0;
  const picks: BladeRuneDef[] = [];
  while (picks.length < 3 && candidates.length > 0) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    const idx = s % candidates.length;
    picks.push(candidates[idx]);
    candidates.splice(idx, 1);
  }
  return picks;
}

export function alignmentLabel(alignment: number): string {
  if (alignment >= 3) return `Vow (+${alignment.toFixed(1)})`;
  if (alignment <= -3) return `Devour (${alignment.toFixed(1)})`;
  return `Balanced (${alignment >= 0 ? '+' : ''}${alignment.toFixed(1)})`;
}
