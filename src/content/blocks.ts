import { z } from 'zod';
import type { SeededRng } from '../engine/rng.ts';
import { TagSchema, type Tag } from './ids.ts';

export type EffectTarget = 'self' | 'target';

export interface EntityState {
  id: string;
  stats: Record<string, number>;
  tags: string[];
}

export interface ResolverState {
  self: EntityState;
  target: EntityState;
}

export interface EffectEvent {
  type: string;
  payload?: Record<string, number | string | boolean>;
}

export interface BlockRuntimeContext {
  state: ResolverState;
  event: EffectEvent;
  rng: SeededRng;
}

export interface ActionExecutionResult {
  summary: string;
  values?: Record<string, number | string | boolean>;
}

export interface TriggerBlockDef<TParams extends { kind: string } = { kind: string }> {
  kind: TParams['kind'];
  schema: z.ZodObject<z.ZodRawShape>;
  matches: (params: TParams, event: EffectEvent) => boolean;
  formatText: (params: TParams) => string;
}

export interface ConditionBlockDef<TParams extends { kind: string } = { kind: string }> {
  kind: TParams['kind'];
  schema: z.ZodObject<z.ZodRawShape>;
  evaluate: (params: TParams, ctx: BlockRuntimeContext) => boolean;
  formatText: (params: TParams) => string;
}

export interface ActionBlockDef<TParams extends { kind: string } = { kind: string }> {
  kind: TParams['kind'];
  schema: z.ZodObject<z.ZodRawShape>;
  execute: (params: TParams, ctx: BlockRuntimeContext) => ActionExecutionResult;
  formatText: (params: TParams) => string;
}

export const TargetSchema = z.enum(['self', 'target']);

// --- Built-in generic Trigger schemas ---

export const OnEventTriggerSchema = z.strictObject({
  kind: z.literal('on_event'),
  event: z.string().min(1).max(64),
});

export const OnTurnStartTriggerSchema = z.strictObject({
  kind: z.literal('on_turn_start'),
});

export const OnTurnEndTriggerSchema = z.strictObject({
  kind: z.literal('on_turn_end'),
});

export const OnHitTriggerSchema = z.strictObject({
  kind: z.literal('on_hit'),
});

export const OnDefeatTriggerSchema = z.strictObject({
  kind: z.literal('on_defeat'),
});

export const TriggerBlockSchema = z.discriminatedUnion('kind', [
  OnEventTriggerSchema,
  OnTurnStartTriggerSchema,
  OnTurnEndTriggerSchema,
  OnHitTriggerSchema,
  OnDefeatTriggerSchema,
]);

export type TriggerBlock = z.infer<typeof TriggerBlockSchema>;

// --- Built-in generic Condition schemas ---

export const StatAtLeastConditionSchema = z.strictObject({
  kind: z.literal('stat_at_least'),
  subject: TargetSchema.default('self'),
  stat: z.string().min(1).max(48),
  value: z.number().finite(),
});

export const StatAtMostConditionSchema = z.strictObject({
  kind: z.literal('stat_at_most'),
  subject: TargetSchema.default('self'),
  stat: z.string().min(1).max(48),
  value: z.number().finite(),
});

export const HasTagConditionSchema = z.strictObject({
  kind: z.literal('has_tag'),
  subject: TargetSchema.default('self'),
  tag: TagSchema,
});

export const ChanceConditionSchema = z.strictObject({
  kind: z.literal('chance'),
  probability: z.number().min(0).max(1),
});

export const ConditionBlockSchema = z.discriminatedUnion('kind', [
  StatAtLeastConditionSchema,
  StatAtMostConditionSchema,
  HasTagConditionSchema,
  ChanceConditionSchema,
]);

export type ConditionBlock = z.infer<typeof ConditionBlockSchema>;

// --- Built-in generic Action schemas ---

export const DealDamageActionSchema = z.strictObject({
  kind: z.literal('deal_damage'),
  amount: z.number().finite().min(0),
  target: TargetSchema.default('target'),
});

export const ModifyStatActionSchema = z.strictObject({
  kind: z.literal('modify_stat'),
  stat: z.string().min(1).max(48),
  delta: z.number().finite(),
  target: TargetSchema.default('self'),
});

export const AddTagActionSchema = z.strictObject({
  kind: z.literal('add_tag'),
  tag: TagSchema,
  target: TargetSchema.default('target'),
});

export const RollBonusActionSchema = z.strictObject({
  kind: z.literal('roll_bonus'),
  stat: z.string().min(1).max(48),
  min: z.number().int(),
  max: z.number().int(),
  target: TargetSchema.default('self'),
}).refine((val) => val.max >= val.min, {
  message: 'max must be greater than or equal to min',
  path: ['max'],
});

export const ActionBlockSchema = z.discriminatedUnion('kind', [
  DealDamageActionSchema,
  ModifyStatActionSchema,
  AddTagActionSchema,
  RollBonusActionSchema,
]);

export type ActionBlock = z.infer<typeof ActionBlockSchema>;

function pickEntity(state: ResolverState, subject: EffectTarget): EntityState {
  return subject === 'self' ? state.self : state.target;
}

function formatSubject(subject: EffectTarget): string {
  return subject === 'self' ? 'self' : 'target';
}

export class BlockRegistry {
  private readonly triggers = new Map<string, TriggerBlockDef>();
  private readonly conditions = new Map<string, ConditionBlockDef>();
  private readonly actions = new Map<string, ActionBlockDef>();

  registerTrigger<TParams extends { kind: string }>(def: TriggerBlockDef<TParams>): void {
    if (this.triggers.has(def.kind)) {
      throw new Error(`Duplicate trigger block kind: ${def.kind}`);
    }
    this.triggers.set(def.kind, def as unknown as TriggerBlockDef);
  }

  registerCondition<TParams extends { kind: string }>(def: ConditionBlockDef<TParams>): void {
    if (this.conditions.has(def.kind)) {
      throw new Error(`Duplicate condition block kind: ${def.kind}`);
    }
    this.conditions.set(def.kind, def as unknown as ConditionBlockDef);
  }

  registerAction<TParams extends { kind: string }>(def: ActionBlockDef<TParams>): void {
    if (this.actions.has(def.kind)) {
      throw new Error(`Duplicate action block kind: ${def.kind}`);
    }
    this.actions.set(def.kind, def as unknown as ActionBlockDef);
  }

  getTrigger(kind: string): TriggerBlockDef | undefined {
    return this.triggers.get(kind);
  }

  getCondition(kind: string): ConditionBlockDef | undefined {
    return this.conditions.get(kind);
  }

  getAction(kind: string): ActionBlockDef | undefined {
    return this.actions.get(kind);
  }

  listTriggerKinds(): string[] {
    return [...this.triggers.keys()].sort();
  }

  listConditionKinds(): string[] {
    return [...this.conditions.keys()].sort();
  }

  listActionKinds(): string[] {
    return [...this.actions.keys()].sort();
  }

  validateTrigger(raw: unknown): { kind: string; [key: string]: unknown } {
    if (typeof raw !== 'object' || raw === null || typeof (raw as { kind?: unknown }).kind !== 'string') {
      throw new Error('Trigger block must be an object with a string kind');
    }
    const kind = (raw as { kind: string }).kind;
    const def = this.triggers.get(kind);
    if (!def) throw new Error(`Unknown trigger block kind: ${kind}`);
    return def.schema.parse(raw) as { kind: string; [key: string]: unknown };
  }

  validateCondition(raw: unknown): { kind: string; [key: string]: unknown } {
    if (typeof raw !== 'object' || raw === null || typeof (raw as { kind?: unknown }).kind !== 'string') {
      throw new Error('Condition block must be an object with a string kind');
    }
    const kind = (raw as { kind: string }).kind;
    const def = this.conditions.get(kind);
    if (!def) throw new Error(`Unknown condition block kind: ${kind}`);
    return def.schema.parse(raw) as { kind: string; [key: string]: unknown };
  }

  validateAction(raw: unknown): { kind: string; [key: string]: unknown } {
    if (typeof raw !== 'object' || raw === null || typeof (raw as { kind?: unknown }).kind !== 'string') {
      throw new Error('Action block must be an object with a string kind');
    }
    const kind = (raw as { kind: string }).kind;
    const def = this.actions.get(kind);
    if (!def) throw new Error(`Unknown action block kind: ${kind}`);
    return def.schema.parse(raw) as { kind: string; [key: string]: unknown };
  }
}

export function createDefaultBlockRegistry(): BlockRegistry {
  const registry = new BlockRegistry();

  registry.registerTrigger<z.infer<typeof OnEventTriggerSchema>>({
    kind: 'on_event',
    schema: OnEventTriggerSchema,
    matches: (params, event) => event.type === params.event,
    formatText: (params) => `On event "${params.event}"`,
  });

  registry.registerTrigger<z.infer<typeof OnTurnStartTriggerSchema>>({
    kind: 'on_turn_start',
    schema: OnTurnStartTriggerSchema,
    matches: (_params, event) => event.type === 'turn_start',
    formatText: () => 'At turn start',
  });

  registry.registerTrigger<z.infer<typeof OnTurnEndTriggerSchema>>({
    kind: 'on_turn_end',
    schema: OnTurnEndTriggerSchema,
    matches: (_params, event) => event.type === 'turn_end',
    formatText: () => 'At turn end',
  });

  registry.registerTrigger<z.infer<typeof OnHitTriggerSchema>>({
    kind: 'on_hit',
    schema: OnHitTriggerSchema,
    matches: (_params, event) => event.type === 'hit',
    formatText: () => 'On hit',
  });

  registry.registerTrigger<z.infer<typeof OnDefeatTriggerSchema>>({
    kind: 'on_defeat',
    schema: OnDefeatTriggerSchema,
    matches: (_params, event) => event.type === 'defeat',
    formatText: () => 'On defeat',
  });

  registry.registerCondition<z.infer<typeof StatAtLeastConditionSchema>>({
    kind: 'stat_at_least',
    schema: StatAtLeastConditionSchema,
    evaluate: (params, ctx) => {
      const entity = pickEntity(ctx.state, params.subject);
      return (entity.stats[params.stat] ?? 0) >= params.value;
    },
    formatText: (params) => `if ${formatSubject(params.subject)} ${params.stat} >= ${params.value}`,
  });

  registry.registerCondition<z.infer<typeof StatAtMostConditionSchema>>({
    kind: 'stat_at_most',
    schema: StatAtMostConditionSchema,
    evaluate: (params, ctx) => {
      const entity = pickEntity(ctx.state, params.subject);
      return (entity.stats[params.stat] ?? 0) <= params.value;
    },
    formatText: (params) => `if ${formatSubject(params.subject)} ${params.stat} <= ${params.value}`,
  });

  registry.registerCondition<z.infer<typeof HasTagConditionSchema>>({
    kind: 'has_tag',
    schema: HasTagConditionSchema,
    evaluate: (params, ctx) => {
      const entity = pickEntity(ctx.state, params.subject);
      return entity.tags.includes(params.tag);
    },
    formatText: (params) => `if ${formatSubject(params.subject)} has tag "${params.tag}"`,
  });

  registry.registerCondition<z.infer<typeof ChanceConditionSchema>>({
    kind: 'chance',
    schema: ChanceConditionSchema,
    evaluate: (params, ctx) => ctx.rng.nextFloat() < params.probability,
    formatText: (params) => `with ${Math.round(params.probability * 100)}% chance`,
  });

  registry.registerAction<z.infer<typeof DealDamageActionSchema>>({
    kind: 'deal_damage',
    schema: DealDamageActionSchema,
    execute: (params, ctx) => {
      const entity = pickEntity(ctx.state, params.target);
      const currentHp = entity.stats.hp ?? 0;
      const nextHp = Math.max(0, currentHp - params.amount);
      entity.stats.hp = nextHp;
      return {
        summary: `dealt ${params.amount} damage to ${entity.id} (hp: ${currentHp} -> ${nextHp})`,
        values: { amount: params.amount, nextHp },
      };
    },
    formatText: (params) => `deal ${params.amount} damage to ${formatSubject(params.target)}`,
  });

  registry.registerAction<z.infer<typeof ModifyStatActionSchema>>({
    kind: 'modify_stat',
    schema: ModifyStatActionSchema,
    execute: (params, ctx) => {
      const entity = pickEntity(ctx.state, params.target);
      const prev = entity.stats[params.stat] ?? 0;
      const next = prev + params.delta;
      entity.stats[params.stat] = next;
      return {
        summary: `modified ${entity.id}.${params.stat} by ${params.delta} (${prev} -> ${next})`,
        values: { prev, next, delta: params.delta },
      };
    },
    formatText: (params) => {
      const sign = params.delta >= 0 ? '+' : '';
      return `change ${formatSubject(params.target)} ${params.stat} by ${sign}${params.delta}`;
    },
  });

  registry.registerAction<z.infer<typeof AddTagActionSchema>>({
    kind: 'add_tag',
    schema: AddTagActionSchema,
    execute: (params, ctx) => {
      const entity = pickEntity(ctx.state, params.target);
      if (!entity.tags.includes(params.tag)) {
        entity.tags.push(params.tag);
      }
      return {
        summary: `added tag "${params.tag}" to ${entity.id}`,
        values: { tag: params.tag },
      };
    },
    formatText: (params) => `apply tag "${params.tag}" to ${formatSubject(params.target)}`,
  });

  registry.registerAction<z.infer<typeof RollBonusActionSchema>>({
    kind: 'roll_bonus',
    schema: RollBonusActionSchema as unknown as z.ZodObject<z.ZodRawShape>,
    execute: (params, ctx) => {
      const entity = pickEntity(ctx.state, params.target);
      const rolled = ctx.rng.intRange(params.min, params.max);
      const prev = entity.stats[params.stat] ?? 0;
      const next = prev + rolled;
      entity.stats[params.stat] = next;
      return {
        summary: `rolled ${rolled} (${params.min}..${params.max}) for ${entity.id}.${params.stat} (${prev} -> ${next})`,
        values: { rolled, prev, next },
      };
    },
    formatText: (params) =>
      `add ${params.min}-${params.max} random ${params.stat} to ${formatSubject(params.target)}`,
  });

  return registry;
}

export type { Tag };
