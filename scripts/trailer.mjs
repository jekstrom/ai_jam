#!/usr/bin/env node
// Trailer helpers built on ffmpeg/ffprobe. See docs/TRAILER.md.
//   node scripts/trailer.mjs convert <in.webm> [out.mp4]   -> 1920x1080 H.264/AAC MP4, 60 fps
//   node scripts/trailer.mjs duration <file...>            -> duration of each clip
//   node scripts/trailer.mjs check --gameplay <clip...> [--other <clip...>]
//        verifies total >= 60 s and unedited gameplay >= 30 s
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';

function need(tool) {
  const r = spawnSync(tool, ['-version'], { stdio: 'ignore' });
  if (r.error) {
    console.error(`${tool} not found. Install ffmpeg (Debian/Ubuntu: sudo apt-get install ffmpeg).`);
    process.exit(2);
  }
}

export function probeDuration(file) {
  need('ffprobe');
  const out = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file], { encoding: 'utf8' }).trim();
  const d = Number(out);
  if (Number.isFinite(d)) return d;
  // MediaRecorder WebM files often carry no duration header; use the last packet timestamp instead.
  const pk = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'packet=pts_time,duration_time', '-of', 'csv=p=0', file], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).trim().split('\n');
  const last = pk[pk.length - 1]?.split(',') ?? [];
  const end = Number(last[0]) + (Number(last[1]) || 0);
  if (!Number.isFinite(end) || end <= 0) throw new Error(`Could not read duration of ${file}`);
  return end;
}

export function convert(input, output) {
  need('ffmpeg');
  execFileSync('ffmpeg', [
    '-y', '-i', input,
    '-vf', 'scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2,fps=60,format=yuv420p',
    '-c:v', 'libx264', '-preset', 'slow', '-crf', '18',
    '-c:a', 'aac', '-b:a', '192k',
    '-movflags', '+faststart',
    output,
  ], { stdio: ['ignore', 'ignore', 'inherit'] });
}

export function checkTrailer(gameplay, other) {
  const g = gameplay.map((f) => ({ f, d: probeDuration(f) }));
  const o = other.map((f) => ({ f, d: probeDuration(f) }));
  const gameplaySeconds = g.reduce((a, c) => a + c.d, 0);
  const total = gameplaySeconds + o.reduce((a, c) => a + c.d, 0);
  return { clips: [...g, ...o], gameplaySeconds, total, okTotal: total >= 60, okGameplay: gameplaySeconds >= 30 };
}

import { pathToFileURL } from 'node:url';
const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
const [cmd, ...rest] = process.argv.slice(2);
if (isMain) try {
  if (cmd === 'convert') {
    const [input, output] = rest;
    if (!input) throw new Error('Usage: trailer convert <in.webm> [out.mp4]');
    if (!existsSync(input)) throw new Error(`No such file: ${input}`);
    const out = output ?? input.replace(/\.[^.]+$/, '') + '-1080p.mp4';
    convert(input, out);
    console.log(`Wrote ${out} (${probeDuration(out).toFixed(2)} s)`);
  } else if (cmd === 'duration') {
    if (rest.length === 0) throw new Error('Usage: trailer duration <file...>');
    for (const f of rest) console.log(`${probeDuration(f).toFixed(2)} s  ${f}`);
  } else if (cmd === 'check') {
    const gameplay = [];
    const other = [];
    let bucket = null;
    for (const a of rest) {
      if (a === '--gameplay') bucket = gameplay;
      else if (a === '--other') bucket = other;
      else if (bucket) bucket.push(a);
      else throw new Error('Usage: trailer check --gameplay <clip...> [--other <clip...>]');
    }
    if (gameplay.length === 0) throw new Error('Give at least one --gameplay clip');
    const r = checkTrailer(gameplay, other);
    for (const c of r.clips) console.log(`${c.d.toFixed(2)} s  ${c.f}`);
    console.log(`Total: ${r.total.toFixed(2)} s (need >= 60) ${r.okTotal ? 'OK' : 'TOO SHORT'}`);
    console.log(`Unedited gameplay: ${r.gameplaySeconds.toFixed(2)} s (need >= 30) ${r.okGameplay ? 'OK' : 'TOO SHORT'}`);
    process.exit(r.okTotal && r.okGameplay ? 0 : 1);
  } else {
    console.log('Usage:\n  npm run trailer -- convert <in.webm> [out.mp4]\n  npm run trailer -- duration <file...>\n  npm run trailer -- check --gameplay <clip...> [--other <clip...>]');
    process.exit(cmd ? 2 : 0);
  }
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
}
