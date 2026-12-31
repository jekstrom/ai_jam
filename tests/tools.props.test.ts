/** Property tests for the tool registry front ends: registry listing, content writes, the CLI and the MCP stdio server. */
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, afterEach, describe, it } from 'vitest';
import * as fc from 'fast-check';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import '../tools/devbridge/toolPack.ts';
import { createDefaultToolContext, createDefaultToolRegistry, resolveWorkspaceRoot } from '../tools/core/index.ts';
import { check, checkAsync } from './support/params.ts';

const repoRoot = resolve(import.meta.dirname, '..');
const tempDirs: string[] = [];
function makeTempContentDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ai-jam-content-'));
  cpSync(join(repoRoot, 'content'), dir, { recursive: true });
  tempDirs.push(dir);
  return dir;
}
afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

const registry = createDefaultToolRegistry();

describe('registry properties', () => {
  it('lists and describes every registered tool with JSON Schemas', async () => {
    const ctx = createDefaultToolContext({ repoRoot });
    const listRes = await registry.invoke('tool.list', {}, ctx);
    if (!listRes.ok) throw new Error('tool.list failed');
    const names = (listRes.data as { tools: Array<{ name: string }> }).tools.map((t) => t.name);
    for (const n of ['tool.list', 'tool.describe', 'content.list', 'content.get', 'content.validate', 'content.upsert', 'content.delete', 'content.renderText', 'table.sample', 'schema.export', 'bridge.status']) {
      if (!names.includes(n)) throw new Error(`missing tool ${n}`);
    }
    await checkAsync('registry.describe', fc.asyncProperty(fc.constantFrom(...names), async (name) => {
      const d = await registry.invoke('tool.describe', { name }, ctx);
      if (!d.ok) return false;
      const desc = d.data as { inputJsonSchema: Record<string, unknown>; outputJsonSchema?: unknown };
      return typeof desc.inputJsonSchema === 'object' && desc.inputJsonSchema !== null;
    }), { numRuns: 30 });
    const ts = await registry.invoke('tool.describe', { name: 'table.sample' }, ctx);
    if (!ts.ok || (ts.data as { deterministicSeedField?: string }).deterministicSeedField !== 'seed') throw new Error('table.sample seed field');
    const missing = await registry.invoke('tool.describe', { name: 'no.such.tool' }, ctx);
    if (missing.ok || missing.error.code !== 'TOOL_NOT_FOUND') throw new Error('describe unknown tool');
  });

  it('validates repo content fixtures and checks schema drift', async () => {
    const ctx = createDefaultToolContext({ repoRoot });
    const valRes = await registry.invoke('content.validate', {}, ctx);
    if (!valRes.ok || !(valRes.data as { valid: boolean }).valid) throw new Error('content.validate failed');
    const schemaRes = await registry.invoke('schema.export', { dryRun: true }, ctx);
    if (!schemaRes.ok || !(schemaRes.data as { inSync: boolean }).inSync) throw new Error('schema drift');
  });

  it('content.upsert and content.delete honour dryRun and round-trip entries', async () => {
    const template = JSON.parse(readFileSync(join(repoRoot, 'content/entries/example_item_a.json'), 'utf8')) as Record<string, unknown>;
    await checkAsync('registry.upsertDelete', fc.asyncProperty(fc.stringMatching(/^[a-z][a-z0-9_]{0,8}$/).filter((s) => !s.startsWith('example')), fc.integer({ min: 0, max: 50 }), async (id, power) => {
      const contentDir = makeTempContentDir();
      const ctx = createDefaultToolContext({ repoRoot, contentDir });
      const file = join(contentDir, 'entries', `${id}.json`);
      const entry = { ...template, id, stats: { power } };
      const dry = await registry.invoke('content.upsert', { recordType: 'entry', record: entry, dryRun: true }, ctx);
      if (!dry.ok || existsSync(file)) return false;
      const wet = await registry.invoke('content.upsert', { recordType: 'entry', record: entry, dryRun: false }, ctx);
      if (!wet.ok || !existsSync(file)) return false;
      const got = await registry.invoke('content.get', { id }, ctx);
      if (!got.ok || (got.data as { record?: { id: string } }).record?.id !== id) return false;
      const dryDel = await registry.invoke('content.delete', { recordType: 'entry', id, dryRun: true }, ctx);
      if (!dryDel.ok || !existsSync(file)) return false;
      const del = await registry.invoke('content.delete', { recordType: 'entry', id, dryRun: false }, ctx);
      if (!del.ok || existsSync(file)) return false;
      const gone = await registry.invoke('content.get', { id }, ctx);
      return !gone.ok && gone.error.code === 'NOT_FOUND';
    }), { numRuns: 8 });
  });
});

function runCli(args: string[]): { status: number; stdout: string } {
  const r = spawnSync(process.execPath, [join(repoRoot, 'tools/cli.ts'), ...args], { cwd: repoRoot, encoding: 'utf8', timeout: 30000 });
  return { status: r.status ?? -1, stdout: r.stdout ?? '' };
}

describe('CLI properties', () => {
  it('returns structured JSON, exit 0 on success and non-zero with an error envelope on failure', async () => {
    await checkAsync('cli.calls', fc.asyncProperty(fc.constantFrom('example_item_a', 'example_item_b', 'does_not_exist', 'Bad Id'), async (id) => {
      const r = runCli(['content.get', '--input', JSON.stringify({ id })]);
      const parsed = JSON.parse(r.stdout) as { ok: boolean; error?: { code: string } };
      if (id.startsWith('example')) return r.status === 0 && parsed.ok;
      return r.status !== 0 && !parsed.ok && typeof parsed.error?.code === 'string';
    }), { numRuns: 4 });
  });

  it('malformed JSON input yields INVALID_INPUT and exit 2 without crashing', async () => {
    await check('cli.malformed', fc.property(fc.string({ maxLength: 40 }).filter((s) => { try { JSON.parse(s); return false; } catch { return true; } }), (bad) => {
      const r = runCli(['content.get', '--input', bad]);
      try {
        const parsed = JSON.parse(r.stdout) as { ok: boolean; error?: { code: string } };
        return r.status === 2 && parsed.ok === false && parsed.error?.code === 'INVALID_INPUT';
      } catch {
        return false;
      }
    }), { numRuns: 10 });
  });
});

describe('MCP stdio properties', () => {
  let client: Client | undefined;
  afterAll(async () => { await client?.close(); });

  it('lists all tools with JSON Schemas and executes calls offline with structured results', async () => {
    const transport = new StdioClientTransport({ command: process.execPath, args: ['tools/mcp/server.ts'], cwd: repoRoot });
    client = new Client({ name: 'ai-jam-mcp-props-client', version: '0.1.0' }, { capabilities: {} });
    await client.connect(transport);
    const listed = await client.listTools();
    const names = listed.tools.map((t) => t.name);
    for (const n of ['tool.list', 'content.validate', 'content.upsert', 'table.sample', 'bridge.status']) if (!names.includes(n)) throw new Error(`MCP missing ${n}`);
    if (listed.tools.some((t) => t.inputSchema.type !== 'object')) throw new Error('MCP tool schema not object');
    const regNames = registry.list().map((t) => t.name);
    if (JSON.stringify([...names].sort()) !== JSON.stringify([...regNames].sort())) throw new Error('MCP tool list differs from registry');

    const c = client;
    await checkAsync('mcp.calls', fc.asyncProperty(
      fc.constantFrom('example_item_a', 'example_item_b', 'missing_entry_id'),
      fc.integer({ min: 0, max: 1000 }),
      fc.integer({ min: 1, max: 5 }),
      async (id, seed, budget) => {
        const v = await c.callTool({ name: 'content.validate', arguments: {} });
        const vp = JSON.parse((v.content as Array<{ text: string }>)[0].text) as { ok: boolean; data: { valid: boolean } };
        if (v.isError || !vp.ok || !vp.data.valid) return false;
        const s = await c.callTool({ name: 'table.sample', arguments: { tableId: 'example_table_a', seed, budget } });
        const sp = JSON.parse((s.content as Array<{ text: string }>)[0].text) as { ok: boolean; data: { totalCost: number } };
        if (s.isError || !sp.ok || sp.data.totalCost > budget) return false;
        const g = await c.callTool({ name: 'content.get', arguments: { id } });
        const gp = JSON.parse((g.content as Array<{ text: string }>)[0].text) as { ok: boolean; error?: { code: string } };
        if (id === 'missing_entry_id') return g.isError === true && !gp.ok && gp.error?.code === 'NOT_FOUND';
        return !g.isError && gp.ok;
      },
    ), { numRuns: 4 });
  });
});

describe('workspace root properties', () => {
  const seg = fc.stringMatching(/^[a-z][a-z0-9_]{0,8}$/);
  const relDir = fc.array(seg, { minLength: 1, maxLength: 3 }).map((parts) => parts.join('/'));

  it('--root wins over AI_JAM_ROOT, which wins over cwd', async () => {
    await check('root.precedence', fc.property(relDir, relDir, (a, b) => {
      const argvRoot = resolveWorkspaceRoot(['node', 'cli', '--root', a], { AI_JAM_ROOT: b });
      const envRoot = resolveWorkspaceRoot(['node', 'cli'], { AI_JAM_ROOT: b });
      const cwdRoot = resolveWorkspaceRoot(['node', 'cli'], {});
      return argvRoot === resolve(a) && envRoot === resolve(b) && cwdRoot === resolve(process.cwd());
    }));
  });

  it('the default context roots content and schemas under the chosen root', async () => {
    await check('root.context', fc.property(relDir, (a) => {
      const ctx = createDefaultToolContext({ repoRoot: resolveWorkspaceRoot(['node', 'x', '--root', a], {}) });
      return ctx.repoRoot === resolve(a) && ctx.contentDir === join(resolve(a), 'content') && ctx.schemasDir === join(resolve(a), 'schemas');
    }));
  });

  it('CLI writes land under --root and never in the repo', async () => {
    await check('root.cliWrites', fc.property(seg, (name) => {
      const dir = mkdtempSync(join(tmpdir(), 'aijam-root-'));
      try {
        const id = `root_${name}`;
        const r = spawnSync(process.execPath, ['tools/cli.ts', 'content.upsert', '--root', dir, '--input', JSON.stringify({ recordType: 'entry', record: { schemaVersion: 1, id, kind: 'item', name: 'Root test' } })], { encoding: 'utf8' });
        const written = existsSync(join(dir, 'content', 'entries', `${id}.json`));
        const leaked = existsSync(resolve('content', 'entries', `${id}.json`));
        return r.status === 0 && written && !leaked;
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }), { numRuns: 5 });
  });

  it('content.upsert reports the offending field for invalid records', async () => {
    const registry = createDefaultToolRegistry();
    const ctx = createDefaultToolContext();
    await checkAsync('upsert.detailedErrors', fc.asyncProperty(fc.constantFrom('on_pickup', 'on_collect', 'nope'), async (kind) => {
      const r = await registry.invoke('content.upsert', { recordType: 'entry', dryRun: true, record: { schemaVersion: 1, id: 'bad_trigger', kind: 'item', name: 'Bad', effects: [{ id: 'e_1', trigger: { kind }, conditions: [], actions: [] }] } }, ctx);
      if (r.ok) return false;
      return r.error.code === 'INVALID_INPUT' && r.error.message !== 'Invalid input' && (r.error.path ?? '').startsWith('record.effects.0.trigger');
    }), { numRuns: 3 });
  });
});
