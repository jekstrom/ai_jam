
import {readFileSync} from 'node:fs';
const s=readFileSync('/workspace/repos/ai_jam-spike/node_modules/@dimforge/rapier3d-compat/dist/rapier.mjs','utf8');
const i=s.indexOf('this.bodies.unmapRemovedBodies(),this.colliders.unmapRemovedColliders()');
console.log(s.slice(i-1200,i+150));
for(const term of ['getAll(){','iI=']){
 let idx=-1,c=0;
 while((idx=s.indexOf(term,idx+1))>=0 && c<5){
 console.log('---',term,s.slice(Math.max(0,idx-300),idx+250)); c++;
 }
}
