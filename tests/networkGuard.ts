/**
 * Network guard for property tests and the registry fuzzer.
 * Localhost is allowed. Known provider hosts get offline stub responses.
 * Any other outbound request fails and is recorded so the run fails even if the caller catches the error.
 * Node child processes load this file through NODE_OPTIONS, so CLI and MCP children are covered too.
 */
import http from 'node:http';
import https from 'node:https';
import childProcess from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { syncBuiltinESMExports } from 'node:module';

const FLAG = '__aiJamNetworkGuard';
const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGM4ceLEfwAIDANYH/+28wAAAABJRU5ErkJggg==';

type GuardState = { installed: boolean };
const g = globalThis as unknown as Record<string, GuardState | undefined>;

function logPath(): string {
  const p = process.env.AI_JAM_NET_GUARD_LOG;
  if (p) return p;
  const fallback = '/tmp/ai-jam-net-guard.log';
  process.env.AI_JAM_NET_GUARD_LOG = fallback;
  return fallback;
}

function record(kind: string, host: string, caller: string): void {
  const line = JSON.stringify({ kind, host, caller, pid: process.pid }) + '\n';
  try { appendFileSync(logPath(), line); } catch { /* the throw below still fails the call */ }
}

function callerStack(): string {
  const stack = new Error().stack ?? '';
  return stack.split('\n').slice(2, 8).map((s) => s.trim()).join(' | ');
}

function hostOf(input: unknown): string {
  try {
    if (typeof input === 'string') return new URL(input, 'http://localhost').host;
    if (input instanceof URL) return input.host;
    if (input && typeof input === 'object' && 'url' in input) return new URL(String((input as { url: string }).url), 'http://localhost').host;
    if (input && typeof input === 'object' && 'hostname' in input) {
      const o = input as { hostname?: string; host?: string; port?: number };
      return o.host ?? o.hostname ?? '';
    }
  } catch {
    return String(input);
  }
  return String(input);
}

function hostnameOf(host: string): string {
  return host.replace(/:\d+$/, '').replace(/^\[|\]$/g, '').toLowerCase();
}

function isLocal(host: string): boolean {
  const h = hostnameOf(host);
  return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '0.0.0.0' || h.endsWith('.localhost');
}

function isProvider(host: string): boolean {
  const h = hostnameOf(host);
  return (
    h === 'generativelanguage.googleapis.com' ||
    h === 'api.openai.com' ||
    h === 'api.elevenlabs.io' ||
    h.endsWith('.elevenlabs.io') ||
    h === 'openapi.tripo3d.ai' ||
    h.endsWith('.tripo3d.ai') ||
    h.endsWith('.posthog.com') ||
    h === 'api.itch.io' ||
    h === 'itch.io' ||
    h.endsWith('.itch.io') ||
    h === 'api.github.com' ||
    h === 'github.com' ||
    h.endsWith('.githubusercontent.com')
  );
}

function urlOf(input: unknown): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  if (input && typeof input === 'object' && 'url' in input) return String((input as { url: string }).url);
  return String(input);
}

function stubBody(url: string, host: string): { body: string | Uint8Array; type: string } {
  const h = hostnameOf(host);
  const path = (() => { try { return new URL(url).pathname; } catch { return url; } })();
  if (h.includes('elevenlabs')) {
    return { body: new Uint8Array([0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x00]), type: 'audio/mpeg' };
  }
  if (h.includes('tripo3d')) {
    if (path.includes('/files')) return { body: JSON.stringify({ code: 0, data: { file_token: 'stub-file' } }), type: 'application/json' };
    if (path.includes('balance')) return { body: JSON.stringify({ code: 0, data: { balance: 100, frozen: 0 } }), type: 'application/json' };
    return { body: JSON.stringify({ code: 0, data: { task_id: 'stub-task', status: 'success', progress: 100, output: {} } }), type: 'application/json' };
  }
  if (h.includes('posthog')) return { body: JSON.stringify({ status: 1 }), type: 'application/json' };
  if (h.includes('itch.io')) return { body: JSON.stringify({ upload: {}, errors: [] }), type: 'application/json' };
  if (h.includes('github')) return { body: JSON.stringify({ ok: true, stub: true }), type: 'application/json' };
  if (h === 'api.openai.com' && path.includes('/responses')) {
    return {
      body: JSON.stringify({
        model: 'stub-openai',
        output: [
          { type: 'image_generation_call', result: PNG_B64 },
          { type: 'message', content: [{ type: 'output_text', text: '[]' }] },
        ],
        choices: [{ message: { content: '[]' } }],
      }),
      type: 'application/json',
    };
  }
  if (h === 'api.openai.com') {
    return { body: JSON.stringify({ model: 'stub-openai', data: [{ b64_json: PNG_B64 }], choices: [{ message: { content: '[]' } }] }), type: 'application/json' };
  }
  // Gemini text and image generation share generateContent.
  return {
    body: JSON.stringify({
      candidates: [{
        content: {
          parts: [
            { text: '[]' },
            { inlineData: { mimeType: 'image/png', data: PNG_B64 } },
          ],
        },
      }],
      models: [],
    }),
    type: 'application/json',
  };
}

function stubResponse(url: string, host: string): Response {
  const stub = stubBody(url, host);
  return new Response(stub.body as BodyInit, { status: 503, headers: { 'content-type': stub.type } });
}

function block(kind: string, host: string): never {
  const caller = callerStack();
  record('blocked', host, caller);
  throw new Error('Outbound network blocked in tests: ' + kind + ' to ' + host + ' from ' + caller);
}

function installFetch(): void {
  const original = globalThis.fetch.bind(globalThis);
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const host = hostOf(input);
    const url = urlOf(input);
    if (isLocal(host) || host === '') return original(input, init);
    if (isProvider(host)) return stubResponse(url, host);
    block('fetch', host);
  }) as typeof fetch;
}

function requestHost(args: unknown[]): string {
  const first = args[0];
  if (typeof first === 'string') return hostOf(first);
  if (first instanceof URL) return first.host;
  if (first && typeof first === 'object') {
    const o = first as { hostname?: string; host?: string; href?: string };
    if (o.href) return hostOf(o.href);
    return o.host ?? o.hostname ?? '';
  }
  return '';
}

function patchHttp(mod: typeof http | typeof https, label: string): void {
  for (const method of ['request', 'get'] as const) {
    const original = mod[method].bind(mod);
    (mod as unknown as Record<string, unknown>)[method] = (...args: unknown[]) => {
      const host = requestHost(args);
      if (isLocal(host) || host === '') return (original as (...a: unknown[]) => unknown)(...args);
      if (isProvider(host)) {
        // Provider traffic should use fetch. Treat raw HTTP to a provider as a blocked outbound attempt
        // only if it is not localhost; still do not open the socket.
        record('stubbed-http', host, callerStack());
        throw new Error('Outbound network blocked in tests: ' + label + '.' + method + ' to provider ' + host + ' from ' + callerStack());
      }
      block(label + '.' + method, host);
    };
  }
}

const NETWORK_BINS = new Set(['curl', 'wget', 'butler', 'gh']);

function commandName(cmd: unknown): string {
  if (typeof cmd !== 'string') return '';
  return basename(cmd).toLowerCase();
}

function isNode(cmd: unknown): boolean {
  const name = commandName(cmd);
  return name === 'node' || name === 'node.exe' || cmd === process.execPath;
}

function guardEnv(env: NodeJS.ProcessEnv | undefined): NodeJS.ProcessEnv {
  const next = { ...(env ?? process.env) };
  const self = fileURLToPath(import.meta.url);
  const flag = '--import ' + self;
  const current = next.NODE_OPTIONS ?? '';
  if (!current.includes(self)) next.NODE_OPTIONS = (current + ' ' + flag).trim();
  next.AI_JAM_NET_GUARD_LOG = logPath();
  return next;
}

function checkChild(cmd: unknown, args: unknown): void {
  const name = commandName(cmd);
  if (NETWORK_BINS.has(name)) block('child process', name);
  if (name === 'git' && Array.isArray(args)) {
    const sub = String(args[0] ?? '');
    if (['fetch', 'push', 'pull', 'clone', 'ls-remote'].includes(sub)) block('git ' + sub, 'github.com');
  }
}

function patchChildren(): void {
  const methods = ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync'] as const;
  for (const method of methods) {
    const original = childProcess[method] as (...args: unknown[]) => unknown;
    const wrapped = (...args: unknown[]) => {
      const cmd = args[0];
      const argv = Array.isArray(args[1]) ? args[1] : [];
      checkChild(cmd, argv);
      if (isNode(cmd)) {
        // Options may be the second or third argument.
        let optIndex = -1;
        for (let i = 1; i < args.length; i++) {
          const v = args[i];
          if (v && typeof v === 'object' && !Array.isArray(v) && typeof v !== 'function') { optIndex = i; break; }
        }
        if (optIndex === -1) {
          const insertAt = Array.isArray(args[1]) ? 2 : 1;
          args.splice(insertAt, 0, { env: guardEnv(undefined) });
        } else {
          const opts = args[optIndex] as { env?: NodeJS.ProcessEnv };
          opts.env = guardEnv(opts.env);
        }
      }
      return original.apply(childProcess, args);
    };
    for (const sym of Object.getOwnPropertySymbols(original)) {
      Object.defineProperty(wrapped, sym, { value: (original as unknown as Record<symbol, unknown>)[sym] });
    }
    (childProcess as unknown as Record<string, unknown>)[method] = wrapped;
  }
}

async function patchUndici(): Promise<void> {
  try {
    const undiciName = 'undici';
    const undici = await import(undiciName) as { fetch?: typeof fetch };
    if (typeof undici.fetch === 'function') {
      const original = undici.fetch.bind(undici);
      undici.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const host = hostOf(input);
        const url = urlOf(input);
        if (isLocal(host) || host === '') return original(input, init);
        if (isProvider(host)) return stubResponse(url, host);
        block('undici.fetch', host);
      }) as typeof fetch;
    }
  } catch {
    // undici is not installed as a package; Node's global fetch is already patched.
  }
}

export function installNetworkGuard(): void {
  if (g[FLAG]?.installed) return;
  g[FLAG] = { installed: true };
  if (!process.env.AI_JAM_NET_GUARD_LOG) {
    process.env.AI_JAM_NET_GUARD_LOG = '/tmp/ai-jam-net-guard-' + process.pid + '.log';
  }
  if (!existsSync(logPath())) writeFileSync(logPath(), '');
  installFetch();
  patchHttp(http, 'http');
  patchHttp(https, 'https');
  patchChildren();
  syncBuiltinESMExports();
  void patchUndici();
}

export function readNetworkViolations(): string[] {
  const p = logPath();
  if (!existsSync(p)) return [];
  return readFileSync(p, 'utf8').split('\n').filter((line) => line.includes('"kind":"blocked"'));
}

export function clearNetworkViolations(): void {
  writeFileSync(logPath(), '');
}

installNetworkGuard();

