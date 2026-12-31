import { resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { describe, expect, it } from 'vitest';

const repoRoot = resolve(new URL('..', import.meta.url).pathname);

describe('MCP stdio server end-to-end', () => {
  it('spawns the server, lists all tools with JSON Schemas, and executes calls offline', async () => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ['tools/mcp/server.ts'],
      cwd: repoRoot,
    });
    const client = new Client(
      { name: 'ai-jam-mcp-test-client', version: '0.1.0' },
      { capabilities: {} },
    );

    await client.connect(transport);
    try {
      const listed = await client.listTools();
      const toolNames = listed.tools.map((t) => t.name);
      expect(toolNames).toContain('tool.list');
      expect(toolNames).toContain('content.validate');
      expect(toolNames).toContain('content.upsert');
      expect(toolNames).toContain('table.sample');

      const sampleTool = listed.tools.find((t) => t.name === 'table.sample');
      expect(sampleTool?.inputSchema.type).toBe('object');

      const validateResp = await client.callTool({
        name: 'content.validate',
        arguments: {},
      });
      expect(validateResp.isError).toBe(false);
      const firstBlock = (validateResp.content as Array<{ type: string; text: string }>)[0];
      const valPayload = JSON.parse(firstBlock.text) as {
        ok: boolean;
        data: { valid: boolean };
      };
      expect(valPayload.ok).toBe(true);
      expect(valPayload.data.valid).toBe(true);

      const sampleResp = await client.callTool({
        name: 'table.sample',
        arguments: { tableId: 'example_table_a', seed: 42, budget: 3 },
      });
      expect(sampleResp.isError).toBe(false);
      const sampleText = (sampleResp.content as Array<{ type: string; text: string }>)[0].text;
      const samplePayload = JSON.parse(sampleText) as {
        ok: boolean;
        data: { picks: Array<{ refId: string }>; totalCost: number };
      };
      expect(samplePayload.ok).toBe(true);
      expect(samplePayload.data.picks.length).toBeGreaterThan(0);
      expect(samplePayload.data.totalCost).toBeLessThanOrEqual(3);

      const errResp = await client.callTool({
        name: 'content.get',
        arguments: { id: 'missing_entry_id' },
      });
      expect(errResp.isError).toBe(true);
      const errText = (errResp.content as Array<{ type: string; text: string }>)[0].text;
      const errPayload = JSON.parse(errText) as { ok: boolean; error: { code: string } };
      expect(errPayload.ok).toBe(false);
      expect(errPayload.error.code).toBe('NOT_FOUND');
    } finally {
      await client.close();
    }
  });
});
