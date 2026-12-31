/** Property tests for release configuration, publishing and refusal rules. All butler and itch.io access is mocked. */
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { createDefaultToolContext } from '../tools/core/index.ts';
import { ToolRegistry } from '../tools/core/registry.ts';
import { registerReleaseTools } from '../tools/release/index.ts';
import { setReleaseDepsOverride } from '../tools/release/deps.ts';
import { ReleaseConfigSchema, ReleaseLogSchema, type ReleaseConfig } from '../tools/release/schemas.ts';
import { createReleaseMock, makeZip } from './support/releaseMock.ts';
import { check, checkAsync } from './support/params.ts';

const registry = new ToolRegistry();
registerReleaseTools(registry);
const parent = mkdtempSync(join(tmpdir(), 'release-props-'));
const root = join(parent, 'repo');
let mock = createReleaseMock();

beforeAll(() => {
  mock.save(root);
  setReleaseDepsOverride(mock.deps);
});
afterAll(() => {
  setReleaseDepsOverride(null);
  rmSync(parent, { recursive: true, force: true });
});

function reset() {
  rmSync(root, { recursive: true, force: true });
  mock = createReleaseMock();
  setReleaseDepsOverride(mock.deps);
  mock.save(root);
  return mock;
}

const name = fc.stringMatching(/^[a-z][a-z0-9]{0,10}(-[a-z0-9]{1,6})?$/);
const configArb: fc.Arbitrary<ReleaseConfig> = fc.record({
  schemaVersion: fc.constant(1 as const),
  itchUser: name,
  gameSlug: fc.option(name, { nil: null }),
  channel: name,
  uploadPolicy: fc.record({
    mode: fc.constant('single-upload' as const),
    maxUploads: fc.constant(1 as const),
    allowReplaceSameChannel: fc.boolean(),
  }),
  viewport: fc.record({ width: fc.integer({ min: 1, max: 8000 }), height: fc.integer({ min: 1, max: 8000 }) }),
});
const liveConfig = fc.tuple(name, name, name).map(([itchUser, gameSlug, channel]) => ({ itchUser, gameSlug, channel }));
const versionArb = fc.tuple(fc.nat(20), fc.nat(20), fc.nat(20)).map(([a, b, c]) => String(a) + '.' + String(b) + '.' + String(c));
const contentArb = fc.string({ maxLength: 80 });
const hash = (b: Buffer) => createHash('sha256').update(b).digest('hex');

type M = ReturnType<typeof createReleaseMock>;
function configure(m: M, c: { itchUser: string; gameSlug: string | null; channel: string }): void {
  m.state.config = { ...m.state.config, ...c };
  m.state.account = c.itchUser;
  m.save(root);
}
function channelUpload(m: M, channel: string, id = 1): void {
  m.state.page.channels.push({ name: channel, uploadId: id });
  m.state.page.uploads.push({ id, filename: 'upload-' + String(id) + '.zip', channel_name: channel, size: 10, type: 'default' });
}

function call(tool: string, input: unknown) {
  return registry.invoke(tool, input, createDefaultToolContext({ repoRoot: root }));
}
function log(rel: string) {
  const p = join(root, rel);
  if (!existsSync(p)) return [];
  return ReleaseLogSchema.parse(JSON.parse(readFileSync(p, 'utf8'))).entries;
}

describe('release configuration', () => {
  it('round-trips valid configurations and rejects unknown keys', async () => {
    await check('release.config.roundtrip', fc.property(configArb, fc.integer(), (config, value) => {
      expect(ReleaseConfigSchema.parse(JSON.parse(JSON.stringify(config)))).toEqual(config);
      expect(ReleaseConfigSchema.safeParse({ ...config, unexpectedField: value }).success).toBe(false);
      expect(ReleaseConfigSchema.safeParse({
        ...config, uploadPolicy: { ...config.uploadPolicy, maxUploads: 2 + Math.abs(value) },
      }).success).toBe(false);
    }));
  });

  it('rejects target components that could inject another channel or path', async () => {
    await check('release.config.injection', fc.property(
      configArb,
      fc.constantFrom('itchUser', 'gameSlug', 'channel'),
      fc.constantFrom('/', ':', '..', ' ', '?', '#', '--', '\n', '\\'),
      name,
      (config, fieldName, bad, suffix) => {
        const value = config.itchUser + bad + suffix;
        expect(ReleaseConfigSchema.safeParse({ ...config, [fieldName]: value }).success).toBe(false);
      },
    ));
  });
});

describe('release tools', () => {
  it('dry runs by default, records the exact ZIP hash and size, and never uploads', async () => {
    await checkAsync('release.dryrun', fc.asyncProperty(
      liveConfig, contentArb, fc.option(versionArb, { nil: undefined }), fc.boolean(), fc.boolean(),
      async (c, content, version, explicit, existing) => {
        const m = reset();
        configure(m, c);
        if (existing) channelUpload(m, c.channel);
        m.state.zip = makeZip('index.html', Buffer.from(content));
        const input = { ...(explicit ? { dryRun: true } : {}), ...(version !== undefined ? { version } : {}) };
        const r = await call('release.push', input);
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        const d = r.data as Record<string, unknown>;
        expect(r.dryRun).toBe(true);
        expect(d.uploaded).toBe(false);
        expect(d.canPush).toBe(true);
        expect(d.action).toBe(existing ? 'replace' : 'create');
        expect(d.sha256).toBe(hash(m.state.zip));
        expect(d.sizeBytes).toBe(m.state.zip.length);
        expect((d.warnings as string[]).join(' ')).toMatch(/resubmitting/);
        expect(m.state.pushes).toHaveLength(0);
        expect(log('docs/releases.json')).toHaveLength(0);
        const entries = log('reports/release-dry-runs.json');
        expect(entries).toHaveLength(1);
        expect(entries[0]?.sha256).toBe(hash(m.state.zip));
        expect(entries[0]?.sizeBytes).toBe(m.state.zip.length);
      },
    ));
  });

  it('uploads only to the configured empty or existing single channel with the recorded bytes', async () => {
    await checkAsync('release.publish', fc.asyncProperty(liveConfig, contentArb, versionArb, fc.boolean(),
      async (c, content, version, existing) => {
        const m = reset();
        configure(m, c);
        if (existing) channelUpload(m, c.channel);
        m.state.zip = makeZip('index.html', Buffer.from(content));
        const r = await call('release.push', { dryRun: false, version });
        expect(r.ok).toBe(true);
        expect(m.state.pushes).toHaveLength(1);
        const p = m.state.pushes[0]!;
        expect(p.args.slice(2)).toEqual([c.itchUser + '/' + c.gameSlug + ':' + c.channel, '--userversion', version]);
        expect(hash(p.bytes)).toBe(hash(m.state.zip));
        const entries = log('docs/releases.json');
        expect(entries).toHaveLength(1);
        expect(entries[0]).toMatchObject({ status: 'uploaded', sha256: hash(p.bytes), sizeBytes: p.bytes.length, version });
        expect(m.state.page.uploads).toHaveLength(1);
      }));
  });

  it('refuses unsafe actual uploads and reports the same blockers in dry runs', async () => {
    const refusal = fc.constantFrom(
      'no-slug', 'other-channel', 'manual-upload', 'multiple-uploads', 'replacement-disabled',
      'pending', 'paid', 'not-html', 'old-page', 'wrong-account', 'missing-key', 'no-butler',
      'status-failure', 'uploads-failure',
    );
    await checkAsync('release.refusals', fc.asyncProperty(
      liveConfig, refusal, name, contentArb, fc.integer({ min: 1, max: 10000 }), fc.boolean(),
      async (c, kind, other, content, price, duringBuild) => {
        const m = reset();
        configure(m, c);
        m.state.zip = makeZip('index.html', Buffer.from(content));
        const apply = () => {
          m.state.page = { ...m.state.page, channels: [], uploads: [], type: 'html', minPrice: 0, createdAt: '2027-01-02T00:00:00Z' };
          switch (kind) {
            case 'no-slug': m.state.config.gameSlug = null; m.save(root); break;
            case 'other-channel': channelUpload(m, c.channel + '-' + other); break;
            case 'manual-upload':
              m.state.page.uploads.push({ id: 7, filename: other + '.zip', channel_name: '', size: 4, type: 'default' });
              break;
            case 'multiple-uploads':
              channelUpload(m, c.channel, 1);
              m.state.page.uploads.push({ id: 2, filename: other + '.zip', channel_name: c.channel, size: 4, type: 'default' });
              break;
            case 'replacement-disabled':
              channelUpload(m, c.channel);
              m.state.config.uploadPolicy.allowReplaceSameChannel = false;
              m.save(root);
              break;
            case 'pending':
              channelUpload(m, c.channel);
              m.state.page.channels[0]!.pending = true;
              break;
            case 'paid': m.state.page.minPrice = price; break;
            case 'not-html': m.state.page.type = 'default'; break;
            case 'old-page': m.state.page.createdAt = '2026-12-31T00:00:00Z'; break;
            case 'wrong-account': m.state.account = c.itchUser + '-other'; break;
            case 'missing-key': m.state.key = undefined; break;
            case 'no-butler': m.state.butlerInstalled = false; break;
            case 'status-failure': m.state.statusFails = true; break;
            case 'uploads-failure': m.state.uploadsApiFails = true; break;
          }
        };
        if (duringBuild) m.state.afterBuild = apply;
        else apply();

        const actual = await call('release.push', { dryRun: false });
        expect(actual.ok).toBe(false);
        if (!actual.ok) expect(actual.error.code).not.toBe('INTERNAL_ERROR');
        expect(m.state.pushes).toHaveLength(0);

        const dry = await call('release.push', { dryRun: true });
        expect(dry.ok).toBe(true);
        if (dry.ok) {
          const d = dry.data as { canPush: boolean; blockers: string[]; uploaded: boolean };
          expect(d.canPush).toBe(false);
          expect(d.uploaded).toBe(false);
          expect(d.blockers.length).toBeGreaterThan(0);
        }
        expect(m.state.pushes).toHaveLength(0);
        const everything = JSON.stringify([actual, dry, log('docs/releases.json'), log('reports/release-dry-runs.json')]);
        expect(everything).not.toContain('mock-butler-key-do-not-leak');
      }));
  });

  it('refuses invalid ZIPs, failed builds and unexpected hashes in both modes', async () => {
    await checkAsync('release.invalid-zip', fc.asyncProperty(
      liveConfig, contentArb,
      fc.constantFrom('no-index', 'nested', 'corrupt', 'build-failure', 'hash-mismatch'),
      fc.boolean(),
      async (c, content, kind, dryRun) => {
        const m = reset();
        configure(m, c);
        const input: Record<string, unknown> = { dryRun };
        if (kind === 'no-index') m.state.zip = makeZip('other.html', Buffer.from(content));
        if (kind === 'nested') m.state.zip = makeZip('inner.zip', Buffer.from(content));
        if (kind === 'corrupt') m.state.zip = Buffer.from('not a zip: ' + content);
        if (kind === 'build-failure') {
          m.state.buildFails = true;
        }
        if (kind === 'hash-mismatch') {
          input.expectedSha256 = createHash('sha256').update(Buffer.concat([m.state.zip, Buffer.from('x' + content)])).digest('hex');
        }
        const r = await call('release.push', input);
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.error.code).toBe('VALIDATION_FAILED');
        expect(m.state.pushes).toHaveLength(0);
        expect(log('docs/releases.json')).toHaveLength(0);
        expect(log('reports/release-dry-runs.json')).toHaveLength(0);
      }));
  });

  it('records failed uploads without leaking the key', async () => {
    await checkAsync('release.push-failure', fc.asyncProperty(liveConfig, contentArb, async (c, content) => {
      const m = reset();
      configure(m, c);
      m.state.zip = makeZip('index.html', Buffer.from(content));
      m.state.pushFails = true;
      const r = await call('release.push', { dryRun: false });
      expect(r.ok).toBe(false);
      expect(log('docs/releases.json')[0]?.status).toBe('failed');
      expect(JSON.stringify([r, log('docs/releases.json')])).not.toContain('mock-butler-key-do-not-leak');
    }));
  });

  it('reports butler, key and remote state without modifying anything', async () => {
    await checkAsync('release.status', fc.asyncProperty(
      liveConfig, fc.boolean(), fc.constantFrom('valid', 'missing', 'other-account'), fc.array(name, { maxLength: 3 }),
      async (c, hasSlug, keyState, channels) => {
        const m = reset();
        configure(m, { ...c, gameSlug: hasSlug ? c.gameSlug : null });
        channels.forEach((ch, i) => channelUpload(m, ch, i + 1));
        if (keyState === 'missing') m.state.key = undefined;
        if (keyState === 'other-account') m.state.account = c.itchUser + '-other';
        const before = readFileSync(join(root, 'release.config.json'), 'utf8');
        const r = await call('release.status', {});
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        const d = r.data as {
          butler: { installed: boolean };
          key: { valid: boolean; matchesConfig: boolean };
          remote: { channels: { name: string }[]; uploads: unknown[] } | null;
          ready: boolean;
        };
        expect(d.butler.installed).toBe(true);
        expect(d.key.valid).toBe(keyState !== 'missing');
        expect(d.key.matchesConfig).toBe(keyState === 'valid');
        if (hasSlug && keyState !== 'missing') {
          expect(d.remote?.channels.map((x) => x.name)).toEqual(channels);
          expect(d.remote?.uploads).toHaveLength(channels.length);
        } else {
          expect(d.remote).toBeNull();
        }
        if (d.ready) {
          expect(hasSlug).toBe(true);
          expect(keyState).toBe('valid');
          expect(channels.length).toBeLessThanOrEqual(1);
          expect(channels.every((ch) => ch === c.channel)).toBe(true);
        }
        expect(m.state.pushes).toHaveLength(0);
        expect(m.state.builds).toBe(0);
        expect(readFileSync(join(root, 'release.config.json'), 'utf8')).toBe(before);
        expect(JSON.stringify(r)).not.toContain('mock-butler-key-do-not-leak');
      }));
  });

  it('changes configuration only when the configuration dry run is disabled', async () => {
    await checkAsync('release.configure', fc.asyncProperty(configArb, fc.option(name, { nil: null }), fc.boolean(),
      async (config, slug, dryRun) => {
        const m = reset();
        m.state.config = config;
        m.save(root);
        const r = await call('release.configure', { changes: { gameSlug: slug }, ...(dryRun ? {} : { dryRun: false }) });
        expect(r.ok).toBe(true);
        const saved = ReleaseConfigSchema.parse(JSON.parse(readFileSync(join(root, 'release.config.json'), 'utf8')));
        expect(saved).toEqual(dryRun ? config : { ...config, gameSlug: slug });
      }));
  });
});

describe('committed release configuration', () => {
  it('is valid', () => {
    const committed: unknown = JSON.parse(readFileSync(resolve(import.meta.dirname, '..', 'release.config.json'), 'utf8'));
    expect(ReleaseConfigSchema.safeParse(committed).success).toBe(true);
  });
});
