#!/usr/bin/env node
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
// Side-effect import: registers the dev-loop (dev bridge) tool pack.
import '../devbridge/toolPack.ts';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import {
  createDefaultToolContext,
  createDefaultToolRegistry,
  zodToJsonSchema,
  type ToolContext,
  type ToolRegistry,
} from '../core/index.ts';

export function createMcpServer(
  registry: ToolRegistry = createDefaultToolRegistry(),
  ctx: ToolContext = createDefaultToolContext(),
): Server {
  const server = new Server(
    {
      name: 'ai-jam-tooling',
      version: '0.1.0',
    },
    {
      capabilities: {
        tools: {},
      },
    },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const tools = registry.list().map((summary) => {
      const def = registry.get(summary.name);
      const rawSchema = def ? zodToJsonSchema(def.inputSchema, 'input') : { type: 'object', properties: {} };
      const normalizedSchema = rawSchema.type === 'object' ? rawSchema : { type: 'object', ...rawSchema };
      return {
        name: summary.name,
        description: `[${summary.sideEffect}${summary.supportsDryRun ? ', dryRun' : ''}] ${summary.description}`,
        inputSchema: normalizedSchema as {
          type: 'object';
          properties?: Record<string, object>;
          required?: string[];
          [key: string]: unknown;
        },
      };
    });
    return { tools };
  });

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const name = request.params.name;
    const args = request.params.arguments ?? {};
    const result = await registry.invoke(name, args, ctx);
    return {
      content: [
        {
          type: 'text' as const,
          text: JSON.stringify(result, null, 2),
        },
      ],
      isError: !result.ok,
    };
  });

  return server;
}

const isDirectRun =
  process.argv[1] !== undefined &&
  (process.argv[1].endsWith('server.ts') || process.argv[1].endsWith('server.js'));

if (isDirectRun) {
  const contentDirIdx = process.argv.indexOf('--content-dir');
  const schemasDirIdx = process.argv.indexOf('--schemas-dir');
  const ctx = createDefaultToolContext({
    ...(contentDirIdx >= 0 && process.argv[contentDirIdx + 1]
      ? { contentDir: process.argv[contentDirIdx + 1] }
      : {}),
    ...(schemasDirIdx >= 0 && process.argv[schemasDirIdx + 1]
      ? { schemasDir: process.argv[schemasDirIdx + 1] }
      : {}),
  });
  const server = createMcpServer(createDefaultToolRegistry(), ctx);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
