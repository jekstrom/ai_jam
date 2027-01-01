/** Property tests for the LLM routing helper and its CLI. */
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { describe, it } from 'vitest';
import * as fc from 'fast-check';
import { CliError, loadConfig, parseArgs, resolveRole } from '../tools/llm/cli.ts';
import { check } from './support/params.ts';

const configPath = resolve('tools/llm/models.json');

describe('LLM routing properties', () => {
  it('loads roles from the config file: heavy is gemini and grunt is disabled', () => {
    const cfg = loadConfig(configPath);
    if (cfg.heavy.provider !== 'gemini' || cfg.grunt.enabled !== false) throw new Error('unexpected model config');
  });

  it('resolves heavy only with a real model ID and a key, and never echoes the key in errors', async () => {
    await check('llm.resolveRole', fc.property(
      fc.stringMatching(/^[a-z][a-z0-9.-]{0,12}$/),
      fc.boolean(),
      fc.string({ minLength: 6, maxLength: 20 }).map((s) => 'key_' + s.replace(/\s/g, '_')),
      fc.boolean(),
      (model, placeholder, key, hasKey) => {
        const cfg = { provider: 'gemini', model: placeholder ? 'REPLACE_' + model : model };
        try {
          const r = resolveRole('heavy', cfg, hasKey ? { GEMINI_API_KEY: key } : {});
          return !placeholder && hasKey && r.key === key && r.model === model;
        } catch (e) {
          if (!(e instanceof CliError) || e.message.includes(key)) return false;
          if (placeholder) return /No model ID set/.test(e.message);
          return !hasKey && /GEMINI_API_KEY/.test(e.message);
        }
      },
    ));
  });

  it('always reports grunt as disabled', async () => {
    await check('llm.grunt', fc.property(fc.option(fc.string({ maxLength: 8 }), { nil: undefined }), fc.boolean(), (model, hasKey) => {
      try {
        resolveRole('grunt', model === undefined ? undefined : { provider: 'gemini', model }, hasKey ? { GEMINI_API_KEY: 'k' } : {});
        return false;
      } catch (e) {
        return e instanceof CliError && /grunt.*disabled/.test(e.message);
      }
    }));
  });

  it('parses known flags into their values and rejects unknown flags with CliError', async () => {
    const val = fc.string({ maxLength: 12 }).filter((s) => !s.startsWith('--'));
    await check('llm.parseArgs', fc.property(fc.record({ role: val, prompt: val, system: val }, { requiredKeys: [] }), fc.stringMatching(/^--[a-z]{1,6}$/).filter((s) => !['--role', '--prompt', '--file', '--system', '--config', '--provider', '--model', '--dry-run', '--list-models', '--help'].includes(s)), (fields, bogus) => {
      const argv: string[] = [];
      for (const [k, v] of Object.entries(fields)) argv.push('--' + k, v as string);
      const parsed = parseArgs(argv) as Record<string, unknown>;
      for (const [k, v] of Object.entries(fields)) if (parsed[k] !== v) return false;
      try { parseArgs([bogus]); return false; } catch (e) { return e instanceof CliError; }
    }));
  });

  it('CLI exits non-zero with a clear message and never prints key values', async () => {
    await check('llm.cli', fc.property(fc.constantFrom('heavy', 'grunt'), fc.string({ minLength: 8, maxLength: 16 }).map((s) => 'secret_' + s.replace(/[^a-z0-9]/gi, 'x')), fc.boolean(), (role, secret, withKey) => {
      const env: NodeJS.ProcessEnv = { ...process.env, GEMINI_API_KEY: secret };
      if (!withKey) delete env.GEMINI_API_KEY;
      const r = spawnSync(process.execPath, ['tools/llm/cli.ts', '--role', role, '--prompt', 'hi'], { encoding: 'utf8', env, input: '' });
      if ((r.stdout + r.stderr).includes(secret)) return false;
      if (role === 'grunt') return r.status === 1 && /disabled/.test(r.stderr);
      // Without a key the CLI must fail; with a key it may fail on the model or the blocked network, but never succeed silently.
      return r.status !== 0 && r.stderr.trim().length > 0;
    }), { numRuns: 8 });
  });
});
