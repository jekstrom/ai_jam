/**
 * Anonymous, genre-neutral telemetry client for the browser game.
 *
 * Records coarse gameplay events (sessions, scenes, runs, errors, settings) with a
 * random session id kept in memory only. Nothing is sent anywhere unless the
 * config enables the HTTP sink and the player has not opted out.
 * See docs/TELEMETRY.md for the event list and privacy guarantees.
 */
import { z } from 'zod';
import {
  DEFAULT_TELEMETRY_CONFIG,
  LIMITS,
  TELEMETRY_SCHEMA_VERSION,
  TelemetryConfigSchema,
  TelemetryEventSchema,
  browserFamily,
  languageOnly,
  posthogCaptureUrl,
  sanitizeNumbers,
  sanitizeProps,
  screenBucket,
  scrubStack,
  scrubText,
  shortHash,
  toToken,
  type ErrorKindSchema,
  type Props,
  type RunOutcomeSchema,
  type TelemetryConfig,
  type TelemetryEnv,
  type TelemetryEvent,
} from './telemetrySchema.ts';
import rawConfig from '../../telemetry.config.json' with { type: 'json' };

export * from './telemetrySchema.ts';

export const OPT_OUT_KEY = 'ai_jam_telemetry_opt_out';
export const INSTALL_ID_KEY = 'ai_jam_install_id';

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export type DisabledReason =
  | 'url_param'
  | 'player_opt_out'
  | 'do_not_track'
  | 'global_privacy_control'
  | 'config_disabled'
  | 'dev_build'
  | 'missing_key'
  | 'sampled_out'
  | null;

export interface TelemetryStatus {
  enabled: boolean;
  collecting: boolean;
  networkAllowed: boolean;
  reason: DisabledReason;
  sessionId: string;
  queued: number;
  recorded: number;
  sent: number;
  dropped: number;
  flushes: number;
  lastFlushAt: number | null;
  lastFlushOk: boolean | null;
  sinks: string[];
}

export interface TelemetrySink {
  name: string;
  /** Sends a batch. Return false or throw to report a failure; failures are dropped, never retried forever. */
  send(events: readonly TelemetryEvent[], final: boolean): boolean | void | Promise<boolean | void>;
}

export type TrackProps = Record<string, number | boolean | string>;

export interface TelemetryOptions {
  config?: unknown;
  isDev?: boolean;
  storage?: StorageLike | null;
  search?: string;
  now?: () => number;
  randomId?: () => string;
  sinks?: TelemetrySink[];
  fetchFn?: typeof fetch;
  /** Attach window error and page lifecycle listeners. Default true in a browser. */
  attachWindow?: boolean;
  /** Start timers for flush and heartbeat. Default true. */
  timers?: boolean;
  env?: Partial<TelemetryEnv>;
  /** Override the browser privacy signals (tests). */
  signals?: { doNotTrack: boolean; globalPrivacyControl: boolean };
}

type ErrorKind = z.infer<typeof ErrorKindSchema>;
type RunOutcome = z.infer<typeof RunOutcomeSchema>;

function defaultRandomId(): string {
  const c = globalThis.crypto;
  if (c && typeof c.getRandomValues === 'function') {
    const bytes = new Uint8Array(12);
    c.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  let s = '';
  while (s.length < 24) s += Math.floor(Math.random() * 16).toString(16);
  return s;
}

function safeStorage(): StorageLike | null {
  try {
    const s = globalThis.localStorage;
    if (!s) return null;
    const probe = '__ai_jam_probe__';
    s.setItem(probe, '1');
    s.removeItem(probe);
    return s;
  } catch {
    return null;
  }
}

export function loadTelemetryConfig(raw: unknown): TelemetryConfig {
  const parsed = TelemetryConfigSchema.safeParse(raw);
  return parsed.success ? parsed.data : DEFAULT_TELEMETRY_CONFIG;
}

export const telemetryConfig: TelemetryConfig = loadTelemetryConfig(rawConfig);

/** Reads privacy signals from the browser. */
export function readPrivacySignals(nav: Navigator | undefined = typeof navigator !== 'undefined' ? navigator : undefined): {
  doNotTrack: boolean;
  globalPrivacyControl: boolean;
} {
  if (!nav) return { doNotTrack: false, globalPrivacyControl: false };
  const n = nav as Navigator & { msDoNotTrack?: string; globalPrivacyControl?: boolean };
  const w = globalThis as unknown as { doNotTrack?: string };
  const dnt = n.doNotTrack ?? w.doNotTrack ?? n.msDoNotTrack ?? null;
  return {
    doNotTrack: dnt === '1' || dnt === 'yes',
    globalPrivacyControl: n.globalPrivacyControl === true,
  };
}

/** Keeps events in memory. The dev bridge reads this sink for telemetry.events. */
export class MemorySink implements TelemetrySink {
  readonly name: string;
  private readonly max: number;
  readonly events: TelemetryEvent[] = [];
  dropped = 0;

  constructor(max = 2000, name = 'memory') {
    this.max = max;
    this.name = name;
  }

  send(events: readonly TelemetryEvent[]): boolean {
    for (const e of events) {
      this.events.push(e);
      if (this.events.length > this.max) {
        this.events.shift();
        this.dropped++;
      }
    }
    return true;
  }
}

export class ConsoleSink implements TelemetrySink {
  readonly name = 'console';
  send(events: readonly TelemetryEvent[]): boolean {
    for (const e of events) console.debug('[telemetry]', e.name, JSON.stringify(e.props));
    return true;
  }
}

/** Sends batches to PostHog's public capture API with plain fetch. */
export class PostHogSink implements TelemetrySink {
  readonly name = 'posthog';
  private readonly config: TelemetryConfig;
  private readonly fetchFn: typeof fetch | undefined;

  constructor(config: TelemetryConfig, options?: { fetchFn?: typeof fetch }) {
    this.config = config;
    this.fetchFn = options?.fetchFn ?? (typeof fetch === 'function' ? fetch.bind(globalThis) : undefined);
  }

  /** Builds the PostHog batch body. IP and GeoIP lookups are turned off on every event. */
  body(events: readonly TelemetryEvent[]): string {
    return JSON.stringify({
      api_key: this.config.projectKey,
      batch: events.map((e) => ({
        event: e.name,
        distinct_id: e.sessionId,
        properties: {
          ...flatten(e),
          distinct_id: e.sessionId,
          $process_person_profile: false,
          $lib: "ai-jam-telemetry",
          $ip: null,
          $geoip_disable: true,
        },
      })),
    });
  }

  async send(events: readonly TelemetryEvent[], final?: boolean): Promise<boolean> {
    if (events.length === 0) return true;
    const url = posthogCaptureUrl(this.config.host);
    const body = this.body(events);
    void final;
    // Sent with fetch keepalive instead of sendBeacon: sendBeacon includes cookies, and PostHog's
    // CORS answer rejects credentialed requests. fetch with credentials 'omit' sends no cookies.
    if (!this.fetchFn) return false;
    try {
      const res = await this.fetchFn(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        keepalive: true,
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
      });
      return res.ok;
    } catch {
      return false;
    }
  }
}

function flatten(e: TelemetryEvent): Record<string, unknown> {
  const out: Record<string, unknown> = {
    schema_version: e.schemaVersion,
    seq: e.seq,
    t_seconds: e.t,
    env_browser: e.env.browser,
    env_screen: e.env.screen,
    env_language: e.env.language,
    env_embedded: e.env.embedded,
    env_build: e.env.build,
  };
  for (const [k, v] of Object.entries(e.props)) {
    out[k === 'numbers' ? 'numbers' : `p_${k}`] = k === 'numbers' ? JSON.stringify(v) : v;
  }
  return out;
}

export class Telemetry {
  readonly config: TelemetryConfig;
  readonly sessionId: string;
  private readonly isDev: boolean;
  private readonly storage: StorageLike | null;
  private readonly now: () => number;
  private readonly startedAt: number;
  private readonly sinks: TelemetrySink[] = [];
  private readonly memory = new MemorySink(2000, 'memory');
  private queue: TelemetryEvent[] = [];
  private seq = 0;
  private recorded = 0;
  private sent = 0;
  private dropped = 0;
  private flushes = 0;
  private lastFlushAt: number | null = null;
  private lastFlushOk: boolean | null = null;
  private sampledIn = true;
  private playerChoice: 'on' | 'off' | null = null;
  private urlOff = false;
  private signals = { doNotTrack: false, globalPrivacyControl: false };
  private env: TelemetryEnv;
  private currentScene: string | null = null;
  private sceneEnteredAt = 0;
  private sceneVisits = new Map<string, number>();
  private runIndex = 0;
  private runStartedAt: number | null = null;
  private lastActivityAt = 0;
  private activeAcc = 0;
  private idleAcc = 0;
  private hiddenAcc = 0;
  private totalActive = 0;
  private lastTickAt = 0;
  private visible = true;
  private errorSeen = new Set<string>();
  private errorWindowStart = 0;
  private errorsInWindow = 0;
  private ended = false;
  private flushTimer: ReturnType<typeof setInterval> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private cleanups: (() => void)[] = [];
  private installId: string | undefined;
  private started = false;
  private networkSink: PostHogSink | null = null;
  private flushing: Promise<void> | null = null;

  constructor(options: TelemetryOptions = {}) {
    this.config = options.config !== undefined ? loadTelemetryConfig(options.config) : telemetryConfig;
    this.isDev = options.isDev ?? false;
    this.storage = options.storage !== undefined ? options.storage : safeStorage();
    this.now = options.now ?? (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
    this.startedAt = this.now();
    this.lastActivityAt = this.startedAt;
    this.lastTickAt = this.startedAt;
    this.errorWindowStart = this.startedAt;
    this.sessionId = (options.randomId ?? defaultRandomId)();

    const search = options.search ?? (typeof location !== 'undefined' ? location.search : '');
    const params = new URLSearchParams(search);
    const t = params.get('telemetry');
    this.urlOff = t === '0' || t === 'off' || t === 'false';
    this.signals = options.signals ?? readPrivacySignals();
    this.playerChoice = this.readChoice();

    this.env = { ...this.detectEnv(), ...(options.env ?? {}) };

    this.sinks.push(this.memory);
    if (options.sinks) this.sinks.push(...options.sinks);
    if (this.config.sinks.console) this.sinks.push(new ConsoleSink());
    this.networkSink = new PostHogSink(this.config, { fetchFn: options.fetchFn });

    this.sampledIn = this.sampleDecision();
    this.installId = this.resolveInstallId();

    if (options.attachWindow ?? typeof window !== 'undefined') this.attachWindowListeners();
    if (options.timers ?? true) this.startTimers();
  }

  // ---------- state ----------

  private detectEnv(): TelemetryEnv {
    const nav = typeof navigator !== 'undefined' ? navigator : undefined;
    const scr = typeof screen !== 'undefined' ? screen : undefined;
    let embedded = false;
    try {
      embedded = typeof window !== 'undefined' && window.self !== window.top;
    } catch {
      embedded = true;
    }
    return {
      browser: browserFamily(nav?.userAgent ?? ''),
      screen: screenBucket(scr?.width ?? 0, scr?.height ?? 0),
      language: languageOnly(nav?.language),
      embedded,
      build: this.isDev ? 'dev' : 'production',
    };
  }

  private readChoice(): 'on' | 'off' | null {
    try {
      const v = this.storage?.getItem(OPT_OUT_KEY);
      if (v === '1') return 'off';
      if (v === '0') return 'on';
    } catch {
      // storage unavailable
    }
    return null;
  }

  private sampleDecision(): boolean {
    if (this.config.sampleRate >= 1) return true;
    if (this.config.sampleRate <= 0) return false;
    const h = parseInt(shortHash(this.sessionId), 16) / 0xffffffff;
    return h < this.config.sampleRate;
  }

  private resolveInstallId(): string | undefined {
    if (!this.config.installId || !this.storage) return undefined;
    if (this.playerChoice === 'off' || this.urlOff) return undefined;
    try {
      const existing = this.storage.getItem(INSTALL_ID_KEY);
      if (existing && /^[a-z0-9]{8,40}$/.test(existing)) return existing;
      const id = defaultRandomId();
      this.storage.setItem(INSTALL_ID_KEY, id);
      return id;
    } catch {
      return undefined;
    }
  }

  /** Why collection or sending is off, or null when it is on. */
  disabledReason(): DisabledReason {
    if (this.urlOff) return 'url_param';
    if (this.playerChoice === 'off') return 'player_opt_out';
    if (this.playerChoice !== 'on') {
      if (this.signals.globalPrivacyControl) return 'global_privacy_control';
      if (this.signals.doNotTrack) return 'do_not_track';
    }
    return null;
  }

  /** True when events are recorded at all (local sinks included). */
  get collecting(): boolean {
    return this.disabledReason() === null && this.sampledIn;
  }

  /** True when batches may go to the HTTP sink. */
  get networkAllowed(): boolean {
    if (!this.collecting) return false;
    if (this.config.projectKey === '') return false;
    if (this.isDev) return this.config.devNetwork && this.config.enabled.dev;
    return this.config.enabled.production;
  }

  networkBlockedReason(): DisabledReason {
    const r = this.disabledReason();
    if (r) return r;
    if (!this.sampledIn) return 'sampled_out';
    if (this.config.projectKey === '') return 'missing_key';
    if (this.isDev && !(this.config.devNetwork && this.config.enabled.dev)) return 'dev_build';
    if (!this.isDev && !this.config.enabled.production) return 'config_disabled';
    return null;
  }

  status(): TelemetryStatus {
    return {
      enabled: this.networkAllowed,
      collecting: this.collecting,
      networkAllowed: this.networkAllowed,
      reason: this.networkBlockedReason(),
      sessionId: this.sessionId,
      queued: this.queue.length,
      recorded: this.recorded,
      sent: this.sent,
      dropped: this.dropped,
      flushes: this.flushes,
      lastFlushAt: this.lastFlushAt,
      lastFlushOk: this.lastFlushOk,
      sinks: [...this.sinks.map((s) => s.name), ...(this.networkAllowed ? ['posthog'] : [])],
    };
  }

  /** Events kept by the in-memory sink, oldest first. */
  recentEvents(): readonly TelemetryEvent[] {
    return this.memory.events;
  }

  /** The player's saved choice in Settings. */
  get playerEnabled(): boolean {
    return this.disabledReason() === null;
  }

  /**
   * Saves the player's choice. Turning telemetry off drops queued events and removes the install id.
   */
  setPlayerEnabled(on: boolean): void {
    const before = this.collecting;
    this.playerChoice = on ? 'on' : 'off';
    try {
      this.storage?.setItem(OPT_OUT_KEY, on ? '0' : '1');
      if (!on) {
        this.storage?.removeItem(INSTALL_ID_KEY);
        this.installId = undefined;
      } else if (this.config.installId) {
        this.installId = this.resolveInstallId();
      }
    } catch {
      // storage unavailable
    }
    if (!on) {
      this.dropped += this.queue.length;
      this.queue = [];
    } else if (!before && this.collecting && this.started) {
      this.record('session_start', { reason: 'load', ...(this.installId ? { installId: this.installId } : {}) });
    }
  }

  // ---------- recording ----------

  private elapsed(): number {
    return Math.max(0, Math.round(((this.now() - this.startedAt) / 1000) * 10) / 10);
  }

  private record(name: string, props: Record<string, unknown>): boolean {
    if (!this.collecting) return false;
    if (this.recorded >= this.config.maxEventsPerSession) {
      this.dropped++;
      return false;
    }
    const candidate = {
      schemaVersion: TELEMETRY_SCHEMA_VERSION,
      sessionId: this.sessionId,
      seq: this.seq,
      t: this.elapsed(),
      env: this.env,
      name,
      props,
    };
    const parsed = TelemetryEventSchema.safeParse(candidate);
    if (!parsed.success) {
      this.dropped++;
      return false;
    }
    this.seq++;
    this.recorded++;
    this.queue.push(parsed.data);
    if (this.queue.length >= this.config.maxBatchSize) void this.flush(false);
    return true;
  }

  /** Starts the session. Safe to call once. */
  start(reason: 'load' | 'reload' = 'load'): void {
    if (this.started) return;
    this.started = true;
    this.record('session_start', { reason, ...(this.installId ? { installId: this.installId } : {}) });
  }

  /** Records a game-defined event. Props keep numbers, booleans and short tokens only. */
  track(name: string, props?: TrackProps): boolean {
    const safeName = String(name).toLowerCase();
    return this.record(safeName, sanitizeProps(props ?? {}));
  }

  funnelStep(funnel: string, step: string, index: number): boolean {
    return this.record('funnel_step', { funnel: toToken(funnel), step: toToken(step), index: Math.max(0, Math.min(1000, Math.floor(index))) });
  }

  runStart(source?: string): boolean {
    this.runIndex++;
    this.runStartedAt = this.now();
    return this.record('run_start', { runIndex: this.runIndex, ...(source ? { source: toToken(source) } : {}) });
  }

  runEnd(outcome: RunOutcome, numbers?: Record<string, number>, durationSeconds?: number): boolean {
    const duration = durationSeconds ?? (this.runStartedAt !== null ? (this.now() - this.runStartedAt) / 1000 : 0);
    this.runStartedAt = null;
    return this.record('run_end', {
      outcome,
      durationSeconds: Math.max(0, Math.round(duration * 10) / 10),
      runIndex: Math.max(1, this.runIndex),
      numbers: sanitizeNumbers(numbers ?? {}),
    });
  }

  settingChanged(setting: string, value: number | boolean | string): boolean {
    const v = typeof value === 'string' ? toToken(value) : typeof value === 'number' ? (Number.isFinite(value) ? Math.round(value * 1000) / 1000 : 0) : value;
    return this.record('setting_changed', { setting: toToken(setting), value: v });
  }

  /** Records a scene change from scene flow: exits the previous scene and enters the new one. */
  sceneChanged(to: string, from: string | null): void {
    const now = this.now();
    const next = toToken(to);
    if (this.currentScene !== null) {
      this.record('scene_exit', {
        scene: this.currentScene,
        to: next,
        durationSeconds: Math.max(0, Math.round(((now - this.sceneEnteredAt) / 1000) * 10) / 10),
      });
    }
    const visit = (this.sceneVisits.get(next) ?? 0) + 1;
    this.sceneVisits.set(next, visit);
    this.record('scene_enter', { scene: next, from: from !== null ? toToken(from) : this.currentScene, visit });
    this.currentScene = next;
    this.sceneEnteredAt = now;
  }

  /** Records an error once per signature. Repeats of the same error are dropped. */
  captureError(kind: ErrorKind, error: unknown, stack?: string): boolean {
    let message = '';
    let trace = stack;
    if (error instanceof Error) {
      message = `${error.name}: ${error.message}`;
      trace = trace ?? error.stack;
    } else if (typeof error === 'string') {
      message = error;
    } else {
      try {
        message = JSON.stringify(error) ?? String(error);
      } catch {
        message = String(error);
      }
    }
    const cleanMessage = scrubText(message, LIMITS.message) || 'unknown error';
    const cleanStack = scrubStack(trace);
    const firstFrame = cleanStack?.split(' | ').find((l) => /@|at /.test(l)) ?? '';
    const signature = shortHash(`${kind}|${cleanMessage}|${firstFrame.replace(/:\d+:\d+/g, '')}`);
    if (this.errorSeen.has(signature)) {
      return false;
    }
    const now = this.now();
    if (now - this.errorWindowStart > 60000) {
      this.errorWindowStart = now;
      this.errorsInWindow = 0;
    }
    if (this.errorsInWindow >= 10) return false;
    this.errorsInWindow++;
    this.errorSeen.add(signature);
    return this.record('error', {
      kind,
      message: cleanMessage,
      ...(cleanStack ? { stack: cleanStack } : {}),
      signature,
      scene: this.currentScene,
    });
  }

  /** Marks user activity, which separates active time from idle time. */
  markActivity(): void {
    this.lastActivityAt = this.now();
  }

  private accumulateTime(): void {
    const now = this.now();
    const dt = Math.max(0, (now - this.lastTickAt) / 1000);
    this.lastTickAt = now;
    if (!this.visible) {
      this.hiddenAcc += dt;
    } else if (now - this.lastActivityAt <= 30000) {
      this.activeAcc += dt;
      this.totalActive += dt;
    } else {
      this.idleAcc += dt;
    }
  }

  heartbeat(): void {
    this.accumulateTime();
    const r1 = (n: number) => Math.round(n * 10) / 10;
    this.record('heartbeat', {
      activeSeconds: r1(this.activeAcc),
      idleSeconds: r1(this.idleAcc),
      hiddenSeconds: r1(this.hiddenAcc),
      visible: this.visible,
      scene: this.currentScene,
    });
    this.activeAcc = 0;
    this.idleAcc = 0;
    this.hiddenAcc = 0;
  }

  end(reason: 'pagehide' | 'hidden' | 'manual' | 'dispose'): void {
    if (this.ended) return;
    this.ended = true;
    this.accumulateTime();
    if (this.currentScene !== null) {
      this.record('scene_exit', {
        scene: this.currentScene,
        to: null,
        durationSeconds: Math.max(0, Math.round(((this.now() - this.sceneEnteredAt) / 1000) * 10) / 10),
      });
    }
    this.record('session_end', {
      durationSeconds: this.elapsed(),
      activeSeconds: Math.round(this.totalActive * 10) / 10,
      reason,
    });
  }

  // ---------- flushing ----------

  /** Sends queued events to every sink. Network failures drop the batch and never throw. */
  async flush(final = false): Promise<void> {
    // Wait for any flush in progress, then send whatever was queued meanwhile,
    // so flush() resolves only when nothing recorded before the call is left.
    while (this.flushing) await this.flushing;
    if (this.queue.length === 0) return;
    const pending = this.queue;
    this.queue = [];
    const run = async () => {
      let ok = true;
      const local = this.collecting ? this.sinks : [];
      const size = this.config.maxBatchSize;
      for (let i = 0; i < pending.length; i += size) {
        const batch = pending.slice(i, i + size);
        const last = i + size >= pending.length;
        for (const sink of local) {
          try {
            const r = await sink.send(batch, final && last);
            if (r === false) ok = false;
          } catch {
            ok = false;
          }
        }
        if (this.networkSink && this.networkAllowed) {
          try {
            const r = await this.networkSink.send(batch, final && last);
            if (r) this.sent += batch.length;
            else {
              ok = false;
              this.dropped += batch.length;
            }
          } catch {
            ok = false;
            this.dropped += batch.length;
          }
        }
      }
      this.flushes++;
      this.lastFlushAt = Date.now();
      this.lastFlushOk = ok;
    };
    this.flushing = run().finally(() => {
      this.flushing = null;
    });
    await this.flushing;
  }

  private startTimers(): void {
    if (typeof setInterval !== 'function') return;
    this.flushTimer = setInterval(() => void this.flush(false), this.config.flushIntervalSeconds * 1000);
    this.heartbeatTimer = setInterval(() => this.heartbeat(), this.config.heartbeatSeconds * 1000);
    (this.flushTimer as unknown as { unref?: () => void }).unref?.();
    (this.heartbeatTimer as unknown as { unref?: () => void }).unref?.();
  }

  private attachWindowListeners(): void {
    const w = window;
    const onError = (ev: ErrorEvent) => {
      this.captureError('uncaught', ev.error ?? ev.message, ev.error instanceof Error ? ev.error.stack : undefined);
    };
    const onRejection = (ev: PromiseRejectionEvent) => {
      this.captureError('unhandledrejection', ev.reason);
    };
    const onActivity = () => this.markActivity();
    const onVisibility = () => {
      this.accumulateTime();
      this.visible = document.visibilityState !== 'hidden';
      if (!this.visible) void this.flush(true);
    };
    const onPageHide = () => {
      this.end('pagehide');
      void this.flush(true);
    };
    w.addEventListener('error', onError);
    w.addEventListener('unhandledrejection', onRejection);
    w.addEventListener('keydown', onActivity, { passive: true });
    w.addEventListener('pointerdown', onActivity, { passive: true });
    w.addEventListener('pointermove', onActivity, { passive: true });
    w.addEventListener('touchstart', onActivity, { passive: true });
    w.addEventListener('gamepadconnected', onActivity);
    document.addEventListener('visibilitychange', onVisibility);
    w.addEventListener('pagehide', onPageHide);
    this.cleanups.push(() => {
      w.removeEventListener('error', onError);
      w.removeEventListener('unhandledrejection', onRejection);
      w.removeEventListener('keydown', onActivity);
      w.removeEventListener('pointerdown', onActivity);
      w.removeEventListener('pointermove', onActivity);
      w.removeEventListener('touchstart', onActivity);
      w.removeEventListener('gamepadconnected', onActivity);
      document.removeEventListener('visibilitychange', onVisibility);
      w.removeEventListener('pagehide', onPageHide);
    });
  }

  dispose(): void {
    if (this.flushTimer) clearInterval(this.flushTimer);
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    for (const c of this.cleanups) c();
    this.cleanups = [];
  }
}

export type { Props };
