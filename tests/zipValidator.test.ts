import { afterAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';
// @ts-expect-error plain JS module
import { validateZip } from '../scripts/zip-validate.mjs';

const dir = mkdtempSync(join(tmpdir(), 'zipval-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

interface FixtureSpec {
  compression?: 'deflate' | 'store' | 'bzip2';
  files: Record<string, string | number[]>;
  symlinks?: Record<string, string>;
}

/** Builds fixture ZIPs independently of the packaging script's writer. */
function fixture(name: string, spec: FixtureSpec): string {
  const path = join(dir, name);
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  const entries: { name: string; data: Buffer; link: boolean }[] = [];
  for (const [n, content] of Object.entries(spec.files)) {
    entries.push({ name: n, data: typeof content === 'string' ? Buffer.from(content, 'latin1') : Buffer.from(content), link: false });
  }
  for (const [n, target] of Object.entries(spec.symlinks ?? {})) {
    entries.push({ name: n, data: Buffer.from(target), link: true });
  }
  for (const e of entries) {
    const filename = Buffer.from(e.name);
    const mode = spec.compression ?? 'deflate';
    const method = mode === 'store' ? 0 : mode === 'bzip2' ? 12 : 8;
    const body = mode === 'deflate' ? deflateRawSync(e.data) : e.data;
    const crc = crc32(e.data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(e.data.length, 22);
    local.writeUInt16LE(filename.length, 26);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE((3 << 8) | 20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(e.data.length, 24);
    central.writeUInt16LE(filename.length, 28);
    central.writeUInt32LE(((e.link ? 0o120777 : 0o100644) << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);

    locals.push(local, filename, body);
    centrals.push(central, filename);
    offset += local.length + filename.length + body.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  writeFileSync(path, Buffer.concat([...locals, cd, eocd]));
  return path;
}

describe('ZIP validator', () => {
  it('accepts a standard deflated ZIP with index.html at the root', () => {
    const r = validateZip(fixture('good.zip', { files: { 'index.html': '<html></html>', 'assets/a.js': 'console.log(1)'.repeat(50) } }));
    expect(r.errors).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.entries).toBe(2);
    expect(r.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('accepts stored entries', () => {
    const r = validateZip(fixture('stored.zip', { compression: 'store', files: { 'index.html': 'x' } }));
    expect(r.ok).toBe(true);
  });

  it('rejects other compression methods', () => {
    const r = validateZip(fixture('bz2.zip', { compression: 'bzip2', files: { 'index.html': 'x'.repeat(100) } }));
    expect(r.ok).toBe(false);
    expect(r.errors.join(' ')).toMatch(/compression method 12/);
  });

  it('rejects nested archives by extension and by content', () => {
    const byExt = validateZip(fixture('nested-ext.zip', { files: { 'index.html': 'x', 'data/inner.zip': 'whatever' } }));
    expect(byExt.errors.join(' ')).toMatch(/nested archive/);
    const byMagic = validateZip(fixture('nested-magic.zip', { files: { 'index.html': 'x', 'blob.bin': [0x50, 0x4b, 3, 4, 0, 0, 0, 0] } }));
    expect(byMagic.errors.join(' ')).toMatch(/contents are zip/);
  });

  it('rejects symlinks', () => {
    const r = validateZip(fixture('link.zip', { files: { 'index.html': 'x' }, symlinks: { 'link': 'index.html' } }));
    expect(r.ok).toBe(false);
    expect(r.errors.join(' ')).toMatch(/symlink/);
  });

  it('rejects index.html that is not at the root', () => {
    const r = validateZip(fixture('sub.zip', { files: { 'game/index.html': 'x' } }));
    expect(r.ok).toBe(false);
    expect(r.errors.join(' ')).toMatch(/ZIP root/);
  });

  it('rejects files that are not ZIPs', () => {
    const p = join(dir, 'not.zip');
    writeFileSync(p, 'hello world, definitely not a zip file');
    const r = validateZip(p);
    expect(r.ok).toBe(false);
  });
});
