import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import { GEOMETRY_FACE_CUTOFF } from '../../src/dice/handoff.ts';
import { BakedDiceShapesSchema, type BakedDiceShapes } from '../../src/dice/bakedShapesSchema.ts';
import { encodeBakedShape, generateDieShape } from '../../src/dice/nFaceGeometry.ts';

/** Standard die face counts pre-baked into the static geometry table. */
export const PREBAKED_FACE_COUNTS: readonly number[] = [
  2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20,
  24, 30, 48, 60, 100,
];

/** Summary metrics produced when generating or verifying baked die shapes. */
export interface BakeReport {
  outputPath: string;
  count: number;
  faceCounts: number[];
  rawBytes: number;
  gzipBytes: number;
  rawKb: number;
  gzipKb: number;
  inSync: boolean;
}

/** Options controlling where and how baked shapes are written or checked. */
export interface RunBakeShapesOptions {
  repoRoot?: string;
  checkOnly?: boolean;
}

function roundKb(bytes: number): number {
  return Number((bytes / 1024).toFixed(2));
}

/**
 * Generates, encodes, and validates unit-scale geometry data for each requested face count.
 */
export function buildBakedShapesData(
  faceCounts: readonly number[] = PREBAKED_FACE_COUNTS,
): BakedDiceShapes {
  const shapes = faceCounts.map((faceCount) => encodeBakedShape(generateDieShape(faceCount)));

  return BakedDiceShapesSchema.parse({
    schemaVersion: 1,
    geometryCutoff: GEOMETRY_FACE_CUTOFF,
    shapes,
  });
}

/**
 * Serializes baked shape data as compact single-line JSON with a trailing newline
 * to keep the release archive minimal.
 */
export function serializeBakedShapes(data: BakedDiceShapes): string {
  return `${JSON.stringify(data)}\n`;
}

/**
 * Builds the baked shapes JSON payload, compares it with the file on disk,
 * and updates the file unless running in check-only mode.
 */
export function runBakeShapes(options: RunBakeShapesOptions = {}): BakeReport {
  const repoRoot = options.repoRoot ?? process.cwd();
  const checkOnly = options.checkOnly ?? false;
  const outputPath = resolve(repoRoot, 'src/dice/bakedShapes.json');

  const faceCounts = [...PREBAKED_FACE_COUNTS];
  const data = buildBakedShapesData(faceCounts);
  const json = serializeBakedShapes(data);

  const rawBuffer = Buffer.from(json, 'utf8');
  const rawBytes = Buffer.byteLength(json, 'utf8');
  const gzipBytes = gzipSync(rawBuffer, { level: 9 }).byteLength;

  let existingContent: string | null = null;
  try {
    existingContent = readFileSync(outputPath, 'utf8');
  } catch (error: unknown) {
    const errnoError = error as NodeJS.ErrnoException;
    if (errnoError.code !== 'ENOENT') {
      throw error;
    }
  }

  const inSync = existingContent === json;
  if (!checkOnly && !inSync) {
    writeFileSync(outputPath, json, 'utf8');
  }

  return {
    outputPath,
    count: faceCounts.length,
    faceCounts,
    rawBytes,
    gzipBytes,
    rawKb: roundKb(rawBytes),
    gzipKb: roundKb(gzipBytes),
    inSync,
  };
}

const entryArg = process.argv[1];
if (entryArg !== undefined && import.meta.url === pathToFileURL(entryArg).href) {
  const checkOnly = process.argv.slice(2).includes('--check');
  const report = runBakeShapes({ checkOnly });

  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);

  if (checkOnly && !report.inSync) {
    process.stderr.write(
      `Baked dice shapes at ${report.outputPath} are out of sync. Re-run without --check to update the file.\n`,
    );
    process.exit(1);
  }
}
