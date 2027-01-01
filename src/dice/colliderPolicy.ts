import { GEOMETRY_FACE_CUTOFF, SPHERE_FACE_BUCKET, facesToFaceBucket, type BigNum } from './handoff.ts';

export const RENDER_MESH_FACE_CUTOFF = GEOMETRY_FACE_CUTOFF;
export const COLLIDER_EXACT_HULL_MAX = 8;
export const COLLIDER_STANDIN_HULL_MAX = 11;
export const COLLIDER_BALL_CUTOFF = 12;

export const BALL_ANGULAR_DAMPING = 2.6;
export const HULL_ANGULAR_DAMPING = 1.4;
export const BALL_LINEAR_DAMPING = 0.65;
export const HULL_LINEAR_DAMPING = 0.65;

export type ColliderShapeKind = 'cylinder' | 'cuboid' | 'exactHull' | 'standinHull' | 'ball';

export interface DieColliderSpec {
  readonly kind: ColliderShapeKind;
  readonly hullFaces: number;
  readonly radius: number;
  readonly halfHeight: number;
  readonly linearDamping: number;
  readonly angularDamping: number;
  readonly restitution: number;
  readonly friction: number;
}

const COIN_SPEC: DieColliderSpec = Object.freeze<DieColliderSpec>({
  kind: 'cylinder',
  hullFaces: 2,
  radius: 0.46,
  halfHeight: 0.11,
  linearDamping: HULL_LINEAR_DAMPING,
  angularDamping: HULL_ANGULAR_DAMPING,
  restitution: 0.25,
  friction: 0.62,
});

const CUBOID_SPEC: DieColliderSpec = Object.freeze<DieColliderSpec>({
  kind: 'cuboid',
  hullFaces: 6,
  radius: 0.42,
  halfHeight: 0.42,
  linearDamping: HULL_LINEAR_DAMPING,
  angularDamping: HULL_ANGULAR_DAMPING,
  restitution: 0.28,
  friction: 0.6,
});

// Uses an 8-face (6-vertex octahedron) stand-in convex hull for mid-range non-regular dice.
const STANDIN_HULL_SPEC: DieColliderSpec = Object.freeze<DieColliderSpec>({
  kind: 'standinHull',
  hullFaces: COLLIDER_EXACT_HULL_MAX,
  radius: 0.52,
  halfHeight: 0.52,
  linearDamping: HULL_LINEAR_DAMPING,
  angularDamping: HULL_ANGULAR_DAMPING,
  restitution: 0.28,
  friction: 0.6,
});

const BALL_SPEC: DieColliderSpec = Object.freeze<DieColliderSpec>({
  kind: 'ball',
  hullFaces: 0,
  radius: 0.46,
  halfHeight: 0.46,
  linearDamping: BALL_LINEAR_DAMPING,
  angularDamping: BALL_ANGULAR_DAMPING,
  restitution: 0.28,
  friction: 0.6,
});

const EXACT_HULL_SPECS = new Map<number, DieColliderSpec>();

function createExactHullSpec(faces: number): DieColliderSpec {
  return Object.freeze<DieColliderSpec>({
    kind: 'exactHull',
    hullFaces: faces,
    radius: 0.52,
    halfHeight: 0.52,
    linearDamping: HULL_LINEAR_DAMPING,
    angularDamping: HULL_ANGULAR_DAMPING,
    restitution: 0.28,
    friction: 0.6,
  });
}

// Pre-populate exact hull specs up to the render geometry cutoff so lookups never allocate.
for (let faces = 3; faces <= GEOMETRY_FACE_CUTOFF; faces += 1) {
  EXACT_HULL_SPECS.set(faces, createExactHullSpec(faces));
}

function getExactHullSpec(faces: number): DieColliderSpec {
  const cached = EXACT_HULL_SPECS.get(faces);
  if (cached !== undefined) {
    return cached;
  }
  const spec = createExactHullSpec(faces);
  if (faces <= GEOMETRY_FACE_CUTOFF) {
    EXACT_HULL_SPECS.set(faces, spec);
  }
  return spec;
}

/**
 * Resolves a die face count into its canonical geometry/collider face bucket.
 */
export function resolveDieFaceBucket(faces: BigNum | number): number {
  return facesToFaceBucket(faces);
}

/**
 * Selects the pre-allocated physics collider specification for a die face count.
 * When `simpleHulls` is enabled, uses primitives, low-vertex stand-in hulls, and balls
 * to keep broad/narrow-phase collision fast for large dice counts.
 */
export function selectDieColliderSpec(faces: BigNum | number, simpleHulls = true): DieColliderSpec {
  const bucket = resolveDieFaceBucket(faces);

  if (bucket === SPHERE_FACE_BUCKET) {
    return BALL_SPEC;
  }

  if (bucket <= 2) {
    return COIN_SPEC;
  }

  if (!simpleHulls) {
    if (bucket > GEOMETRY_FACE_CUTOFF) {
      return BALL_SPEC;
    }
    return getExactHullSpec(bucket);
  }

  if (bucket >= COLLIDER_BALL_CUTOFF) {
    return BALL_SPEC;
  }

  if (bucket === 6) {
    return CUBOID_SPEC;
  }

  if (bucket === 3 || bucket === 4 || bucket === 5 || bucket === COLLIDER_EXACT_HULL_MAX) {
    return getExactHullSpec(bucket);
  }

  if (bucket <= COLLIDER_STANDIN_HULL_MAX) {
    return STANDIN_HULL_SPEC;
  }

  return BALL_SPEC;
}

/**
 * Real hull used by budgeted dice whose face bucket would otherwise get a ball for cost reasons
 * (face buckets 12..100). Measured choice: the 12-vertex icosahedron (d20 hull) stand-in.
 * The exact d20 hull is the same 12-vertex solid; the exact d12 hull has 20 vertices and the
 * exact d30 hull has 56, and both cost clearly more per step.
 */
export const BUDGETED_HULL_STANDIN_FACES = 20;

const BUDGETED_HULL_SPEC: DieColliderSpec = Object.freeze<DieColliderSpec>({
  kind: 'standinHull',
  hullFaces: BUDGETED_HULL_STANDIN_FACES,
  radius: 0.52,
  halfHeight: 0.52,
  linearDamping: HULL_LINEAR_DAMPING,
  angularDamping: HULL_ANGULAR_DAMPING,
  restitution: 0.28,
  friction: 0.6,
});

/** Returns the shared collider spec for a budgeted hull slot. */
export function getBudgetedHullSpec(): DieColliderSpec {
  return BUDGETED_HULL_SPEC;
}
