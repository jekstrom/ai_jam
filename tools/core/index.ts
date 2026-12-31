import { join, resolve } from 'node:path';
import { registerBuiltinTools } from './builtinTools.ts';
import { registerAssetTools } from '../assets/index.ts';
import { ToolRegistry } from './registry.ts';
// Tool packs (side-effect imports register themselves via registerToolPack).
import '../qa/tools.ts';
import '../contentops/tools.ts';
import '../contentops/drafts.ts';
import type { ToolContext, ToolDefinition } from './types.ts';
import { registerLevelTools } from '../level/levelTools.ts';
import { registerReleaseTools } from '../release/index.ts';

export { ToolRegistry, zodToJsonSchema } from './registry.ts';
export { defineTool, ToolExecutionError } from './types.ts';
export type {
  ToolContext,
  ToolDefinition,
  ToolFailureResult,
  ToolIdempotency,
  ToolResult,
  ToolSideEffect,
  ToolSuccessResult,
} from './types.ts';

export type ToolRegistrar = (registry: ToolRegistry) => void;

// Stored on globalThis so packs imported above (which import this module back) can
// register during the circular module evaluation without hitting a TDZ error.

/**
 * Register an additional pack of tools (e.g. Phase B dev/runtime bridge tools)
 * so every CLI invocation and MCP server automatically exposes them.
 */
function packList(): ToolRegistrar[] {
  const store = globalThis as unknown as Record<symbol, ToolRegistrar[] | undefined>;
  return (store[Symbol.for('ai-jam.toolPacks')] ??= []);
}

export function registerToolPack(registrar: ToolRegistrar): void {
  const packs = packList();
  if (!packs.includes(registrar)) {
    packs.push(registrar);
  }
}

export interface CreateRegistryOptions {
  extraTools?: ReadonlyArray<ToolDefinition<never, unknown>>;
  extraPacks?: ReadonlyArray<ToolRegistrar>;
}

export function createDefaultToolRegistry(options?: CreateRegistryOptions): ToolRegistry {
  const registry = new ToolRegistry();
  registerBuiltinTools(registry);
  registerLevelTools(registry);
  registerAssetTools(registry);
  registerReleaseTools(registry);
  for (const pack of packList()) {
    pack(registry);
  }
  if (options?.extraPacks) {
    for (const pack of options.extraPacks) {
      pack(registry);
    }
  }
  if (options?.extraTools) {
    registry.registerAll(options.extraTools);
  }
  return registry;
}

export function createDefaultToolContext(overrides?: Partial<ToolContext>): ToolContext {
  const repoRoot = resolve(overrides?.repoRoot ?? process.cwd());
  return {
    repoRoot,
    contentDir: resolve(overrides?.contentDir ?? join(repoRoot, 'content')),
    schemasDir: resolve(overrides?.schemasDir ?? join(repoRoot, 'schemas')),
  };
}
