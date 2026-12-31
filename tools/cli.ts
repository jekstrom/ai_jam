#!/usr/bin/env node
import { readFileSync } from 'node:fs';
// Side-effect import: registers the dev-loop (dev bridge) tool pack.
import './devbridge/toolPack.ts';
import { createDefaultToolContext, createDefaultToolRegistry } from './core/index.ts';

function parseArgs(argv: string[]): {
  toolName?: string;
  inputJson?: string;
  inputFile?: string;
  contentDir?: string;
  schemasDir?: string;
  help?: boolean;
} {
  const out: {
    toolName?: string;
    inputJson?: string;
    inputFile?: string;
    contentDir?: string;
    schemasDir?: string;
    help?: boolean;
  } = {};

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--input' && i + 1 < argv.length) {
      out.inputJson = argv[++i];
    } else if (arg === '--input-file' && i + 1 < argv.length) {
      out.inputFile = argv[++i];
    } else if (arg === '--content-dir' && i + 1 < argv.length) {
      out.contentDir = argv[++i];
    } else if (arg === '--schemas-dir' && i + 1 < argv.length) {
      out.schemasDir = argv[++i];
    } else if (arg === '--help' || arg === '-h') {
      out.help = true;
    } else if (arg === '--root' && i + 1 < argv.length) {
      i++; // Workspace root; consumed by resolveWorkspaceRoot() via process.argv.
    } else if (!arg.startsWith('-') && !out.toolName) {
      out.toolName = arg;
    } else {
      throw new Error(`Unknown or incomplete argument: ${arg}`);
    }
  }
  return out;
}


function usageText(registry: ReturnType<typeof createDefaultToolRegistry>, toolName?: string): string {
  const options = [
    'Options:',
    '  --input <json>        Tool input as a JSON object (default {}).',
    '  --input-file <path>   Read the JSON input from a file.',
    '  --root <dir>          Workspace root (or AI_JAM_ROOT; default: current directory).',
    '  --content-dir <dir>   Content directory (default <root>/content).',
    '  --schemas-dir <dir>   Schema directory (default <root>/schemas).',
    '  --help, -h            Show this help.',
  ];
  if (toolName) {
    const d = registry.describe(toolName);
    if (!d) return `Unknown tool "${toolName}". Run "npm run tool -- --help" to list tools.`;
    return [
      `${d.name}: ${d.description}`,
      '',
      `Usage: npm run tool -- ${d.name} [--input <json> | --input-file <path>] [--root <dir>]`,
      `Side effect: ${d.sideEffect}; dry run: ${d.supportsDryRun ? 'supported' : 'not supported'}; idempotency: ${d.idempotency}`,
      `Error codes: ${d.errorCodes.join(', ')}`,
      '',
      ...options,
      '',
      'Input JSON Schema:',
      JSON.stringify(d.inputJsonSchema, null, 2),
      '',
      'Output JSON Schema:',
      JSON.stringify(d.outputJsonSchema, null, 2),
    ].join('\n');
  }
  return [
    'Usage: npm run tool -- <tool.name> [--input <json> | --input-file <path>] [--root <dir>]',
    '       npm run tool -- <tool.name> --help    Show one tool\'s input and output schemas.',
    '',
    ...options,
    '',
    'Tools:',
    ...registry.list().map((t) => `  ${t.name.padEnd(28)} ${t.description}`),
  ].join('\n');
}

async function main(): Promise<void> {
  const registry = createDefaultToolRegistry();
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    const result = {
      ok: false,
      tool: 'cli',
      error: {
        code: 'INVALID_INPUT',
        message: err instanceof Error ? err.message : String(err),
      },
    };
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    process.exit(2);
  }

  if (args.help) {
    process.stdout.write(usageText(registry, args.toolName) + '\n');
    process.exit(args.toolName && !registry.get(args.toolName) ? 1 : 0);
  }

  if (!args.toolName) {
    const result = {
      ok: false,
      tool: 'cli',
      error: {
        code: 'INVALID_INPUT',
        message: 'Usage: npm run tool -- <tool.name> [--input <json> | --input-file <path>]',
        details: { availableTools: registry.list().map((t) => t.name) },
      },
    };
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    process.exit(2);
  }

  let rawInput: unknown = {};
  try {
    if (args.inputJson !== undefined && args.inputFile !== undefined) {
      throw new Error('Pass either --input or --input-file, not both');
    }
    if (args.inputJson !== undefined) {
      rawInput = JSON.parse(args.inputJson) as unknown;
    } else if (args.inputFile !== undefined) {
      rawInput = JSON.parse(readFileSync(args.inputFile, 'utf8')) as unknown;
    }
  } catch (err) {
    const result = {
      ok: false,
      tool: args.toolName,
      error: {
        code: 'INVALID_INPUT',
        message: `Failed to parse JSON input: ${err instanceof Error ? err.message : String(err)}`,
      },
    };
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    process.exit(2);
  }

  const ctx = createDefaultToolContext({
    ...(args.contentDir ? { contentDir: args.contentDir } : {}),
    ...(args.schemasDir ? { schemasDir: args.schemasDir } : {}),
  });

  const result = await registry.invoke(args.toolName, rawInput, ctx);
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  if (!result.ok) {
    process.exit(1);
  }
}

await main();
