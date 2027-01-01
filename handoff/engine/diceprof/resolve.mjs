import cp from 'node:child_process';
import fs from 'node:fs';
const get=(n)=>cp.execFileSync('git',['show',':'+n+':content/assets/manifest.json'],{encoding:'utf8'});
const mine=JSON.parse(get(3));
const raw=get(2);
const up=JSON.parse(raw);
console.log('roundtrip',JSON.stringify(up,null,2)+'\n'===raw);
const mineMap=new Map(mine.assets.map(a=>[a.id,a]));
up.assets=up.assets.map(a=>{
 const m=mineMap.get(a.id);
 if((m && m.preload===false) || a.path.startsWith('docs/')) {
   const out={};
   for(const [k,v] of Object.entries(a)){
     out[k]=v;
     if(k==='path') out.preload=false;
   }
   return out;
 }
 return a;
});
fs.writeFileSync('content/assets/manifest.json',JSON.stringify(up,null,2)+'\n');
let log=fs.readFileSync('docs/AI_LOG.md','utf8');
log=log.replace(/<<<<<<< HEAD\n([\s\S]*?)=======\n([\s\S]*?)>>>>>>> [^\n]*\n/g,(_,a,b)=>a+b);
fs.writeFileSync('docs/AI_LOG.md',log);
