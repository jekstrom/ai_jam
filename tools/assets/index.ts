import type { ToolRegistry } from '../core/index.ts';
import { registerArtTools } from './artTools.ts';
import { registerAudioTools } from './audioTools.ts';

export function registerAssetTools(registry: ToolRegistry): void {
  registerArtTools(registry);
  registerAudioTools(registry);
}


export { registerArtTools } from './artTools.ts';
export { registerAudioTools, setFfmpegRunnerOverride } from './audioTools.ts';
export {
  discoverGeminiImageModels,
  ElevenLabsAudioProvider,
  GeminiImageProvider,
  setAssetFetchOverride,
  setAudioProviderOverride,
  setImageProviderOverride,
} from './providers.ts';
export * from './png.ts';
export * from './imageOps.ts';
export * from './manifestOps.ts';
