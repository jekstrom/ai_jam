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
  return entry.effects.map((effect) => renderEffectText(effect, registry));
}
