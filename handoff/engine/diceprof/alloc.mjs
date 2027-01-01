
import { Session } from 'node:inspector/promises';
import { writeFileSync } from 'node:fs';
const { DicePhysicsEngine } = await import(process.argv[2]);
const e = new DicePhysicsEngine('main');
await e.init();
e.setAutoTune(false);
e.setHeroDieCap(3000);
const specs = DicePhysicsEngine.makeSeededSpecs(2000, 2027);
for (let k=0;k<5;k++) e.spawnDice(specs.slice(k*400,(k+1)*400),2027+k*97,3000);
const mode=process.argv[3]||'settled';
for(let i=0;i<(mode==='settled'?240:3);i++) e.step();

const bodies=e.dies.map(d=>d.body);
const v={x:0,y:0,z:0}, q={x:0,y:0,z:0,w:0};
let sink=0;
function readsNew(){
 for(let i=0;i<bodies.length;i++){
  const b=bodies[i];
  const p=b.translation(), r=b.rotation(), l=b.linvel(), a=b.angvel();
  sink+=p.x+r.x+l.x+a.x;
 }
}
function readsOut(){
 for(let i=0;i<bodies.length;i++){
  const b=bodies[i];
  b.translation(v); sink+=v.x;
  b.rotation(q); sink+=q.x;
  b.linvel(v); sink+=v.x;
  b.angvel(v); sink+=v.x;
 }
}
function sleeps(){for(let i=0;i<bodies.length;i++) if(bodies[i].isSleeping()) sink++;}
const fns={engine:()=>e.step(),world:()=>e.world.step(),readsNew,readsOut,sleeps};

for(let w=0;w<5;w++) for(const f of Object.values(fns)) f();

const session=new Session(); session.connect();
for(const [name,f] of Object.entries(fns)){
 if(name==='readsNew'||name==='readsOut'){}
 await session.post('HeapProfiler.startSampling',{samplingInterval:1024,includeObjectsCollectedByMajorGC:true,includeObjectsCollectedByMinorGC:true});
 const t0=performance.now();
 let heap=0;
 const N=40;
 for(let i=0;i<N;i++){
   const h=process.memoryUsage().heapUsed;
   f();
   const d=process.memoryUsage().heapUsed-h;
   if(d>=0) heap+=d;
 }
 const ms=(performance.now()-t0)/N;
 const {profile}=await session.post('HeapProfiler.stopSampling');
 const agg=new Map();
 let total=0;
 function walk(n){
   const cf=n.callFrame;
   const key=cf.functionName+':'+cf.lineNumber+':'+cf.columnNumber+' '+cf.url.split('/').pop();
   if(n.selfSize){agg.set(key,(agg.get(key)||0)+n.selfSize);total+=n.selfSize;}
   for(const c of n.children) walk(c);
 }
 walk(profile.head);
 console.log('==',name,'ms',ms.toFixed(3),'sampled KB/frame',(total/N/1024).toFixed(2),'heap KB',(heap/N/1024).toFixed(2));
 for(const [k,val] of [...agg].sort((a,b)=>b[1]-a[1]).slice(0,14)) console.log(' ',(val/N/1024).toFixed(2),k);
}
console.log('sink',sink);
