import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ClipSchema, type ClipDefinition } from '../../src/anim/clipSchema.ts';
import { RigSchema, type RigDefinition } from '../../src/anim/rigSchema.ts';
import {
  compileRig,
  createPoseState,
  solveWorldTransforms,
  type CompiledRig,
  type RigPoseState,
} from '../../src/anim/solver.ts';
import { loadAtlasFromFiles, type LoadedAtlas } from './preview.ts';
import { writeClipFile } from './store.ts';

const RAD = Math.PI / 180;
const TAU = Math.PI * 2;
export const SORCERESS_TIMING = { idle: 2.8, walk: 0.8, attack: 0.48, hurt: 0.34, pickup: 0.76, die: 0.9 } as const;
export const SORCERESS_GRAB_TIME = 0.36;
export const SORCERESS_DROP_TIME = 0.2;
export type SorceressClipName = keyof typeof SORCERESS_TIMING;
export interface Point { x: number; y: number }
type Curve = readonly (readonly [number, number])[];

const clamp = (x: number, min: number, max: number): number => Math.min(max, Math.max(min, x));
const round = (x: number): number => Number(x.toFixed(5));
const smooth = (x: number): number => x * x * (3 - 2 * x);
const rotate = (p: Point, angle: number): Point => ({ x: Math.cos(angle) * p.x - Math.sin(angle) * p.y, y: Math.sin(angle) * p.x + Math.cos(angle) * p.y });
const add = (a: Point, b: Point): Point => ({ x: a.x + b.x, y: a.y + b.y });
const lerpPoint = (a: Point, b: Point, t: number): Point => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });

function curve(time: number, keys: Curve): number {
  if (time <= keys[0][0]) return keys[0][1];
  for (let k = 1; k < keys.length; k++) {
    if (time > keys[k][0]) continue;
    const [t0, v0] = keys[k - 1];
    const [t1, v1] = keys[k];
    return v0 + (v1 - v0) * smooth((time - t0) / (t1 - t0));
  }
  return keys[keys.length - 1][1];
}

function hull(points: Point[]): Point[] {
  const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  const cross = (a: Point, b: Point, c: Point): number => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  const half = (source: Point[]): Point[] => {
    const out: Point[] = [];
    for (const p of source) {
      while (out.length > 1 && cross(out[out.length - 2], out[out.length - 1], p) <= 0) out.pop();
      out.push(p);
    }
    return out.slice(0, -1);
  };
  return [...half(sorted), ...half(sorted.reverse())];
}

/** Opaque boundaries keep contact tied to painted soles and the sword's actual grip. */
export function attachmentHull(definition: RigDefinition, atlas: LoadedAtlas, slotName: string, socketSpace = false): Point[] {
  const slot = definition.slots.find((item) => item.name === slotName);
  if (!slot?.attachment) throw new Error(`Missing default attachment for ${slotName}`);
  const attachment = definition.attachments[slotName][slot.attachment];
  const frame = atlas.partLookup.get(attachment.part);
  if (!frame) throw new Error(`Missing atlas frame ${attachment.part}`);
  const pivotX = attachment.pivotX ?? frame.pivotX * frame.w;
  const pivotY = attachment.pivotY ?? frame.pivotY * frame.h;
  const points: Point[] = [];
  for (let y = 0; y < frame.h; y++) {
    let left = -1;
    let right = -1;
    for (let x = 0; x < frame.w; x++) {
      if (atlas.image.data[((frame.y + y) * atlas.image.width + frame.x + x) * 4 + 3] < 32) continue;
      if (left < 0) left = x;
      right = x;
    }
    if (left < 0) continue;
    for (const x of [left, right + 1]) {
      for (const yy of [y, y + 1]) {
        const point = { x: (x - pivotX) * attachment.scaleX, y: (pivotY - yy) * attachment.scaleY };
        points.push(socketSpace ? point : add(rotate(point, attachment.rotation * RAD), attachment));
      }
    }
  }
  if (points.length === 0) throw new Error(`Empty attachment ${slotName}`);
  return hull(points);
}

export interface SorceressMeasurements {
  ground: number;
  legLength: number;
  armLength: number;
  feet: Record<'l' | 'r', Point>;
  footOutlines: Record<'l' | 'r', Point[]>;
  swordOutline: Point[];
  groundSword: Point & { rotation: number };
}

class AuthorPose {
  readonly rig: CompiledRig;
  readonly pose: RigPoseState;
  readonly definition: RigDefinition;

  constructor(definition: RigDefinition) {
    this.definition = definition;
    this.rig = compileRig(definition);
    this.pose = createPoseState(this.rig);
    this.reset();
  }

  index(name: string): number {
    const i = this.rig.boneNameToIndex.get(name);
    if (i === undefined) throw new Error(`Sorceress authoring requires bone ${name}`);
    return i;
  }

  reset(): void {
    this.pose.localX.set(this.rig.restX);
    this.pose.localY.set(this.rig.restY);
    this.pose.localRotRad.set(this.rig.restRotRad);
    this.pose.localScaleX.set(this.rig.restScaleX);
    this.pose.localScaleY.set(this.rig.restScaleY);
    this.solve();
  }

  solve(): void { solveWorldTransforms(this.rig, this.pose); }

  point(name: string, local: Point = { x: 0, y: 0 }): Point {
    const i = this.index(name) * 6;
    const w = this.pose.worldTransforms;
    return { x: w[i] * local.x + w[i + 2] * local.y + w[i + 4], y: w[i + 1] * local.x + w[i + 3] * local.y + w[i + 5] };
  }

  rotation(name: string, degrees: number): void {
    const i = this.rig.boneNameToIndex.get(name);
    if (i !== undefined) this.pose.localRotRad[i] = this.rig.restRotRad[i] + degrees * RAD;
  }

  worldRotation(name: string, angle: number): void {
    const i = this.index(name);
    const parent = this.rig.parentIndex[i];
    this.pose.localRotRad[i] = angle - (parent < 0 ? 0 : this.pose.worldRotRad[parent] * this.rig.inheritRotation[i]);
  }

  length(middle: string, end: string): number {
    const m = this.index(middle);
    const e = this.index(end);
    return Math.hypot(this.rig.restX[m], this.rig.restY[m]) + Math.hypot(this.rig.restX[e], this.rig.restY[e]);
  }

  /** Solve the authored joint vectors, which need not point down or share a length. */
  limb(top: string, middle: string, end: string, target: Point, bend: number, endRotation: number): void {
    this.solve();
    const start = this.point(top);
    const mid = this.index(middle);
    const last = this.index(end);
    const a = Math.hypot(this.rig.restX[mid], this.rig.restY[mid]);
    const b = Math.hypot(this.rig.restX[last], this.rig.restY[last]);
    const dx = target.x - start.x;
    const dy = target.y - start.y;
    const distance = clamp(Math.hypot(dx, dy), Math.abs(a - b) + 0.001, a + b - 0.001);
    const direction = Math.atan2(dy, dx);
    const upperAngle = direction + bend * Math.acos(clamp((a * a + distance * distance - b * b) / (2 * a * distance), -1, 1));
    const elbow = { x: start.x + Math.cos(upperAngle) * a, y: start.y + Math.sin(upperAngle) * a };
    const reachable = { x: start.x + Math.cos(direction) * distance, y: start.y + Math.sin(direction) * distance };
    this.worldRotation(top, upperAngle - Math.atan2(this.rig.restY[mid], this.rig.restX[mid]));
    this.solve();
    this.worldRotation(middle, Math.atan2(reachable.y - elbow.y, reachable.x - elbow.x) - Math.atan2(this.rig.restY[last], this.rig.restX[last]));
    this.solve();
    this.worldRotation(end, endRotation);
    this.solve();
  }

  socket(): Point & { rotation: number } {
    const socket = this.definition.sockets.sword_r;
    return { ...this.point(socket.bone, socket), rotation: this.pose.worldRotRad[this.index(socket.bone)] / RAD + socket.rotation };
  }
}

function lowest(points: Point[], rotation: number): number {
  return Math.min(...points.map((p) => rotate(p, rotation).y));
}

export function measureSorceress(definition: RigDefinition, atlas: LoadedAtlas): SorceressMeasurements {
  const author = new AuthorPose(definition);
  const legLength = (author.length('shin_l', 'foot_l') + author.length('shin_r', 'foot_r')) / 2;
  const armLength = Math.min(author.length('forearm_l', 'hand_l'), author.length('forearm_r', 'hand_r'));
  const footOutlines = { l: attachmentHull(definition, atlas, 'foot_l'), r: attachmentHull(definition, atlas, 'foot_r') };
  const ground = Math.min(...(['l', 'r'] as const).flatMap((side) => footOutlines[side].map((p) => author.point(`foot_${side}`, p).y)));
  const feet = Object.fromEntries((['l', 'r'] as const).map((side) => [side, { x: author.point(`foot_${side}`).x, y: ground - lowest(footOutlines[side], 0) }])) as Record<'l' | 'r', Point>;
  const swordOutline = attachmentHull(definition, atlas, 'oath', true);
  // Rest Pip horizontally in front of her boots with hilt near her lead foot and blade pointing right (+90°).
  const groundSword = {
    x: Math.max(feet.l.x, feet.r.x) + legLength * 0.14,
    y: ground - lowest(swordOutline, Math.PI / 2),
    rotation: 90,
  };
  return { ground, legLength, armLength, feet, footOutlines, swordOutline, groundSword };
}

export function authorSorceressClips(definition: RigDefinition, atlas: LoadedAtlas): { clips: ClipDefinition[]; measurements: SorceressMeasurements } {
  const author = new AuthorPose(definition);
  const m = measureSorceress(definition, atlas);
  const L = m.legLength;
  const A = m.armLength;
  const pelvis = author.index('pelvis');
  const socket = definition.sockets.sword_r;
  const secondary = definition.sockets.sword_l;
  const gripL = definition.sockets.grip_l;
  if (!socket || socket.bone !== 'hand_r') throw new Error('Sorceress sword_r must use hand_r');
  const restPelvis = author.point('pelvis');
  const restShoulder = author.point('upper_arm_r');
  const stanceDrop = L * 0.075;
  const sampleRate = 120;

  // Neutral heroic combat stance shared at t=0 (and end of non-die clips) so transitions never snap.
  // Blade vector is (sin θ, -cos θ): +48° holds Pip diagonally down-right out in front of her.
  const IDLE_SWORD_X = 0.34;
  const IDLE_SWORD_Y = -0.46;
  const IDLE_SWORD_ANGLE = 48;

  const root = (x: number, y: number, angle: number, torso: number, head: number): void => {
    author.pose.localX[pelvis] = author.rig.restX[pelvis] + x;
    author.pose.localY[pelvis] = author.rig.restY[pelvis] - stanceDrop + y;
    author.rotation('pelvis', angle);
    author.rotation('torso', torso);
    author.rotation('head', head);
    author.solve();
  };

  const foot = (side: 'l' | 'r', x: number, lift: number, angle: number): void => {
    const target = { x, y: m.ground - lowest(m.footOutlines[side], angle * RAD) + lift };
    author.limb(`thigh_${side}`, `shin_${side}`, `foot_${side}`, target, 1, angle * RAD);
  };

  const planted = (): void => {
    foot('l', m.feet.l.x, 0, 0);
    foot('r', m.feet.r.x, 0, 0);
  };

  const swordWrist = (target: Point, angle: number, grip = socket): Point => {
    const offset = rotate(grip, (angle - socket.rotation) * RAD);
    return { x: target.x - offset.x, y: target.y - offset.y };
  };

  const reachRatio = (target: Point, angle: number): number => {
    const wrist = swordWrist(target, angle);
    const right = author.point('upper_arm_r');
    let ratio = Math.hypot(wrist.x - right.x, wrist.y - right.y) / author.length('forearm_r', 'hand_r');
    if (secondary) {
      const offset = rotate({ x: secondary.x - socket.x, y: secondary.y - socket.y }, (angle - socket.rotation) * RAD);
      let leftTarget = add(target, offset);
      if (gripL) {
        const handRot = (angle - socket.rotation + secondary.rotation - gripL.rotation) * RAD;
        const gOff = rotate({ x: gripL.x, y: gripL.y }, handRot);
        leftTarget = { x: leftTarget.x - gOff.x, y: leftTarget.y - gOff.y };
      }
      const left = author.point('upper_arm_l');
      ratio = Math.max(ratio, Math.hypot(leftTarget.x - left.x, leftTarget.y - left.y) / author.length('forearm_l', 'hand_l'));
    }
    return ratio;
  };

  const grip = (target: Point, angle: number, constrain = true): void => {
    let safe = { ...target };
    if (constrain) {
      for (let pass = 0; pass < 16; pass++) {
        const ratio = reachRatio(safe, angle);
        if (ratio <= 0.9) break;
        const right = author.point('upper_arm_r');
        const left = author.point('upper_arm_l');
        safe = lerpPoint({ x: (right.x + left.x) / 2, y: (right.y + left.y) / 2 }, safe, 0.88 / ratio);
      }
    }
    author.limb('upper_arm_r', 'forearm_r', 'hand_r', swordWrist(safe, angle), -1, (angle - socket.rotation) * RAD);
  };

  const shoulderGrip = (x: number, y: number): Point => {
    const right = author.point('upper_arm_r');
    const left = author.point('upper_arm_l');
    return { x: (right.x + left.x) / 2 + x * A, y: (right.y + left.y) / 2 + y * A };
  };

  // Expressive Slay-the-Spire Sorceress casting hand (elbow bends naturally downward, forearm rises forward-up).
  const castHand = (xOffset: number, yOffset: number, wristDeg = 132): void => {
    const shoulder = author.point('upper_arm_l');
    author.limb(
      'upper_arm_l',
      'forearm_l',
      'hand_l',
      { x: shoulder.x + A * (0.48 + xOffset), y: shoulder.y + A * (-0.08 + yOffset) },
      -1,
      wristDeg * RAD,
    );
  };

  const follow = (hair: number, back: number, front: number): void => {
    author.rotation('hair', hair);
    author.rotation('skirt_back', back);
    author.rotation('skirt_front', front);
    author.rotation('cape', back);
    author.solve();
  };

  const sample = (name: SorceressClipName, time: number): void => {
    author.reset();
    if (name === 'idle') {
      const phase = (TAU * time) / SORCERESS_TIMING.idle;
      const breath = 0.5 * (1 - Math.cos(phase));
      root(
        L * 0.008 * Math.sin(phase),
        L * 0.015 * breath,
        1.2 * Math.sin(phase),
        -2.6 * breath + 1.0 * Math.sin(phase),
        2.0 * Math.sin(phase - 0.45),
      );
      planted();
      grip(
        shoulderGrip(IDLE_SWORD_X + 0.02 * Math.sin(phase - 0.35), IDLE_SWORD_Y + 0.03 * breath),
        IDLE_SWORD_ANGLE + 4.5 * Math.sin(phase - 0.25),
      );
      castHand(0.035 * Math.sin(phase - 0.5), 0.055 * Math.sin(phase - 0.35), 132 + 7 * Math.sin(phase - 0.6));
      follow(2.5 * Math.sin(phase - 0.6), 5.0 * Math.sin(phase - 0.85), 2.2 * Math.sin(phase - 1.1));
    } else if (name === 'walk') {
      const cycle = time / SORCERESS_TIMING.walk;
      const phase = cycle * TAU;
      root(0, -L * 0.035 - L * 0.022 * Math.cos(phase * 2), 2.2 * Math.sin(phase), -4 - 2.4 * Math.sin(phase), 2.5 + 1.2 * Math.sin(phase));
      for (const side of ['l', 'r'] as const) {
        const p = (cycle + (side === 'l' ? 0.5 : 0)) % 1;
        const stance = 0.6;
        let x: number;
        let lift: number;
        let angle: number;
        if (p < stance) {
          const u = p / stance;
          x = (0.5 - u) * L * 0.38;
          lift = 0;
          angle = curve(u, [[0, 12], [0.18, 0], [0.7, 0], [1, -19]]);
        } else {
          const u = (p - stance) / (1 - stance);
          x = (smooth(u) - 0.5) * L * 0.38;
          lift = L * 0.1 * Math.sin(Math.PI * u);
          angle = curve(u, [[0, -19], [0.45, -7], [1, 12]]);
        }
        foot(side, m.feet[side].x + x, lift, angle);
      }
      grip(
        shoulderGrip(IDLE_SWORD_X - 0.07 * Math.sin(phase), IDLE_SWORD_Y + 0.03 * Math.cos(phase)),
        IDLE_SWORD_ANGLE - 8 * Math.sin(phase),
      );
      castHand(-0.14 * Math.sin(phase), -0.14 + 0.04 * Math.cos(phase), 118 - 14 * Math.sin(phase));
      follow(3.5 * Math.sin(phase - 0.8), 9 * Math.sin(phase - 0.6), 5 * Math.sin(phase - 1.1));
    } else if (name === 'attack') {
      // Slay-the-Spire 3-beat cleave: coil back & raise Pip high (+152°) -> wide outward-forward slash (+16°) -> impact hold -> spring settle.
      const load = curve(time, [[0, 0], [0.12, 1], [0.2, 0], [0.48, 0]]);
      const strike = curve(time, [[0, 0], [0.12, 0], [0.2, 1], [0.27, 0.94], [0.48, 0]]);
      const arcOut = curve(time, [[0, 0], [0.11, 0], [0.16, 1], [0.21, 0], [0.48, 0]]);
      root(
        L * (-0.048 * load + 0.072 * strike),
        -L * (0.035 * load + 0.048 * strike),
        6 * load - 7 * strike,
        13 * load - 17 * strike,
        -7 * load + 11 * strike,
      );
      planted();
      grip(
        shoulderGrip(
          IDLE_SWORD_X - 0.24 * load + 0.36 * strike + 0.32 * arcOut,
          IDLE_SWORD_Y + 0.64 * load + 0.06 * strike + 0.14 * arcOut,
        ),
        IDLE_SWORD_ANGLE + 104 * load - 32 * strike,
      );
      castHand(-0.22 * load - 0.18 * strike, 0.20 * load + 0.10 * strike, 132 + 26 * load - 14 * strike);
      follow(
        curve(time, [[0, 0], [0.13, -7], [0.23, 12], [0.34, -4], [0.48, 0]]),
        curve(time, [[0, 0], [0.13, -12], [0.24, 18], [0.36, -6], [0.48, 0]]),
        curve(time, [[0, 0], [0.14, 4], [0.25, -7], [0.36, 3], [0.48, 0]]),
      );
    } else if (name === 'hurt') {
      // Crisp 1-beat snap recoil + protective guard + resilient recovery.
      const hit = curve(time, [[0, 0], [0.055, 1], [0.13, 0.85], [0.34, 0]]);
      root(-L * 0.072 * hit, -L * 0.038 * hit, 7 * hit, 16 * hit, -14 * hit);
      planted();
      grip(
        shoulderGrip(IDLE_SWORD_X - 0.16 * hit, IDLE_SWORD_Y + 0.28 * hit),
        IDLE_SWORD_ANGLE + 40 * hit,
      );
      castHand(-0.24 * hit, 0.24 * hit, 158 * hit + 132 * (1 - hit));
      follow(
        curve(time, [[0, 0], [0.08, -10], [0.19, 4], [0.34, 0]]),
        curve(time, [[0, 0], [0.08, -16], [0.21, 6], [0.34, 0]]),
        -4 * hit,
      );
    } else if (name === 'pickup') {
      // Athletic crouch & reach straight to Pip on the floor (+90° blade pointing right) -> crisp grab -> proud lift back to idle.
      const crouch = curve(time, [[0, 0], [0.28, 0.96], [SORCERESS_GRAB_TIME, 1], [0.44, 0.92], [0.76, 0]]);
      const liftFlourish = curve(time, [[0, 0], [0.44, 0], [0.58, 1], [0.76, 0]]);
      root(
        L * (0.09 * crouch - 0.015 * liftFlourish),
        -L * 0.62 * crouch + L * 0.015 * liftFlourish,
        -8 * crouch + 2 * liftFlourish,
        -36 * crouch + 6 * liftFlourish,
        24 * crouch - 4 * liftFlourish,
      );
      const approach = curve(time, [[0, 0], [0.07, 0.04], [0.28, 0.95], [SORCERESS_GRAB_TIME, 1], [0.41, 1], [0.76, 0]]);
      const baseAngle = IDLE_SWORD_ANGLE + 36 * liftFlourish;
      const angle = baseAngle + (m.groundSword.rotation - baseAngle) * approach;
      const uprightTarget = shoulderGrip(IDLE_SWORD_X + 0.08 * liftFlourish, IDLE_SWORD_Y + 0.28 * liftFlourish);
      let target = lerpPoint(uprightTarget, m.groundSword, approach);
      for (let pass = 0; pass < 60 && reachRatio(target, angle) > 0.94; pass++) {
        author.pose.localY[pelvis] -= L * 0.005;
        author.solve();
        target = lerpPoint(shoulderGrip(IDLE_SWORD_X + 0.08 * liftFlourish, IDLE_SWORD_Y + 0.28 * liftFlourish), m.groundSword, approach);
      }
      planted();
      grip(target, angle, false);
      castHand(-0.34 * crouch + 0.06 * liftFlourish, -0.22 * crouch + 0.1 * liftFlourish, 132 - 52 * crouch + 12 * liftFlourish);
      follow(-8 * crouch, 15 * crouch - 5 * liftFlourish, -9 * crouch);
    } else {
      // Dramatic Slay-the-Spire collapse: stagger -> release Pip onto floor -> natural reclined fall on crypt stone (zero floor clipping!).
      const stagger = curve(time, [[0, 0], [0.14, 1], [0.3, 0], [0.9, 0]]);
      const collapse = curve(time, [[0, 0], [0.14, 0.05], [0.24, 0.14], [0.58, 0.94], [0.7, 1], [0.78, 0.98], [0.9, 1]]);
      const rootY = (m.ground + L * 0.30 - restPelvis.y + stanceDrop) * collapse - L * 0.04 * stagger;
      root(
        -L * 0.05 * stagger - L * 0.36 * collapse,
        rootY,
        7 * stagger + 80 * collapse,
        14 * stagger + 6 * collapse,
        -10 * stagger - 10 * collapse,
      );
      // Extend legs naturally along the stone floor as she collapses (relaxed legs, boots resting on stone).
      foot('l', m.feet.l.x + L * 0.66 * collapse, L * 0.05 * collapse, -82 * collapse);
      foot('r', m.feet.r.x + L * 0.58 * collapse, L * 0.03 * collapse, -78 * collapse);
      const release = curve(time, [[0, 0], [SORCERESS_DROP_TIME, 0], [0.68, 1], [0.9, 1]]);
      const lowHand = { x: author.point('pelvis').x - L * 0.06, y: m.ground + L * 0.22 };
      const target = lerpPoint(shoulderGrip(IDLE_SWORD_X - 0.1 * stagger, IDLE_SWORD_Y + 0.2 * stagger), lowHand, release);
      grip(target, IDLE_SWORD_ANGLE + 22 * stagger - 36 * release);
      const leftShoulder = author.point('upper_arm_l');
      const leftIdle = { x: leftShoulder.x + A * 0.48, y: leftShoulder.y - A * 0.08 };
      const leftRest = { x: author.point('pelvis').x - L * 0.22, y: m.ground + L * 0.24 };
      author.limb('upper_arm_l', 'forearm_l', 'hand_l', lerpPoint(leftIdle, leftRest, release), -1, (132 * (1 - release) + 42 * release) * RAD);
      follow(
        curve(time, [[0, 0], [0.22, -9], [0.58, -16], [0.74, 5], [0.9, 0]]),
        curve(time, [[0, 0], [0.2, -10], [0.6, -28], [0.76, -24], [0.9, -26]]),
        -12 * collapse,
      );
    }
  };

  const clips: ClipDefinition[] = [];
  for (const [name, duration] of Object.entries(SORCERESS_TIMING) as Array<[SorceressClipName, number]>) {
    const times = new Set<number>([0, duration]);
    for (let frame = 1; frame < Math.ceil(duration * sampleRate); frame++) times.add(round(frame / sampleRate));
    for (const t of name === 'pickup' ? [0.07, 0.28, 0.36, 0.41, 0.44, 0.58] : name === 'die' ? [0.14, 0.2, 0.24, 0.58, 0.64, 0.7, 0.78] : name === 'attack' ? [0.12, 0.2, 0.27] : name === 'hurt' ? [0.055, 0.13, 0.19] : []) times.add(t);
    const clip = ClipSchema.parse({ schemaVersion: 1, id: name, rigId: definition.id, duration, loop: name === 'idle' || name === 'walk' });
    for (const name of author.rig.boneNames) clip.bones[name] = { rotate: [] };
    clip.bones.pelvis.translate = [];
    const previous = new Map<string, number>();
    for (const time of [...times].sort((a, b) => a - b)) {
      sample(name, time);
      for (let b = 0; b < author.rig.boneCount; b++) {
        const bone = author.rig.boneNames[b];
        let degrees = (author.pose.localRotRad[b] - author.rig.restRotRad[b]) / RAD;
        const before = previous.get(bone) ?? degrees;
        while (degrees - before > 180) degrees -= 360;
        while (degrees - before < -180) degrees += 360;
        previous.set(bone, degrees);
        clip.bones[bone].rotate!.push({ time, value: round(degrees), easing: 'linear' });
      }
      clip.bones.pelvis.translate!.push({ time, x: round(author.pose.localX[pelvis] - author.rig.restX[pelvis]), y: round(author.pose.localY[pelvis] - author.rig.restY[pelvis]), easing: 'linear' });
    }
    // Static tracks remain explicit at both endpoints, making loop and hold intent inspectable.
    for (const timeline of Object.values(clip.bones)) {
      const keys = timeline.rotate!;
      if (keys.every((key) => Math.abs(key.value - keys[0].value) < 0.0001)) timeline.rotate = [keys[0], keys[keys.length - 1]];
    }
    if (name === 'attack') clip.events = [{ time: 0.13, name: 'swing', cueId: 'attack_whoosh' }, { time: 0.2, name: 'impact' }];
    if (name === 'hurt') clip.events = [{ time: 0.055, name: 'recoil' }];
    if (name === 'walk') clip.events = [{ time: 0, name: 'step_r' }, { time: 0.4, name: 'step_l' }];
    if (name === 'pickup') {
      sample(name, SORCERESS_GRAB_TIME);
      const contact = author.socket();
      clip.socketOverrides.sword_r = [
        { time: 0, mode: 'world', ...contact, easing: 'linear' },
        { time: SORCERESS_GRAB_TIME, mode: 'socket', x: 0, y: 0, rotation: 0, easing: 'linear' },
      ];
      clip.events = [{ time: SORCERESS_GRAB_TIME, name: 'grab', cueId: 'parry_clang', volume: 0.35 }];
    }
    if (name === 'die') {
      sample(name, SORCERESS_DROP_TIME);
      const release = author.socket();
      const landingRotation = 90;
      const landing = { x: Math.max(release.x + L * 0.24, Math.max(m.feet.l.x, m.feet.r.x) + L * 0.48), y: m.ground - lowest(m.swordOutline, landingRotation * RAD), rotation: landingRotation };
      const flightEnd = 0.58;
      const track = [{ time: 0, mode: 'socket' as const, x: 0, y: 0, rotation: 0, easing: 'linear' as const }];
      const worldTrack: ClipDefinition['socketOverrides'][string] = [];
      for (let frame = 0; frame <= 24; frame++) {
        const u = frame / 24;
        const angle = release.rotation + (landing.rotation - release.rotation) * u;
        const position = lerpPoint(release, landing, u);
        position.y += L * 0.16 * Math.sin(Math.PI * u);
        position.y = Math.max(position.y, m.ground - lowest(m.swordOutline, angle * RAD));
        worldTrack.push({ time: round(SORCERESS_DROP_TIME + (flightEnd - SORCERESS_DROP_TIME) * u), mode: 'world', ...position, rotation: angle, easing: 'linear' });
      }
      worldTrack.push({ time: 0.64, mode: 'world', ...landing, y: landing.y + L * 0.018, easing: 'sineOut' }, { time: 0.7, mode: 'world', ...landing, easing: 'sineIn' }, { time: duration, mode: 'world', ...landing, easing: 'linear' });
      clip.socketOverrides.sword_r = [...track, ...worldTrack];
      clip.events = [{ time: SORCERESS_DROP_TIME, name: 'drop' }, { time: flightEnd, name: 'sword_land', cueId: 'parry_clang', volume: 0.3 }, { time: 0.64, name: 'land' }];
    }
    clips.push(ClipSchema.parse(clip));
  }
  if (restShoulder.y <= m.ground) throw new Error('Sorceress shoulder lies below the measured floor');
  return { clips, measurements: m };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(import.meta.dirname, '../..');
  const definition = RigSchema.parse(JSON.parse(readFileSync(resolve(root, 'content/rigs/sorceress.rig.json'), 'utf8')));
  const atlas = loadAtlasFromFiles(resolve(root, 'public/assets/art/sorceress/sorceress_atlas.json'), resolve(root, 'public/assets/art/sorceress/sorceress_atlas.png'));
  const { clips, measurements } = authorSorceressClips(definition, atlas);
  const check = process.argv.includes('--check');
  const dryRun = process.argv.includes('--dry-run');
  for (const clip of clips) {
    if (check) {
      const saved = ClipSchema.parse(JSON.parse(readFileSync(resolve(root, `content/anims/sorceress/${clip.id}.anim.json`), 'utf8')));
      if (JSON.stringify(saved) !== JSON.stringify(clip)) throw new Error(`${clip.id} differs; run node tools/anim/authorSorceress.ts`);
    } else if (!dryRun) writeClipFile(resolve(root, 'content'), clip);
  }
  console.log(JSON.stringify({ clips: clips.map(({ id, duration }) => ({ id, duration })), ground: round(measurements.ground), legLength: round(measurements.legLength), armLength: round(measurements.armLength), checked: check, written: !check && !dryRun }));
}
