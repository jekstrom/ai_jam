import { join, resolve } from 'node:path';
import { registerBuiltinTools } from './builtinTools.ts';
import { ToolRegistry } from './registry.ts';
import type { ToolContext, ToolDefinition } from './types.ts';
import { registerLevelTools } from '../level/levelTools.ts';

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

const registeredPacks: ToolRegistrar[] = [];

/**
 * Register an additional pack of tools (e.g. Phase B dev/runtime bridge tools)
 * so every CLI invocation and MCP server automatically exposes them.
 */
export function registerToolPack(registrar: ToolRegistrar): void {
  if (!registeredPacks.includes(registrar)) {
    registeredPacks.push(registrar);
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
  for (const pack of registeredPacks) {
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
