/**
 * Game-side dev bridge client (dev builds only). Connects to the Vite dev
 * server's bridge endpoint and executes typed operations against the runtime.
 */
import { BRIDGE_PATH, BRIDGE_PROTOCOL, type GameCall } from '../devloop/protocol.ts';
import { DevloopError, toToolError } from '../devloop/errors.ts';
import { getLogBuffer, installLogCapture } from '../devloop/logs.ts';
import type { Runtime } from '../devloop/runtime.ts';
import { findOperation } from '../../tools/devbridge/operations.ts';

type Handler = (input: unknown) => unknown | Promise<unknown>;

function parseInput<T>(op: string, input: unknown): T {
  const def = findOperation(op);
  if (!def) throw new DevloopError('UNKNOWN_OPERATION', `Unknown operation "${op}"`);
  const parsed = def.input.safeParse(input ?? {});
  if (!parsed.success) throw parsed.error;
  return parsed.data as T;
}

export function connectBridge(runtime: Runtime): () => void {
  installLogCapture();
  const logs = getLogBuffer();
  let socket: WebSocket | null = null;
  let closed = false;
  let retry: ReturnType<typeof setTimeout> | undefined;

  const handlers: Record<string, Handler> = {
    'state.snapshot': (input) => {
      parseInput('state.snapshot', input);
      return runtime.snapshot();
    },
    'tunables.list': (input) => {
      const { group } = parseInput<{ group?: string }>('tunables.list', input);
      const all = runtime.tunables.describe();
      return { tunables: group ? all.filter((t) => t.group === group) : all };
    },
    'tunables.set': (input) => {
      const { values } = parseInput<{ values: Record<string, unknown> }>('tunables.set', input);
      const { changed } = runtime.tunables.setMany(values);
      return { changed, values: runtime.tunables.all() };
    },
    'tunables.reset': (input) => {
      const { keys } = parseInput<{ keys?: string[] }>('tunables.reset', input);
      if (keys) for (const k of keys) runtime.tunables.reset(k);
      else runtime.tunables.resetAll();
      return { values: runtime.tunables.all() };
    },
    'debug.jump': (input) => {
      parseInput('debug.jump', input);
      return runtime.jump(input ?? {}, 'bridge');
    },
    'sim.pause': (input) => { parseInput('sim.pause', input); return runtime.pause(); },
    'sim.resume': (input) => { parseInput('sim.resume', input); return runtime.resume(); },
    'sim.step': (input) => {
      const { count } = parseInput<{ count?: number }>('sim.step', input);
      return runtime.step(count ?? 1);
    },
    'sim.run': (input) => {
      const { ticks } = parseInput<{ ticks: number }>('sim.run', input);
      return runtime.runTicks(ticks);
    },
    'capture.screenshot': async (input) => {
      const req = parseInput<{ path?: string; target?: 'canvas' | 'page' }>('capture.screenshot', input);
      const target = req.target ?? 'canvas';
      let dataUrl: string;
      let width: number;
      let height: number;
      if (target === 'canvas') {
        const canvas = runtime.getCanvas();
        dataUrl = canvas.toDataURL('image/png');
        width = canvas.width;
        height = canvas.height;
      } else {
        throw new DevloopError('INVALID_INPUT', 'target "page" is captured by the dev server, not the game');
      }
      return { dataUrl, width, height, target, path: req.path };
    },
    'logs.recent': (input) => {
      const opts = parseInput<{ limit?: number; level?: 'debug' | 'log' | 'info' | 'warn' | 'error'; sinceSeq?: number }>('logs.recent', input);
      return logs.recent(opts);
    },
  };

  async function handle(call: GameCall): Promise<void> {
    let reply: unknown;
    try {
      const def = findOperation(call.op);
      if (!def) throw new DevloopError('UNKNOWN_OPERATION', `Unknown operation "${call.op}"`);
      const handler = handlers[call.op];
      if (!handler) throw new DevloopError('UNKNOWN_OPERATION', `Operation "${call.op}" is handled by the dev server, not the game`);
      const output = await handler(call.input);
      reply = { type: 'result', id: call.id, ok: true, output };
    } catch (err) {
      reply = { type: 'result', id: call.id, ok: false, error: toToolError(err) };
    }
    socket?.send(JSON.stringify(reply));
  }

  function open(): void {
    if (closed) return;
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}${BRIDGE_PATH}?role=game`);
    socket = ws;
    ws.addEventListener('open', () => {
      ws.send(JSON.stringify({ type: 'hello', protocol: BRIDGE_PROTOCOL, page: location.href }));
    });
    ws.addEventListener('message', (e) => {
      let msg: GameCall;
      try { msg = JSON.parse(String(e.data)) as GameCall; } catch { return; }
      if (msg && msg.type === 'call') void handle(msg);
    });
    ws.addEventListener('close', () => {
      if (socket === ws) socket = null;
      if (!closed) retry = setTimeout(open, 1000);
    });
    ws.addEventListener('error', () => ws.close());
  }

  open();
  return () => {
    closed = true;
    if (retry) clearTimeout(retry);
    socket?.close();
  };
}
