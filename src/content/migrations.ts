export const CURRENT_SCHEMA_VERSION = 1 as const;

export interface VersionedDocument {
  schemaVersion: number;
  [key: string]: unknown;
}

export interface MigrationStep {
  documentKind: string;
  fromVersion: number;
  toVersion: number;
  description: string;
  migrate: (doc: Record<string, unknown>) => Record<string, unknown>;
}

export interface MigrationResult {
  document: Record<string, unknown>;
  fromVersion: number;
  toVersion: number;
  appliedSteps: string[];
}

export class MigrationRegistry {
  private readonly steps = new Map<string, MigrationStep[]>();

  register(step: MigrationStep): void {
    if (step.toVersion <= step.fromVersion) {
      throw new Error(
        `Migration for ${step.documentKind} must advance version (${step.fromVersion} -> ${step.toVersion})`,
      );
    }
    const list = this.steps.get(step.documentKind) ?? [];
    if (list.some((existing) => existing.fromVersion === step.fromVersion)) {
      throw new Error(
        `Duplicate migration for ${step.documentKind} from version ${step.fromVersion}`,
      );
    }
    list.push(step);
    list.sort((a, b) => a.fromVersion - b.fromVersion);
    this.steps.set(step.documentKind, list);
  }

  migrate(
    documentKind: string,
    raw: Record<string, unknown>,
    targetVersion: number = CURRENT_SCHEMA_VERSION,
  ): MigrationResult {
    const rawVersion = raw.schemaVersion;
    const startVersion = typeof rawVersion === 'number' && Number.isInteger(rawVersion) ? rawVersion : 0;
    if (startVersion > targetVersion) {
      throw new Error(
        `Document ${documentKind} has schemaVersion ${startVersion}, newer than supported ${targetVersion}`,
      );
    }
    let currentVersion = startVersion;
    let currentDoc: Record<string, unknown> = { ...raw };
    const appliedSteps: string[] = [];
    const list = this.steps.get(documentKind) ?? [];

    while (currentVersion < targetVersion) {
      const step = list.find((candidate) => candidate.fromVersion === currentVersion);
      if (!step) {
        throw new Error(
          `No migration registered for ${documentKind} from version ${currentVersion} toward ${targetVersion}`,
        );
      }
      currentDoc = step.migrate(currentDoc);
      currentDoc.schemaVersion = step.toVersion;
      currentVersion = step.toVersion;
      appliedSteps.push(`${step.fromVersion}->${step.toVersion}: ${step.description}`);
    }

    return {
      document: currentDoc,
      fromVersion: startVersion,
      toVersion: currentVersion,
      appliedSteps,
    };
  }
}

export function createDefaultMigrationRegistry(): MigrationRegistry {
  return new MigrationRegistry();
}
