
import { PerformanceObserver, performance } from 'node:perf_hooks';
import { writeFileSync } from 'node:fs';

const mod = await import(process.argv[2] || '/tmp/diceprof/engine.mjs');
const { DicePhysicsEngine } = mod;
const n = Number(process.argv[3] || 2000);
const bursts = Number(process.argv[4] || 5);
const interval = Number(process.argv[5] || 18);

const e = new DicePhysicsEngine('main');
await e.init();
e.setAutoTune(false);
e.setHeroDieCap(3000);
e.reset();

let gc = [];
let tick = -1;
const obs = new PerformanceObserver((list) => { for (const x of list.getEntries()) gc.push(x); });
obs.observe({ entryTypes: ['gc'] });

const specs = DicePhysicsEngine.makeSeededSpecs(n, 2027);
const per = Math.ceil(n / bursts);
const rows = [];
let wakes = 0;
let wasSettled = new Set();

for (let i = 0; i < 240; i++) {
  const a = performance.now();
  let spawned = 0;
  if (i % interval === 0 && i / interval < bursts) {
    const k = i / interval;
    const chunk = specs.slice(k * per, (k + 1) * per);
    e.spawnDice(chunk, 2027 + k * 97, 3000);
    spawned = chunk.length;
  }
  const b = performance.now();
  const h0 = process.memoryUsage().heapUsed;
  const f = e.step();
  const c = performance.now();
  const h1 = process.memoryUsage().heapUsed;
  let w = 0;
  let awake = 0;
  for (const d of e.dies) {
    const asleep = d.body.isSleeping();
    if (!asleep) awake++;
    if (d.settled && !asleep) w++;
  }
  wakes += w;
  rows.push({ i, a, b, c, spawned, spawn: +(b-a).toFixed(3), full: +(c-b).toFixed(3), sim: +f.stepMs.toFixed(3), count: f.tier1Count, sleeping: f.sleepingCount, settled: [...e.dies].filter(d=>d.settled).length, newly: f.newlySettledCount, awake, w, heap: h1-h0 });
}
await new Promise(r => setTimeout(r, 100));
for (const g of gc) {
  const r = rows.find(r => g.startTime >= r.a - 0.01 && g.startTime <= r.c + 0.01);
  if (r) { r.gc = +((r.gc || 0) + g.duration).toFixed(3); r.gcKinds = [...(r.gcKinds||[]), g.detail?.kind]; }
  else console.log('gc outside', g.duration);
}
const sum = (arr) => {
 const s=[...arr].sort((a,b)=>a-b);
 return {mean:+(arr.reduce((a,b)=>a+b,0)/arr.length).toFixed(3),p95:+s[Math.floor(s.length*.95)].toFixed(3),max:+s[s.length-1].toFixed(3)};
};
console.log(JSON.stringify({n,bursts,interval,sim:sum(rows.map(r=>r.sim)),full:sum(rows.map(r=>r.full)),total:sum(rows.map(r=>r.spawn+r.full)),wakes,gcCount:gc.length,gcMs:gc.reduce((a,g)=>a+g.duration,0)}));
writeFileSync('/tmp/diceprof/rows-'+n+'-'+bursts+'-'+interval+'.json',JSON.stringify(rows));
if (!process.env.QUIET) {
 console.log('tick spawnMs sim full count sleeping settled newly heapKB gc');
 for (const r of rows) {
   if (r.i % 6 === 0 || r.spawned) console.log([r.i,r.spawn,r.sim,r.full,r.count,r.sleeping,r.settled,r.newly,Math.round(r.heap/1024),r.gc||0].join(' '));
 }
 console.log('GC ticks', rows.filter(r=>r.gc).map(r=>[r.i,r.gc,r.sim,r.full].join(':')).join(' '));
}
