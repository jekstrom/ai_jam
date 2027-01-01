/**
 * Loads the promoted assets listed in the runtime manifest before the game leaves the boot scene.
 * DOM-free: the browser supplies the image loader through AssetLoader and the audio mixer as an adapter.
 */
import { z } from 'zod';
import type { AssetManifest, AssetManifestEntry } from '../content/schemas.ts';
import { AssetLoader, resolveAssetUrl } from './loader.ts';
import { BootAssetsConfigSchema, type BootAssetsConfig, type BootAssetsStatus } from './bootSchemas.ts';

export * from './bootSchemas.ts';

export interface BootAudio {
  loadFromManifest(manifest: AssetManifest): unknown;
  preloadAsset(id: string): Promise<unknown>;
}

export interface BootAssetLoaderOptions {
  audio: BootAudio;
  config?: z.input<typeof BootAssetsConfigSchema>;
  fetchImpl?: typeof fetch;
  loadImageImpl?: (url: string) => Promise<HTMLImageElement>;
  log?: (message: string) => void;
}

/**
 * Images, audio and promoted JSON data are preloaded. The starter placeholder and 3D models are not.
 * Entries with preload: false are reference material and remain available for loading on demand.
 */
export function shouldPreload(entry: Pick<AssetManifestEntry, 'kind' | 'path'> & Partial<Pick<AssetManifestEntry, 'preload'>>): boolean {
  if (entry.preload === false) return false;
  const path = entry.path.replace(/\\/g, '/');
  // The loader rewrites manifest paths against the page base, so docs/ can appear after ./ or a sub-path.
  if (entry.preload === undefined && /^(?:\.\/)?docs\//.test(path)) return false;
  if (path === 'content/assets/manifest.json' || path.endsWith('/content/assets/manifest.json')) return false;
  if (entry.kind === 'image' || entry.kind === 'audio') return true;
  return /\.json(?:[?#].*)?$/i.test(path);
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export class BootAssetLoader {
  readonly loader: AssetLoader;
  private readonly config: BootAssetsConfig;
  private readonly audio: BootAudio;
  private readonly log: (message: string) => void;
  private readonly listeners = new Set<(status: BootAssetsStatus) => void>();
  private readonly pending = new Set<() => void>();
  private current: BootAssetsStatus = {
    state: 'idle',
    manifest: 'pending',
    manifestError: null,
    total: 0,
    completed: 0,
    progress: 0,
    loaded: [],
    failed: [],
    skipped: [],
  };
  private running: Promise<BootAssetsStatus> | null = null;
  private disposed = false;

  constructor(options: BootAssetLoaderOptions) {
    this.config = BootAssetsConfigSchema.parse(options.config ?? {});
    this.audio = options.audio;
    this.log = options.log ?? ((message) => console.warn(message));
    this.loader = new AssetLoader({
      manifestUrl: resolveAssetUrl('assets/manifest.json', this.config.baseUrl),
      baseUrl: this.config.baseUrl,
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      ...(options.loadImageImpl ? { loadImageImpl: options.loadImageImpl } : {}),
    });
  }

  status(): BootAssetsStatus {
    return {
      ...this.current,
      loaded: [...this.current.loaded],
      failed: this.current.failed.map((f) => ({ ...f })),
      skipped: [...this.current.skipped],
    };
  }

  subscribe(listener: (status: BootAssetsStatus) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  /** Never rejects: missing or invalid assets are logged and reported in the returned status. */
  start(): Promise<BootAssetsStatus> {
    if (!this.running) this.running = this.run();
    return this.running;
  }

  dispose(): void {
    this.disposed = true;
    for (const cancel of [...this.pending]) cancel();
    this.listeners.clear();
    this.loader.disableDevHotReload();
  }

  private emit(): void {
    if (this.disposed) return;
    if (this.current.state === 'ready') {
      this.current.progress = 1;
    } else if (this.current.manifest === 'loaded' && this.current.total > 0) {
      this.current.progress = this.current.completed / this.current.total;
    }
    for (const listener of this.listeners) {
      try {
        listener(this.status());
      } catch (err) {
        console.warn('[assets] progress listener failed:', err);
      }
    }
  }

  private withTimeout<T>(work: () => Promise<T>, label: string): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      let done = false;
      const finish = () => {
        done = true;
        clearTimeout(timer);
        this.pending.delete(cancel);
      };
      const cancel = () => {
        if (done) return;
        finish();
        reject(new Error(`Stopped loading ${label}`));
      };
      const timer = setTimeout(() => {
        if (done) return;
        finish();
        reject(new Error(`Timed out loading ${label} after ${this.config.timeoutMs} ms`));
      }, this.config.timeoutMs);
      this.pending.add(cancel);
      if (this.disposed) {
        cancel();
        return;
      }
      Promise.resolve()
        .then(work)
        .then(
          (value) => {
            if (done) return;
            finish();
            resolve(value);
          },
          (err: unknown) => {
            if (done) return;
            finish();
            reject(err instanceof Error ? err : new Error(String(err)));
          },
        );
    });
  }

  private async loadEntry(entry: AssetManifestEntry): Promise<void> {
    if (this.disposed) return;
    try {
      await this.withTimeout(async () => {
        if (this.disposed) throw new Error(`Stopped loading ${entry.id}`);
        switch (entry.kind) {
          case 'image':
            await this.loader.loadImage(entry.id);
            break;
          case 'audio': {
            const buffer = await this.audio.preloadAsset(entry.id);
            if (buffer === null || buffer === undefined) {
              throw new Error(`Audio mixer could not load "${entry.id}"`);
            }
            break;
          }
          case 'data':
            await this.loader.loadData(entry.id);
            break;
        }
      }, `"${entry.id}"`);
      if (!this.disposed) this.current.loaded.push(entry.id);
    } catch (err) {
      if (this.disposed) return;
      const message = errorMessage(err);
      this.current.failed.push({ id: entry.id, message });
      this.log(`[assets] Could not load "${entry.id}": ${message}`);
    }
    this.current.completed++;
    this.emit();
  }

  private async run(): Promise<BootAssetsStatus> {
    this.current.state = 'loading';
    this.emit();
    try {
      const manifest = await this.withTimeout(() => this.loader.loadManifest(), 'asset manifest');
      if (this.disposed) return this.status();
      this.current.manifest = 'loaded';
      const entries: AssetManifestEntry[] = [];
      for (const entry of manifest.assets) {
        if (shouldPreload(entry)) entries.push(entry);
        else this.current.skipped.push(entry.id);
      }
      this.current.total = entries.length;
      this.audio.loadFromManifest(manifest);
      this.emit();

      let next = 0;
      const worker = async () => {
        while (!this.disposed && next < entries.length) {
          const entry = entries[next++];
          if (entry) await this.loadEntry(entry);
        }
      };
      const count = Math.min(this.config.concurrency, entries.length);
      await Promise.all(Array.from({ length: count }, () => worker()));
    } catch (err) {
      if (!this.disposed) {
        const message = errorMessage(err);
        if (this.current.manifest === 'pending') {
          this.current.manifest = 'failed';
          this.current.manifestError = message;
          this.log(`[assets] Could not load the asset manifest; continuing without assets: ${message}`);
        } else {
          this.log(`[assets] Could not finish loading assets; continuing: ${message}`);
        }
      }
    }
    this.current.state = 'ready';
    this.emit();
    return this.status();
  }
}
