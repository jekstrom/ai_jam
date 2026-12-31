#!/usr/bin/env node
/**
 * Model routing helper (Gemini only for now).
 *   npm run llm -- --role heavy --prompt "..."
 *   npm run llm -- --role heavy --file prompt.txt [--system "..."]
 *   echo "..." | npm run llm -- --role heavy
 *   npm run llm -- --list-models
 *
 * heavy -> Google Gemini API (key: GEMINI_API_KEY)
 * grunt -> disabled: grunt work is done by the Grok Bot orchestrator.
 * Model IDs come from tools/llm/models.json. Key values are never printed.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export type Role = 'heavy' | 'grunt';

export interface RoleConfig {
  provider: string;
  model?: string;
  enabled?: boolean;
}

const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta';

export class CliError extends Error {}

export function loadConfig(path: string): Record<Role, RoleConfig> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    throw new CliError(`Could not read model config ${path}: ${e instanceof Error ? e.message : String(e)}`);
  }
  const cfg = parsed as Partial<Record<Role, RoleConfig>>;
  if (!cfg.heavy || cfg.heavy.provider !== 'gemini' || typeof cfg.heavy.model !== 'string') {
    throw new CliError(`Model config ${path} needs "heavy": { "provider": "gemini", "model": "..." }`);
  }
  return cfg as Record<Role, RoleConfig>;
}

export function resolveRole(role: Role, cfg: RoleConfig | undefined, env: Record<string, string | undefined>) {
  if (role === 'grunt') {
    throw new CliError('Role "grunt" is disabled: grunt work is done by the Grok Bot orchestrator. Only heavy jobs go to Gemini (--role heavy).');
  }
  if (!cfg || cfg.provider !== 'gemini') throw new CliError('Role "heavy" must use provider "gemini".');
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

function redact(text: string, key: string): string {
  return key ? text.split(key).join('[REDACTED]') : text;
}

interface Args { role?: string; prompt?: string; file?: string; system?: string; config?: string; help?: boolean; listModels?: boolean }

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
    else if (k === '--list-models') a.listModels = true;
    else if (k === '--help' || k === '-h') a.help = true;
    else throw new CliError(`Unknown argument: ${k}`);
  }
  return a;
}

const USAGE = `Usage: npm run llm -- --role heavy (--prompt "text" | --file path | stdin) [--system "text"] [--config path]
       npm run llm -- --list-models`;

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
      if (!env.GEMINI_API_KEY) throw new CliError('Missing API key: set GEMINI_API_KEY in the environment.');
      console.log((await listGeminiModels(env.GEMINI_API_KEY)).join('\n'));
      return 0;
    }
    if (a.role !== 'heavy' && a.role !== 'grunt') throw new CliError(`--role must be "heavy" (or "grunt", which is disabled).\n${USAGE}`);
    const here = dirname(fileURLToPath(import.meta.url));
    const cfg = loadConfig(a.config ? resolve(a.config) : resolve(here, 'models.json'));
    const target = resolveRole(a.role, cfg[a.role], env);
    const prompt = a.prompt ?? (a.file ? readFileSync(a.file, 'utf8') : await readStdin());
    if (!prompt.trim()) throw new CliError(`No prompt given.\n${USAGE}`);
    const out = await callGemini(target.model, target.key, prompt, a.system);
    process.stdout.write(out.endsWith('\n') ? out : out + '\n');
    return 0;
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    return 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
