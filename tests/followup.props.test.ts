import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, it } from 'vitest';
import * as fc from 'fast-check';
import '../tools/devbridge/toolPack.ts';
import { createDefaultToolContext, createDefaultToolRegistry } from '../tools/core/index.ts';
import { setStructuredGenerator } from '../tools/contentops/drafts.ts';
import { checkAsync } from './support/params.ts';

const repo = resolve(new URL('..', import.meta.url).pathname);
const seg = fc.stringMatching(/^[a-z][a-z0-9]{2,8}$/);

function sandbox(): string {
  const dir = mkdtempSync(join(tmpdir(), 'aijam-followup-'));
  cpSync(join(repo, 'content'), join(dir, 'content'), { recursive: true });
  return dir;
}

function ctxFor(dir: string) {
  return createDefaultToolContext({ repoRoot: dir });
}

type Counts = { passed: boolean; errorCount: number; warningCount: number };

describe('follow-up tooling fixes', () => {
  const registry = createDefaultToolRegistry();

  it('validators report passed/errorCount/warningCount and honor failOnInvalid', async () => {
    await checkAsync('validators.convention', fc.asyncProperty(fc.constantFrom('error', 'warning'), fc.boolean(), async (unreachable, fail) => {
      const dir = sandbox();
      try {
        // An entry no table references is unreachable; severity depends on the input.
        writeFileSync(join(dir, 'content', 'entries', 'lonely_entry.json'), JSON.stringify({ schemaVersion: 1, id: 'lonely_entry', kind: 'item', name: 'Lonely' }));
        const ctx = ctxFor(dir);
        const r = await registry.invoke('content.validate', { unreachableSeverity: unreachable, failOnInvalid: fail }, ctx);
        const expectFail = unreachable === 'error';
        if (fail && expectFail) return !r.ok && r.error.code === 'VALIDATION_FAILED';
        if (!r.ok) return false;
        const d = r.data as Counts & { valid: boolean; summary: { errorCount: number } };
        return d.passed === !expectFail && d.valid === d.passed && d.errorCount === d.summary.errorCount && (expectFail ? d.errorCount > 0 : d.warningCount > 0);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }), { numRuns: 8 });

    for (const tool of ['level.validate', 'art.validatePreset', 'art.check']) {
      const input = tool === 'art.check' ? { presetId: 'test_style', paths: ['content/assets/manifest.json'], failOnInvalid: true } : { failOnInvalid: true };
      const r = await registry.invoke(tool, input, createDefaultToolContext());
      if (r.ok) {
        const d = r.data as Counts;
        if (typeof d.passed !== 'boolean' || typeof d.errorCount !== 'number' || typeof d.warningCount !== 'number' || d.passed !== (d.errorCount === 0)) {
          throw new Error(`${tool} lacks the uniform validator fields: ${JSON.stringify(d)}`);
        }
      } else if (r.error.code !== 'VALIDATION_FAILED' && tool !== 'art.check') {
        throw new Error(`${tool} unexpected error ${r.error.code}`);
      }
    }
  });

  it('qa.playtime skipped reports passed false', async () => {
    const dir = sandbox();
    try {
      const r = await registry.invoke('qa.playtime', {}, ctxFor(dir));
      if (!r.ok) throw new Error(JSON.stringify(r));
      const d = r.data as { skipped: boolean; passed: boolean };
      if (!(d.skipped === true && d.passed === false)) throw new Error(JSON.stringify(d));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('content.draft dry run never calls the model, and a missing key is MISSING_KEY', async () => {
    let calls = 0;
    setStructuredGenerator(async () => {
      calls++;
      return { text: '[]', model: 'mock' };
    });
    const saved = process.env.GEMINI_API_KEY;
    try {
      await checkAsync('draft.dryRunNoModel', fc.asyncProperty(seg, fc.integer({ min: 1, max: 5 }), async (kind, count) => {
        const r = await registry.invoke('content.draft', { kind: 'item', count, brief: kind, dryRun: true }, createDefaultToolContext());
        return r.ok && calls === 0 && (r.data as { dryRun: boolean }).dryRun === true;
      }), { numRuns: 5 });
      setStructuredGenerator(null);
      delete process.env.GEMINI_API_KEY;
      const r = await registry.invoke('content.draft', { kind: 'item', count: 1 }, createDefaultToolContext());
      if (r.ok || r.error.code !== 'MISSING_KEY') throw new Error(JSON.stringify(r));
    } finally {
      setStructuredGenerator(null);
      if (saved !== undefined) process.env.GEMINI_API_KEY = saved;
    }
  });

  it('content.upsert reports reference problems as warnings, dry run included, in any order', async () => {
    await checkAsync('upsert.refWarnings', fc.asyncProperty(seg, fc.boolean(), async (name, dryRun) => {
      const dir = sandbox();
      try {
        const ctx = ctxFor(dir);
        const id = `late_${name}`;
        const table = await registry.invoke('content.upsert', { recordType: 'table', dryRun, record: { schemaVersion: 1, id: `tbl_${name}`, entries: [{ refId: id, weight: 1 }] } }, ctx);
        const entry = await registry.invoke('content.upsert', { recordType: 'entry', dryRun, record: { schemaVersion: 1, id, kind: 'item', name: 'Late', assetId: 'no_such_asset' } }, ctx);
        if (!table.ok || !entry.ok) return false;
        const ti = (table.data as { issues: Array<{ code: string; severity: string }> }).issues;
        const ei = (entry.data as { issues: Array<{ code: string; severity: string }> }).issues;
        return ti.some((i) => i.code === 'DANGLING_REF') && ei.some((i) => i.code === 'MISSING_ASSET_REF') && [...ti, ...ei].every((i) => i.severity === 'warning');
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }), { numRuns: 6 });
  });

  it('content.promoteDraft addToTable makes the entry reachable; table.sample flags missing entries', async () => {
    await checkAsync('promote.addToTable', fc.asyncProperty(seg, fc.boolean(), async (name, add) => {
      const dir = sandbox();
      try {
        const ctx = ctxFor(dir);
        const id = `draft_${name}`;
        mkdirSync(join(dir, 'content', '_drafts'), { recursive: true });
        writeFileSync(join(dir, 'content', '_drafts', `${id}.draft.json`), JSON.stringify({
          schemaVersion: 1, kind: 'content.draft', status: 'staged',
          entry: { schemaVersion: 1, id, kind: 'item', name: 'Drafted' },
          rulesText: [], validation: { valid: true, issues: [] }, score: null,
          provenance: { schemaVersion: 1, timestamp: new Date().toISOString(), tool: 'content.draft', promptHash: 'x' },
        }));
        const r = await registry.invoke('content.promoteDraft', { id, ...(add ? { addToTable: { tableId: 'example_table_a', weight: 2, cost: 1 } } : {}) }, ctx);
        if (!r.ok) return false;
        const d = r.data as { warnings: string[]; addedToTable: string | null };
        const unreachable = d.warnings.some((w) => w.startsWith('UNREACHABLE_ENTRY'));
        if (add ? d.addedToTable !== 'example_table_a' || unreachable : d.addedToTable !== null || !unreachable) return false;
        const s = await registry.invoke('table.sample', { table: { schemaVersion: 1, id: 'inline_t', entries: [{ refId: 'ghost_entry', weight: 1 }] }, seed: 1, count: 2 }, ctx);
        if (!s.ok) return false;
        const sd = s.data as { missingEntries: string[]; picks: Array<{ entryExists: boolean }> };
        return sd.missingEntries.includes('ghost_entry') && sd.picks.every((p) => !p.entryExists);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }), { numRuns: 4 });
  });

  it('level.watch dry run reports wouldReimport, and level.import warns about missing tables', async () => {
    const dir = sandbox();
    try {
      const ctx = ctxFor(dir);
      rmSync(join(dir, 'content', 'levels', 'rooms'), { recursive: true, force: true });
      const dry = await registry.invoke('level.watch', { dir: 'content/levels/ldtk', dryRun: true }, ctx);
      const wet = await registry.invoke('level.watch', { dir: 'content/levels/ldtk', dryRun: false }, ctx);
      if (!dry.ok || !wet.ok) throw new Error(JSON.stringify([dry, wet]));
      const ds = (dry.data as { files: Array<{ status: string }> }).files.map((f) => f.status);
      const ws = (wet.data as { files: Array<{ status: string }> }).files.map((f) => f.status);
      if (!ds.includes('wouldReimport') || ds.includes('reimported') || !ws.includes('reimported')) throw new Error(JSON.stringify([ds, ws]));
      rmSync(join(dir, 'content', 'tables'), { recursive: true, force: true });
      const imp = await registry.invoke('level.import', { path: 'content/levels/ldtk/example_neutral.ldtk', dryRun: true }, ctx);
      if (!imp.ok) throw new Error(JSON.stringify(imp));
      const issues = (imp.data as { issues: Array<{ code?: string; severity?: string }> }).issues;
      if (!issues.some((i) => i.code === 'MISSING_TABLE_REF' && i.severity === 'warning')) throw new Error(JSON.stringify(issues));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('promoting with overwrite keeps existing tags when none are passed', async () => {
    await checkAsync('promote.keepTags', fc.asyncProperty(fc.constantFrom('art.promote', 'audio.promote'), fc.array(seg, { minLength: 1, maxLength: 3 }), async (tool, tags) => {
      const dir = sandbox();
      try {
        const ctx = ctxFor(dir);
        const ext = tool === 'art.promote' ? 'png' : 'ogg';
        mkdirSync(join(dir, '.staging'), { recursive: true });
        const src = join(dir, '.staging', `a.${ext}`);
        if (ext === 'png') {
          const { writePngFile } = await import('../tools/assets/png.ts');
          writePngFile(src, { width: 2, height: 2, data: new Uint8Array(16).fill(255) } as never);
        } else {
          cpSync('/dev/null', src);
          spawnSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=duration=0.3', src]);
        }
        const first = await registry.invoke(tool, { id: 'tagged_asset', sourcePath: `.staging/a.${ext}`, tags, recordAiLog: false }, ctx);
        if (!first.ok) return false;
        const second = await registry.invoke(tool, { id: 'tagged_asset', sourcePath: `.staging/a.${ext}`, overwrite: true, recordAiLog: false }, ctx);
        if (!second.ok) return false;
        const kept = (second.data as { entry: { tags: string[] } }).entry.tags;
        const third = await registry.invoke(tool, { id: 'tagged_asset', sourcePath: `.staging/a.${ext}`, overwrite: true, tags: [], recordAiLog: false }, ctx);
        return JSON.stringify(kept) === JSON.stringify(tags) && third.ok && (third.data as { entry: { tags: string[] } }).entry.tags.length === 0;
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }), { numRuns: 4 });
  });

  it('audio.inspect reports duration, format and loudness; audio.list lists audio', async () => {
    await checkAsync('audio.inspect', fc.asyncProperty(fc.double({ min: 0.5, max: 2, noNaN: true }), async (dur) => {
      const dir = sandbox();
      try {
        mkdirSync(join(dir, '.staging'), { recursive: true });
        spawnSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `sine=duration=${dur.toFixed(2)}`, join(dir, '.staging', 'tone.wav')]);
        const r = await registry.invoke('audio.inspect', { path: '.staging/tone.wav' }, ctxFor(dir));
        if (!r.ok) { console.error('inspect failed', JSON.stringify(r)); return false; }
        const d = r.data as { durationSeconds: number; format: string; loudness: { integratedLufs: number | null } | null };
        const list = await registry.invoke('audio.list', { includeStaged: true, stagingDir: '.staging' }, ctxFor(dir));
        console.error('inspect data', dur, JSON.stringify(d), JSON.stringify(list));
        return Math.abs(d.durationSeconds - dur) < 0.1 && d.format.includes('wav') && d.loudness !== null && list.ok && (list.data as { stagedFiles: string[] }).stagedFiles.includes('.staging/tone.wav');
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }), { numRuns: 3 });
  });

  it('CLI --help prints usage', async () => {
    await checkAsync('cli.help', fc.asyncProperty(fc.constantFrom(['--help'], ['content.validate', '--help'], ['audio.inspect', '-h']), async (args) => {
      const r = spawnSync(process.execPath, ['tools/cli.ts', ...args], { encoding: 'utf8', cwd: repo });
      return r.status === 0 && r.stdout.includes('Usage:') && !r.stdout.includes('"ok": false');
    }), { numRuns: 4 });
  });

  it('build.package dry run and trailer tools are registered', async () => {
    const names = registry.list().map((t) => t.name);
    for (const n of ['build.package', 'trailer.convert', 'trailer.check', 'audio.list', 'audio.inspect']) {
      if (!names.includes(n)) throw new Error(`missing ${n}`);
    }
    const r = await registry.invoke('build.package', { dryRun: true }, createDefaultToolContext());
    if (!r.ok || (r.data as { written: boolean }).written || !existsSync(repo)) throw new Error(JSON.stringify(r));
  });
});
