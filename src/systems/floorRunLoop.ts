/**
 * DOM-free 5-room Floor Run controller for PIP — the Sword.
 *
 * Wraps the pure-core `src/game/core/floorRun.ts` state machine with listener
 * notifications, deterministic save/load snapshots, and bridge-friendly actions
 * without interfering with the locked 1-fight `SliceLoop`.
 */
import { z } from 'zod';
import {
  BladeTintSchema,
  CrossroadsBranchSchema,
  EdgeRuneIdSchema,
  FloorRunPhaseSchema,
  FloorRunStateSchema,
  GuardIdSchema,
  RoomRewardIdSchema,
  TurnResolutionSchema,
  advanceToNextFloor,
  chooseFloorShrine,
  confirmFloorFight,
  createFloorRun,
  enterFloorRoom,
  getFloorRunSummary,
  pickEdgeRune,
  pickFloorModeHost,
  pickOpeningHost,
  pickRoomReward,
  rerollFloorFight,
  rollFloorFight,
  setFloorFightTrays,
  whisperOnFloorMap,
  type CrossroadsBranch,
  type EdgeRuneId,
  type FloorRunContent,
  type FloorRunState,
  type GuardForgeResult,
  type RoomRewardId,
  type TurnResolution,
} from '../game/core/index.ts';

export const FloorRunSummarySchema = z.strictObject({
  phase: FloorRunPhaseSchema,
  floor: z.number().int().min(1),
  roomsCleared: z.number().int().min(0),
  diceCount: z.number().int().min(0),
  maxDieFaces: z.number().int().min(0),
  steel: z.number().int().min(0),
  hostHp: z.number().int().min(0),
  hostLevel: z.number().int().min(0),
  deathNotches: z.number().int().min(0),
  ghostTraitCount: z.number().int().min(0),
  suspicion: z.number().int().min(0),
  alignment: z.number().int(),
  bladeTint: BladeTintSchema,
  guardId: GuardIdSchema,
  edgeRuneId: EdgeRuneIdSchema.nullable(),
});
export type FloorRunSummary = z.infer<typeof FloorRunSummarySchema>;

export const FloorRunSnapshotSchema = z.strictObject({
  tick: z.number().int().min(0),
  state: FloorRunStateSchema,
  summary: FloorRunSummarySchema,
  lastResolution: TurnResolutionSchema.nullable(),
});
export type FloorRunSnapshot = z.infer<typeof FloorRunSnapshotSchema>;

export const FloorRunSaveSchema = z.strictObject({
  schemaVersion: z.literal(1),
  tick: z.number().int().min(0),
  state: FloorRunStateSchema,
  lastResolution: TurnResolutionSchema.nullable(),
});
export type FloorRunSave = z.infer<typeof FloorRunSaveSchema>;

export const FloorRunStartOptionsSchema = z.strictObject({
  seed: z.number().int().optional(),
  totalRooms: z.number().int().min(1).max(10).optional(),
  crossroadsRoomIndex: z.number().int().min(1).max(10).optional(),
  floor: z.number().int().min(1).max(9).optional(),
});
export type FloorRunStartOptions = z.infer<typeof FloorRunStartOptionsSchema>;

export type FloorRunListener = (snapshot: FloorRunSnapshot) => void;

export const DEFAULT_FLOOR_RUN_SEED = 7;

export class FloorRunLoop {
  private readonly content: FloorRunContent;
  private readonly listeners = new Set<FloorRunListener>();
  private currentState: FloorRunState;
  private currentLastResolution: TurnResolution | null = null;
  private currentTick = 0;

  constructor(options: { seed?: number; content: FloorRunContent }) {
    this.content = options.content;
    this.currentState = createFloorRun({
      seed: Math.trunc(options.seed ?? DEFAULT_FLOOR_RUN_SEED),
      content: this.content,
    });
  }

  get state(): FloorRunState {
    return this.currentState;
  }

  get tick(): number {
    return this.currentTick;
  }

  subscribe(listener: FloorRunListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  snapshot(): FloorRunSnapshot {
    return {
      tick: this.currentTick,
      state: structuredClone(this.currentState),
      summary: getFloorRunSummary(this.currentState),
      lastResolution: this.currentLastResolution ? structuredClone(this.currentLastResolution) : null,
    };
  }

  start(options: FloorRunStartOptions = {}): FloorRunSnapshot {
    const parsed = FloorRunStartOptionsSchema.parse(options);
    const nextSeed = parsed.seed !== undefined
      ? parsed.seed
      : typeof this.currentState.seed === 'number'
        ? this.currentState.seed + 1
        : DEFAULT_FLOOR_RUN_SEED;
    this.currentState = createFloorRun({
      seed: nextSeed,
      content: this.content,
      totalRooms: parsed.totalRooms,
      crossroadsRoomIndex: parsed.crossroadsRoomIndex,
      floor: parsed.floor,
    });
    this.currentLastResolution = null;
    this.currentTick += 1;
    return this.emit();
  }

  pickHost(candidateIndex: number): FloorRunSnapshot {
    this.currentState = pickOpeningHost(this.currentState, candidateIndex);
    this.currentTick += 1;
    return this.emit();
  }

  whisper(): { applied: boolean; snapshot: FloorRunSnapshot } {
    const res = whisperOnFloorMap(this.currentState);
    this.currentState = res.state;
    this.currentTick += 1;
    return { applied: res.applied, snapshot: this.emit() };
  }

  enterRoom(branch?: CrossroadsBranch): FloorRunSnapshot {
    const validBranch = branch !== undefined ? CrossroadsBranchSchema.parse(branch) : undefined;
    this.currentState = enterFloorRoom(this.currentState, this.content, { branch: validBranch });
    this.currentLastResolution = null;
    this.currentTick += 1;
    return this.emit();
  }

  roll(): FloorRunSnapshot {
    this.currentState = rollFloorFight(this.currentState);
    this.currentTick += 1;
    return this.emit();
  }

  reroll(dieIndices: readonly number[]): FloorRunSnapshot {
    this.currentState = rerollFloorFight(this.currentState, dieIndices);
    this.currentTick += 1;
    return this.emit();
  }

  setTrays(parryIndices: readonly number[]): FloorRunSnapshot {
    this.currentState = setFloorFightTrays(this.currentState, parryIndices);
    this.currentTick += 1;
    return this.emit();
  }

  confirm(): { resolution: TurnResolution; snapshot: FloorRunSnapshot } {
    const res = confirmFloorFight(this.currentState, this.content);
    this.currentState = res.state;
    this.currentLastResolution = res.resolution;
    this.currentTick += 1;
    return {
      resolution: structuredClone(res.resolution),
      snapshot: this.emit(),
    };
  }

  pickRune(runeId: EdgeRuneId): FloorRunSnapshot {
    this.currentState = pickEdgeRune(this.currentState, EdgeRuneIdSchema.parse(runeId));
    this.currentTick += 1;
    return this.emit();
  }

  pickReward(rewardId: RoomRewardId): FloorRunSnapshot {
    this.currentState = pickRoomReward(this.currentState, RoomRewardIdSchema.parse(rewardId), this.content);
    this.currentTick += 1;
    return this.emit();
  }

  chooseShrine(choice: 'mercy' | 'bleed' | 'skip'): FloorRunSnapshot {
    this.currentState = chooseFloorShrine(this.currentState, choice, this.content);
    this.currentTick += 1;
    return this.emit();
  }

  pickFloorHost(candidateIndex: number): FloorRunSnapshot {
    this.currentState = pickFloorModeHost(this.currentState, candidateIndex);
    this.currentTick += 1;
    return this.emit();
  }

  advanceFloor(): { guardForge: GuardForgeResult; snapshot: FloorRunSnapshot } {
    const res = advanceToNextFloor(this.currentState, this.content);
    this.currentState = res.state;
    this.currentLastResolution = null;
    this.currentTick += 1;
    return {
      guardForge: res.guardForge,
      snapshot: this.emit(),
    };
  }

  exportSave(): FloorRunSave {
    return FloorRunSaveSchema.parse({
      schemaVersion: 1,
      tick: this.currentTick,
      state: structuredClone(this.currentState),
      lastResolution: this.currentLastResolution ? structuredClone(this.currentLastResolution) : null,
    });
  }

  importSave(raw: unknown): FloorRunSnapshot {
    const parsed = FloorRunSaveSchema.parse(raw);
    this.currentState = structuredClone(parsed.state);
    this.currentLastResolution = parsed.lastResolution ? structuredClone(parsed.lastResolution) : null;
    this.currentTick = parsed.tick;
    return this.emit();
  }

  private emit(): FloorRunSnapshot {
    const snap = this.snapshot();
    for (const listener of this.listeners) {
      listener(snap);
    }
    return snap;
  }
}
