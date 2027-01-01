/**
 * Telemetry schemas, privacy filters and report math.
 *
 * This module is DOM-free and Node-free so the browser game, the QA tools and the
 * telemetry tools can share one definition of an event. See docs/TELEMETRY.md.
 */
import { z } from 'zod';

export const TELEMETRY_SCHEMA_VERSION = 1;

/** Limits that keep every stored string short and free of personal data. */
export const LIMITS = {
  string: 64,
  message: 200,
  stack: 600,
  stackLines: 6,
  name: 40,
  props: 16,
  numbers: 16,
} as const;

export const CORE_EVENT_NAMES = [
  'session_start',
  'session_end',
  'scene_enter',
  'scene_exit',
  'funnel_step',
  'error',
  'heartbeat',
  'setting_changed',
  'run_start',
  'run_end',
] as const;

export type CoreEventName = (typeof CORE_EVENT_NAMES)[number];

const NamePattern = /^[a-z][a-z0-9_]{0,39}$/;
const TokenPattern = /^[A-Za-z0-9_.:-]{1,64}$/;
const IdPattern = /^[a-z0-9]{8,40}$/;

export const EventNameSchema = z.string().regex(NamePattern);
export const TokenSchema = z.string().regex(TokenPattern);
export const SessionIdSchema = z.string().regex(IdPattern);

// ---------- privacy filters ----------

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const URL_WITH_QUERY = /\b(?:https?|wss?|file|blob):[^\s"'()]*\?[^\s"'()]*/gi;
const ANY_URL = /\b(?:https?|wss?|file):\/\/[^\s"'()]*/gi;
const IPV4 = /\b\d{1,3}(?:\.\d{1,3}){3}\b/g;
const LONG_HEX = /\b[0-9a-f]{24,}\b/gi;
const QUERY_TAIL = /\?[^\s"'()]*/g;

/** Removes emails, URLs, IP addresses and long hex strings from free text, then caps its length. */
export function scrubText(text: string, max: number): string {
  let out = String(text)
    .replace(EMAIL, '[email]')
    .replace(URL_WITH_QUERY, '[url]')
    .replace(ANY_URL, '[url]')
    .replace(IPV4, '[ip]')
    .replace(LONG_HEX, '[id]')
    .replace(QUERY_TAIL, '')
    .replace(/[\r\n\t]+/g, ' ')
    .trim();
  if (out.length > max) out = out.slice(0, max);
  return out;
}

/**
 * Cleans a stack trace: drops query strings from every URL, keeps at most
 * LIMITS.stackLines lines, scrubs personal data, and caps the total length.
 */
export function scrubStack(stack: string | undefined | null): string | undefined {
  if (!stack) return undefined;
  const lines = String(stack)
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
    .slice(0, LIMITS.stackLines)
    .map((l) => scrubText(l, 160));
  const joined = lines.join(' | ');
  return joined.length > LIMITS.stack ? joined.slice(0, LIMITS.stack) : joined;
}

/** Turns free text into a short token: letters, digits and _ . : - only. */
export function toToken(value: unknown, max: number = LIMITS.string): string {
  const raw = typeof value === 'string' ? value : String(value);
  const cleaned = scrubText(raw, max * 2).replace(/[^A-Za-z0-9_.:-]+/g, '_').replace(/^_+|_+$/g, '');
  const cut = cleaned.slice(0, max);
  return cut.length > 0 ? cut : 'unknown';
}

const BLOCKED_KEY = /(^|[_.-])(name|email|mail|user|username|account|ip|addr|address|agent|ua|phone|token|password|secret|auth|cookie|fingerprint)([_.-]|$)|useragent|userid|accountid/i;

export type PropValue = number | boolean | string;
export type Props = Record<string, PropValue>;

/**
 * Keeps only safe props: finite numbers, booleans, and short token strings.
 * Drops keys that look like personal data, nested objects, arrays and null.
 */
export function sanitizeProps(input: unknown, maxKeys: number = LIMITS.props): Props {
  const out: Props = {};
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return out;
  let kept = 0;
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (kept >= maxKeys) break;
    if (!/^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(key) || BLOCKED_KEY.test(key)) continue;
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) continue;
      const rounded = Math.round(value * 1000) / 1000;
      out[key] = Number.isFinite(rounded) ? rounded : value;
    } else if (typeof value === 'boolean') {
      out[key] = value;
    } else if (typeof value === 'string') {
      out[key] = toToken(value);
    } else {
      continue;
    }
    kept++;
  }
  return out;
}

export function sanitizeNumbers(input: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return out;
  let kept = 0;
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (kept >= LIMITS.numbers) break;
    if (!/^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(key) || BLOCKED_KEY.test(key)) continue;
    if (typeof value !== 'number' || !Number.isFinite(value)) continue;
    out[key] = Math.round(value * 1000) / 1000;
    kept++;
  }
  return out;
}

/** Stable short hash (FNV-1a) used for error signatures. */
export function shortHash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

// ---------- environment ----------

export const BrowserFamilySchema = z.enum(['chrome', 'firefox', 'safari', 'edge', 'opera', 'other']);
export type BrowserFamily = z.infer<typeof BrowserFamilySchema>;
export const ScreenBucketSchema = z.enum(['small', 'medium', 'large', 'xlarge']);
export type ScreenBucket = z.infer<typeof ScreenBucketSchema>;

export const TelemetryEnvSchema = z.strictObject({
  browser: BrowserFamilySchema,
  screen: ScreenBucketSchema,
  language: z.string().regex(/^[a-z]{2,3}$|^unknown$/),
  embedded: z.boolean(),
  build: z.enum(['dev', 'production', 'sim']),
});
export type TelemetryEnv = z.infer<typeof TelemetryEnvSchema>;

/** Maps a user agent string to a browser family. The string itself is never stored. */
export function browserFamily(ua: string): BrowserFamily {
  const s = ua.toLowerCase();
  if (s.includes('edg/') || s.includes('edge/')) return 'edge';
  if (s.includes('opr/') || s.includes('opera')) return 'opera';
  if (s.includes('firefox/') || s.includes('fxios')) return 'firefox';
  if (s.includes('chrome/') || s.includes('crios') || s.includes('chromium')) return 'chrome';
  if (s.includes('safari/')) return 'safari';
  return 'other';
}

/** Buckets a screen by its longer side: small < 800, medium < 1400, large < 2000, else xlarge. */
export function screenBucket(width: number, height: number): ScreenBucket {
  const side = Math.max(width || 0, height || 0);
  if (side < 800) return 'small';
  if (side < 1400) return 'medium';
  if (side < 2000) return 'large';
  return 'xlarge';
}

/** Keeps only the language part of a locale, lowercased ("en-US" becomes "en"). */
export function languageOnly(locale: string | undefined | null): string {
  const lang = String(locale ?? '').toLowerCase().split(/[-_]/)[0] ?? '';
  return /^[a-z]{2,3}$/.test(lang) ? lang : 'unknown';
}

// ---------- events ----------

const seconds = z.number().min(0).finite();
const token = TokenSchema;

export const SessionStartPropsSchema = z.strictObject({
  reason: z.enum(['load', 'reload', 'sim']),
  installId: SessionIdSchema.optional(),
});
export const SessionEndPropsSchema = z.strictObject({
  durationSeconds: seconds,
  activeSeconds: seconds,
  reason: z.enum(['pagehide', 'hidden', 'manual', 'dispose', 'sim']),
});
export const SceneEnterPropsSchema = z.strictObject({
  scene: token,
  from: token.nullable().default(null),
  visit: z.number().int().min(1),
});
export const SceneExitPropsSchema = z.strictObject({
  scene: token,
  to: token.nullable().default(null),
  durationSeconds: seconds,
});
export const FunnelStepPropsSchema = z.strictObject({
  funnel: token,
  step: token,
  index: z.number().int().min(0).max(1000),
});
export const ErrorKindSchema = z.enum(['uncaught', 'unhandledrejection', 'caught']);
export const ErrorPropsSchema = z.strictObject({
  kind: ErrorKindSchema,
  message: z.string().max(LIMITS.message),
  stack: z.string().max(LIMITS.stack).optional(),
  signature: z.string().regex(/^[0-9a-f]{8}$/),
  scene: token.nullable().default(null),
});
export const HeartbeatPropsSchema = z.strictObject({
  activeSeconds: seconds,
  idleSeconds: seconds,
  hiddenSeconds: seconds,
  visible: z.boolean(),
  scene: token.nullable().default(null),
});
export const SettingChangedPropsSchema = z.strictObject({
  setting: token,
  value: z.union([z.number().finite(), z.boolean(), token]),
});
export const RunStartPropsSchema = z.strictObject({
  runIndex: z.number().int().min(1),
  source: token.optional(),
});
export const RunOutcomeSchema = z.enum(['win', 'loss', 'draw', 'complete', 'quit', 'abandoned', 'incomplete']);
export const RunEndPropsSchema = z.strictObject({
  outcome: RunOutcomeSchema,
  durationSeconds: seconds,
  runIndex: z.number().int().min(1),
  numbers: z.record(z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,31}$/), z.number().finite()).default({}),
});
export const CustomPropsSchema = z.record(
  z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,31}$/),
  z.union([z.number().finite(), z.boolean(), token]),
);

const envelope = {
  schemaVersion: z.literal(TELEMETRY_SCHEMA_VERSION),
  sessionId: SessionIdSchema,
  seq: z.number().int().min(0),
  /** Seconds since the session started, rounded to 0.1 s. No wall-clock time is recorded. */
  t: seconds,
  env: TelemetryEnvSchema,
};

function event<N extends string, P extends z.ZodType>(name: N, props: P) {
  return z.strictObject({ ...envelope, name: z.literal(name), props });
}

export const CoreEventSchema = z.discriminatedUnion('name', [
  event('session_start', SessionStartPropsSchema),
  event('session_end', SessionEndPropsSchema),
  event('scene_enter', SceneEnterPropsSchema),
  event('scene_exit', SceneExitPropsSchema),
  event('funnel_step', FunnelStepPropsSchema),
  event('error', ErrorPropsSchema),
  event('heartbeat', HeartbeatPropsSchema),
  event('setting_changed', SettingChangedPropsSchema),
  event('run_start', RunStartPropsSchema),
  event('run_end', RunEndPropsSchema),
]);

/** Game-defined events sent through track(). The name must not be a core event name. */
export const CustomEventSchema = z.strictObject({
  ...envelope,
  name: EventNameSchema.refine((n) => !(CORE_EVENT_NAMES as readonly string[]).includes(n), 'custom events cannot reuse a core event name'),
  props: CustomPropsSchema,
});

export const TelemetryEventSchema = z.union([CoreEventSchema, CustomEventSchema]);
export type CoreEvent = z.infer<typeof CoreEventSchema>;
export type CustomEvent = z.infer<typeof CustomEventSchema>;
export type TelemetryEvent = CoreEvent | CustomEvent;

// ---------- config ----------

export const TelemetryConfigSchema = z.strictObject({
  $schema: z.string().optional(),
  schemaVersion: z.literal(1),
  provider: z.literal('posthog'),
  /** PostHog cloud region. */
  host: z.enum(['us', 'eu']),
  /** PostHog project API key (public, write-only). Empty until James creates a project. */
  projectKey: z.string().max(100).regex(/^$|^phc_[A-Za-z0-9]+$/),
  /** PostHog numeric project id, used only by telemetry.report. */
  projectId: z.union([z.string().regex(/^[0-9]+$/), z.number().int().positive()]).nullable(),
  enabled: z.strictObject({ dev: z.boolean(), production: z.boolean() }),
  /** Lets a dev build send to the network. Dev builds never send unless this is true. */
  devNetwork: z.boolean(),
  sampleRate: z.number().min(0).max(1),
  /** Stores a random install id in localStorage for players who have not opted out. Off by default. */
  installId: z.boolean(),
  flushIntervalSeconds: z.number().min(1).max(600),
  heartbeatSeconds: z.number().min(5).max(600),
  maxEventsPerSession: z.number().int().min(10).max(100000),
  maxBatchSize: z.number().int().min(1).max(500),
  sinks: z.strictObject({ console: z.boolean() }),
});
export type TelemetryConfig = z.infer<typeof TelemetryConfigSchema>;

export const DEFAULT_TELEMETRY_CONFIG: TelemetryConfig = {
  schemaVersion: 1,
  provider: 'posthog',
  host: 'us',
  projectKey: '',
  projectId: null,
  enabled: { dev: false, production: false },
  devNetwork: false,
  sampleRate: 1,
  installId: false,
  flushIntervalSeconds: 15,
  heartbeatSeconds: 30,
  maxEventsPerSession: 500,
  maxBatchSize: 25,
  sinks: { console: false },
};

export function posthogCaptureUrl(host: 'us' | 'eu'): string {
  return `https://${host}.i.posthog.com/batch/`;
}

export function posthogApiHost(host: 'us' | 'eu'): string {
  return `https://${host}.posthog.com`;
}

// ---------- reports ----------

export interface Percentiles {
  count: number;
  min: number;
  p25: number;
  median: number;
  p75: number;
  p90: number;
  max: number;
  mean: number;
}

export function percentileOf(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  const a = sorted[lo] ?? 0;
  const b = sorted[hi] ?? a;
  return a + (b - a) * (idx - lo);
}

const r3 = (n: number) => Math.round(n * 1000) / 1000;

export function percentiles(values: readonly number[]): Percentiles {
  const sorted = [...values].filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (sorted.length === 0) return { count: 0, min: 0, p25: 0, median: 0, p75: 0, p90: 0, max: 0, mean: 0 };
  const sum = sorted.reduce((s, v) => s + v, 0);
  return {
    count: sorted.length,
    min: r3(sorted[0] ?? 0),
    p25: r3(percentileOf(sorted, 0.25)),
    median: r3(percentileOf(sorted, 0.5)),
    p75: r3(percentileOf(sorted, 0.75)),
    p90: r3(percentileOf(sorted, 0.9)),
    max: r3(sorted[sorted.length - 1] ?? 0),
    mean: r3(sum / sorted.length),
  };
}

export const PercentilesSchema = z.strictObject({
  count: z.number().int().min(0),
  min: z.number(),
  p25: z.number(),
  median: z.number(),
  p75: z.number(),
  p90: z.number(),
  max: z.number(),
  mean: z.number(),
});

export const FunnelRowSchema = z.strictObject({
  step: z.string(),
  index: z.number().int(),
  sessions: z.number().int().min(0),
  /** Share of sessions that reached the first step, 0..1. */
  fromStart: z.number().min(0).max(1),
  /** Share of sessions from the previous step that reached this one, 0..1. */
  fromPrevious: z.number().min(0).max(1),
  droppedFromPrevious: z.number().int().min(0),
});

export const SceneRowSchema = z.strictObject({
  scene: z.string(),
  sessions: z.number().int().min(0),
  enters: z.number().int().min(0),
  /** Sessions whose last scene before the session ended was this one. */
  lastSceneSessions: z.number().int().min(0),
  durationSeconds: PercentilesSchema,
});

export const ErrorRowSchema = z.strictObject({
  signature: z.string(),
  kind: z.string(),
  message: z.string(),
  count: z.number().int().min(0),
  sessions: z.number().int().min(0),
});

export const TelemetryReportSchema = z.strictObject({
  events: z.number().int().min(0),
  invalidLines: z.number().int().min(0),
  sessions: z.number().int().min(0),
  eventCounts: z.record(z.string(), z.number().int().min(0)),
  funnels: z.array(z.strictObject({ funnel: z.string(), steps: z.array(FunnelRowSchema) })),
  scenes: z.array(SceneRowSchema),
  errors: z.array(ErrorRowSchema),
  engagement: z.strictObject({
    sessionSeconds: PercentilesSchema,
    activeSeconds: PercentilesSchema,
    runsPerSession: PercentilesSchema,
    runs: z.number().int().min(0),
    retries: z.number().int().min(0),
    sessionsWithRetry: z.number().int().min(0),
    completedSessions: z.number().int().min(0),
    completionRate: z.number().min(0).max(1),
    sessionsUsingSettings: z.number().int().min(0),
    settingsUseRate: z.number().min(0).max(1),
    settingChanges: z.record(z.string(), z.number().int().min(0)),
    outcomes: z.record(z.string(), z.number().int().min(0)),
  }),
  environment: z.strictObject({
    browser: z.record(z.string(), z.number().int().min(0)),
    screen: z.record(z.string(), z.number().int().min(0)),
    language: z.record(z.string(), z.number().int().min(0)),
    embedded: z.record(z.string(), z.number().int().min(0)),
    build: z.record(z.string(), z.number().int().min(0)),
  }),
});
export type TelemetryReport = z.infer<typeof TelemetryReportSchema>;

/** Props of any event, read by key. Each core event was validated against its own schema. */
type AnyProps = Record<string, string | number | boolean | null | Record<string, number>>;
function P(e: TelemetryEvent): AnyProps {
  return e.props as AnyProps;
}
function str(v: unknown): string {
  return typeof v === 'string' ? v : String(v ?? '');
}
function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

interface SessionAgg {
  id: string;
  duration: number | null;
  lastT: number;
  active: number; heartbeatActive: number; sawEnd: boolean;
  runs: number;
  completed: boolean;
  usedSettings: boolean;
  lastScene: string | null;
  scenes: Set<string>;
  funnels: Map<string, Map<number, string>>;
  env: TelemetryEnv | null;
}

const ratio = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 1000) / 1000 : 0);

/**
 * Builds the drop-off, error and engagement report from a list of events.
 * A session counts as completed when it has a run_end with outcome win or complete,
 * or when it entered the "ending" scene.
 */
export function buildReport(events: readonly TelemetryEvent[], invalidLines = 0): TelemetryReport {
  const sessions = new Map<string, SessionAgg>();
  const eventCounts: Record<string, number> = {};
  const errors = new Map<string, { kind: string; message: string; count: number; sessions: Set<string> }>();
  const settingChanges: Record<string, number> = {};
  const outcomes: Record<string, number> = {};
  const sceneEnters = new Map<string, number>();
  const sceneDurations = new Map<string, number[]>();

  const get = (id: string): SessionAgg => {
    let s = sessions.get(id);
    if (!s) {
      s = { id, duration: null, lastT: 0, active: 0, heartbeatActive: 0, sawEnd: false, runs: 0, completed: false, usedSettings: false, lastScene: null, scenes: new Set(), funnels: new Map(), env: null };
      sessions.set(id, s);
    }
    return s;
  };

  for (const e of events) {
    const s = get(e.sessionId);
    s.lastT = Math.max(s.lastT, e.t);
    if (!s.env) s.env = e.env;
    eventCounts[e.name] = (eventCounts[e.name] ?? 0) + 1;
    switch (e.name) {
      case 'session_end':
        s.duration = num(P(e).durationSeconds);
        s.active = num(P(e).activeSeconds);
        s.sawEnd = true;
        break;
      case 'heartbeat':
        s.active += num(P(e).activeSeconds);
        s.heartbeatActive += num(P(e).activeSeconds);
        break;
      case 'scene_enter':
        s.scenes.add(str(P(e).scene));
        s.lastScene = str(P(e).scene);
        sceneEnters.set(str(P(e).scene), (sceneEnters.get(str(P(e).scene)) ?? 0) + 1);
        if (str(P(e).scene) === 'ending') s.completed = true;
        break;
      case 'scene_exit': {
        const list = sceneDurations.get(str(P(e).scene)) ?? [];
        list.push(num(P(e).durationSeconds));
        sceneDurations.set(str(P(e).scene), list);
        break;
      }
      case 'funnel_step': {
        const f = s.funnels.get(str(P(e).funnel)) ?? new Map<number, string>();
        if (!f.has(num(P(e).index))) f.set(num(P(e).index), str(P(e).step));
        s.funnels.set(str(P(e).funnel), f);
        break;
      }
      case 'error': {
        const row = errors.get(str(P(e).signature)) ?? { kind: str(P(e).kind), message: str(P(e).message), count: 0, sessions: new Set<string>() };
        row.count++;
        row.sessions.add(e.sessionId);
        errors.set(str(P(e).signature), row);
        break;
      }
      case 'setting_changed':
        s.usedSettings = true;
        settingChanges[str(P(e).setting)] = (settingChanges[str(P(e).setting)] ?? 0) + 1;
        break;
      case 'run_start':
        s.runs++;
        break;
      case 'run_end':
        outcomes[str(P(e).outcome)] = (outcomes[str(P(e).outcome)] ?? 0) + 1;
        if (str(P(e).outcome) === 'win' || str(P(e).outcome) === 'complete') s.completed = true;
        break;
      default:
        break;
    }
  }

  const all = [...sessions.values()];
  const n = all.length;

  // Scenes act as an automatic funnel ordered by the usual flow.
  const sceneOrder = ['boot', 'title', 'game', 'pause', 'ending', 'credits'];
  const sceneNames = [...new Set(all.flatMap((s) => [...s.scenes]))].sort((a, b) => {
    const ia = sceneOrder.indexOf(a);
    const ib = sceneOrder.indexOf(b);
    if (ia !== -1 || ib !== -1) return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    return a < b ? -1 : 1;
  });
  const scenes = sceneNames.map((scene) => ({
    scene,
    sessions: all.filter((s) => s.scenes.has(scene)).length,
    enters: sceneEnters.get(scene) ?? 0,
    lastSceneSessions: all.filter((s) => s.lastScene === scene).length,
    durationSeconds: percentiles(sceneDurations.get(scene) ?? []),
  }));

  const funnelNames = [...new Set(all.flatMap((s) => [...s.funnels.keys()]))].sort();
  const funnels = funnelNames.map((funnel) => {
    const labels = new Map<number, string>();
    const maxes: number[] = [];
    for (const s of all) {
      const f = s.funnels.get(funnel);
      if (!f) continue;
      for (const [idx, step] of f) if (!labels.has(idx)) labels.set(idx, step);
      maxes.push(Math.max(...f.keys()));
    }
    // Reaching step k counts as reaching every earlier step of the same funnel.
    const reached = new Map<number, { step: string; sessions: number }>();
    for (const [idx, step] of labels) reached.set(idx, { step, sessions: maxes.filter((m) => m >= idx).length });
    const ordered = [...reached.entries()].sort(([a], [b]) => a - b);
    const first = ordered[0]?.[1].sessions ?? 0;
    let prev = first;
    return {
      funnel,
      steps: ordered.map(([index, row], i) => {
        const out = {
          step: row.step,
          index,
          sessions: row.sessions,
          fromStart: ratio(row.sessions, first),
          fromPrevious: i === 0 ? 1 : ratio(row.sessions, prev),
          droppedFromPrevious: i === 0 ? 0 : Math.max(0, prev - row.sessions),
        };
        prev = row.sessions;
        return out;
      }),
    };
  });

  const durations = all.map((s) => s.duration ?? s.lastT);
  const runsTotal = all.reduce((sum, s) => sum + s.runs, 0);
  const retries = all.reduce((sum, s) => sum + Math.max(0, s.runs - 1), 0);
  const completed = all.filter((s) => s.completed).length;
  const usedSettings = all.filter((s) => s.usedSettings).length;

  const countBy = (pick: (env: TelemetryEnv) => string) => {
    const out: Record<string, number> = {};
    for (const s of all) {
      if (!s.env) continue;
      const k = pick(s.env);
      out[k] = (out[k] ?? 0) + 1;
    }
    return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : 1)));
  };

  return {
    events: events.length,
    invalidLines,
    sessions: n,
    eventCounts: Object.fromEntries(Object.entries(eventCounts).sort(([a], [b]) => (a < b ? -1 : 1))),
    funnels,
    scenes,
    errors: [...errors.entries()]
      .map(([signature, row]) => ({ signature, kind: row.kind, message: row.message, count: row.count, sessions: row.sessions.size }))
      .sort((a, b) => b.count - a.count || (a.signature < b.signature ? -1 : 1)),
    engagement: {
      sessionSeconds: percentiles(durations),
      activeSeconds: percentiles(all.map((s) => (s.sawEnd ? s.active : s.heartbeatActive))),
      runsPerSession: percentiles(all.map((s) => s.runs)),
      runs: runsTotal,
      retries,
      sessionsWithRetry: all.filter((s) => s.runs > 1).length,
      completedSessions: completed,
      completionRate: ratio(completed, n),
      sessionsUsingSettings: usedSettings,
      settingsUseRate: ratio(usedSettings, n),
      settingChanges: Object.fromEntries(Object.entries(settingChanges).sort(([a], [b]) => (a < b ? -1 : 1))),
      outcomes: Object.fromEntries(Object.entries(outcomes).sort(([a], [b]) => (a < b ? -1 : 1))),
    },
    environment: {
      browser: countBy((e) => e.browser),
      screen: countBy((e) => e.screen),
      language: countBy((e) => e.language),
      embedded: countBy((e) => (e.embedded ? 'embedded' : 'standalone')),
      build: countBy((e) => e.build),
    },
  };
}

/** Parses JSONL text into valid events, counting lines that fail the schema. */
export function parseJsonl(text: string): { events: TelemetryEvent[]; invalidLines: number } {
  const events: TelemetryEvent[] = [];
  let invalidLines = 0;
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    try {
      const parsed = TelemetryEventSchema.safeParse(JSON.parse(line));
      if (parsed.success) events.push(parsed.data);
      else invalidLines++;
    } catch {
      invalidLines++;
    }
  }
  return { events, invalidLines };
}
