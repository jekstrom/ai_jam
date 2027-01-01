import {
  generateDieShape,
  getDieShape,
  encodeBakedShape,
  decodeBakedShape,
  computeFaceUpQuatForShape,
  computeSphereUpQuat,
  readTopFaceForShape,
  extractUniqueVertices,
  NON_FACE_INDEX,
} from '/workspace/repos/ai_jam-spike/src/dice/nFaceGeometry.ts';

let maxAreaRatio = 0;
let maxAreaRatioN = 0;
let oddAdjConsecFailures: number[] = [];
let eulerFailures: string[] = [];
let planarFailures: string[] = [];
let oppFailures: string[] = [];
let snapFailures: string[] = [];
let roundTripFailures: string[] = [];

for (let n = 2; n <= 100; n++) {
  const s = generateDieShape(n);
  if (s.faces !== n) throw new Error('faces mismatch ' + n);
  if (s.faceValues.length !== n) throw new Error('faceValues len ' + n);

  // Unique values 1..n
  const seen = new Set<number>();
  for (let i = 0; i < n; i++) seen.add(s.faceValues[i]);
  if (seen.size !== n) throw new Error('non-unique faceValues ' + n);
  for (let v = 1; v <= n; v++) if (!seen.has(v)) throw new Error('missing value ' + v + ' in ' + n);

  // Weld vertices and check Euler V - E + F = 2 and edge twins
  const vMap = new Map<string, number>();
  const uniq: [number, number, number][] = [];
  const vertId = (idx: number) => {
    const x = s.positions[idx * 3], y = s.positions[idx * 3 + 1], z = s.positions[idx * 3 + 2];
    const k = Math.round(x * 2000) + ',' + Math.round(y * 2000) + ',' + Math.round(z * 2000);
    let id = vMap.get(k);
    if (id === undefined) { id = uniq.length; vMap.set(k, id); uniq.push([x, y, z]); }
    return id;
  };
  const edgeCounts = new Map<string, number>();
  const triCount = s.indices.length / 3;
  const faceAreas = new Float64Array(n);
  const faceTris: number[][] = Array.from({ length: n }, () => []);
  const faceVerts: Set<number>[] = Array.from({ length: n }, () => new Set());
  for (let t = 0; t < triCount; t++) {
    const i0 = s.indices[t * 3], i1 = s.indices[t * 3 + 1], i2 = s.indices[t * 3 + 2];
    const u0 = vertId(i0), u1 = vertId(i1), u2 = vertId(i2);
    for (const [a, b] of [[u0, u1], [u1, u2], [u2, u0]]) {
      const k = a + '->' + b;
      edgeCounts.set(k, (edgeCounts.get(k) ?? 0) + 1);
    }
    const fi = s.faceIndex[i0];
    if (fi < n) {
      faceTris[fi].push(t);
      faceVerts[fi].add(u0); faceVerts[fi].add(u1); faceVerts[fi].add(u2);
      const ax = s.positions[i1*3] - s.positions[i0*3], ay = s.positions[i1*3+1] - s.positions[i0*3+1], az = s.positions[i1*3+2] - s.positions[i0*3+2];
      const bx = s.positions[i2*3] - s.positions[i0*3], by = s.positions[i2*3+1] - s.positions[i0*3+1], bz = s.positions[i2*3+2] - s.positions[i0*3+2];
      const cx = ay*bz - az*by, cy = az*bx - ax*bz, cz = ax*by - ay*bx;
      faceAreas[fi] += 0.5 * Math.hypot(cx, cy, cz);
    }
  }
  let twinOk = true;
  for (const [k, c] of edgeCounts) {
    const [a, b] = k.split('->');
    if (c !== 1 || edgeCounts.get(b + '->' + a) !== 1) { twinOk = false; break; }
  }
  const V = uniq.length;
  const E = edgeCounts.size / 2;
  const F_tri = triCount;
  if (!twinOk || V - E + F_tri !== 2) eulerFailures.push(`N=${n}: twin=${twinOk} V=${V} E=${E} F=${F_tri} chi=${V - E + F_tri}`);

  // Check planarity and convexity for N >= 4
  if (n >= 4) {
    let minA = Infinity, maxA = 0;
    for (let f = 0; f < n; f++) {
      if (faceAreas[f] < minA) minA = faceAreas[f];
      if (faceAreas[f] > maxA) maxA = faceAreas[f];
      const nx = (n === 4 ? -1 : 1) * s.faceNormals[f * 3];
      const ny = (n === 4 ? -1 : 1) * s.faceNormals[f * 3 + 1];
      const nz = (n === 4 ? -1 : 1) * s.faceNormals[f * 3 + 2];
      const cx = s.faceCenters[f * 3], cy = s.faceCenters[f * 3 + 1], cz = s.faceCenters[f * 3 + 2];
      const d = nx * cx + ny * cy + nz * cz;
      for (const vid of faceVerts[f]) {
        const [vx, vy, vz] = uniq[vid];
        if (Math.abs(nx * vx + ny * vy + nz * vz - d) > 1e-3) {
          planarFailures.push(`N=${n} f=${f} diff=${Math.abs(nx*vx+ny*vy+nz*vz-d)}`);
          break;
        }
      }
    }
    const ratio = maxA / Math.max(minA, 1e-9);
    if (ratio > maxAreaRatio) { maxAreaRatio = ratio; maxAreaRatioN = n; }

    // Even opposite faces
    if (n % 2 === 0 && n >= 6) {
      for (let i = 0; i < n / 2; i++) {
        const j = n - 1 - i;
        if (s.faceValues[i] + s.faceValues[j] !== n + 1) oppFailures.push(`N=${n} sum`);
        const dot = s.faceNormals[i*3]*s.faceNormals[j*3] + s.faceNormals[i*3+1]*s.faceNormals[j*3+1] + s.faceNormals[i*3+2]*s.faceNormals[j*3+2];
        if (dot > -0.99) oppFailures.push(`N=${n} dot=${dot}`);
      }
    }
    // Odd spread-out numbering
    if (n % 2 === 1) {
      let bad = false;
      for (let a = 0; a < n && !bad; a++) {
        for (let b = a + 1; b < n; b++) {
          let shared = 0;
          for (const v of faceVerts[a]) if (faceVerts[b].has(v)) shared++;
          if (shared >= 2 && Math.abs(s.faceValues[a] - s.faceValues[b]) === 1) {
            bad = true; break;
          }
        }
      }
      if (bad) oddAdjConsecFailures.push(n);
    }
  }

  // Snap test (spot check 3 faces)
  for (const tf of [1, Math.ceil(n / 2), n]) {
    const q = computeFaceUpQuatForShape(s, [0.2, -0.3, 0.4, 0.84], tf);
    const read = readTopFaceForShape(s, q);
    if (read !== tf) snapFailures.push(`N=${n} target=${tf} got=${read}`);
  }

  // Encode/decode round trip for key N
  if (n <= 20 || n === 24 || n === 30 || n === 48 || n === 60 || n === 100) {
    const baked = encodeBakedShape(s);
    const dec = decodeBakedShape(baked);
    if (dec.faces !== s.faces || dec.indices.length !== s.indices.length) {
      roundTripFailures.push(`N=${n} idx ${dec.indices.length} vs ${s.indices.length}`);
    }
  }
}

console.log(JSON.stringify({
  maxAreaRatio: Number(maxAreaRatio.toFixed(3)),
  maxAreaRatioN,
  eulerFailures: eulerFailures.slice(0, 10),
  planarFailures: planarFailures.slice(0, 10),
  oppFailures: oppFailures.slice(0, 10),
  oddAdjConsecFailures: oddAdjConsecFailures.slice(0, 10),
  snapFailures: snapFailures.slice(0, 10),
  roundTripFailures: roundTripFailures.slice(0, 10),
}, null, 2));
