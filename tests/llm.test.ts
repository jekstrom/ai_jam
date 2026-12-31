import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { CliError, loadConfig, parseArgs, resolveRole } from '../tools/llm/cli.ts';

const configPath = resolve('tools/llm/models.json');

describe('LLM routing helper', () => {
  it('loads roles from the config file', () => {
    const cfg = loadConfig(configPath);
    expect(cfg.heavy.provider).toBe('gemini');
    expect(cfg.grunt.enabled).toBe(false);
  });

  it('refuses placeholder model IDs', () => {
    expect(() => resolveRole('heavy', { provider: 'gemini', model: 'REPLACE_WITH_GEMINI_MODEL_ID' }, { GEMINI_API_KEY: 'x' }))
      .toThrow(/No model ID set/);
  });

  it('fails clearly when the key is missing', () => {
    expect(() => resolveRole('heavy', { provider: 'gemini', model: 'some-model' }, {})).toThrow(/GEMINI_API_KEY/);
  });

  it('reports grunt as disabled', () => {
    expect(() => resolveRole('grunt', undefined, {})).toThrow(/grunt.*disabled/);
  });

  it('parses arguments', () => {
    expect(parseArgs(['--role', 'heavy', '--prompt', 'hi'])).toEqual({ role: 'heavy', prompt: 'hi' });
    expect(() => parseArgs(['--bogus'])).toThrow(CliError);
  });

  it('CLI exits non-zero with a clear message and never prints key values', () => {
    const env = { ...process.env, GEMINI_API_KEY: 'secret-test-value' };
    const noKey: NodeJS.ProcessEnv = { ...process.env };
    delete noKey.GEMINI_API_KEY;
    const r = spawnSync(process.execPath, ['tools/llm/cli.ts', '--role', 'heavy', '--prompt', 'hi'], { encoding: 'utf8', env: noKey });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/No model ID set|Missing API key/);
    expect(r.stderr + r.stdout).not.toContain('secret-test-value');
    const g = spawnSync(process.execPath, ['tools/llm/cli.ts', '--role', 'grunt', '--prompt', 'hi'], { encoding: 'utf8', env });
    expect(g.status).toBe(1);
    expect(g.stderr).toMatch(/disabled/);
  });
});
