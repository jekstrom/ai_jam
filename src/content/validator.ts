import { createDefaultBlockRegistry, type BlockRegistry } from './blocks.ts';
import {
  AssetManifestSchema,
  ContentEntrySchema,
  WeightedTableSchema,
  type AssetManifest,
  type ContentEntry,
  type WeightedTable,
} from './schemas.ts';
import { renderEffectText } from './text.ts';
import { validateLevels } from '../level/validate.ts';
import { RigSchema, type RigDefinition } from '../anim/rigSchema.ts';
import { ClipSchema } from '../anim/clipSchema.ts';
import { validateClip, validateRig } from '../anim/validate.ts';

export type ValidationIssueCode =
  | 'SCHEMA_ERROR'
  | 'DUPLICATE_ID'
  | 'DANGLING_REF'
  | 'UNREACHABLE_ENTRY'
  | 'MISSING_ASSET_REF'
  | 'MISSING_TEXT_TEMPLATE'
  | 'LEVEL_SCHEMA_ERROR'
  | 'LEVEL_DUPLICATE_ID'
  | 'UNMATCHABLE_CONNECTOR'
  | 'UNUSED_ROOM'
  | 'MISSING_TABLE_REF'
  | 'MISSING_ROOM_REF'
  | 'UNSATISFIABLE_SPEC'
  | 'ANIM_SCHEMA_ERROR'
  | 'ANIM_VALIDATION_ERROR';

export type ValidationSeverity = 'error' | 'warning';

export interface ValidationIssue {
  code: ValidationIssueCode;
  severity: ValidationSeverity;
  message: string;
  path: string;
  source?: string;
}

export interface RawContentSource<T = unknown> {
  source: string;
  data: T;
}

export interface ValidationInput {
  entries: ReadonlyArray<RawContentSource>;
  tables: ReadonlyArray<RawContentSource>;
  assetManifest?: RawContentSource;
  blockRegistry?: BlockRegistry;
  unreachableSeverity?: ValidationSeverity;
  /** Optional level sources (content/levels/rooms, content/levels/specs). */
  rooms?: ReadonlyArray<RawContentSource>;
  floorSpecs?: ReadonlyArray<RawContentSource>;
  unusedRoomSeverity?: ValidationSeverity;
  /** Optional skeletal rigs (content/rigs/*.rig.json). */
  rigs?: ReadonlyArray<RawContentSource>;
  /** Optional skeletal animation clips (content/anims/<rigId>/*.anim.json). */
  clips?: ReadonlyArray<RawContentSource>;
}

export interface ValidationReport {
  valid: boolean;
  summary: {
    entriesChecked: number;
    tablesChecked: number;
    assetsChecked: number;
    roomsChecked?: number;
    floorSpecsChecked?: number;
    rigsChecked?: number;
    clipsChecked?: number;
    errorCount: number;
    warningCount: number;
  };
  issues: ValidationIssue[];
}

export function validateContent(input: ValidationInput): ValidationReport {
  const blockRegistry = input.blockRegistry ?? createDefaultBlockRegistry();
  const unreachableSeverity = input.unreachableSeverity ?? 'error';
  const issues: ValidationIssue[] = [];

  const parsedEntries: Array<{ source: string; entry: ContentEntry }> = [];
  const parsedTables: Array<{ source: string; table: WeightedTable }> = [];
  let parsedManifest: AssetManifest | null = null;

  const entryIds = new Set<string>();
  const tableIds = new Set<string>();
  const assetIds = new Set<string>();

  // 1. Validate asset manifest
  if (input.assetManifest) {
    const res = AssetManifestSchema.safeParse(input.assetManifest.data);
    if (!res.success) {
      for (const issue of res.error.issues) {
        issues.push({
          code: 'SCHEMA_ERROR',
          severity: 'error',
          message: issue.message,
          path: issue.path.join('.') || '$',
          source: input.assetManifest.source,
        });
      }
    } else {
      parsedManifest = res.data;
      for (const asset of parsedManifest.assets) {
        if (assetIds.has(asset.id)) {
          issues.push({
            code: 'DUPLICATE_ID',
            severity: 'error',
            message: `Duplicate asset id "${asset.id}" in manifest`,
            path: `assets.${asset.id}`,
            source: input.assetManifest.source,
          });
        } else {
          assetIds.add(asset.id);
        }
      }
    }
  }

  // 2. Validate entries (schema + unique IDs + unique effect IDs + text templates)
  for (const raw of input.entries) {
    const res = ContentEntrySchema.safeParse(raw.data);
    if (!res.success) {
      for (const issue of res.error.issues) {
        issues.push({
          code: 'SCHEMA_ERROR',
          severity: 'error',
          message: issue.message,
          path: issue.path.join('.') || '$',
          source: raw.source,
        });
      }
      continue;
    }

    const entry = res.data;
    if (entryIds.has(entry.id)) {
      issues.push({
        code: 'DUPLICATE_ID',
        severity: 'error',
        message: `Duplicate content entry id "${entry.id}"`,
        path: 'id',
        source: raw.source,
      });
    } else {
      entryIds.add(entry.id);
      parsedEntries.push({ source: raw.source, entry });
    }

    const effectIds = new Set<string>();
    for (let i = 0; i < entry.effects.length; i++) {
      const effect = entry.effects[i];
      if (effectIds.has(effect.id)) {
        issues.push({
          code: 'DUPLICATE_ID',
          severity: 'error',
          message: `Duplicate effect id "${effect.id}" in entry "${entry.id}"`,
          path: `effects[${i}].id`,
          source: raw.source,
        });
      }
      effectIds.add(effect.id);

      try {
        renderEffectText(effect, blockRegistry);
      } catch (err) {
        issues.push({
          code: 'MISSING_TEXT_TEMPLATE',
          severity: 'error',
          message: err instanceof Error ? err.message : String(err),
          path: `effects[${i}]`,
          source: raw.source,
        });
      }
    }
  }

  // 3. Validate tables (schema + unique IDs)
  for (const raw of input.tables) {
    const res = WeightedTableSchema.safeParse(raw.data);
    if (!res.success) {
      for (const issue of res.error.issues) {
        issues.push({
          code: 'SCHEMA_ERROR',
          severity: 'error',
          message: issue.message,
          path: issue.path.join('.') || '$',
          source: raw.source,
        });
      }
      continue;
    }

    const table = res.data;
    if (tableIds.has(table.id)) {
      issues.push({
        code: 'DUPLICATE_ID',
        severity: 'error',
        message: `Duplicate weighted table id "${table.id}"`,
        path: 'id',
        source: raw.source,
      });
    } else {
      tableIds.add(table.id);
      parsedTables.push({ source: raw.source, table });
    }
  }

  // 4. Cross-references: entry refs, asset refs, table refs, reachability
  const referencedByTable = new Set<string>();
  const referencedByEntry = new Set<string>();

  for (const { source, entry } of parsedEntries) {
    if (entry.assetId && !assetIds.has(entry.assetId)) {
      issues.push({
        code: 'MISSING_ASSET_REF',
        severity: 'error',
        message: `Entry "${entry.id}" references missing asset "${entry.assetId}"`,
        path: 'assetId',
        source,
      });
    }

    for (let i = 0; i < entry.refs.length; i++) {
      const refId = entry.refs[i];
      if (!entryIds.has(refId)) {
        issues.push({
          code: 'DANGLING_REF',
          severity: 'error',
          message: `Entry "${entry.id}" references missing content entry "${refId}"`,
          path: `refs[${i}]`,
          source,
        });
      } else {
        referencedByEntry.add(refId);
      }
    }

    const sliceRefs: Array<[string, string]> = [];
    if (entry.hostClass) {
      sliceRefs.push(
        ['hostClass.parryStyle', entry.hostClass.parryStyle],
        ['hostClass.trayBonus', entry.hostClass.trayBonus],
        ['hostClass.passive', entry.hostClass.passive],
      );
    }
    for (const [i, variant] of (entry.enemy?.roomVariants ?? []).entries()) {
      sliceRefs.push(['enemy.roomVariants[' + i + '].room', variant.room]);
    }
    for (const [i, option] of (entry.shrine?.options ?? []).entries()) {
      if (option.optionEntryId) {
        sliceRefs.push(['shrine.options[' + i + '].optionEntryId', option.optionEntryId]);
      }
      if (option.effect.kind === 'repair_steel' && option.effect.repairEntryId) {
        sliceRefs.push(['shrine.options[' + i + '].effect.repairEntryId', option.effect.repairEntryId]);
      }
    }
    for (const [path, refId] of sliceRefs) {
      if (!entryIds.has(refId)) {
        issues.push({
          code: 'DANGLING_REF',
          severity: 'error',
          message: 'Entry "' + entry.id + '" references missing content entry "' + refId + '"',
          path,
          source,
        });
      } else {
        referencedByEntry.add(refId);
      }
    }
  }

  for (const { source, table } of parsedTables) {
    for (let i = 0; i < table.entries.length; i++) {
      const refId = table.entries[i].refId;
      if (!entryIds.has(refId)) {
        issues.push({
          code: 'DANGLING_REF',
          severity: 'error',
          message: `Table "${table.id}" references missing content entry "${refId}"`,
          path: `entries[${i}].refId`,
          source,
        });
      } else {
        referencedByTable.add(refId);
      }
    }
  }

  for (const { source, entry } of parsedEntries) {
    if (!referencedByTable.has(entry.id) && !referencedByEntry.has(entry.id)) {
      issues.push({
        code: 'UNREACHABLE_ENTRY',
        severity: unreachableSeverity,
        message: `Entry "${entry.id}" is unreachable (not referenced by any weighted table or entry)`,
        path: 'id',
        source,
      });
    }
  }

  // 5. Level checks (rooms and floor specs), only when level sources are supplied.
  let roomsChecked: number | undefined;
  let floorSpecsChecked: number | undefined;
  if (input.rooms || input.floorSpecs) {
    const levelReport = validateLevels({
      rooms: input.rooms ?? [],
      specs: input.floorSpecs ?? [],
      tableIds: new Set(parsedTables.map((t) => t.table.id as string)),
      unusedRoomSeverity: input.unusedRoomSeverity,
    });
    issues.push(...levelReport.issues);
    roomsChecked = levelReport.roomsChecked;
    floorSpecsChecked = levelReport.specsChecked;
  }

  // Validate optional skeletal rigs and animation clips.
  const parsedRigs = new Map<string, RigDefinition>();
  let rigsChecked: number | undefined;
  let clipsChecked: number | undefined;
  if (input.rigs && input.rigs.length > 0) {
    rigsChecked = input.rigs.length;
    for (const raw of input.rigs) {
      const res = RigSchema.safeParse(raw.data);
      if (!res.success) {
        for (const issue of res.error.issues) {
          issues.push({
            code: 'ANIM_SCHEMA_ERROR',
            severity: 'error',
            message: issue.message,
            path: issue.path.join('.') || '$',
            source: raw.source,
          });
        }
        continue;
      }
      if (parsedRigs.has(res.data.id)) {
        issues.push({
          code: 'DUPLICATE_ID',
          severity: 'error',
          message: `Duplicate rig id "${res.data.id}"`,
          path: 'id',
          source: raw.source,
        });
      } else {
        parsedRigs.set(res.data.id, res.data);
      }
      const rigReport = validateRig(res.data, { source: raw.source });
      for (const issue of rigReport.issues) {
        issues.push({
          code: 'ANIM_VALIDATION_ERROR',
          severity: issue.severity,
          message: `[${issue.code}] ${issue.message}`,
          path: issue.path ?? '$',
          source: issue.source ?? raw.source,
        });
      }
    }
  }
  if (input.clips && input.clips.length > 0) {
    clipsChecked = input.clips.length;
    for (const raw of input.clips) {
      const res = ClipSchema.safeParse(raw.data);
      if (!res.success) {
        for (const issue of res.error.issues) {
          issues.push({
            code: 'ANIM_SCHEMA_ERROR',
            severity: 'error',
            message: issue.message,
            path: issue.path.join('.') || '$',
            source: raw.source,
          });
        }
        continue;
      }
      const rig = parsedRigs.get(res.data.rigId);
      if (!rig) {
        issues.push({
          code: 'ANIM_VALIDATION_ERROR',
          severity: 'error',
          message: `Clip "${res.data.id}" references unknown rig "${res.data.rigId}"`,
          path: 'rigId',
          source: raw.source,
        });
        continue;
      }
      const clipReport = validateClip(res.data, rig, { source: raw.source });
      for (const issue of clipReport.issues) {
        issues.push({
          code: 'ANIM_VALIDATION_ERROR',
          severity: issue.severity,
          message: `[${issue.code}] ${issue.message}`,
          path: issue.path ?? '$',
          source: issue.source ?? raw.source,
        });
      }
    }
  }

  const errorCount = issues.filter((i) => i.severity === 'error').length;
  const warningCount = issues.filter((i) => i.severity === 'warning').length;

  return {
    valid: errorCount === 0,
    summary: {
      entriesChecked: input.entries.length,
      tablesChecked: input.tables.length,
      assetsChecked: parsedManifest ? parsedManifest.assets.length : 0,
      ...(roomsChecked !== undefined ? { roomsChecked } : {}),
      ...(floorSpecsChecked !== undefined ? { floorSpecsChecked } : {}),
      ...(rigsChecked !== undefined ? { rigsChecked } : {}),
      ...(clipsChecked !== undefined ? { clipsChecked } : {}),
      errorCount,
      warningCount,
    },
    issues,
  };
}
