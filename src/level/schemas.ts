import { z } from 'zod';
import { ContentIdSchema, TableIdSchema, TagSchema } from '../content/ids.ts';

/**
 * Level schemas (Phase D). Generic, game-neutral room/floor data model.
 * Zod is the single source of truth; JSON Schema is emitted via EXPORTED_SCHEMAS.
 * Every persisted level document carries its own `schemaVersion` (LEVEL_SCHEMA_VERSION),
 * independent from content documents.
 */
export const LEVEL_SCHEMA_VERSION = 1 as const;
export const LevelSchemaVersionSchema = z.literal(LEVEL_SCHEMA_VERSION);

const LocalIdSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z][a-z0-9_]*$/, 'Local id must match /^[a-z][a-z0-9_]*$/');

export const DirectionSchema = z.enum(['north', 'east', 'south', 'west']);
export type Direction = z.infer<typeof DirectionSchema>;

export const DIRECTIONS: readonly Direction[] = ['north', 'east', 'south', 'west'];

export const OPPOSITE_DIRECTION: Readonly<Record<Direction, Direction>> = {
  north: 'south',
  south: 'north',
  east: 'west',
  west: 'east',
};

export const DIRECTION_DELTA: Readonly<Record<Direction, { dx: number; dy: number }>> = {
  north: { dx: 0, dy: -1 },
  south: { dx: 0, dy: 1 },
  east: { dx: 1, dy: 0 },
  west: { dx: -1, dy: 0 },
};

const GridCoord = z.number().int().min(0).max(4096);
const GridSize = z.number().int().min(1).max(256);

/** A rectangular grid of integer cell values, row-major (index = y * width + x). */
export const TileLayerSchema = z
  .strictObject({
    name: LocalIdSchema,
    kind: z.enum(['intgrid', 'tiles']),
    width: GridSize,
    height: GridSize,
    /** Pixel size of one cell (informational; used by previews/importers). */
    gridSize: z.number().int().min(1).max(256).default(8),
    data: z.array(z.number().int().min(0)),
  })
  .refine((layer) => layer.data.length === layer.width * layer.height, {
    message: 'layer data length must equal width * height',
    path: ['data'],
  });
export type TileLayer = z.infer<typeof TileLayerSchema>;

/**
 * A door/connector on a room edge. `direction` is the side it faces.
 * `offset` is the tile index along that edge (x for north/south, y for east/west).
 * Two connectors match when they face opposite directions and their tag sets are compatible
 * (either side empty = wildcard, otherwise they must share at least one tag).
 */
export const ConnectorSchema = z.strictObject({
  id: LocalIdSchema,
  direction: DirectionSchema,
  offset: GridCoord,
  tags: z.array(TagSchema).default([]),
});
export type Connector = z.infer<typeof ConnectorSchema>;

export const MarkerKindSchema = z.enum(['spawn', 'loot', 'player_start', 'exit', 'marker']);
export type MarkerKind = z.infer<typeof MarkerKindSchema>;

/** Entity / spawn marker inside a room. `tableId` names the weighted table used to fill it. */
export const MarkerSchema = z.strictObject({
  id: LocalIdSchema,
  kind: MarkerKindSchema,
  x: GridCoord,
  y: GridCoord,
  tableId: TableIdSchema.optional(),
  tags: z.array(TagSchema).default([]),
  /** Minimum tile (Manhattan) distance to other placements of the same kind on the floor. */
  minDistance: z.number().int().min(0).max(256).optional(),
  /** Max picks drawn from the table for this marker. */
  count: z.number().int().min(1).max(64).default(1),
});
export type Marker = z.infer<typeof MarkerSchema>;

export const TriggerSchema = z.strictObject({
  id: LocalIdSchema,
  kind: LocalIdSchema,
  x: GridCoord,
  y: GridCoord,
  width: GridSize.default(1),
  height: GridSize.default(1),
  tags: z.array(TagSchema).default([]),
});
export type Trigger = z.infer<typeof TriggerSchema>;

export const RoomSourceSchema = z.strictObject({
  kind: z.enum(['json', 'ldtk']),
  path: z.string().min(1),
  level: z.string().min(1).optional(),
});

export const RoomChunkSchema = z
  .strictObject({
    schemaVersion: LevelSchemaVersionSchema,
    id: ContentIdSchema,
    width: GridSize,
    height: GridSize,
    layers: z.array(TileLayerSchema).default([]),
    connectors: z.array(ConnectorSchema).default([]),
    markers: z.array(MarkerSchema).default([]),
    triggers: z.array(TriggerSchema).default([]),
    tags: z.array(TagSchema).default([]),
    difficulty: z.number().min(0).finite().default(0),
    /** Relative selection weight when the generator picks among candidate rooms. */
    weight: z.number().positive().finite().default(1),
    source: RoomSourceSchema.optional(),
  })
  .superRefine((room, ctx) => {
    const ids = new Set<string>();
    room.layers.forEach((layer, i) => {
      if (layer.width !== room.width || layer.height !== room.height) {
        ctx.addIssue({
          code: 'custom',
          message: `layer "${layer.name}" is ${layer.width}x${layer.height} but room is ${room.width}x${room.height}`,
          path: ['layers', i],
        });
      }
      if (ids.has(`layer:${layer.name}`)) {
        ctx.addIssue({ code: 'custom', message: `duplicate layer name "${layer.name}"`, path: ['layers', i, 'name'] });
      }
      ids.add(`layer:${layer.name}`);
    });
    const connIds = new Set<string>();
    room.connectors.forEach((c, i) => {
      if (connIds.has(c.id)) {
        ctx.addIssue({ code: 'custom', message: `duplicate connector id "${c.id}"`, path: ['connectors', i, 'id'] });
      }
      connIds.add(c.id);
      const limit = c.direction === 'north' || c.direction === 'south' ? room.width : room.height;
      if (c.offset >= limit) {
        ctx.addIssue({
          code: 'custom',
          message: `connector "${c.id}" offset ${c.offset} is outside the ${c.direction} edge (length ${limit})`,
          path: ['connectors', i, 'offset'],
        });
      }
    });
    const markerIds = new Set<string>();
    room.markers.forEach((m, i) => {
      if (markerIds.has(m.id)) {
        ctx.addIssue({ code: 'custom', message: `duplicate marker id "${m.id}"`, path: ['markers', i, 'id'] });
      }
      markerIds.add(m.id);
      if (m.x >= room.width || m.y >= room.height) {
        ctx.addIssue({ code: 'custom', message: `marker "${m.id}" is outside the room`, path: ['markers', i] });
      }
    });
    const triggerIds = new Set<string>();
    room.triggers.forEach((t, i) => {
      if (triggerIds.has(t.id)) {
        ctx.addIssue({ code: 'custom', message: `duplicate trigger id "${t.id}"`, path: ['triggers', i, 'id'] });
      }
      triggerIds.add(t.id);
      if (t.x + t.width > room.width || t.y + t.height > room.height) {
        ctx.addIssue({ code: 'custom', message: `trigger "${t.id}" extends outside the room`, path: ['triggers', i] });
      }
    });
  });
export type RoomChunk = z.infer<typeof RoomChunkSchema>;

export const RoomSelectorSchema = z
  .strictObject({
    roomIds: z.array(ContentIdSchema).default([]),
    tags: z.array(TagSchema).default([]),
  })
  .refine((s) => s.roomIds.length > 0 || s.tags.length > 0, {
    message: 'selector must name at least one roomId or tag',
  });
export type RoomSelector = z.infer<typeof RoomSelectorSchema>;

export const PlacementRuleSchema = z.strictObject({
  id: LocalIdSchema,
  /** Marker kinds this rule fills. */
  markerKinds: z.array(MarkerKindSchema).min(1).default(['spawn']),
  /** Table used when the marker itself has no tableId. */
  tableId: TableIdSchema.optional(),
  /** Only markers carrying all of these tags are filled. */
  markerTags: z.array(TagSchema).default([]),
  /** Only rooms carrying all of these tags are considered. */
  roomTags: z.array(TagSchema).default([]),
  /** Rooms carrying any of these tags are skipped. */
  excludeRoomTags: z.array(TagSchema).default([]),
  /** Table entries whose content entry lacks any of these tags are excluded (requires entries). */
  requireEntryTags: z.array(TagSchema).default([]),
  /** Table entries whose content entry has any of these tags are excluded. */
  excludeEntryTags: z.array(TagSchema).default([]),
  /** Minimum Manhattan tile distance between placements made by this rule (marker minDistance wins if larger). */
  minDistance: z.number().int().min(0).max(256).default(0),
  /** Max picks per marker (marker count wins if set explicitly lower... marker count is used as cap). */
  maxPerMarker: z.number().int().min(1).max(64).default(1),
  /** Share of the floor budget this rule may spend (0..1). Default: unlimited share. */
  budgetShare: z.number().min(0).max(1).optional(),
  tier: z.number().int().min(0).optional(),
});
export type PlacementRule = z.infer<typeof PlacementRuleSchema>;

export const PlacementSpecSchema = z.strictObject({
  /** Total difficulty budget for the floor. Each pick costs its table entry cost. */
  budget: z.number().min(0).finite().default(0),
  rules: z.array(PlacementRuleSchema).default([]),
});
export type PlacementSpec = z.infer<typeof PlacementSpecSchema>;

export const ShrinePlacementSpecSchema = z.strictObject({
  /** Minimum guaranteed shrines placed on reachable rooms on this floor. */
  minPerFloor: z.number().int().min(1).max(6).default(1),
  /** Weighted table ID for this act's shrines (e.g. shrine_act_1, shrine_act_2, shrine_act_3). */
  tableId: TableIdSchema,
  /** Every placed shrine must sit on a room reachable from start. */
  reachableFromStart: z.literal(true).default(true),
  /** Additional shrines added by effects such as Altar of the Old King. */
  extraShrines: z.number().int().min(0).max(4).default(0),
});
export type ShrinePlacementSpec = z.infer<typeof ShrinePlacementSpecSchema>;

/** Floor/level generator spec (parameters only; the generated floor is a separate document). */
export const FloorSpecSchema = z
  .strictObject({
    schemaVersion: LevelSchemaVersionSchema,
    id: ContentIdSchema,
    /** Room pool: rooms with any of these tags (empty = all rooms), restricted to roomIds if given. */
    roomPoolTags: z.array(TagSchema).default([]),
    roomIds: z.array(ContentIdSchema).default([]),
    excludeRoomIds: z.array(ContentIdSchema).default([]),
    minRooms: z.number().int().min(2).max(256).default(4),
    maxRooms: z.number().int().min(2).max(256).default(8),
    /** Critical path length in rooms, inclusive of start and end. Defaults to [minRooms, maxRooms]. */
    minCriticalPath: z.number().int().min(2).max(256).optional(),
    maxCriticalPath: z.number().int().min(2).max(256).optional(),
    start: RoomSelectorSchema,
    end: RoomSelectorSchema,
    /** Every tag listed must appear on at least one placed room. */
    requiredRoomTags: z.array(TagSchema).default([]),
    /** Probability of extending a branch from each free connector after the critical path. */
    branchChance: z.number().min(0).max(1).default(0.5),
    maxBranchLength: z.number().int().min(1).max(64).default(3),
    /** Allow non-tree connections where two adjacent placed rooms have matching facing connectors. */
    allowLoops: z.boolean().default(true),
    maxAttempts: z.number().int().min(1).max(1000).default(60),
    placement: PlacementSpecSchema.optional(),
    /** Optional guaranteed shrine placement rule (ENG-C3). */
    shrinePlacement: ShrinePlacementSpecSchema.optional(),
  })
  .superRefine((spec, ctx) => {
    if (spec.maxRooms < spec.minRooms) {
      ctx.addIssue({ code: 'custom', message: 'maxRooms must be >= minRooms', path: ['maxRooms'] });
    }
    const minP = spec.minCriticalPath ?? spec.minRooms;
    const maxP = spec.maxCriticalPath ?? spec.maxRooms;
    if (maxP < minP) {
      ctx.addIssue({ code: 'custom', message: 'maxCriticalPath must be >= minCriticalPath', path: ['maxCriticalPath'] });
    }
    if (minP > spec.maxRooms) {
      ctx.addIssue({ code: 'custom', message: 'minCriticalPath cannot exceed maxRooms', path: ['minCriticalPath'] });
    }
  });
export type FloorSpec = z.infer<typeof FloorSpecSchema>;

export const PlacedRoomSchema = z.strictObject({
  instanceId: z.string().min(1),
  roomId: ContentIdSchema,
  /** Grid cell coordinates (room-sized cells). */
  gx: z.number().int(),
  gy: z.number().int(),
  role: z.enum(['start', 'end', 'path', 'branch']),
  /** Index along the critical path (0 = start), or -1 for branch rooms. */
  pathIndex: z.number().int().min(-1),
  tags: z.array(z.string()),
});
export type PlacedRoom = z.infer<typeof PlacedRoomSchema>;

export const FloorConnectionSchema = z.strictObject({
  from: z.string().min(1),
  fromConnector: z.string().min(1),
  to: z.string().min(1),
  toConnector: z.string().min(1),
  /** Direction from `from` to `to`. */
  direction: DirectionSchema,
  loop: z.boolean().default(false),
});
export type FloorConnection = z.infer<typeof FloorConnectionSchema>;

export const FloorStatsSchema = z.strictObject({
  roomCount: z.number().int().min(0),
  criticalPathLength: z.number().int().min(0),
  branchRooms: z.number().int().min(0),
  connections: z.number().int().min(0),
  loopConnections: z.number().int().min(0),
  deadEnds: z.number().int().min(0),
  attempts: z.number().int().min(1),
  bounds: z.strictObject({
    minGx: z.number().int(),
    minGy: z.number().int(),
    maxGx: z.number().int(),
    maxGy: z.number().int(),
  }),
});
export type FloorStats = z.infer<typeof FloorStatsSchema>;

export const GeneratedFloorSchema = z.strictObject({
  schemaVersion: LevelSchemaVersionSchema,
  specId: ContentIdSchema,
  seed: z.union([z.number().int(), z.string().min(1)]),
  seedUsed: z.number().int().min(0),
  rooms: z.array(PlacedRoomSchema),
  connections: z.array(FloorConnectionSchema),
  stats: FloorStatsSchema,
});
export type GeneratedFloor = z.infer<typeof GeneratedFloorSchema>;

export const PlacementSchema = z.strictObject({
  instanceId: z.string().min(1),
  roomId: ContentIdSchema,
  markerId: z.string().min(1),
  markerKind: MarkerKindSchema,
  ruleId: z.string().min(1),
  tableId: TableIdSchema,
  refId: ContentIdSchema,
  cost: z.number().min(0),
  /** Absolute tile coordinates on the floor. */
  x: z.number().int(),
  y: z.number().int(),
});
export type Placement = z.infer<typeof PlacementSchema>;

export const UnfilledMarkerSchema = z.strictObject({
  instanceId: z.string().min(1),
  markerId: z.string().min(1),
  reason: z.enum(['no_rule', 'no_table', 'budget_exhausted', 'no_eligible_entries', 'min_distance']),
});

export const ShrinePlacementSchema = z.strictObject({
  instanceId: z.string().min(1),
  roomId: ContentIdSchema,
  shrineId: ContentIdSchema,
  tableId: TableIdSchema,
});
export type ShrinePlacement = z.infer<typeof ShrinePlacementSchema>;

export const PopulatedFloorSchema = z.strictObject({
  schemaVersion: LevelSchemaVersionSchema,
  floor: GeneratedFloorSchema,
  seed: z.union([z.number().int(), z.string().min(1)]),
  seedUsed: z.number().int().min(0),
  placements: z.array(PlacementSchema),
  unfilled: z.array(UnfilledMarkerSchema),
  shrinePlacements: z.array(ShrinePlacementSchema).optional(),
  budget: z.strictObject({
    total: z.number().min(0),
    used: z.number().min(0),
    remaining: z.number().min(0),
    usage: z.number().min(0),
  }),
});
export type PopulatedFloor = z.infer<typeof PopulatedFloorSchema>;
