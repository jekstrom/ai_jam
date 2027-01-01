
import {execFileSync} from 'node:child_process';
const rows=execFileSync('ps',['-eo','pid=,ppid=,args='],{encoding:'utf8'}).trim().split('\n').map(l=>{
 const m=l.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/); return m?{pid:+m[1],ppid:+m[2],args:m[3]}:null;
}).filter(Boolean);
const root=rows.find(r=>r.args==='bash /tmp/diceprof/gate.sh');
if(root){
 const ids=new Set([root.pid]);
 let changed=true;
 while(changed){changed=false;for(const r of rows)if(ids.has(r.ppid)&&!ids.has(r.pid)){ids.add(r.pid);changed=true;}}
 for(const id of [root.pid,...[...ids].reverse()]) try{process.kill(id,'SIGTERM')}catch{}
 console.log('stopped',ids.size);
}
