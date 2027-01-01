/**
 * Starts each e2e Vite server on a free port chosen by the OS.
 * Vite treats port 0 as unset and falls back to its default port, so allocate a real port first.
 */
import { createServer as createNetServer, type AddressInfo } from 'node:net';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer, preview, type InlineConfig, type PreviewServer, type ViteDevServer } from 'vite';

const MAX_ATTEMPTS = 10;

export async function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createNetServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address() as AddressInfo;
      probe.close((err) => {
        if (err) reject(err);
        else resolve(address.port);
      });
    });
  });
}

function portTaken(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return (err as NodeJS.ErrnoException).code === 'EADDRINUSE' || /^Port \d+ is already in use$/.test(err.message);
}

export async function withFreePort<T>(
  start: (port: number) => Promise<T>,
  allocate: () => Promise<number> = findFreePort,
): Promise<T> {
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const port = await allocate();
    try {
      return await start(port);
    } catch (err) {
      if (!portTaken(err)) throw err;
      console.warn('[e2e] Port ' + String(port) + ' was taken before Vite could bind it; retrying with another port (' + String(attempt) + '/' + String(MAX_ATTEMPTS) + ').');
      if (attempt === MAX_ATTEMPTS) throw err;
    }
  }
  throw new Error('Could not start Vite on a free port');
}

export function serverUrl(server: ViteDevServer | PreviewServer): string {
  const address = server.httpServer?.address();
  if (!address || typeof address === 'string') throw new Error('Vite server is not listening on a TCP port');
  return 'http://127.0.0.1:' + String(address.port);
}

export async function startDevServer(
  config: InlineConfig,
  allocate: () => Promise<number> = findFreePort,
): Promise<ViteDevServer> {
  const server = await withFreePort(async (port) => {
    const dev = await createServer({
      ...config,
      // Worktrees can share node_modules through a symlink. Keep each workspace's
      // dependency cache separate so concurrent e2e runs don't rebuild each other's cache.
      cacheDir: config.cacheDir ?? join(tmpdir(), 'aijam-e2e-vite-' + createHash('sha256').update(resolve(config.root ?? process.cwd())).digest('hex').slice(0, 16)),
      server: { ...config.server, host: '127.0.0.1', port, strictPort: true },
    });
    try {
      await dev.listen(port);
      return dev;
    } catch (err) {
      await dev.close();
      throw err;
    }
  }, allocate);
  // Bridge tools and child processes in this e2e file use the same server.
  process.env.DEVLOOP_URL = serverUrl(server);
  return server;
}

export async function startPreviewServer(
  config: InlineConfig,
  allocate: () => Promise<number> = findFreePort,
): Promise<PreviewServer> {
  return withFreePort(async (port) => preview({
    ...config,
    preview: { ...config.preview, host: '127.0.0.1', port, strictPort: true },
  }), allocate);
}
