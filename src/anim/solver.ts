/**
 * Zero-GC 2D skeletal animation compiler and bone solver.
 *
 * All per-frame pose evaluation, easing, crossfade blending, procedural layers,
 * rotation constraints, forward kinematics, and event crossing detection operate
 * strictly on preallocated typed arrays with zero object, array, or closure allocations.
 *
 * DOM-free.
 */
import type { ClipDefinition, ClipEasing } from './clipSchema.ts';
import type { RigAttachment, RigDefinition } from './rigSchema.ts';
import { validateClip, validateRig } from './validate.ts';

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const TWO_PI = Math.PI * 2;

export const EASING_ID: Readonly<Record<ClipEasing, number>> = {
  linear: 0,
  quadIn: 1,
  quadOut: 2,
  quadInOut: 3,
  cubicIn: 4,
  cubicOut: 5,
  cubicInOut: 6,
  sineIn: 7,
  sineOut: 8,
  sineInOut: 9,
  backOut: 10,
  bounceOut: 11,
  stepped: 12,
};

/** Evaluate easing by numeric id without object lookups or closures. */
export function evalEasingId(id: number, rawT: number): number {
  const x = rawT <= 0 ? 0 : rawT >= 1 ? 1 : rawT;
  switch (id) {
    case 0: return x; // linear
    case 1: return x * x; // quadIn
    case 2: { const u = 1 - x; return 1 - u * u; } // quadOut
    case 3: return x < 0.5 ? 2 * x * x : 1 - ((-2 * x + 2) * (-2 * x + 2)) * 0.5; // quadInOut
    case 4: return x * x * x; // cubicIn
    case 5: { const u = 1 - x; return 1 - u * u * u; } // cubicOut
    case 6: {
      if (x < 0.5) return 4 * x * x * x;
      const u = -2 * x + 2;
      return 1 - (u * u * u) * 0.5;
    } // cubicInOut
    case 7: return x === 1 ? 1 : 1 - Math.cos(x * Math.PI * 0.5); // sineIn
    case 8: return x === 1 ? 1 : Math.sin(x * Math.PI * 0.5); // sineOut
    case 9: return x === 0 ? 0 : x === 1 ? 1 : -(Math.cos(Math.PI * x) - 1) * 0.5; // sineInOut
    case 10: { // backOut
      if (x === 0) return 0;
      if (x === 1) return 1;
      const c1 = 1.70158;
      const c3 = c1 + 1;
      const u = x - 1;
      return 1 + c3 * u * u * u + c1 * u * u;
    }
    case 11: { // bounceOut
      if (x === 0) return 0;
      if (x === 1) return 1;
      const n1 = 7.5625;
      const d1 = 2.75;
      if (x < 1 / d1) return n1 * x * x;
      if (x < 2 / d1) { const y = x - 1.5 / d1; return n1 * y * y + 0.75; }
      if (x < 2.5 / d1) { const y = x - 2.25 / d1; return n1 * y * y + 0.9375; }
      const y = x - 2.625 / d1;
      return n1 * y * y + 0.984375;
    }
    case 12: return x < 1 ? 0 : 1; // stepped
    default: return x;
  }
}

export interface CompiledMesh {
  readonly vertexCount: number;
  readonly uvs: Float32Array;
  readonly triangles: Uint16Array;
  readonly infStart: Int32Array;
  readonly infCount: Uint8Array;
  readonly infBone: Int32Array;
  readonly infWeight: Float32Array;
  readonly infLocalX: Float32Array;
  readonly infLocalY: Float32Array;
}

export interface CompiledAttachment {
  slotIndex: number;
  name: string;
  part: string;
  x: number;
  y: number;
  rotRad: number;
  scaleX: number;
  scaleY: number;
  pivotX: number | undefined;
  pivotY: number | undefined;
  mesh: CompiledMesh | undefined;
}

export interface CompiledRig {
  readonly id: string;
  readonly pixelsPerUnit: number;
  readonly atlasId: string | undefined;
  readonly boneCount: number;
  readonly slotCount: number;
  readonly socketCount: number;
  readonly constraintCount: number;
  readonly ikCount: number;
  readonly physicsCount: number;
  readonly hasMeshes: boolean;
  readonly maxMeshVertices: number;
  readonly hasAdditiveSlots: boolean;

  /** Bone names in topological order (parent always < child). */
  readonly boneNames: readonly string[];
  readonly boneNameToIndex: ReadonlyMap<string, number>;
  readonly parentIndex: Int32Array;
  readonly restX: Float32Array;
  readonly restY: Float32Array;
  readonly restRotRad: Float32Array;
  readonly restScaleX: Float32Array;
  readonly restScaleY: Float32Array;
  readonly inheritRotation: Float32Array;

  /** Copy-rotation constraints compiled to flat arrays. */
  readonly constraintBone: Int32Array;
  readonly constraintTarget: Int32Array;
  readonly constraintMix: Float32Array;
  readonly constraintOffsetRad: Float32Array;

  /** 2-bone analytical IK constraints compiled to flat arrays. */
  readonly ikUpper: Int32Array;
  readonly ikLower: Int32Array;
  readonly ikEffector: Int32Array;
  readonly ikTarget: Int32Array;
  readonly ikMix: Float32Array;
  readonly ikBendDir: Int8Array;
  readonly ikMatchRot: Uint8Array;

  /** Deterministic spring-damper physics constraints (sorted topologically by bone). */
  readonly physBone: Int32Array;
  readonly physInertia: Float32Array;
  readonly physStrength: Float32Array;
  readonly physDamping: Float32Array;
  readonly physGravity: Float32Array;
  readonly physWind: Float32Array;
  readonly physWindFreq: Float32Array;
  readonly physWindPhase: Float32Array;
  readonly physLimitRad: Float32Array;
  readonly physMix: Float32Array;

  /** Slots in default draw order (back to front). */
  readonly slotNames: readonly string[];
  readonly slotNameToIndex: ReadonlyMap<string, number>;
  readonly slotBoneIndex: Int32Array;
  readonly slotBlendMode: Uint8Array; // 0 = normal, 1 = additive
  readonly defaultSlotAttachment: Int32Array;
  readonly defaultDrawOrder: Int32Array;

  /** Flat attachment pool indexed by attachmentIndex. */
  readonly attachments: readonly CompiledAttachment[];
  /** slotIndex -> Map(attachmentName -> attachmentIndex). */
  readonly slotAttachmentMaps: readonly ReadonlyMap<string, number>[];

  /** Skins compiled to slotIndex -> attachmentIndex (-1 hides slot, -2 leaves unchanged). */
  readonly skins: ReadonlyMap<string, Int32Array>;

  /** Sockets compiled to flat arrays. */
  readonly socketNames: readonly string[];
  readonly socketNameToIndex: ReadonlyMap<string, number>;
  readonly socketBoneIndex: Int32Array;
  readonly socketX: Float32Array;
  readonly socketY: Float32Array;
  readonly socketRotRad: Float32Array;
  readonly socketLocked: Uint8Array;
  readonly socketPart: readonly (string | undefined)[];
  /** Optional slot index driven by each socket (e.g. oath slot for sword_r), or -1. */
  readonly socketDrivenSlot: Int32Array;
}

export function compileRig(rig: RigDefinition): CompiledRig {
  const report = validateRig(rig);
  if (!report.valid) {
    const first = report.issues.find((i) => i.severity === 'error');
    throw new Error(`Invalid rig "${rig.id}": ${first?.message ?? 'validation failed'}`);
  }

  const boneCount = rig.bones.length;
  const boneNames: string[] = new Array<string>(boneCount);
  const boneNameToIndex = new Map<string, number>();

  for (let orderIdx = 0; orderIdx < boneCount; orderIdx++) {
    const rawBone = rig.bones[report.boneOrder[orderIdx]];
    boneNames[orderIdx] = rawBone.name;
    boneNameToIndex.set(rawBone.name, orderIdx);
  }

  const parentIndex = new Int32Array(boneCount);
  const restX = new Float32Array(boneCount);
  const restY = new Float32Array(boneCount);
  const restRotRad = new Float32Array(boneCount);
  const restScaleX = new Float32Array(boneCount);
  const restScaleY = new Float32Array(boneCount);
  const inheritRotation = new Float32Array(boneCount);

  for (let i = 0; i < boneCount; i++) {
    const rawBone = rig.bones[report.boneOrder[i]];
    parentIndex[i] = rawBone.parent ? (boneNameToIndex.get(rawBone.parent) ?? -1) : -1;
    restX[i] = rawBone.x;
    restY[i] = rawBone.y;
    restRotRad[i] = rawBone.rotation * DEG_TO_RAD;
    restScaleX[i] = rawBone.scaleX;
    restScaleY[i] = rawBone.scaleY;
    inheritRotation[i] = rawBone.inheritRotation;
  }

  const copyConstraints = rig.constraints.filter((c) => c.kind === 'copyRotation');
  const ikConstraints = rig.constraints.filter((c) => c.kind === 'ik');
  const physicsConstraints = rig.constraints
    .filter((c) => c.kind === 'physics')
    .slice()
    .sort((a, b) => (boneNameToIndex.get(a.bone) ?? 0) - (boneNameToIndex.get(b.bone) ?? 0));

  const constraintCount = copyConstraints.length;
  const constraintBone = new Int32Array(constraintCount);
  const constraintTarget = new Int32Array(constraintCount);
  const constraintMix = new Float32Array(constraintCount);
  const constraintOffsetRad = new Float32Array(constraintCount);
  for (let i = 0; i < constraintCount; i++) {
    const c = copyConstraints[i];
    constraintBone[i] = boneNameToIndex.get(c.bone)!;
    constraintTarget[i] = boneNameToIndex.get(c.target)!;
    constraintMix[i] = c.mix;
    constraintOffsetRad[i] = c.offset * DEG_TO_RAD;
  }

  const ikCount = ikConstraints.length;
  const ikUpper = new Int32Array(ikCount);
  const ikLower = new Int32Array(ikCount);
  const ikEffector = new Int32Array(ikCount);
  const ikTarget = new Int32Array(ikCount);
  const ikMix = new Float32Array(ikCount);
  const ikBendDir = new Int8Array(ikCount);
  const ikMatchRot = new Uint8Array(ikCount);
  for (let i = 0; i < ikCount; i++) {
    const c = ikConstraints[i];
    ikUpper[i] = boneNameToIndex.get(c.upper)!;
    ikLower[i] = boneNameToIndex.get(c.lower)!;
    ikEffector[i] = boneNameToIndex.get(c.effector)!;
    ikTarget[i] = boneNameToIndex.get(c.target)!;
    ikMix[i] = c.mix;
    ikBendDir[i] = c.bendDirection;
    ikMatchRot[i] = c.matchTargetRotation ? 1 : 0;
  }

  const physicsCount = physicsConstraints.length;
  const physBone = new Int32Array(physicsCount);
  const physInertia = new Float32Array(physicsCount);
  const physStrength = new Float32Array(physicsCount);
  const physDamping = new Float32Array(physicsCount);
  const physGravity = new Float32Array(physicsCount);
  const physWind = new Float32Array(physicsCount);
  const physWindFreq = new Float32Array(physicsCount);
  const physWindPhase = new Float32Array(physicsCount);
  const physLimitRad = new Float32Array(physicsCount);
  const physMix = new Float32Array(physicsCount);
  for (let i = 0; i < physicsCount; i++) {
    const c = physicsConstraints[i];
    physBone[i] = boneNameToIndex.get(c.bone)!;
    physInertia[i] = c.inertia;
    physStrength[i] = c.strength;
    physDamping[i] = c.damping;
    physGravity[i] = c.gravity;
    physWind[i] = c.wind;
    physWindFreq[i] = c.windFrequencyHz;
    physWindPhase[i] = c.windPhase;
    physLimitRad[i] = c.limitDeg * DEG_TO_RAD;
    physMix[i] = c.mix;
  }

  // Compute bind-pose world transforms once so LBS mesh vertices can be stored in each influencing bone's local space.
  const bindW = new Float32Array(boneCount * FLOATS_PER_WORLD_BONE);
  const bindRot = new Float32Array(boneCount);
  for (let b = 0; b < boneCount; b++) {
    const p = parentIndex[b];
    const lx = restX[b];
    const ly = restY[b];
    const lr = restRotRad[b];
    const lsx = restScaleX[b];
    const lsy = restScaleY[b];
    const off = b * FLOATS_PER_WORLD_BONE;
    if (p < 0) {
      const cosR = Math.cos(lr);
      const sinR = Math.sin(lr);
      bindW[off] = cosR * lsx;
      bindW[off + 1] = sinR * lsx;
      bindW[off + 2] = -sinR * lsy;
      bindW[off + 3] = cosR * lsy;
      bindW[off + 4] = lx;
      bindW[off + 5] = ly;
      bindRot[b] = lr;
    } else {
      const pOff = p * FLOATS_PER_WORLD_BONE;
      const pa = bindW[pOff];
      const pb = bindW[pOff + 1];
      const pc = bindW[pOff + 2];
      const pd = bindW[pOff + 3];
      const ptx = bindW[pOff + 4];
      const pty = bindW[pOff + 5];
      const tx = pa * lx + pc * ly + ptx;
      const ty = pb * lx + pd * ly + pty;
      const inh = inheritRotation[b];
      if (inh >= 1) {
        const cosR = Math.cos(lr);
        const sinR = Math.sin(lr);
        const la = cosR * lsx;
        const lb = sinR * lsx;
        const lc = -sinR * lsy;
        const ld = cosR * lsy;
        bindW[off] = pa * la + pc * lb;
        bindW[off + 1] = pb * la + pd * lb;
        bindW[off + 2] = pa * lc + pc * ld;
        bindW[off + 3] = pb * lc + pd * ld;
        bindW[off + 4] = tx;
        bindW[off + 5] = ty;
        bindRot[b] = bindRot[p] + lr;
      } else {
        const wr = bindRot[p] * inh + lr;
        const cosR = Math.cos(wr);
        const sinR = Math.sin(wr);
        const sx = Math.hypot(pa, pb) * lsx;
        const sy = Math.hypot(pc, pd) * lsy;
        bindW[off] = cosR * sx;
        bindW[off + 1] = sinR * sx;
        bindW[off + 2] = -sinR * sy;
        bindW[off + 3] = cosR * sy;
        bindW[off + 4] = tx;
        bindW[off + 5] = ty;
        bindRot[b] = wr;
      }
    }
  }

  const slotCount = rig.slots.length;
  const slotNames: string[] = new Array<string>(slotCount);
  const slotNameToIndex = new Map<string, number>();
  const slotBoneIndex = new Int32Array(slotCount);
  const slotBlendMode = new Uint8Array(slotCount);
  const defaultSlotAttachment = new Int32Array(slotCount);
  const defaultDrawOrder = new Int32Array(slotCount);
  const attachments: CompiledAttachment[] = [];
  const slotAttachmentMaps: Map<string, number>[] = [];
  let hasMeshes = false;
  let maxMeshVertices = 0;
  let hasAdditiveSlots = false;

  for (let s = 0; s < slotCount; s++) {
    const slot = rig.slots[s];
    slotNames[s] = slot.name;
    slotNameToIndex.set(slot.name, s);
    slotBoneIndex[s] = boneNameToIndex.get(slot.bone)!;
    const isAdditive = slot.blendMode === 'additive';
    slotBlendMode[s] = isAdditive ? 1 : 0;
    if (isAdditive) hasAdditiveSlots = true;
    defaultDrawOrder[s] = s;
    const map = new Map<string, number>();
    const rawMap: Record<string, RigAttachment> = rig.attachments[slot.name] ?? {};
    for (const [attName, att] of Object.entries(rawMap)) {
      const idx = attachments.length;
      const rotRad = att.rotation * DEG_TO_RAD;
      let compiledMesh: CompiledMesh | undefined;
      if (att.mesh) {
        hasMeshes = true;
        const vCount = att.mesh.vertices.length / 2;
        if (vCount > maxMeshVertices) maxMeshVertices = vCount;
        const sBone = slotBoneIndex[s];
        const sbOff = sBone * FLOATS_PER_WORLD_BONE;
        const ba = bindW[sbOff];
        const bb = bindW[sbOff + 1];
        const bc = bindW[sbOff + 2];
        const bd = bindW[sbOff + 3];
        const btx = bindW[sbOff + 4];
        const bty = bindW[sbOff + 5];
        const cosR = Math.cos(rotRad);
        const sinR = Math.sin(rotRad);
        const la = cosR * att.scaleX;
        const lb = sinR * att.scaleX;
        const lc = -sinR * att.scaleY;
        const ld = cosR * att.scaleY;
        const ma = ba * la + bc * lb;
        const mb = bb * la + bd * lb;
        const mc = ba * lc + bc * ld;
        const md = bb * lc + bd * ld;
        const mtx = ba * att.x + bc * att.y + btx;
        const mty = bb * att.x + bd * att.y + bty;

        let totalInf = 0;
        for (let v = 0; v < vCount; v++) totalInf += att.mesh.weights[v].length;
        const infStart = new Int32Array(vCount);
        const infCount = new Uint8Array(vCount);
        const infBone = new Int32Array(totalInf);
        const infWeight = new Float32Array(totalInf);
        const infLocalX = new Float32Array(totalInf);
        const infLocalY = new Float32Array(totalInf);

        let cursor = 0;
        for (let v = 0; v < vCount; v++) {
          const vx = att.mesh.vertices[v * 2];
          const vy = att.mesh.vertices[v * 2 + 1];
          const wx = ma * vx + mc * vy + mtx;
          const wy = mb * vx + md * vy + mty;
          const wList = att.mesh.weights[v];
          infStart[v] = cursor;
          infCount[v] = wList.length;
          let sum = 0;
          for (let k = 0; k < wList.length; k++) sum += wList[k].weight;
          const invSum = sum > 1e-6 ? 1 / sum : 1;
          for (let k = 0; k < wList.length; k++) {
            const bi = boneNameToIndex.get(wList[k].bone)!;
            const o = bi * FLOATS_PER_WORLD_BONE;
            const a = bindW[o];
            const b = bindW[o + 1];
            const c = bindW[o + 2];
            const d = bindW[o + 3];
            const dx = wx - bindW[o + 4];
            const dy = wy - bindW[o + 5];
            const det = a * d - b * c;
            const invDet = Math.abs(det) > 1e-8 ? 1 / det : 0;
            infBone[cursor] = bi;
            infWeight[cursor] = wList[k].weight * invSum;
            infLocalX[cursor] = (d * dx - c * dy) * invDet;
            infLocalY[cursor] = (-b * dx + a * dy) * invDet;
            cursor++;
          }
        }
        compiledMesh = {
          vertexCount: vCount,
          uvs: new Float32Array(att.mesh.uvs),
          triangles: new Uint16Array(att.mesh.triangles),
          infStart,
          infCount,
          infBone,
          infWeight,
          infLocalX,
          infLocalY,
        };
      }
      attachments.push({
        slotIndex: s,
        name: attName,
        part: att.part,
        x: att.x,
        y: att.y,
        rotRad,
        scaleX: att.scaleX,
        scaleY: att.scaleY,
        pivotX: att.pivotX,
        pivotY: att.pivotY,
        mesh: compiledMesh,
      });
      map.set(attName, idx);
    }
    slotAttachmentMaps.push(map);
    defaultSlotAttachment[s] = slot.attachment !== null ? (map.get(slot.attachment) ?? -1) : -1;
  }

  const skins = new Map<string, Int32Array>();
  for (const [skinName, swaps] of Object.entries(rig.skins)) {
    const arr = new Int32Array(slotCount);
    arr.fill(-2); // unchanged
    for (const [slotName, attName] of Object.entries(swaps)) {
      const sIdx = slotNameToIndex.get(slotName);
      if (sIdx === undefined) continue;
      arr[sIdx] = attName === null ? -1 : (slotAttachmentMaps[sIdx].get(attName) ?? -1);
    }
    skins.set(skinName, arr);
  }

  const socketEntries = Object.entries(rig.sockets);
  const socketCount = socketEntries.length;
  const socketNames: string[] = new Array<string>(socketCount);
  const socketNameToIndex = new Map<string, number>();
  const socketBoneIndex = new Int32Array(socketCount);
  const socketX = new Float32Array(socketCount);
  const socketY = new Float32Array(socketCount);
  const socketRotRad = new Float32Array(socketCount);
  const socketLocked = new Uint8Array(socketCount);
  const socketPart: Array<string | undefined> = new Array<string | undefined>(socketCount);
  const socketDrivenSlot = new Int32Array(socketCount);
  socketDrivenSlot.fill(-1);

  for (let i = 0; i < socketCount; i++) {
    const [name, sock] = socketEntries[i];
    socketNames[i] = name;
    socketNameToIndex.set(name, i);
    socketBoneIndex[i] = boneNameToIndex.get(sock.bone)!;
    socketX[i] = sock.x;
    socketY[i] = sock.y;
    socketRotRad[i] = sock.rotation * DEG_TO_RAD;
    socketLocked[i] = sock.locked ? 1 : 0;
    socketPart[i] = sock.part;
    if (name === 'sword_r') {
      const oathSlot = slotNameToIndex.get('oath');
      if (oathSlot !== undefined) socketDrivenSlot[i] = oathSlot;
    }
  }

  return {
    id: rig.id,
    pixelsPerUnit: rig.pixelsPerUnit,
    atlasId: rig.atlasId,
    boneCount,
    slotCount,
    socketCount,
    constraintCount,
    ikCount,
    physicsCount,
    hasMeshes,
    maxMeshVertices,
    hasAdditiveSlots,
    boneNames,
    boneNameToIndex,
    parentIndex,
    restX,
    restY,
    restRotRad,
    restScaleX,
    restScaleY,
    inheritRotation,
    constraintBone,
    constraintTarget,
    constraintMix,
    constraintOffsetRad,
    ikUpper,
    ikLower,
    ikEffector,
    ikTarget,
    ikMix,
    ikBendDir,
    ikMatchRot,
    physBone,
    physInertia,
    physStrength,
    physDamping,
    physGravity,
    physWind,
    physWindFreq,
    physWindPhase,
    physLimitRad,
    physMix,
    slotNames,
    slotNameToIndex,
    slotBoneIndex,
    slotBlendMode,
    defaultSlotAttachment,
    defaultDrawOrder,
    attachments,
    slotAttachmentMaps,
    skins,
    socketNames,
    socketNameToIndex,
    socketBoneIndex,
    socketX,
    socketY,
    socketRotRad,
    socketLocked,
    socketPart,
    socketDrivenSlot,
  };
}

export interface CompiledClipEvent {
  readonly time: number;
  readonly name: string;
  readonly cueId: string | undefined;
  readonly volume: number | undefined;
  readonly hitstop: number | undefined;
}

export interface CompiledClip {
  readonly id: string;
  readonly rigId: string;
  readonly duration: number;
  readonly loop: boolean;

  // Per-bone rotate tracks (indexed by boneIdx; count === 0 means no track)
  readonly rotStart: Int32Array;
  readonly rotCount: Int32Array;
  readonly rotTimes: Float32Array;
  readonly rotValsRad: Float32Array;
  readonly rotEasing: Uint8Array;

  // Per-bone translate tracks
  readonly trStart: Int32Array;
  readonly trCount: Int32Array;
  readonly trTimes: Float32Array;
  readonly trX: Float32Array;
  readonly trY: Float32Array;
  readonly trEasing: Uint8Array;

  // Per-bone scale tracks
  readonly scStart: Int32Array;
  readonly scCount: Int32Array;
  readonly scTimes: Float32Array;
  readonly scX: Float32Array;
  readonly scY: Float32Array;
  readonly scEasing: Uint8Array;

  // Per-slot attachment swap timelines (indexed by slotIdx)
  readonly hasSlotTracks: boolean;
  readonly slotKeyStart: Int32Array;
  readonly slotKeyCount: Int32Array;
  readonly slotKeyTimes: Float32Array;
  readonly slotKeyAttachment: Int32Array; // -1 = hidden, >= 0 = attachmentIndex

  // Draw order keys
  readonly drawOrderCount: number;
  readonly drawOrderTimes: Float32Array;
  readonly drawOrderSlots: Int32Array; // length = drawOrderCount * rig.slotCount

  // Events (sorted by time)
  readonly eventCount: number;
  readonly eventTimes: Float32Array;
  readonly events: readonly CompiledClipEvent[];

  // Procedural layers (0 = breathe, 1 = shake, 2 = sway)
  readonly layerCount: number;
  readonly layerKind: Uint8Array;
  readonly layerBone: Int32Array;
  readonly layerFreq: Float32Array;
  readonly layerA0: Float32Array;
  readonly layerA1: Float32Array;
  readonly layerA2: Float32Array;
  readonly layerParam: Float32Array; // phase (breathe/sway) or decay (shake)
  readonly layerSeed: Int32Array;

  // Socket override tracks (indexed by socketIdx)
  readonly sockStart: Int32Array;
  readonly sockCount: Int32Array;
  readonly sockTimes: Float32Array;
  readonly sockMode: Uint8Array; // 0 = socket, 1 = world
  readonly sockX: Float32Array;
  readonly sockY: Float32Array;
  readonly sockRotRad: Float32Array;
  readonly sockEasing: Uint8Array;
}

export function compileClip(clip: ClipDefinition, rigDef: RigDefinition, rig: CompiledRig): CompiledClip {
  const report = validateClip(clip, rigDef);
  if (!report.valid) {
    const first = report.issues.find((i) => i.severity === 'error');
    throw new Error(`Invalid clip "${clip.rigId}/${clip.id}": ${first?.message ?? 'validation failed'}`);
  }

  const B = rig.boneCount;
  const rotStart = new Int32Array(B);
  const rotCount = new Int32Array(B);
  const trStart = new Int32Array(B);
  const trCount = new Int32Array(B);
  const scStart = new Int32Array(B);
  const scCount = new Int32Array(B);

  let totalRot = 0;
  let totalTr = 0;
  let totalSc = 0;
  for (const [bName, tl] of Object.entries(clip.bones)) {
    const bIdx = rig.boneNameToIndex.get(bName)!;
    if (tl.rotate && tl.rotate.length > 0) {
      rotStart[bIdx] = totalRot;
      rotCount[bIdx] = tl.rotate.length;
      totalRot += tl.rotate.length;
    }
    if (tl.translate && tl.translate.length > 0) {
      trStart[bIdx] = totalTr;
      trCount[bIdx] = tl.translate.length;
      totalTr += tl.translate.length;
    }
    if (tl.scale && tl.scale.length > 0) {
      scStart[bIdx] = totalSc;
      scCount[bIdx] = tl.scale.length;
      totalSc += tl.scale.length;
    }
  }

  const rotTimes = new Float32Array(totalRot);
  const rotValsRad = new Float32Array(totalRot);
  const rotEasing = new Uint8Array(totalRot);
  const trTimes = new Float32Array(totalTr);
  const trX = new Float32Array(totalTr);
  const trY = new Float32Array(totalTr);
  const trEasing = new Uint8Array(totalTr);
  const scTimes = new Float32Array(totalSc);
  const scX = new Float32Array(totalSc);
  const scY = new Float32Array(totalSc);
  const scEasing = new Uint8Array(totalSc);

  for (const [bName, tl] of Object.entries(clip.bones)) {
    const bIdx = rig.boneNameToIndex.get(bName)!;
    if (tl.rotate) {
      const base = rotStart[bIdx];
      for (let i = 0; i < tl.rotate.length; i++) {
        const k = tl.rotate[i];
        rotTimes[base + i] = k.time;
        rotValsRad[base + i] = k.value * DEG_TO_RAD;
        rotEasing[base + i] = EASING_ID[k.easing];
      }
    }
    if (tl.translate) {
      const base = trStart[bIdx];
      for (let i = 0; i < tl.translate.length; i++) {
        const k = tl.translate[i];
        trTimes[base + i] = k.time;
        trX[base + i] = k.x;
        trY[base + i] = k.y;
        trEasing[base + i] = EASING_ID[k.easing];
      }
    }
    if (tl.scale) {
      const base = scStart[bIdx];
      for (let i = 0; i < tl.scale.length; i++) {
        const k = tl.scale[i];
        scTimes[base + i] = k.time;
        scX[base + i] = k.x;
        scY[base + i] = k.y;
        scEasing[base + i] = EASING_ID[k.easing];
      }
    }
  }

  // Slot attachment swap timelines
  const slotKeyStart = new Int32Array(rig.slotCount);
  const slotKeyCount = new Int32Array(rig.slotCount);
  let totalSlotKeys = 0;
  for (const [sName, keys] of Object.entries(clip.slots ?? {})) {
    const sIdx = rig.slotNameToIndex.get(sName)!;
    if (keys.length > 0) {
      slotKeyStart[sIdx] = totalSlotKeys;
      slotKeyCount[sIdx] = keys.length;
      totalSlotKeys += keys.length;
    }
  }
  const slotKeyTimes = new Float32Array(totalSlotKeys);
  const slotKeyAttachment = new Int32Array(totalSlotKeys);
  for (const [sName, keys] of Object.entries(clip.slots ?? {})) {
    const sIdx = rig.slotNameToIndex.get(sName)!;
    const base = slotKeyStart[sIdx];
    const attMap = rig.slotAttachmentMaps[sIdx];
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      slotKeyTimes[base + i] = k.time;
      slotKeyAttachment[base + i] = k.attachment === null ? -1 : (attMap.get(k.attachment) ?? -1);
    }
  }
  const hasSlotTracks = totalSlotKeys > 0;

  // Draw order
  const drawOrderCount = clip.drawOrder.length;
  const drawOrderTimes = new Float32Array(drawOrderCount);
  const drawOrderSlots = new Int32Array(drawOrderCount * rig.slotCount);
  for (let i = 0; i < drawOrderCount; i++) {
    const key = clip.drawOrder[i];
    drawOrderTimes[i] = key.time;
    const base = i * rig.slotCount;
    const used = new Uint8Array(rig.slotCount);
    let cursor = 0;
    for (const name of key.order) {
      const sIdx = rig.slotNameToIndex.get(name)!;
      drawOrderSlots[base + cursor++] = sIdx;
      used[sIdx] = 1;
    }
    // Append any omitted slots in their default order.
    for (let s = 0; s < rig.slotCount; s++) {
      if (used[s] === 0) drawOrderSlots[base + cursor++] = s;
    }
  }

  // Events
  const eventCount = clip.events.length;
  const eventTimes = new Float32Array(eventCount);
  const events: CompiledClipEvent[] = new Array<CompiledClipEvent>(eventCount);
  for (let i = 0; i < eventCount; i++) {
    const e = clip.events[i];
    eventTimes[i] = e.time;
    events[i] = { time: e.time, name: e.name, cueId: e.cueId, volume: e.volume, hitstop: e.hitstop };
  }

  // Procedural layers
  const layerCount = clip.proceduralLayers.length;
  const layerKind = new Uint8Array(layerCount);
  const layerBone = new Int32Array(layerCount);
  const layerFreq = new Float32Array(layerCount);
  const layerA0 = new Float32Array(layerCount);
  const layerA1 = new Float32Array(layerCount);
  const layerA2 = new Float32Array(layerCount);
  const layerParam = new Float32Array(layerCount);
  const layerSeed = new Int32Array(layerCount);

  for (let i = 0; i < layerCount; i++) {
    const l = clip.proceduralLayers[i];
    layerBone[i] = rig.boneNameToIndex.get(l.bone)!;
    layerFreq[i] = l.frequencyHz;
    if (l.kind === 'breathe') {
      layerKind[i] = 0;
      layerA0[i] = l.amplitudeY;
      layerA1[i] = l.amplitudeRotation * DEG_TO_RAD;
      layerA2[i] = l.amplitudeScaleY;
      layerParam[i] = l.phase;
    } else if (l.kind === 'shake') {
      layerKind[i] = 1;
      layerA0[i] = l.amplitudeX;
      layerA1[i] = l.amplitudeY;
      layerA2[i] = l.amplitudeRotation * DEG_TO_RAD;
      layerParam[i] = l.decay;
      layerSeed[i] = l.seed;
    } else {
      layerKind[i] = 2;
      layerA0[i] = l.amplitudeRotation * DEG_TO_RAD;
      layerParam[i] = l.phase;
    }
  }

  // Socket overrides
  const S = rig.socketCount;
  const sockStart = new Int32Array(S);
  const sockCount = new Int32Array(S);
  let totalSock = 0;
  for (const [sockName, keys] of Object.entries(clip.socketOverrides)) {
    const sIdx = rig.socketNameToIndex.get(sockName)!;
    if (keys.length > 0) {
      sockStart[sIdx] = totalSock;
      sockCount[sIdx] = keys.length;
      totalSock += keys.length;
    }
  }
  const sockTimes = new Float32Array(totalSock);
  const sockMode = new Uint8Array(totalSock);
  const sockX = new Float32Array(totalSock);
  const sockY = new Float32Array(totalSock);
  const sockRotRad = new Float32Array(totalSock);
  const sockEasing = new Uint8Array(totalSock);
  for (const [sockName, keys] of Object.entries(clip.socketOverrides)) {
    const sIdx = rig.socketNameToIndex.get(sockName)!;
    const base = sockStart[sIdx];
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      sockTimes[base + i] = k.time;
      sockMode[base + i] = k.mode === 'world' ? 1 : 0;
      sockX[base + i] = k.x;
      sockY[base + i] = k.y;
      sockRotRad[base + i] = k.rotation * DEG_TO_RAD;
      sockEasing[base + i] = EASING_ID[k.easing];
    }
  }

  return {
    id: clip.id,
    rigId: clip.rigId,
    duration: clip.duration,
    loop: clip.loop,
    rotStart,
    rotCount,
    rotTimes,
    rotValsRad,
    rotEasing,
    trStart,
    trCount,
    trTimes,
    trX,
    trY,
    trEasing,
    scStart,
    scCount,
    scTimes,
    scX,
    scY,
    scEasing,
    hasSlotTracks,
    slotKeyStart,
    slotKeyCount,
    slotKeyTimes,
    slotKeyAttachment,
    drawOrderCount,
    drawOrderTimes,
    drawOrderSlots,
    eventCount,
    eventTimes,
    events,
    layerCount,
    layerKind,
    layerBone,
    layerFreq,
    layerA0,
    layerA1,
    layerA2,
    layerParam,
    layerSeed,
    sockStart,
    sockCount,
    sockTimes,
    sockMode,
    sockX,
    sockY,
    sockRotRad,
    sockEasing,
  };
}

/**
 * Preallocated pose workspace for one character instance.
 * World transform per bone is 6 floats: [a, b, c, d, tx, ty]
 * where x' = a*x + c*y + tx and y' = b*x + d*y + ty.
 */
export const FLOATS_PER_WORLD_BONE = 6;
export const FLOATS_PER_SOCKET = 4; // [tx, ty, rotRad, isWorldOverride]

export interface RigPoseState {
  readonly localX: Float32Array;
  readonly localY: Float32Array;
  readonly localRotRad: Float32Array;
  readonly localScaleX: Float32Array;
  readonly localScaleY: Float32Array;

  readonly blendX: Float32Array;
  readonly blendY: Float32Array;
  readonly blendRotRad: Float32Array;
  readonly blendScaleX: Float32Array;
  readonly blendScaleY: Float32Array;

  readonly worldTransforms: Float32Array;
  readonly worldRotRad: Float32Array;
  readonly socketWorld: Float32Array;

  readonly drawOrder: Int32Array;
  readonly baseSlotAttachments: Int32Array;
  readonly slotAttachments: Int32Array;
  readonly firedEvents: Int32Array;
  firedEventCount: number;

  // Deterministic spring-damper physics state (preallocated, zero-GC)
  readonly physAngleOffset: Float32Array;
  readonly physAngularVel: Float32Array;
  readonly physPrevParentX: Float32Array;
  readonly physPrevParentY: Float32Array;
  readonly physPrevParentRot: Float32Array;
  readonly physInitialized: Uint8Array;
  physTime: number;
}

export function createPoseState(rig: CompiledRig, maxEventsPerStep = 64): RigPoseState {
  const B = rig.boneCount;
  const P = rig.physicsCount;
  const drawOrder = new Int32Array(rig.slotCount);
  drawOrder.set(rig.defaultDrawOrder);
  const baseSlotAttachments = new Int32Array(rig.slotCount);
  baseSlotAttachments.set(rig.defaultSlotAttachment);
  const slotAttachments = new Int32Array(rig.slotCount);
  slotAttachments.set(rig.defaultSlotAttachment);

  return {
    localX: new Float32Array(B),
    localY: new Float32Array(B),
    localRotRad: new Float32Array(B),
    localScaleX: new Float32Array(B),
    localScaleY: new Float32Array(B),
    blendX: new Float32Array(B),
    blendY: new Float32Array(B),
    blendRotRad: new Float32Array(B),
    blendScaleX: new Float32Array(B),
    blendScaleY: new Float32Array(B),
    worldTransforms: new Float32Array(B * FLOATS_PER_WORLD_BONE),
    worldRotRad: new Float32Array(B),
    socketWorld: new Float32Array(rig.socketCount * FLOATS_PER_SOCKET),
    drawOrder,
    baseSlotAttachments,
    slotAttachments,
    firedEvents: new Int32Array(maxEventsPerStep),
    firedEventCount: 0,
    physAngleOffset: new Float32Array(P),
    physAngularVel: new Float32Array(P),
    physPrevParentX: new Float32Array(P),
    physPrevParentY: new Float32Array(P),
    physPrevParentRot: new Float32Array(P),
    physInitialized: new Uint8Array(P),
    physTime: 0,
  };
}

/** Reset deterministic secondary physics integrators on clip restart / seek. */
export function resetPhysicsState(pose: RigPoseState): void {
  pose.physAngleOffset.fill(0);
  pose.physAngularVel.fill(0);
  pose.physInitialized.fill(0);
  pose.physTime = 0;
}

/**
 * Evaluate Linear Blend Skinning (LBS) world vertices [x0, y0, x1, y1, ...] into outXY (zero-GC).
 */
export function evaluateMeshVertices(
  mesh: CompiledMesh,
  pose: RigPoseState,
  outXY: Float32Array,
): void {
  const W = pose.worldTransforms;
  const vCount = mesh.vertexCount;
  for (let v = 0; v < vCount; v++) {
    const start = mesh.infStart[v];
    const end = start + mesh.infCount[v];
    let wx = 0;
    let wy = 0;
    for (let k = start; k < end; k++) {
      const bOff = mesh.infBone[k] * FLOATS_PER_WORLD_BONE;
      const w = mesh.infWeight[k];
      const lx = mesh.infLocalX[k];
      const ly = mesh.infLocalY[k];
      wx += w * (W[bOff] * lx + W[bOff + 2] * ly + W[bOff + 4]);
      wy += w * (W[bOff + 1] * lx + W[bOff + 3] * ly + W[bOff + 5]);
    }
    outXY[v * 2] = wx;
    outXY[v * 2 + 1] = wy;
  }
}

/** Normalize time into [0, duration] (wrapping when loop is true, clamping otherwise). */
export function normalizeClipTime(time: number, duration: number, loop: boolean): number {
  if (!Number.isFinite(time) || duration <= 0) return 0;
  if (!loop) {
    if (time <= 0) return 0;
    if (time >= duration) return duration;
    return time;
  }
  const mod = time % duration;
  return mod < 0 ? mod + duration : mod;
}

function findSegment(times: Float32Array, start: number, count: number, t: number): number {
  // Returns index i in [0, count - 2] such that times[start + i] <= t <= times[start + i + 1].
  let lo = 0;
  let hi = count - 2;
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1;
    if (times[start + mid] <= t) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

function sampleScalar(
  times: Float32Array,
  vals: Float32Array,
  easings: Uint8Array,
  start: number,
  count: number,
  t: number,
): number {
  if (count === 1 || t <= times[start]) return vals[start];
  const last = start + count - 1;
  if (t >= times[last]) return vals[last];
  const seg = findSegment(times, start, count, t);
  const i0 = start + seg;
  const i1 = i0 + 1;
  const t0 = times[i0];
  const dt = times[i1] - t0;
  if (dt <= 0) return vals[i1];
  const u = evalEasingId(easings[i0], (t - t0) / dt);
  return vals[i0] + (vals[i1] - vals[i0]) * u;
}

function sampleVec2X(
  times: Float32Array,
  xs: Float32Array,
  easings: Uint8Array,
  start: number,
  count: number,
  t: number,
): number {
  return sampleScalar(times, xs, easings, start, count, t);
}

/**
 * Sample a compiled clip into the destination local pose arrays (zero-GC).
 * Writes absolute local transforms (rest + clip offset + procedural layers).
 */
export function sampleClipInto(
  rig: CompiledRig,
  clip: CompiledClip,
  rawTime: number,
  outX: Float32Array,
  outY: Float32Array,
  outRotRad: Float32Array,
  outScaleX: Float32Array,
  outScaleY: Float32Array,
): void {
  const t = normalizeClipTime(rawTime, clip.duration, clip.loop);
  const B = rig.boneCount;

  for (let b = 0; b < B; b++) {
    let x = rig.restX[b];
    let y = rig.restY[b];
    let rot = rig.restRotRad[b];
    let sx = rig.restScaleX[b];
    let sy = rig.restScaleY[b];

    const rc = clip.rotCount[b];
    if (rc > 0) {
      rot += sampleScalar(clip.rotTimes, clip.rotValsRad, clip.rotEasing, clip.rotStart[b], rc, t);
    }

    const tc = clip.trCount[b];
    if (tc > 0) {
      const ts = clip.trStart[b];
      x += sampleVec2X(clip.trTimes, clip.trX, clip.trEasing, ts, tc, t);
      y += sampleVec2X(clip.trTimes, clip.trY, clip.trEasing, ts, tc, t);
    }

    const sc = clip.scCount[b];
    if (sc > 0) {
      const ss = clip.scStart[b];
      sx *= sampleVec2X(clip.scTimes, clip.scX, clip.scEasing, ss, sc, t);
      sy *= sampleVec2X(clip.scTimes, clip.scY, clip.scEasing, ss, sc, t);
    }

    outX[b] = x;
    outY[b] = y;
    outRotRad[b] = rot;
    outScaleX[b] = sx;
    outScaleY[b] = sy;
  }

  // Additive procedural layers (deterministic, zero-GC).
  for (let i = 0; i < clip.layerCount; i++) {
    const kind = clip.layerKind[i];
    const b = clip.layerBone[i];
    const freq = clip.layerFreq[i];
    if (kind === 0) {
      // breathe
      const s = Math.sin(TWO_PI * freq * t + clip.layerParam[i]);
      outY[b] += clip.layerA0[i] * s;
      outRotRad[b] += clip.layerA1[i] * s;
      outScaleY[b] *= 1 + clip.layerA2[i] * s;
    } else if (kind === 1) {
      // shake (deterministic multi-harmonic oscillation with exponential decay)
      const decay = clip.layerParam[i];
      const env = decay > 0 ? Math.exp(-decay * t) : 1;
      const seedPhase = (clip.layerSeed[i] * 1.61803398875) % TWO_PI;
      const s1 = Math.sin(TWO_PI * freq * t + seedPhase);
      const s2 = Math.cos(TWO_PI * freq * 1.37 * t + seedPhase * 2.1);
      const s3 = Math.sin(TWO_PI * freq * 0.83 * t - seedPhase);
      outX[b] += clip.layerA0[i] * env * s1;
      outY[b] += clip.layerA1[i] * env * s2;
      outRotRad[b] += clip.layerA2[i] * env * s3;
    } else {
      // sway
      const s = Math.sin(TWO_PI * freq * t + clip.layerParam[i]);
      outRotRad[b] += clip.layerA0[i] * s;
    }
  }
}

/** Shortest signed angle difference (b - a) wrapped to [-PI, PI]. */
function shortestAngleDelta(a: number, b: number): number {
  let d = (b - a) % TWO_PI;
  if (d > Math.PI) d -= TWO_PI;
  else if (d < -Math.PI) d += TWO_PI;
  return d;
}

/**
 * Blend local pose A (in pose.local*) with pose B (in pose.blend*) by weight w in [0, 1].
 * w = 0 keeps A, w = 1 takes B. Zero-GC.
 */
export function blendLocalPoses(pose: RigPoseState, boneCount: number, rawWeight: number): void {
  const w = rawWeight <= 0 ? 0 : rawWeight >= 1 ? 1 : rawWeight;
  if (w === 0) return;
  const inv = 1 - w;
  for (let b = 0; b < boneCount; b++) {
    pose.localX[b] = pose.localX[b] * inv + pose.blendX[b] * w;
    pose.localY[b] = pose.localY[b] * inv + pose.blendY[b] * w;
    pose.localRotRad[b] = pose.localRotRad[b] + shortestAngleDelta(pose.localRotRad[b], pose.blendRotRad[b]) * w;
    pose.localScaleX[b] = pose.localScaleX[b] * inv + pose.blendScaleX[b] * w;
    pose.localScaleY[b] = pose.localScaleY[b] * inv + pose.blendScaleY[b] * w;
  }
}

/**
 * Evaluate draw order for clip at time t into pose.drawOrder (zero-GC).
 */
export function sampleDrawOrderInto(rig: CompiledRig, clip: CompiledClip, rawTime: number, pose: RigPoseState): void {
  if (clip.drawOrderCount === 0) {
    for (let s = 0; s < rig.slotCount; s++) pose.drawOrder[s] = rig.defaultDrawOrder[s];
    return;
  }
  const t = normalizeClipTime(rawTime, clip.duration, clip.loop);
  if (t < clip.drawOrderTimes[0]) {
    for (let s = 0; s < rig.slotCount; s++) pose.drawOrder[s] = rig.defaultDrawOrder[s];
    return;
  }
  let idx = clip.drawOrderCount - 1;
  for (let i = 0; i < clip.drawOrderCount - 1; i++) {
    if (t < clip.drawOrderTimes[i + 1]) {
      idx = i;
      break;
    }
  }
  const base = idx * rig.slotCount;
  for (let s = 0; s < rig.slotCount; s++) {
    pose.drawOrder[s] = clip.drawOrderSlots[base + s];
  }
}

/**
 * Evaluate clip slot attachment swap tracks into pose.slotAttachments (zero-GC).
 * Restores base (skin/manual) attachments first so clip-driven VFX slots never leak between clips.
 */
export function sampleSlotAttachmentsInto(
  rig: CompiledRig,
  clip: CompiledClip,
  rawTime: number,
  pose: RigPoseState,
): void {
  const S = rig.slotCount;
  for (let s = 0; s < S; s++) {
    pose.slotAttachments[s] = pose.baseSlotAttachments[s];
  }
  if (!clip.hasSlotTracks) return;
  const t = normalizeClipTime(rawTime, clip.duration, clip.loop);
  for (let s = 0; s < S; s++) {
    const count = clip.slotKeyCount[s];
    if (count === 0) continue;
    const start = clip.slotKeyStart[s];
    if (t < clip.slotKeyTimes[start]) continue;
    let idx = count - 1;
    for (let i = 0; i < count - 1; i++) {
      if (t < clip.slotKeyTimes[start + i + 1]) {
        idx = i;
        break;
      }
    }
    pose.slotAttachments[s] = clip.slotKeyAttachment[start + idx];
  }
}

function updateFkFrom(rig: CompiledRig, pose: RigPoseState, startBone: number): void {
  const W = pose.worldTransforms;
  for (let b = startBone; b < rig.boneCount; b++) {
    const p = rig.parentIndex[b];
    const lx = pose.localX[b];
    const ly = pose.localY[b];
    const lr = pose.localRotRad[b];
    const lsx = pose.localScaleX[b];
    const lsy = pose.localScaleY[b];
    const off = b * FLOATS_PER_WORLD_BONE;

    if (p < 0) {
      const cosR = Math.cos(lr);
      const sinR = Math.sin(lr);
      W[off] = cosR * lsx;
      W[off + 1] = sinR * lsx;
      W[off + 2] = -sinR * lsy;
      W[off + 3] = cosR * lsy;
      W[off + 4] = lx;
      W[off + 5] = ly;
      pose.worldRotRad[b] = lr;
    } else {
      const pOff = p * FLOATS_PER_WORLD_BONE;
      const pa = W[pOff];
      const pb = W[pOff + 1];
      const pc = W[pOff + 2];
      const pd = W[pOff + 3];
      const ptx = W[pOff + 4];
      const pty = W[pOff + 5];

      const tx = pa * lx + pc * ly + ptx;
      const ty = pb * lx + pd * ly + pty;

      const inh = rig.inheritRotation[b];
      if (inh >= 1) {
        const cosR = Math.cos(lr);
        const sinR = Math.sin(lr);
        const la = cosR * lsx;
        const lb = sinR * lsx;
        const lc = -sinR * lsy;
        const ld = cosR * lsy;
        W[off] = pa * la + pc * lb;
        W[off + 1] = pb * la + pd * lb;
        W[off + 2] = pa * lc + pc * ld;
        W[off + 3] = pb * lc + pd * ld;
        W[off + 4] = tx;
        W[off + 5] = ty;
        pose.worldRotRad[b] = pose.worldRotRad[p] + lr;
      } else {
        const wr = pose.worldRotRad[p] * inh + lr;
        const cosR = Math.cos(wr);
        const sinR = Math.sin(wr);
        const pScaleX = Math.hypot(pa, pb);
        const pScaleY = Math.hypot(pc, pd);
        const sx = pScaleX * lsx;
        const sy = pScaleY * lsy;
        W[off] = cosR * sx;
        W[off + 1] = sinR * sx;
        W[off + 2] = -sinR * sy;
        W[off + 3] = cosR * sy;
        W[off + 4] = tx;
        W[off + 5] = ty;
        pose.worldRotRad[b] = wr;
      }
    }
  }
}

/**
 * Apply deterministic rig constraints (copyRotation, 2-bone IK, spring-damper physics)
 * and solve world transforms + socket world transforms. Zero-GC.
 */
export function solveWorldTransforms(
  rig: CompiledRig,
  pose: RigPoseState,
  activeClip?: CompiledClip,
  activeTime?: number,
  applyConstraints = true,
  dt = 0,
): void {
  // 1. Copy-rotation constraints (e.g., pauldrons following upper arms).
  for (let i = 0; applyConstraints && i < rig.constraintCount; i++) {
    const b = rig.constraintBone[i];
    const target = rig.constraintTarget[i];
    const targetDelta = pose.localRotRad[target] - rig.restRotRad[target];
    pose.localRotRad[b] += targetDelta * rig.constraintMix[i] + rig.constraintOffsetRad[i];
  }

  // 2. Forward kinematics in topological order.
  updateFkFrom(rig, pose, 0);

  // 2b. Analytical 2-bone IK constraints (legs planted at y = ground, knees strictly forward/backward).
  const W = pose.worldTransforms;
  for (let i = 0; applyConstraints && i < rig.ikCount; i++) {
    const mix = rig.ikMix[i];
    if (mix <= 0) continue;
    const upper = rig.ikUpper[i];
    const lower = rig.ikLower[i];
    const eff = rig.ikEffector[i];
    const tgt = rig.ikTarget[i];
    const bend = rig.ikBendDir[i];

    const uOff = upper * FLOATS_PER_WORLD_BONE;
    const lOff = lower * FLOATS_PER_WORLD_BONE;
    const eOff = eff * FLOATS_PER_WORLD_BONE;
    const tOff = tgt * FLOATS_PER_WORLD_BONE;

    const ux = W[uOff + 4];
    const uy = W[uOff + 5];
    const len1 = Math.hypot(W[lOff + 4] - ux, W[lOff + 5] - uy);
    const len2 = Math.hypot(W[eOff + 4] - W[lOff + 4], W[eOff + 5] - W[lOff + 5]);
    if (len1 < 1e-4 || len2 < 1e-4) continue;

    const dx = W[tOff + 4] - ux;
    const dy = W[tOff + 5] - uy;
    const dist = Math.hypot(dx, dy);
    const minReach = Math.abs(len1 - len2) + 1e-4;
    const maxReach = len1 + len2 - 1e-4;
    const reach = dist < minReach ? minReach : dist > maxReach ? maxReach : dist;
    const dir = dist > 1e-5 ? Math.atan2(dy, dx) : Math.atan2(W[eOff + 5] - uy, W[eOff + 4] - ux);

    let cosA = (len1 * len1 + reach * reach - len2 * len2) / (2 * len1 * reach);
    if (cosA < -1) cosA = -1;
    else if (cosA > 1) cosA = 1;

    const desiredUpperDir = dir + bend * Math.acos(cosA);
    const currentUpperDir = Math.atan2(W[lOff + 5] - uy, W[lOff + 4] - ux);
    pose.localRotRad[upper] += shortestAngleDelta(currentUpperDir, desiredUpperDir) * mix;
    updateFkFrom(rig, pose, upper);

    const wristX = ux + Math.cos(dir) * reach;
    const wristY = uy + Math.sin(dir) * reach;
    const currentLowerDir = Math.atan2(W[eOff + 5] - W[lOff + 5], W[eOff + 4] - W[lOff + 4]);
    const desiredLowerDir = Math.atan2(wristY - W[lOff + 5], wristX - W[lOff + 4]);
    pose.localRotRad[lower] += shortestAngleDelta(currentLowerDir, desiredLowerDir) * mix;
    updateFkFrom(rig, pose, lower);

    if (rig.ikMatchRot[i] === 1) {
      const targetWorldRot = pose.worldRotRad[tgt];
      pose.localRotRad[eff] += shortestAngleDelta(pose.worldRotRad[eff], targetWorldRot) * mix;
      updateFkFrom(rig, pose, eff);
    }
  }

  // 2c. Deterministic spring-damper physics constraints (cloaks, hair, hanging chains).
  if (applyConstraints && rig.physicsCount > 0) {
    const stepDt = dt > 0 && Number.isFinite(dt) ? Math.min(0.05, dt) : 0;
    if (stepDt > 0) pose.physTime += stepDt;
    const pTime = activeTime !== undefined && stepDt === 0 ? activeTime : pose.physTime;

    for (let i = 0; i < rig.physicsCount; i++) {
      const b = rig.physBone[i];
      const mix = rig.physMix[i];
      if (mix <= 0) continue;
      const p = rig.parentIndex[b];
      const bOff = b * FLOATS_PER_WORLD_BONE;
      const px = p >= 0 ? W[p * FLOATS_PER_WORLD_BONE + 4] : W[bOff + 4];
      const py = p >= 0 ? W[p * FLOATS_PER_WORLD_BONE + 5] : W[bOff + 5];
      const pRot = p >= 0 ? pose.worldRotRad[p] : pose.worldRotRad[b];

      if (pose.physInitialized[i] === 0) {
        pose.physPrevParentX[i] = px;
        pose.physPrevParentY[i] = py;
        pose.physPrevParentRot[i] = pRot;
        pose.physAngleOffset[i] = 0;
        pose.physAngularVel[i] = 0;
        pose.physInitialized[i] = 1;
      } else if (stepDt > 0) {
        const vx = (px - pose.physPrevParentX[i]) / stepDt;
        const vy = (py - pose.physPrevParentY[i]) / stepDt;
        const vRot = shortestAngleDelta(pose.physPrevParentRot[i], pRot) / stepDt;
        pose.physPrevParentX[i] = px;
        pose.physPrevParentY[i] = py;
        pose.physPrevParentRot[i] = pRot;

        const inertia = rig.physInertia[i];
        const strength = rig.physStrength[i];
        const damping = rig.physDamping[i];
        const gravity = rig.physGravity[i];
        const wind = rig.physWind[i];
        const windFreq = rig.physWindFreq[i];
        const windPhase = rig.physWindPhase[i];
        const limit = rig.physLimitRad[i];

        const substeps = Math.max(1, Math.min(8, Math.ceil(stepDt * 120)));
        const h = stepDt / substeps;
        let angle = pose.physAngleOffset[i];
        let vel = pose.physAngularVel[i];
        const baseWorldRot = pose.worldRotRad[b];

        for (let st = 0; st < substeps; st++) {
          const wRot = baseWorldRot + angle;
          const sinW = Math.sin(wRot);
          const cosW = Math.cos(wRot);
          const inertiaTorque =
            -inertia * (vx * -sinW + vy * cosW) * 0.012 - inertia * vRot * 0.35;
          const gravTorque = gravity * Math.sin(-Math.PI * 0.5 - wRot) * 0.15;
          const windTorque = wind * Math.sin(TWO_PI * windFreq * pTime + windPhase);
          const acc = -strength * angle - damping * vel + inertiaTorque + gravTorque + windTorque;
          vel += acc * h;
          angle += vel * h;
          if (angle > limit) {
            angle = limit;
            if (vel > 0) vel *= -0.15;
          } else if (angle < -limit) {
            angle = -limit;
            if (vel < 0) vel *= -0.15;
          }
        }
        pose.physAngleOffset[i] = angle;
        pose.physAngularVel[i] = vel;
      }

      if (pose.physAngleOffset[i] !== 0) {
        pose.localRotRad[b] += pose.physAngleOffset[i] * mix;
        updateFkFrom(rig, pose, b);
      }
    }
  }

  // 3. Socket world transforms (with optional clip world-space overrides like Oath on the floor).
  const SW = pose.socketWorld;
  const clipT =
    activeClip && activeTime !== undefined
      ? normalizeClipTime(activeTime, activeClip.duration, activeClip.loop)
      : 0;

  for (let s = 0; s < rig.socketCount; s++) {
    const sOff = s * FLOATS_PER_SOCKET;
    let overridden = false;

    if (activeClip && activeClip.sockCount[s] > 0) {
      const start = activeClip.sockStart[s];
      const count = activeClip.sockCount[s];
      // Determine active key segment.
      let seg = 0;
      if (clipT <= activeClip.sockTimes[start]) {
        seg = 0;
      } else if (clipT >= activeClip.sockTimes[start + count - 1]) {
        seg = count - 1;
      } else {
        seg = findSegment(activeClip.sockTimes, start, count, clipT);
      }
      const kIdx = start + seg;
      if (activeClip.sockMode[kIdx] === 1) {
        overridden = true;
        let wx = activeClip.sockX[kIdx];
        let wy = activeClip.sockY[kIdx];
        let wr = activeClip.sockRotRad[kIdx];
        if (seg < count - 1 && activeClip.sockMode[kIdx + 1] === 1) {
          const t0 = activeClip.sockTimes[kIdx];
          const dt = activeClip.sockTimes[kIdx + 1] - t0;
          if (dt > 0) {
            const u = evalEasingId(activeClip.sockEasing[kIdx], (clipT - t0) / dt);
            wx += (activeClip.sockX[kIdx + 1] - wx) * u;
            wy += (activeClip.sockY[kIdx + 1] - wy) * u;
            wr += shortestAngleDelta(wr, activeClip.sockRotRad[kIdx + 1]) * u;
          }
        }
        SW[sOff] = wx;
        SW[sOff + 1] = wy;
        SW[sOff + 2] = wr;
        SW[sOff + 3] = 1;
      }
    }

    if (!overridden) {
      const b = rig.socketBoneIndex[s];
      const bOff = b * FLOATS_PER_WORLD_BONE;
      const sx = rig.socketX[s];
      const sy = rig.socketY[s];
      SW[sOff] = W[bOff] * sx + W[bOff + 2] * sy + W[bOff + 4];
      SW[sOff + 1] = W[bOff + 1] * sx + W[bOff + 3] * sy + W[bOff + 5];
      SW[sOff + 2] = pose.worldRotRad[b] + rig.socketRotRad[s];
      SW[sOff + 3] = 0;
    }
  }
}

/**
 * Collect event indices crossed when advancing from prevTime to nextTime.
 * Fires each event strictly once per crossing, including across loop wraps.
 * Zero-GC: writes event indices into pose.firedEvents and sets pose.firedEventCount.
 */
export function collectCrossedEvents(
  clip: CompiledClip,
  prevTime: number,
  nextTime: number,
  wrapped: boolean,
  includeStartZero: boolean,
  pose: RigPoseState,
): number {
  let count = 0;
  const maxOut = pose.firedEvents.length;
  const times = clip.eventTimes;
  const N = clip.eventCount;

  if (N === 0) {
    pose.firedEventCount = 0;
    return 0;
  }

  if (!wrapped) {
    for (let i = 0; i < N; i++) {
      const et = times[i];
      const hit = includeStartZero ? (et >= prevTime && et <= nextTime) : (et > prevTime && et <= nextTime);
      if (hit && count < maxOut) {
        pose.firedEvents[count++] = i;
      }
    }
  } else {
    // Part 1: (prevTime, duration]
    for (let i = 0; i < N; i++) {
      const et = times[i];
      const hit = includeStartZero ? (et >= prevTime && et <= clip.duration) : (et > prevTime && et <= clip.duration);
      if (hit && count < maxOut) {
        pose.firedEvents[count++] = i;
      }
    }
    // Part 2: [0, nextTime] (skip exact duration to avoid double-fire if event at duration == 0)
    for (let i = 0; i < N; i++) {
      const et = times[i];
      if (et >= 0 && et <= nextTime && et < clip.duration && count < maxOut) {
        pose.firedEvents[count++] = i;
      }
    }
  }

  pose.firedEventCount = count;
  return count;
}

export function radToDeg(rad: number): number {
  return rad * RAD_TO_DEG;
}
