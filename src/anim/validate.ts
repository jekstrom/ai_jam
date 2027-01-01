/**
 * Structural and referential validation for 2D skeletal rigs and animation clips.
 *
 * DOM-free. Returns structured ValidationIssue entries matching the repo convention.
 */
import type { SpriteAtlas } from '../assets/schemas.ts';
import type { ClipDefinition } from './clipSchema.ts';
import type { RigDefinition } from './rigSchema.ts';

export type AnimValidationSeverity = 'error' | 'warning';

export interface AnimValidationIssue {
  code: string;
  severity: AnimValidationSeverity;
  message: string;
  path?: string;
  source?: string;
}

export interface AnimValidationReport {
  valid: boolean;
  errorCount: number;
  warningCount: number;
  issues: AnimValidationIssue[];
  /** Topologically sorted bone indices (parent always precedes child), empty if invalid. */
  boneOrder: number[];
}

export interface ValidateRigOptions {
  source?: string;
  atlas?: SpriteAtlas;
}

export function validateRig(rig: RigDefinition, options?: ValidateRigOptions): AnimValidationReport {
  const issues: AnimValidationIssue[] = [];
  const src = options?.source ?? `rig:${rig.id}`;

  if (!Number.isFinite(rig.pixelsPerUnit) || rig.pixelsPerUnit <= 0) {
    issues.push({
      code: 'NON_FINITE_VALUE',
      severity: 'error',
      message: 'pixelsPerUnit must be a finite positive number',
      path: 'pixelsPerUnit',
      source: src,
    });
  }

  // 1. Bones: unique names, finite values, single root, parents exist, no cycles.
  const boneIndex = new Map<string, number>();
  const roots: string[] = [];

  for (let i = 0; i < rig.bones.length; i++) {
    const b = rig.bones[i];
    if (boneIndex.has(b.name)) {
      issues.push({
        code: 'DUPLICATE_BONE',
        severity: 'error',
        message: `Duplicate bone name "${b.name}"`,
        path: `bones.${i}.name`,
        source: src,
      });
    } else {
      boneIndex.set(b.name, i);
    }

    if (
      !Number.isFinite(b.x) ||
      !Number.isFinite(b.y) ||
      !Number.isFinite(b.rotation) ||
      !Number.isFinite(b.scaleX) ||
      !Number.isFinite(b.scaleY) ||
      !Number.isFinite(b.length)
    ) {
      issues.push({
        code: 'NON_FINITE_VALUE',
        severity: 'error',
        message: `Bone "${b.name}" has a non-finite transform value`,
        path: `bones.${i}`,
        source: src,
      });
    }

    if (!b.parent) {
      roots.push(b.name);
    }
  }

  if (roots.length === 0) {
    issues.push({
      code: 'MISSING_ROOT',
      severity: 'error',
      message: 'Rig must have exactly one root bone (a bone with no parent); found 0',
      path: 'bones',
      source: src,
    });
  } else if (roots.length > 1) {
    issues.push({
      code: 'MULTIPLE_ROOTS',
      severity: 'error',
      message: `Rig must have exactly one root bone; found ${roots.length} (${roots.join(', ')})`,
      path: 'bones',
      source: src,
    });
  }

  for (let i = 0; i < rig.bones.length; i++) {
    const b = rig.bones[i];
    if (b.parent) {
      if (b.parent === b.name) {
        issues.push({
          code: 'BONE_CYCLE',
          severity: 'error',
          message: `Bone "${b.name}" cannot be its own parent`,
          path: `bones.${i}.parent`,
          source: src,
        });
      } else if (!boneIndex.has(b.parent)) {
        issues.push({
          code: 'MISSING_PARENT_BONE',
          severity: 'error',
          message: `Bone "${b.name}" references unknown parent "${b.parent}"`,
          path: `bones.${i}.parent`,
          source: src,
        });
      }
    }
  }

  // Cycle detection + topological sort (0 = unvisited, 1 = visiting, 2 = visited).
  const state = new Uint8Array(rig.bones.length);
  const boneOrder: number[] = [];
  const visit = (idx: number): boolean => {
    if (state[idx] === 2) return true;
    if (state[idx] === 1) return false;
    state[idx] = 1;
    const parentName = rig.bones[idx].parent;
    if (parentName) {
      const pIdx = boneIndex.get(parentName);
      if (pIdx !== undefined && pIdx !== idx) {
        if (!visit(pIdx)) {
          issues.push({
            code: 'BONE_CYCLE',
            severity: 'error',
            message: `Bone "${rig.bones[idx].name}" is part of a parent cycle`,
            path: `bones.${idx}.parent`,
            source: src,
          });
          state[idx] = 2;
          return false;
        }
      }
    }
    state[idx] = 2;
    boneOrder.push(idx);
    return true;
  };
  for (let i = 0; i < rig.bones.length; i++) {
    if (state[i] === 0) visit(i);
  }


  // 1b. Constraints: copyRotation, 2-bone IK, and spring-damper physics.
  for (let i = 0; i < rig.constraints.length; i++) {
    const c = rig.constraints[i];
    if (c.kind === 'copyRotation') {
      if (!boneIndex.has(c.bone)) {
        issues.push({
          code: 'MISSING_CONSTRAINT_BONE',
          severity: 'error',
          message: `Constraint ${i} references unknown bone "${c.bone}"`,
          path: `constraints.${i}.bone`,
          source: src,
        });
      }
      if (!boneIndex.has(c.target)) {
        issues.push({
          code: 'MISSING_CONSTRAINT_TARGET',
          severity: 'error',
          message: `Constraint ${i} references unknown target bone "${c.target}"`,
          path: `constraints.${i}.target`,
          source: src,
        });
      }
      if (c.bone === c.target) {
        issues.push({
          code: 'SELF_CONSTRAINT',
          severity: 'error',
          message: `Constraint ${i} cannot target its own bone "${c.bone}"`,
          path: `constraints.${i}.target`,
          source: src,
        });
      }
      if (!Number.isFinite(c.mix) || c.mix < 0 || c.mix > 1) {
        issues.push({
          code: 'INVALID_CONSTRAINT_MIX',
          severity: 'error',
          message: `Constraint ${i} mix must be finite in [0, 1]`,
          path: `constraints.${i}.mix`,
          source: src,
        });
      }
    } else if (c.kind === 'ik') {
      const upperIdx = boneIndex.get(c.upper);
      const lowerIdx = boneIndex.get(c.lower);
      const effIdx = boneIndex.get(c.effector);
      const tgtIdx = boneIndex.get(c.target);
      if (upperIdx === undefined) {
        issues.push({
          code: 'MISSING_IK_BONE',
          severity: 'error',
          message: `IK constraint ${i} references unknown upper bone "${c.upper}"`,
          path: `constraints.${i}.upper`,
          source: src,
        });
      }
      if (lowerIdx === undefined) {
        issues.push({
          code: 'MISSING_IK_BONE',
          severity: 'error',
          message: `IK constraint ${i} references unknown lower bone "${c.lower}"`,
          path: `constraints.${i}.lower`,
          source: src,
        });
      } else if (rig.bones[lowerIdx].parent !== c.upper) {
        issues.push({
          code: 'INVALID_IK_CHAIN',
          severity: 'error',
          message: `IK constraint ${i} requires lower bone "${c.lower}" parent to be "${c.upper}"`,
          path: `constraints.${i}.lower`,
          source: src,
        });
      }
      if (effIdx === undefined) {
        issues.push({
          code: 'MISSING_IK_BONE',
          severity: 'error',
          message: `IK constraint ${i} references unknown effector bone "${c.effector}"`,
          path: `constraints.${i}.effector`,
          source: src,
        });
      } else if (rig.bones[effIdx].parent !== c.lower) {
        issues.push({
          code: 'INVALID_IK_CHAIN',
          severity: 'error',
          message: `IK constraint ${i} requires effector bone "${c.effector}" parent to be "${c.lower}"`,
          path: `constraints.${i}.effector`,
          source: src,
        });
      }
      if (tgtIdx === undefined) {
        issues.push({
          code: 'MISSING_CONSTRAINT_TARGET',
          severity: 'error',
          message: `IK constraint ${i} references unknown target bone "${c.target}"`,
          path: `constraints.${i}.target`,
          source: src,
        });
      } else if (c.target === c.upper || c.target === c.lower || c.target === c.effector) {
        issues.push({
          code: 'SELF_CONSTRAINT',
          severity: 'error',
          message: `IK constraint ${i} target "${c.target}" cannot be part of its own chain`,
          path: `constraints.${i}.target`,
          source: src,
        });
      }
      if (!Number.isFinite(c.mix) || c.mix < 0 || c.mix > 1) {
        issues.push({
          code: 'INVALID_CONSTRAINT_MIX',
          severity: 'error',
          message: `IK constraint ${i} mix must be finite in [0, 1]`,
          path: `constraints.${i}.mix`,
          source: src,
        });
      }
    } else if (c.kind === 'physics') {
      if (!boneIndex.has(c.bone)) {
        issues.push({
          code: 'MISSING_CONSTRAINT_BONE',
          severity: 'error',
          message: `Physics constraint ${i} references unknown bone "${c.bone}"`,
          path: `constraints.${i}.bone`,
          source: src,
        });
      }
      if (!Number.isFinite(c.mix) || c.mix < 0 || c.mix > 1) {
        issues.push({
          code: 'INVALID_CONSTRAINT_MIX',
          severity: 'error',
          message: `Physics constraint ${i} mix must be finite in [0, 1]`,
          path: `constraints.${i}.mix`,
          source: src,
        });
      }
    }
  }

  // 2. Slots: unique names, valid bone refs, default attachment resolves.
  const slotNames = new Set<string>();
  for (let i = 0; i < rig.slots.length; i++) {
    const slot = rig.slots[i];
    if (slotNames.has(slot.name)) {
      issues.push({
        code: 'DUPLICATE_SLOT',
        severity: 'error',
        message: `Duplicate slot name "${slot.name}"`,
        path: `slots.${i}.name`,
        source: src,
      });
    } else {
      slotNames.add(slot.name);
    }

    if (!boneIndex.has(slot.bone)) {
      issues.push({
        code: 'MISSING_SLOT_BONE',
        severity: 'error',
        message: `Slot "${slot.name}" references unknown bone "${slot.bone}"`,
        path: `slots.${i}.bone`,
        source: src,
      });
    }

    if (slot.attachment !== null && slot.attachment !== undefined) {
      const slotAtts = rig.attachments[slot.name];
      if (!slotAtts || !(slot.attachment in slotAtts)) {
        issues.push({
          code: 'MISSING_ATTACHMENT',
          severity: 'error',
          message: `Slot "${slot.name}" default attachment "${slot.attachment}" is not defined in attachments["${slot.name}"]`,
          path: `slots.${i}.attachment`,
          source: src,
        });
      }
    }
  }

  // 3. Attachments: every slot key must exist; optional atlas part resolution.
  const atlasParts = options?.atlas
    ? new Set(
        Object.values(options.atlas.frames)
          .map((f) => f.part)
          .filter((p): p is string => typeof p === 'string'),
      )
    : null;

  for (const [slotName, attMap] of Object.entries(rig.attachments)) {
    if (!slotNames.has(slotName)) {
      issues.push({
        code: 'UNKNOWN_ATTACHMENT_SLOT',
        severity: 'error',
        message: `Attachments entry "${slotName}" does not match any slot`,
        path: `attachments.${slotName}`,
        source: src,
      });
    }
    for (const [attName, att] of Object.entries(attMap)) {
      if (
        !Number.isFinite(att.x) ||
        !Number.isFinite(att.y) ||
        !Number.isFinite(att.rotation) ||
        !Number.isFinite(att.scaleX) ||
        !Number.isFinite(att.scaleY) ||
        (att.pivotX !== undefined && !Number.isFinite(att.pivotX)) ||
        (att.pivotY !== undefined && !Number.isFinite(att.pivotY))
      ) {
        issues.push({
          code: 'NON_FINITE_VALUE',
          severity: 'error',
          message: `Attachment "${slotName}.${attName}" has a non-finite value`,
          path: `attachments.${slotName}.${attName}`,
          source: src,
        });
      }
      if (atlasParts && !atlasParts.has(att.part)) {
        issues.push({
          code: 'MISSING_ATLAS_PART',
          severity: 'warning',
          message: `Attachment "${slotName}.${attName}" part "${att.part}" was not found in atlas "${options?.atlas?.id ?? ''}"`,
          path: `attachments.${slotName}.${attName}.part`,
          source: src,
        });
      }
      if (att.mesh) {
        const m = att.mesh;
        const vCount = m.vertices.length / 2;
        if (m.vertices.length % 2 !== 0 || m.uvs.length !== m.vertices.length) {
          issues.push({
            code: 'INVALID_MESH_GEOMETRY',
            severity: 'error',
            message: `Mesh on "${slotName}.${attName}" must have even vertices and matching uv count`,
            path: `attachments.${slotName}.${attName}.mesh`,
            source: src,
          });
        }
        if (m.triangles.length % 3 !== 0) {
          issues.push({
            code: 'INVALID_MESH_TRIANGLES',
            severity: 'error',
            message: `Mesh on "${slotName}.${attName}" triangles length must be a multiple of 3`,
            path: `attachments.${slotName}.${attName}.mesh.triangles`,
            source: src,
          });
        }
        for (let ti = 0; ti < m.triangles.length; ti++) {
          if (m.triangles[ti] >= vCount) {
            issues.push({
              code: 'MESH_INDEX_OUT_OF_RANGE',
              severity: 'error',
              message: `Mesh on "${slotName}.${attName}" triangle index ${m.triangles[ti]} out of range [0, ${vCount - 1}]`,
              path: `attachments.${slotName}.${attName}.mesh.triangles.${ti}`,
              source: src,
            });
            break;
          }
        }
        if (m.weights.length !== vCount) {
          issues.push({
            code: 'INVALID_MESH_WEIGHTS',
            severity: 'error',
            message: `Mesh on "${slotName}.${attName}" weights count (${m.weights.length}) must equal vertex count (${vCount})`,
            path: `attachments.${slotName}.${attName}.mesh.weights`,
            source: src,
          });
        } else {
          for (let vi = 0; vi < m.weights.length; vi++) {
            let sum = 0;
            for (const inf of m.weights[vi]) {
              if (!boneIndex.has(inf.bone)) {
                issues.push({
                  code: 'MISSING_MESH_WEIGHT_BONE',
                  severity: 'error',
                  message: `Mesh on "${slotName}.${attName}" vertex ${vi} references unknown bone "${inf.bone}"`,
                  path: `attachments.${slotName}.${attName}.mesh.weights.${vi}`,
                  source: src,
                });
              }
              sum += inf.weight;
            }
            if (Math.abs(sum - 1) > 0.02) {
              issues.push({
                code: 'UNNORMALIZED_MESH_WEIGHTS',
                severity: 'error',
                message: `Mesh on "${slotName}.${attName}" vertex ${vi} weights sum to ${sum.toFixed(4)} (expected ~1.0)`,
                path: `attachments.${slotName}.${attName}.mesh.weights.${vi}`,
                source: src,
              });
              break;
            }
          }
        }
      }
    }
  }

  // 4. Skins: slot and attachment references resolve.
  for (const [skinName, swaps] of Object.entries(rig.skins)) {
    for (const [slotName, attName] of Object.entries(swaps)) {
      if (!slotNames.has(slotName)) {
        issues.push({
          code: 'UNKNOWN_SKIN_SLOT',
          severity: 'error',
          message: `Skin "${skinName}" references unknown slot "${slotName}"`,
          path: `skins.${skinName}.${slotName}`,
          source: src,
        });
      } else if (attName !== null) {
        const slotAtts = rig.attachments[slotName];
        if (!slotAtts || !(attName in slotAtts)) {
          issues.push({
            code: 'MISSING_SKIN_ATTACHMENT',
            severity: 'error',
            message: `Skin "${skinName}" slot "${slotName}" references unknown attachment "${attName}"`,
            path: `skins.${skinName}.${slotName}`,
            source: src,
          });
        }
      }
    }
  }

  // 5. Sockets: bones exist; sword_r must be locked if present.
  for (const [socketName, socket] of Object.entries(rig.sockets)) {
    if (!boneIndex.has(socket.bone)) {
      issues.push({
        code: 'MISSING_SOCKET_BONE',
        severity: 'error',
        message: `Socket "${socketName}" references unknown bone "${socket.bone}"`,
        path: `sockets.${socketName}.bone`,
        source: src,
      });
    }
    if (!Number.isFinite(socket.x) || !Number.isFinite(socket.y) || !Number.isFinite(socket.rotation)) {
      issues.push({
        code: 'NON_FINITE_VALUE',
        severity: 'error',
        message: `Socket "${socketName}" has a non-finite transform value`,
        path: `sockets.${socketName}`,
        source: src,
      });
    }
    if (socketName === 'sword_r' && !socket.locked) {
      issues.push({
        code: 'UNLOCKED_SWORD_SOCKET',
        severity: 'error',
        message: 'Socket "sword_r" must have locked: true',
        path: 'sockets.sword_r.locked',
        source: src,
      });
    }
  }

  const errorCount = issues.filter((i) => i.severity === 'error').length;
  const warningCount = issues.filter((i) => i.severity === 'warning').length;
  return {
    valid: errorCount === 0,
    errorCount,
    warningCount,
    issues,
    boneOrder: errorCount === 0 ? boneOrder : [],
  };
}

export interface ValidateClipOptions {
  source?: string;
}

export function validateClip(
  clip: ClipDefinition,
  rig: RigDefinition,
  options?: ValidateClipOptions,
): Omit<AnimValidationReport, 'boneOrder'> {
  const issues: AnimValidationIssue[] = [];
  const src = options?.source ?? `clip:${clip.rigId}/${clip.id}`;

  if (clip.rigId !== rig.id) {
    issues.push({
      code: 'CLIP_RIG_MISMATCH',
      severity: 'error',
      message: `Clip "${clip.id}" targets rig "${clip.rigId}", but was validated against "${rig.id}"`,
      path: 'rigId',
      source: src,
    });
  }

  if (!Number.isFinite(clip.duration) || clip.duration <= 0) {
    issues.push({
      code: 'INVALID_DURATION',
      severity: 'error',
      message: 'Clip duration must be a finite positive number',
      path: 'duration',
      source: src,
    });
  }

  const boneNames = new Set(rig.bones.map((b) => b.name));
  const slotNames = new Set(rig.slots.map((s) => s.name));
  const socketNames = new Set(Object.keys(rig.sockets));

  const checkKeyTimes = (times: readonly number[], pathPrefix: string): void => {
    let prev = -Infinity;
    for (let i = 0; i < times.length; i++) {
      const t = times[i];
      if (!Number.isFinite(t)) {
        issues.push({
          code: 'NON_FINITE_VALUE',
          severity: 'error',
          message: `Keyframe time at ${pathPrefix}.${i} is not finite`,
          path: `${pathPrefix}.${i}.time`,
          source: src,
        });
        continue;
      }
      if (t < 0 || t > clip.duration) {
        issues.push({
          code: 'KEYFRAME_OUT_OF_RANGE',
          severity: 'error',
          message: `Keyframe time ${t} at ${pathPrefix}.${i} is outside [0, ${clip.duration}]`,
          path: `${pathPrefix}.${i}.time`,
          source: src,
        });
      }
      if (t < prev) {
        issues.push({
          code: 'UNSORTED_KEYFRAMES',
          severity: 'error',
          message: `Keyframes at ${pathPrefix}.${i} are not sorted (${t} < ${prev})`,
          path: `${pathPrefix}.${i}.time`,
          source: src,
        });
      }
      prev = t;
    }
  };

  for (const [boneName, timeline] of Object.entries(clip.bones)) {
    if (!boneNames.has(boneName)) {
      issues.push({
        code: 'UNKNOWN_CLIP_BONE',
        severity: 'error',
        message: `Clip "${clip.id}" references unknown bone "${boneName}"`,
        path: `bones.${boneName}`,
        source: src,
      });
    }
    if (timeline.rotate) {
      checkKeyTimes(timeline.rotate.map((k) => k.time), `bones.${boneName}.rotate`);
      for (let i = 0; i < timeline.rotate.length; i++) {
        if (!Number.isFinite(timeline.rotate[i].value)) {
          issues.push({
            code: 'NON_FINITE_VALUE',
            severity: 'error',
            message: `Non-finite rotate value at bones.${boneName}.rotate.${i}`,
            path: `bones.${boneName}.rotate.${i}.value`,
            source: src,
          });
        }
      }
    }
    if (timeline.translate) {
      checkKeyTimes(timeline.translate.map((k) => k.time), `bones.${boneName}.translate`);
      for (let i = 0; i < timeline.translate.length; i++) {
        const k = timeline.translate[i];
        if (!Number.isFinite(k.x) || !Number.isFinite(k.y)) {
          issues.push({
            code: 'NON_FINITE_VALUE',
            severity: 'error',
            message: `Non-finite translate value at bones.${boneName}.translate.${i}`,
            path: `bones.${boneName}.translate.${i}`,
            source: src,
          });
        }
      }
    }
    if (timeline.scale) {
      checkKeyTimes(timeline.scale.map((k) => k.time), `bones.${boneName}.scale`);
      for (let i = 0; i < timeline.scale.length; i++) {
        const k = timeline.scale[i];
        if (!Number.isFinite(k.x) || !Number.isFinite(k.y)) {
          issues.push({
            code: 'NON_FINITE_VALUE',
            severity: 'error',
            message: `Non-finite scale value at bones.${boneName}.scale.${i}`,
            path: `bones.${boneName}.scale.${i}`,
            source: src,
          });
        }
      }
    }
  }

  // Slot attachment timelines
  for (const [slotName, keys] of Object.entries(clip.slots ?? {})) {
    if (!slotNames.has(slotName)) {
      issues.push({
        code: 'UNKNOWN_CLIP_SLOT',
        severity: 'error',
        message: `Clip "${clip.id}" slots track references unknown slot "${slotName}"`,
        path: `slots.${slotName}`,
        source: src,
      });
    } else {
      const slotAtts = rig.attachments[slotName];
      for (let i = 0; i < keys.length; i++) {
        const att = keys[i].attachment;
        if (att !== null && (!slotAtts || !(att in slotAtts))) {
          issues.push({
            code: 'MISSING_CLIP_SLOT_ATTACHMENT',
            severity: 'error',
            message: `Clip "${clip.id}" slot "${slotName}" key ${i} references unknown attachment "${att}"`,
            path: `slots.${slotName}.${i}.attachment`,
            source: src,
          });
        }
      }
    }
    checkKeyTimes(keys.map((k) => k.time), `slots.${slotName}`);
  }

  // Draw order keys
  checkKeyTimes(clip.drawOrder.map((k) => k.time), 'drawOrder');
  for (let i = 0; i < clip.drawOrder.length; i++) {
    const key = clip.drawOrder[i];
    const seen = new Set<string>();
    for (const s of key.order) {
      if (!slotNames.has(s)) {
        issues.push({
          code: 'UNKNOWN_DRAW_ORDER_SLOT',
          severity: 'error',
          message: `Draw order key ${i} references unknown slot "${s}"`,
          path: `drawOrder.${i}.order`,
          source: src,
        });
      }
      if (seen.has(s)) {
        issues.push({
          code: 'DUPLICATE_DRAW_ORDER_SLOT',
          severity: 'error',
          message: `Draw order key ${i} lists slot "${s}" more than once`,
          path: `drawOrder.${i}.order`,
          source: src,
        });
      }
      seen.add(s);
    }
  }

  // Events
  checkKeyTimes(clip.events.map((e) => e.time), 'events');

  // Procedural layers
  for (let i = 0; i < clip.proceduralLayers.length; i++) {
    const layer = clip.proceduralLayers[i];
    if (!boneNames.has(layer.bone)) {
      issues.push({
        code: 'UNKNOWN_LAYER_BONE',
        severity: 'error',
        message: `Procedural layer ${i} ("${layer.kind}") references unknown bone "${layer.bone}"`,
        path: `proceduralLayers.${i}.bone`,
        source: src,
      });
    }
  }

  // Socket overrides
  for (const [socketName, keys] of Object.entries(clip.socketOverrides)) {
    if (!socketNames.has(socketName)) {
      issues.push({
        code: 'UNKNOWN_CLIP_SOCKET',
        severity: 'error',
        message: `Clip "${clip.id}" socketOverrides references unknown socket "${socketName}"`,
        path: `socketOverrides.${socketName}`,
        source: src,
      });    }
    checkKeyTimes(keys.map((k) => k.time), `socketOverrides.${socketName}`);
  }

  const errorCount = issues.filter((i) => i.severity === 'error').length;
  const warningCount = issues.filter((i) => i.severity === 'warning').length;
  return { valid: errorCount === 0, errorCount, warningCount, issues };
}
