import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { z } from 'zod';

export const AiProviderSchema = z.enum(['gemini', 'openai']);
export type AiProvider = z.infer<typeof AiProviderSchema>;

export const ModelIdSchema = z.string().min(1);
const CrossFallbackSchema = z.strictObject({ provider: AiProviderSchema, model: ModelIdSchema });

export const ProviderRouteFields = {
  provider: AiProviderSchema,
  model: ModelIdSchema,
  enabled: z.boolean().optional(),
  fallbackModels: z.array(ModelIdSchema).default([]),
  /** Gemini art calls did not previously try fallbacks; leave them off unless this is set. */
  enableFallbacks: z.boolean().optional(),
  /** Models from another provider are tried only when listed here explicitly. */
  crossProviderFallbacks: z.array(CrossFallbackSchema).optional(),
};

export const TextRouteSchema = z.strictObject({
  ...ProviderRouteFields,
  reasoningEffort: z.enum(['none', 'low', 'medium', 'high', 'xhigh', 'max']).optional(),
});
export type TextRoute = z.infer<typeof TextRouteSchema>;

const TextProviderConfigSchema = TextRouteSchema.extend({
  small: TextRouteSchema.optional(),
});
export type TextProviderConfig = z.infer<typeof TextProviderConfigSchema>;

export const AlternatesSchema = z.strictObject({
  gemini: TextProviderConfigSchema.optional(),
  openai: TextProviderConfigSchema.optional(),
});

export interface RouteBase {
  provider: AiProvider;
  model: string;
  enabled?: boolean;
  fallbackModels?: string[];
  enableFallbacks?: boolean;
  crossProviderFallbacks?: { provider: AiProvider; model: string }[];
  reasoningEffort?: TextRoute['reasoningEffort'];
}

export interface Target {
  provider: AiProvider;
  model: string;
}

export interface Selection {
  provider?: AiProvider;
  model?: string;
}

export type Env = Record<string, string | undefined>;

export class RoutingError extends Error {
  readonly code: 'INVALID_INPUT' | 'MISSING_KEY' | 'IO_ERROR' | 'VALIDATION_FAILED';
  readonly retryable: boolean;
  constructor(code: RoutingError['code'], message: string, retryable = false) {
    super(message);
    this.code = code;
    this.retryable = retryable;
  }
}

export function providerLabel(provider: AiProvider): string {
  return provider === 'openai' ? 'OpenAI' : 'Gemini';
}

export function keyName(provider: AiProvider): 'OPENAI_API_KEY' | 'GEMINI_API_KEY' {
  return provider === 'openai' ? 'OPENAI_API_KEY' : 'GEMINI_API_KEY';
}

export function requireKey(provider: AiProvider, env: Env = process.env): string {
  const name = keyName(provider);
  const key = env[name];
  if (!key || (provider === 'openai' && key.trim().length === 0)) {
    throw new RoutingError('MISSING_KEY', `Missing API key: set ${name} in the environment for ${provider}.`);
  }
  return provider === 'openai' ? key.trim() : key;
}

export function redactSecrets(text: string, env: Env = process.env, extra: readonly string[] = []): string {
  let out = text;
  const secrets = [...extra, env.OPENAI_API_KEY, env.OPENAI_API_KEY?.trim(), env.GEMINI_API_KEY];
  for (const s of secrets) {
    if (s) out = out.split(s).join('[REDACTED]');
  }
  return out;
}

export function formatIssues(error: z.ZodError): string {
  return error.issues.map((i) => `${i.path.join('.') || '$'}: ${i.message}`).join('; ');
}

type ProviderMap<T> = Partial<Record<AiProvider, T>>;

function modelsOf(route: RouteBase | undefined): string[] {
  if (!route) return [];
  const small = (route as RouteBase & { small?: RouteBase }).small;
  return [route.model, ...(route.fallbackModels ?? []), ...(small ? modelsOf(small) : [])];
}

export function ownerOfModel<T extends RouteBase>(
  model: string,
  primary: T,
  alternates?: ProviderMap<T>,
): AiProvider | undefined {
  const m = model.replace(/^models\//, '');
  if (m.startsWith('gemini-')) return 'gemini';
  if (/^(gpt-|chatgpt-|dall-e)/.test(m)) return 'openai';
  const configs: RouteBase[] = [primary, ...Object.values(alternates ?? {}).filter((c): c is T => c !== undefined)];
  const owners = new Set<AiProvider>();
  for (const c of configs) {
    if (modelsOf(c).includes(model)) owners.add(c.provider);
    for (const cross of c.crossProviderFallbacks ?? []) {
      if (cross.model === model) owners.add(cross.provider);
    }
  }
  if (owners.size === 1) return [...owners][0];
  return undefined;
}

export function validateProviderMap<T extends RouteBase>(
  primary: T,
  alternates: ProviderMap<T> | undefined,
  ctx: z.RefinementCtx,
  primaryPath: string,
): void {
  const entries: { path: string[]; cfg: RouteBase; expected?: AiProvider }[] = [
    { path: [primaryPath], cfg: primary },
  ];
  for (const p of AiProviderSchema.options) {
    const c = alternates?.[p];
    if (c) entries.push({ path: ['alternateProviders', p], cfg: c, expected: p });
  }
  for (const e of entries) {
    if (e.expected && e.cfg.provider !== e.expected) {
      ctx.addIssue({ code: 'custom', path: [...e.path, 'provider'], message: `provider must be "${e.expected}"` });
    }
    if (e.expected && e.cfg.provider === primary.provider) {
      ctx.addIssue({ code: 'custom', path: e.path, message: `provider "${e.cfg.provider}" is already the default in ${primaryPath}` });
    }
    const small = (e.cfg as RouteBase & { small?: RouteBase }).small;
    const routes = [{ path: e.path, cfg: e.cfg }];
    if (small) {
      routes.push({ path: [...e.path, 'small'], cfg: small });
      if (small.provider !== e.cfg.provider) {
        ctx.addIssue({ code: 'custom', path: [...e.path, 'small', 'provider'], message: `small provider must be "${e.cfg.provider}"` });
      }
    }
    for (const r of routes) {
      const owner = ownerOfModel(r.cfg.model, primary, alternates);
      if (owner && owner !== r.cfg.provider) {
        ctx.addIssue({ code: 'custom', path: [...r.path, 'model'], message: `model "${r.cfg.model}" belongs to ${owner}, not ${r.cfg.provider}` });
      }
      (r.cfg.fallbackModels ?? []).forEach((m, i) => {
        const o = ownerOfModel(m, primary, alternates);
        if (o && o !== r.cfg.provider) {
          ctx.addIssue({
            code: 'custom',
            path: [...r.path, 'fallbackModels', i],
            message: `fallback model "${m}" belongs to ${o}; use crossProviderFallbacks to switch providers`,
          });
        }
      });
    }
  }
}

export const LlmModelsConfigSchema = z
  .strictObject({
    _comment: z.string().optional(),
    heavy: TextProviderConfigSchema,
    alternateProviders: AlternatesSchema.optional(),
    grunt: z
      .strictObject({
        provider: z.enum(['orchestrator', 'gemini', 'openai']),
        model: z.string().optional(),
        enabled: z.boolean().optional(),
        note: z.string().optional(),
      })
      .optional(),
  })
  .superRefine((cfg, ctx) => validateProviderMap(cfg.heavy, cfg.alternateProviders, ctx, 'heavy'));

export type LlmModelsConfig = z.infer<typeof LlmModelsConfigSchema>;

export const DEFAULT_LLM_CONFIG_PATH = fileURLToPath(new URL('./models.json', import.meta.url));

export function readLlmConfig(path: string = DEFAULT_LLM_CONFIG_PATH): LlmModelsConfig {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    throw new RoutingError('VALIDATION_FAILED', `Could not read model config ${path}: ${e instanceof Error ? e.message : String(e)}`);
  }
  const result = LlmModelsConfigSchema.safeParse(parsed);
  if (!result.success) {
    throw new RoutingError('VALIDATION_FAILED', `Invalid model config ${path}: ${formatIssues(result.error)}`);
  }
  return result.data;
}

export interface ResolvedRoute extends Target {
  chain: Target[];
  routes: RouteBase[];
}

export function resolveRoute<T extends RouteBase>(
  primary: T,
  alternates: ProviderMap<T> | undefined,
  selection: Selection = {},
  options: { small?: boolean; legacyGeminiFallbacks?: boolean } = {},
): ResolvedRoute {
  const explicitOwner = selection.model !== undefined ? ownerOfModel(selection.model, primary, alternates) : undefined;
  const provider = selection.provider ?? explicitOwner ?? primary.provider;
  if (selection.provider && explicitOwner && explicitOwner !== selection.provider) {
    throw new RoutingError(
      'INVALID_INPUT',
      `model "${selection.model}" belongs to ${explicitOwner}, not ${selection.provider}. Use crossProviderFallbacks in models.json to switch providers.`,
    );
  }
  let base: RouteBase | undefined = provider === primary.provider ? primary : alternates?.[provider];
  if (!base) throw new RoutingError('INVALID_INPUT', `Provider "${provider}" is not configured in models.json.`);
  if (options.small) {
    const small = (base as RouteBase & { small?: RouteBase }).small;
    if (!small) throw new RoutingError('INVALID_INPUT', `Provider "${provider}" has no small model configured.`);
    if (base.enabled === false) throw new RoutingError('INVALID_INPUT', `Provider "${provider}" is disabled in models.json.`);
    base = small;
  }
  if (base.enabled === false) throw new RoutingError('INVALID_INPUT', `Provider "${provider}" is disabled in models.json.`);
  const model = selection.model ?? base.model;
  if (!model || model.startsWith('REPLACE_')) {
    throw new RoutingError('INVALID_INPUT', `No model ID set for provider "${provider}". Edit models.json.`);
  }

  const chain: Target[] = [{ provider, model }];
  const routes: RouteBase[] = [base];
  const add = (target: Target, route: RouteBase) => {
    if (!chain.some((t) => t.provider === target.provider && t.model === target.model)) {
      chain.push(target);
      routes.push(route);
    }
  };
  // An explicitly requested model is used on its own.
  if (selection.model === undefined) {
    const defaultEnabled = !(options.legacyGeminiFallbacks && provider === 'gemini');
    const enabled = base.enableFallbacks ?? (defaultEnabled || (base.crossProviderFallbacks?.length ?? 0) > 0);
    if (enabled) {
      for (const m of base.fallbackModels ?? []) add({ provider, model: m }, base);
      for (const cross of base.crossProviderFallbacks ?? []) {
        const other = cross.provider === primary.provider ? primary : alternates?.[cross.provider];
        if (other?.enabled === false) continue;
        add({ provider: cross.provider, model: cross.model }, other ?? cross);
      }
    }
  }
  return { provider, model, chain, routes };
}

export function resolveTextRoute(
  cfg: LlmModelsConfig,
  selection: Selection & { role?: 'heavy' | 'small' } = {},
): ResolvedRoute {
  let provider = selection.provider;
  // The cheaper model is configured only for providers that define one.
  if (selection.role === 'small' && provider === undefined && selection.model === undefined) {
    if (!cfg.heavy.small) {
      const available = AiProviderSchema.options.find((p) => cfg.alternateProviders?.[p]?.small !== undefined);
      if (available) provider = available;
    }
  }
  return resolveRoute(cfg.heavy, cfg.alternateProviders, { provider, model: selection.model }, {
    small: selection.role === 'small',
    legacyGeminiFallbacks: true,
  });
}

export function isRetryableStatus(status: number): boolean {
  return status === 404 || status === 408 || status === 429 || status >= 500;
}

export async function runFallbackChain<R>(
  chain: readonly Target[],
  attempt: (target: Target, index: number) => Promise<R>,
  retryable: (err: unknown) => boolean,
): Promise<R> {
  let last: unknown = new RoutingError('INVALID_INPUT', 'No model to call.');
  for (let i = 0; i < chain.length; i++) {
    try {
      return await attempt(chain[i], i);
    } catch (err) {
      last = err;
      if (!retryable(err) || i === chain.length - 1) throw err;
    }
  }
  throw last;
}

export const RequestPreviewSchema = z.strictObject({
  provider: AiProviderSchema,
  model: ModelIdSchema,
  method: z.literal('POST'),
  url: z.string(),
  headers: z.record(z.string(), z.string()),
  body: z.record(z.string(), z.unknown()),
});
export type RequestPreview = z.infer<typeof RequestPreviewSchema>;
export const TargetSchema = z.strictObject({ provider: AiProviderSchema, model: ModelIdSchema });

export const OPENAI_BASE = 'https://api.openai.com/v1';

export function buildOpenAiTextRequest(
  model: string,
  prompt: string,
  system?: string,
  options: { structured?: boolean; reasoningEffort?: TextRoute['reasoningEffort'] } = {},
): RequestPreview {
  const body: Record<string, unknown> = {
    model,
    input: [{ role: 'user', content: [{ type: 'input_text', text: prompt }] }],
    store: false,
  };
  if (options.structured) {
    body.instructions =
      (system ? system + '\n\n' : '') +
      'Reply with a JSON object of the form {"entries": [...]} whose entries array contains the content entries.';
    body.text = { format: { type: 'json_object' } };
  } else if (system) {
    body.instructions = system;
  }
  if (options.reasoningEffort) body.reasoning = { effort: options.reasoningEffort };
  return {
    provider: 'openai',
    model,
    method: 'POST',
    url: `${OPENAI_BASE}/responses`,
    headers: { 'Content-Type': 'application/json' },
    body,
  };
}

export function buildGeminiTextRequest(
  model: string,
  prompt: string,
  system?: string,
  generationConfig?: Record<string, unknown>,
): RequestPreview {
  const body: Record<string, unknown> = { contents: [{ role: 'user', parts: [{ text: prompt }] }] };
  if (generationConfig) {
    body.generationConfig = generationConfig;
  }
  if (system) body.systemInstruction = { parts: [{ text: system }] };
  return {
    provider: 'gemini',
    model,
    method: 'POST',
    url: `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
    headers: { 'Content-Type': 'application/json' },
    body,
  };
}

const OpenAiResponseSchema = z.object({
  model: z.string().min(1).optional(),
  status: z.string().optional(),
  incomplete_details: z.object({ reason: z.string().optional() }).nullable().optional(),
  output: z.array(
    z.object({
      type: z.string(),
      content: z
        .array(z.object({ type: z.string(), text: z.string().optional(), refusal: z.string().optional() }))
        .optional(),
    }),
  ),
});

export async function sendRequest(
  req: RequestPreview,
  env: Env = process.env,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<{ text: string; status: number; ok: boolean }> {
  const key = requireKey(req.provider, env);
  const headers: Record<string, string> = { ...req.headers };
  if (req.provider === 'openai') headers.Authorization = `Bearer ${key}`;
  else headers['x-goog-api-key'] = key;
  try {
    const res = await fetchImpl(req.url, { method: req.method, headers, body: JSON.stringify(req.body) });
    const text = await res.text();
    return { text, status: res.status, ok: res.ok };
  } catch (err) {
    throw new RoutingError(
      'IO_ERROR',
      `${providerLabel(req.provider)} request failed: ${redactSecrets(err instanceof Error ? err.message : String(err), env, [key])}`,
      true,
    );
  }
}

export async function sendTextRequest(
  req: RequestPreview,
  env: Env = process.env,
): Promise<{ text: string; model: string; provider: AiProvider }> {
  const res = await sendRequest(req, env);
  const label = providerLabel(req.provider);
  if (!res.ok) {
    throw new RoutingError(
      'IO_ERROR',
      `${label} API error ${res.status}: ${redactSecrets(res.text, env).slice(0, 500)}`,
      isRetryableStatus(res.status),
    );
  }
  let raw: unknown;
  try {
    raw = JSON.parse(res.text);
  } catch {
    throw new RoutingError('IO_ERROR', `${label} returned a response that is not JSON.`);
  }
  if (req.provider === 'openai') {
    const parsed = OpenAiResponseSchema.safeParse(raw);
    if (!parsed.success) throw new RoutingError('IO_ERROR', 'OpenAI returned an unexpected response.');
    const parts = parsed.data.output.flatMap((o) => (o.type === 'message' ? (o.content ?? []) : []));
    const refusal = parts.find((p) => p.type === 'refusal');
    if (refusal) throw new RoutingError('IO_ERROR', `OpenAI refused the request: ${redactSecrets(refusal.refusal ?? '', env).slice(0, 300)}`);
    if (parsed.data.status && parsed.data.status !== 'completed') {
      throw new RoutingError('IO_ERROR', `OpenAI response status is ${parsed.data.status}${parsed.data.incomplete_details?.reason ? ` (${parsed.data.incomplete_details.reason})` : ''}.`);
    }
    const text = redactSecrets(parts.filter((p) => p.type === 'output_text').map((p) => p.text ?? '').join(''), env);
    if (!text) throw new RoutingError('IO_ERROR', 'OpenAI returned no text.', true);
    return { text, model: parsed.data.model ?? req.model, provider: 'openai' };
  }
  const gemini = z
    .object({
      candidates: z
        .array(z.object({ content: z.object({ parts: z.array(z.object({ text: z.string().optional() })).optional() }).optional() }))
        .optional(),
    })
    .safeParse(raw);
  if (!gemini.success) throw new RoutingError('IO_ERROR', 'Gemini returned an unexpected response.');
  return {
    text: (gemini.data.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? '').join(''),
    model: req.model,
    provider: 'gemini',
  };
}
