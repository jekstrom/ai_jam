/**
 * File-system helpers for rigs (content/rigs/<id>.rig.json) and clips
 * (content/anims/<rigId>/<clip>.anim.json).
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RawContentSource } from '../../src/content/validator.ts';
import type { ClipDefinition } from '../../src/anim/clipSchema.ts';
import type { RigDefinition } from '../../src/anim/rigSchema.ts';
import { formatCanonicalJson } from '../core/contentStore.ts';

export interface AnimSources {
  rigs: RawContentSource[];
  clips: RawContentSource[];
}

export function rigsDir(contentDir: string): string {
  return join(contentDir, 'rigs');
}

export function animsDir(contentDir: string): string {
  return join(contentDir, 'anims');
}

export function rigFilePath(contentDir: string, id: string): string {
  return join(rigsDir(contentDir), `${id}.rig.json`);
}

export function clipFilePath(contentDir: string, rigId: string, clipId: string): string {
  return join(animsDir(contentDir), rigId, `${clipId}.anim.json`);
}

export function loadAnimSources(contentDir: string): AnimSources {
  const rigs: RawContentSource[] = [];
  const clips: RawContentSource[] = [];

  const rDir = rigsDir(contentDir);
  if (existsSync(rDir)) {
    const files = readdirSync(rDir)
      .filter((f) => f.endsWith('.rig.json'))
      .sort();
    for (const file of files) {
      const full = join(rDir, file);
      const source = `rigs/${file}`;
      try {
        rigs.push({ source, data: JSON.parse(readFileSync(full, 'utf8')) as unknown });
      } catch (err) {
        rigs.push({
          source,
          data: { __parseError: err instanceof Error ? err.message : String(err) },
        });
      }
    }
  }

  const aDir = animsDir(contentDir);
  if (existsSync(aDir)) {
    const subdirs = readdirSync(aDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort();
    for (const rigId of subdirs) {
      const sub = join(aDir, rigId);
      const files = readdirSync(sub)
        .filter((f) => f.endsWith('.anim.json'))
        .sort();
      for (const file of files) {
        const full = join(sub, file);
        const source = `anims/${rigId}/${file}`;
        try {
          clips.push({ source, data: JSON.parse(readFileSync(full, 'utf8')) as unknown });
        } catch (err) {
          clips.push({
            source,
            data: { __parseError: err instanceof Error ? err.message : String(err) },
          });
        }
      }
    }
  }

  return { rigs, clips };
}

export function writeRigFile(contentDir: string, rig: RigDefinition): { path: string; formatted: string } {
  const dir = rigsDir(contentDir);
  mkdirSync(dir, { recursive: true });
  const full = rigFilePath(contentDir, rig.id);
  const formatted = formatCanonicalJson(rig);
  writeFileSync(full, formatted, 'utf8');
  return { path: full, formatted };
}

export function writeClipFile(contentDir: string, clip: ClipDefinition): { path: string; formatted: string } {
  const dir = join(animsDir(contentDir), clip.rigId);
  mkdirSync(dir, { recursive: true });
  const full = clipFilePath(contentDir, clip.rigId, clip.id);
  const formatted = formatCanonicalJson(clip);
  writeFileSync(full, formatted, 'utf8');
  return { path: full, formatted };
}
