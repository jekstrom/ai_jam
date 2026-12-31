import { z } from 'zod';
import { ContentIdSchema, type Tag } from '../content/ids.ts';
import {
  DirectionSchema,
  LEVEL_SCHEMA_VERSION,
  MarkerKindSchema,
  RoomChunkSchema,
  type Connector,
  type Direction,
  type Marker,
  type RoomChunk,
  type TileLayer,
  type Trigger,
} from './schemas.ts';

/**
 * Strict schema of the LDtk project JSON subset (https://ldtk.io/json/) that the importer reads.
 * Unknown keys are stripped (LDtk writes many editor-only fields); known keys are type-checked.
 */
const LdtkFieldSchema = z.object({
  __identifier: z.string(),
  __value: z.unknown(),
});

const LdtkEntitySchema = z.object({
  __identifier: z.string(),
  iid: z.string().optional(),
  px: z.tuple([z.number(), z.number()]),
  width: z.number().positive(),
  height: z.number().positive(),
  fieldInstances: z.array(LdtkFieldSchema).default([]),
  __tags: z.array(z.string()).default([]),
});

const LdtkTileSchema = z.object({
  px: z.tuple([z.number(), z.number()]),
  t: z.number().int().min(0),
});

const LdtkLayerSchema = z.object({
  __identifier: z.string(),
  __type: z.enum(['IntGrid', 'Tiles', 'AutoLayer', 'Entities']),
  __cWid: z.number().int().min(0),
  __cHei: z.number().int().min(0),
  __gridSize: z.number().int().min(1),
  intGridCsv: z.array(z.number().int()).optional(),
  gridTiles: z.array(LdtkTileSchema).optional(),
  autoLayerTiles: z.array(LdtkTileSchema).optional(),
  entityInstances: z.array(LdtkEntitySchema).optional(),
});

const LdtkLevelSchema = z.object({
  identifier: z.string().min(1),
  pxWid: z.number().int().positive(),
  pxHei: z.number().int().positive(),
  fieldInstances: z.array(LdtkFieldSchema).default([]),
  layerInstances: z.array(LdtkLayerSchema).nullable().default([]),
});

export const LdtkProjectSchema = z.object({
  jsonVersion: z.string().optional(),
  defaultGridSize: z.number().int().min(1).optional(),
  levels: z.array(LdtkLevelSchema),
});
export type LdtkProject = z.infer<typeof LdtkProjectSchema>;

/** Importer mapping: which LDtk identifiers mean what. Defaults follow docs/LEVELS.md. */
export const LdtkMappingSchema = z.strictObject({
  connectorEntity: z.string().default('Connector'),
  markerEntities: z.record(z.string(), MarkerKindSchema).default({
    Spawn: 'spawn',
    Loot: 'loot',
    PlayerStart: 'player_start',
    Exit: 'exit',
    Marker: 'marker',
  }),
  triggerEntity: z.string().default('Trigger'),
  directionField: z.string().default('direction'),
  tagsField: z.string().default('tags'),
  tableField: z.string().default('table'),
  kindField: z.string().default('kind'),
  minDistanceField: z.string().default('minDistance'),
  countField: z.string().default('count'),
  roomIdField: z.string().default('roomId'),
  difficultyField: z.string().default('difficulty'),
  weightField: z.string().default('weight'),
  /** Prefix added to every imported room id (after sanitising). */
  idPrefix: z.string().regex(/^[a-z0-9_]*$/).default(''),
});
export type LdtkMapping = z.infer<typeof LdtkMappingSchema>;

export interface LdtkImportIssue {
  level: string;
  message: string;
  path?: string;
}

export interface LdtkImportResult {
  rooms: RoomChunk[];
  issues: LdtkImportIssue[];
}

export function sanitizeRoomId(raw: string, prefix = ''): string | null {
  let id = raw
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .replace(/_+/g, '_');
  id = prefix + id;
  if (/^[0-9]/.test(id)) id = `room_${id}`;
  return ContentIdSchema.safeParse(id).success ? id : null;
}

function field(fields: ReadonlyArray<{ __identifier: string; __value: unknown }>, name: string): unknown {
  return fields.find((f) => f.__identifier === name)?.__value;
}

function tagList(value: unknown): Tag[] {
  const raw = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : [];
  const out: Tag[] = [];
  for (const v of raw) {
    if (typeof v !== 'string') continue;
    const t = v.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '_');
    if (/^[a-z][a-z0-9_-]*$/.test(t) && !out.includes(t as Tag)) out.push(t as Tag);
  }
  return out;
}

function localId(prefix: string, index: number): string {
  return `${prefix}_${index}`;
}

function inferDirection(cx: number, cy: number, w: number, h: number): Direction {
  const dist: Array<[Direction, number]> = [
    ['west', cx],
    ['east', w - cx],
    ['north', cy],
    ['south', h - cy],
  ];
  dist.sort((a, b) => a[1] - b[1]);
  return dist[0][0];
}

/** Converts a parsed LDtk project into room chunks (one per level). */
export function importLdtkProject(
  project: unknown,
  options: { sourcePath: string; mapping?: Partial<LdtkMapping> },
): LdtkImportResult {
  const parsed = LdtkProjectSchema.safeParse(project);
  const issues: LdtkImportIssue[] = [];
  if (!parsed.success) {
    for (const i of parsed.error.issues) {
      issues.push({ level: '$project', message: i.message, path: i.path.join('.') });
    }
    return { rooms: [], issues };
  }
  const mapping = LdtkMappingSchema.parse(options.mapping ?? {});
  const rooms: RoomChunk[] = [];
  const seen = new Set<string>();

  for (const level of parsed.data.levels) {
    const layers = level.layerInstances ?? [];
    const gridSize = layers[0]?.__gridSize ?? parsed.data.defaultGridSize ?? 8;
    const width = Math.max(1, Math.round(level.pxWid / gridSize));
    const height = Math.max(1, Math.round(level.pxHei / gridSize));
    const idRaw = field(level.fieldInstances, mapping.roomIdField);
    const id = sanitizeRoomId(typeof idRaw === 'string' && idRaw.length > 0 ? idRaw : level.identifier, mapping.idPrefix);
    if (!id) {
      issues.push({ level: level.identifier, message: 'could not derive a valid room id' });
      continue;
    }
    if (seen.has(id)) {
      issues.push({ level: level.identifier, message: `duplicate room id "${id}"` });
      continue;
    }

    const tileLayers: TileLayer[] = [];
    const connectors: Connector[] = [];
    const markers: Marker[] = [];
    const triggers: Trigger[] = [];
    let cIdx = 0;
    let mIdx = 0;
    let tIdx = 0;

    for (const layer of layers) {
      const lw = layer.__cWid || width;
      const lh = layer.__cHei || height;
      const lname = sanitizeRoomId(layer.__identifier) ?? `layer_${tileLayers.length}`;
      if (layer.__type === 'IntGrid') {
        const csv = layer.intGridCsv ?? [];
        const data = Array.from({ length: lw * lh }, (_, i) => Math.max(0, csv[i] ?? 0));
        tileLayers.push({ name: lname, kind: 'intgrid', width: lw, height: lh, gridSize: layer.__gridSize, data });
      } else if (layer.__type === 'Tiles' || layer.__type === 'AutoLayer') {
        const tiles = layer.__type === 'Tiles' ? layer.gridTiles ?? [] : layer.autoLayerTiles ?? [];
        const data = new Array<number>(lw * lh).fill(0);
        for (const t of tiles) {
          const x = Math.floor(t.px[0] / layer.__gridSize);
          const y = Math.floor(t.px[1] / layer.__gridSize);
          if (x >= 0 && y >= 0 && x < lw && y < lh) data[y * lw + x] = t.t + 1;
        }
        tileLayers.push({ name: lname, kind: 'tiles', width: lw, height: lh, gridSize: layer.__gridSize, data });
      }
      for (const ent of layer.entityInstances ?? []) {
        const gs = layer.__gridSize;
        const x = Math.floor(ent.px[0] / gs);
        const y = Math.floor(ent.px[1] / gs);
        const tags = [...tagList(field(ent.fieldInstances, mapping.tagsField)), ...tagList(ent.__tags)];
        if (ent.__identifier === mapping.connectorEntity) {
          const dirRaw = field(ent.fieldInstances, mapping.directionField);
          const dirParsed = typeof dirRaw === 'string' ? DirectionSchema.safeParse(dirRaw.toLowerCase()) : null;
          const cx = ent.px[0] + ent.width / 2;
          const cy = ent.px[1] + ent.height / 2;
          const direction = dirParsed?.success ? dirParsed.data : inferDirection(cx, cy, level.pxWid, level.pxHei);
          const offset = direction === 'north' || direction === 'south' ? x : y;
          connectors.push({ id: localId('c', cIdx++), direction, offset: Math.max(0, offset), tags: [...new Set(tags)] });
        } else if (ent.__identifier in mapping.markerEntities) {
          const tableRaw = field(ent.fieldInstances, mapping.tableField);
          const minD = field(ent.fieldInstances, mapping.minDistanceField);
          const count = field(ent.fieldInstances, mapping.countField);
          markers.push({
            id: localId('m', mIdx++),
            kind: mapping.markerEntities[ent.__identifier],
            x: Math.max(0, x),
            y: Math.max(0, y),
            ...(typeof tableRaw === 'string' && tableRaw.length > 0 ? { tableId: tableRaw as Marker['tableId'] } : {}),
            tags: [...new Set(tags)],
            ...(typeof minD === 'number' && minD >= 0 ? { minDistance: Math.floor(minD) } : {}),
            count: typeof count === 'number' && count >= 1 ? Math.floor(count) : 1,
          });
        } else if (ent.__identifier === mapping.triggerEntity) {
          const kindRaw = field(ent.fieldInstances, mapping.kindField);
          const kind = (typeof kindRaw === 'string' && sanitizeRoomId(kindRaw)) || 'trigger';
          triggers.push({
            id: localId('t', tIdx++),
            kind,
            x: Math.max(0, x),
            y: Math.max(0, y),
            width: Math.max(1, Math.round(ent.width / gs)),
            height: Math.max(1, Math.round(ent.height / gs)),
            tags: [...new Set(tags)],
          });
        } else {
          issues.push({ level: level.identifier, message: `unknown entity "${ent.__identifier}" ignored` });
        }
      }
    }

    const difficulty = field(level.fieldInstances, mapping.difficultyField);
    const weight = field(level.fieldInstances, mapping.weightField);
    const candidate = {
      schemaVersion: LEVEL_SCHEMA_VERSION,
      id,
      width,
      height,
      layers: tileLayers,
      connectors,
      markers,
      triggers,
      tags: tagList(field(level.fieldInstances, mapping.tagsField)),
      difficulty: typeof difficulty === 'number' && difficulty >= 0 ? difficulty : 0,
      weight: typeof weight === 'number' && weight > 0 ? weight : 1,
      source: { kind: 'ldtk' as const, path: options.sourcePath, level: level.identifier },
    };
    const room = RoomChunkSchema.safeParse(candidate);
    if (!room.success) {
      for (const i of room.error.issues) {
        issues.push({ level: level.identifier, message: i.message, path: i.path.join('.') });
      }
      continue;
    }
    seen.add(id);
    rooms.push(room.data);
  }
  return { rooms, issues };
}
