/** Property tests for anonymous telemetry: schemas, privacy filters, opt-out, batching, caps, reports and QA events. */
import { describe, it } from 'vitest';
import * as fc from 'fast-check';
import { check } from './support/params.ts';
import {
  LIMITS,
  TelemetryEventSchema,
  buildReport,
  parseJsonl,
  sanitizeProps,
  scrubStack,
  scrubText,
  type TelemetryEvent,
} from '../src/systems/telemetrySchema.ts';
import { MemorySink, OPT_OUT_KEY, Telemetry, type StorageLike, type TelemetrySink } from '../src/systems/telemetry.ts';
import { eventsToJsonl, simulationTelemetryEvents } from '../tools/telemetry/simEvents.ts';
import type { RunRecord } from '../tools/qa/simulate.ts';

class MemStore implements StorageLike {
  map = new Map<string, string>();
  getItem(k: string) { return this.map.get(k) ?? null; }
  setItem(k: string, v: string) { this.map.set(k, v); }
  removeItem(k: string) { this.map.delete(k); }
}

interface Sent { url: string; body: string }

function mockFetch(sent: Sent[], ok = true): typeof fetch {
  return (async (url: RequestInfo | URL, init?: RequestInit) => {
    sent.push({ url: String(url), body: String(init?.body ?? '') });
    return { ok, status: ok ? 200 : 500 } as Response;
  }) as typeof fetch;
}

const prodConfig = {
  schemaVersion: 1,
  provider: 'posthog',
  host: 'us',
  projectKey: 'phc_testkey',
  projectId: 1,
  enabled: { dev: false, production: true },
  devNetwork: false,
  sampleRate: 1,
  installId: false,
  flushIntervalSeconds: 600,
  heartbeatSeconds: 600,
  maxEventsPerSession: 500,
  maxBatchSize: 500,
  sinks: { console: false },
};

function makeTelemetry(overrides: Record<string, unknown> = {}, sent: Sent[] = []) {
  let clock = 0;
  const store = (overrides.storage as StorageLike | undefined) ?? new MemStore();
  const t = new Telemetry({
    isDev: false,
    storage: store,
    search: '',
    signals: { doNotTrack: false, globalPrivacyControl: false },
    attachWindow: false,
    timers: false,
    fetchFn: mockFetch(sent),
    now: () => clock,
    randomId: () => 'abcdef0123456789abcdef01',
    env: { browser: 'chrome', screen: 'large', language: 'en', embedded: false, build: 'production' },
    ...overrides,
    config: { ...prodConfig, ...((overrides.config as object | undefined) ?? {}) },
  });
  return { t, store, tick: (ms: number) => { clock += ms; } };
}

const arbString = fc.oneof(
  fc.string({ maxLength: 300 }),
  fc.constantFrom(
    'me@example.com',
    'https://example.com/path?token=secret&user=bob',
    'http://10.0.0.1:5173/?a=b',
    '192.168.1.10',
    'ws://host/x?y=1',
  ),
  fc.string({ maxLength: 40 }).map((s) => s + ' someone@mail.test ' + s),
);

const arbProps = fc.dictionary(
  fc.oneof(fc.stringMatching(/^[A-Za-z][A-Za-z0-9_]{0,12}$/), fc.constantFrom('email', 'userName', 'ip', 'userAgent', 'accountId', 'token')),
  fc.oneof(arbString, fc.double(), fc.boolean(), fc.constant(null), fc.array(fc.integer()), fc.dictionary(fc.string(), fc.string())),
  { maxKeys: 30 },
);

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
const URLQ = /\b(?:https?|wss?|file):[^\s"']*\?/i;

describe('telemetry schemas', () => {
  it('events recorded by the client round-trip through the event schema and JSON', async () => {
    await check('telemetry.roundtrip', fc.asyncProperty(arbProps, fc.stringMatching(/^[a-z][a-z0-9_]{0,20}$/), async (props, name) => {
      const { t } = makeTelemetry();
      t.start();
      t.track(name, props as Record<string, string>);
      t.sceneChanged('title', 'boot');
      t.funnelStep('main', 'step one', 1);
      t.runStart('new');
      t.runEnd('win', { score: 3 });
      t.settingChanged('muted', true);
      t.captureError('caught', new Error('boom at https://x.test/a?b=c'));
      t.heartbeat();
      t.end('manual');
      await t.flush();
      const events = t.recentEvents();
      if (events.length < 2) throw new Error('expected recorded events');
      for (const e of events) {
        const again = TelemetryEventSchema.parse(JSON.parse(JSON.stringify(e)));
        if (JSON.stringify(again) !== JSON.stringify(e)) throw new Error('round trip changed event');
      }
      t.dispose();
      return true;
    }));
  });
});

describe('telemetry privacy guards', () => {
  it('fuzzed props never keep long strings, URLs, emails, or personal-data keys', async () => {
    await check('telemetry.props.pii', fc.property(arbProps, (props) => {
      const clean = sanitizeProps(props);
      if (Object.keys(clean).length > LIMITS.props) throw new Error('too many props');
      for (const [k, v] of Object.entries(clean)) {
        if (/email|username|useragent|accountid|^ip$|token/i.test(k)) throw new Error('kept personal key ' + k);
        if (typeof v === 'string') {
          if (v.length > LIMITS.string) throw new Error('string over cap');
          if (/[@?/\s]/.test(v)) throw new Error('string kept unsafe characters: ' + v);
        }
        if (typeof v === 'number' && !Number.isFinite(v)) throw new Error('non-finite number');
      }
      return true;
    }));
  });

  it('scrubbed text and stacks drop emails, URLs with queries and stay capped', async () => {
    await check('telemetry.scrub', fc.property(fc.array(arbString, { maxLength: 12 }), (parts) => {
      const text = parts.join('\n');
      const msg = scrubText(text, LIMITS.message);
      if (msg.length > LIMITS.message) throw new Error('message over cap');
      if (EMAIL.test(msg) || URLQ.test(msg)) throw new Error('message leaked: ' + msg);
      const stack = scrubStack(parts.join('\n')) ?? '';
      if (stack.length > LIMITS.stack) throw new Error('stack over cap');
      if (EMAIL.test(stack) || URLQ.test(stack)) throw new Error('stack leaked: ' + stack);
      return true;
    }));
  });

  it('error events from fuzzed errors carry no emails or query strings', async () => {
    await check('telemetry.error.pii', fc.asyncProperty(arbString, fc.array(arbString, { maxLength: 8 }), async (message, frames) => {
      const { t } = makeTelemetry();
      t.start();
      const err = new Error(message);
      err.stack = 'Error: ' + message + '\n' + frames.join('\n');
      t.captureError('caught', err);
      await t.flush();
      const errors = t.recentEvents().filter((e) => e.name === 'error');
      for (const e of errors) {
        const text = JSON.stringify(e.props);
        if (EMAIL.test(text) || URLQ.test(text)) throw new Error('error event leaked: ' + text);
      }
      t.dispose();
      return true;
    }));
  });

  it('the same error is recorded once', async () => {
    await check('telemetry.error.dedupe', fc.asyncProperty(fc.integer({ min: 1, max: 20 }), fc.string({ minLength: 1, maxLength: 30 }), async (n, msg) => {
      const { t } = makeTelemetry();
      t.start();
      for (let i = 0; i < n; i++) t.captureError('uncaught', new Error(msg));
      await t.flush();
      const count = t.recentEvents().filter((e) => e.name === 'error').length;
      t.dispose();
      if (count !== 1) throw new Error('expected one error event, got ' + count);
      return true;
    }));
  });
});

describe('telemetry opt-out', () => {
  it('URL telemetry=0, saved opt-out, DNT and GPC stop collection and sending', async () => {
    await check('telemetry.optout', fc.asyncProperty(
      fc.constantFrom('none', 'url', 'saved', 'dnt', 'gpc'),
      async (mode) => {
        const sent: Sent[] = [];
        const store = new MemStore();
        if (mode === 'saved') store.setItem(OPT_OUT_KEY, '1');
        const { t } = makeTelemetry({
          storage: store,
          search: mode === 'url' ? '?telemetry=0' : '',
          signals: { doNotTrack: mode === 'dnt', globalPrivacyControl: mode === 'gpc' },
        }, sent);
        t.start();
        t.track('custom_event', { a: 1 });
        await t.flush();
        const recorded = t.recentEvents().length + t.status().queued;
        t.dispose();
        if (mode === 'none') {
          if (sent.length === 0) throw new Error('expected a network send when nothing opts out');
        } else {
          if (sent.length !== 0) throw new Error(mode + ' still sent');
          if (recorded !== 0) throw new Error(mode + ' still recorded');
        }
        return true;
      },
    ));
  });

  it('the Settings toggle stops sending and turning it back on resumes', async () => {
    await check('telemetry.toggle', fc.asyncProperty(fc.boolean(), async (first) => {
      const sent: Sent[] = [];
      const { t, store } = makeTelemetry({}, sent);
      t.start();
      t.setPlayerEnabled(first);
      t.track('after_toggle', { x: 1 });
      await t.flush();
      const bodies = sent.map((s) => s.body).join('');
      t.dispose();
      if (!first && bodies.includes('after_toggle')) throw new Error('sent after opt-out');
      if (!first && store.getItem(OPT_OUT_KEY) !== '1') throw new Error('opt-out not saved');
      if (first && !bodies.includes('after_toggle')) throw new Error('not sent while enabled');
      return true;
    }));
  });

  it('dev builds never send unless devNetwork and enabled.dev are both true', async () => {
    await check('telemetry.dev', fc.asyncProperty(fc.boolean(), fc.boolean(), async (devNetwork, devEnabled) => {
      const sent: Sent[] = [];
      const { t } = makeTelemetry({ isDev: true, config: { devNetwork, enabled: { dev: devEnabled, production: true } } }, sent);
      t.start();
      await t.flush();
      t.dispose();
      const shouldSend = devNetwork && devEnabled;
      if (shouldSend !== sent.length > 0) throw new Error('dev send mismatch');
      return true;
    }));
  });

  it('network payloads disable IP and GeoIP and carry no precise timestamp', async () => {
    await check('telemetry.payload', fc.asyncProperty(fc.integer({ min: 1, max: 5 }), async (n) => {
      const sent: Sent[] = [];
      const { t } = makeTelemetry({}, sent);
      t.start();
      for (let i = 0; i < n; i++) t.track('custom_event', { i });
      await t.flush();
      t.dispose();
      for (const s of sent) {
        if (!s.url.startsWith('https://us.i.posthog.com/batch/')) throw new Error('wrong url ' + s.url);
        const body = JSON.parse(s.body) as { batch: { properties: Record<string, unknown>; timestamp?: unknown }[] };
        for (const item of body.batch) {
          if (item.properties.$ip !== null) throw new Error('$ip not null');
          if (item.properties.$geoip_disable !== true) throw new Error('geoip not disabled');
          if (item.properties.$process_person_profile !== false) throw new Error('person profile not disabled');
          if (item.timestamp !== undefined) throw new Error('client timestamp sent');
        }
      }
      return sent.length > 0;
    }));
  });
});

describe('telemetry batching and caps', () => {
  it('never records more than maxEventsPerSession and sends in batches no larger than maxBatchSize', async () => {
    await check('telemetry.caps', fc.asyncProperty(
      fc.integer({ min: 10, max: 80 }),
      fc.integer({ min: 1, max: 10 }),
      fc.integer({ min: 0, max: 200 }),
      async (cap, batch, n) => {
        const sent: Sent[] = [];
        const { t } = makeTelemetry({ config: { maxEventsPerSession: cap, maxBatchSize: batch } }, sent);
        t.start();
        for (let i = 0; i < n; i++) t.funnelStep('f', 's' + i, i);
        await t.flush();
        const recorded = t.recentEvents().length;
        let sentCount = 0;
        for (const s of sent) {
          const body = JSON.parse(s.body) as { batch: unknown[] };
          if (body.batch.length > batch) throw new Error('batch over maxBatchSize');
          sentCount += body.batch.length;
        }
        t.dispose();
        if (recorded > cap) throw new Error('recorded over cap');
        if (recorded !== Math.min(cap, n + 1)) throw new Error('unexpected recorded count ' + recorded);
        if (sentCount !== recorded) throw new Error('sent ' + sentCount + ' of ' + recorded);
        return true;
      },
    ));
  });

  it('a failing network drops the batch without throwing', async () => {
    await check('telemetry.offline', fc.asyncProperty(fc.integer({ min: 0, max: 20 }), async (n) => {
      const sink: TelemetrySink = { name: 'broken', send() { throw new Error('offline'); } };
      const { t } = makeTelemetry({ fetchFn: (async () => { throw new Error('offline'); }) as typeof fetch, sinks: [sink] });
      t.start();
      for (let i = 0; i < n; i++) t.track('custom_event', { i });
      await t.flush();
      const status = t.status();
      t.dispose();
      if (status.queued !== 0) throw new Error('queue not cleared');
      if (status.lastFlushOk !== false) throw new Error('failure not reported');
      return true;
    }));
  });

  it('the memory sink keeps at most its limit', async () => {
    await check('telemetry.memory', fc.property(fc.integer({ min: 1, max: 50 }), fc.integer({ min: 0, max: 120 }), (max, n) => {
      const sink = new MemorySink(max);
      const events = Array.from({ length: n }, (_, i) => ({ seq: i }) as unknown as TelemetryEvent);
      sink.send(events);
      return sink.events.length === Math.min(max, n);
    }));
  });
});

// ---------- reports ----------

const arbRun = fc.record({
  seed: fc.integer({ min: 0, max: 100000 }),
  status: fc.constantFrom('win', 'loss', 'draw', 'incomplete') as fc.Arbitrary<RunRecord['status']>,
  reachedEnding: fc.boolean(),
  beganAtStart: fc.boolean(),
  actions: fc.integer({ min: 0, max: 500 }),
  time: fc.double({ min: 0, max: 5000, noNaN: true }),
});

function toRecord(r: { seed: number; status: RunRecord['status']; reachedEnding: boolean; beganAtStart: boolean; actions: number; time: number }): RunRecord {
  return {
    seed: r.seed,
    status: r.status,
    win: r.status === 'win',
    reachedEnding: r.reachedEnding,
    beganAtStart: r.beganAtStart,
    actions: r.actions,
    actionKinds: {},
    adapterGameTimeSeconds: r.time,
    metrics: {},
    content: {},
  };
}

describe('telemetry reports', () => {
  it('QA simulation events are valid, deterministic, and survive JSONL round trips', async () => {
    await check('telemetry.sim.events', fc.property(fc.array(arbRun, { maxLength: 30 }), fc.integer({ min: 0, max: 1000 }), (runs, master) => {
      const records = runs.map(toRecord);
      const a = simulationTelemetryEvents(records, master);
      const b = simulationTelemetryEvents(records, master);
      if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error('not deterministic');
      const parsed = parseJsonl(eventsToJsonl(a));
      if (parsed.invalidLines !== 0 || parsed.events.length !== a.length) throw new Error('jsonl round trip failed');
      return true;
    }));
  });

  it('report counts sessions, completion, funnel drop-off and errors correctly on generated sims', async () => {
    await check('telemetry.report.math', fc.property(fc.uniqueArray(arbRun, { maxLength: 40, selector: (r) => r.seed }), (runs) => {
      const records = runs.map(toRecord);
      const events = simulationTelemetryEvents(records, 1);
      const report = buildReport(events);
      if (report.sessions !== records.length) throw new Error('session count ' + report.sessions + ' vs ' + records.length);
      const completed = records.filter((r) => r.reachedEnding || r.status === 'win').length;
      if (report.engagement.completedSessions !== completed) throw new Error('completed ' + report.engagement.completedSessions + ' vs ' + completed);
      if (report.engagement.runs !== records.length) throw new Error('runs mismatch');
      const funnel = report.funnels.find((f) => f.funnel === 'run');
      if (records.length > 0) {
        if (!funnel) throw new Error('missing funnel');
        const expected: Record<number, number> = {
          0: records.length,
          1: records.filter((r) => r.beganAtStart || r.actions > 0 || r.reachedEnding).length,
          2: records.filter((r) => r.actions > 0 || r.reachedEnding).length,
          3: records.filter((r) => r.reachedEnding).length,
        };
        for (const step of funnel.steps) {
          if (step.sessions !== expected[step.index]) throw new Error('funnel step ' + step.index + ': ' + step.sessions + ' vs ' + expected[step.index]);
          if (step.fromStart < 0 || step.fromStart > 1) throw new Error('fromStart out of range');
        }
        for (let i = 1; i < funnel.steps.length; i++) {
          const prev = funnel.steps[i - 1]!;
          const cur = funnel.steps[i]!;
          if (cur.sessions > prev.sessions) throw new Error('funnel increased');
          if (cur.droppedFromPrevious !== prev.sessions - cur.sessions) throw new Error('drop mismatch');
        }
      }
      const durations = report.engagement.sessionSeconds;
      if (durations.count !== records.length) throw new Error('duration count');
      if (records.length > 0 && !(durations.min <= durations.median && durations.median <= durations.max)) throw new Error('percentile order');
      return true;
    }));
  });

  it('errors are grouped by signature', async () => {
    await check('telemetry.report.errors', fc.asyncProperty(fc.array(fc.stringMatching(/^[a-z]{1,8}$/), { minLength: 1, maxLength: 15 }), async (messages) => {
      const { t } = makeTelemetry();
      t.start();
      for (const m of messages) t.captureError('caught', new Error(m));
      await t.flush();
      const report = buildReport(t.recentEvents());
      t.dispose();
      const distinct = new Set(messages).size;
      // At most 10 distinct errors are recorded per minute.
      const expected = Math.min(distinct, 10);
      if (report.errors.length !== expected) throw new Error('signatures ' + report.errors.length + ' vs ' + expected);
      const total = report.errors.reduce((s, e) => s + e.count, 0);
      if (total !== expected) throw new Error('error count');
      return true;
    }));
  });

  it('invalid JSONL lines are counted and skipped', async () => {
    await check('telemetry.jsonl.invalid', fc.property(fc.array(fc.string({ maxLength: 20 }).filter((s) => s.trim() !== '' && !s.includes('\n')), { maxLength: 10 }), (lines) => {
      const junk = lines.filter((l) => { try { return !TelemetryEventSchema.safeParse(JSON.parse(l)).success; } catch { return true; } });
      const parsed = parseJsonl(junk.join('\n'));
      return parsed.events.length === 0 && parsed.invalidLines === junk.length;
    }));
  });
});
