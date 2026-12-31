#!/usr/bin/env node
// Installs the pinned official itch.io butler into ~/.local (or --dir <directory>).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readlinkSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const pinned = {
  platform: 'linux-x64',
  url: 'https://broth.itch.zone/butler/linux-amd64/15.32.0/archive/default',
  sha256: '2335971394ef6596f95ded0833e85ee28755e13761716ef4c91d6b11f69162f5',
};

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  let base = join(homedir(), '.local');
  if (args.length === 2 && args[0] === '--dir' && args[1]) base = resolve(args[1]);
  else if (args.length !== 0) throw new Error('Usage: node tools/release/installButler.ts [--dir <prefix>]');
  if (process.platform + '-' + process.arch !== pinned.platform) {
    throw new Error('This installer supports ' + pinned.platform + ' only. Install butler from https://itch.io/docs/butler/installing.html');
  }
  const response = await fetch(pinned.url, { signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new Error('butler download failed with HTTP ' + String(response.status));
  const data = Buffer.from(await response.arrayBuffer());
  const actual = createHash('sha256').update(data).digest('hex');
  if (actual !== pinned.sha256) throw new Error('butler download checksum mismatch: ' + actual);

  const temp = mkdtempSync(join(tmpdir(), 'butler-install-'));
  try {
    const archive = join(temp, 'butler.zip');
    writeFileSync(archive, data);
    const dest = join(base, 'opt', 'butler');
    mkdirSync(dest, { recursive: true });
    execFileSync('unzip', ['-oq', archive, '-d', dest], { stdio: 'inherit' });
    const binary = join(dest, 'butler');
    chmodSync(binary, 0o755);
    const binDir = join(base, 'bin');
    mkdirSync(binDir, { recursive: true });
    const link = join(binDir, 'butler');
    let present = true;
    try { lstatSync(link); } catch { present = false; }
    if (present) {
      if (!lstatSync(link).isSymbolicLink() || readlinkSync(link) !== binary) {
        throw new Error('Refusing to replace existing ' + link);
      }
      unlinkSync(link);
    }
    symlinkSync(binary, link);
    const version = execFileSync(link, ['-V'], { encoding: 'utf8' }).trim();
    process.stdout.write(JSON.stringify({ ok: true, binary: link, binDir, version }, null, 2) + '\n');
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

await main();
