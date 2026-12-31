import {
  AssetManifestSchema,
  type AssetManifest,
  type AssetManifestEntry,
} from '../content/schemas.ts';
import { SpriteAtlasSchema, type SpriteAtlas } from './schemas.ts';

export interface AssetReloadEvent {
  file: string;
  kind: 'manifest' | 'image' | 'atlas' | 'audio' | 'other';
  timestamp: number;
}

export type AssetReloadListener = (event: AssetReloadEvent) => void;

export interface AssetLoaderOptions {
  manifestUrl?: string;
  fetchImpl?: typeof fetch;
  loadImageImpl?: (url: string) => Promise<HTMLImageElement>;
}

function withCacheBust(url: string, version: number): string {
  if (version <= 0) return url;
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}v=${version}`;
}

function defaultLoadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Failed to load image: ${url}`));
    img.src = url;
  });
}

/**
 * Runtime asset loader for manifests, textures, and sprite atlases.
 * Supports dev-only hot reload when assets or manifest files change on disk.
 */
export class AssetLoader {
  private readonly manifestUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly loadImageImpl: (url: string) => Promise<HTMLImageElement>;
  private manifest: AssetManifest | null = null;
  private readonly images = new Map<string, HTMLImageElement>();
  private readonly atlases = new Map<string, SpriteAtlas>();
  private readonly listeners = new Set<AssetReloadListener>();
  private version = 0;
  private hmrBound = false;

  constructor(options?: AssetLoaderOptions) {
    this.manifestUrl = options?.manifestUrl ?? './assets/manifest.json';
    this.fetchImpl = options?.fetchImpl ?? ((...args) => globalThis.fetch(...args));
    this.loadImageImpl = options?.loadImageImpl ?? defaultLoadImage;
  }

  getManifest(): AssetManifest | null {
    return this.manifest;
  }

  getEntry(id: string): AssetManifestEntry | undefined {
    return this.manifest?.assets.find((a) => a.id === id);
  }

  getImage(urlOrId: string): HTMLImageElement | undefined {
    const entry = this.getEntry(urlOrId);
    const key = entry ? entry.path : urlOrId;
    return this.images.get(key);
  }

  getAtlas(urlOrId: string): SpriteAtlas | undefined {
    const entry = this.getEntry(urlOrId);
    const key = entry ? entry.path : urlOrId;
    return this.atlases.get(key);
  }

  onReload(listener: AssetReloadListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async loadManifest(bustCache = false): Promise<AssetManifest> {
    const url = withCacheBust(this.manifestUrl, bustCache ? ++this.version : 0);
    const resp = await this.fetchImpl(url);
    if (!resp.ok) {
      throw new Error(`Failed to fetch asset manifest (${resp.status}): ${url}`);
    }
    const raw: unknown = await resp.json();
    const parsed = AssetManifestSchema.parse(raw);
    this.manifest = parsed;
    return parsed;
  }

  async loadImage(urlOrId: string, bustCache = false): Promise<HTMLImageElement> {
    const entry = this.getEntry(urlOrId);
    const key = entry ? entry.path : urlOrId;
    if (!bustCache) {
      const cached = this.images.get(key);
      if (cached) return cached;
    }
    const resolvedUrl = withCacheBust(key, bustCache ? ++this.version : 0);
    const img = await this.loadImageImpl(resolvedUrl);
    this.images.set(key, img);
    return img;
  }

  async loadAtlas(urlOrId: string, bustCache = false): Promise<{ atlas: SpriteAtlas; image: HTMLImageElement }> {
    const entry = this.getEntry(urlOrId);
    const key = entry ? entry.path : urlOrId;
    let atlas = !bustCache ? this.atlases.get(key) : undefined;
    if (!atlas) {
      const resolvedUrl = withCacheBust(key, bustCache ? ++this.version : 0);
      const resp = await this.fetchImpl(resolvedUrl);
      if (!resp.ok) {
        throw new Error(`Failed to fetch sprite atlas (${resp.status}): ${resolvedUrl}`);
      }
      const raw: unknown = await resp.json();
      atlas = SpriteAtlasSchema.parse(raw);
      this.atlases.set(key, atlas);
    }
    const image = await this.loadImage(atlas.image, bustCache);
    return { atlas, image };
  }

  async handleAssetChange(event: AssetReloadEvent): Promise<void> {
    const normalized = event.file.replace(/\\/g, '/');
    if (event.kind === 'manifest' || normalized.endsWith('manifest.json')) {
      if (this.manifest) {
        await this.loadManifest(true);
      }
    }

    const stripPrefix = (p: string) => p.replace(/^\.\//, '').replace(/^\//, '').replace(/^public\//, '');
    const normStripped = stripPrefix(normalized);

    for (const key of [...this.images.keys()]) {
      const keyStripped = stripPrefix(key);
      if (normStripped.endsWith(keyStripped) || keyStripped.endsWith(normStripped) || event.kind === 'manifest') {
        await this.loadImage(key, true);
      }
    }

    for (const key of [...this.atlases.keys()]) {
      const keyStripped = stripPrefix(key);
      if (normStripped.endsWith(keyStripped) || keyStripped.endsWith(normStripped) || event.kind === 'manifest') {
        await this.loadAtlas(key, true);
      }
    }

    for (const listener of this.listeners) {
      listener(event);
    }
  }

  /**
   * Attaches to Vite's dev HMR channel for live texture/atlas/manifest reloads.
   * Guarded by import.meta.env.DEV so production builds strip this completely.
   */
  enableDevHotReload(): boolean {
    if (!import.meta.env.DEV || !import.meta.hot || this.hmrBound) {
      return false;
    }
    this.hmrBound = true;
    import.meta.hot.on('ai-jam:asset-changed', (payload: AssetReloadEvent) => {
      void this.handleAssetChange(payload);
    });
    return true;
  }
}
