/**
 * Vite dev-server plugin: dev bridge + tunables write-back. Dev server only
 * (`apply: 'serve'`), so none of it reaches a release build.
 *
 * - WebSocket ${BRIDGE_PATH}: relays typed operations between automation
 *   clients (Node) and the most recently connected game page.
 * - POST /__devloop/tunables: validates and atomically writes data/tunables.json.
 * - GET  /__devloop/ops: JSON list of operations with schemas.
 */
import { mkdirSync, renameSync, writeFileSync, existsSync, readFileSync, watch } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import type { Plugin, ViteDevServer } from 'vite';
import { WebSocketServer, WebSocket, type RawData } from 'ws';
import { z } from 'zod';
import { BRIDGE_PATH, BRIDGE_PROTOCOL, ClientRequestSchema, GameMessageSchema } from '../../src/devloop/protocol.ts';
import { DevloopError, toToolError, type ToolError } from '../../src/devloop/errors.ts';
import { TunablesRegistry, serializeTunablesFile, type TunableValue } from '../../src/tuning/registry.ts';
import { TUNABLE_DEFS } from '../../src/tuning/defs.ts';
import { describeOperations, findOperation } from '../../src/devloop/operations.ts';

export const TUNABLES_PATH = '/__devloop/tunables';
export const OPS_PATH = '/__devloop/ops';
export const TUNABLES_FILE = 'data/tunables.json';

// Content last written by the dev server, to distinguish write-backs from manual edits.
const devWrites = new Map<string, string>();

interface GameConn {
  id: string;
  ws: WebSocket;
  page: string | null;
  connectedAt: string;
}

interface Pending {
  client: WebSocket;
  clientId: string | number;
  timer: NodeJS.Timeout;
}

const CALL_TIMEOUT_MS = 15000;

function send(ws: WebSocket, msg: unknown): void {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
}

function readBody(req: IncomingMessage, limit = 1_000_000): Promise<string> {
  return new Promise((res, rej) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > limit) rej(new DevloopError('INVALID_INPUT', 'Request body too large'));
      else chunks.push(c);
    });
    req.on('end', () => res(Buffer.concat(chunks).toString('utf8')));
    req.on('error', rej);
  });
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(body));
}

/** Resolves a relative output path and refuses anything outside root or not ending in suffix. */
export function safeOutputPath(root: string, requested: string, suffix: string): string {
  if (isAbsolute(requested)) throw new DevloopError('INVALID_PATH', 'Path must be relative to the project root', { path: requested });
  const abs = resolve(root, requested);
  const rel = relative(root, abs);
  if (rel.startsWith('..') || isAbsolute(rel)) throw new DevloopError('INVALID_PATH', 'Path escapes the project root', { path: requested });
  if (!abs.endsWith(suffix)) throw new DevloopError('INVALID_PATH', `Path must end in ${suffix}`, { path: requested });
  const first = rel.split(sep)[0];
  if (['node_modules', '.git', 'src', 'tools'].includes(first)) {
    throw new DevloopError('INVALID_PATH', `Refusing to write into ${first}/`, { path: requested });
  }
  return abs;
}

function atomicWrite(abs: string, data: string | Buffer): void {
  mkdirSync(dirname(abs), { recursive: true });
  const tmp = `${abs}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, data);
  renameSync(tmp, abs);
}

/** Validates a full or partial tunables record and returns the complete file contents. */
export function buildTunablesFile(values: Record<string, unknown>, base: Record<string, TunableValue>): { text: string; written: Record<string, TunableValue> } {
  const reg = new TunablesRegistry(TUNABLE_DEFS);
  reg.setMany(base, { ignoreUnknown: true });
  reg.setMany(values);
  const file = reg.toFile();
  return { text: serializeTunablesFile(file), written: file.values };
}

function readTunablesBase(root: string): Record<string, TunableValue> {
  const path = resolve(root, TUNABLES_FILE);
  if (!existsSync(path)) return {};
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as { values?: Record<string, TunableValue> };
    return parsed.values ?? {};
  } catch {
    return {};
  }
}

export function devloopPlugin(): Plugin {
  return {
    name: 'aijam-devloop',
    apply: 'serve',
    hotUpdate({ file, server }) {
      const abs = resolve(server.config.root, TUNABLES_FILE);
      if (resolve(file) !== abs) return;
      let data = { file: '', dev: false };
      try {
        const text = readFileSync(abs, 'utf8');
        data = { file: JSON.stringify(JSON.parse(text)), dev: devWrites.get(abs) === text };
      } catch {
        // The client reports invalid files; keep the running values.
      }
      // Atomic rename produces both an unlink and an add event. Keep the marker
      // until different content appears, so the second event is also recognized.
      if (!data.dev) devWrites.delete(abs);
      server.ws.send({ type: 'custom', event: 'ai-jam:tunables-written', data });
      // The client boundary in src/tuning/index.ts applies the change in place.
    },
    configureServer(server: ViteDevServer) {
      const root = server.config.root;
      // Atomic renames can leave Vite's watcher attached to the replaced inode,
      // missing later manual edits. Watching the directory survives replacement.
      const tunablesAbs = resolve(root, TUNABLES_FILE);
      let observed = existsSync(tunablesAbs) ? readFileSync(tunablesAbs, 'utf8') : '';
      let directoryTimer: NodeJS.Timeout | undefined;
      const checkTunables = () => {
        directoryTimer = undefined;
        let text: string;
        try {
          text = readFileSync(tunablesAbs, 'utf8');
        } catch {
          return;
        }
        if (text === observed) return;
        observed = text;
        server.watcher.emit('change', tunablesAbs);
      };
      server.watcher.on('change', (file) => {
        if (resolve(file) !== tunablesAbs) return;
        try {
          observed = readFileSync(tunablesAbs, 'utf8');
        } catch {
          // Deletion is handled by Vite.
        }
      });
      if (existsSync(dirname(tunablesAbs))) {
        const directoryWatcher = watch(dirname(tunablesAbs), (_event, name) => {
          if (name !== null && name.toString() !== 'tunables.json') return;
          if (directoryTimer) clearTimeout(directoryTimer);
          directoryTimer = setTimeout(checkTunables, 30);
        });
        server.httpServer?.once('close', () => {
          if (directoryTimer) clearTimeout(directoryTimer);
          directoryWatcher.close();
        });
      }
      const games: GameConn[] = [];
      const clients = new Set<WebSocket>();
      const pending = new Map<string, Pending>();
      let counter = 0;

      const activeGame = (): GameConn | undefined => games[games.length - 1];

      function callGame(op: string, input: unknown): Promise<unknown> {
        const game = activeGame();
        if (!game) return Promise.reject(new DevloopError('NO_GAME_CONNECTED', 'No game page is connected to the dev bridge. Open the dev server URL in a browser.'));
        const id = `g${++counter}`;
        return new Promise((res, rej) => {
          const timer = setTimeout(() => {
            pending.delete(id);
            rej(new DevloopError('TIMEOUT', `Game did not answer "${op}" within ${CALL_TIMEOUT_MS} ms`));
          }, CALL_TIMEOUT_MS);
          pending.set(id, {
            client: null as unknown as WebSocket,
            clientId: id,
            timer,
          });
          internal.set(id, { res, rej });
          send(game.ws, { type: 'call', id, op, input: input ?? {} });
        });
      }
      const internal = new Map<string, { res: (v: unknown) => void; rej: (e: unknown) => void }>();

      async function writeTunables(values: Record<string, unknown> | undefined): Promise<unknown> {
        let vals = values;
        if (!vals) {
          const snap = (await callGame('state.snapshot', {})) as { tunables: Record<string, unknown> };
          vals = snap.tunables;
        }
        const { text, written } = buildTunablesFile(vals, readTunablesBase(root));
        const abs = resolve(root, TUNABLES_FILE);
        try {
          atomicWrite(abs, text);
        } catch (err) {
          throw new DevloopError('WRITE_FAILED', `Could not write ${TUNABLES_FILE}: ${err instanceof Error ? err.message : String(err)}`);
        }
        devWrites.set(abs, text);
        // Notify immediately instead of waiting for the (sometimes delayed)
        // filesystem event from an atomic rename.
        server.ws.send({
          type: 'custom',
          event: 'ai-jam:tunables-written',
          data: { file: JSON.stringify(JSON.parse(text)), dev: true },
        });
        const graph = server.environments.client.moduleGraph;
        graph.onFileChange(abs);
        for (const mod of graph.getModulesByFile(abs) ?? []) {
          await server.environments.client.reloadModule(mod);
        }
        if (values !== undefined && activeGame()) {
          await callGame('tunables.set', { values });
        }
        server.config.logger.info(`[devloop] wrote ${TUNABLES_FILE}`);
        return { path: TUNABLES_FILE, written, bytes: Buffer.byteLength(text) };
      }

      async function screenshot(input: unknown): Promise<unknown> {
        const req = (input ?? {}) as { path?: string; target?: 'canvas' | 'page' };
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const rel = req.path ?? `captures/screenshots/${stamp}.png`;
        const abs = safeOutputPath(root, rel, '.png');
        const shot = (await callGame('capture.screenshot', { ...req, target: 'canvas' })) as { dataUrl: string; width: number; height: number };
        const b64 = shot.dataUrl.replace(/^data:image\/png;base64,/, '');
        const buf = Buffer.from(b64, 'base64');
        atomicWrite(abs, buf);
        return { path: rel, absolutePath: abs, width: shot.width, height: shot.height, bytes: buf.length, target: 'canvas' };
      }

      async function recordStop(input: unknown): Promise<unknown> {
        const req = (input ?? {}) as { path?: string };
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const rel = req.path ?? `captures/recordings/${stamp}.webm`;
        const abs = safeOutputPath(root, rel, '.webm');
        const rec = (await callGame('capture.recordStop', { path: req.path })) as { dataBase64: string; seconds: number; mimeType: string };
        const buf = Buffer.from(rec.dataBase64, 'base64');
        atomicWrite(abs, buf);
        return { path: rel, absolutePath: abs, bytes: buf.length, seconds: rec.seconds, mimeType: rec.mimeType };
      }

      async function dispatch(op: string, input: unknown): Promise<unknown> {
        const def = findOperation(op);
        if (!def) throw new DevloopError('UNKNOWN_OPERATION', `Unknown operation "${op}"`, { known: describeOperations().map((o) => o.name) });
        const parsed = def.input.safeParse(input ?? {});
        if (!parsed.success) throw parsed.error;
        switch (op) {
          case 'bridge.status':
            return {
              protocol: BRIDGE_PROTOCOL,
              games: games.map((g) => ({ id: g.id, page: g.page, connectedAt: g.connectedAt })),
              clients: clients.size,
              root,
              tunablesFile: TUNABLES_FILE,
            };
          case 'ops.list':
            return { operations: describeOperations() };
          case 'tunables.write':
            return writeTunables((parsed.data as { values?: Record<string, unknown> }).values);
          case 'capture.screenshot':
            return screenshot(parsed.data);
          case 'capture.recordStop':
            return recordStop(parsed.data);
          default:
            return callGame(op, parsed.data);
        }
      }

      // HTTP endpoints
      server.middlewares.use((req, res, next) => {
        const url = (req.url ?? '').split('?')[0];
        if (url === OPS_PATH && req.method === 'GET') {
          json(res, 200, { ok: true, operations: describeOperations() });
          return;
        }
        if (url === TUNABLES_PATH && req.method === 'POST') {
          void (async () => {
            try {
              const body = JSON.parse((await readBody(req)) || '{}') as { values?: Record<string, unknown> };
              const out = await writeTunables(body.values);
              json(res, 200, { ok: true, ...(out as object) });
            } catch (err) {
              const e: ToolError = err instanceof SyntaxError ? { code: 'INVALID_INPUT', message: 'Body is not valid JSON' } : toToolError(err);
              json(res, 400, { ok: false, error: e });
            }
          })();
          return;
        }
        next();
      });

      // WebSocket endpoint, sharing the dev server's HTTP server with Vite's own HMR socket.
      const wss = new WebSocketServer({ noServer: true });
      const httpServer = server.httpServer;
      const onUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
        const url = (req.url ?? '').split('?')[0];
        if (url !== BRIDGE_PATH) return;
        wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
      };
      httpServer?.on('upgrade', onUpgrade);

      wss.on('connection', (ws: WebSocket, req: IncomingMessage) => {
        const role = new URL(req.url ?? '/', 'http://localhost').searchParams.get('role') ?? 'client';
        if (role === 'game') {
          const conn: GameConn = { id: `game-${++counter}`, ws, page: null, connectedAt: new Date().toISOString() };
          games.push(conn);
          ws.on('message', (raw: RawData) => {
            let data: unknown;
            try { data = JSON.parse(String(raw)); } catch { return; }
            const msg = GameMessageSchema.safeParse(data);
            if (!msg.success) return;
            if (msg.data.type === 'hello') {
              conn.page = msg.data.page ?? null;
              send(ws, { type: 'welcome', protocol: BRIDGE_PROTOCOL });
              return;
            }
            const result = msg.data;
            const key = String(result.id);
            const p = pending.get(key);
            const waiter = internal.get(key);
            if (!p) return;
            pending.delete(key);
            clearTimeout(p.timer);
            if (waiter) {
              internal.delete(key);
              if (result.ok) waiter.res(result.output);
              else waiter.rej(new DevloopError(result.error.code, result.error.message, result.error.details));
              return;
            }
            if (result.ok) send(p.client, { type: 'response', id: p.clientId, ok: true, output: result.output });
            else send(p.client, { type: 'response', id: p.clientId, ok: false, error: result.error });
          });
          ws.on('close', () => {
            const i = games.indexOf(conn);
            if (i >= 0) games.splice(i, 1);
          });
          return;
        }

        clients.add(ws);
        ws.on('message', (raw: RawData) => {
          void (async () => {
            let data: unknown;
            try { data = JSON.parse(String(raw)); } catch {
              send(ws, { type: 'response', id: null, ok: false, error: { code: 'INVALID_INPUT', message: 'Message is not valid JSON' } });
              return;
            }
            const reqMsg = ClientRequestSchema.safeParse(data);
            if (!reqMsg.success) {
              const maybeId = (data as { id?: unknown })?.id;
              send(ws, { type: 'response', id: typeof maybeId === 'string' || typeof maybeId === 'number' ? maybeId : null, ok: false, error: toToolError(reqMsg.error) });
              return;
            }
            const { id, op, input } = reqMsg.data;
            try {
              const output = await dispatch(op, input);
              send(ws, { type: 'response', id, ok: true, output });
            } catch (err) {
              send(ws, { type: 'response', id, ok: false, error: toToolError(err) });
            }
          })();
        });
        ws.on('close', () => clients.delete(ws));
      });

      httpServer?.on('close', () => {
        wss.close();
      });
      void z;
    },
  };
}
