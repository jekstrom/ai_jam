/**
 * Telemetry tools: telemetry.status, telemetry.events and telemetry.report.
 * See docs/TELEMETRY.md.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { defineTool, registerToolPack, ToolExecutionError, type ToolRegistry } from '../core/index.ts';
import { resolveRepoPath, toRepoRelative } from '../qa/paths.ts';
import { DevBridgeClient } from '../devbridge/client.ts';
import {
  DEFAULT_TELEMETRY_CONFIG,
  TelemetryConfigSchema,
  TelemetryEventSchema,
  TelemetryReportSchema,
  buildReport,
  parseJsonl,
  posthogApiHost,
  type TelemetryConfig,
  type TelemetryEvent,
} from '../../src/systems/telemetrySchema.ts';

export const TELEMETRY_CONFIG_PATH = 'telemetry.config.json';
export const DEFAULT_TELEMETRY_DIR = 'reports/telemetry';

export function readTelemetryConfig(repoRoot: string): { config: TelemetryConfig; found: boolean; error: string | null } {
  const full = join(repoRoot, TELEMETRY_CONFIG_PATH);
  if (!existsSync(full)) return { config: DEFAULT_TELEMETRY_CONFIG, found: false, error: null };
  try {
    const parsed = TelemetryConfigSchema.safeParse(JSON.parse(readFileSync(full, 'utf8')));
    if (!parsed.success) {
      return { config: DEFAULT_TELEMETRY_CONFIG, found: true, error: parsed.error.issues.map((i) => i.path.join('.') + ': ' + i.message).join('; ') };
    }
    return { config: parsed.data, found: true, error: null };
  } catch (err) {
    return { config: DEFAULT_TELEMETRY_CONFIG, found: true, error: err instanceof Error ? err.message : String(err) };
  }
}

const ConfigViewSchema = z.strictObject({
  provider: z.string(),
  host: z.enum(['us', 'eu']),
  captureUrl: z.string(),
  projectKeySet: z.boolean(),
  projectId: z.string().nullable(),
  enabled: z.strictObject({ dev: z.boolean(), production: z.boolean() }),
  devNetwork: z.boolean(),
  sampleRate: z.number(),
  installId: z.boolean(),
  flushIntervalSeconds: z.number(),
  maxEventsPerSession: z.number(),
});

function configView(c: TelemetryConfig) {
  return {
    provider: c.provider,
    host: c.host,
    captureUrl: `https://${c.host}.i.posthog.com/batch/`,
    projectKeySet: c.projectKey !== '',
    projectId: c.projectId === null ? null : String(c.projectId),
    enabled: c.enabled,
    devNetwork: c.devNetwork,
    sampleRate: c.sampleRate,
    installId: c.installId,
    flushIntervalSeconds: c.flushIntervalSeconds,
    maxEventsPerSession: c.maxEventsPerSession,
  };
}

const DevUrl = z.string().url().optional().describe('Dev server origin. Defaults to $DEVLOOP_URL or http://localhost:5173.');

const BridgeStatusSchema = z.strictObject({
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

async function tryBridge<T>(devUrl: string | undefined, op: string, input: unknown): Promise<{ ok: true; value: T } | { ok: false; error: string }> {
  let client: DevBridgeClient | null = null;
  try {
    client = await DevBridgeClient.connect({ url: devUrl ?? process.env.DEVLOOP_URL ?? 'http://localhost:5173', timeoutMs: 3000 } as never);
    const value = (await client.callRaw(op, input)) as T;
    return { ok: true, value };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  } finally {
    client?.close();
  }
}

function listJsonl(repoRoot: string, paths: string[] | undefined): string[] {
  if (paths && paths.length > 0) return paths.map((p) => resolveRepoPath(repoRoot, p, 'paths'));
  const dir = join(repoRoot, DEFAULT_TELEMETRY_DIR);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((n) => n.endsWith('.jsonl')).sort().map((n) => join(dir, n));
}

function readEvents(repoRoot: string, paths: string[] | undefined): { events: TelemetryEvent[]; invalidLines: number; files: string[] } {
  const files = listJsonl(repoRoot, paths);
  const events: TelemetryEvent[] = [];
  let invalidLines = 0;
  for (const f of files) {
    if (!existsSync(f) || !statSync(f).isFile()) {
      throw new ToolExecutionError('NOT_FOUND', `Telemetry file "${toRepoRelative(repoRoot, f)}" not found`, { path: 'paths' });
    }
    const parsed = parseJsonl(readFileSync(f, 'utf8'));
    events.push(...parsed.events);
    invalidLines += parsed.invalidLines;
  }
  return { events, invalidLines, files: files.map((f) => toRepoRelative(repoRoot, f)) };
}

// ---------- PostHog query ----------

interface HogqlResponse {
  columns?: string[];
  results?: unknown[][];
}

export async function queryPosthogEvents(options: {
  config: TelemetryConfig;
  projectId: string;
  personalKey: string;
  sinceDays: number;
  limit: number;
  fetchFn?: typeof fetch;
}): Promise<{ events: TelemetryEvent[]; invalidLines: number; rows: number }> {
  const f = options.fetchFn ?? fetch;
  const query = `SELECT event, distinct_id, properties FROM events WHERE timestamp > now() - INTERVAL ${Math.floor(options.sinceDays)} DAY AND properties.schema_version IS NOT NULL ORDER BY distinct_id, properties.seq LIMIT ${Math.floor(options.limit)}`;
  const url = `${posthogApiHost(options.config.host)}/api/projects/${options.projectId}/query/`;
  let res: Response;
  try {
    res = await f(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${options.personalKey}` },
      body: JSON.stringify({ query: { kind: "HogQLQuery", query }, refresh: "force_blocking" }),
    });
  } catch (err) {
    throw new ToolExecutionError('IO_ERROR', `PostHog query failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (res.status === 401 || res.status === 403) {
    throw new ToolExecutionError('MISSING_KEY', 'PostHog rejected POSTHOG_PERSONAL_API_KEY (unauthorized).', { details: { status: res.status } });
  }
  if (!res.ok) throw new ToolExecutionError('IO_ERROR', `PostHog query returned HTTP ${res.status}`);
  const json = (await res.json()) as HogqlResponse;
  const cols = json.columns ?? [];
  const iEvent = cols.indexOf('event');
  const iId = cols.indexOf('distinct_id');
  const iProps = cols.indexOf('properties');
  const events: TelemetryEvent[] = [];
  let invalidLines = 0;
  for (const row of json.results ?? []) {
    const name = String(row[iEvent] ?? '');
    const distinct = String(row[iId] ?? '');
    let props: Record<string, unknown> = {};
    const raw = row[iProps];
    try {
      props = typeof raw === 'string' ? (JSON.parse(raw) as Record<string, unknown>) : ((raw ?? {}) as Record<string, unknown>);
    } catch {
      invalidLines++;
      continue;
    }
    const eventProps: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(props)) {
      if (k.startsWith('p_')) eventProps[k.slice(2)] = v;
    }
    if (typeof props.numbers === 'string') {
      try { eventProps.numbers = JSON.parse(props.numbers); } catch { eventProps.numbers = {}; }
    }
    const candidate = {
      schemaVersion: 1,
      sessionId: distinct,
      seq: typeof props.seq === 'number' ? props.seq : 0,
      t: typeof props.t_seconds === 'number' ? props.t_seconds : 0,
      env: {
        browser: props.env_browser,
        screen: props.env_screen,
        language: props.env_language,
        embedded: props.env_embedded,
        build: props.env_build,
      },
      name,
      props: eventProps,
    };
    const parsed = TelemetryEventSchema.safeParse(candidate);
    if (parsed.success) events.push(parsed.data);
    else invalidLines++;
  }
  return { events, invalidLines, rows: (json.results ?? []).length };
}

/** Lists stored IP and geo properties for recent events, to check the privacy settings. */
export async function queryPosthogPrivacyFields(options: {
  config: TelemetryConfig;
  projectId: string;
  personalKey: string;
  sinceDays: number;
  fetchFn?: typeof fetch;
}): Promise<Record<string, number>> {
  const f = options.fetchFn ?? fetch;
  const query = `SELECT properties FROM events WHERE timestamp > now() - INTERVAL ${Math.floor(options.sinceDays)} DAY AND properties.schema_version IS NOT NULL LIMIT 10000`;
  const url = `${posthogApiHost(options.config.host)}/api/projects/${options.projectId}/query/`;
  const res = await f(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${options.personalKey}` },
    body: JSON.stringify({ query: { kind: "HogQLQuery", query }, refresh: "force_blocking" }),
  });
  if (!res.ok) throw new ToolExecutionError('IO_ERROR', `PostHog query returned HTTP ${res.status}`);
  const json = (await res.json()) as HogqlResponse;
  const counts: Record<string, number> = {};
  for (const row of json.results ?? []) {
    const raw = row[0];
    let props: Record<string, unknown> = {};
    try {
      props = typeof raw === 'string' ? (JSON.parse(raw) as Record<string, unknown>) : ((raw ?? {}) as Record<string, unknown>);
    } catch {
      continue;
    }
    for (const [k, v] of Object.entries(props)) {
      if (/^\$ip$|^\$geoip_(?!disable$)|city_name|country_name|country_code|postal|latitude|longitude|subdivision/i.test(k) && v !== null && v !== '') {
        counts[k] = (counts[k] ?? 0) + 1;
      }
    }
  }
  return counts;
}

export function registerTelemetryTools(registry: ToolRegistry): void {
  registry.register(
    defineTool({
      name: 'telemetry.status',
      description:
        'Shows the telemetry config (provider, host, whether the public project key is set, enabled flags, sample rate) and, when a dev game is connected, its live telemetry state and last flush. Never returns key values.',
      inputSchema: z.strictObject({ devUrl: DevUrl, bridge: z.boolean().default(true) }),
      outputSchema: z.strictObject({
        configPath: z.string(),
        configFound: z.boolean(),
        configError: z.string().nullable(),
        config: ConfigViewSchema,
        personalKeySet: z.boolean(),
        live: BridgeStatusSchema.nullable(),
        liveError: z.string().nullable(),
      }),
      errorCodes: ['INVALID_INPUT', 'INVALID_OUTPUT'],
      sideEffect: 'read',
      supportsDryRun: false,
      idempotency: 'idempotent',
      idempotencyNotes: 'Reads config and live state only.',
      handler: async (input, ctx) => {
        const { config, found, error } = readTelemetryConfig(ctx.repoRoot);
        let live: z.infer<typeof BridgeStatusSchema> | null = null;
        let liveError: string | null = null;
        if (input.bridge) {
          const r = await tryBridge<unknown>(input.devUrl, 'telemetry.live', {});
          if (r.ok) {
            const parsed = BridgeStatusSchema.safeParse(r.value);
            if (parsed.success) live = parsed.data;
            else liveError = 'The game returned an unexpected telemetry status.';
          } else liveError = r.error;
        }
        return {
          configPath: TELEMETRY_CONFIG_PATH,
          configFound: found,
          configError: error,
          config: configView(config),
          personalKeySet: Boolean(process.env.POSTHOG_PERSONAL_API_KEY),
          live,
          liveError,
        };
      },
    }),
  );

  registry.register(
    defineTool({
      name: 'telemetry.events',
      description:
        'Reads telemetry events from the running dev game (source "dev") or from JSONL files written by QA sims (source "jsonl"; default reports/telemetry/*.jsonl). Filter by event name and session id.',
      inputSchema: z.strictObject({
        source: z.enum(['dev', 'jsonl']).default('jsonl'),
        paths: z.array(z.string().min(1)).max(100).optional(),
        name: z.string().min(1).optional(),
        sessionId: z.string().min(1).optional(),
        limit: z.number().int().min(1).max(10000).default(500),
        devUrl: DevUrl,
      }),
      outputSchema: z.strictObject({
        source: z.enum(['dev', 'jsonl']),
        files: z.array(z.string()),
        total: z.number().int().min(0),
        invalidLines: z.number().int().min(0),
        events: z.array(TelemetryEventSchema),
      }),
      errorCodes: ['INVALID_INPUT', 'INVALID_OUTPUT', 'NOT_FOUND', 'IO_ERROR'],
      sideEffect: 'read',
      supportsDryRun: false,
      idempotency: 'idempotent',
      idempotencyNotes: 'Reads events only.',
      handler: async (input, ctx) => {
        if (input.source === 'dev') {
          const r = await tryBridge<{ events: unknown[]; total: number }>(input.devUrl, 'telemetry.recent', {
            ...(input.name !== undefined ? { name: input.name } : {}),
            ...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {}),
            limit: Math.min(input.limit, 2000),
          });
          if (!r.ok) throw new ToolExecutionError('IO_ERROR', `Could not read telemetry from the dev game: ${r.error}`, { details: { bridgeCode: 'NO_GAME_CONNECTED' } });
          const events = (r.value.events ?? []).map((e) => TelemetryEventSchema.parse(e));
          return { source: 'dev' as const, files: [], total: r.value.total ?? events.length, invalidLines: 0, events };
        }
        const { events, invalidLines, files } = readEvents(ctx.repoRoot, input.paths);
        const filtered = events.filter((e) => (input.name === undefined || e.name === input.name) && (input.sessionId === undefined || e.sessionId === input.sessionId));
        return { source: 'jsonl' as const, files, total: filtered.length, invalidLines, events: filtered.slice(0, input.limit) };
      },
    }),
  );

  registry.register(
    defineTool({
      name: 'telemetry.report',
      description:
        'Computes drop-off by funnel step and scene, error counts by signature, and engagement percentiles (session length, active time, retries, completion rate, settings use). Reads local JSONL files, or PostHog through its query API (source "posthog"; needs POSTHOG_PERSONAL_API_KEY and returns MISSING_KEY when it is unset).',
      inputSchema: z.strictObject({
        source: z.enum(['jsonl', 'posthog']).default('jsonl'),
        paths: z.array(z.string().min(1)).max(100).optional(),
        projectId: z.union([z.string().regex(/^[0-9]+$/), z.number().int().positive()]).optional(),
        sinceDays: z.number().int().min(1).max(365).default(30),
        limit: z.number().int().min(1).max(100000).default(50000),
        reportPath: z.string().min(1).optional(),
        dryRun: z.boolean().default(false),
      }),
      outputSchema: z.strictObject({
        source: z.enum(['jsonl', 'posthog']),
        files: z.array(z.string()),
        projectId: z.string().nullable(),
        report: TelemetryReportSchema,
        storedIpOrGeoFields: z.record(z.string(), z.number().int().min(0)).nullable(),
        reportPath: z.string().nullable(),
        written: z.boolean(),
      }),
      errorCodes: ['INVALID_INPUT', 'INVALID_OUTPUT', 'NOT_FOUND', 'MISSING_KEY', 'IO_ERROR'],
      sideEffect: 'write',
      supportsDryRun: true,
      idempotency: 'idempotent',
      idempotencyNotes: 'The same events produce the same report.',
      handler: async (input, ctx) => {
        const { config } = readTelemetryConfig(ctx.repoRoot);
        let events: TelemetryEvent[] = [];
        let invalidLines = 0;
        let files: string[] = [];
        let projectId: string | null = null;
        let privacy: Record<string, number> | null = null;
        if (input.source === 'posthog') {
          const key = process.env.POSTHOG_PERSONAL_API_KEY;
          if (!key) throw new ToolExecutionError('MISSING_KEY', 'POSTHOG_PERSONAL_API_KEY is not set.', { path: 'source' });
          const pid = input.projectId ?? config.projectId;
          if (pid === null || pid === undefined) throw new ToolExecutionError('INVALID_INPUT', 'No PostHog project id. Set projectId in telemetry.config.json or pass projectId.', { path: 'projectId' });
          projectId = String(pid);
          const q = await queryPosthogEvents({ config, projectId, personalKey: key, sinceDays: input.sinceDays, limit: input.limit });
          events = q.events;
          invalidLines = q.invalidLines;
          privacy = await queryPosthogPrivacyFields({ config, projectId, personalKey: key, sinceDays: input.sinceDays });
        } else {
          const r = readEvents(ctx.repoRoot, input.paths);
          events = r.events;
          invalidLines = r.invalidLines;
          files = r.files;
        }
        const report = buildReport(events, invalidLines);
        let reportPath: string | null = null;
        if (input.reportPath) {
          const full = resolveRepoPath(ctx.repoRoot, input.reportPath, 'reportPath');
          if (!input.dryRun) {
            mkdirSync(dirname(full), { recursive: true });
            writeFileSync(full, JSON.stringify(report, null, 2) + '\n', 'utf8');
          }
          reportPath = toRepoRelative(ctx.repoRoot, full);
        }
        return { source: input.source, files, projectId, report, storedIpOrGeoFields: privacy, reportPath, written: reportPath !== null && !input.dryRun };
      },
    }),
  );
}

registerToolPack(registerTelemetryTools);
