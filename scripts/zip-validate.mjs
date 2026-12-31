// Validates a ZIP for itch.io browser upload rules by reading the central directory.
// Checks: standard ZIP, stored/Deflate only, no nested archives, no symlinks,
// < 512 MiB file size, < 10,000 entries, < 2 GiB unpacked, index.html at the root.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';

export const LIMITS = {
  maxZipBytes: 512 * 1024 * 1024,
  maxEntries: 10_000,
  maxUnpackedBytes: 2 * 1024 * 1024 * 1024,
};

const ARCHIVE_EXT = /\.(zip|7z|rar|tar|gz|tgz|bz2|tbz2?|xz|txz|zst|lz4|cab|iso|jar|war|apk)$/i;

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;
const SIG_ZIP64_EOCD = 0x06064b50;
const SIG_ZIP64_LOCATOR = 0x07064b50;

function findEocd(buf) {
  const min = Math.max(0, buf.length - 22 - 0xffff);
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === SIG_EOCD) {
      const commentLen = buf.readUInt16LE(i + 20);
      if (i + 22 + commentLen === buf.length) return i;
    }
  }
  return -1;
}

function archiveMagic(data) {
  if (data.length >= 4 && data[0] === 0x50 && data[1] === 0x4b &&
      ((data[2] === 3 && data[3] === 4) || (data[2] === 5 && data[3] === 6) || (data[2] === 7 && data[3] === 8))) return 'zip';
  if (data.length >= 6 && data.subarray(0, 6).toString('latin1') === '7z\xbc\xaf\x27\x1c') return '7z';
  if (data.length >= 4 && data.subarray(0, 4).toString('latin1') === 'Rar!') return 'rar';
  if (data.length >= 2 && data[0] === 0x1f && data[1] === 0x8b) return 'gzip';
  if (data.length >= 262 && data.subarray(257, 262).toString('latin1') === 'ustar') return 'tar';
  return null;
}

export function validateZip(path, options = {}) {
  const requireIndex = options.requireIndex ?? true;
  const errors = [];
  const warnings = [];
  const buf = readFileSync(path);
  const sha256 = createHash('sha256').update(buf).digest('hex');
  const result = { path, bytes: buf.length, sha256, entries: 0, unpackedBytes: 0, errors, warnings, ok: false };

  if (buf.length >= LIMITS.maxZipBytes) errors.push(`ZIP is ${buf.length} bytes; must be under 512 MiB`);
  if (buf.length < 22 || buf.readUInt32LE(0) !== SIG_LOCAL && buf.readUInt32LE(0) !== SIG_EOCD) {
    errors.push('Not a standard ZIP file (missing local header signature)');
    return result;
  }
  const eocd = findEocd(buf);
  if (eocd < 0) {
    errors.push('Not a standard ZIP file (end of central directory not found)');
    return result;
  }
  if ((eocd >= 20 && buf.readUInt32LE(eocd - 20) === SIG_ZIP64_LOCATOR) ||
      (eocd >= 56 && buf.readUInt32LE(eocd - 56) === SIG_ZIP64_EOCD)) {
    warnings.push('ZIP64 format detected');
  }

  const diskNo = buf.readUInt16LE(eocd + 4);
  const cdDisk = buf.readUInt16LE(eocd + 6);
  if (diskNo !== 0 || cdDisk !== 0) errors.push('Multi-disk (spanned) ZIP is not allowed');
  let count = buf.readUInt16LE(eocd + 10);
  let cdSize = buf.readUInt32LE(eocd + 12);
  let cdOffset = buf.readUInt32LE(eocd + 16);

  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    const loc = eocd - 20;
    if (loc < 0 || buf.readUInt32LE(loc) !== SIG_ZIP64_LOCATOR) {
      errors.push('ZIP64 values present but ZIP64 locator missing');
      return result;
    }
    const z64 = Number(buf.readBigUInt64LE(loc + 8));
    if (z64 + 56 > buf.length || buf.readUInt32LE(z64) !== SIG_ZIP64_EOCD) {
      errors.push('ZIP64 end of central directory missing');
      return result;
    }
    count = Number(buf.readBigUInt64LE(z64 + 32));
    cdSize = Number(buf.readBigUInt64LE(z64 + 40));
    cdOffset = Number(buf.readBigUInt64LE(z64 + 48));
  }

  result.entries = count;
  if (count >= LIMITS.maxEntries) errors.push(`${count} entries; must be under 10,000`);
  if (cdOffset + cdSize > eocd) {
    errors.push('Central directory is out of bounds');
    return result;
  }

  let p = cdOffset;
  let unpacked = 0;
  let hasIndex = false;
  const names = [];
  for (let i = 0; i < count; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== SIG_CENTRAL) {
      errors.push(`Central directory entry ${i} is invalid`);
      return result;
    }
    const madeBy = buf.readUInt16LE(p + 4) >> 8;
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const compSize32 = buf.readUInt32LE(p + 20);
    const uncompSize32 = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const externalAttr = buf.readUInt32LE(p + 38);
    let localOffset = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    const extra = buf.subarray(p + 46 + nameLen, p + 46 + nameLen + extraLen);
    p += 46 + nameLen + extraLen + commentLen;
    names.push(name);

    let compSize = compSize32;
    let uncompSize = uncompSize32;
    if (uncompSize32 === 0xffffffff || compSize32 === 0xffffffff || localOffset === 0xffffffff) {
      let q = 0;
      let found = false;
      while (q + 4 <= extra.length) {
        const id = extra.readUInt16LE(q);
        const size = extra.readUInt16LE(q + 2);
        if (id === 0x0001) {
          let r = q + 4;
          if (uncompSize32 === 0xffffffff) { uncompSize = Number(extra.readBigUInt64LE(r)); r += 8; }
          if (compSize32 === 0xffffffff) { compSize = Number(extra.readBigUInt64LE(r)); r += 8; }
          if (localOffset === 0xffffffff) { localOffset = Number(extra.readBigUInt64LE(r)); r += 8; }
          found = true;
          break;
        }
        q += 4 + size;
      }
      if (!found) errors.push(`${name}: ZIP64 sizes missing`);
    }

    const isDir = name.endsWith('/');
    if (name === 'index.html') hasIndex = true;
    if (name.startsWith('/') || /^[a-zA-Z]:/.test(name) || name.split('/').includes('..')) {
      errors.push(`${name}: absolute or parent path in entry name`);
    }
    if (name.includes('\\')) warnings.push(`${name}: backslash in entry name`);

    if (method !== 0 && method !== 8) errors.push(`${name}: compression method ${method} (only stored=0 or deflate=8 allowed)`);
    if (flags & 0x1) errors.push(`${name}: encrypted entries are not allowed`);

    // Symlink: Unix host, mode bits S_IFMT == S_IFLNK (0xA000).
    const unixMode = externalAttr >>> 16;
    if ((madeBy === 3 || madeBy === 19) && (unixMode & 0xf000) === 0xa000) errors.push(`${name}: symlink`);
    if ((externalAttr & 0x400) !== 0 && madeBy === 0) warnings.push(`${name}: reparse point attribute`);

    if (!isDir) {
      unpacked += uncompSize;
      if (ARCHIVE_EXT.test(name)) errors.push(`${name}: nested archive (by extension)`);
    }

    // Inspect content for archive magic bytes.
    if (!isDir && (method === 0 || method === 8) && localOffset + 30 <= buf.length) {
      if (buf.readUInt32LE(localOffset) !== SIG_LOCAL) {
        errors.push(`${name}: local header missing`);
      } else {
        const lNameLen = buf.readUInt16LE(localOffset + 26);
        const lExtraLen = buf.readUInt16LE(localOffset + 28);
        const start = localOffset + 30 + lNameLen + lExtraLen;
        const raw = buf.subarray(start, start + compSize);
        let head = null;
        try {
          if (method === 0) head = raw.subarray(0, 512);
          else if (raw.length > 0) head = inflateRawSync(raw, { finishFlush: 2 /* Z_SYNC_FLUSH */ }).subarray(0, 512);
        } catch {
          errors.push(`${name}: could not decompress data`);
        }
        if (head) {
          const magic = archiveMagic(head);
          if (magic && !ARCHIVE_EXT.test(name)) errors.push(`${name}: nested archive (contents are ${magic})`);
          else if (magic && ARCHIVE_EXT.test(name)) { /* already reported by extension */ }
        }
      }
    }
  }

  result.unpackedBytes = unpacked;
  if (unpacked >= LIMITS.maxUnpackedBytes) errors.push(`Unpacked size ${unpacked} bytes; must be under 2 GiB`);
  if (requireIndex && !hasIndex) {
    const nested = names.find((n) => n.endsWith('/index.html'));
    errors.push(nested ? `index.html is inside "${nested}", it must be at the ZIP root` : 'index.html not found at the ZIP root');
  }
  result.ok = errors.length === 0;
  return result;
}

export function formatResult(r) {
  const lines = [
    `ZIP: ${r.path}`,
    `Size: ${r.bytes} bytes (${(r.bytes / 1024 / 1024).toFixed(2)} MiB)`,
    `Entries: ${r.entries}`,
    `Unpacked: ${r.unpackedBytes} bytes (${(r.unpackedBytes / 1024 / 1024).toFixed(2)} MiB)`,
    `SHA-256: ${r.sha256}`,
  ];
  for (const w of r.warnings) lines.push(`warning: ${w}`);
  for (const e of r.errors) lines.push(`error: ${e}`);
  lines.push(r.ok ? 'PASS' : 'FAIL');
  return lines.join('\n');
}
