import type { EnemyFight, HostModifier, RuneEffect, ShrineCost, ShrineEffect } from './sliceSchemas.ts';
import { formatBigNum } from '../game/core/bigNum.ts';
import { createDefaultBlockRegistry, type BlockRegistry } from './blocks.ts';
import type { ContentEntry, EffectDefinition } from './schemas.ts';

export interface EffectLike {
  id: string;
  trigger: { kind: string; [key: string]: unknown };
  conditions: ReadonlyArray<{ kind: string; [key: string]: unknown }>;
  actions: ReadonlyArray<{ kind: string; [key: string]: unknown }>;
}

export function renderEffectText(
  effect: EffectDefinition | EffectLike,
  registry: BlockRegistry = createDefaultBlockRegistry(),
): string {
  const triggerDef = registry.getTrigger(effect.trigger.kind);
  if (!triggerDef) {
    throw new Error(`Missing trigger text template for kind "${effect.trigger.kind}"`);
  }
  const triggerText = triggerDef.formatText(effect.trigger).trim();
  if (!triggerText) {
    throw new Error(`Empty trigger text template for kind "${effect.trigger.kind}"`);
  }

  const conditionTexts: string[] = [];
  for (const cond of effect.conditions) {
    const condDef = registry.getCondition(cond.kind);
    if (!condDef) {
      throw new Error(`Missing condition text template for kind "${cond.kind}"`);
    }
    const text = condDef.formatText(cond).trim();
    if (!text) {
      throw new Error(`Empty condition text template for kind "${cond.kind}"`);
    }
    conditionTexts.push(text);
  }

  const actionTexts: string[] = [];
  for (const act of effect.actions) {
    const actDef = registry.getAction(act.kind);
    if (!actDef) {
      throw new Error(`Missing action text template for kind "${act.kind}"`);
    }
    const text = actDef.formatText(act).trim();
    if (!text) {
      throw new Error(`Empty action text template for kind "${act.kind}"`);
    }
    actionTexts.push(text);
  }

  const conditionClause = conditionTexts.length > 0 ? `, ${conditionTexts.join(' and ')}` : '';
  return `${triggerText}${conditionClause}: ${actionTexts.join('; ')}.`;
}

export function renderEntryRulesText(
  entry: ContentEntry,
  registry: BlockRegistry = createDefaultBlockRegistry(),
): string[] {
  return [...renderSliceRulesText(entry), ...entry.effects.map((effect) => renderEffectText(effect, registry))];
}

function modifierText(m: HostModifier): string {
  switch (m.kind) {
    case 'none': return 'no change';
    case 'host_hp': return (m.amount > 0 ? '+' : '') + m.amount + ' host HP';
    case 'attack_die_bonus': return '+' + m.amount + ' to each attack die';
    case 'parry_die_bonus': return '+' + m.amount + ' to each parry die';
    case 'attack_total_bonus': return '+' + m.amount + ' attack damage';
    case 'reroll_dice': return 'reroll up to ' + m.amount + ' dice';
    case 'parry_bonus_if_any': return '+' + m.amount + ' parry total with at least one parry die';
    case 'steel_relief': return 'steel loses ' + m.amount + ' less from absorbed damage, minimum 0';
    case 'overflow_bonus': return 'overflow damage to the host +' + m.amount;
    case 'absorbed_bonus': return 'steel loses ' + m.amount + ' more from absorbed damage';
    case 'steel_repair_after_win': return '+' + m.amount + ' steel after a won fight';
    case 'kill_bonus_dice': return 'kills add ' + m.amount + ' extra Memory ' + (m.amount === 1 ? 'Die' : 'Dice');
    case 'full_parry_bonus_dice': return 'full parries add ' + m.amount + ' extra Memory ' + (m.amount === 1 ? 'Die' : 'Dice');
    case 'full_parry_steel_percent': return 'on a full parry, steel loses ' + m.percent + '% of the absorbed damage, rounded down';
  }
}

function fightText(f: EnemyFight, target: 'host' | 'steel'): string {
  const intents = f.intents.map((i) => i.name + ' ' + i.amount + (i.warning ? ' (' + i.warning + ')' : '')).join(', ');
  return f.hp + ' HP; repeating intents: ' + intents + '; attacks ' + (target === 'host' ? 'the host' : 'steel directly') + '.';
}

function shrineCostText(c: ShrineCost): string {
  switch (c.kind) {
    case 'none':
      return 'no upfront cost';
    case 'dice_percent':
      return 'spend ' + c.percent + '% of dice (min ' + c.minDice + ', keep at least ' + c.keepMinDice + ')';
    case 'host_hp_percent':
      return 'host HP drops to ' + c.percent + '% (min ' + c.minHp + ')';
    case 'steel_flat':
      return 'spend ' + c.amount + ' steel (keep at least ' + c.minSteelLeft + ')';
    case 'lose_host':
      return c.mode + ' the current host (enter Floor Mode, +' + c.deathNotches + ' Death Notch)';
    case 'rune_count':
      return 'sacrifice ' + c.count + ' socketed rune(s)';
    case 'willpower_flat':
      return 'spend ' + c.amount + ' Willpower';
    case 'ego_flat':
      return 'drain ' + c.amount + ' host Ego';
  }
}

function shrineEffectText(e: ShrineEffect): string {
  switch (e.kind) {
    case 'heal_host_full':
      return 'heal host to full HP';
    case 'multiply_dice_pool':
      return 'grow dice pool to ' + e.percent + '% with ' + e.newDieFaces + '-face Memory Dice';
    case 'blessed_release':
      return 'inherit host Ghost Trait at +' + e.ghostTraitTierBonus + ' tier (max tier ' + e.ghostTraitMaxTier + ')';
    case 'bind_host_drive':
      return 'lock host map drive (free override, +' + e.overrideSuspicion + ' Suspicion)';
    case 'add_extra_shrines':
      return 'add ' + e.count + ' extra shrine(s) to the next floor (or current floor on floor 9)';
    case 'repair_steel':
      return 'repair Pip for +' + e.amount + ' steel';
    case 'multiply_die_faces':
      return 'multiply faces of ' + e.targetDice + ' die by x' + e.multiplier;
    case 'clear_suspicion':
      return 'reset Suspicion to ' + e.setTo;
    case 'gain_willpower':
      return 'gain +' + e.amount + ' Willpower';
  }
}

function runeEffectText(e: RuneEffect): string {
  switch (e.kind) {
    case 'grow_die':
      return 'each attack die that hits gains +' + e.facesPerHit + ' face(s), up to ' + e.maxGainsPerFight + ' per fight';
    case 'copy_die':
      return 'if the leftmost attack die shows ' + e.minFace + '+, add ' + e.copies + ' copy Memory Die (max ' + e.maxCopiesPerTurn + '/turn)';
    case 'echo_die':
      return 'leftmost attack die adds its rolled face ' + e.echoes + ' extra time(s) to attack';
    case 'split_die':
      return 'if the leftmost attack die shows ' + e.minFace + '+, split into ' + e.intoCount + ' dice (max ' + e.maxSplitsPerTurn + '/turn)';
    case 'pommel_median':
      return 'new Memory Dice enter Pip’s pool with the pool’s median face count';
    case 'crossguard_temper':
      return 'on a full parry, each parried die gains +' + e.facesOnFullParry + ' faces';
    case 'tip_crucible':
      return 'from floor ' + e.minFloor + ', finisher multiplies one die’s faces by x' + e.multiplier + ' (max ' + e.maxUsesPerFight + '/fight)';
  }
}

export function renderSliceRulesText(entry: ContentEntry): string[] {
  const lines: string[] = [];
  if (entry.faces) {
    const faces = formatBigNum(entry.faces);
    lines.push('Die with ' + faces + (entry.faces.mantissa === 1 && entry.faces.exp10 === 0 ? ' face' : ' faces') + ': roll 1 to ' + faces + '.');
  }
  if (entry.enemy) {
    lines.push(fightText(entry.enemy, entry.enemy.target));
    for (const v of entry.enemy.roomVariants ?? []) {
      lines.push(v.room + ': ' + fightText(v, entry.enemy.target));
    }
  }
  if (entry.hostClass) {
    const h = entry.hostClass;
    lines.push(h.class + ': ' + h.hp + ' HP, ' + h.ego + ' Ego, map drive ' + h.mapDrive + '; parry style ' + h.parryStyle + '; tray bonus ' + h.trayBonus + '; passive ' + h.passive + '.');
  }
  if (entry.hostPart) {
    const p = entry.hostPart;
    const label = p.kind === 'trait' ? p.trait + ' trait' : p.kind === 'parry' ? p.style + ' parry' : p.kind === 'tray_bonus' ? 'tray bonus' : 'class passive';
    lines.push(label + ': ' + modifierText(p.modifier) + '.');
  }
  if (entry.shrine) {
    for (const opt of entry.shrine.options) {
      const sign = opt.alignmentDelta > 0 ? '+' : '';
      lines.push(
        opt.label + ' (' + opt.alignment + ', alignment ' + sign + opt.alignmentDelta + '): '
        + shrineCostText(opt.cost) + ' -> ' + shrineEffectText(opt.effect) + '.',
      );
    }
  }
  if (entry.rune) {
    lines.push(entry.rune.socket + ' socket rune: ' + runeEffectText(entry.rune.effect) + '.');
  }
  return lines;
}
