import { readFileSync } from 'node:fs';
import { extname } from 'node:path';
import { z } from 'zod';
import { isPngBuffer } from './png.ts';
import { ToolExecutionError } from '../core/types.ts';
import { isRetryableStatus, redactSecrets, type AiProvider, type RequestPreview } from '../llm/routing.ts';

export interface ReferenceImageInput {
  path: string;
  mimeType: string;
  base64: string;
}

export interface ImageGenerateRequest {
  model: string;
  /** HTTP request built for OpenAI. Gemini builds its own request as before. */
  openaiRequest?: RequestPreview;
  prompt: string;
  seed: number;
  referenceImages: readonly ReferenceImageInput[];
}

export interface ImageGenerateResponse {
  model: string;
  driverModel?: string;
  imageModel?: string;
  mimeType: string;
  bytes: Uint8Array;
  textNote?: string;
}

export interface ImageGenerationProvider {
  readonly providerName: string;
  generate(req: ImageGenerateRequest): Promise<ImageGenerateResponse>;
}

export interface AudioGenerateRequest {
  kind: 'sfx' | 'music';
  prompt: string;
  durationSeconds?: number;
  promptInfluence?: number;
  outputFormat: string;
  baseUrl: string;
  sfxEndpoint: string;
  musicEndpoint: string;
}

export interface AudioGenerateResponse {
  provider: string;
  endpoint: string;
  mimeType: string;
  bytes: Uint8Array;
}

export interface AudioGenerationProvider {
  readonly providerName: string;
  generate(req: AudioGenerateRequest): Promise<AudioGenerateResponse>;
}

export type FetchLike = typeof fetch;

let customImageProvider: ImageGenerationProvider | null = null;
let customAudioProvider: AudioGenerationProvider | null = null;
let customFetch: FetchLike | null = null;

/** Test hooks to inject mock providers or fetch without hitting the network. */
export function setImageProviderOverride(provider: ImageGenerationProvider | null): void {
  customImageProvider = provider;
}

export function setAudioProviderOverride(provider: AudioGenerationProvider | null): void {
  customAudioProvider = provider;
}

export function setAssetFetchOverride(fetchImpl: FetchLike | null): void {
  customFetch = fetchImpl;
}

function getFetch(): FetchLike {
  return customFetch ?? globalThis.fetch;
}

export function mimeTypeFromPath(filePath: string): string {
  const ext = extname(filePath).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  return 'application/octet-stream';
}

export function loadReferenceImage(absPath: string, relPath: string): ReferenceImageInput {
  const bytes = readFileSync(absPath);
  return {
    path: relPath,
    mimeType: mimeTypeFromPath(absPath),
    base64: bytes.toString('base64'),
  };
}

export class GeminiImageProvider implements ImageGenerationProvider {
  readonly providerName = 'gemini';
  private readonly apiKey: string;
  private readonly fetchImpl: FetchLike;

  constructor(apiKey: string, fetchImpl?: FetchLike) {
    this.apiKey = apiKey;
    this.fetchImpl = fetchImpl ?? getFetch();
  }

  async generate(req: ImageGenerateRequest): Promise<ImageGenerateResponse> {
    const modelName = req.model.replace(/^models\//, '');
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelName)}:generateContent?key=${encodeURIComponent(this.apiKey)}`;

    const parts: Array<Record<string, unknown>> = [];
    for (const ref of req.referenceImages) {
      parts.push({
        inlineData: {
          mimeType: ref.mimeType,
          data: ref.base64,
        },
      });
    }
    parts.push({ text: req.prompt });

    const body = {
      contents: [{ role: 'user', parts }],
      generationConfig: {
        responseModalities: ['IMAGE', 'TEXT'],
        seed: req.seed,
      },
    };

    const resp = await this.fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });

    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      throw new ToolExecutionError(
        'IO_ERROR',
        `Gemini image generation failed (HTTP ${resp.status}) for model "${modelName}"`,
        {
          details: {
            status: resp.status,
            model: modelName,
            responseSnippet: redactSecrets(errText, process.env, [this.apiKey]).slice(0, 400),
          },
        },
      );
    }

    const json = (await resp.json()) as {
      candidates?: Array<{
        content?: {
          parts?: Array<{
            text?: string;
            inlineData?: { mimeType?: string; data?: string };
            inline_data?: { mime_type?: string; data?: string };
          }>;
        };
      }>;
    };

    const responseParts = json.candidates?.[0]?.content?.parts ?? [];
    let imageData: { mimeType: string; base64: string } | null = null;
    const textNotes: string[] = [];

    for (const part of responseParts) {
      if (part.text) textNotes.push(part.text);
      const inline = part.inlineData ?? (part.inline_data ? { mimeType: part.inline_data.mime_type, data: part.inline_data.data } : undefined);
      if (!imageData && inline?.data) {
        imageData = {
          mimeType: inline.mimeType ?? 'image/png',
          base64: inline.data,
        };
      }
    }

    if (!imageData) {
      throw new ToolExecutionError(
        'IO_ERROR',
        `Gemini model "${modelName}" returned no image data in response`,
        { details: { model: modelName, textNote: textNotes.join(' ').slice(0, 300) } },
      );
    }

    return {
      model: modelName,
      mimeType: imageData.mimeType,
      bytes: new Uint8Array(Buffer.from(imageData.base64, 'base64')),
      ...(textNotes.length > 0 ? { textNote: textNotes.join(' ').trim() } : {}),
    };
  }
}

export async function discoverGeminiImageModels(
  apiKey: string,
  fetchImpl?: FetchLike,
): Promise<string[]> {
  const f = fetchImpl ?? getFetch();
  const url = `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}&pageSize=100`;
  const resp = await f(url);
  if (!resp.ok) {
    throw new ToolExecutionError('IO_ERROR', `Failed to list Gemini models (HTTP ${resp.status})`);
  }
  const data = (await resp.json()) as {
    models?: Array<{ name?: string; supportedGenerationMethods?: string[] }>;
  };
  return (data.models ?? [])
    .filter(
      (m) =>
        typeof m.name === 'string' &&
        /image|imagen/i.test(m.name) &&
        (m.supportedGenerationMethods ?? []).includes('generateContent'),
    )
    .map((m) => (m.name as string).replace(/^models\//, ''));
}

export class OpenAiImageProvider implements ImageGenerationProvider {
  readonly providerName = 'openai';
  private readonly apiKey: string;
  private readonly fetchImpl: FetchLike;

  constructor(apiKey: string, fetchImpl?: FetchLike) {
    this.apiKey = apiKey;
    this.fetchImpl = fetchImpl ?? getFetch();
  }

  async generate(req: ImageGenerateRequest): Promise<ImageGenerateResponse> {
    const request = req.openaiRequest;
    if (!request) throw new ToolExecutionError('INVALID_INPUT', 'OpenAI image request was not built.');
    let resp: Response;
    let text: string;
    try {
      resp = await this.fetchImpl(request.url, {
        method: request.method,
        headers: { ...request.headers, Authorization: `Bearer ${this.apiKey}` },
        body: JSON.stringify(request.body),
      });
      text = await resp.text();
    } catch (err) {
      throw new ToolExecutionError(
        'IO_ERROR',
        `OpenAI image request failed for model "${req.model}": ${redactSecrets(err instanceof Error ? err.message : String(err), process.env, [this.apiKey])}`,
        { details: { model: req.model, retryable: true } },
      );
    }
    if (!resp.ok) {
      const safe = redactSecrets(text, process.env, [this.apiKey]);
      let moderation = false;
      try {
        const errJson = z.object({ error: z.object({ code: z.string().nullable().optional() }) }).safeParse(JSON.parse(text));
        moderation = errJson.success && errJson.data.error.code === 'moderation_blocked';
      } catch {
        // The error body may be plain text.
      }
      throw new ToolExecutionError('IO_ERROR', `OpenAI image generation failed (HTTP ${resp.status}) for model "${req.model}"`, {
        details: {
          status: resp.status,
          model: req.model,
          responseSnippet: safe.slice(0, 400),
          retryable: !moderation && isRetryableStatus(resp.status),
        },
      });
    }
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      throw new ToolExecutionError('IO_ERROR', `OpenAI model "${req.model}" returned a response that is not JSON.`);
    }
    if (request.url.endsWith('/responses')) {
      const respParsed = z.object({
        model: z.string().min(1).optional(),
        status: z.string().optional(),
        error: z.object({ code: z.string().nullable().optional(), message: z.string().optional() }).nullable().optional(),
        output: z.array(z.object({
          type: z.string(),
          status: z.string().optional(),
          result: z.string().min(1).optional(),
          revised_prompt: z.string().optional(),
          content: z.array(z.object({
            type: z.string(),
            text: z.string().optional(),
            refusal: z.string().optional(),
          })).optional(),
        })).optional(),
      }).safeParse(raw);
      const outputs = respParsed.success ? (respParsed.data.output ?? []) : [];
      const imageCalls = outputs.filter((o) => o.type === 'image_generation_call' && typeof o.result === 'string');
      const lastCall = imageCalls[imageCalls.length - 1];
      const refusals = outputs
        .flatMap((o) => o.content ?? [])
        .map((c) => c.refusal)
        .filter((r): r is string => typeof r === 'string' && r.trim().length > 0);
      if (refusals.length > 0) {
        const safeRefusal = redactSecrets(refusals.join(' '), process.env, [this.apiKey]);
        throw new ToolExecutionError('IO_ERROR', `OpenAI model "${req.model}" refused image generation: ${safeRefusal.slice(0, 300)}`, {
          details: { model: req.model, refusal: safeRefusal.slice(0, 400), retryable: false },
        });
      }
      if (!lastCall?.result) {
        const textNotes = outputs
          .flatMap((o) => o.content ?? [])
          .map((c) => c.text)
          .filter((t): t is string => typeof t === 'string' && t.trim().length > 0);
        throw new ToolExecutionError('IO_ERROR', `OpenAI Responses model "${req.model}" returned no image_generation_call result`, {
          details: {
            model: req.model,
            textNote: redactSecrets(textNotes.join(' '), process.env, [this.apiKey]).slice(0, 300),
            retryable: true,
          },
        });
      }
      const bytes = new Uint8Array(Buffer.from(lastCall.result, 'base64'));
      if (!isPngBuffer(bytes)) {
        throw new ToolExecutionError('IO_ERROR', `OpenAI Responses model "${req.model}" did not return a PNG image.`, {
          details: { model: req.model, retryable: true },
        });
      }
      const driverModel = (respParsed.success && respParsed.data.model) ? respParsed.data.model : req.model;
      const toolsArr = Array.isArray(request.body.tools) ? request.body.tools : [];
      const imgTool = toolsArr.find((t): t is Record<string, unknown> => !!t && typeof t === 'object' && (t as Record<string, unknown>).type === 'image_generation');
      const imageModel = typeof imgTool?.model === 'string' ? imgTool.model : undefined;
      return {
        model: driverModel,
        driverModel,
        ...(imageModel ? { imageModel } : {}),
        mimeType: 'image/png',
        bytes,
        ...(lastCall.revised_prompt ? { textNote: redactSecrets(lastCall.revised_prompt, process.env, [this.apiKey]) } : {}),
      };
    }
    const parsed = z.object({
      model: z.string().min(1).optional(),
      data: z.array(z.object({ b64_json: z.string().min(1).optional(), revised_prompt: z.string().optional() })).optional(),
    }).safeParse(raw);
    const image = parsed.success ? parsed.data.data?.[0] : undefined;
    if (!image?.b64_json) {
      throw new ToolExecutionError('IO_ERROR', `OpenAI model "${req.model}" returned no image data in response`, {
        details: { model: req.model, retryable: true },
      });
    }
    const bytes = new Uint8Array(Buffer.from(image.b64_json, 'base64'));
    if (!isPngBuffer(bytes)) {
      throw new ToolExecutionError('IO_ERROR', `OpenAI model "${req.model}" did not return a PNG image.`, {
        details: { model: req.model, retryable: true },
      });
    }
    return {
      model: parsed.success && parsed.data.model ? parsed.data.model : req.model,
      mimeType: 'image/png',
      bytes,
      ...(image.revised_prompt ? { textNote: redactSecrets(image.revised_prompt, process.env, [this.apiKey]) } : {}),
    };
  }
}

export function getImageProvider(provider: AiProvider = 'gemini'): ImageGenerationProvider {
  if (customImageProvider) return customImageProvider;
  if (provider === 'openai') {
    const key = process.env.OPENAI_API_KEY;
    if (!key || key.trim().length === 0) {
      throw new ToolExecutionError(
        'MISSING_KEY',
        'OPENAI_API_KEY environment variable is not set. Set OPENAI_API_KEY to generate art via OpenAI.',
      );
    }
    return new OpenAiImageProvider(key.trim());
  }
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey.trim().length === 0) {
    throw new ToolExecutionError(
      'MISSING_KEY',
      'GEMINI_API_KEY environment variable is not set. Set GEMINI_API_KEY to generate art via Gemini.',
    );
  }
  return new GeminiImageProvider(apiKey.trim());
}

export class ElevenLabsAudioProvider implements AudioGenerationProvider {
  readonly providerName = 'elevenlabs';
  private readonly apiKey: string;
  private readonly fetchImpl: FetchLike;

  constructor(apiKey: string, fetchImpl?: FetchLike) {
    this.apiKey = apiKey;
    this.fetchImpl = fetchImpl ?? getFetch();
  }

  async generate(req: AudioGenerateRequest): Promise<AudioGenerateResponse> {
    const endpoint = req.kind === 'sfx' ? req.sfxEndpoint : req.musicEndpoint;
    const baseUrl = req.baseUrl.replace(/\/$/, '');
    const qs = req.outputFormat ? `?output_format=${encodeURIComponent(req.outputFormat)}` : '';
    const url = `${baseUrl}${endpoint}${qs}`;

    const payload: Record<string, unknown> =
      req.kind === 'sfx'
        ? {
            text: req.prompt,
            ...(req.durationSeconds !== undefined ? { duration_seconds: req.durationSeconds } : {}),
            ...(req.promptInfluence !== undefined ? { prompt_influence: req.promptInfluence } : {}),
          }
        : {
            prompt: req.prompt,
            ...(req.durationSeconds !== undefined
              ? { music_length_ms: Math.round(req.durationSeconds * 1000) }
              : {}),
          };

    const resp = await this.fetchImpl(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'xi-api-key': this.apiKey,
      },
      body: JSON.stringify(payload),
    });

    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      throw new ToolExecutionError(
        'IO_ERROR',
        `ElevenLabs ${req.kind} generation failed (HTTP ${resp.status})`,
        {
          details: {
            status: resp.status,
            endpoint,
            responseSnippet: errText.slice(0, 400),
          },
        },
      );
    }

    const mimeType = resp.headers.get('content-type') ?? 'audio/mpeg';
    const arrBuf = await resp.arrayBuffer();
    return {
      provider: this.providerName,
      endpoint,
      mimeType,
      bytes: new Uint8Array(arrBuf),
    };
  }
}

export function getAudioProvider(): AudioGenerationProvider {
  if (customAudioProvider) return customAudioProvider;
  const apiKey = process.env.ELEVENLABS_API_KEY;
  if (!apiKey || apiKey.trim().length === 0) {
    throw new ToolExecutionError(
      'MISSING_KEY',
      'ELEVENLABS_API_KEY environment variable is not set. Set ELEVENLABS_API_KEY to generate audio via ElevenLabs.',
    );
  }
  return new ElevenLabsAudioProvider(apiKey.trim());
}
