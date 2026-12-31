import type { ContentId, TableId, Tag } from './ids.ts';
import type { AssetManifest, ContentEntry, ContentKind, WeightedTable } from './schemas.ts';
import { CURRENT_SCHEMA_VERSION } from './migrations.ts';

export interface EntryFilter {
  kind?: ContentKind;
  tag?: Tag | string;
}

export class ContentRegistry {
  private readonly entries = new Map<string, ContentEntry>();
  private readonly tables = new Map<string, WeightedTable>();
  private assetManifest: AssetManifest = {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    assets: [],
  };

  registerEntry(entry: ContentEntry): void {
    if (this.entries.has(entry.id)) {
      throw new Error(`Duplicate content entry id: ${entry.id}`);
    }
    this.entries.set(entry.id, entry);
  }

  upsertEntry(entry: ContentEntry): void {
    this.entries.set(entry.id, entry);
  }

  registerTable(table: WeightedTable): void {
    if (this.tables.has(table.id)) {
      throw new Error(`Duplicate weighted table id: ${table.id}`);
    }
    this.tables.set(table.id, table);
  }

  upsertTable(table: WeightedTable): void {
    this.tables.set(table.id, table);
  }

  setAssetManifest(manifest: AssetManifest): void {
    this.assetManifest = manifest;
  }

  getAssetManifest(): AssetManifest {
    return this.assetManifest;
  }

  getEntry(id: ContentId | string): ContentEntry | undefined {
    return this.entries.get(id);
  }

  getTable(id: TableId | string): WeightedTable | undefined {
    return this.tables.get(id);
  }

  listEntries(filter?: EntryFilter): ContentEntry[] {
    const out: ContentEntry[] = [];
    for (const entry of this.entries.values()) {
      if (filter?.kind && entry.kind !== filter.kind) continue;
      if (filter?.tag && !entry.tags.includes(filter.tag as Tag)) continue;
      out.push(entry);
    }
    return out.sort((a, b) => a.id.localeCompare(b.id));
  }

  listTables(tag?: Tag | string): WeightedTable[] {
    const out: WeightedTable[] = [];
    for (const table of this.tables.values()) {
      if (tag && !table.tags.includes(tag as Tag)) continue;
      out.push(table);
    }
    return out.sort((a, b) => a.id.localeCompare(b.id));
  }
}
