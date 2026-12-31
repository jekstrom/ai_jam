#!/usr/bin/env node
// Builds the browser export and writes dist-zip/<name>-<version>.zip with index.html at the root,
// then validates it. Uses a small built-in ZIP writer (stored/deflate only), so no zip CLI is needed.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync, rmSync, lstatSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { validateZip, formatResult } from './zip-validate.mjs';

// --root <dir> packages another workspace (for example a sandbox); default is the toolchain's own repo.
const rootIdx = process.argv.indexOf('--root');
const root = rootIdx >= 0 && process.argv[rootIdx + 1] ? resolve(process.argv[rootIdx + 1]) : resolve(new URL('..', import.meta.url).pathname);
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const dist = join(root, 'dist');
const outDir = join(root, 'dist-zip');

const crcTable = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function dosDateTime(d) {
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const date = ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return { time, date };
}

function walk(dir, out = []) {
  for (const entry of readdirSync(dir).sort()) {
    const full = join(dir, entry);
    const st = lstatSync(full);
    if (st.isSymbolicLink()) throw new Error(`Refusing to package symlink: ${full}`);
    if (st.isDirectory()) walk(full, out);
    else if (st.isFile()) out.push(full);
  }
  return out;
}

export function writeZip(files, outPath) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const f of files) {
    const data = readFileSync(f.path);
    const name = Buffer.from(f.name, 'utf8');
    const crc = crc32(data);
    const deflated = deflateRawSync(data, { level: 9 });
    const useDeflate = deflated.length < data.length;
    const body = useDeflate ? deflated : data;
    const method = useDeflate ? 8 : 0;
    const { time, date } = dosDateTime(statSync(f.path).mtime);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, name, body);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE((3 << 8) | 20, 4); // made by Unix
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(date, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(((0o100644 << 16) >>> 0), 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += local.length + name.length + body.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  writeFileSync(outPath, Buffer.concat([...locals, cd, eocd]));
}

const skipBuild = process.argv.includes('--skip-build');
if (!skipBuild) {
  execFileSync('npm', ['run', 'build'], { cwd: root, stdio: 'inherit' });
}

// Relative asset paths: Vite base './'. Fail loudly if absolute paths slipped in.
const indexHtml = readFileSync(join(dist, 'index.html'), 'utf8');
if (/(src|href)="\/(?!\/)/.test(indexHtml)) {
  console.error('dist/index.html has absolute asset paths; set base: "./" in vite.config.ts');
  process.exit(1);
}

const files = walk(dist).map((p) => ({ path: p, name: relative(dist, p).split(sep).join('/') }));
rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });
const zipPath = join(outDir, `${pkg.name}-${pkg.version}.zip`);
writeZip(files, zipPath);

const r = validateZip(zipPath);
console.log(formatResult(r));
if (!r.ok) process.exit(1);

// Cross-check with the system unzip if present.
try {
  execFileSync('unzip', ['-tqq', zipPath], { stdio: 'inherit' });
  console.log('unzip -t: OK');
} catch (e) {
  if (e.code !== 'ENOENT') { console.error('unzip -t failed'); process.exit(1); }
}
