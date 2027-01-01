import type RAPIER_NS from '@dimforge/rapier3d-compat';
import { SeededRng } from '../engine/rng.ts';
import { fromNumber, toNumber, type BigNum } from '../game/core/bigNum.ts';
import { resolveFacesBigNum, rollUniform } from '../game/core/diceRoll.ts';
import { SPHERE_FACE_BUCKET, type DiceEventRings } from './handoff.ts';
import { extractUniqueVertices, getDieShape } from './nFaceGeometry.ts';
import { resolveDieFaceBucket, selectDieColliderSpec, type DieColliderSpec } from './colliderPolicy.ts';

export type RapierApi = typeof RAPIER_NS;

export interface ReshapableDie {
  id: number;
  faces: BigNum;
  faceBucket: number;
  targetFace: number;
  value: BigNum;
  body: RAPIER_NS.RigidBody;
  lowSpeedFrames: number;
  settling: boolean;
  settled: boolean;
  stamped: boolean;
  slerpT: number;
}

export interface ReshapeRequest {
  id: number;
  newFaces: BigNum | number;
}

export interface ReshapeResult {
  reshaped: number;
  elapsedMs: number;
}

const hullVertexCache = new Map<number, Float32Array>();

/**
 * Returns the cached convex hull vertex buffer for a polyhedral die face count,
 * extracting and caching it on first access so runtime reshapes avoid rebuilding geometry.
 */
export function getCachedHullVertices(faces: number): Float32Array {
  const cached = hullVertexCache.get(faces);
  if (cached !== undefined) {
    return cached;
  }

  const vertices = extractUniqueVertices(getDieShape(faces));
  hullVertexCache.set(faces, vertices);
  return vertices;
}

/**
 * Builds a Rapier collider descriptor matching the given die collider policy spec.
 */
export function buildRapierColliderDesc(
  rapier: RapierApi,
  spec: DieColliderSpec,
): RAPIER_NS.ColliderDesc {
  let desc: RAPIER_NS.ColliderDesc;

  switch (spec.kind) {
    case 'cylinder':
      desc = rapier.ColliderDesc.cylinder(spec.halfHeight, spec.radius);
      break;
    case 'cuboid':
      desc = rapier.ColliderDesc.cuboid(spec.radius, spec.radius, spec.radius);
      break;
    case 'ball':
      desc = rapier.ColliderDesc.ball(spec.radius);
      break;
    case 'exactHull':
    case 'standinHull': {
      const hullVertices = getCachedHullVertices(spec.hullFaces);
      desc =
        rapier.ColliderDesc.convexHull(hullVertices) ??
        rapier.ColliderDesc.ball(spec.radius);
      break;
    }
  }

  return desc
    .setRestitution(spec.restitution)
    .setFriction(spec.friction)
    .setDensity(1.0);
}

/**
 * Replaces all existing colliders attached to a rigid body with a single new collider
 * built from the provided spec, and updates the body's damping parameters.
 */
export function swapBodyCollider(
  rapier: RapierApi,
  world: RAPIER_NS.World,
  body: RAPIER_NS.RigidBody,
  spec: DieColliderSpec,
): void {
  // Iterate in reverse so removing colliders does not shift unvisited indices.
  for (let i = body.numColliders() - 1; i >= 0; i -= 1) {
    world.removeCollider(body.collider(i), false);
  }

  const desc = buildRapierColliderDesc(rapier, spec);
  world.createCollider(desc, body);

  body.setLinearDamping(spec.linearDamping);
  body.setAngularDamping(spec.angularDamping);
}

/**
 * Reshapes a single die in-place to a new face count: swaps its physics collider,
 * wakes it back into dynamic simulation if settled, rolls a new deterministic value,
 * resets settle state, and records a reshape event in the handoff ring buffer.
 */
export function reshapeDieBody(
  rapier: RapierApi,
  world: RAPIER_NS.World,
  die: ReshapableDie,
  newFacesInput: BigNum | number,
  simpleHulls: boolean,
  rng: SeededRng,
  eventRings: DiceEventRings,
): boolean {
  let newFaces = resolveFacesBigNum(newFacesInput);
  if (newFaces.exp10 < 0 || (newFaces.exp10 === 0 && newFaces.mantissa < 2)) {
    newFaces = fromNumber(2);
  }

  const fromBucket = die.faceBucket;
  const toBucket = resolveDieFaceBucket(newFaces);
  const spec = selectDieColliderSpec(newFaces, simpleHulls);

  swapBodyCollider(rapier, world, die.body, spec);

  // Switch fixed/settled dice back to dynamic so they can re-settle onto their new geometry.
  if (die.body.isFixed()) {
    die.body.setBodyType(rapier.RigidBodyType.Dynamic, true);
  }

  die.faces = newFaces;
  die.faceBucket = toBucket;

  const value = rollUniform(rng, newFaces);
  die.value = value;
  die.targetFace =
    toBucket === SPHERE_FACE_BUCKET
      ? 1
      : Math.max(1, Math.min(toBucket, Math.trunc(toNumber(value))));

  die.settled = false;
  die.settling = false;
  die.stamped = false;
  die.lowSpeedFrames = 0;
  die.slerpT = 0;

  if (eventRings.reshapeCount < eventRings.capacity) {
    const idx = eventRings.reshapeCount++;
    eventRings.reshapeIds[idx] = die.id;
    eventRings.reshapeFromBucket[idx] = fromBucket;
    eventRings.reshapeToBucket[idx] = toBucket;
  }

  return true;
}

/**
 * Applies a batch of die reshape requests using a shared deterministic RNG stream
 * and returns the count of reshaped dice alongside total elapsed wall-clock time.
 */
export function reshapeDiceBatch(
  rapier: RapierApi,
  world: RAPIER_NS.World,
  byId: ReadonlyMap<number, ReshapableDie>,
  requests: readonly ReshapeRequest[],
  simpleHulls: boolean,
  seed: number,
  eventRings: DiceEventRings,
): ReshapeResult {
  const startMs = performance.now();
  const rng = new SeededRng(seed);
  let reshaped = 0;

  for (const request of requests) {
    const die = byId.get(request.id);
    if (die === undefined) {
      continue;
    }

    if (reshapeDieBody(rapier, world, die, request.newFaces, simpleHulls, rng, eventRings)) {
      reshaped += 1;
    }
  }

  return {
    reshaped,
    elapsedMs: performance.now() - startMs,
  };
}
