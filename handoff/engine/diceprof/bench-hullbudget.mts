import { DicePhysicsEngine, OPTIMIZED_PHYSICS_OPTIONS } from '/workspace/repos/ai_jam-spike/src/dice/physicsCore.ts';
import { setHeroDieCap } from '/workspace/repos/ai_jam-spike/src/game/core/diceFlow.ts';

const mode = process.argv[2] ?? 'budget';
const engine = new DicePhysicsEngine('main', { ...OPTIMIZED_PHYSICS_OPTIONS });
await engine.init();

function pct(a: number[], p: number) { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(s.length * p))]; }
function mean(a: number[]) { return a.reduce((x, y) => x + y, 0) / Math.max(1, a.length); }

async function run(budget: number | null, shape: 'exact' | 'standin12', ticks = 420) {
  engine.reset();
  engine.setAutoTune(false);
  setHeroDieCap(3000);
  engine.setRenderCapLimit(3000);
  const e = engine as unknown as Record<string, unknown>;
  if (budget !== null && typeof e.forceHullBudget === 'function') (e.forceHullBudget as (n: number) => void)(budget);
  if (typeof e.setHullShape === 'function') (e.setHullShape as (s: string) => void)(shape);
  const times: number[] = [];
  let settle95: number | null = null;
  let hullMax = 0;
  for (let b = 0; b < 5; b++) {
    engine.spawnDice(DicePhysicsEngine.makeSeededNFaceSpecs(400, Number(process.env.HF ?? 20), 2027 + b, 1 + b * 400), 2027 + b);
    for (let t = 0; t < (b < 4 ? 18 : ticks - 72); t++) {
      const t0 = performance.now();
      const f = engine.step();
      times.push(performance.now() - t0);
      const st = engine.getStats() as unknown as { hullBodiesActive?: number };
      if (st.hullBodiesActive !== undefined) hullMax = Math.max(hullMax, st.hullBodiesActive);
      if (settle95 === null && f.tier1Count >= 2000) {
        let s = 0; for (let i = 0; i < f.tier1Count; i++) if (f.settled[i]) s++;
        if (s >= 1900) settle95 = times.length / 60;
      }
    }
  }
  const st = engine.getStats() as unknown as { settledCount: number; hullBudget?: number; hullBodiesActive?: number };
  return { budget, shape, mean: mean(times), p95: pct(times, 0.95), max: Math.max(...times), settle95, settled: st.settledCount, hullBudget: st.hullBudget, hullMax };
}

if (mode === 'shape') {
  for (const shape of ['exact', 'standin12'] as const) {
    for (const budget of [0, 200, 400, 2000]) console.log(JSON.stringify(await run(budget, shape)));
  }
} else {
  const budgets = (process.argv[3] ?? '0,50,100,150,200,250,300,400,500,700,1000,2000').split(',').map(Number);
  for (const b of budgets) console.log(JSON.stringify(await run(b, (process.argv[4] as 'exact') ?? 'exact')));
}
