import { createHash } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, resolveRole } from '../llm/cli.ts';

/**
 * Structured-output Gemini call for content drafting. Reuses the model routing in tools/llm
 * (role "heavy", GEMINI_API_KEY). The key is sent only as a request header and never logged.
 */

export interface StructuredRequest {
  prompt: string;
  system?: string;
  jsonSchema: Record<string, unknown>;
  seed?: number;
}

export interface StructuredResponse {
  text: string;
  model: string;
}

export type StructuredGenerator = (req: StructuredRequest) => Promise<StructuredResponse>;

export class GeminiError extends Error {
  readonly kind: 'config' | 'api' | 'network';
  constructor(kind: 'config' | 'api' | 'network', message: string) {
    super(message);
    this.kind = kind;
  }
}

const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta';

/** Keys Gemini's responseSchema (OpenAPI subset) does not accept. */
const UNSUPPORTED_KEYS = new Set([
  '$schema',
  '$id',
  'additionalProperties',
  'propertyNames',
  'pattern',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'default',
  'examples',
]);

export function toGeminiSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(toGeminiSchema);
  if (schema === null || typeof schema !== 'object') return schema;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(schema as Record<string, unknown>)) {
    if (UNSUPPORTED_KEYS.has(k)) continue;
    if (k === 'const') {
      // Gemini enums must be strings; numeric consts (e.g. schemaVersion) rely on type + local validation.
      if (typeof v === 'string') out.enum = [v];
      continue;
    }
    if (k === 'enum' && Array.isArray(v)) {
      const strings = v.filter((x) => typeof x === 'string');
      if (strings.length > 0) out.enum = strings;
      continue;
    }
    if (k === 'oneOf') {
      out.anyOf = toGeminiSchema(v);
      continue;
    }
    out[k] = toGeminiSchema(v);
  }
  return out;
}

export function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

export const geminiStructuredGenerator: StructuredGenerator = async (req) => {
  const here = dirname(fileURLToPath(import.meta.url));
  let target: { key: string; model: string };
  try {
    const cfg = loadConfig(resolve(here, '../llm/models.json'));
    target = resolveRole('heavy', cfg.heavy, process.env);
  } catch (err) {
    throw new GeminiError('config', err instanceof Error ? err.message : String(err));
  }
  const body: Record<string, unknown> = {
    contents: [{ role: 'user', parts: [{ text: req.prompt }] }],
    generationConfig: {
      responseMimeType: 'application/json',
      responseSchema: toGeminiSchema(req.jsonSchema),
      ...(req.seed !== undefined ? { seed: req.seed } : {}),
    },
  };
  if (req.system) body.systemInstruction = { parts: [{ text: req.system }] };

  let res: Response;
  try {
    res = await fetch(`${GEMINI_BASE}/models/${encodeURIComponent(target.model)}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': target.key },
      body: JSON.stringify(body),
    });
  } catch (err) {
    throw new GeminiError('network', `Gemini request failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  const text = await res.text();
  if (!res.ok) {
    throw new GeminiError('api', `Gemini API error ${res.status}: ${text.split(target.key).join('[REDACTED]').slice(0, 500)}`);
  }
  const json = JSON.parse(text) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
  return {
    text: (json.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? '').join(''),
    model: target.model,
  };
};
