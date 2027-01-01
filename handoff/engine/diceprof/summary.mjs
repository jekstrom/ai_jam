
import fs from 'fs';
const d=JSON.parse(fs.readFileSync('/workspace/repos/ai_jam-spike/docs/dice-latency-results.json','utf8'));
console.log(d.measuredAt,d.loadAverage);
for(const [n,b] of Object.entries(d.browsers)){
 console.log('=== ',n,'max',b.maxPassingBodyCount,'fail',b.nextFailingBodyCount);
 for(const k of ['previous','optimized']){
  const r={...b[k]}; delete r.stepTimesMs;
  console.log(k,JSON.stringify(r));
 }
}
