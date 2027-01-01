/**
 * DOM-free catalog for Oath's first sound effect set, grouped by storyboard beat.
 *
 * Maps logical cue names to promoted manifest asset IDs, default buses,
 * volumes, pitch jitter ranges, and loop flags. Repeated cues hold 3 to 4
 * variations and avoid immediate back-to-back repeats.
 */
import { z } from 'zod';

export const SfxCueIdSchema = z.enum([
  // Beat 1: The fall
  'sword_plunge',
  'sword_hum_loop',
  // Beat 2: Parry and Blade Heat
  'parry_clang',
  'blade_heat',
  // Beat 3: Dice
  'dice_clack',
  'dice_tray_drop',
  'dice_reroll',
  'dice_rattle_bed',
  // Beat 4: Map whisper
  'map_whisper',
  'suspicion_tick',
  // Beat 5: Crossroads
  'orc_cleave_telegraph',
  'acid_hiss',
  // Beat 6: Host death and Floor Mode
  'sword_floor_clang',
  'death_notch_burn',
  'ghost_trait_absorb',
  // Beat 7: Payoff
  'damage_tick',
  'jackpot_ding',
  'sand_avalanche',
  'monolith_slam',
  'monolith_detonation',
  // Beat 8: UI
  'ui_hover',
  'ui_confirm',
  'ui_back',
  'ui_rune_socket',
  'ui_level_up',
  // Movement
  'footstep_stone',
  // Enemies: goblin
  'enemy_goblin_aggro',
  'enemy_goblin_telegraph',
  'enemy_goblin_attack',
  'enemy_goblin_hurt',
  'enemy_goblin_death',
]);

export type SfxCueId = z.infer<typeof SfxCueIdSchema>;

export const ALL_SFX_CUES: readonly SfxCueId[] = SfxCueIdSchema.options;

export interface SfxCueDefinition {
  readonly id: SfxCueId;
  readonly assetIds: readonly string[];
  readonly bus: 'sfx' | 'ui';
  readonly volume: number;
  readonly pitchMin: number;
  readonly pitchMax: number;
  readonly loop: boolean;
}

export const OATH_SFX_CATALOG: Readonly<Record<SfxCueId, SfxCueDefinition>> = {
  // Beat 1: The fall
  sword_plunge: {
    id: 'sword_plunge',
    assetIds: ['sfx_sword_plunge'],
    bus: 'sfx',
    volume: 1.0,
    pitchMin: 0.97,
    pitchMax: 1.03,
    loop: false,
  },
  sword_hum_loop: {
    id: 'sword_hum_loop',
    assetIds: ['sfx_sword_hum_loop'],
    bus: 'sfx',
    volume: 0.55,
    pitchMin: 1.0,
    pitchMax: 1.0,
    loop: true,
  },

  // Beat 2: Parry and Blade Heat
  parry_clang: {
    id: 'parry_clang',
    assetIds: ['sfx_parry_clang_01', 'sfx_parry_clang_02', 'sfx_parry_clang_03'],
    bus: 'sfx',
    volume: 0.95,
    pitchMin: 0.94,
    pitchMax: 1.08,
    loop: false,
  },
  blade_heat: {
    id: 'blade_heat',
    assetIds: ['sfx_blade_heat'],
    bus: 'sfx',
    volume: 0.9,
    pitchMin: 0.96,
    pitchMax: 1.05,
    loop: false,
  },

  // Beat 3: Dice
  dice_clack: {
    id: 'dice_clack',
    assetIds: ['sfx_dice_clack_01', 'sfx_dice_clack_02', 'sfx_dice_clack_03', 'sfx_dice_clack_04'],
    bus: 'sfx',
    volume: 0.85,
    pitchMin: 0.92,
    pitchMax: 1.1,
    loop: false,
  },
  dice_tray_drop: {
    id: 'dice_tray_drop',
    assetIds: ['sfx_dice_tray_drop_01', 'sfx_dice_tray_drop_02', 'sfx_dice_tray_drop_03'],
    bus: 'sfx',
    volume: 0.85,
    pitchMin: 0.94,
    pitchMax: 1.07,
    loop: false,
  },
  dice_reroll: {
    id: 'dice_reroll',
    assetIds: ['sfx_dice_reroll_01', 'sfx_dice_reroll_02', 'sfx_dice_reroll_03'],
    bus: 'sfx',
    volume: 0.9,
    pitchMin: 0.95,
    pitchMax: 1.06,
    loop: false,
  },
  dice_rattle_bed: {
    id: 'dice_rattle_bed',
    assetIds: ['sfx_dice_rattle_bed'],
    bus: 'sfx',
    volume: 0.75,
    pitchMin: 1.0,
    pitchMax: 1.0,
    loop: true,
  },

  // Beat 4: Map whisper
  map_whisper: {
    id: 'map_whisper',
    assetIds: ['sfx_map_whisper'],
    bus: 'sfx',
    volume: 0.85,
    pitchMin: 0.96,
    pitchMax: 1.04,
    loop: false,
  },
  suspicion_tick: {
    id: 'suspicion_tick',
    assetIds: ['sfx_suspicion_tick_01', 'sfx_suspicion_tick_02', 'sfx_suspicion_tick_03'],
    bus: 'sfx',
    volume: 0.85,
    pitchMin: 0.95,
    pitchMax: 1.05,
    loop: false,
  },

  // Beat 5: Crossroads
  orc_cleave_telegraph: {
    id: 'orc_cleave_telegraph',
    assetIds: ['sfx_orc_cleave_telegraph'],
    bus: 'sfx',
    volume: 0.95,
    pitchMin: 0.95,
    pitchMax: 1.04,
    loop: false,
  },
  acid_hiss: {
    id: 'acid_hiss',
    assetIds: ['sfx_acid_hiss'],
    bus: 'sfx',
    volume: 0.9,
    pitchMin: 0.95,
    pitchMax: 1.06,
    loop: false,
  },

  // Beat 6: Host death and Floor Mode
  sword_floor_clang: {
    id: 'sword_floor_clang',
    assetIds: ['sfx_sword_floor_clang'],
    bus: 'sfx',
    volume: 1.0,
    pitchMin: 0.96,
    pitchMax: 1.04,
    loop: false,
  },
  death_notch_burn: {
    id: 'death_notch_burn',
    assetIds: ['sfx_death_notch_burn'],
    bus: 'sfx',
    volume: 0.95,
    pitchMin: 0.97,
    pitchMax: 1.03,
    loop: false,
  },
  ghost_trait_absorb: {
    id: 'ghost_trait_absorb',
    assetIds: ['sfx_ghost_trait_absorb'],
    bus: 'sfx',
    volume: 0.9,
    pitchMin: 0.97,
    pitchMax: 1.04,
    loop: false,
  },

  // Beat 7: Payoff
  damage_tick: {
    id: 'damage_tick',
    assetIds: ['sfx_damage_tick_01', 'sfx_damage_tick_02', 'sfx_damage_tick_03'],
    bus: 'sfx',
    volume: 0.8,
    pitchMin: 0.98,
    pitchMax: 1.02,
    loop: false,
  },
  jackpot_ding: {
    id: 'jackpot_ding',
    assetIds: ['sfx_jackpot_ding'],
    bus: 'sfx',
    volume: 1.0,
    pitchMin: 0.98,
    pitchMax: 1.02,
    loop: false,
  },
  sand_avalanche: {
    id: 'sand_avalanche',
    assetIds: ['sfx_sand_avalanche'],
    bus: 'sfx',
    volume: 0.85,
    pitchMin: 1.0,
    pitchMax: 1.0,
    loop: true,
  },
  monolith_slam: {
    id: 'monolith_slam',
    assetIds: ['sfx_monolith_slam'],
    bus: 'sfx',
    volume: 1.0,
    pitchMin: 0.96,
    pitchMax: 1.03,
    loop: false,
  },
  monolith_detonation: {
    id: 'monolith_detonation',
    assetIds: ['sfx_monolith_detonation'],
    bus: 'sfx',
    volume: 1.0,
    pitchMin: 0.97,
    pitchMax: 1.03,
    loop: false,
  },

  // Beat 8: UI
  ui_hover: {
    id: 'ui_hover',
    assetIds: ['sfx_ui_hover_01', 'sfx_ui_hover_02', 'sfx_ui_hover_03'],
    bus: 'ui',
    volume: 0.55,
    pitchMin: 0.96,
    pitchMax: 1.06,
    loop: false,
  },
  ui_confirm: {
    id: 'ui_confirm',
    assetIds: ['sfx_ui_confirm_01', 'sfx_ui_confirm_02', 'sfx_ui_confirm_03'],
    bus: 'ui',
    volume: 0.85,
    pitchMin: 0.96,
    pitchMax: 1.05,
    loop: false,
  },
  ui_back: {
    id: 'ui_back',
    assetIds: ['sfx_ui_back_01', 'sfx_ui_back_02', 'sfx_ui_back_03'],
    bus: 'ui',
    volume: 0.8,
    pitchMin: 0.96,
    pitchMax: 1.04,
    loop: false,
  },
  ui_rune_socket: {
    id: 'ui_rune_socket',
    assetIds: ['sfx_ui_rune_socket'],
    bus: 'ui',
    volume: 0.95,
    pitchMin: 0.97,
    pitchMax: 1.03,
    loop: false,
  },
  ui_level_up: {
    id: 'ui_level_up',
    assetIds: ['sfx_ui_level_up'],
    bus: 'ui',
    volume: 0.95,
    pitchMin: 0.98,
    pitchMax: 1.02,
    loop: false,
  },

  // Movement
  footstep_stone: {
    id: 'footstep_stone',
    assetIds: ['sfx_footstep_stone_01', 'sfx_footstep_stone_02', 'sfx_footstep_stone_03', 'sfx_footstep_stone_04', 'sfx_footstep_stone_05'],
    bus: 'sfx',
    volume: 0.45,
    pitchMin: 0.95,
    pitchMax: 1.05,
    loop: false,
  },

  // Enemies: goblin. The telegraph reuses the rusted-cleaver windup from the crossroads beat.
  enemy_goblin_aggro: {
    id: 'enemy_goblin_aggro',
    assetIds: ['sfx_enemy_goblin_aggro'],
    bus: 'sfx',
    volume: 0.8,
    pitchMin: 0.96,
    pitchMax: 1.05,
    loop: false,
  },
  enemy_goblin_telegraph: {
    id: 'enemy_goblin_telegraph',
    assetIds: ['sfx_orc_cleave_telegraph'],
    bus: 'sfx',
    volume: 0.95,
    pitchMin: 1.04,
    pitchMax: 1.1,
    loop: false,
  },
  enemy_goblin_attack: {
    id: 'enemy_goblin_attack',
    assetIds: ['sfx_enemy_goblin_attack_01', 'sfx_enemy_goblin_attack_02', 'sfx_enemy_goblin_attack_03'],
    bus: 'sfx',
    volume: 0.9,
    pitchMin: 0.94,
    pitchMax: 1.07,
    loop: false,
  },
  enemy_goblin_hurt: {
    id: 'enemy_goblin_hurt',
    assetIds: ['sfx_enemy_goblin_hurt_01', 'sfx_enemy_goblin_hurt_02', 'sfx_enemy_goblin_hurt_03'],
    bus: 'sfx',
    volume: 0.9,
    pitchMin: 0.94,
    pitchMax: 1.07,
    loop: false,
  },
  enemy_goblin_death: {
    id: 'enemy_goblin_death',
    assetIds: ['sfx_enemy_goblin_death'],
    bus: 'sfx',
    volume: 0.95,
    pitchMin: 0.96,
    pitchMax: 1.04,
    loop: false,
  },
};

export const ALL_OATH_SFX_ASSET_IDS: readonly string[] = ALL_SFX_CUES.flatMap(
  (cue) => OATH_SFX_CATALOG[cue].assetIds,
);

/**
 * Picks a variation asset ID for a cue, avoiding an immediate repeat when 2+ variants exist.
 */
export function pickVariationId(
  cue: SfxCueId,
  rand: () => number = Math.random,
  lastPlayedId?: string,
): string {
  const def = OATH_SFX_CATALOG[cue];
  const ids = def.assetIds;
  if (ids.length === 1) return ids[0];

  const raw = rand();
  const normalized = Number.isFinite(raw) ? Math.min(0.999999, Math.max(0, raw)) : 0;

  if (lastPlayedId && ids.includes(lastPlayedId)) {
    const filtered = ids.filter((id) => id !== lastPlayedId);
    const idx = Math.floor(normalized * filtered.length);
    return filtered[idx] ?? filtered[0];
  }

  const idx = Math.floor(normalized * ids.length);
  return ids[idx] ?? ids[0];
}
