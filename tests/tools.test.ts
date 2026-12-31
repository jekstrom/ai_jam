import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createDefaultToolContext, createDefaultToolRegistry } from '../tools/core/index.ts';

const repoRoot = resolve(new URL('..', import.meta.url).pathname);
const tempDirs: string[] = [];

function makeTempContentDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ai-jam-content-'));
  cpSync(join(repoRoot, 'content'), dir, { recursive: true });
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('tool registry and builtin tools', () => {
  it('lists and describes all registered tools with JSON Schemas', async () => {
    const registry = createDefaultToolRegistry();
    const ctx = createDefaultToolContext({ repoRoot });

    const listRes = await registry.invoke('tool.list', {}, ctx);
    expect(listRes.ok).toBe(true);
    if (!listRes.ok) return;
    const names = (listRes.data as { tools: Array<{ name: string }> }).tools.map((t) => t.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'tool.list',
        'tool.describe',
        'content.list',
        'content.get',
        'content.validate',
        'content.upsert',
        'content.delete',
        'content.renderText',
        'table.sample',
        'schema.export',
      ]),
    );

    const descRes = await registry.invoke('tool.describe', { name: 'table.sample' }, ctx);
    expect(descRes.ok).toBe(true);
    if (!descRes.ok) return;
    const desc = descRes.data as {
      deterministicSeedField?: string;
      inputJsonSchema: Record<string, unknown>;
    };
    expect(desc.deterministicSeedField).toBe('seed');
    expect(desc.inputJsonSchema.type).toBe('object');
  });

  it('validates repo content fixtures and checks schema drift', async () => {
    const registry = createDefaultToolRegistry();
    const ctx = createDefaultToolContext({ repoRoot });

    const valRes = await registry.invoke('content.validate', {}, ctx);
    expect(valRes.ok).toBe(true);
    if (valRes.ok) {
      expect((valRes.data as { valid: boolean }).valid).toBe(true);
    }

    const schemaRes = await registry.invoke('schema.export', { dryRun: true }, ctx);
    expect(schemaRes.ok).toBe(true);
    if (schemaRes.ok) {
      expect((schemaRes.data as { inSync: boolean }).inSync).toBe(true);
    }
  });

  it('supports dryRun and real writes for content.upsert and content.delete', async () => {
    const contentDir = makeTempContentDir();
    const registry = createDefaultToolRegistry();
    const ctx = createDefaultToolContext({ repoRoot, contentDir });

    const newEntry = {
      schemaVersion: 1,
      id: 'example_item_temp',
      kind: 'item',
      name: 'Temp Example',
      tags: ['example'],
      assetId: 'example_placeholder_icon',
      stats: { power: 5 },
      effects: [
        {
          id: 'temp_eff',
          trigger: { kind: 'on_hit' },
          conditions: [],
          actions: [{ kind: 'deal_damage', amount: 2, target: 'target' }],
        },
      ],
      refs: [],
    };

    const dryUpsert = await registry.invoke(
      'content.upsert',
      { recordType: 'entry', record: newEntry, dryRun: true },
      ctx,
    );
    expect(dryUpsert.ok).toBe(true);
    expect(existsSync(join(contentDir, 'entries', 'example_item_temp.json'))).toBe(false);

    const realUpsert = await registry.invoke(
      'content.upsert',
      { recordType: 'entry', record: newEntry, dryRun: false },
      ctx,
    );
    expect(realUpsert.ok).toBe(true);
    expect(existsSync(join(contentDir, 'entries', 'example_item_temp.json'))).toBe(true);

    const getRes = await registry.invoke('content.get', { id: 'example_item_temp' }, ctx);
    expect(getRes.ok).toBe(true);
    if (getRes.ok) {
      expect((getRes.data as { rulesText: string[] }).rulesText).toEqual([
        'On hit: deal 2 damage to target.',
      ]);
    }

    const dryDel = await registry.invoke(
      'content.delete',
      { recordType: 'entry', id: 'example_item_temp', dryRun: true },
      ctx,
    );
    expect(dryDel.ok).toBe(true);
    expect(existsSync(join(contentDir, 'entries', 'example_item_temp.json'))).toBe(true);

    const realDel = await registry.invoke(
      'content.delete',
      { recordType: 'entry', id: 'example_item_temp', dryRun: false },
      ctx,
    );
    expect(realDel.ok).toBe(true);
    expect(existsSync(join(contentDir, 'entries', 'example_item_temp.json'))).toBe(false);
  });

  it('runs the CLI front end and returns structured JSON + non-zero exit on error', () => {
    const out = execFileSync(
      process.execPath,
      [
        join(repoRoot, 'tools/cli.ts'),
        'content.renderText',
        '--input',
        JSON.stringify({ entryId: 'example_item_a' }),
      ],
      { cwd: repoRoot, encoding: 'utf8' },
    );
    const parsed = JSON.parse(out) as { ok: boolean; data: { lines: Array<{ text: string }> } };
    expect(parsed.ok).toBe(true);
    expect(parsed.data.lines[0].text).toBe(
      'On hit, if self power >= 1: deal 3 damage to target.',
    );

    let failedExit = 0;
    let failedStdout = '';
    try {
      execFileSync(
        process.execPath,
        [
          join(repoRoot, 'tools/cli.ts'),
          'content.get',
          '--input',
          JSON.stringify({ id: 'does_not_exist' }),
        ],
        { cwd: repoRoot, encoding: 'utf8' },
      );
    } catch (err: unknown) {
      const e = err as { status?: number; stdout?: string };
      failedExit = e.status ?? 0;
      failedStdout = e.stdout ?? '';
    }
    expect(failedExit).toBe(1);
    const errJson = JSON.parse(failedStdout) as { ok: boolean; error: { code: string } };
    expect(errJson.ok).toBe(false);
    expect(errJson.error.code).toBe('NOT_FOUND');
  });
});
