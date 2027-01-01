#!/usr/bin/env node
/**
 * Model routing helper (Gemini by default, OpenAI optional).
 *   npm run llm -- --role heavy --prompt "..."
 *   npm run llm -- --role heavy --file prompt.txt [--system "..."]
 *   echo "..." | npm run llm -- --role heavy
 *   npm run llm -- --role heavy --provider openai [--model ID] --prompt "..."
 *   npm run llm -- --role small --provider openai --prompt "..."
 *   npm run llm -- --list-models [--provider gemini|openai]
 *
 * heavy -> Google Gemini API (key: GEMINI_API_KEY), or OpenAI (key: OPENAI_API_KEY) with --provider openai
 * grunt -> disabled: grunt work is done by the Grok Bot orchestrator.
 * Model IDs come from tools/llm/models.json. Key values are never printed.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import {
  AiProviderSchema,
  OPENAI_BASE,
  RoutingError,
  buildGeminiTextRequest,
  buildOpenAiTextRequest,
  readLlmConfig,
  redactSecrets,
  requireKey,
  resolveTextRoute,
  runFallbackChain,
  sendTextRequest,
  type AiProvider,
} from './routing.ts';

export type Role = 'heavy' | 'grunt';

export interface RoleConfig {
  provider: string;
  model?: string;
  enabled?: boolean;
}

const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta';

export class CliError extends Error {
  readonly code?: RoutingError['code'];
  constructor(message: string, code?: RoutingError['code']) {
    super(message);
    this.code = code;
  }
}

export function loadConfig(path: string): Record<Role, RoleConfig> {
  try {
    return readLlmConfig(path) as unknown as Record<Role, RoleConfig>;
  } catch (e) {
    throw new CliError(e instanceof Error ? e.message : String(e), e instanceof RoutingError ? e.code : undefined);
  }
}

export function resolveRole(role: Role, cfg: RoleConfig | undefined, env: Record<string, string | undefined>) {
  if (role === 'grunt') {
    throw new CliError('Role "grunt" is disabled: grunt work is done by the Grok Bot orchestrator. Only heavy jobs go to Gemini (--role heavy).');
  }
  if (cfg && cfg.provider === 'openai') {
    if (cfg.enabled === false) throw new CliError('Role "heavy" is disabled in tools/llm/models.json.');
    if (!cfg.model || cfg.model.startsWith('REPLACE_')) {
      throw new CliError('No model ID set for role "heavy". Edit tools/llm/models.json and replace the placeholder (see --list-models).');
    }
    try {
      return { key: requireKey('openai', env), model: cfg.model };
    } catch (e) {
      if (e instanceof RoutingError) throw new CliError(e.message, e.code);
      throw e;
    }
  }
  if (!cfg || cfg.provider !== 'gemini') throw new CliError('Role "heavy" must use provider "gemini" or "openai".');
  if (cfg.enabled === false) throw new CliError('Role "heavy" is disabled in tools/llm/models.json.');
  if (!cfg.model || cfg.model.startsWith('REPLACE_')) {
    throw new CliError('No model ID set for role "heavy". Edit tools/llm/models.json and replace the placeholder (see --list-models).');
  }
  const key = env.GEMINI_API_KEY;
  if (!key) throw new CliError('Missing API key: set GEMINI_API_KEY in the environment for role "heavy" (gemini).');
  return { key, model: cfg.model };
}

export async function callGemini(model: string, key: string, prompt: string, system?: string): Promise<string> {
  const body: Record<string, unknown> = { contents: [{ role: 'user', parts: [{ text: prompt }] }] };
  if (system) body.systemInstruction = { parts: [{ text: system }] };
  const res = await fetch(`${GEMINI_BASE}/models/${encodeURIComponent(model)}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new CliError(`Gemini API error ${res.status}: ${redact(text, key).slice(0, 500)}`);
  const json = JSON.parse(text) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
  return (json.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? '').join('');
}

export async function listGeminiModels(key: string): Promise<string[]> {
  const res = await fetch(`${GEMINI_BASE}/models?pageSize=200`, { headers: { 'x-goog-api-key': key } });
  const text = await res.text();
  if (!res.ok) throw new CliError(`Gemini API error ${res.status}: ${redact(text, key).slice(0, 500)}`);
  const json = JSON.parse(text) as { models?: { name: string; supportedGenerationMethods?: string[] }[] };
  return (json.models ?? [])
    .filter((m) => !m.supportedGenerationMethods || m.supportedGenerationMethods.includes('generateContent'))
    .map((m) => m.name.replace(/^models\//, ''));
}

export async function listOpenAiModels(key: string): Promise<string[]> {
  const res = await fetch(`${OPENAI_BASE}/models`, { headers: { Authorization: `Bearer ${key}` } });
  const text = await res.text();
  if (!res.ok) throw new CliError(`OpenAI API error ${res.status}: ${redactSecrets(text, {}, [key]).slice(0, 500)}`);
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new CliError('OpenAI returned a model list that is not JSON.');
  }
  const parsed = z.object({ data: z.array(z.object({ id: z.string() })) }).safeParse(raw);
  if (!parsed.success) throw new CliError('OpenAI returned an unexpected model list.');
  return parsed.data.data.map((m) => m.id).sort();
}

function redact(text: string, key: string): string {
  return key ? text.split(key).join('[REDACTED]') : text;
}

interface Args { role?: string; prompt?: string; file?: string; system?: string; config?: string; provider?: AiProvider; model?: string; dryRun?: boolean; help?: boolean; listModels?: boolean }

export function parseArgs(argv: string[]): Args {
  const a: Args = {};
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const next = () => {
      const v = argv[++i];
      if (v === undefined) throw new CliError(`${k} needs a value`);
      return v;
    };
    if (k === '--role') a.role = next();
    else if (k === '--prompt') a.prompt = next();
    else if (k === '--file') a.file = next();
    else if (k === '--system') a.system = next();
    else if (k === '--config') a.config = next();
    else if (k === '--provider') {
      const p = AiProviderSchema.safeParse(next());
      if (!p.success) throw new CliError('--provider must be "gemini" or "openai".');
      a.provider = p.data;
    }
    else if (k === '--model') {
      const model = next();
      if (!model.trim()) throw new CliError('--model needs a model ID');
      a.model = model;
    }
    else if (k === '--dry-run') a.dryRun = true;
    else if (k === '--list-models') a.listModels = true;
    else if (k === '--help' || k === '-h') a.help = true;
    else throw new CliError(`Unknown argument: ${k}`);
  }
  return a;
}

const USAGE = `Usage: npm run llm -- --role heavy|small (--prompt "text" | --file path | stdin) [--provider gemini|openai] [--model ID] [--system "text"] [--config path] [--dry-run]
       npm run llm -- --list-models [--provider gemini|openai]`;

async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return '';
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(Buffer.from(c));
  return Buffer.concat(chunks).toString('utf8');
}

export async function main(argv: string[], env = process.env): Promise<number> {
  try {
    const a = parseArgs(argv);
    if (a.help) { console.log(USAGE); return 0; }
    if (a.listModels) {
      if (a.provider === 'openai') {
        console.log((await listOpenAiModels(requireKey('openai', env))).join('\n'));
        return 0;
      }
      if (!env.GEMINI_API_KEY) throw new CliError('Missing API key: set GEMINI_API_KEY in the environment.');
      console.log((await listGeminiModels(env.GEMINI_API_KEY)).join('\n'));
      return 0;
    }
    if (a.role !== 'heavy' && a.role !== 'grunt' && a.role !== 'small') throw new CliError(`--role must be "heavy" or "small" (or "grunt", which is disabled).\n${USAGE}`);
    const here = dirname(fileURLToPath(import.meta.url));
    const path = a.config ? resolve(a.config) : resolve(here, 'models.json');
    const cfg = loadConfig(path);
    const legacyDefault = a.role !== 'small' && a.provider === undefined && a.model === undefined && !a.dryRun;
    const full = readLlmConfig(path);
    if (a.role === 'grunt') resolveRole('grunt', cfg.grunt, env);
    const role = a.role === 'small' ? 'small' : 'heavy';
    const selected = resolveTextRoute(full, { provider: a.provider, model: a.model, role });

    if (legacyDefault && selected.provider === 'gemini' && selected.chain.length === 1) {
      const target = resolveRole('heavy', cfg.heavy, env);
      const prompt = a.prompt ?? (a.file ? readFileSync(a.file, 'utf8') : await readStdin());
      if (!prompt.trim()) throw new CliError(`No prompt given.\n${USAGE}`);
      const out = await callGemini(target.model, target.key, prompt, a.system);
      process.stdout.write(out.endsWith('\n') ? out : out + '\n');
      return 0;
    }

    if (!a.dryRun) requireKey(selected.provider, env);
    const prompt = a.prompt ?? (a.file ? readFileSync(a.file, 'utf8') : await readStdin());
    if (!prompt.trim()) throw new CliError(`No prompt given.\n${USAGE}`);
    const build = (i: number) => {
      const t = selected.chain[i];
      return t.provider === 'openai'
        ? buildOpenAiTextRequest(t.model, prompt, a.system, { reasoningEffort: selected.routes[i].reasoningEffort })
        : buildGeminiTextRequest(t.model, prompt, a.system);
    };
    if (a.dryRun) {
      console.log(JSON.stringify({ dryRun: true, provider: selected.provider, model: selected.model, request: build(0), fallbacks: selected.chain.slice(1) }, null, 2));
      return 0;
    }
    const out = await runFallbackChain(selected.chain, (_t, i) => sendTextRequest(build(i), env), (e) => e instanceof RoutingError && e.retryable);
    console.error(`Provider: ${out.provider}; model: ${out.model}`);
    process.stdout.write(out.text.endsWith('\n') ? out.text : out.text + '\n');
    return 0;
  } catch (e) {
    const message = redactSecrets(e instanceof Error ? e.message : String(e), env);
    console.error(e instanceof RoutingError && e.code === 'MISSING_KEY' ? `MISSING_KEY: ${message}` : message);
    return 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
