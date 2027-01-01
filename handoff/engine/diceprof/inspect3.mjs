
import {readFileSync} from 'node:fs';
const s=readFileSync('/workspace/repos/ai_jam-spike/node_modules/@dimforge/rapier3d-compat/dist/rapier.mjs','utf8');
for(const term of ['step(A,I){this.raw','unmapRemovedBodies(),','mapNewBodies(A){','mapNewColliders(A){','unmapRemovedJoints(){','mapNewSoftBodies(A','unmapRemovedMultibodyJoints(){','forEachRigidBodyHandle(A){']){
 let idx=-1,c=0;
 while((idx=s.indexOf(term,idx+1))>=0 && c<6){
 console.log('---',term,'\n',s.slice(Math.max(0,idx-350),idx+500)); c++;
 }
}
