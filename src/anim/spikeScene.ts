/**
 * ?spike=rig debug scene: loads the warrior rig, six clips, and atlas,
 * renders via RigStageRenderer + RigAtlasBatch (1 draw call per atlas),
 * and provides clip picker, crossfade blend demo, and skin swap controls.
 */
import type { SpriteAtlas } from '../assets/schemas.ts';
import type { AudioMixer } from '../ui/audioWeb.ts';
import { ClipSchema } from './clipSchema.ts';
import { RigPlayer, type AudioCueSink } from './player.ts';
import { RigSchema } from './rigSchema.ts';
import { compileClip, compileRig, type CompiledClip } from './solver.ts';
import {
  RigAtlasBatch,
  RigStageRenderer,
  type CharacterRenderEntry,
  type RigRenderStats,
} from './rigRenderer.ts';

// Static JSON imports keep the ?spike=rig bundle self-contained in both dev and release builds.
import warriorRigJson from '../../content/rigs/warrior.rig.json';
import idleClipJson from '../../content/anims/warrior/idle.anim.json';
import walkClipJson from '../../content/anims/warrior/walk.anim.json';
import attackClipJson from '../../content/anims/warrior/attack.anim.json';
import hurtClipJson from '../../content/anims/warrior/hurt.anim.json';
import dieClipJson from '../../content/anims/warrior/die.anim.json';
import pickupClipJson from '../../content/anims/warrior/pickup.anim.json';

export interface RigSpikeMountOptions {
  container: HTMLElement;
  audio?: AudioMixer;
  connectAudio?: (player: RigPlayer, isActive: () => boolean) => Promise<boolean>;
  onCanvasReady?: (canvas: HTMLCanvasElement) => void;
}

export interface RigSpikeHandle {
  dispose(): void;
  audioLoading: Promise<void>;
  isAudioConnected(): boolean;
  getPlayback(): { clipId: string | null; time: number };
  getBackend(): string;
  getStats(): RigRenderStats;
  selectClip(clipId: string, crossfadeSeconds?: number): boolean;
  selectSkin(skinName: string): boolean;
  triggerBlendDemo(): void;
}

const CLIP_LIST = [
  idleClipJson,
  walkClipJson,
  attackClipJson,
  hurtClipJson,
  dieClipJson,
  pickupClipJson,
];

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Failed to load atlas image: ${url}`));
    img.src = url;
  });
}

async function loadAtlasFromPublic(atlasId: string): Promise<{ atlas: SpriteAtlas; image: HTMLImageElement }> {
  let jsonUrl = `./assets/art/${atlasId}.json`;
  try {
    const mResp = await fetch('./assets/manifest.json');
    if (mResp.ok) {
      const manifest = (await mResp.json()) as { assets?: Array<{ id: string; path: string }> };
      const entry = manifest.assets?.find((a) => a.id === atlasId);
      if (entry) {
        jsonUrl = entry.path.startsWith('./') || entry.path.startsWith('/') ? entry.path : `./${entry.path.replace(/^public\//, '')}`;
      }
    }
  } catch {
    // Fall back to direct path if manifest is unavailable.
  }
  const resp = await fetch(jsonUrl);
  if (!resp.ok) {
    throw new Error(`Failed to fetch atlas JSON ${jsonUrl}: ${resp.status}`);
  }
  const atlas = (await resp.json()) as SpriteAtlas;
  const baseDir = jsonUrl.slice(0, jsonUrl.lastIndexOf('/') + 1);
  const pngUrl =
    atlas.image.startsWith('./') || atlas.image.startsWith('/')
      ? atlas.image
      : atlas.image.includes('/')
        ? `./${atlas.image.replace(/^public\//, '')}`
        : `${baseDir}${atlas.image}`;
  const image = await loadImage(pngUrl);
  return { atlas, image };
}

export async function mountRigSpikeScene(options: RigSpikeMountOptions): Promise<RigSpikeHandle> {
  const overlay = document.createElement('div');
  overlay.id = 'rig-spike-root';
  overlay.style.cssText =
    'position:fixed;inset:0;z-index:40;background:#16141d;display:flex;flex-direction:column;font-family:system-ui,sans-serif;color:#eee;';

  const canvas = document.createElement('canvas');
  canvas.id = 'rig-spike-canvas';
  canvas.width = 960;
  canvas.height = 540;
  canvas.style.cssText = 'width:100%;height:100%;display:block;';
  overlay.appendChild(canvas);

  const hud = document.createElement('div');
  hud.id = 'rig-spike-hud';
  hud.style.cssText =
    'position:fixed;top:12px;left:12px;z-index:41;background:rgba(16,14,24,0.88);border:1px solid #3f3654;border-radius:8px;padding:10px 12px;font-size:12px;max-width:360px;';
  overlay.appendChild(hud);

  options.container.appendChild(overlay);
  options.onCanvasReady?.(canvas);

  const rigDef = RigSchema.parse(warriorRigJson);
  const compiledRig = compileRig(rigDef);
  const compiledClips: CompiledClip[] = CLIP_LIST.map((raw) =>
    compileClip(ClipSchema.parse(raw), rigDef, compiledRig),
  );

  const player = new RigPlayer(compiledRig, compiledClips);
  let audioClosed = false;
  let audioReady = false;
  const connectAudio = async (): Promise<void> => {
    try {
      let connected = false;
      if (options.connectAudio) {
        connected = await options.connectAudio(player, () => !audioClosed);
      } else if (options.audio) {
        await options.audio.preloadSfxCatalog();
        if (!audioClosed) {
          player.setAudioSink(options.audio as unknown as AudioCueSink);
          connected = true;
        }
      }
      if (!audioClosed) audioReady = connected;
    } catch (err) {
      if (!audioClosed) console.warn('[anim] Could not load animation sounds', err);
    }
  };
  const audioLoading = connectAudio();
  player.play('idle');

  const atlasId = rigDef.atlasId ?? 'warrior_parts_atlas';
  const { atlas, image } = await loadAtlasFromPublic(atlasId);

  const stage = await RigStageRenderer.create({
    canvas,
    width: window.innerWidth || 960,
    height: window.innerHeight || 540,
  });

  const batch = new RigAtlasBatch(atlas, image, 256);
  stage.scene.add(batch.mesh);
  const batches = [batch];

  // Build controls
  const titleEl = document.createElement('div');
  titleEl.style.cssText = 'font-weight:700;margin-bottom:6px;color:#e5d3ff;';
  titleEl.textContent = `Rig Spike — ${rigDef.id} (${stage.getBackend()})`;
  hud.appendChild(titleEl);

  const clipRow = document.createElement('div');
  clipRow.style.cssText = 'display:flex;flex-wrap:wrap;gap:4px;margin-bottom:6px;';
  hud.appendChild(clipRow);

  const skinRow = document.createElement('div');
  skinRow.style.cssText = 'display:flex;flex-wrap:wrap;gap:4px;margin-bottom:6px;';
  hud.appendChild(skinRow);

  const statsEl = document.createElement('div');
  statsEl.style.cssText = 'font-family:monospace;font-size:11px;color:#bfb6d6;line-height:1.4;';
  hud.appendChild(statsEl);

  let lastEventLabel = 'none';
  let blendDemoActive = false;
  let blendDemoTimer = 0;
  let blendDemoStage = 0;
  const blendDemoSequence = ['idle', 'walk', 'attack', 'hurt', 'pickup', 'idle'];

  const makeBtn = (label: string, onClick: () => void): HTMLButtonElement => {
    const b = document.createElement('button');
    b.textContent = label;
    b.style.cssText =
      'background:#2a2438;color:#f2ebff;border:1px solid #4d4169;border-radius:4px;padding:3px 7px;font-size:11px;cursor:pointer;';
    b.addEventListener('click', onClick);
    return b;
  };

  for (const clip of compiledClips) {
    clipRow.appendChild(
      makeBtn(clip.id, () => {
        blendDemoActive = false;
        player.play(clip.id, 0.18);
      }),
    );
  }
  clipRow.appendChild(
    makeBtn('Blend Demo', () => {
      blendDemoActive = true;
      blendDemoTimer = 0;
      blendDemoStage = 0;
      player.play(blendDemoSequence[0], 0.25);
    }),
  );

  for (const skinName of Object.keys(rigDef.skins)) {
    skinRow.appendChild(
      makeBtn(`skin:${skinName}`, () => {
        player.setSkin(skinName);
      }),
    );
  }

  // Scale character cleanly to fit viewport height.
  const entry: CharacterRenderEntry = {
    rig: compiledRig,
    pose: player.pose,
    x: 0,
    y: -12,
    z: 0,
    scale: 0.62,
    flipX: false,
  };

  let lastStats: RigRenderStats = {
    backend: stage.getBackend(),
    drawCalls: 0,
    partCount: 0,
    characterCount: 1,
  };

  const onResize = () => {
    stage.resize(window.innerWidth || 960, window.innerHeight || 540);
  };
  window.addEventListener('resize', onResize);

  let rafId = 0;
  let lastTs = performance.now();
  let disposed = false;

  const tick = (now: number) => {
    if (disposed) return;
    const dt = Math.min(0.05, Math.max(0, (now - lastTs) / 1000));
    lastTs = now;

    if (blendDemoActive) {
      blendDemoTimer += dt;
      if (blendDemoTimer >= 1.25) {
        blendDemoTimer = 0;
        blendDemoStage = (blendDemoStage + 1) % blendDemoSequence.length;
        player.play(blendDemoSequence[blendDemoStage], 0.25);
      }
    }

    player.update(dt, (ev) => {
      lastEventLabel = `${ev.name}${ev.cueId ? ` (${ev.cueId})` : ''}`;
    });

    batch.beginFrame();
    batch.pushCharacter(entry);
    lastStats = stage.render(batches, 1);

    statsEl.textContent =
      `clip=${player.currentClipId} t=${player.time.toFixed(2)}s blend=${player.blendWeight.toFixed(2)} ` +
      `skin=${player.skinName ?? 'default'} | draws=${lastStats.drawCalls} parts=${lastStats.partCount} | lastEvent=${lastEventLabel}`;

    rafId = requestAnimationFrame(tick);
  };

  // Render an immediate first frame so e2e tests never see a blank canvas on mount.
  batch.beginFrame();
  batch.pushCharacter(entry);
  lastStats = stage.render(batches, 1);
  rafId = requestAnimationFrame(tick);

  const handle: RigSpikeHandle = {
    dispose() {
      if (disposed) return;
      disposed = true;
      audioClosed = true;
      player.setAudioSink(null);
      cancelAnimationFrame(rafId);
      window.removeEventListener('resize', onResize);
      batch.dispose();
      stage.dispose();
      overlay.remove();
      delete (window as unknown as { __rigSpike?: RigSpikeHandle }).__rigSpike;
    },
    getBackend: () => stage.getBackend(),
    audioLoading,
    isAudioConnected: () => audioReady && !audioClosed,
    getPlayback: () => ({ clipId: player.currentClipId, time: player.time }),
    getStats: () => lastStats,
    selectClip: (id, fade = 0.15) => {
      blendDemoActive = false;
      return player.play(id, fade);
    },
    selectSkin: (skinName) => player.setSkin(skinName),
    triggerBlendDemo: () => {
      blendDemoActive = true;
      blendDemoTimer = 0;
      blendDemoStage = 0;
      player.play(blendDemoSequence[0], 0.25);
    },
  };

  (window as unknown as { __rigSpike?: RigSpikeHandle }).__rigSpike = handle;
  return handle;
}
