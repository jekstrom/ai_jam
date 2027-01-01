import { AssetLoader, resolveAssetUrl } from '../assets/loader.ts';
import { ClipSchema } from './clipSchema.ts';
import { RigSchema } from './rigSchema.ts';
import { compileClip, compileRig } from './solver.ts';
import rigJson from '../../content/rigs/sorceress.rig.json';
import idle from '../../content/anims/sorceress/idle.anim.json';
import walk from '../../content/anims/sorceress/walk.anim.json';
import attack from '../../content/anims/sorceress/attack.anim.json';
import hurt from '../../content/anims/sorceress/hurt.anim.json';
import die from '../../content/anims/sorceress/die.anim.json';
import pickup from '../../content/anims/sorceress/pickup.anim.json';

// Static imports preserve the authored rig and clips in release builds.
export const sorceressDefinition = RigSchema.parse(rigJson);
export const sorceressRig = compileRig(sorceressDefinition);
export const sorceressClips = [idle, walk, attack, hurt, die, pickup].map((raw) =>
  compileClip(ClipSchema.parse(raw), sorceressDefinition, sorceressRig),
);

async function loadCharacter() {
  const baseUrl = import.meta.env.BASE_URL || './';
  const assets = new AssetLoader({ baseUrl, manifestUrl: resolveAssetUrl('assets/manifest.json', baseUrl) });
  await assets.loadManifest();
  const { atlas, image } = await assets.loadAtlas(sorceressRig.atlasId ?? 'sorceress_parts_atlas');
  return { rig: sorceressRig, clips: sorceressClips, atlas, image };
}

let loaded: ReturnType<typeof loadCharacter> | undefined;

export function loadSorceress() {
  loaded ??= loadCharacter().catch((error: unknown) => {
    loaded = undefined;
    throw error;
  });
  return loaded;
}
