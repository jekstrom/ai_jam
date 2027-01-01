
import {readFileSync} from 'node:fs';
const s=readFileSync('/workspace/repos/ai_jam-spike/node_modules/@dimforge/rapier3d-compat/dist/rapier.mjs','utf8').split('\n')[0];
for(const term of ['__wbg_call_187d372bd5fdd4aa=','unmapRemovedColliders()','unmapRemovedBodies()','forEachRigidBodyHandle(A)','function tA(','step(A,I,g)','var iI=']){
 let idx=-1,c=0;
 while((idx=s.indexOf(term,idx+1))>=0 && c<4){
   console.log('---',term,idx);
   console.log(s.slice(Math.max(0,idx-100),idx+1100));
   c++;
 }
}
