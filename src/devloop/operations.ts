/**
 * Typed operation definitions for the dev loop.
 *
 * Each operation has a name, a description, where it executes, and Zod input and
 * output schemas. Failures are structured { code, message, details? } (see errors.ts).
 *
 * These definitions are transport-neutral so the Phase A tool registry
 * (CLI `npm run tool`, MCP `npm run mcp`) can register them as-is. See
 * docs/DEVLOOP.md "Registering with the tool registry".
 */
import { z } from 'zod';
import { BootAssetsStatusSchema } from '../assets/bootSchemas.ts';
import { FlowSceneIdSchema, FlowSnapshotSchema } from '../systems/sceneFlow.ts';
import { InputActionSchema, KeybindMapSchema } from '../systems/input.ts';
import { AudioBusNameSchema, AudioMixerSnapshotSchema } from '../systems/audioMixer.ts';
import { AccessibilityPatchSchema, AccessibilitySettingsSchema } from '../systems/accessibility.ts';
import { SaveSlotIdSchema, SaveSlotMetaSchema } from '../systems/saveSlots.ts';
import { TelemetryEventSchema } from '../systems/telemetrySchema.ts';
import { PerfGuardSettingsSchema } from '../dice/perfGuard.ts';
import { HERO_DIE_CAP_MAX, HERO_DIE_CAP_MIN, SPHERE_FACE_BUCKET } from '../dice/handoff.ts';
import { DieFacesSchema } from '../content/schemas.ts';
import {
  CrossroadsBranchSchema,
  DieTraySchema,
  EdgeRuneIdSchema,
  FightHostConfigSchema,
  FightStateSchema,
  GuardAlignmentBandSchema,
  GuardIdSchema,
  HostClassIdSchema,
  RoomRewardIdSchema,
  TurnResolutionSchema,
} from '../game/core/index.ts';
import {
  SliceLoopStateIdSchema,
  SliceSnapshotSchema,
} from '../systems/sliceLoop.ts';
import {
  FloorRunSnapshotSchema,
  FloorRunStartOptionsSchema,
} from '../systems/floorRunLoop.ts';

import { ToolErrorSchema } from './errors.ts';
import { JumpRequestSchema, PRESET_IDS, SCENE_IDS } from './jumps.ts';

export type OperationTarget = 'game' | 'server';

export interface OperationDef<I extends z.ZodType = z.ZodType, O extends z.ZodType = z.ZodType> {
  name: string;
  description: string;
  target: OperationTarget;
  input: I;
  output: O;
  errors: z.ZodType;
}

function op<const N extends string, I extends z.ZodType, O extends z.ZodType>(def: Omit<OperationDef<I, O>, 'errors' | 'name'> & { name: N }): Omit<OperationDef<I, O>, 'name'> & { name: N } {
  return { ...def, errors: ToolErrorSchema };
}

const TunableValueSchema = z.union([z.number(), z.boolean(), z.string()]);

export const TunableDescriptorSchema = z.object({
  key: z.string(),
  kind: z.enum(['number', 'boolean', 'enum']),
  group: z.string(),
  description: z.string(),
  default: TunableValueSchema,
  value: TunableValueSchema,
  min: z.number().optional(),
  max: z.number().optional(),
  step: z.number().optional(),
  integer: z.boolean().optional(),
  options: z.array(z.string()).optional(),
  schema: z.unknown(),
});

export const SceneStateSchema = z.object({
  seed: z.number(),
  rngState: z.number(),
  tick: z.number(),
  x: z.number(),
  y: z.number(),
  vx: z.number(),
  vy: z.number(),
  bounces: z.number(),
  hue: z.number(),
});

export const SceneEventSchema = z.object({
  kind: z.enum(['tick', 'bounce']),
  tick: z.number(),
  walls: z.array(z.string()),
});

export const StepRecordSchema = z.object({ index: z.number(), event: SceneEventSchema });

export const SimStatusSchema = z.object({
  mode: z.enum(['running', 'paused']),
  eventsApplied: z.number(),
  last: StepRecordSchema.nullable(),
});

export const JumpInfoSchema = z.object({
  scene: z.string(),
  seed: z.number().nullable(),
  preset: z.string().nullable(),
  source: z.enum(['url', 'api', 'bridge']),
});

export const StateSnapshotSchema = z.object({
  sceneId: z.string(),
  scene: SceneStateSchema,
  sim: SimStatusSchema,
  tunables: z.record(z.string(), TunableValueSchema),
  lastJump: JumpInfoSchema.nullable(),
  jumpError: ToolErrorSchema.nullable(),
  hot: z.object({
    reloads: z.number(),
    systemSwaps: z.number(),
    rendererSwaps: z.number(),
    storeRestored: z.boolean(),
  }),
  page: z.object({ url: z.string(), dev: z.boolean(), uptimeMs: z.number() }),
});

export const LogEntrySchema = z.object({
  seq: z.number(),
  time: z.string(),
  level: z.enum(['debug', 'log', 'info', 'warn', 'error']),
  source: z.enum(['console', 'window', 'rejection', 'hmr']),
  message: z.string(),
});

const Empty = z.strictObject({});

export const bridgeStatus = op({
  name: 'bridge.status',
  description: 'Dev server and bridge status: connected game pages, protocol version, project root.',
  target: 'server',
  input: Empty,
  output: z.object({
    protocol: z.number(),
    games: z.array(z.object({ id: z.string(), page: z.string().nullable(), connectedAt: z.string() })),
    clients: z.number(),
    root: z.string(),
    tunablesFile: z.string(),
  }),
});

export const opsList = op({
  name: 'ops.list',
  description: 'Lists every dev bridge operation with JSON Schema for its input and output.',
  target: 'server',
  input: Empty,
  output: z.object({
    operations: z.array(z.object({
      name: z.string(),
      description: z.string(),
      target: z.enum(['game', 'server']),
      inputSchema: z.unknown(),
      outputSchema: z.unknown(),
    })),
  }),
});

export const stateSnapshot = op({
  name: 'state.snapshot',
  description: 'Returns the running game state as JSON: scene state, stepper mode, tunables, last jump and HMR counters.',
  target: 'game',
  input: Empty,
  output: StateSnapshotSchema,
});

export const tunablesList = op({
  name: 'tunables.list',
  description: 'Lists tunable declarations (kind, group, range, default, JSON Schema) with current values.',
  target: 'game',
  input: z.strictObject({ group: z.string().optional() }),
  output: z.object({ tunables: z.array(TunableDescriptorSchema) }),
});

export const tunablesSet = op({
  name: 'tunables.set',
  description: 'Sets one or more tunables in the running game. Atomic: if any value is invalid nothing changes.',
  target: 'game',
  input: z.strictObject({ values: z.record(z.string(), TunableValueSchema) }),
  output: z.object({ changed: z.array(z.string()), values: z.record(z.string(), TunableValueSchema) }),
});

export const tunablesReset = op({
  name: 'tunables.reset',
  description: 'Resets the given tunables (or all) to their declared defaults in the running game.',
  target: 'game',
  input: z.strictObject({ keys: z.array(z.string()).optional() }),
  output: z.object({ values: z.record(z.string(), TunableValueSchema) }),
});

export const tunablesWrite = op({
  name: 'tunables.write',
  description: 'Persists tunables to data/tunables.json (validated, atomic write). Without "values", writes the running game\'s current values.',
  target: 'server',
  input: z.strictObject({ values: z.record(z.string(), TunableValueSchema).optional() }),
  output: z.object({ path: z.string(), written: z.record(z.string(), TunableValueSchema), bytes: z.number() }),
});

export const debugJump = op({
  name: 'debug.jump',
  description: `Restarts the chosen scene with a seed and/or state preset. Scenes: ${SCENE_IDS.join(', ')}. Presets: ${PRESET_IDS.join(', ')}.`,
  target: 'game',
  input: JumpRequestSchema,
  output: z.object({ jump: JumpInfoSchema, scene: SceneStateSchema }),
});

export const simPause = op({
  name: 'sim.pause',
  description: 'Pauses the simulation.',
  target: 'game',
  input: Empty,
  output: SimStatusSchema,
});

export const simResume = op({
  name: 'sim.resume',
  description: 'Resumes the simulation.',
  target: 'game',
  input: Empty,
  output: SimStatusSchema,
});

export const simStep = op({
  name: 'sim.step',
  description: 'Applies exactly N simulation events (default 1) and leaves the simulation paused.',
  target: 'game',
  input: z.strictObject({ count: z.int().min(1).max(100000).optional() }),
  output: SimStatusSchema.extend({ stepped: z.array(StepRecordSchema) }),
});

export const simRun = op({
  name: 'sim.run',
  description: 'Runs N simulation events as fast as possible, ignoring pause and real time, then restores the previous pause mode.',
  target: 'game',
  input: z.strictObject({ ticks: z.int().min(1).max(1000000) }),
  output: SimStatusSchema.extend({ ran: z.number(), elapsedMs: z.number(), bounces: z.number() }),
});

export const captureScreenshot = op({
  name: 'capture.screenshot',
  description: 'Saves a PNG of the game canvas (optionally the whole page) under the project root. Default captures/screenshots/<timestamp>.png.',
  target: 'game',
  input: z.strictObject({
    path: z.string().optional().describe('Relative path under the project root ending in .png'),
    target: z.enum(['canvas', 'page']).optional(),
  }),
  output: z.object({ path: z.string(), absolutePath: z.string(), width: z.number(), height: z.number(), bytes: z.number(), target: z.enum(['canvas', 'page']) }),
});

export const captureRecordStart = op({
  name: 'capture.recordStart',
  description: 'Starts recording the game canvas to WebM (same recorder as the F9 hotkey), without a keyboard or download.',
  target: 'game',
  input: z.strictObject({}),
  output: z.strictObject({ recording: z.boolean(), alreadyRecording: z.boolean() }),
});

export const captureRecordStop = op({
  name: 'capture.recordStop',
  description: 'Stops the canvas recording started by capture.recordStart and saves the WebM under the project root (default captures/recordings/<timestamp>.webm).',
  target: 'game',
  input: z.strictObject({
    path: z.string().min(1).optional().describe('Relative .webm path inside the project root.'),
  }),
  output: z.strictObject({
    path: z.string(),
    absolutePath: z.string(),
    bytes: z.number(),
    seconds: z.number(),
    mimeType: z.string(),
  }),
});

export const logsRecent = op({
  name: 'logs.recent',
  description: 'Returns recent console output, uncaught errors and HMR errors from the game page.',
  target: 'game',
  input: z.strictObject({
    limit: z.int().min(1).max(1000).optional(),
    level: z.enum(['debug', 'log', 'info', 'warn', 'error']).optional(),
    sinceSeq: z.int().min(0).optional(),
  }),
  output: z.object({ entries: z.array(LogEntrySchema), latestSeq: z.number(), dropped: z.number() }),
});


export const flowStatus = op({
  name: 'flow.status',
  description: 'Returns the current scene flow state, fade phase, and allowed transitions.',
  target: 'game',
  input: Empty,
  output: FlowSnapshotSchema,
});

export const flowTransition = op({
  name: 'flow.transition',
  description: 'Transitions the scene flow state machine to a declared target scene.',
  target: 'game',
  input: z.strictObject({
    to: FlowSceneIdSchema,
    instant: z.boolean().optional(),
  }),
  output: FlowSnapshotSchema,
});

export const inputInject = op({
  name: 'input.inject',
  description: 'Injects a typed input action state into the running game.',
  target: 'game',
  input: z.strictObject({
    action: InputActionSchema,
    pressed: z.boolean().default(true),
    value: z.number().min(0).max(1).optional(),
    durationTicks: z.int().min(0).max(600).optional(),
  }),
  output: z.object({
    action: InputActionSchema,
    pressed: z.boolean(),
    value: z.number(),
    durationTicks: z.number(),
  }),
});

export const inputBindings = op({
  name: 'input.bindings',
  description: 'Returns the active action-to-device keybind map.',
  target: 'game',
  input: Empty,
  output: z.object({ bindings: KeybindMapSchema }),
});

export const audioStatus = op({
  name: 'audio.status',
  description: 'Returns the audio mixer bus settings, effective gains, ducking factor, and MediaStream tap status.',
  target: 'game',
  input: Empty,
  output: AudioMixerSnapshotSchema,
});

export const assetsStatus = op({
  name: 'assets.status',
  description: 'Returns boot loading progress and the ids of loaded, failed and skipped assets.',
  target: 'game',
  input: Empty,
  output: BootAssetsStatusSchema,
});

export const audioSetVolume = op({
  name: 'audio.setVolume',
  description: 'Sets an audio mixer bus volume (0..1) and/or global mute state.',
  target: 'game',
  input: z.strictObject({
    bus: AudioBusNameSchema.optional(),
    volume: z.number().min(0).max(1).optional(),
    muted: z.boolean().optional(),
  }),
  output: AudioMixerSnapshotSchema,
});

export const accessibilityGet = op({
  name: 'accessibility.get',
  description: 'Returns current persisted accessibility settings.',
  target: 'game',
  input: Empty,
  output: AccessibilitySettingsSchema,
});

export const accessibilitySet = op({
  name: 'accessibility.set',
  description: 'Updates and persists accessibility settings (reducedMotion, colorblindMode, textScale, highContrastFocus).',
  target: 'game',
  input: AccessibilityPatchSchema,
  output: AccessibilitySettingsSchema,
});

export const savesList = op({
  name: 'saves.list',
  description: 'Lists saved slot metadata ordered by most recent save.',
  target: 'game',
  input: Empty,
  output: z.object({ slots: z.array(SaveSlotMetaSchema) }),
});

export const TelemetryBridgeStatusSchema = z.strictObject({
  enabled: z.boolean(),
  collecting: z.boolean(),
  networkAllowed: z.boolean(),
  reason: z.string().nullable(),
  sessionId: z.string(),
  queued: z.number().int().min(0),
  recorded: z.number().int().min(0),
  sent: z.number().int().min(0),
  dropped: z.number().int().min(0),
  flushes: z.number().int().min(0),
  lastFlushAt: z.number().nullable(),
  lastFlushOk: z.boolean().nullable(),
  sinks: z.array(z.string()),
});

export const telemetryStatus = op({
  name: 'telemetry.live',
  description: 'Returns the live telemetry state of the running game: collecting, network allowed, reason, and counters.',
  target: 'game',
  input: Empty,
  output: TelemetryBridgeStatusSchema,
});

export const telemetryEvents = op({
  name: 'telemetry.recent',
  description: 'Returns telemetry events recorded by the running dev game, optionally filtered by event name and session id.',
  target: 'game',
  input: z.strictObject({
    name: z.string().min(1).optional(),
    sessionId: z.string().min(1).optional(),
    limit: z.number().int().min(1).max(2000).optional(),
  }),
  output: z.strictObject({ events: z.array(TelemetryEventSchema), total: z.number().int().min(0) }),
});

export const telemetryFlush = op({
  name: 'telemetry.flush',
  description: 'Flushes queued telemetry events in the running game to its sinks.',
  target: 'game',
  input: Empty,
  output: TelemetryBridgeStatusSchema,
});

export const telemetrySetEnabled = op({
  name: 'telemetry.setEnabled',
  description: 'Sets the player telemetry choice in the running game, the same as the Settings toggle.',
  target: 'game',
  input: z.strictObject({ enabled: z.boolean() }),
  output: TelemetryBridgeStatusSchema,
});


export const DiceSpikeStatsSchema = z.strictObject({
  active: z.boolean(),
  mode: z.enum(['worker', 'main', 'none']),
  bodyCount: z.number().int().min(0),
  sleepingCount: z.number().int().min(0),
  settledCount: z.number().int().min(0),
  heroDieCap: z.number().int().min(100).max(3000),
  lastStepMs: z.number().min(0),
  meanStepMs: z.number().min(0),
  p95StepMs: z.number().min(0),
  maxStepMs: z.number().min(0),
  totalSteps: z.number().int().min(0),
  fluidMass: z.number().min(0),
});

export const diceReshape = op({
  name: 'dice.reshape',
  description: 'Reshapes active dice in the physics spike to a new face count, swapping colliders immediately and emitting reshape events.',
  target: 'game',
  input: z.strictObject({
    ids: z.array(z.number().int().min(1)).max(HERO_DIE_CAP_MAX).optional(),
    count: z.number().int().min(1).max(HERO_DIE_CAP_MAX).default(100),
    newFaces: DieFacesSchema,
    seed: z.number().int().default(2027),
  }),
  output: z.strictObject({
    active: z.boolean(),
    reshaped: z.number().int().min(0),
    toBucket: z.number().int().min(2).max(SPHERE_FACE_BUCKET),
    elapsedMs: z.number().min(0),
  }),
});

export const diceHullBudget = op({
  name: 'dice.hullBudget',
  description: 'Reads the budgeted-hull slot count and active hull bodies, and optionally forces the budget (null resumes auto-tuning) or moves the camera/tray focus point.',
  target: 'game',
  input: z.strictObject({
    budget: z.number().int().min(0).max(3000).nullable().optional(),
    focus: z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]).optional(),
  }),
  output: z.strictObject({
    active: z.boolean(),
    hullBudget: z.number().int().min(0),
    hullBodiesActive: z.number().int().min(0),
    hullBudgetForced: z.boolean(),
  }),
});

export const diceSpikeStats = op({
  name: 'dice.spikeStats',
  description: 'Returns live Rapier dice physics spike stats (body count, step ms, sleeping count, hero-die cap).',
  target: 'game',
  input: Empty,
  output: DiceSpikeStatsSchema,
});

const PerfGuardCapSchema = z.number().int().min(HERO_DIE_CAP_MIN).max(HERO_DIE_CAP_MAX);
const PerfGuardStatusSchema = z.strictObject({
  settings: PerfGuardSettingsSchema,
  currentCap: PerfGuardCapSchema,
  renderCapLimit: PerfGuardCapSchema,
  effectiveCap: PerfGuardCapSchema,
  engineAutoTuneCap: PerfGuardCapSchema,
  heroDieCap: PerfGuardCapSchema,
  workerMeanStepMs: z.number().finite().min(0),
  workerP95StepMs: z.number().finite().min(0),
  ticksPerSec: z.number().finite().min(0),
  droppedSeconds: z.number().finite().min(0),
  eventRingOverflows: z.number().int().min(0),
  avgFrameMs: z.number().finite().min(0),
  p95FrameMs: z.number().finite().min(0),
  sampleCount: z.number().int().min(0),
  adjustments: z.number().int().min(0),
  lastDirection: z.enum(['down', 'up', 'manual', 'none']),
});

export const perfGuardStatus = op({
  name: 'perf_guard.status',
  description: 'Returns the live performance guard state, render limit, engine auto-tune cap, effective hero-die cap and physics worker stats.',
  target: 'game',
  input: Empty,
  output: PerfGuardStatusSchema,
});

export const perfGuardSet = op({
  name: 'perf_guard.set',
  description: 'Updates performance guard settings (enabled, targetFrameMs, minHeroCap, maxHeroCap) or applies a manual render cap limit (manualCap).',
  target: 'game',
  input: z.strictObject({
    enabled: z.boolean().optional(),
    targetFrameMs: z.number().finite().min(8).max(100).optional(),
    minHeroCap: z.number().int().min(HERO_DIE_CAP_MIN).max(HERO_DIE_CAP_MAX).optional(),
    maxHeroCap: z.number().int().min(HERO_DIE_CAP_MIN).max(HERO_DIE_CAP_MAX).optional(),
    manualCap: z.number().int().min(HERO_DIE_CAP_MIN).max(HERO_DIE_CAP_MAX).optional(),
  }),
  output: PerfGuardStatusSchema,
});

export const fightState = op({
  name: 'fight.state',
  description: 'Returns a read-only snapshot of the active slice state, fixed host list, FightState, and last turn resolution.',
  target: 'game',
  input: Empty,
  output: SliceSnapshotSchema,
});

export const fightRoll = op({
  name: 'fight.roll',
  description: 'Rolls Pip\'s dice pool for the current fight turn.',
  target: 'game',
  input: Empty,
  output: z.strictObject({
    sliceState: SliceLoopStateIdSchema,
    state: FightStateSchema,
  }),
});

export const fightReroll = op({
  name: 'fight.reroll',
  description: 'Rerolls up to rerollLimit chosen die indices once during the current turn.',
  target: 'game',
  input: z.strictObject({
    dieIndices: z.array(z.number().int().min(0)).max(256),
  }),
  output: z.strictObject({
    sliceState: SliceLoopStateIdSchema,
    state: FightStateSchema,
  }),
});

export const fightSetTray = op({
  name: 'fight.setTray',
  description: 'Assigns the specified die indices to the "attack" or "parry" tray.',
  target: 'game',
  input: z.strictObject({
    dieIndices: z.array(z.number().int().min(0)).max(256),
    tray: DieTraySchema,
  }),
  output: z.strictObject({
    sliceState: SliceLoopStateIdSchema,
    state: FightStateSchema,
  }),
});

export const fightConfirm = op({
  name: 'fight.confirm',
  description: 'Commits the current fight turn, returning the updated FightState and TurnResolution.',
  target: 'game',
  input: Empty,
  output: z.strictObject({
    sliceState: SliceLoopStateIdSchema,
    state: FightStateSchema,
    resolution: TurnResolutionSchema,
  }),
});

export const slicePickHost = op({
  name: 'slice.pickHost',
  description: 'Picks a fixed host ("warrior", "thief", or "sorceress") and enters the Grave Goblin fight.',
  target: 'game',
  input: z.strictObject({
    hostClass: HostClassIdSchema,
  }),
  output: z.strictObject({
    sliceState: SliceLoopStateIdSchema,
    seed: z.number().int(),
    state: FightStateSchema,
  }),
});

export const sliceRestart = op({
  name: 'slice.restart',
  description: 'Restarts the slice loop at host_pick with seed+1 or an explicit seed.',
  target: 'game',
  input: z.strictObject({
    seed: z.number().int().optional(),
  }),
  output: z.strictObject({
    sliceState: SliceLoopStateIdSchema,
    seed: z.number().int(),
    hosts: z.array(FightHostConfigSchema),
  }),
});

export const SliceSaveResultSchema = z.strictObject({
  slotId: SaveSlotIdSchema,
  meta: SaveSlotMetaSchema,
  snapshot: SliceSnapshotSchema,
});

export const sliceSave = op({
  name: 'slice.save',
  description: 'Saves the active slice run (including PRNG stream states and fight state) to a SaveSlotManager slot.',
  target: 'game',
  input: z.strictObject({
    slotId: SaveSlotIdSchema.optional(),
    label: z.string().max(120).optional(),
  }),
  output: SliceSaveResultSchema,
});

export const sliceLoad = op({
  name: 'slice.load',
  description: 'Loads a saved slice run from a SaveSlotManager slot, restoring exact deterministic PRNG state.',
  target: 'game',
  input: z.strictObject({
    slotId: SaveSlotIdSchema.optional(),
  }),
  output: SliceSaveResultSchema,
});

export const sliceSavesList = op({
  name: 'slice.saves',
  description: 'Lists saved slice run slots ordered by most recent save.',
  target: 'game',
  input: Empty,
  output: z.strictObject({ slots: z.array(SaveSlotMetaSchema) }),
});

export const GuardForgeResultSchema = z.strictObject({
  forged: z.boolean(),
  floor: z.number().int().min(1),
  previousGuard: GuardIdSchema,
  nextGuard: GuardIdSchema,
  band: GuardAlignmentBandSchema.nullable(),
  steelRepair: z.literal(0),
});

export const runState = op({
  name: 'run.state',
  description: 'Returns a read-only snapshot and summary of the active 5-room Floor Run.',
  target: 'game',
  input: Empty,
  output: FloorRunSnapshotSchema,
});

export const runStart = op({
  name: 'run.start',
  description: 'Starts a fresh 5-room Floor Run at host_pick with generated candidates.',
  target: 'game',
  input: FloorRunStartOptionsSchema,
  output: FloorRunSnapshotSchema,
});

export const runPickHost = op({
  name: 'run.pickHost',
  description: 'Picks an opening generated host candidate by index and advances to floor_map.',
  target: 'game',
  input: z.strictObject({ candidateIndex: z.number().int().min(0).max(12) }),
  output: FloorRunSnapshotSchema,
});

export const runWhisper = op({
  name: 'run.whisper',
  description: 'Whispers to the host on the floor map (once per floor, Suspicion +1 up to 3).',
  target: 'game',
  input: Empty,
  output: z.strictObject({ applied: z.boolean(), snapshot: FloorRunSnapshotSchema }),
});

export const runEnterRoom = op({
  name: 'run.enterRoom',
  description: 'Enters the current room on the floor map (optional Crossroads branch: host_threat or steel_threat).',
  target: 'game',
  input: z.strictObject({ branch: CrossroadsBranchSchema.optional() }),
  output: FloorRunSnapshotSchema,
});

export const runRoll = op({
  name: 'run.roll',
  description: 'Rolls the current turn dice inside the active Floor Run fight.',
  target: 'game',
  input: Empty,
  output: FloorRunSnapshotSchema,
});

export const runReroll = op({
  name: 'run.reroll',
  description: 'Rerolls selected dice indices (up to host rerollLimit) inside the active Floor Run fight.',
  target: 'game',
  input: z.strictObject({ dieIndices: z.array(z.number().int().min(0)).min(1).max(32) }),
  output: FloorRunSnapshotSchema,
});

export const runSetTrays = op({
  name: 'run.setTrays',
  description: 'Assigns die indices to the Parry tray (remaining dice stay in Attack tray) for the active Floor Run fight.',
  target: 'game',
  input: z.strictObject({ parryIndices: z.array(z.number().int().min(0)).max(64) }),
  output: FloorRunSnapshotSchema,
});

export const runConfirm = op({
  name: 'run.confirm',
  description: 'Commits the active Floor Run fight turn and transitions on win, Floor Mode, or shatter.',
  target: 'game',
  input: Empty,
  output: z.strictObject({ resolution: TurnResolutionSchema, snapshot: FloorRunSnapshotSchema }),
});

export const runPickRune = op({
  name: 'run.pickRune',
  description: 'Picks an offered edge-socket rune after Room 1 in the active Floor Run.',
  target: 'game',
  input: z.strictObject({ runeId: EdgeRuneIdSchema }),
  output: FloorRunSnapshotSchema,
});

export const runPickReward = op({
  name: 'run.pickReward',
  description: 'Picks a post-fight room reward (Bind the Wound or Hone the Steel) in the active Floor Run.',
  target: 'game',
  input: z.strictObject({ rewardId: RoomRewardIdSchema }),
  output: FloorRunSnapshotSchema,
});

export const runChooseShrine = op({
  name: 'run.chooseShrine',
  description: 'Resolves the end-of-floor Shrine choice (mercy, bleed, or skip) and clears the floor.',
  target: 'game',
  input: z.strictObject({ choice: z.enum(['mercy', 'bleed', 'skip']) }),
  output: FloorRunSnapshotSchema,
});

export const runPickFloorHost = op({
  name: 'run.pickFloorHost',
  description: 'Picks a replacement host candidate during Floor Mode and resumes the floor run.',
  target: 'game',
  input: z.strictObject({ candidateIndex: z.number().int().min(0).max(12) }),
  output: FloorRunSnapshotSchema,
});

export const runAdvanceFloor = op({
  name: 'run.advanceFloor',
  description: 'Advances a cleared floor to floor + 1, firing Floor 4 & 7 deterministic Guard Forges.',
  target: 'game',
  input: Empty,
  output: z.strictObject({ guardForge: GuardForgeResultSchema, snapshot: FloorRunSnapshotSchema }),
});

export const DEVLOOP_OPERATIONS = [
  bridgeStatus,
  opsList,
  stateSnapshot,
  tunablesList,
  tunablesSet,
  tunablesReset,
  tunablesWrite,
  debugJump,
  simPause,
  simResume,
  simStep,
  simRun,
  captureScreenshot,
  captureRecordStart,
  captureRecordStop,
  logsRecent,
  flowStatus,
  flowTransition,
  inputInject,
  inputBindings,
  audioStatus,
  assetsStatus,
  audioSetVolume,
  accessibilityGet,
  accessibilitySet,
  savesList,
  telemetryStatus,
  telemetryEvents,
  telemetryFlush,
  telemetrySetEnabled,
  diceReshape,
  diceSpikeStats,
  diceHullBudget,
  perfGuardStatus,
  perfGuardSet,
  fightState,
  fightRoll,
  fightReroll,
  fightSetTray,
  fightConfirm,
  slicePickHost,
  sliceRestart,
  sliceSave,
  sliceLoad,
  sliceSavesList,
  runState,
  runStart,
  runPickHost,
  runWhisper,
  runEnterRoom,
  runRoll,
  runReroll,
  runSetTrays,
  runConfirm,
  runPickRune,
  runPickReward,
  runChooseShrine,
  runPickFloorHost,
  runAdvanceFloor,
] as const;

export type DevloopOperation = (typeof DEVLOOP_OPERATIONS)[number];
export type DevloopOperationName = DevloopOperation['name'];

export function findOperation(name: string): DevloopOperation | undefined {
  return DEVLOOP_OPERATIONS.find((o) => o.name === name);
}

/** JSON-Schema description of every operation, for docs, CLI help and registry adapters. */
export function describeOperations() {
  return DEVLOOP_OPERATIONS.map((o) => ({
    name: o.name,
    description: o.description,
    target: o.target,
    inputSchema: z.toJSONSchema(o.input, { io: 'input', unrepresentable: 'any' }),
    outputSchema: z.toJSONSchema(o.output, { io: 'output', unrepresentable: 'any' }),
  }));
}
