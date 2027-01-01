/**
 * Small client for the Tripo v3 API (https://openapi.tripo3d.ai/v3).
 *
 * The key is read from TRIPO_API_KEY at call time and only sent in the Authorization header.
 * It is never logged, returned or written to disk. Tests replace the network with
 * setTripoFetchOverride / setTripoClientOverride, so no test reaches Tripo.
 */
import { ToolExecutionError } from '../core/types.ts';

export const TRIPO_BASE_URL = 'https://openapi.tripo3d.ai/v3';
export const TRIPO_KEY_ENV = 'TRIPO_API_KEY';

export type FetchLike = typeof fetch;

export interface TripoTaskData {
  task_id: string;
  type?: string;
  status: string;
  progress?: number;
  output?: {
    model_url?: string;
    pbr_model_url?: string;
    base_model_url?: string;
    rendered_image_url?: string;
    [key: string]: unknown;
  };
  error_code?: number;
  error_message?: string;
  credits_consumed?: number;
  files_expired?: boolean;
  files_expire_at?: string;
  created_at?: string;
  completed_at?: string;
  [key: string]: unknown;
}

export interface TripoBalanceData {
  balance: number;
  frozen: number;
  currency?: string;
  balance_amount?: string;
  frozen_amount?: string;
}

export interface TripoClient {
  createTask(endpoint: string, body: Record<string, unknown>): Promise<{ task_id: string }>;
  uploadFile(bytes: Uint8Array, fileName: string, mimeType: string): Promise<{ file_token: string }>;
  getTask(taskId: string): Promise<TripoTaskData>;
  getBalance(): Promise<TripoBalanceData>;
  download(url: string): Promise<Uint8Array>;
}

let fetchOverride: FetchLike | null = null;
let clientOverride: TripoClient | null = null;

/** Test hook: replace global fetch for the Tripo client. */
export function setTripoFetchOverride(f: FetchLike | null): void {
  fetchOverride = f;
}

/** Test hook: replace the whole Tripo client (used by the registry fuzzer). */
export function setTripoClientOverride(c: TripoClient | null): void {
  clientOverride = c;
}

export function readTripoKey(env: NodeJS.ProcessEnv = process.env): string {
  const key = env[TRIPO_KEY_ENV];
  if (!key || key.trim().length === 0) {
    throw new ToolExecutionError(
      'MISSING_KEY',
      `${TRIPO_KEY_ENV} environment variable is not set. Set ${TRIPO_KEY_ENV} to call the Tripo API.`,
    );
  }
  return key.trim();
}

interface TripoEnvelope {
  code?: number;
  message?: string;
  suggestion?: string;
  data?: unknown;
}

function describeApiError(status: number, env: TripoEnvelope | null, what: string): ToolExecutionError {
  const code = env?.code;
  const message = env?.message ?? '';
  const suggestion = env?.suggestion ? ` (${env.suggestion})` : '';
  const tripo = code !== undefined ? { tripoCode: code } : {};
  if (status === 401 || status === 403 || code === 2 || code === 1002) {
    return new ToolExecutionError('MISSING_KEY', `Tripo rejected the API key while trying to ${what} (HTTP ${status}). Check ${TRIPO_KEY_ENV}.`, {
      details: { status, ...tripo },
    });
  }
  if (status === 404 || code === 2001) {
    return new ToolExecutionError('NOT_FOUND', `Tripo could not find the task while trying to ${what}${message ? `: ${message}` : ''}`, {
      details: { status, ...tripo },
    });
  }
  if (status === 400 || (code === 1004 && status < 500 && status !== 429)) {
    return new ToolExecutionError('VALIDATION_FAILED', `Tripo rejected the request to ${what}${message ? `: ${message}` : ''}${suggestion}`, {
      details: { status, ...tripo },
    });
  }
  return new ToolExecutionError('IO_ERROR', `Tripo request to ${what} failed (HTTP ${status})${message ? `: ${message}` : ''}${suggestion}`, {
    details: { status, ...tripo },
  });
}

export class HttpTripoClient implements TripoClient {
  private readonly apiKey: string;
  private readonly fetchImpl: FetchLike;
  private readonly baseUrl: string;

  constructor(apiKey: string, fetchImpl?: FetchLike, baseUrl: string = TRIPO_BASE_URL) {
    this.apiKey = apiKey;
    this.fetchImpl = fetchImpl ?? fetchOverride ?? globalThis.fetch;
    this.baseUrl = baseUrl;
  }

  private async requestJson(method: 'GET' | 'POST', path: string, what: string, body?: unknown): Promise<unknown> {
    let resp: Response;
    try {
      resp = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${this.apiKey}`,
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
    } catch (err) {
      throw new ToolExecutionError('IO_ERROR', `Network error while trying to ${what}: ${err instanceof Error ? err.message : String(err)}`);
    }
    const text = await resp.text().catch(() => '');
    let env: TripoEnvelope | null = null;
    try {
      env = JSON.parse(text) as TripoEnvelope;
    } catch {
      env = null;
    }
    if (!resp.ok || (env && typeof env.code === 'number' && env.code !== 0)) {
      throw describeApiError(resp.status, env, what);
    }
    if (!env || env.data === undefined) {
      throw new ToolExecutionError('IO_ERROR', `Tripo returned an unreadable response while trying to ${what}`);
    }
    return env.data;
  }

  async createTask(endpoint: string, body: Record<string, unknown>): Promise<{ task_id: string }> {
    const data = (await this.requestJson('POST', endpoint, 'create a generation task', body)) as { task_id?: unknown };
    if (typeof data.task_id !== 'string' || data.task_id.length === 0) {
      throw new ToolExecutionError('IO_ERROR', 'Tripo did not return a task_id for the new task');
    }
    return { task_id: data.task_id };
  }

  async uploadFile(bytes: Uint8Array, fileName: string, mimeType: string): Promise<{ file_token: string }> {
    const form = new FormData();
    form.append('file', new Blob([bytes.slice().buffer as ArrayBuffer], { type: mimeType }), fileName);
    let resp: Response;
    try {
      resp = await this.fetchImpl(`${this.baseUrl}/files`, {
        method: 'POST',
        headers: { authorization: `Bearer ${this.apiKey}` },
        body: form,
      });
    } catch (err) {
      throw new ToolExecutionError('IO_ERROR', `Network error while uploading ${fileName} to Tripo: ${err instanceof Error ? err.message : String(err)}`);
    }
    const text = await resp.text().catch(() => '');
    let env: TripoEnvelope | null = null;
    try {
      env = JSON.parse(text) as TripoEnvelope;
    } catch {
      env = null;
    }
    if (!resp.ok || (env && typeof env.code === 'number' && env.code !== 0)) {
      throw describeApiError(resp.status, env, `upload ${fileName}`);
    }
    const token = (env?.data as { file_token?: unknown } | undefined)?.file_token;
    if (typeof token !== 'string' || token.length === 0) {
      throw new ToolExecutionError('IO_ERROR', `Tripo did not return a file_token for ${fileName}`);
    }
    return { file_token: token };
  }

  async getTask(taskId: string): Promise<TripoTaskData> {
    const data = (await this.requestJson('GET', `/tasks/${encodeURIComponent(taskId)}`, 'read the task status')) as TripoTaskData;
    if (typeof data !== 'object' || data === null || typeof data.status !== 'string') {
      throw new ToolExecutionError('IO_ERROR', 'Tripo task response has no status field');
    }
    return { ...data, task_id: typeof data.task_id === 'string' ? data.task_id : taskId };
  }

  async getBalance(): Promise<TripoBalanceData> {
    const data = (await this.requestJson('GET', '/account/balance', 'read the account balance')) as TripoBalanceData;
    if (typeof data?.balance !== 'number') {
      throw new ToolExecutionError('IO_ERROR', 'Tripo balance response has no balance field');
    }
    return data;
  }

  async download(url: string): Promise<Uint8Array> {
    let resp: Response;
    try {
      // Signed output URLs carry their own signature; the API key is not sent to the CDN.
      resp = await this.fetchImpl(url, { method: 'GET' });
    } catch (err) {
      throw new ToolExecutionError('IO_ERROR', `Network error while downloading the model: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (!resp.ok) {
      throw new ToolExecutionError('IO_ERROR', `Downloading the model failed (HTTP ${resp.status}). Signed URLs expire, so query the task again for a fresh URL.`, {
        details: { status: resp.status },
      });
    }
    return new Uint8Array(await resp.arrayBuffer());
  }
}

/** Returns the override client, or an HTTP client. Throws MISSING_KEY when the key is unset. */
export function getTripoClient(): TripoClient {
  if (clientOverride) return clientOverride;
  return new HttpTripoClient(readTripoKey());
}
