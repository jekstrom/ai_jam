
import fs from 'fs';
const rows=JSON.parse(fs.readFileSync(process.argv[2],'utf8'));
console.log(rows.filter((r,i)=>i%4===0||r.spawned||r.sim>16.7).map(r=>[r.i,r.sim,r.full,r.count,r.sleeping,r.settled,Math.round(r.heap/1024),r.gc||0].join(',')).join('\n'));
