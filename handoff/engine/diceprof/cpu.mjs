
import { Session } from 'node:inspector/promises';
const { DicePhysicsEngine } = await import(process.argv[2]);
const e = new DicePhysicsEngine('main');
await e.init(); e.setAutoTune(false); e.setHeroDieCap(3000);
const specs = DicePhysicsEngine.makeSeededSpecs(2000,2027);
const session=new Session();session.connect();
const variant=process.argv[3]||'base';
if(process.argv[4]!=='noprof'){
 await session.post('Profiler.enable');
 await session.post('Profiler.setSamplingInterval',{interval:500});
 await session.post('Profiler.start');
}
const sim=[],full=[];
let wakes=0;
const bursts=variant==='many'?40:5;
const interval=variant==='many'?2:18;
const per=Math.ceil(2000/bursts);
for(let i=0;i<240;i++){
 if(i%interval===0 && i/interval<bursts){
  const k=i/interval;
  e.spawnDice(specs.slice(k*per,(k+1)*per),2027+k*97,3000);
 }
 if(variant==='fixed'){
   for(const d of e.dies){
     if(d.settled && !d.converted){
       d.body.setBodyType(e.rapier.RigidBodyType.Fixed,false);
       d.converted=true;
     }
   }
 }
 const t=performance.now();
 const f=e.step();
 full.push(performance.now()-t);sim.push(f.stepMs);
}
const sum=a=>{const s=[...a].sort((x,y)=>x-y);return [a.reduce((x,y)=>x+y,0)/a.length,s[Math.floor(s.length*.95)],s.at(-1)].map(x=>x.toFixed(2)).join('/')};
console.log(variant,'sim',sum(sim),'full',sum(full),'last30',sum(sim.slice(-30)),'settled',e.dies.filter(d=>d.settled).length,'colliders',e.world?.colliders?.len());
if(process.argv[4]!=='noprof'){
 const {profile}=await session.post('Profiler.stop');
 const counts=new Map();
 const byId=new Map(profile.nodes.map(n=>[n.id,n]));
 for(const s of profile.samples){
  const n=byId.get(s);const c=n.callFrame;
  const k=(c.functionName||'(anon)')+' @'+(c.url.split('/').pop()||c.url)+':'+(c.lineNumber+1);
  counts.set(k,(counts.get(k)||0)+1);
 }
 for(const [k,v] of [...counts].sort((a,b)=>b[1]-a[1]).slice(0,35)) console.log((100*v/profile.samples.length).toFixed(1),k);
}
