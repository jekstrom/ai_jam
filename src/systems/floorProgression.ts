/**
 * Branching Floor Map, Host Map Drives, Willpower/Suspicion Whispers,
 * 4 Directional Blade Sockets (Pommel -> Crossguard -> Edge -> Tip),
 * Post-Fight 1-of-3 Rune Rewards, Campfires & Shrines for live playable runs.
 */
import { fromNumber } from '../game/core/bigNum.ts';
import type { AllHostClassId, FightEnemyConfig, GhostPassiveId, HostClassId } from '../game/core/fightContentAdapter.ts';
import {
  DEFAULT_ACID_OOZE,
  DEFAULT_GRAVE_GOBLIN,
} from '../game/core/fightContentAdapter.ts';
import type { GuardId } from '../game/core/guards.ts';
import {
  awardHostXp,
  ghostTraitTierForLevel,
  xpForWonFight,
  xpToNextLevel,
  type GhostTraitTier,
} from '../game/core/runProgression.ts';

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
    addCustomDice?: ReadonlyArray<{ faces: number; kind?: 'standard' | 'hydra' }>;
    doubleTopDiceCount?: number;
    steelRepair?: number;
    addMaxSteel?: number;
    addFacesAllDice?: number;
    healHost?: number;
    addHostMaxHp?: number;
    addBladeHeat?: number;
    restoreWillpower?: number;
    calmSuspicion?: number;
  };
}

export const BLADE_RUNE_CATALOG: readonly BladeRuneDef[] = [
  // --- POMMEL (6 Runes: Bag Growth, Heavy Dice & Willpower) ---
  {
    id: 'pommel_hydra_brood',
    name: 'Hydra Brood',
    socket: 'pommel',
    icon: 'HYD',
    summary: 'Etch +1 Hydra d6 into Pip’s Bag (clones N copies of the next die to its right).',
    immediateEffect: { addHydraDice: 1 },
  },
  {
    id: 'pommel_median_memory',
    name: 'Median Memory',
    socket: 'pommel',
    icon: 'BAG',
    summary: 'Add +2 Memory d6 dice into your Bag and forge +1 face onto every die.',
    immediateEffect: { addStandardDice: 2, addFacesAllDice: 1 },
  },
  {
    id: 'pommel_oath_iron',
    name: 'Quenched Oath',
    socket: 'pommel',
    icon: 'FRG',
    summary: 'Restore +4 Pip Steel durability and add +1 d6 into your Bag.',
    immediateEffect: { steelRepair: 4, addStandardDice: 1 },
  },
  {
    id: 'pommel_obsidian_core',
    name: 'Obsidian Core',
    socket: 'pommel',
    icon: 'OBS',
    summary: 'Forge a heavy d12 monolith shard directly into your Bag (+2 Blade Heat).',
    immediateEffect: { addCustomDice: [{ faces: 12 }], addBladeHeat: 2 },
  },
  {
    id: 'pommel_scribes_weight',
    name: 'Scribe’s Weight',
    socket: 'pommel',
    icon: 'SCR',
    summary: 'Etch two crisp d8 dice into your Bag and restore +1 Willpower.',
    immediateEffect: { addCustomDice: [{ faces: 8 }, { faces: 8 }], restoreWillpower: 1 },
  },
  {
    id: 'pommel_ember_cap',
    name: 'Ember Cap',
    socket: 'pommel',
    icon: 'EMB',
    summary: 'Stoke +4 Blade Heat for your next strike and add +1 d8 into your Bag.',
    immediateEffect: { addBladeHeat: 4, addCustomDice: [{ faces: 8 }] },
  },

  // --- CROSSGUARD (6 Runes: Steel, Parrying & Vessel Endurance) ---
  {
    id: 'crossguard_temper',
    name: 'Temper',
    socket: 'crossguard',
    icon: 'WRD',
    summary: 'Parry-forged steel: +2 faces to every die in your Bag and +2 Steel restored.',
    immediateEffect: { addFacesAllDice: 2, steelRepair: 2 },
  },
  {
    id: 'crossguard_chapel_ward',
    name: 'Chapel Ward',
    socket: 'crossguard',
    icon: 'VOW',
    summary: 'Reinforce the crossguard: +2 Max Steel and restore +5 Pip Steel immediately.',
    immediateEffect: { addMaxSteel: 2, steelRepair: 5 },
  },
  {
    id: 'crossguard_iron_ribs',
    name: 'Iron Ribs',
    socket: 'crossguard',
    icon: 'RIB',
    summary: 'Fortify your vessel (+4 Host Max HP) and add a stalwart d10 to your Bag.',
    immediateEffect: { addHostMaxHp: 4, addCustomDice: [{ faces: 10 }] },
  },
  {
    id: 'crossguard_calm_hymn',
    name: 'Quiet Hilt',
    socket: 'crossguard',
    icon: 'HMN',
    summary: 'Soothe the carrier: −2 Suspicion, +1 Willpower, and +3 Steel repaired.',
    immediateEffect: { calmSuspicion: 2, restoreWillpower: 1, steelRepair: 3 },
  },
  {
    id: 'crossguard_vengeance_coil',
    name: 'Vengeance Coil',
    socket: 'crossguard',
    icon: 'VNG',
    summary: 'Charge +5 Blade Heat into the fuller and add +1 Hydra d6 to your Bag.',
    immediateEffect: { addBladeHeat: 5, addHydraDice: 1 },
  },
  {
    id: 'crossguard_bastion_plate',
    name: 'Bastion Plate',
    socket: 'crossguard',
    icon: 'BST',
    summary: 'Add +3 Max Steel, +3 Steel repaired, and +1 d8 to bolster your Parry tray.',
    immediateEffect: { addMaxSteel: 3, steelRepair: 3, addCustomDice: [{ faces: 8 }] },
  },

  // --- EDGE (6 Runes: Combat Strike & Face-Growth Engines) ---
  {
    id: 'rune_warrior_whetstone',
    name: 'Whetstone',
    socket: 'edge',
    icon: 'EDG',
    summary: 'Each Attack die that hits permanently gains +1 face (up to 6 gains per fight).',
    nativeEdgeRuneId: 'rune_warrior_whetstone',
  },
  {
    id: 'rune_thief_twin',
    name: 'Twin Memory',
    socket: 'edge',
    icon: 'TWN',
    summary: 'Rolling 5+ on your leftmost Attack die copies a new die into your Bag.',
    nativeEdgeRuneId: 'rune_thief_twin',
  },
  {
    id: 'rune_sorceress_echo',
    name: 'Echoing Pip',
    socket: 'edge',
    icon: 'ARC',
    summary: 'Your leftmost Attack die echoes its rolled damage a second time.',
    nativeEdgeRuneId: 'rune_sorceress_echo',
  },
  {
    id: 'edge_serrated_tooth',
    name: 'Serrated Tooth',
    socket: 'edge',
    icon: 'SER',
    summary: 'Whetstone edge (+1 face per hit) plus etch a jagged d10 directly into your Bag.',
    nativeEdgeRuneId: 'rune_warrior_whetstone',
    immediateEffect: { addCustomDice: [{ faces: 10 }] },
  },
  {
    id: 'edge_mirror_fuller',
    name: 'Mirror Fuller',
    socket: 'edge',
    icon: 'MIR',
    summary: 'Echoes your leftmost Attack die twice and adds +1 d8 into your Bag.',
    nativeEdgeRuneId: 'rune_sorceress_echo',
    immediateEffect: { addCustomDice: [{ faces: 8 }] },
  },
  {
    id: 'edge_split_vein',
    name: 'Split Vein',
    socket: 'edge',
    icon: 'SPL',
    summary: 'Copies leftmost Attack die on 5+ and spawns +1 Hydra d6 into your Bag.',
    nativeEdgeRuneId: 'rune_thief_twin',
    immediateEffect: { addHydraDice: 1 },
  },

  // --- TIP (6 Runes: Finishers, Face Doubling & Escalation) ---
  {
    id: 'tip_crucible',
    name: 'Crucible Tip',
    socket: 'tip',
    icon: 'HT',
    summary: 'Superheats your pool: permanently add +2 faces to every die in your Bag.',
    immediateEffect: { addFacesAllDice: 2 },
  },
  {
    id: 'tip_blood_harvest',
    name: 'Blood Harvest',
    socket: 'tip',
    icon: 'BLD',
    summary: 'Siphons enemy vitality: heal your Host +6 HP and add +1 d8 into your Bag.',
    immediateEffect: { healHost: 6, addCustomDice: [{ faces: 8 }] },
  },
  {
    id: 'tip_chaos_spire',
    name: 'Chaos Spire',
    socket: 'tip',
    icon: 'CHS',
    summary: 'Double the faces on your 2 largest dice in the Bag (d6 → d12 → d24).',
    immediateEffect: { doubleTopDiceCount: 2 },
  },
  {
    id: 'tip_titan_point',
    name: 'Titan Point',
    socket: 'tip',
    icon: 'TTN',
    summary: 'Carve a massive d20 war-die into Pip’s Bag and stoke +3 Blade Heat.',
    immediateEffect: { addCustomDice: [{ faces: 20 }], addBladeHeat: 3 },
  },
  {
    id: 'tip_hydra_fang',
    name: 'Hydra Fang',
    socket: 'tip',
    icon: 'FNG',
    summary: 'Etch an upgraded Hydra d8 directly into your Bag (clones up to 8 dice!).',
    immediateEffect: { addCustomDice: [{ faces: 8, kind: 'hydra' }] },
  },
  {
    id: 'tip_singularity_needle',
    name: 'Singularity Needle',
    socket: 'tip',
    icon: 'SNG',
    summary: 'Double your top die’s faces and add +2 standard dice to fuel the avalanche.',
    immediateEffect: { doubleTopDiceCount: 1, addStandardDice: 2 },
  },
];

export type MapRoomKind = 'fight' | 'elite' | 'boss' | 'campfire' | 'shrine';
export type ShrineKind = 'mercy' | 'release' | 'altar' | 'forge_saint' | 'whisper_well';

export const SHRINE_TITLES: Readonly<Record<ShrineKind, string>> = {
  mercy: 'Shrine of Mercy',
  release: 'Shrine of Release',
  altar: 'Sanctum Altar',
  forge_saint: 'Forge-Saint Shrine',
  whisper_well: 'Whisper Well',
};

const SHRINE_ORDER: readonly ShrineKind[] = [
  'mercy',
  'release',
  'altar',
  'forge_saint',
  'whisper_well',
];

export function pickShrineKindForRoom(floor: number, roomIndex: number, seed = 1): ShrineKind {
  const idx = Math.abs((floor - 1) * 2 + (roomIndex === 2 ? 1 : 0) + (seed % 5)) % SHRINE_ORDER.length;
  return SHRINE_ORDER[idx];
}

export interface FloorMapOption {
  readonly id: string;
  readonly roomIndex: number; // 1..5
  readonly branch: 'A' | 'B';
  readonly kind: MapRoomKind;
  readonly shrineKind?: ShrineKind;
  readonly title: string;
  readonly subtitle: string;
  readonly enemyConfig?: FightEnemyConfig;
}

export interface InheritedGhostTrait {
  readonly passiveId: GhostPassiveId;
  readonly name: string;
  readonly summary: string;
  readonly sourceHostName: string;
  readonly sourceClassId: AllHostClassId;
  readonly sourceLevel: number;
  readonly tier: GhostTraitTier;
  readonly stacks: number;
}

export interface FloorModeCandidate {
  readonly id: string;
  readonly classId: HostClassId;
  readonly name: string;
  readonly level: number;
  readonly maxHp: number;
  readonly ego: number;
  readonly driveLabel: string;
  readonly ghostPreview: string;
}

export interface LevelUpNotice {
  readonly hostName: string;
  readonly newLevel: number;
  readonly xpGained: number;
  readonly levelsGained: number;
  readonly hpGained: number;
  readonly handSizeBonus: boolean;
}

export const MAX_RUN_FLOORS = 9;

export interface GuardForgeNotice {
  readonly floor: number;
  readonly guardId: GuardId;
  readonly title: string;
  readonly effect: string;
  readonly steelRepaired: number;
}

export interface RunEndingInfo {
  readonly kind: 'good' | 'mixed' | 'evil';
  readonly title: string;
  readonly narration: string;
  readonly guardTitle: string;
}

export interface FloorRunProgress {
  floor: number; // 1..9 (Act 1: 1-3, Act 2: 4-6, Act 3: 7-9)
  currentRoomIndex: number; // 1..5
  clearedRooms: number[];
  sockets: Record<BladeSocketId, BladeRuneDef | null>;
  guardId: GuardId;
  lastGuardForge: GuardForgeNotice | null;
  monolithUnlocked: boolean;
  monolithUsedThisFight: boolean;
  monolithArmed: boolean;
  jackpotAvailableThisFloor: boolean;
  willpower: number;
  maxWillpower: number;
  suspicion: number;
  maxSuspicion: number;
  alignment: number; // -10 (Devour) .. +10 (Vow)
  hostXp: number;
  hostXpToNext: number;
  hostLevel: number;
  hostBaseMaxHp: number;
  deathNotches: number;
  ghostTraits: InheritedGhostTrait[];
  floorModeCandidates: FloorModeCandidate[];
  lastFallenHostName: string | null;
  lastFallenTrait: InheritedGhostTrait | null;
  lastLevelUp: LevelUpNotice | null;
  offeredRunes: BladeRuneDef[];
  activeShrineKind: ShrineKind;
  boundHost: boolean;
  extraShrineNextFloor: boolean;
  extraShrineThisFloor: boolean;
  activeOverlay:
    | 'none'
    | 'rune_reward'
    | 'floor_map'
    | 'campfire'
    | 'shrine'
    | 'floor_mode'
    | 'guard_forge'
    | 'floor_clear'
    | 'run_ending';
}

export function getActForFloor(floor: number): { act: 1 | 2 | 3; name: string } {
  if (floor <= 3) return { act: 1, name: 'Rust & Spark' };
  if (floor <= 6) return { act: 2, name: 'The Forge' };
  return { act: 3, name: 'Singularity' };
}

export function getGuardDisplay(guardId: GuardId): { title: string; effect: string; icon: string } {
  switch (guardId) {
    case 'guard_chapel_cross':
      return {
        title: 'Chapel Cross',
        effect: 'Vow Guard: each parry puts 1 less damage on Pip’s Steel (min 0).',
        icon: 'VOW',
      };
    case 'guard_coiled_serpents':
      return {
        title: 'Coiled Serpents',
        effect: 'Devour Guard: damage reaching Pip’s Steel builds 2× Blade Heat.',
        icon: 'HYD',
      };
    case 'guard_nightbird_wings':
      return {
        title: 'Night-Bird Wings',
        effect: 'Twilight Guard: Floor Mode offers 4 candidate vessels instead of 3.',
        icon: 'WNG',
      };
    default:
      return {
        title: 'Plain Guard',
        effect: 'Unforged iron crossguard (transforms at Floor 4 & Floor 7 Forges).',
        icon: 'EDG',
      };
  }
}

function scaleEnemyForFloor(base: FightEnemyConfig, floor: number, nameOverride?: string): FightEnemyConfig {
  const f = Math.max(1, Math.trunc(floor));
  if (f === 1 && !nameOverride) return base;
  // Smooth exponential HP & linear-plus intent scaling across Floors 1..9
  const hpMult = Math.pow(1.42, f - 1);
  const dmgAdd = Math.floor((f - 1) * 1.6);
  const scaledHp = Math.max(1, Math.round(Number(base.maxHp.mantissa * Math.pow(10, base.maxHp.exp10)) * hpMult));
  return {
    ...base,
    id: `${base.id}_f${f}`,
    name: nameOverride ?? base.name,
    maxHp: fromNumber(scaledHp),
    intentCycle: base.intentCycle.map((it) => {
      const rawAmt = Math.round(it.amount.mantissa * Math.pow(10, it.amount.exp10));
      return {
        ...it,
        amount: fromNumber(rawAmt + dmgAdd),
      };
    }),
  };
}

const BRAMBLE_STALKER_CONFIG: FightEnemyConfig = {
  id: 'enemy_bramble_stalker',
  name: 'Bramble Stalker',
  maxHp: fromNumber(42),
  target: 'host',
  effects: { thorns: 2 },
  intentCycle: [
    { name: 'Barbed Rend', amount: fromNumber(4), telegraph: 'strike', warning: 'BLEED +2', effect: { bleed: 2 } },
    { name: 'Double Lash', amount: fromNumber(3), telegraph: 'heavy', warning: '2 HITS', effect: { multiHit: 2 } },
    { name: 'Briar Surge', amount: fromNumber(5), telegraph: 'leap', warning: 'SIPHON +3', effect: { siphonHeal: 3 } },
  ],
};

const GLASS_GOLEM_CONFIG: FightEnemyConfig = {
  id: 'enemy_glass_golem',
  name: 'Glass Golem',
  maxHp: fromNumber(38),
  target: 'host',
  effects: { glassShield: 6 },
  intentCycle: [
    { name: 'Prism Slam', amount: fromNumber(5), telegraph: 'heavy', warning: 'SHATTER BARRIER' },
    { name: 'Refract', amount: fromNumber(3), telegraph: 'hiss', warning: 'FORTIFY +6', effect: { fortifyArmor: 6 } },
    { name: 'Shard Volley', amount: fromNumber(3), telegraph: 'leap', warning: '2 HITS', effect: { multiHit: 2 } },
  ],
};

const ACID_OOZE_RICH_CONFIG: FightEnemyConfig = {
  ...DEFAULT_ACID_OOZE,
  intentCycle: [
    { name: 'Acid Splash', amount: fromNumber(2), telegraph: 'hiss', warning: 'MELTS STEEL', effect: { acidSteel: 1 } },
    { name: 'Corrode Edge', amount: fromNumber(2), telegraph: 'hiss', warning: 'RUSTS -1 FACE', effect: { rustFace: 1 } },
    { name: 'Caustic Surge', amount: fromNumber(3), telegraph: 'heavy', warning: 'HEAVY ACID', effect: { acidSteel: 1 } },
  ],
};

const ELITE_RAIDER_CONFIG: FightEnemyConfig = {
  id: 'enemy_barrow_captain',
  name: 'Barrow Captain',
  maxHp: fromNumber(68),
  target: 'host',
  effects: { flatArmor: 2 },
  intentCycle: [
    { name: 'Iron Wall', amount: fromNumber(5), telegraph: 'heavy', warning: 'FORTIFY +8', effect: { fortifyArmor: 8 } },
    { name: 'Twin Cleave', amount: fromNumber(4), telegraph: 'strike', warning: '2 HITS', effect: { multiHit: 2 } },
    { name: 'Execution', amount: fromNumber(9), telegraph: 'leap', warning: 'BLEED +2', effect: { bleed: 2 } },
  ],
};

const FLOOR1_BOSS_CONFIG: FightEnemyConfig = {
  id: 'enemy_barrow_keeper',
  name: 'The Barrow Keeper',
  maxHp: fromNumber(95),
  target: 'host',
  effects: { flatArmor: 2, regenPerTurn: 3 },
  intentCycle: [
    { name: 'Tomb Sweep', amount: fromNumber(4), telegraph: 'heavy', warning: '2 HITS', effect: { multiHit: 2 } },
    { name: 'Rust Curse', amount: fromNumber(4), telegraph: 'hiss', warning: 'ACID + RUST', effect: { acidSteel: 2, rustFace: 1 } },
    { name: 'Sovereign Drain', amount: fromNumber(9), telegraph: 'leap', warning: 'SIPHON +6', effect: { siphonHeal: 6, bleed: 2 } },
  ],
};

/** Returns the 1 or 2 branching room choices for the given roomIndex (1..5) and floor (1..9). */
export function getRoomOptionsForStep(
  roomIndex: number,
  floor = 1,
  options?: { extraShrine?: boolean; seed?: number },
): readonly FloorMapOption[] {
  const act = getActForFloor(floor).act;
  const f1Name = act === 1 ? 'Dark Forest Pathway' : act === 2 ? 'Slag-Iron Causeway' : 'Rift-Torn Approach';
  const f1EnemyName = act === 1 ? 'Grave Goblin' : act === 2 ? 'Cinder Hound' : 'Void Stalker';
  const f2EnemyName = act === 1 ? 'Bramble Stalker' : act === 2 ? 'Glass Golem' : 'Oathbreaker Shade';
  const f3AcidName = act === 1 ? 'Acid Ooze' : act === 2 ? 'Crucible Slime' : 'Blight Ooze';
  const f4EliteName = act === 1 ? 'Barrow Captain' : act === 2 ? 'Forge Sentinel' : 'Throne Harbinger';
  const bossName =
    floor === 9
      ? 'The Sealed Sovereign'
      : floor === 6
        ? 'The Crucible Warden'
        : floor === 3
          ? 'Act I Barrow Lord'
          : `Floor ${floor} Keeper`;

  const e1 = scaleEnemyForFloor(DEFAULT_GRAVE_GOBLIN, floor, f1EnemyName);
  const e2Base = act === 2 ? GLASS_GOLEM_CONFIG : floor % 2 === 0 ? GLASS_GOLEM_CONFIG : BRAMBLE_STALKER_CONFIG;
  const e2 = scaleEnemyForFloor(e2Base, floor, f2EnemyName);
  const e3 = scaleEnemyForFloor(ACID_OOZE_RICH_CONFIG, floor, f3AcidName);
  const e4 = scaleEnemyForFloor(ELITE_RAIDER_CONFIG, floor, f4EliteName);
  const e5 = scaleEnemyForFloor(FLOOR1_BOSS_CONFIG, floor, bossName);

  const hpOf = (e: FightEnemyConfig) => Math.round(e.maxHp.mantissa * Math.pow(10, e.maxHp.exp10));

  switch (roomIndex) {
    case 1:
      return [
        {
          id: `f${floor}_r1`,
          roomIndex: 1,
          branch: 'A',
          kind: 'fight',
          title: f1Name,
          subtitle: `${e1.name} · ${hpOf(e1)} HP`,
          enemyConfig: e1,
        },
      ];
    case 2: {
      const extraShrine = options?.extraShrine === true;
      const r2Shrine = pickShrineKindForRoom(floor, 2, options?.seed ?? 1);
      return [
        {
          id: `f${floor}_r2_fight`,
          roomIndex: 2,
          branch: 'A',
          kind: 'fight',
          title: act === 1 ? 'Barrow Ambush' : act === 2 ? 'Anvil Choke' : 'Shattered Hall',
          subtitle: `${e2.name} · ${hpOf(e2)} HP · +Rune & XP`,
          enemyConfig: e2,
        },
        extraShrine
          ? {
              id: `f${floor}_r2_shrine`,
              roomIndex: 2,
              branch: 'B',
              kind: 'shrine',
              shrineKind: r2Shrine,
              title: SHRINE_TITLES[r2Shrine],
              subtitle: 'Awakened Sanctum',
            }
          : {
              id: `f${floor}_r2_campfire`,
              roomIndex: 2,
              branch: 'B',
              kind: 'campfire',
              title: 'Smoldering Campfire',
              subtitle: 'Heal Host HP or Temper Dice (No Steel repair)',
            },
      ];
    }
    case 3: {
      const r3Shrine = pickShrineKindForRoom(floor, 3, options?.seed ?? 1);
      return [
        {
          id: `f${floor}_r3_acid`,
          roomIndex: 3,
          branch: 'A',
          kind: 'fight',
          title: 'Oozing Crossroads',
          subtitle: `${e3.name} · ${hpOf(e3)} HP · HITS PIP STEEL!`,
          enemyConfig: e3,
        },
        {
          id: `f${floor}_r3_shrine`,
          roomIndex: 3,
          branch: 'B',
          kind: 'shrine',
          shrineKind: r3Shrine,
          title: SHRINE_TITLES[r3Shrine],
          subtitle: 'An ancient altar awaits',
        },
      ];
    }
    case 4:
      return [
        {
          id: `f${floor}_r4_elite`,
          roomIndex: 4,
          branch: 'A',
          kind: 'elite',
          title: act === 1 ? 'Crypt Watchpost' : act === 2 ? 'Furnace Bastion' : 'Sanctum Antechamber',
          subtitle: `${e4.name} · ${hpOf(e4)} HP · Elite 2× XP`,
          enemyConfig: e4,
        },
        {
          id: `f${floor}_r4_campfire`,
          roomIndex: 4,
          branch: 'B',
          kind: 'campfire',
          title: 'Ashen Hollow',
          subtitle: `Rest before ${bossName}`,
        },
      ];
    default:
      return [
        {
          id: `f${floor}_r5_boss`,
          roomIndex: 5,
          branch: 'A',
          kind: 'boss',
          title: floor === 9 ? 'The Sealed Throne' : `${bossName}’s Gate`,
          subtitle: `FLOOR ${floor} BOSS · ${hpOf(e5)} HP · 3× XP`,
          enemyConfig: e5,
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
    guardId: 'guard_plain',
    lastGuardForge: null,
    monolithUnlocked: false,
    monolithUsedThisFight: false,
    monolithArmed: false,
    jackpotAvailableThisFloor: false,
    willpower: 2,
    maxWillpower: 3,
    suspicion: 0,
    maxSuspicion: 3,
    alignment: 0,
    hostXp: 0,
    hostXpToNext: xpToNextLevel(1),
    hostLevel: 1,
    hostBaseMaxHp: 12,
    deathNotches: 0,
    ghostTraits: [],
    floorModeCandidates: [],
    lastFallenHostName: null,
    lastFallenTrait: null,
    lastLevelUp: null,
    offeredRunes: [],
    activeShrineKind: 'mercy',
    boundHost: false,
    extraShrineNextFloor: false,
    extraShrineThisFloor: false,
    activeOverlay: 'none',
  };
}

/**
 * Advances to the next floor (2..9):
 * - Refills +1 Willpower, resets room progress to Room 1
 * - Unlocks Monolith Die after clearing Floor 5 & enables Jackpot Spill from Floor 5+
 * - Triggers canonical Guard Forges at the start of Floor 4 (±3) and Floor 7 (±4)!
 */
export function advanceToNextFloorProgress(fp: FloorRunProgress): {
  guardForge: GuardForgeNotice | null;
} {
  if (fp.floor >= 5) {
    fp.monolithUnlocked = true;
  }
  fp.extraShrineThisFloor = fp.extraShrineNextFloor;
  fp.extraShrineNextFloor = false;
  fp.floor = Math.min(MAX_RUN_FLOORS, fp.floor + 1);
  fp.currentRoomIndex = 1;
  fp.clearedRooms = [];
  fp.willpower = Math.min(fp.maxWillpower, fp.willpower + 1);
  fp.jackpotAvailableThisFloor = fp.floor >= 5;
  fp.monolithUsedThisFight = false;
  fp.monolithArmed = false;
  fp.lastLevelUp = null;

  if (fp.floor === 4 || fp.floor === 7) {
    const band = fp.floor === 4 ? 3 : 4;
    const nextGuard: GuardId =
      fp.alignment >= band
        ? 'guard_chapel_cross'
        : fp.alignment <= -band
          ? 'guard_coiled_serpents'
          : 'guard_nightbird_wings';
    fp.guardId = nextGuard;
    const disp = getGuardDisplay(nextGuard);
    const notice: GuardForgeNotice = {
      floor: fp.floor,
      guardId: nextGuard,
      title: disp.title,
      effect: disp.effect,
      steelRepaired: 4,
    };
    fp.lastGuardForge = notice;
    fp.activeOverlay = 'guard_forge';
    return { guardForge: notice };
  }

  fp.lastGuardForge = null;
  fp.activeOverlay = 'floor_map';
  return { guardForge: null };
}

/** Evaluates the canonical 3 Alignment Endings after defeating the Floor 9 Final Boss. */
export function evaluateRunEnding(fp: FloorRunProgress): RunEndingInfo {
  const guardTitle = getGuardDisplay(fp.guardId).title;
  if (fp.alignment >= 4) {
    return {
      kind: 'good',
      title: 'VOW FULFILLED — THE SEALED THRONE',
      narration: 'Pip seals the throne in cold silver light, breaks the barrow’s hunger, and lets the last vessel walk free into the dawn.',
      guardTitle,
    };
  }
  if (fp.alignment <= -4) {
    return {
      kind: 'evil',
      title: 'DEVOURER ASCENDANT — THE FLOOD OF DICE',
      narration: 'Pip claims the throne through its vessel’s grip. Millions of carved bone dice spill across the realm, drowning all who stand against the blade.',
      guardTitle,
    };
  }
  return {
    kind: 'mixed',
    title: 'THE WAITING CYCLE — MIXED OATH',
    narration: 'Pip is sealed into the throne beside the fallen king. Neither saint nor devourer, the blade sleeps until another stranger reaches for the hilt.',
    guardTitle,
  };
}

const GHOST_TRAIT_META: Readonly<Record<AllHostClassId, { passiveId: GhostPassiveId; name: string; summary: string }>> = {
  warrior: {
    passiveId: 'passive_warrior_tempered',
    name: 'Tempered Ghost',
    summary: 'Blade remembers savage force (+1 Steel-forged strike power per stack)',
  },
  thief: {
    passiveId: 'passive_thief_opportunist',
    name: 'Opportunist Ghost',
    summary: 'Quick dead hands (+1 extra die drawn into Hand per stack)',
  },
  ranger: {
    passiveId: 'passive_ranger_watchful',
    name: 'Watchful Ghost',
    summary: 'Keen phantom eye (+1 bonus Memory Die on full parry per stack)',
  },
  sorceress: {
    passiveId: 'passive_sorceress_wards',
    name: 'Warded Ghost',
    summary: 'Arcane shield echo (−1 Steel lost on parry per stack)',
  },
};

function tierToStacks(tier: GhostTraitTier): number {
  switch (tier) {
    case 'legendary': return 5;
    case 'tier_4': return 4;
    case 'tier_3': return 3;
    case 'tier_2': return 2;
    default: return 1;
  }
}

/** Awards post-fight XP to the surviving Host using canonical runProgression math. */
export function grantFightXpToProgress(
  fp: FloorRunProgress,
  hostName: string,
  currentHp: number,
  currentMaxHp: number,
  roomKind: MapRoomKind,
): LevelUpNotice {
  if (fp.hostLevel === 1 && fp.hostXp === 0) {
    fp.hostBaseMaxHp = Math.max(1, currentMaxHp);
  }
  const baseXp = xpForWonFight(fp.floor);
  const mult = roomKind === 'boss' ? 3 : roomKind === 'elite' ? 2 : 1;
  const xpGained = baseXp * mult;

  const prevLevel = fp.hostLevel;
  const res = awardHostXp({
    baseMaxHp: fp.hostBaseMaxHp,
    currentHp,
    level: fp.hostLevel,
    xp: fp.hostXp,
    xpGained,
  });

  fp.hostLevel = res.level;
  fp.hostXp = res.xp;
  fp.hostXpToNext = res.xpToNext;
  const handSizeBonus = (prevLevel < 4 && res.level >= 4) || (prevLevel < 12 && res.level >= 12);

  const notice: LevelUpNotice = {
    hostName,
    newLevel: res.level,
    xpGained,
    levelsGained: res.levelsGained,
    hpGained: res.hpGained,
    handSizeBonus,
  };
  fp.lastLevelUp = notice;
  return notice;
}

/** Computes current Hand size: base 5 + Level 4/12 bonuses + Thief Ghost Trait stacks. */
export function computeHandSizeForProgress(fp: FloorRunProgress): number {
  let size = 5;
  if (fp.hostLevel >= 4) size += 1;
  if (fp.hostLevel >= 12) size += 1;
  let thiefStacks = 0;
  for (const gt of fp.ghostTraits) {
    if (gt.passiveId === 'passive_thief_opportunist') thiefStacks += gt.stacks;
  }
  return Math.min(9, size + Math.min(3, thiefStacks));
}

/** Flattens accumulated Ghost Traits into the passiveId list consumed by fightResolver. */
export function flattenGhostPassives(fp: FloorRunProgress): GhostPassiveId[] {
  const out: GhostPassiveId[] = [];
  for (const gt of fp.ghostTraits) {
    for (let i = 0; i < gt.stacks; i += 1) {
      out.push(gt.passiveId);
    }
  }
  return out;
}

const CANDIDATE_NAMES: Readonly<Record<HostClassId, readonly string[]>> = {
  warrior: ['Torvald Ironjaw', 'Kaelen Redmane', 'Durnak Skullcleaver', 'Varga Ashborn'],
  thief: ['Nyx Shadowstep', 'Mirek Coinbiter', 'Vesper Silkblade', 'Rennie Cutpurse'],
  sorceress: ['Morrigan Hexveil', 'Isolde Ashcant', 'Sable Voidwhisper', 'Lyssa Moonfire'],
};

/**
 * Triggers Floor Mode when a Host dies:
 * - Adds +1 Death Notch
 * - Permanently inherits that Host's Ghost Trait (scaled by their level!)
 * - Generates 3 fresh adventurer candidates to pick up Pip from the muddy earth!
 */
export function enterFloorModeForProgress(
  fp: FloorRunProgress,
  fallenHostName: string,
  fallenClassId: AllHostClassId,
  seed: number,
  options?: { addDeathNotch?: boolean; boostTraitTier?: boolean },
): InheritedGhostTrait {
  if (options?.addDeathNotch !== false) {
    fp.deathNotches += 1;
  }
  fp.boundHost = false;
  const meta = GHOST_TRAIT_META[fallenClassId];
  const tierOrder: readonly GhostTraitTier[] = ['faint', 'tier_2', 'tier_3', 'tier_4', 'legendary'];
  const baseTier = ghostTraitTierForLevel(fp.hostLevel);
  const baseIdx = tierOrder.indexOf(baseTier);
  const tier =
    options?.boostTraitTier && baseIdx >= 0
      ? tierOrder[Math.min(tierOrder.length - 1, baseIdx + 1)]
      : baseTier;
  const trait: InheritedGhostTrait = {
    passiveId: meta.passiveId,
    name: meta.name,
    summary: meta.summary,
    sourceHostName: fallenHostName,
    sourceClassId: fallenClassId,
    sourceLevel: fp.hostLevel,
    tier,
    stacks: tierToStacks(tier),
  };
  fp.ghostTraits.push(trait);
  fp.lastFallenHostName = fallenHostName;
  fp.lastFallenTrait = trait;

  const startLevel = Math.max(1, 1 + Math.floor(fp.floor / 2));
  // Night-Bird Wings forged guard reveals a 4th vessel candidate in Floor Mode!
  const classes: readonly HostClassId[] =
    fp.guardId === 'guard_nightbird_wings'
      ? ['warrior', 'thief', 'sorceress', 'warrior']
      : ['warrior', 'thief', 'sorceress'];
  const baseHpByClass: Record<HostClassId, number> = { warrior: 12, thief: 10, sorceress: 8 };
  const egoByClass: Record<HostClassId, number> = { warrior: 3, thief: 2, sorceress: 4 };
  const driveByClass: Record<HostClassId, string> = {
    warrior: 'Seeks Fights & Elites',
    thief: 'Seeks Campfires & Loot',
    sorceress: 'Seeks Shrines & Arcana',
  };

  let s = ((seed * 1664525) ^ (fp.deathNotches * 2246822519) ^ (fp.currentRoomIndex * 3266489917)) >>> 0;
  fp.floorModeCandidates = classes.map((cls, idx) => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    const names = CANDIDATE_NAMES[cls];
    const name = names[(s + idx) % names.length];
    const hp = Math.floor(baseHpByClass[cls] * (1 + 0.08 * (startLevel - 1)));
    return {
      id: `cand_${fp.deathNotches}_${cls}`,
      classId: cls,
      name,
      level: startLevel,
      maxHp: hp,
      ego: egoByClass[cls],
      driveLabel: driveByClass[cls],
      ghostPreview: `${GHOST_TRAIT_META[cls].name} (${GHOST_TRAIT_META[cls].summary})`,
    };
  });

  fp.activeOverlay = 'floor_mode';
  return trait;
}

/**
 * Checks the canonical Act 2 Jackpot Spill condition (Floor 5+, once per floor):
 * 3+ starting (non-clone) dice whose rolled values fall in the same sixth of their faces.
 */
export function checkJackpotSpill(
  triggers: ReadonlyArray<{ isClone: boolean; rolledValue: number; faces: number }>,
): { triggered: boolean; sixthBucket: number; matchingCount: number } {
  const buckets = [0, 0, 0, 0, 0, 0];
  for (const t of triggers) {
    if (t.isClone) continue;
    const faces = Math.max(1, t.faces);
    const val = Math.max(1, Math.min(faces, t.rolledValue));
    const bucket = Math.min(5, Math.max(0, Math.floor(((val - 1) * 6) / faces)));
    buckets[bucket] += 1;
    if (buckets[bucket] >= 3) {
      return { triggered: true, sixthBucket: bucket, matchingCount: buckets[bucket] };
    }
  }
  return { triggered: false, sixthBucket: -1, matchingCount: 0 };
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
