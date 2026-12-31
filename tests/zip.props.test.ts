/** Property tests for the itch.io ZIP validator. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, it } from 'vitest';
import { crc32, deflateRawSync } from 'node:zlib';
import * as fc from 'fast-check';
// @ts-expect-error plain JS module
import { validateZip } from '../scripts/zip-validate.mjs';
import { check } from './support/params.ts';

const dir = mkdtempSync(join(tmpdir(), 'zipval-props-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let counter = 0;

interface Entry { name: string; data: Buffer; method: number; symlink?: boolean }

function build(entries: Entry[]): string {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const filename = Buffer.from(e.name);
    const body = e.method === 8 ? deflateRawSync(e.data) : e.data;
    const crc = crc32(e.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(e.method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(e.data.length, 22);
    local.writeUInt16LE(filename.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE((3 << 8) | 20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(e.method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(e.data.length, 24);
    central.writeUInt16LE(filename.length, 28);
    central.writeUInt32LE(((e.symlink ? 0o120777 : 0o100644) << 16) >>> 0, 38);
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
  const path = join(dir, `f${counter++}.zip`);
  writeFileSync(path, Buffer.concat([...locals, cd, eocd]));
  return path;
}

type Result = { ok: boolean; errors: string[]; entries: number; sha256: string; bytes: number };
const seg = fc.stringMatching(/^[a-z][a-z0-9]{0,5}$/);
const fileArb = fc.record({
  name: fc.tuple(fc.array(seg.filter((s) => s !== 'index'), { maxLength: 2 }), seg).map(([dirs, base]) => [...dirs, base + '.txt'].join('/')),
  data: fc.uint8Array({ maxLength: 200 }).map((u) => Buffer.from(u)),
  method: fc.constantFrom(0, 8),
});

describe('ZIP validator properties', () => {
  it('accepts stored or deflated archives with index.html at the root, and reports entry count and sha256', async () => {
    await check('zip.accepts', fc.property(fc.array(fileArb, { maxLength: 6 }), fc.constantFrom(0, 8), fc.string({ maxLength: 40 }), (files, method, html) => {
      const uniq = files.filter((f, i) => files.findIndex((g) => g.name === f.name) === i);
      const r = validateZip(build([{ name: 'index.html', data: Buffer.from(html), method }, ...uniq])) as Result;
      return r.ok && r.errors.length === 0 && r.entries === uniq.length + 1 && /^[0-9a-f]{64}$/.test(r.sha256);
    }));
  });

  it('rejects compression methods other than stored and deflate', async () => {
    await check('zip.method', fc.property(fc.integer({ min: 1, max: 99 }).filter((m) => m !== 8), (method) => {
      const r = validateZip(build([{ name: 'index.html', data: Buffer.from('x'.repeat(20)), method }])) as Result;
      return !r.ok && r.errors.some((e) => e.includes(`compression method ${method}`));
    }));
  });

  it('rejects nested archives by extension and by content', async () => {
    await check('zip.nested', fc.property(seg, fc.constantFrom('.zip', '.7z', '.tar', '.gz', '.jar'), fc.boolean(), (base, ext, byMagic) => {
      const nested: Entry = byMagic
        ? { name: `${base}.bin`, data: Buffer.from([0x50, 0x4b, 3, 4, 0, 0, 0, 0]), method: 0 }
        : { name: `data/${base}${ext}`, data: Buffer.from('whatever'), method: 8 };
      const r = validateZip(build([{ name: 'index.html', data: Buffer.from('x'), method: 8 }, nested])) as Result;
      return !r.ok && r.errors.some((e) => e.includes('nested archive'));
    }));
  });

  it('rejects symlinks', async () => {
    await check('zip.symlink', fc.property(seg, fc.constantFrom(0, 8), (base, method) => {
      const r = validateZip(build([{ name: 'index.html', data: Buffer.from('x'), method: 8 }, { name: base, data: Buffer.from('index.html'), method, symlink: true }])) as Result;
      return !r.ok && r.errors.some((e) => e.includes('symlink'));
    }));
  });

  it('rejects archives whose index.html is missing or not at the root', async () => {
    await check('zip.index', fc.property(fc.array(seg, { minLength: 1, maxLength: 2 }), fc.boolean(), (dirs, missing) => {
      const files: Entry[] = missing ? [{ name: 'readme.txt', data: Buffer.from('x'), method: 8 }] : [{ name: [...dirs, 'index.html'].join('/'), data: Buffer.from('x'), method: 8 }];
      const r = validateZip(build(files)) as Result;
      return !r.ok && r.errors.some((e) => e.includes('index.html'));
    }));
  });

  it('rejects arbitrary non-ZIP bytes and truncated archives without throwing', async () => {
    await check('zip.garbage', fc.property(fc.uint8Array({ maxLength: 300 }), fc.boolean(), (bytes, truncate) => {
      const path = join(dir, `g${counter++}.bin`);
      let buf = Buffer.from(bytes);
      if (truncate) {
        const full = build([{ name: 'index.html', data: Buffer.from('hello world'), method: 8 }]);
        const src = readFileSync(full);
        buf = src.subarray(0, buf.length % Math.max(1, src.length));
      } else if (buf.length >= 4 && buf.readUInt32LE(0) === 0x04034b50) {
        buf = Buffer.concat([Buffer.from([0]), buf]);
      }
      writeFileSync(path, buf);
      try {
        const r = validateZip(path) as Result;
        return typeof r.ok === 'boolean' && Array.isArray(r.errors) && (r.ok || r.errors.length > 0);
      } catch {
        return false;
      }
    }));
  });
});
