import type { RawContentSource, ValidationIssue, ValidationSeverity } from '../content/validator.ts';
import { connectorsMatch, roomMatchesSelector, selectRoomPool } from './generator.ts';
import { FloorSpecSchema, RoomChunkSchema, type FloorSpec, type RoomChunk } from './schemas.ts';

export type LevelIssueCode =
  | 'LEVEL_SCHEMA_ERROR'
  | 'LEVEL_DUPLICATE_ID'
  | 'UNMATCHABLE_CONNECTOR'
  | 'UNUSED_ROOM'
  | 'MISSING_TABLE_REF'
  | 'MISSING_ROOM_REF'
  | 'UNSATISFIABLE_SPEC';

export interface LevelValidationIssue {
  code: LevelIssueCode;
  severity: ValidationSeverity;
  message: string;
  path: string;
  source?: string;
}

export interface LevelValidationInput {
  rooms: ReadonlyArray<RawContentSource>;
  specs: ReadonlyArray<RawContentSource>;
  /** Known weighted table ids (from content/tables). */
  tableIds: ReadonlySet<string>;
  unusedRoomSeverity?: ValidationSeverity;
}

export interface LevelValidationReport {
  roomsChecked: number;
  specsChecked: number;
  issues: LevelValidationIssue[];
  rooms: RoomChunk[];
  specs: FloorSpec[];
}

export function validateLevels(input: LevelValidationInput): LevelValidationReport {
  const issues: LevelValidationIssue[] = [];
  const rooms: Array<{ source: string; room: RoomChunk }> = [];
  const specs: Array<{ source: string; spec: FloorSpec }> = [];
  const roomIds = new Set<string>();
  const specIds = new Set<string>();

  for (const raw of input.rooms) {
    const res = RoomChunkSchema.safeParse(raw.data);
    if (!res.success) {
      for (const i of res.error.issues) {
        issues.push({ code: 'LEVEL_SCHEMA_ERROR', severity: 'error', message: i.message, path: i.path.join('.') || '$', source: raw.source });
      }
      continue;
    }
    if (roomIds.has(res.data.id)) {
      issues.push({ code: 'LEVEL_DUPLICATE_ID', severity: 'error', message: `Duplicate room id "${res.data.id}"`, path: 'id', source: raw.source });
      continue;
    }
    roomIds.add(res.data.id);
    rooms.push({ source: raw.source, room: res.data });
  }

  for (const raw of input.specs) {
    const res = FloorSpecSchema.safeParse(raw.data);
    if (!res.success) {
      for (const i of res.error.issues) {
        issues.push({ code: 'LEVEL_SCHEMA_ERROR', severity: 'error', message: i.message, path: i.path.join('.') || '$', source: raw.source });
      }
      continue;
    }
    if (specIds.has(res.data.id)) {
      issues.push({ code: 'LEVEL_DUPLICATE_ID', severity: 'error', message: `Duplicate floor spec id "${res.data.id}"`, path: 'id', source: raw.source });
      continue;
    }
    specIds.add(res.data.id);
    specs.push({ source: raw.source, spec: res.data });
  }

  const allRooms = rooms.map((r) => r.room);

  // Connectors that can never match any connector in any other room (or itself, for loops).
  for (const { source, room } of rooms) {
    room.connectors.forEach((c, i) => {
      const matchable = allRooms.some((other) => other.connectors.some((o) => (other !== room || o.id !== c.id) && connectorsMatch(c, o)));
      if (!matchable) {
        issues.push({
          code: 'UNMATCHABLE_CONNECTOR',
          severity: 'warning',
          message: `Room "${room.id}" connector "${c.id}" (${c.direction}${c.tags.length ? ', tags ' + c.tags.join('/') : ''}) can never match any connector`,
          path: `connectors[${i}]`,
          source,
        });
      }
    });
    room.markers.forEach((m, i) => {
      if (m.tableId && !input.tableIds.has(m.tableId)) {
        issues.push({
          code: 'MISSING_TABLE_REF',
          severity: 'error',
          message: `Room "${room.id}" marker "${m.id}" references missing table "${m.tableId}"`,
          path: `markers[${i}].tableId`,
          source,
        });
      }
    });
  }

  const usedRooms = new Set<string>();
  for (const { source, spec } of specs) {
    const pool = selectRoomPool(spec, allRooms);
    for (const r of pool) usedRooms.add(r.id);
    for (const id of [...spec.roomIds, ...spec.excludeRoomIds]) {
      if (!roomIds.has(id)) {
        issues.push({ code: 'MISSING_ROOM_REF', severity: 'error', message: `Floor spec "${spec.id}" references missing room "${id}"`, path: 'roomIds', source });
      }
    }
    if (pool.length === 0) {
      issues.push({ code: 'UNSATISFIABLE_SPEC', severity: 'error', message: `Floor spec "${spec.id}" has an empty room pool`, path: 'roomPoolTags', source });
    } else {
      if (!pool.some((r) => roomMatchesSelector(r, spec.start))) {
        issues.push({ code: 'UNSATISFIABLE_SPEC', severity: 'error', message: `Floor spec "${spec.id}" start selector matches no room in its pool`, path: 'start', source });
      }
      if (!pool.some((r) => roomMatchesSelector(r, spec.end))) {
        issues.push({ code: 'UNSATISFIABLE_SPEC', severity: 'error', message: `Floor spec "${spec.id}" end selector matches no room in its pool`, path: 'end', source });
      }
      for (const tag of spec.requiredRoomTags) {
        if (!pool.some((r) => r.tags.includes(tag))) {
          issues.push({ code: 'UNSATISFIABLE_SPEC', severity: 'error', message: `Floor spec "${spec.id}" requires room tag "${tag}" but no pool room has it`, path: 'requiredRoomTags', source });
        }
      }
    }
    spec.placement?.rules.forEach((rule, i) => {
      if (rule.tableId && !input.tableIds.has(rule.tableId)) {
        issues.push({ code: 'MISSING_TABLE_REF', severity: 'error', message: `Floor spec "${spec.id}" placement rule "${rule.id}" references missing table "${rule.tableId}"`, path: `placement.rules[${i}].tableId`, source });
      }
    });
    if (spec.shrinePlacement && !input.tableIds.has(spec.shrinePlacement.tableId)) {
      issues.push({
        code: 'MISSING_TABLE_REF',
        severity: 'error',
        message: `Floor spec "${spec.id}" shrinePlacement references missing table "${spec.shrinePlacement.tableId}"`,
        path: 'shrinePlacement.tableId',
        source,
      });
    }
  }

  if (specs.length > 0) {
    for (const { source, room } of rooms) {
      if (!usedRooms.has(room.id)) {
        issues.push({
          code: 'UNUSED_ROOM',
          severity: input.unusedRoomSeverity ?? 'warning',
          message: `Room "${room.id}" is not in the pool of any floor spec`,
          path: 'id',
          source,
        });
      }
    }
  }

  return {
    roomsChecked: input.rooms.length,
    specsChecked: input.specs.length,
    issues,
    rooms: allRooms,
    specs: specs.map((s) => s.spec),
  };
}

export type { ValidationIssue };
