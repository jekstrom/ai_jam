import { SeededRng, hashSeed } from '../engine/rng.ts';
import {
  DIRECTION_DELTA,
  DIRECTIONS,
  OPPOSITE_DIRECTION,
  LEVEL_SCHEMA_VERSION,
  type Connector,
  type Direction,
  type FloorSpec,
  type FloorConnection,
  type GeneratedFloor,
  type PlacedRoom,
  type RoomChunk,
  type RoomSelector,
} from './schemas.ts';

export class LevelGenerationError extends Error {
  readonly details: Record<string, unknown>;
  constructor(message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = 'LevelGenerationError';
    this.details = details;
  }
}

export function toSeedNumber(seed: number | string): number {
  return typeof seed === 'string' ? hashSeed(seed) : seed >>> 0;
}

/** Connector tag compatibility: empty tag set on either side is a wildcard. */
export function connectorTagsCompatible(a: readonly string[], b: readonly string[]): boolean {
  if (a.length === 0 || b.length === 0) return true;
  return a.some((t) => b.includes(t));
}

export function connectorsMatch(a: Connector, b: Connector): boolean {
  return OPPOSITE_DIRECTION[a.direction] === b.direction && connectorTagsCompatible(a.tags, b.tags);
}

export function connectorsOnSide(room: RoomChunk, dir: Direction): Connector[] {
  return room.connectors.filter((c) => c.direction === dir).sort((a, b) => a.offset - b.offset || a.id.localeCompare(b.id));
}

export function roomMatchesSelector(room: RoomChunk, sel: RoomSelector): boolean {
  if (sel.roomIds.includes(room.id)) return true;
  return sel.tags.some((t) => room.tags.includes(t));
}

interface Placed {
  instanceId: string;
  room: RoomChunk;
  gx: number;
  gy: number;
  role: PlacedRoom['role'];
  pathIndex: number;
}

const key = (gx: number, gy: number) => `${gx},${gy}`;

function weightedPick<T extends { weight: number }>(items: readonly T[], rng: SeededRng): T {
  let total = 0;
  for (const it of items) total += it.weight;
  let roll = rng.nextFloat() * total;
  for (const it of items) {
    roll -= it.weight;
    if (roll < 0) return it;
  }
  return items[items.length - 1];
}

function shuffled<T>(items: readonly T[], rng: SeededRng): T[] {
  return rng.shuffle([...items]);
}

/**
 * Checks whether `candidate` placed at (gx, gy) is consistent with all occupied neighbours:
 * for every adjacent placed room, either both facing sides have a matching connector pair,
 * or neither side has a connector (solid walls touching). Returns the connections formed.
 */
function adjacencyCheck(
  candidate: RoomChunk,
  gx: number,
  gy: number,
  occupied: Map<string, Placed>,
): { ok: boolean; links: Array<{ dir: Direction; other: Placed; mine: Connector; theirs: Connector }> } {
  const links: Array<{ dir: Direction; other: Placed; mine: Connector; theirs: Connector }> = [];
  for (const dir of DIRECTIONS) {
    const d = DIRECTION_DELTA[dir];
    const other = occupied.get(key(gx + d.dx, gy + d.dy));
    if (!other) continue;
    const mine = connectorsOnSide(candidate, dir);
    const theirs = connectorsOnSide(other.room, OPPOSITE_DIRECTION[dir]);
    if (mine.length === 0 && theirs.length === 0) continue;
    let matched = false;
    for (const a of mine) {
      for (const b of theirs) {
        if (connectorTagsCompatible(a.tags, b.tags)) {
          links.push({ dir, other, mine: a, theirs: b });
          matched = true;
          break;
        }
      }
      if (matched) break;
    }
    if (!matched) return { ok: false, links: [] };
  }
  return { ok: true, links };
}

interface AttemptResult {
  placed: Placed[];
  connections: FloorConnection[];
}

function tryAttempt(spec: FloorSpec, pool: RoomChunk[], rng: SeededRng): AttemptResult | { failure: string } {
  const starts = pool.filter((r) => roomMatchesSelector(r, spec.start));
  const ends = pool.filter((r) => roomMatchesSelector(r, spec.end));
  if (starts.length === 0) return { failure: 'no room in the pool matches the start selector' };
  if (ends.length === 0) return { failure: 'no room in the pool matches the end selector' };
  const isEnd = (r: RoomChunk) => roomMatchesSelector(r, spec.end);
  const isStart = (r: RoomChunk) => roomMatchesSelector(r, spec.start);
  const middle = pool.filter((r) => !isEnd(r) && !isStart(r));

  const minP = Math.max(2, spec.minCriticalPath ?? spec.minRooms);
  const maxP = Math.min(spec.maxRooms, spec.maxCriticalPath ?? spec.maxRooms);
  if (maxP < minP) return { failure: 'critical path bounds are inconsistent with room bounds' };
  const pathLen = rng.intRange(minP, maxP);

  const occupied = new Map<string, Placed>();
  const placed: Placed[] = [];
  const connections: FloorConnection[] = [];
  let counter = 0;
  const place = (room: RoomChunk, gx: number, gy: number, role: Placed['role'], pathIndex: number): Placed => {
    const p: Placed = { instanceId: `r${counter++}`, room, gx, gy, role, pathIndex };
    occupied.set(key(gx, gy), p);
    placed.push(p);
    return p;
  };

  const start = place(weightedPick(shuffled(starts, rng).sort((a, b) => a.id.localeCompare(b.id)), rng), 0, 0, 'start', 0);

  // Critical path
  let current = start;
  for (let step = 1; step < pathLen; step++) {
    const last = step === pathLen - 1;
    const candidatesRooms = last ? ends : middle;
    type Move = { dir: Direction; room: RoomChunk; gx: number; gy: number; mine: Connector; theirs: Connector; weight: number };
    const moves: Move[] = [];
    for (const dir of shuffled(DIRECTIONS, rng)) {
      const d = DIRECTION_DELTA[dir];
      const gx = current.gx + d.dx;
      const gy = current.gy + d.dy;
      if (occupied.has(key(gx, gy))) continue;
      const exits = connectorsOnSide(current.room, dir);
      if (exits.length === 0) continue;
      for (const room of [...candidatesRooms].sort((a, b) => a.id.localeCompare(b.id))) {
        const entries = connectorsOnSide(room, OPPOSITE_DIRECTION[dir]);
        const pair = exits.flatMap((m) => entries.filter((t) => connectorTagsCompatible(m.tags, t.tags)).map((t) => ({ m, t })))[0];
        if (!pair) continue;
        const adj = adjacencyCheck(room, gx, gy, occupied);
        if (!adj.ok) continue;
        // Keep the path simple: intermediate rooms must not touch other placed rooms except the predecessor,
        // unless loops are allowed.
        if (!spec.allowLoops && adj.links.some((l) => l.other !== current)) continue;
        moves.push({ dir, room, gx, gy, mine: pair.m, theirs: pair.t, weight: room.weight });
      }
    }
    if (moves.length === 0) return { failure: `critical path blocked at step ${step}` };
    const mv = weightedPick(moves, rng);
    const next = place(mv.room, mv.gx, mv.gy, last ? 'end' : 'path', step);
    connections.push({
      from: current.instanceId,
      fromConnector: mv.mine.id,
      to: next.instanceId,
      toConnector: mv.theirs.id,
      direction: mv.dir,
      loop: false,
    });
    // Loop links formed with other neighbours
    const adj = adjacencyCheck(mv.room, mv.gx, mv.gy, occupied);
    for (const l of adj.links) {
      if (l.other === current || l.other === next) continue;
      connections.push({
        from: next.instanceId,
        fromConnector: l.mine.id,
        to: l.other.instanceId,
        toConnector: l.theirs.id,
        direction: l.dir,
        loop: true,
      });
    }
    current = next;
  }

  // Branches
  const usedConnectors = new Set<string>();
  for (const c of connections) {
    usedConnectors.add(`${c.from}:${c.fromConnector}`);
    usedConnectors.add(`${c.to}:${c.toConnector}`);
  }
  const branchSources = shuffled(placed.filter((p) => p.role !== 'end'), rng);
  for (const source of branchSources) {
    if (placed.length >= spec.maxRooms) break;
    for (const dir of shuffled(DIRECTIONS, rng)) {
      if (placed.length >= spec.maxRooms) break;
      const free = connectorsOnSide(source.room, dir).filter((c) => !usedConnectors.has(`${source.instanceId}:${c.id}`));
      if (free.length === 0) continue;
      const d = DIRECTION_DELTA[dir];
      if (occupied.has(key(source.gx + d.dx, source.gy + d.dy))) continue;
      if (rng.nextFloat() >= spec.branchChance) continue;
      let head = source;
      let headDir = dir;
      let headConn = free[0];
      const branchLen = rng.intRange(1, spec.maxBranchLength);
      for (let b = 0; b < branchLen && placed.length < spec.maxRooms; b++) {
        const dd = DIRECTION_DELTA[headDir];
        const gx = head.gx + dd.dx;
        const gy = head.gy + dd.dy;
        if (occupied.has(key(gx, gy))) break;
        type Cand = { room: RoomChunk; theirs: Connector; weight: number };
        const cands: Cand[] = [];
        for (const room of [...middle].sort((a, b2) => a.id.localeCompare(b2.id))) {
          const entries = connectorsOnSide(room, OPPOSITE_DIRECTION[headDir]).filter((t) =>
            connectorTagsCompatible(headConn.tags, t.tags),
          );
          if (entries.length === 0) continue;
          const adj = adjacencyCheck(room, gx, gy, occupied);
          if (!adj.ok) continue;
          if (!spec.allowLoops && adj.links.some((l) => l.other !== head)) continue;
          cands.push({ room, theirs: entries[0], weight: room.weight });
        }
        if (cands.length === 0) break;
        const pick = weightedPick(cands, rng);
        const node = place(pick.room, gx, gy, 'branch', -1);
        usedConnectors.add(`${head.instanceId}:${headConn.id}`);
        usedConnectors.add(`${node.instanceId}:${pick.theirs.id}`);
        connections.push({
          from: head.instanceId,
          fromConnector: headConn.id,
          to: node.instanceId,
          toConnector: pick.theirs.id,
          direction: headDir,
          loop: false,
        });
        const adj = adjacencyCheck(pick.room, gx, gy, occupied);
        for (const l of adj.links) {
          if (l.other === head) continue;
          connections.push({
            from: node.instanceId,
            fromConnector: l.mine.id,
            to: l.other.instanceId,
            toConnector: l.theirs.id,
            direction: l.dir,
            loop: true,
          });
        }
        // continue the branch straight or turn, from a free connector of the new node
        const options: Array<{ dir: Direction; conn: Connector }> = [];
        for (const nd of DIRECTIONS) {
          if (nd === OPPOSITE_DIRECTION[headDir]) continue;
          const dnd = DIRECTION_DELTA[nd];
          if (occupied.has(key(gx + dnd.dx, gy + dnd.dy))) continue;
          for (const c of connectorsOnSide(node.room, nd)) {
            if (!usedConnectors.has(`${node.instanceId}:${c.id}`)) options.push({ dir: nd, conn: c });
          }
        }
        if (options.length === 0) break;
        const straight = options.filter((o) => o.dir === headDir);
        const chosen = straight.length > 0 && rng.nextFloat() < 0.6 ? straight[0] : rng.pick(options);
        head = node;
        headDir = chosen.dir;
        headConn = chosen.conn;
      }
    }
  }

  if (placed.length < spec.minRooms) return { failure: `only ${placed.length} rooms placed (minRooms ${spec.minRooms})` };
  for (const tag of spec.requiredRoomTags) {
    if (!placed.some((p) => p.room.tags.includes(tag))) return { failure: `required room tag "${tag}" missing` };
  }
  return { placed, connections };
}

export interface GenerateOptions {
  seed: number | string;
}

export function selectRoomPool(spec: FloorSpec, rooms: readonly RoomChunk[]): RoomChunk[] {
  return rooms
    .filter((r) => (spec.roomIds.length > 0 ? spec.roomIds.includes(r.id) : true))
    .filter((r) => (spec.roomPoolTags.length > 0 ? spec.roomPoolTags.some((t) => r.tags.includes(t)) : true))
    .filter((r) => !spec.excludeRoomIds.includes(r.id))
    .sort((a, b) => a.id.localeCompare(b.id));
}

/** Deterministically stitches room chunks into a floor. Same spec + rooms + seed => identical floor. */
export function generateFloor(spec: FloorSpec, rooms: readonly RoomChunk[], options: GenerateOptions): GeneratedFloor {
  const seedUsed = toSeedNumber(options.seed);
  const pool = selectRoomPool(spec, rooms);
  if (pool.length === 0) {
    throw new LevelGenerationError(`Floor spec "${spec.id}" has an empty room pool`, { specId: spec.id });
  }
  const failures: Record<string, number> = {};
  for (let attempt = 0; attempt < spec.maxAttempts; attempt++) {
    const rng = new SeededRng(hashSeed(`${seedUsed}:${attempt}`));
    const result = tryAttempt(spec, pool, rng);
    if ('failure' in result) {
      failures[result.failure] = (failures[result.failure] ?? 0) + 1;
      continue;
    }
    const { placed, connections } = result;
    const degree = new Map<string, number>();
    for (const c of connections) {
      degree.set(c.from, (degree.get(c.from) ?? 0) + 1);
      degree.set(c.to, (degree.get(c.to) ?? 0) + 1);
    }
    const gxs = placed.map((p) => p.gx);
    const gys = placed.map((p) => p.gy);
    return {
      schemaVersion: LEVEL_SCHEMA_VERSION,
      specId: spec.id,
      seed: options.seed,
      seedUsed,
      rooms: placed.map((p) => ({
        instanceId: p.instanceId,
        roomId: p.room.id,
        gx: p.gx,
        gy: p.gy,
        role: p.role,
        pathIndex: p.pathIndex,
        tags: [...p.room.tags],
      })),
      connections,
      stats: {
        roomCount: placed.length,
        criticalPathLength: placed.filter((p) => p.pathIndex >= 0).length,
        branchRooms: placed.filter((p) => p.role === 'branch').length,
        connections: connections.length,
        loopConnections: connections.filter((c) => c.loop).length,
        deadEnds: placed.filter((p) => p.role !== 'start' && (degree.get(p.instanceId) ?? 0) <= 1).length,
        attempts: attempt + 1,
        bounds: {
          minGx: Math.min(...gxs),
          minGy: Math.min(...gys),
          maxGx: Math.max(...gxs),
          maxGy: Math.max(...gys),
        },
      },
    };
  }
  throw new LevelGenerationError(
    `Could not generate a floor for spec "${spec.id}" with seed ${JSON.stringify(options.seed)} in ${spec.maxAttempts} attempts`,
    { specId: spec.id, seedUsed, failures },
  );
}

/** Returns instance ids reachable from the start room through connections. */
export function reachableInstances(floor: GeneratedFloor): Set<string> {
  const start = floor.rooms.find((r) => r.role === 'start');
  const seen = new Set<string>();
  if (!start) return seen;
  const adj = new Map<string, string[]>();
  for (const c of floor.connections) {
    adj.set(c.from, [...(adj.get(c.from) ?? []), c.to]);
    adj.set(c.to, [...(adj.get(c.to) ?? []), c.from]);
  }
  const stack = [start.instanceId];
  seen.add(start.instanceId);
  while (stack.length > 0) {
    const cur = stack.pop() as string;
    for (const n of adj.get(cur) ?? []) {
      if (!seen.has(n)) {
        seen.add(n);
        stack.push(n);
      }
    }
  }
  return seen;
}
