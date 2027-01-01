/**
 * Browser- and Node-safe live content bundle for the 5-room Floor Run engine (`floorRun.ts`).
 * Imports the validated JSON entries and weighted tables authored through `content.upsert`
 * so both browser runtime and headless Node tools use identical live content with zero fs I/O.
 */
import dieMemoryD6 from '../../content/entries/die_memory_d6.json' with { type: 'json' };
import enemyAcidOoze from '../../content/entries/enemy_acid_ooze.json' with { type: 'json' };
import enemyBarrowThrall from '../../content/entries/enemy_barrow_thrall.json' with { type: 'json' };
import enemyGraveGoblin from '../../content/entries/enemy_grave_goblin.json' with { type: 'json' };
import forgeFloor4 from '../../content/entries/forge_floor_4.json' with { type: 'json' };
import forgeFloor7 from '../../content/entries/forge_floor_7.json' with { type: 'json' };
import guardChapelCross from '../../content/entries/guard_chapel_cross.json' with { type: 'json' };
import guardCoiledSerpents from '../../content/entries/guard_coiled_serpents.json' with { type: 'json' };
import guardNightbirdWings from '../../content/entries/guard_nightbird_wings.json' with { type: 'json' };
import guardPlain from '../../content/entries/guard_plain.json' with { type: 'json' };
import hostClassRanger from '../../content/entries/host_class_ranger.json' with { type: 'json' };
import hostClassSorceress from '../../content/entries/host_class_sorceress.json' with { type: 'json' };
import hostClassThief from '../../content/entries/host_class_thief.json' with { type: 'json' };
import hostClassWarrior from '../../content/entries/host_class_warrior.json' with { type: 'json' };
import lookBodyLeather from '../../content/entries/look_body_leather.json' with { type: 'json' };
import lookBodyMail from '../../content/entries/look_body_mail.json' with { type: 'json' };
import lookBodyRobe from '../../content/entries/look_body_robe.json' with { type: 'json' };
import lookCloakFur from '../../content/entries/look_cloak_fur.json' with { type: 'json' };
import lookCloakNone from '../../content/entries/look_cloak_none.json' with { type: 'json' };
import lookCloakTattered from '../../content/entries/look_cloak_tattered.json' with { type: 'json' };
import lookHeadBare from '../../content/entries/look_head_bare.json' with { type: 'json' };
import lookHeadHelm from '../../content/entries/look_head_helm.json' with { type: 'json' };
import lookHeadHood from '../../content/entries/look_head_hood.json' with { type: 'json' };
import lookPaletteBlood from '../../content/entries/look_palette_blood.json' with { type: 'json' };
import lookPaletteDusk from '../../content/entries/look_palette_dusk.json' with { type: 'json' };
import lookPaletteIron from '../../content/entries/look_palette_iron.json' with { type: 'json' };
import lookPaletteMoss from '../../content/entries/look_palette_moss.json' with { type: 'json' };
import nameEpithetAshwalker from '../../content/entries/name_epithet_ashwalker.json' with { type: 'json' };
import nameEpithetGraveborn from '../../content/entries/name_epithet_graveborn.json' with { type: 'json' };
import nameEpithetOfTheFens from '../../content/entries/name_epithet_of_the_fens.json' with { type: 'json' };
import nameEpithetOneEye from '../../content/entries/name_epithet_one_eye.json' with { type: 'json' };
import nameEpithetTheRed from '../../content/entries/name_epithet_the_red.json' with { type: 'json' };
import nameEpithetTheStarved from '../../content/entries/name_epithet_the_starved.json' with { type: 'json' };
import nameFirstBrannoc from '../../content/entries/name_first_brannoc.json' with { type: 'json' };
import nameFirstCorvin from '../../content/entries/name_first_corvin.json' with { type: 'json' };
import nameFirstMaera from '../../content/entries/name_first_maera.json' with { type: 'json' };
import nameFirstOsric from '../../content/entries/name_first_osric.json' with { type: 'json' };
import nameFirstTamsin from '../../content/entries/name_first_tamsin.json' with { type: 'json' };
import nameFirstYsolde from '../../content/entries/name_first_ysolde.json' with { type: 'json' };
import parryBrace from '../../content/entries/parry_brace.json' with { type: 'json' };
import parryDeflect from '../../content/entries/parry_deflect.json' with { type: 'json' };
import parrySlip from '../../content/entries/parry_slip.json' with { type: 'json' };
import parryWard from '../../content/entries/parry_ward.json' with { type: 'json' };
import passiveRangerWatchful from '../../content/entries/passive_ranger_watchful.json' with { type: 'json' };
import passiveSorceressWards from '../../content/entries/passive_sorceress_wards.json' with { type: 'json' };
import passiveThiefOpportunist from '../../content/entries/passive_thief_opportunist.json' with { type: 'json' };
import passiveWarriorTempered from '../../content/entries/passive_warrior_tempered.json' with { type: 'json' };
import rewardBindWound from '../../content/entries/reward_bind_wound.json' with { type: 'json' };
import rewardHoneSteel from '../../content/entries/reward_hone_steel.json' with { type: 'json' };
import runeCrossguardTemper from '../../content/entries/rune_crossguard_temper.json' with { type: 'json' };
import runeEdgeSplit from '../../content/entries/rune_edge_split.json' with { type: 'json' };
import runePommelMedian from '../../content/entries/rune_pommel_median.json' with { type: 'json' };
import runeSorceressEcho from '../../content/entries/rune_sorceress_echo.json' with { type: 'json' };
import runeThiefTwin from '../../content/entries/rune_thief_twin.json' with { type: 'json' };
import runeTipCrucible from '../../content/entries/rune_tip_crucible.json' with { type: 'json' };
import runeWarriorWhetstone from '../../content/entries/rune_warrior_whetstone.json' with { type: 'json' };
import shrineAltar from '../../content/entries/shrine_altar.json' with { type: 'json' };
import shrineForgeSaint from '../../content/entries/shrine_forge_saint.json' with { type: 'json' };
import shrineMercy from '../../content/entries/shrine_mercy.json' with { type: 'json' };
import shrineRelease from '../../content/entries/shrine_release.json' with { type: 'json' };
import shrineWhisperWell from '../../content/entries/shrine_whisper_well.json' with { type: 'json' };
import traitBlooded from '../../content/entries/trait_blooded.json' with { type: 'json' };
import traitFrail from '../../content/entries/trait_frail.json' with { type: 'json' };
import traitHardy from '../../content/entries/trait_hardy.json' with { type: 'json' };
import traitReckless from '../../content/entries/trait_reckless.json' with { type: 'json' };
import traitScarredGrip from '../../content/entries/trait_scarred_grip.json' with { type: 'json' };
import traitSteadyHand from '../../content/entries/trait_steady_hand.json' with { type: 'json' };
import trayRangerSteadyGuard from '../../content/entries/tray_ranger_steady_guard.json' with { type: 'json' };
import traySorceressSpellEdge from '../../content/entries/tray_sorceress_spell_edge.json' with { type: 'json' };
import trayThiefQuickHands from '../../content/entries/tray_thief_quick_hands.json' with { type: 'json' };
import trayWarriorHeavySwing from '../../content/entries/tray_warrior_heavy_swing.json' with { type: 'json' };

import tableHostClasses from '../../content/tables/host_classes.json' with { type: 'json' };
import tableHostLooksBody from '../../content/tables/host_looks_body.json' with { type: 'json' };
import tableHostLooksCloak from '../../content/tables/host_looks_cloak.json' with { type: 'json' };
import tableHostLooksHead from '../../content/tables/host_looks_head.json' with { type: 'json' };
import tableHostLooksPalette from '../../content/tables/host_looks_palette.json' with { type: 'json' };
import tableHostNamesEpithet from '../../content/tables/host_names_epithet.json' with { type: 'json' };
import tableHostNamesFirst from '../../content/tables/host_names_first.json' with { type: 'json' };
import tableHostTraitsBoon from '../../content/tables/host_traits_boon.json' with { type: 'json' };
import tableHostTraitsFlaw from '../../content/tables/host_traits_flaw.json' with { type: 'json' };

import type { FloorRunContent, HostTableLike } from './core/index.ts';

type FloorEntry = FloorRunContent['entriesById'][string];

const FLOOR_ENTRIES: Readonly<Record<string, FloorEntry>> = Object.freeze({
  die_memory_d6: dieMemoryD6 as unknown as FloorEntry,
  enemy_acid_ooze: enemyAcidOoze as unknown as FloorEntry,
  enemy_barrow_thrall: enemyBarrowThrall as unknown as FloorEntry,
  enemy_grave_goblin: enemyGraveGoblin as unknown as FloorEntry,
  forge_floor_4: forgeFloor4 as unknown as FloorEntry,
  forge_floor_7: forgeFloor7 as unknown as FloorEntry,
  guard_chapel_cross: guardChapelCross as unknown as FloorEntry,
  guard_coiled_serpents: guardCoiledSerpents as unknown as FloorEntry,
  guard_nightbird_wings: guardNightbirdWings as unknown as FloorEntry,
  guard_plain: guardPlain as unknown as FloorEntry,
  host_class_ranger: hostClassRanger as unknown as FloorEntry,
  host_class_sorceress: hostClassSorceress as unknown as FloorEntry,
  host_class_thief: hostClassThief as unknown as FloorEntry,
  host_class_warrior: hostClassWarrior as unknown as FloorEntry,
  look_body_leather: lookBodyLeather as unknown as FloorEntry,
  look_body_mail: lookBodyMail as unknown as FloorEntry,
  look_body_robe: lookBodyRobe as unknown as FloorEntry,
  look_cloak_fur: lookCloakFur as unknown as FloorEntry,
  look_cloak_none: lookCloakNone as unknown as FloorEntry,
  look_cloak_tattered: lookCloakTattered as unknown as FloorEntry,
  look_head_bare: lookHeadBare as unknown as FloorEntry,
  look_head_helm: lookHeadHelm as unknown as FloorEntry,
  look_head_hood: lookHeadHood as unknown as FloorEntry,
  look_palette_blood: lookPaletteBlood as unknown as FloorEntry,
  look_palette_dusk: lookPaletteDusk as unknown as FloorEntry,
  look_palette_iron: lookPaletteIron as unknown as FloorEntry,
  look_palette_moss: lookPaletteMoss as unknown as FloorEntry,
  name_epithet_ashwalker: nameEpithetAshwalker as unknown as FloorEntry,
  name_epithet_graveborn: nameEpithetGraveborn as unknown as FloorEntry,
  name_epithet_of_the_fens: nameEpithetOfTheFens as unknown as FloorEntry,
  name_epithet_one_eye: nameEpithetOneEye as unknown as FloorEntry,
  name_epithet_the_red: nameEpithetTheRed as unknown as FloorEntry,
  name_epithet_the_starved: nameEpithetTheStarved as unknown as FloorEntry,
  name_first_brannoc: nameFirstBrannoc as unknown as FloorEntry,
  name_first_corvin: nameFirstCorvin as unknown as FloorEntry,
  name_first_maera: nameFirstMaera as unknown as FloorEntry,
  name_first_osric: nameFirstOsric as unknown as FloorEntry,
  name_first_tamsin: nameFirstTamsin as unknown as FloorEntry,
  name_first_ysolde: nameFirstYsolde as unknown as FloorEntry,
  parry_brace: parryBrace as unknown as FloorEntry,
  parry_deflect: parryDeflect as unknown as FloorEntry,
  parry_slip: parrySlip as unknown as FloorEntry,
  parry_ward: parryWard as unknown as FloorEntry,
  passive_ranger_watchful: passiveRangerWatchful as unknown as FloorEntry,
  passive_sorceress_wards: passiveSorceressWards as unknown as FloorEntry,
  passive_thief_opportunist: passiveThiefOpportunist as unknown as FloorEntry,
  passive_warrior_tempered: passiveWarriorTempered as unknown as FloorEntry,
  reward_bind_wound: rewardBindWound as unknown as FloorEntry,
  reward_hone_steel: rewardHoneSteel as unknown as FloorEntry,
  rune_crossguard_temper: runeCrossguardTemper as unknown as FloorEntry,
  rune_edge_split: runeEdgeSplit as unknown as FloorEntry,
  rune_pommel_median: runePommelMedian as unknown as FloorEntry,
  rune_sorceress_echo: runeSorceressEcho as unknown as FloorEntry,
  rune_thief_twin: runeThiefTwin as unknown as FloorEntry,
  rune_tip_crucible: runeTipCrucible as unknown as FloorEntry,
  rune_warrior_whetstone: runeWarriorWhetstone as unknown as FloorEntry,
  shrine_altar: shrineAltar as unknown as FloorEntry,
  shrine_forge_saint: shrineForgeSaint as unknown as FloorEntry,
  shrine_mercy: shrineMercy as unknown as FloorEntry,
  shrine_release: shrineRelease as unknown as FloorEntry,
  shrine_whisper_well: shrineWhisperWell as unknown as FloorEntry,
  trait_blooded: traitBlooded as unknown as FloorEntry,
  trait_frail: traitFrail as unknown as FloorEntry,
  trait_hardy: traitHardy as unknown as FloorEntry,
  trait_reckless: traitReckless as unknown as FloorEntry,
  trait_scarred_grip: traitScarredGrip as unknown as FloorEntry,
  trait_steady_hand: traitSteadyHand as unknown as FloorEntry,
  tray_ranger_steady_guard: trayRangerSteadyGuard as unknown as FloorEntry,
  tray_sorceress_spell_edge: traySorceressSpellEdge as unknown as FloorEntry,
  tray_thief_quick_hands: trayThiefQuickHands as unknown as FloorEntry,
  tray_warrior_heavy_swing: trayWarriorHeavySwing as unknown as FloorEntry,
});

const FLOOR_TABLES: Readonly<Record<string, HostTableLike>> = Object.freeze({
  host_classes: tableHostClasses as unknown as HostTableLike,
  host_looks_body: tableHostLooksBody as unknown as HostTableLike,
  host_looks_cloak: tableHostLooksCloak as unknown as HostTableLike,
  host_looks_head: tableHostLooksHead as unknown as HostTableLike,
  host_looks_palette: tableHostLooksPalette as unknown as HostTableLike,
  host_names_epithet: tableHostNamesEpithet as unknown as HostTableLike,
  host_names_first: tableHostNamesFirst as unknown as HostTableLike,
  host_traits_boon: tableHostTraitsBoon as unknown as HostTableLike,
  host_traits_flaw: tableHostTraitsFlaw as unknown as HostTableLike,
});

const FLOOR_RUN_CONTENT: FloorRunContent = Object.freeze({
  entriesById: FLOOR_ENTRIES,
  tablesById: FLOOR_TABLES,
});

export function getFloorRunContent(): FloorRunContent {
  return FLOOR_RUN_CONTENT;
}
