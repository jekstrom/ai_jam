import { SeededRng, hashSeed } from '../engine/rng.ts';
import {
  createDefaultBlockRegistry,
  type BlockRegistry,
  type EffectEvent,
  type EntityState,
  type ResolverState,
} from './blocks.ts';
import type { EffectLike } from './text.ts';

export interface ResolutionStep {
  effectId: string;
  triggered: boolean;
  conditionsPassed: boolean;
  actions: Array<{
    kind: string;
    summary: string;
    values?: Record<string, number | string | boolean>;
  }>;
}

export interface ResolutionResult {
  state: ResolverState;
  steps: ResolutionStep[];
  rngStateAfter: number;
}

function cloneEntity(entity: EntityState): EntityState {
  return {
    id: entity.id,
    stats: { ...entity.stats },
    tags: [...entity.tags],
  };
}

export function cloneResolverState(state: ResolverState): ResolverState {
  return {
    self: cloneEntity(state.self),
    target: cloneEntity(state.target),
  };
}

export function resolveEffects(
  effects: ReadonlyArray<EffectLike>,
  event: EffectEvent,
  initialState: ResolverState,
  seedOrRng: number | string | SeededRng,
  registry: BlockRegistry = createDefaultBlockRegistry(),
): ResolutionResult {
  const rng =
    seedOrRng instanceof SeededRng
      ? seedOrRng
      : new SeededRng(typeof seedOrRng === 'string' ? hashSeed(seedOrRng) : seedOrRng);

  const state = cloneResolverState(initialState);
  const steps: ResolutionStep[] = [];

  for (const effect of effects) {
    const triggerDef = registry.getTrigger(effect.trigger.kind);
    if (!triggerDef) {
      throw new Error(`Unknown trigger kind "${effect.trigger.kind}" on effect "${effect.id}"`);
    }
    const triggered = triggerDef.matches(effect.trigger, event);
    if (!triggered) {
      steps.push({ effectId: effect.id, triggered: false, conditionsPassed: false, actions: [] });
      continue;
    }

    let conditionsPassed = true;
    for (const condition of effect.conditions) {
      const condDef = registry.getCondition(condition.kind);
      if (!condDef) {
        throw new Error(`Unknown condition kind "${condition.kind}" on effect "${effect.id}"`);
      }
      if (!condDef.evaluate(condition, { state, event, rng })) {
        conditionsPassed = false;
        break;
      }
    }

    if (!conditionsPassed) {
      steps.push({ effectId: effect.id, triggered: true, conditionsPassed: false, actions: [] });
      continue;
    }

    const executedActions: ResolutionStep['actions'] = [];
    for (const action of effect.actions) {
      const actDef = registry.getAction(action.kind);
      if (!actDef) {
        throw new Error(`Unknown action kind "${action.kind}" on effect "${effect.id}"`);
      }
      const res = actDef.execute(action, { state, event, rng });
      executedActions.push({
        kind: action.kind,
        summary: res.summary,
        ...(res.values !== undefined ? { values: res.values } : {}),
      });
    }

    steps.push({
      effectId: effect.id,
      triggered: true,
      conditionsPassed: true,
      actions: executedActions,
    });
  }

  return { state, steps, rngStateAfter: rng.state };
}
