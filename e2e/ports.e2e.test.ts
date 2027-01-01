/**
 * E2E: each Vite server gets its own free port, and startup retries when another
 * process takes the chosen port before Vite binds it.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createNetServer, type AddressInfo, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import type { InlineConfig, PreviewServer, ViteDevServer } from 'vite';
import { DevBridgeClient } from '../tools/devbridge/client.ts';
import { devloopPlugin } from '../tools/devbridge/vitePlugin.ts';
import { findFreePort, serverUrl, startDevServer, startPreviewServer } from './support/ports.ts';

type Running = ViteDevServer | PreviewServer;
let temp = '';

beforeAll(() => {
  temp = mkdtempSync(join(tmpdir(), 'aijam-ports-e2e-'));
});
afterAll(() => {
  rmSync(temp, { recursive: true, force: true });
});

function fixture(name: string): { dir: string; config: InlineConfig } {
  const dir = mkdtempSync(join(temp, name + '-'));
  writeFileSync(join(dir, 'index.html'), '<!doctype html><p>' + dir + '</p>');
  return {
    dir,
    config: {
      root: dir,
      configFile: false,
      publicDir: false,
      logLevel: 'silent',
      plugins: [devloopPlugin()],
      build: { outDir: dir },
    },
  };
}

function close(server: Server): Promise<void> {
  return new Promise((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
}

async function occupy(listener: Server, port = 0): Promise<number | null> {
  return new Promise((resolve, reject) => {
    listener.once('error', (err: NodeJS.ErrnoException) => {
      if (port !== 0 && err.code === 'EADDRINUSE') resolve(null);
      else reject(err);
    });
    listener.listen(port, '127.0.0.1', () => resolve((listener.address() as AddressInfo).port));
  });
}

async function bridgeRoot(url: string): Promise<string> {
  const client = await DevBridgeClient.connect({ url });
  try {
    return (await client.call('bridge.status')).root;
  } finally {
    client.close();
  }
}

describe('e2e server ports', () => {
  it('starts concurrent dev and preview servers on distinct ports and retries taken ports', async () => {
    const defaultListener = createNetServer();
    // Occupy 5173 ourselves unless another process already uses it.
    const ownDefault = await occupy(defaultListener, 5173);
    try {
      await fc.assert(fc.asyncProperty(
        fc.array(fc.record({
          kind: fc.constantFrom('dev', 'preview'),
          collisions: fc.integer({ min: 0, max: 2 }),
        }), { minLength: 2, maxLength: 4 }),
        async (specs) => {
          const blockers: Server[] = [];
          const running: Running[] = [];
          try {
            const services = specs.map((spec, i) => ({ ...spec, ...fixture('server-' + String(i)) }));
            const occupied: number[][] = [];
            for (const service of services) {
              const ports: number[] = [];
              for (let i = 0; i < service.collisions; i++) {
                const blocker = createNetServer();
                const port = await occupy(blocker);
                blockers.push(blocker);
                ports.push(port!);
              }
              occupied.push(ports);
            }
            const offered: number[][] = services.map(() => []);
            const results = await Promise.allSettled(services.map(async (service, i) => {
              const allocate = async () => {
                const port = offered[i].length < occupied[i].length
                  ? occupied[i][offered[i].length]
                  : await findFreePort();
                offered[i].push(port);
                return port;
              };
              const server = service.kind === 'dev'
                ? await startDevServer(service.config, allocate)
                : await startPreviewServer(service.config, allocate);
              running.push(server);
              return server;
            }));
            for (const r of results) if (r.status === 'rejected') throw r.reason;

            const urls = await Promise.all(results.map(async (r, i) => {
              const server = (r as PromiseFulfilledResult<Running>).value;
              const url = serverUrl(server);
              const port = Number(new URL(url).port);
              expect(port).toBeGreaterThan(0);
              expect(occupied[i]).not.toContain(port);
              expect(offered[i].length).toBeGreaterThan(occupied[i].length);
              if (services[i].kind === 'dev') {
                expect(server.config.server.strictPort).toBe(true);
                expect(await bridgeRoot(url)).toBe(services[i].dir);
              } else {
                expect(server.config.preview.strictPort).toBe(true);
              }
              const response = await fetch(url + '/');
              expect(response.status).toBe(200);
              expect(await response.text()).toContain(services[i].dir);
              return url;
            }));
            expect(new Set(urls).size).toBe(urls.length);

            // Default bridge and telemetry tools follow the dev server started most recently in this process.
            const extra = fixture('latest');
            const latest = await startDevServer(extra.config);
            running.push(latest);
            expect(process.env.DEVLOOP_URL).toBe(serverUrl(latest));
            expect(await bridgeRoot(process.env.DEVLOOP_URL!)).toBe(extra.dir);
            for (const blocker of blockers) expect(blocker.listening).toBe(true);
            if (ownDefault !== null) expect(defaultListener.listening).toBe(true);
          } finally {
            for (const server of running) await server.close();
            for (const blocker of blockers) await close(blocker);
          }
        },
      ), { numRuns: 3 });
    } finally {
      if (ownDefault !== null) await close(defaultListener);
    }
  });
});
