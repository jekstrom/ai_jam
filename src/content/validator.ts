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

export type ValidationIssueCode =
  | 'SCHEMA_ERROR'
  | 'DUPLICATE_ID'
  | 'DANGLING_REF'
  | 'UNREACHABLE_ENTRY'
  | 'MISSING_ASSET_REF'
  | 'MISSING_TEXT_TEMPLATE';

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
}

export interface ValidationReport {
  valid: boolean;
  summary: {
    entriesChecked: number;
    tablesChecked: number;
    assetsChecked: number;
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

  const errorCount = issues.filter((i) => i.severity === 'error').length;
  const warningCount = issues.filter((i) => i.severity === 'warning').length;

  return {
    valid: errorCount === 0,
    summary: {
      entriesChecked: input.entries.length,
      tablesChecked: input.tables.length,
      assetsChecked: parsedManifest ? parsedManifest.assets.length : 0,
      errorCount,
      warningCount,
    },
    issues,
  };
}
