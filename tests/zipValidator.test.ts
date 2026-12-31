import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// @ts-expect-error plain JS module
import { validateZip } from '../scripts/zip-validate.mjs';

const dir = mkdtempSync(join(tmpdir(), 'zipval-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Builds fixture ZIPs with Python's zipfile so the test does not rely on our own writer. */
function fixture(name: string, spec: object): string {
  const path = join(dir, name);
  const py = `
import json, sys, zipfile, stat
spec = json.loads(sys.argv[2])
comp = {'deflate': zipfile.ZIP_DEFLATED, 'store': zipfile.ZIP_STORED, 'bzip2': zipfile.ZIP_BZIP2}[spec.get('compression', 'deflate')]
with zipfile.ZipFile(sys.argv[1], 'w', comp) as z:
    for n, content in spec.get('files', {}).items():
        z.writestr(n, content.encode('latin1') if isinstance(content, str) else bytes(content))
    for n, target in spec.get('symlinks', {}).items():
        zi = zipfile.ZipInfo(n)
        zi.create_system = 3
        zi.external_attr = (stat.S_IFLNK | 0o777) << 16
        z.writestr(zi, target)
`;
  writeFileSync(join(dir, 'mk.py'), py);
  execFileSync('python3', [join(dir, 'mk.py'), path, JSON.stringify(spec)]);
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
