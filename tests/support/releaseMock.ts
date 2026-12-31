import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { crc32 } from 'node:zlib';
import type { ReleaseDeps } from '../../tools/release/deps.ts';
import type { ReleaseConfig } from '../../tools/release/schemas.ts';

export function makeZip(name: string, content: Buffer): Buffer {
  const filename = Buffer.from(name);
  const crc = crc32(content);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(content.length, 18);
  local.writeUInt32LE(content.length, 22);
  local.writeUInt16LE(filename.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(content.length, 20);
  central.writeUInt32LE(content.length, 24);
  central.writeUInt16LE(filename.length, 28);
  const centralOffset = local.length + filename.length + content.length;
  const centralSize = central.length + filename.length;
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(centralOffset, 16);
  return Buffer.concat([local, filename, content, central, filename, end]);
}

export interface MockPage {
  channels: { name: string; uploadId: number; pending?: boolean }[];
  uploads: { id: number; filename: string; channel_name: string; size: number; type: string }[];
  type: string;
  minPrice: number;
  createdAt: string;
}

export function createReleaseMock() {
  const state = {
    config: {
      schemaVersion: 1,
      itchUser: 'test-user',
      gameSlug: 'test-game',
      channel: 'html5',
      uploadPolicy: { mode: 'single-upload', maxUploads: 1, allowReplaceSameChannel: true },
      viewport: { width: 960, height: 540 },
    } as ReleaseConfig,
    page: { channels: [], uploads: [], type: 'html', minPrice: 0, createdAt: '2027-01-02T00:00:00Z' } as MockPage,
    key: 'mock-butler-key-do-not-leak' as string | undefined,
    account: 'test-user',
    butlerInstalled: true,
    zip: makeZip('index.html', Buffer.from('<!doctype html>')),
    buildFails: false,
    statusFails: false,
    uploadsApiFails: false,
    pushFails: false,
    afterBuild: null as null | (() => void),
    builds: 0,
    pushes: [] as { args: string[]; bytes: Buffer }[],
    calls: [] as string[],
  };

  const deps: ReleaseDeps = {
    findButler: () => state.butlerInstalled ? '/mock/butler' : null,
    getKey: () => state.key,
    now: () => new Date('2027-01-03T00:00:00Z'),
    gitCommit: () => null,
    async buildAndPackage(root) {
      state.builds++;
      if (state.buildFails) return { code: 1, stdout: '', stderr: 'mock build failure' };
      const p = join(root, 'dist-zip', 'test-game-1.0.0.zip');
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, state.zip);
      state.afterBuild?.();
      return { code: 0, stdout: '', stderr: '' };
    },
    async runButler(_binary, args, _root, key) {
      state.calls.push('butler ' + args.join(' '));
      if (args.includes('-V')) return { code: 0, stdout: 'v15.32.0', stderr: '' };
      if (args.includes('status')) {
        if (state.statusFails) {
          return { code: 1, stdout: JSON.stringify({ type: 'error', message: 'mock status failure ' + String(key) }), stderr: '' };
        }
        const channels = state.page.channels.map((c) => ({
          name: c.name,
          tags: '',
          uploadId: c.uploadId,
          ...(c.pending ? { pending: { id: 99, state: 'queued', version: 2, userVersion: '' } } : {}),
        }));
        return { code: 0, stdout: JSON.stringify({ type: 'result', value: { target: args.at(-1), channels } }), stderr: '' };
      }
      if (args[0] === 'push' && args[1]) {
        state.pushes.push({ args: [...args], bytes: readFileSync(args[1]) });
        if (state.pushFails) return { code: 1, stdout: '', stderr: 'mock push failure ' + String(key) };
        if (state.page.channels.length === 0) {
          state.page.channels.push({ name: state.config.channel, uploadId: 1 });
          state.page.uploads.push({ id: 1, filename: 'game.zip', channel_name: state.config.channel, size: state.zip.length, type: 'default' });
        }
        return { code: 0, stdout: '', stderr: '' };
      }
      throw new Error('Unexpected butler command: ' + args.join(' '));
    },
    async fetchJson(path, key) {
      state.calls.push('GET ' + path);
      if (!state.key || key !== state.key) throw new Error('bad key');
      if (path === '/profile') return { user: { username: state.account, id: 1 } };
      if (path === '/profile/games') {
        return {
          games: [{
            id: 10,
            url: 'https://' + state.config.itchUser + '.itch.io/' + String(state.config.gameSlug),
            type: state.page.type,
            min_price: state.page.minPrice,
            created_at: state.page.createdAt,
          }],
        };
      }
      if (path === '/games/10/uploads') {
        if (state.uploadsApiFails) throw new Error('mock uploads failure ' + key);
        return { uploads: state.page.uploads.length === 0 ? {} : state.page.uploads };
      }
      throw new Error('Unexpected API path: ' + path);
    },
  };

  function save(root: string): void {
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, 'release.config.json'), JSON.stringify(state.config));
    writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'test-game', version: '1.0.0' }));
  }

  return { state, deps, save };
}
