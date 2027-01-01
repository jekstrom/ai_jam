/**
 * Measures zero-GC allocation (via V8 HeapProfiler.startSampling) and solver CPU cost
 * at 1, 20, and 100 warrior characters.
 */
import { readFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { join, resolve } from 'node:path';
import { Session } from 'node:inspector/promises';
import { ClipSchema } from '../src/anim/clipSchema.ts';
import { RigPlayer } from '../src/anim/player.ts';
import { RigSchema } from '../src/anim/rigSchema.ts';
import { compileClip, compileRig } from '../src/anim/solver.ts';

interface SampleNode {
  selfSize: number;
  children: SampleNode[];
}

const repoRoot = resolve(import.meta.dirname, '..');
const rigDef = RigSchema.parse(JSON.parse(readFileSync(join(repoRoot, 'content/rigs/warrior.rig.json'), 'utf8')));
const rig = compileRig(rigDef);
const clipIds = ['idle', 'walk', 'attack', 'hurt', 'die', 'pickup'] as const;
const clips = clipIds.map((id) =>
  compileClip(ClipSchema.parse(JSON.parse(readFileSync(join(repoRoot, `content/anims/warrior/${id}.anim.json`), 'utf8'))), rigDef, rig),
);

function benchCount(count: number, frames: number): { count: number; totalMsPerFrame: number; perCharUs: number } {
  const players: RigPlayer[] = [];
  for (let i = 0; i < count; i++) {
    const p = new RigPlayer(rig, clips);
    p.play(clipIds[i % clipIds.length], 0);
    if (i % 3 === 0) p.play(clipIds[(i + 1) % clipIds.length], 0.25); // exercise active crossfading too
    players.push(p);
  }
  // Warmup
  for (let f = 0; f < 200; f++) {
    for (let i = 0; i < count; i++) players[i].update(1 / 60);
  }
  const t0 = performance.now();
  for (let f = 0; f < frames; f++) {
    for (let i = 0; i < count; i++) players[i].update(1 / 60);
  }
  const elapsedMs = performance.now() - t0;
  const totalMsPerFrame = elapsedMs / frames;
  const perCharUs = (totalMsPerFrame * 1000) / count;
  return { count, totalMsPerFrame, perCharUs };
}

const session = new Session();
session.connect();

async function measureAllocBytesPerFrame(): Promise<number> {
  const player = new RigPlayer(rig, clips);
  player.play('walk');
  // Warmup JIT
  for (let i = 0; i < 20000; i++) player.update(1 / 60);
  await new Promise<void>((r) => setTimeout(r, 80));

  const windows: number[] = [];
  const iterations = 10_000;
  for (let w = 0; w < 3; w++) {
    await new Promise<void>((r) => setTimeout(r, 50));
    await session.post('HeapProfiler.startSampling', {
      samplingInterval: 512,
      includeObjectsCollectedByMajorGC: true,
      includeObjectsCollectedByMinorGC: true,
    });
    for (let i = 0; i < iterations; i++) player.update(1 / 60);
    const { profile } = (await session.post('HeapProfiler.stopSampling')) as { profile: { head: SampleNode } };
    let total = 0;
    const stack = [profile.head];
    while (stack.length > 0) {
      const node = stack.pop()!;
      total += node.selfSize;
      for (const c of node.children) stack.push(c);
    }
    windows.push(Math.round(total / iterations));
  }
  return Math.min(...windows);
}

const cpuModel = cpus()[0]?.model ?? 'unknown CPU';
const results = [benchCount(1, 5000), benchCount(20, 2000), benchCount(100, 1000)];
const allocBytes = await measureAllocBytesPerFrame();
session.disconnect();

console.log(JSON.stringify({
  hardware: `${cpuModel} (${cpus().length} cores, software rendering)`,
  zeroGcBytesPerFrame: allocBytes,
  benchmarks: results.map((r) => ({
    characters: r.count,
    totalMsPerFrame: Number(r.totalMsPerFrame.toFixed(4)),
    perCharacterUs: Number(r.perCharUs.toFixed(2)),
  })),
}, null, 2));
