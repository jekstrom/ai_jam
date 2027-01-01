import { AssetLoader, resolveAssetUrl } from '../assets/loader.ts';
import { ClipSchema } from './clipSchema.ts';
import { RigSchema } from './rigSchema.ts';
import { compileClip, compileRig } from './solver.ts';
import rigJson from '../../content/rigs/warrior_spine.rig.json';
import idle from '../../content/anims/warrior_spine/idle.anim.json';
import walk from '../../content/anims/warrior_spine/walk.anim.json';
import attack from '../../content/anims/warrior_spine/attack.anim.json';
import hurt from '../../content/anims/warrior_spine/hurt.anim.json';
import die from '../../content/anims/warrior_spine/die.anim.json';
import pickup from '../../content/anims/warrior_spine/pickup.anim.json';

// Static imports preserve the authored mesh-skinned Spine-2D Warrior rig and clips in release builds.
export const warriorSpineDefinition = RigSchema.parse(rigJson);
export const warriorSpineRig = compileRig(warriorSpineDefinition);
export const warriorSpineClips = [idle, walk, attack, hurt, die, pickup].map((raw) =>
  compileClip(ClipSchema.parse(raw), warriorSpineDefinition, warriorSpineRig),
);

async function loadCharacter() {
  const baseUrl = import.meta.env.BASE_URL || './';
  const assets = new AssetLoader({ baseUrl, manifestUrl: resolveAssetUrl('assets/manifest.json', baseUrl) });
  await assets.loadManifest();
  const { atlas, image } = await assets.loadAtlas(warriorSpineRig.atlasId ?? 'warrior_spine_atlas');
  return { rig: warriorSpineRig, clips: warriorSpineClips, atlas, image };
}

let loaded: ReturnType<typeof loadCharacter> | undefined;

export function loadWarriorSpine() {
  loaded ??= loadCharacter().catch((error: unknown) => {
    loaded = undefined;
    throw error;
  });
  return loaded;
}
