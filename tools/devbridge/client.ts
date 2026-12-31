/**
 * Node client for the dev bridge. Used by the CLI (`npm run bridge`), the e2e
 * test, and (once Phase A lands) the tool registry adapters.
 *
 *   const bridge = await DevBridgeClient.connect({ url: 'ws://localhost:5173/__devloop/bridge' });
 *   const snap = await bridge.call('state.snapshot', {});
 */
import WebSocket from 'ws';
import { BRIDGE_PATH } from '../../src/devloop/protocol.ts';
import { DevloopError, type ToolError } from '../../src/devloop/errors.ts';
import { DEVLOOP_OPERATIONS, findOperation, type DevloopOperationName } from '../../src/devloop/operations.ts';
import type { z } from 'zod';

type OpByName<N extends DevloopOperationName> = Extract<(typeof DEVLOOP_OPERATIONS)[number], { name: N }>;
export type OpInput<N extends DevloopOperationName> = z.input<OpByName<N>['input']>;
export type OpOutput<N extends DevloopOperationName> = z.output<OpByName<N>['output']>;

export interface ConnectOptions {
  /** Dev server origin or ws URL. Default ws://localhost:5173 */
  url?: string;
  timeoutMs?: number;
}

export function bridgeUrl(base = 'http://localhost:5173'): string {
  const u = new URL(base);
  if (u.protocol === 'http:') u.protocol = 'ws:';
  if (u.protocol === 'https:') u.protocol = 'wss:';
  if (!u.pathname.endsWith(BRIDGE_PATH)) u.pathname = BRIDGE_PATH;
  u.searchParams.set('role', 'client');
  return u.toString();
}

export class BridgeCallError extends Error {
  readonly error: ToolError;
  constructor(error: ToolError) {
    super(`${error.code}: ${error.message}`);
    this.name = 'BridgeCallError';
    this.error = error;
  }
}

export class DevBridgeClient {
  private ws: WebSocket;
  private nextId = 1;
  private timeoutMs: number;
  private waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: unknown) => void; timer: NodeJS.Timeout }>();

  private constructor(ws: WebSocket, timeoutMs: number) {
    this.ws = ws;
    this.timeoutMs = timeoutMs;
    ws.on('message', (raw) => {
      let msg: { type?: string; id?: number; ok?: boolean; output?: unknown; error?: ToolError };
      try { msg = JSON.parse(String(raw)); } catch { return; }
      if (msg.type !== 'response' || typeof msg.id !== 'number') return;
      const w = this.waiting.get(msg.id);
      if (!w) return;
      this.waiting.delete(msg.id);
      clearTimeout(w.timer);
      if (msg.ok) w.resolve(msg.output);
      else w.reject(new BridgeCallError(msg.error ?? { code: 'INTERNAL', message: 'Unknown bridge error' }));
    });
    ws.on('close', () => {
      for (const [, w] of this.waiting) {
        clearTimeout(w.timer);
        w.reject(new BridgeCallError({ code: 'GAME_DISCONNECTED', message: 'Bridge connection closed' }));
      }
      this.waiting.clear();
    });
  }

  static connect(opts: ConnectOptions = {}): Promise<DevBridgeClient> {
    const url = bridgeUrl(opts.url);
    return new Promise((res, rej) => {
      const ws = new WebSocket(url);
      const timer = setTimeout(() => {
        ws.terminate();
        rej(new DevloopError('TIMEOUT', `Could not connect to dev bridge at ${url}`));
      }, opts.timeoutMs ?? 10000);
      ws.once('open', () => {
        clearTimeout(timer);
        res(new DevBridgeClient(ws, opts.timeoutMs ?? 20000));
      });
      ws.once('error', (err) => {
        clearTimeout(timer);
        rej(new DevloopError('NO_GAME_CONNECTED', `Dev bridge not reachable at ${url}: ${err.message}. Is "npm run dev" running?`));
      });
    });
  }

  /** Calls an operation. Input is validated locally against its schema before sending. */
  call<N extends DevloopOperationName>(op: N, input?: OpInput<N>): Promise<OpOutput<N>> {
    const def = findOperation(op);
    if (!def) return Promise.reject(new BridgeCallError({ code: 'UNKNOWN_OPERATION', message: `Unknown operation "${op}"` }));
    const parsed = def.input.safeParse(input ?? {});
    if (!parsed.success) return Promise.reject(new BridgeCallError({ code: 'INVALID_INPUT', message: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '), details: parsed.error.issues }));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        reject(new BridgeCallError({ code: 'TIMEOUT', message: `"${op}" timed out` }));
      }, this.timeoutMs);
      this.waiting.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
      this.ws.send(JSON.stringify({ type: 'request', id, op, input: parsed.data }));
    });
  }

  /** Calls an operation by raw name (CLI). Output is validated against the declared output schema. */
  async callRaw(op: string, input: unknown): Promise<unknown> {
    const out = await this.call(op as DevloopOperationName, input as never);
    const def = findOperation(op);
    if (def) {
      const checked = def.output.safeParse(out);
      if (!checked.success) {
        throw new BridgeCallError({ code: 'INTERNAL', message: `Output of "${op}" does not match its schema`, details: checked.error.issues });
      }
    }
    return out;
  }

  /** Waits until a game page is connected. */
  async waitForGame(timeoutMs = 15000): Promise<void> {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      const s = await this.call('bridge.status');
      if (s.games.length > 0) return;
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new BridgeCallError({ code: 'NO_GAME_CONNECTED', message: 'No game page connected to the dev bridge' });
  }

  close(): void {
    this.ws.close();
  }
}
