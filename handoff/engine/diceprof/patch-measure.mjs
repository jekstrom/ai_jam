import { readFileSync, writeFileSync } from 'node:fs';
const p = '/workspace/repos/ai_jam-spike/src/dice/physicsCore.ts';
let s = readFileSync(p, 'utf8');
if (!s.includes('MEASURE_HULL_BUDGET')) {
  s = s.replace("import { selectDieColliderSpec } from './colliderPolicy.ts';", "import { selectDieColliderSpec } from './colliderPolicy.ts';\nconst MEASURE_HULL_BUDGET = Number(process.env.HB ?? -1);\nconst MEASURE_SHAPE = process.env.HS ?? 'exact';\nlet measureHulls = 0;");
  s = s.replace("    const spec = selectDieColliderSpec(faces);", "    let spec = selectDieColliderSpec(faces);\n    if (MEASURE_HULL_BUDGET >= 0 && spec.kind === 'ball') {\n      if (measureHulls < MEASURE_HULL_BUDGET) { measureHulls++; spec = { ...spec, kind: MEASURE_SHAPE === 'exact' ? 'exactHull' : 'standinHull', hullFaces: MEASURE_SHAPE === 'exact' ? 20 : 20, angularDamping: 1.4 }; }\n    }");
  s = s.replace("    this.pendingSpawns = [];\n    this.pendingSpawnHead = 0;\n    this.promotePendingCount = 0;", "    this.pendingSpawns = [];\n    this.pendingSpawnHead = 0;\n    this.promotePendingCount = 0;\n    measureHulls = 0;");
  writeFileSync(p, s);
}
