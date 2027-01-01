import { RigPlayer } from './player.ts';
import {
  FLOATS_PER_SOCKET,
  FLOATS_PER_WORLD_BONE,
  solveWorldTransforms,
  type CompiledClip,
  type CompiledRig,
  type RigPoseState,
} from './solver.ts';

export type EquipmentMode = 'empty' | 'one-hand' | 'two-hand';
export const EQUIPMENT_MODES: readonly EquipmentMode[] = ['empty', 'one-hand', 'two-hand'];

export interface TwoBoneChain {
  upper: number;
  lower: number;
  hand: number;
  bend: 1 | -1;
}

/** Solves a rigid arm without stretching. Unreachable targets stop at the arm's reach. */
export function solveTwoBoneGrip(
  rig: CompiledRig,
  pose: RigPoseState,
  chain: TwoBoneChain,
  targetX: number,
  targetY: number,
  targetRotation: number,
  clip?: CompiledClip,
  time = 0,
): boolean {
  const { upper, lower, hand, bend } = chain;
  if (rig.parentIndex[lower] !== upper || rig.parentIndex[hand] !== lower) return false;
  if (![targetX, targetY, targetRotation].every(Number.isFinite)) return false;
  const world = pose.worldTransforms;
  const u = upper * FLOATS_PER_WORLD_BONE;
  const l = lower * FLOATS_PER_WORLD_BONE;
  const h = hand * FLOATS_PER_WORLD_BONE;
  const x = world[u + 4];
  const y = world[u + 5];
  const upperLength = Math.hypot(world[l + 4] - x, world[l + 5] - y);
  const lowerLength = Math.hypot(world[h + 4] - world[l + 4], world[h + 5] - world[l + 5]);
  if (upperLength < 0.0001 || lowerLength < 0.0001) return false;
  const dx = targetX - x;
  const dy = targetY - y;
  const distance = Math.hypot(dx, dy);
  const reach = Math.max(Math.abs(upperLength - lowerLength) + 0.00001,
    Math.min(upperLength + lowerLength - 0.00001, distance));
  const direction = distance > 0.00001 ? Math.atan2(dy, dx) : Math.atan2(world[h + 5] - y, world[h + 4] - x);
  const cosine = Math.max(-1, Math.min(1,
    (upperLength * upperLength + reach * reach - lowerLength * lowerLength) / (2 * upperLength * reach)));
  const elbowAngle = direction + bend * Math.acos(cosine);
  const originalAngle = Math.atan2(world[l + 5] - y, world[l + 4] - x);
  pose.localRotRad[upper] += elbowAngle - originalAngle;
  solveWorldTransforms(rig, pose, clip, time, false);
  const wristX = x + Math.cos(direction) * reach;
  const wristY = y + Math.sin(direction) * reach;
  const forearmAngle = Math.atan2(world[h + 5] - world[l + 5], world[h + 4] - world[l + 4]);
  const desiredAngle = Math.atan2(wristY - world[l + 5], wristX - world[l + 4]);
  pose.localRotRad[lower] += desiredAngle - forearmAngle;
  solveWorldTransforms(rig, pose, clip, time, false);
  pose.localRotRad[hand] += targetRotation - pose.worldRotRad[hand];
  solveWorldTransforms(rig, pose, clip, time, false);
  return Math.hypot(world[h + 4] - targetX, world[h + 5] - targetY) < 0.1;
}

/** Equipment is derived from clip time, so scrubbing and interrupted actions agree with playback. */
export class EquipmentRigPlayer extends RigPlayer {
  private selected: EquipmentMode = 'one-hand';
  private equipped: EquipmentMode = 'one-hand';
  private entryEquipment: EquipmentMode = 'one-hand';
  private pickupEquipment: EquipmentMode = 'one-hand';
  private readonly offhand: TwoBoneChain | null;
  private readonly swordSocket: number | undefined;
  private readonly offhandSocket: number | undefined;
  private readonly handSocket: number | undefined;
  private gripReached = true;

  constructor(rig: CompiledRig, clips?: ReadonlyArray<CompiledClip>, mode: EquipmentMode = 'one-hand') {
    super(rig, clips);
    const upper = rig.boneNameToIndex.get('upper_arm_l');
    const lower = rig.boneNameToIndex.get('forearm_l');
    const hand = rig.boneNameToIndex.get('hand_l');
    this.offhand = upper !== undefined && lower !== undefined && hand !== undefined
      ? { upper, lower, hand, bend: -1 } : null;
    this.swordSocket = rig.socketNameToIndex.get('sword_r');
    this.offhandSocket = rig.socketNameToIndex.get('sword_l');
    this.handSocket = rig.socketNameToIndex.get('grip_l');
    this.setEquipment(mode);
  }

  get equipment(): EquipmentMode { return this.equipped; }
  get selectedEquipment(): EquipmentMode { return this.selected; }
  get offhandGripReached(): boolean { return this.gripReached; }

  setEquipment(mode: EquipmentMode): void {
    this.selected = mode;
    this.equipped = mode;
    this.entryEquipment = mode;
    this.pickupEquipment = mode === 'empty' ? 'one-hand' : mode;
    this.evaluatePose();
  }

  override play(clipId: string, crossfadeSeconds = 0): boolean {
    if (!this.getClip(clipId)) return false;
    // Recover selected equipment cleanly when transitioning out of a completed die clip.
    this.entryEquipment = this.currentClipId === 'die' ? this.selected : this.equipped;
    this.pickupEquipment = this.selected === 'empty' ? 'one-hand' : this.selected;
    return super.play(clipId, crossfadeSeconds);
  }

  override setSkin(name: string | null): boolean {
    const applied = super.setSkin(name);
    if (applied) this.evaluatePose();
    return applied;
  }

  private eventTime(clip: CompiledClip, name: string, fallback: number): number {
    return clip.events.find((event) => event.name === name)?.time ?? clip.duration * fallback;
  }

  private handAttachment(slot: string, gripping: boolean): void {
    const index = this.rig.slotNameToIndex.get(slot);
    if (index === undefined) return;
    const attachment = this.rig.slotAttachmentMaps[index].get(gripping ? 'grip' : 'open');
    if (attachment !== undefined) this.pose.slotAttachments[index] = attachment;
  }

  protected override evaluatePose(dt = 0): void {
    super.evaluatePose(dt);
    const clip = this.getClip(this.currentClipId ?? '');
    this.equipped = this.entryEquipment;
    if (clip?.id === 'pickup') {
      this.equipped = this.time + 1e-7 >= this.eventTime(clip, 'grab', 0.5) ? this.pickupEquipment : 'empty';
    } else if (clip?.id === 'die' && this.time + 1e-7 >= this.eventTime(clip, 'drop', 0.3)) {
      this.equipped = 'empty';
    }

    this.handAttachment('hand_r', this.equipped !== 'empty');
    this.handAttachment('hand_l', this.equipped === 'two-hand');
    const swordSlot = this.rig.slotNameToIndex.get('oath');
    const worldSword = this.swordSocket !== undefined && this.pose.socketWorld[this.swordSocket * FLOATS_PER_SOCKET + 3] === 1;
    const groundedSword = worldSword && (clip?.id === 'pickup' || (clip?.id === 'die' && this.entryEquipment !== 'empty'));
    if (swordSlot !== undefined) {
      this.pose.slotAttachments[swordSlot] = this.equipped !== 'empty' || groundedSword
        ? this.rig.defaultSlotAttachment[swordSlot] : -1;
    }

    this.gripReached = true;
    if (this.equipped !== 'two-hand' || !this.offhand || this.offhandSocket === undefined || worldSword) return;
    const target = this.offhandSocket * FLOATS_PER_SOCKET;
    let x = this.pose.socketWorld[target];
    let y = this.pose.socketWorld[target + 1];
    const rotation = this.pose.socketWorld[target + 2];
    // An optional grip_l socket lets artists put the wrist pivot behind the closed fist.
    if (this.handSocket !== undefined) {
      const gx = this.rig.socketX[this.handSocket];
      const gy = this.rig.socketY[this.handSocket];
      const r = rotation - this.rig.socketRotRad[this.handSocket];
      x -= Math.cos(r) * gx - Math.sin(r) * gy;
      y -= Math.sin(r) * gx + Math.cos(r) * gy;
    }
    this.gripReached = solveTwoBoneGrip(this.rig, this.pose, this.offhand, x, y,
      rotation - (this.handSocket === undefined ? 0 : this.rig.socketRotRad[this.handSocket]), clip, this.time);
  }
}

export function createCharacterPlayer(rig: CompiledRig, clips: readonly CompiledClip[]): RigPlayer {
  return rig.id === 'sorceress' || rig.id === 'warrior_spine'
    ? new EquipmentRigPlayer(rig, clips)
    : new RigPlayer(rig, clips);
}
