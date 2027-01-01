
import fs from 'node:fs';
const marks=[
 ['src/dice/granularTier.ts','  step(dt: number): GranularStepResult {'],
 ['src/dice/granularTier.ts',null],
 ['src/game/core/fixedStep.ts','  advance(frameDtSeconds: number, onStep: (dt: number) => void): number {'],
 ['src/dice/physicsCore.ts','  step(fixedDt = FIXED_DT, alpha = 1): DicePhysicsFrame {'],
];
for(const [p,needle] of marks){
 let s=fs.readFileSync('/workspace/repos/ai_jam-spike/'+p,'utf8');
 let n=needle;
 if(!n){const m=s.match(/^.* packInto\(.*$/m); if(!m) throw new Error('pack'); n=m[0];}
 if(!s.includes(n)) throw new Error('missing '+n);
 if(!s.includes('/** @hotpath */\n'+n)) s=s.replace(n,'/** @hotpath */\n'+n);
 fs.writeFileSync('/workspace/repos/ai_jam-spike/'+p,s);
}
