import { SpriteAtlasSchema, type SpriteAtlas } from '../assets/schemas.ts';
import { resolveAssetUrl } from '../assets/loader.ts';
import type { AudioMixer } from '../ui/audioWeb.ts';
import type { AccessibilityStore } from '../systems/accessibility.ts';
import type { RigPlayer, AudioCueSink } from './player.ts';
import { createCharacterPlayer, EquipmentRigPlayer, EQUIPMENT_MODES, type EquipmentMode } from './equipment.ts';
import {
  drawHybridCharacterTo2D,
  evaluateHybridPose,
  preloadHybridCharacterPoses,
  type HybridCharacterId,
  type HybridClipId,
} from './hybridPosePlayer.ts';
import {
  drawSpriteSheetCharacterTo2D,
  getSpriteSheetClipDuration,
  hasSpriteSheetClip,
  preloadSpriteSheetCharacter,
  type SpriteSheetClipId,
} from './spriteSheetPlayer.ts';
import { CanvasRigRenderer } from './canvasRigRenderer.ts';
import { measureCharacterBounds } from './framing.ts';
import type { CompiledClip } from './solver.ts';
import { RigAtlasBatch, RigStageRenderer, type CharacterRenderEntry, type RigRenderStats } from './rigRenderer.ts';
import { warriorSpineClips, warriorSpineDefinition, warriorSpineRig } from './warriorSpine.ts';

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.crossOrigin = 'anonymous';
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error(`Failed to load atlas image: ${url}`));
    image.src = url;
  });
}

export interface RigSpikeMountOptions {
  container: HTMLElement;
  character?: 'warrior' | 'sorceress';
  audio?: AudioMixer;
  connectAudio?: (player: RigPlayer, isActive: () => boolean) => Promise<boolean>;
  onCanvasReady?: (canvas: HTMLCanvasElement) => void;
  accessibility?: AccessibilityStore;
  isPaused?: () => boolean;
}

export interface RigSpikeHandle {
  dispose(): void;
  audioLoading: Promise<void>;
  isAudioConnected(): boolean;
  getPlayback(): { clipId: string | null; time: number; duration: number; paused: boolean; speed: number; equipment: EquipmentMode; flipX: boolean; repeat: boolean; reducedMotion: boolean };
  selectEquipment(mode: EquipmentMode): void;
  setPaused(paused: boolean): void;
  setSpeed(speed: number): void;
  seek(time: number): void;
  getBackend(): string;
  getStats(): RigRenderStats;
  selectClip(clipId: string, crossfadeSeconds?: number): boolean;
  selectSkin(skinName: string): boolean;
  triggerBlendDemo(): void;
}

async function loadAtlasFromPublic(atlasId: string): Promise<{ atlas: SpriteAtlas; image: HTMLImageElement }> {
  const base = import.meta.env.BASE_URL || './';
  let jsonUrl = resolveAssetUrl(
    atlasId === 'warrior_spine_atlas'
      ? 'assets/art/warrior_spine/warrior_spine_atlas.json'
      : `assets/art/${atlasId}.json`,
    base,
  );
  try {
    const response = await fetch(resolveAssetUrl('assets/manifest.json', base));
    if (response.ok) {
      const manifest = (await response.json()) as { assets?: Array<{ id: string; path: string }> };
      const entry = manifest.assets?.find((asset) => asset.id === atlasId);
      if (entry) jsonUrl = resolveAssetUrl(entry.path, base);
    }
  } catch { /* Direct atlas paths also support standalone review pages. */ }
  const response = await fetch(jsonUrl);
  if (!response.ok) throw new Error(`Failed to fetch atlas JSON ${jsonUrl}: ${response.status}`);
  const atlas = SpriteAtlasSchema.parse(await response.json());
  const baseDir = jsonUrl.slice(0, jsonUrl.lastIndexOf('/') + 1);
  const pngUrl = atlas.image.includes('/') ? resolveAssetUrl(atlas.image, base) : `${baseDir}${atlas.image}`;
  return { atlas, image: await loadImage(pngUrl) };
}

export async function mountRigSpikeScene(options: RigSpikeMountOptions): Promise<RigSpikeHandle> {
  const overlay = document.createElement('div');
  overlay.id = 'rig-spike-root';
  overlay.style.cssText = 'position:fixed;inset:0;z-index:1100;background:#16141d;display:flex;flex-direction:column;font-family:system-ui,sans-serif;color:#eee;';
  const viewport = document.createElement('div');
  viewport.style.cssText = 'flex:1;min-height:0;position:relative;overflow:hidden;';
  const canvas = document.createElement('canvas');
  canvas.id = 'rig-spike-canvas';
  canvas.style.cssText = 'width:100%;height:100%;display:block;';
  canvas.setAttribute('aria-label', 'Animated character preview');
  viewport.appendChild(canvas);

  const isSorceress = options.character === 'sorceress';
  const hybridCharId: HybridCharacterId = isSorceress ? 'sorceress' : 'warrior';
  // Warrior defaults to the new GodModeAI painted sprite sheets; Sorceress uses Hybrid.
  let useOverlay2D = true;
  let spriteClipOverride: SpriteSheetClipId | null = null;
  if (isSorceress) {
    preloadSpriteSheetCharacter('sorceress');
    preloadHybridCharacterPoses('sorceress');
  } else {
    preloadSpriteSheetCharacter('warrior');
  }
  const hybridCanvas = document.createElement('canvas');
  hybridCanvas.id = 'rig-spike-hybrid-canvas';
  hybridCanvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block;pointer-events:none;';
  hybridCanvas.hidden = !useOverlay2D;
  const hybridCtx = hybridCanvas.getContext('2d');
  viewport.appendChild(hybridCanvas);
  const hud = document.createElement('div');
  hud.id = 'rig-spike-hud';
  hud.style.cssText = 'position:relative;z-index:1101;flex:none;background:#100e18;border-top:1px solid #59445a;padding:12px 16px;font-size:12px;max-height:52dvh;overflow:auto;';
  overlay.append(viewport, hud);
  options.container.appendChild(overlay);
  options.onCanvasReady?.(canvas);

  const character = options.character === 'sorceress' ? await import('./sorceress.ts') : null;
  const rigDef = character?.sorceressDefinition ?? warriorSpineDefinition;
  const rig = character?.sorceressRig ?? warriorSpineRig;
  const clips: CompiledClip[] = character?.sorceressClips ?? warriorSpineClips;
  const player = createCharacterPlayer(rig, clips);
  const equipment = player instanceof EquipmentRigPlayer ? player : null;
  player.play('idle');
  let audioClosed = false;
  let audioReady = false;
  const audioLoading = (async () => {
    try {
      if (options.connectAudio) audioReady = await options.connectAudio(player, () => !audioClosed);
      else if (options.audio) {
        await options.audio.preloadSfxCatalog();
        if (!audioClosed) {
          player.setAudioSink(options.audio as unknown as AudioCueSink);
          audioReady = true;
        }
      }
    } catch (error) {
      if (!audioClosed) console.warn('[anim] Could not load animation sounds', error);
    }
  })();
  const { atlas, image } = await loadAtlasFromPublic(rigDef.atlasId ?? 'warrior_parts_atlas');
  const bounds = measureCharacterBounds(player, clips, new CanvasRigRenderer(rig, atlas, image));
  const stage = await RigStageRenderer.create({ canvas, width: viewport.clientWidth || 960, height: viewport.clientHeight || 540 });
  const batch = new RigAtlasBatch(atlas, image, 256);
  stage.scene.add(batch.mesh);
  const batches = [batch];
  const entry: CharacterRenderEntry = { rig, pose: player.pose, x: 0, y: 0, z: 0, scale: 1, flipX: false };
  let lastStats: RigRenderStats = { backend: stage.getBackend(), drawCalls: 0, partCount: 0, characterCount: 1 };
  let disposed = false;
  let paused = false;
  let speed = 1;
  let repeat = false;
  let lastEventLabel = 'none';
  let blendDemoActive = false;
  let blendDemoTimer = 0;
  let blendDemoIndex = 0;
  const blendDemoSequence = ['idle', 'walk', 'attack', 'hurt', 'pickup', 'idle'];
  const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  const reducedMotion = () => motionQuery.matches || (options.accessibility?.get().reducedMotion ?? false);
  const isPaused = () => paused || reducedMotion() || document.hidden || (options.isPaused?.() ?? false);
  const duration = () => {
    const cid = player.currentClipId ?? 'idle';
    if (useOverlay2D) {
      if (!isSorceress) {
        return getSpriteSheetClipDuration('warrior', (spriteClipOverride ?? cid) as SpriteSheetClipId);
      }
      if (hasSpriteSheetClip('sorceress', cid as SpriteSheetClipId)) {
        return getSpriteSheetClipDuration('sorceress', cid as SpriteSheetClipId);
      }
    }
    return player.getClip(cid)?.duration ?? 1;
  };

  const title = document.createElement('div');
  title.textContent = `Animation review — ${rigDef.id}`;
  title.style.cssText = 'font-weight:700;color:#e8dec4;margin-bottom:8px;';
  hud.appendChild(title);
  const row = (label: string) => {
    const element = document.createElement('div');
    element.setAttribute('role', 'group');
    element.setAttribute('aria-label', label);
    element.style.cssText = 'display:flex;align-items:center;flex-wrap:wrap;gap:6px;margin-bottom:8px;';
    hud.appendChild(element);
    return element;
  };
  const makeButton = (label: string, onClick: () => void) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.style.cssText = 'background:#2a2438;color:#f2ebff;border:1px solid #6c536c;border-radius:5px;min-height:36px;padding:6px 12px;font:inherit;cursor:pointer;';
    button.addEventListener('click', onClick);
    return button;
  };
  const clipButtons = new Map<string, HTMLButtonElement>();
  const selectClip = (id: string, fade = 0.06) => {
    blendDemoActive = false;
    lastEventLabel = 'none';
    if (id === 'attack_heavy' && !isSorceress) {
      spriteClipOverride = 'attack_heavy';
      const played = player.play('attack', reducedMotion() ? 0 : fade);
      if (played && reducedMotion()) player.seek(duration());
      return played;
    }
    spriteClipOverride = null;
    const played = player.play(id, reducedMotion() ? 0 : fade);
    if (played && reducedMotion() && !player.getClip(id)?.loop) player.seek(duration());
    return played;
  };
  const clipRow = row('Animations');
  for (const clip of clips) {
    const button = makeButton(clip.id, () => { selectClip(clip.id); });
    clipButtons.set(clip.id, button);
    clipRow.appendChild(button);
    if (!isSorceress && clip.id === 'attack') {
      const heavyBtn = makeButton('attack_heavy', () => { selectClip('attack_heavy'); });
      clipButtons.set('attack_heavy', heavyBtn);
      clipRow.appendChild(heavyBtn);
    }
  }
  const equipmentRow = row('Equipment');
  equipmentRow.hidden = !equipment;
  const equipmentButtons = new Map<EquipmentMode, HTMLButtonElement>();
  for (const mode of EQUIPMENT_MODES) {
    const button = makeButton(mode, () => { equipment?.setEquipment(mode); });
    equipmentButtons.set(mode, button);
    equipmentRow.appendChild(button);
  }
  const transport = row('Playback');
  const pauseButton = makeButton('Pause', () => { paused = !paused; });
  const restart = () => {
    const id = player.currentClipId ?? 'idle';
    selectClip(id, 0);
    equipment?.setEquipment(equipment.selectedEquipment);
  };
  const restartButton = makeButton('Restart action', restart);
  const flipButton = makeButton('Face left', () => { entry.flipX = !entry.flipX; });
  const speedLabel = document.createElement('label');
  speedLabel.textContent = 'Speed ';
  const speedSelect = document.createElement('select');
  speedSelect.setAttribute('aria-label', 'Playback speed');
  speedSelect.style.cssText = 'min-height:36px;color:#f2ebff;background:#2a2438;border:1px solid #6c536c;border-radius:5px;padding:4px;';
  for (const value of [0.25, 0.5, 1, 1.5, 2]) {
    const option = document.createElement('option');
    option.value = String(value);
    option.textContent = `${value}×`;
    option.selected = value === 1;
    speedSelect.appendChild(option);
  }
  speedSelect.addEventListener('change', () => { speed = Number(speedSelect.value); player.setSpeed(speed); });
  speedLabel.appendChild(speedSelect);
  const repeatLabel = document.createElement('label');
  repeatLabel.style.cssText = 'display:flex;align-items:center;gap:5px;min-height:36px;';
  const repeatInput = document.createElement('input');
  repeatInput.type = 'checkbox';
  repeatInput.addEventListener('change', () => { repeat = repeatInput.checked; });
  repeatLabel.append(repeatInput, 'Repeat actions');
  transport.append(pauseButton, restartButton, flipButton, speedLabel, repeatLabel);
  const timelineRow = row('Timeline');
  const scrubber = document.createElement('input');
  scrubber.type = 'range';
  scrubber.min = '0';
  scrubber.step = String(1 / 60);
  scrubber.setAttribute('aria-label', 'Animation time');
  scrubber.style.cssText = 'flex:1;min-width:160px;accent-color:#bd6b77;';
  const seek = (time: number) => {
    paused = true;
    blendDemoActive = false;
    // Keep the final loop frame inspectable rather than wrapping the thumb to zero.
    player.seek(Math.min(Math.max(0, time), duration() - (player.getClip(player.currentClipId ?? '')?.loop ? 1e-6 : 0)));
  };
  scrubber.addEventListener('input', () => { seek(Number(scrubber.value)); });
  const timeLabel = document.createElement('output');
  timeLabel.style.cssText = 'font-variant-numeric:tabular-nums;min-width:150px;';
  timelineRow.append(scrubber, timeLabel);
  const skinRow = row('Appearance and demo');
  for (const skinName of Object.keys(rigDef.skins)) {
    skinRow.appendChild(makeButton(`skin:${skinName}`, () => { player.setSkin(skinName); }));
  }
  const triggerBlendDemo = () => {
    blendDemoActive = true;
    blendDemoTimer = 0;
    blendDemoIndex = 0;
    paused = false;
    player.play('idle', 0.06);
  };
  skinRow.appendChild(makeButton('Blend Demo', triggerBlendDemo));
  const modeToggleBtn = makeButton(isSorceress ? 'Mode: Hybrid' : 'Mode: GodModeAI', () => {
    useOverlay2D = !useOverlay2D;
    if (useOverlay2D) {
      if (isSorceress) preloadHybridCharacterPoses('sorceress');
      else preloadSpriteSheetCharacter('warrior');
    }
    hybridCanvas.hidden = !useOverlay2D;
    modeToggleBtn.textContent = useOverlay2D
      ? (isSorceress ? 'Mode: Hybrid' : 'Mode: GodModeAI')
      : 'Mode: Spine 2D';
  });
  skinRow.appendChild(modeToggleBtn);
  const stats = document.createElement('div');
  stats.style.cssText = 'font-family:monospace;font-size:11px;color:#bfb6d6;line-height:1.5;';
  hud.appendChild(stats);

  const resize = () => {
    const width = Math.max(1, viewport.clientWidth);
    const height = Math.max(1, viewport.clientHeight);
    stage.resize(width, height);
    if (rig.id === 'warrior_spine') {
      entry.scale = Math.min(width / Math.max(1, bounds.maxX - bounds.minX), (height - 32) / 540) * 0.88;
      entry.y = -Math.min(208, height * 0.41);
    } else {
      entry.scale = Math.min(width / (bounds.maxX - bounds.minX), height / (bounds.maxY - bounds.minY)) * 0.86;
      entry.y = -(bounds.minY + bounds.maxY) * 0.5 * entry.scale;
    }
  };
  const observer = new ResizeObserver(resize);
  observer.observe(viewport);
  resize();
  let raf = 0;
  let lastTime = performance.now();
  const tick = (now: number) => {
    if (disposed) return;
    const dt = Math.min(0.05, Math.max(0, (now - lastTime) / 1000));
    lastTime = now;
    if (!isPaused()) {
      if (blendDemoActive) {
        blendDemoTimer += dt * speed;
        if (blendDemoTimer >= 1.25) {
          blendDemoTimer = 0;
          blendDemoIndex = (blendDemoIndex + 1) % blendDemoSequence.length;
          player.play(blendDemoSequence[blendDemoIndex], 0.06);
        }
      }
      const clip = player.getClip(player.currentClipId ?? '');
      if (repeat && clip && !clip.loop && player.time >= clip.duration) restart();
      player.update(dt, (event) => { lastEventLabel = `${event.name}${event.cueId ? ` (${event.cueId})` : ''}`; });
    }
    entry.x = -(bounds.minX + bounds.maxX) * 0.5 * entry.scale * (entry.flipX ? -1 : 1);
    batch.beginFrame();
    batch.pushCharacter(entry);
    lastStats = stage.render(batches, 1);
    if (hybridCanvas && hybridCtx && useOverlay2D) {
      const vw = Math.max(1, viewport.clientWidth);
      const vh = Math.max(1, viewport.clientHeight);
      if (hybridCanvas.width !== vw || hybridCanvas.height !== vh) {
        hybridCanvas.width = vw;
        hybridCanvas.height = vh;
      }
      hybridCtx.clearRect(0, 0, vw, vh);
      const grad = hybridCtx.createRadialGradient(vw * 0.5, vh * 0.44, 16, vw * 0.5, vh * 0.5, Math.max(vw, vh) * 0.65);
      grad.addColorStop(0, '#261e2a');
      grad.addColorStop(1, '#100d15');
      hybridCtx.fillStyle = grad;
      hybridCtx.fillRect(0, 0, vw, vh);
      const groundY = vh * 0.86;
      hybridCtx.strokeStyle = 'rgba(138, 108, 72, 0.55)';
      hybridCtx.lineWidth = 2;
      hybridCtx.beginPath();
      hybridCtx.moveTo(vw * 0.12, groundY);
      hybridCtx.lineTo(vw * 0.88, groundY);
      hybridCtx.stroke();
      const shadow = hybridCtx.createRadialGradient(vw * 0.5, groundY + 2, 4, vw * 0.5, groundY + 2, Math.min(vw, vh) * 0.16);
      shadow.addColorStop(0, 'rgba(0, 0, 0, 0.65)');
      shadow.addColorStop(1, 'rgba(0, 0, 0, 0)');
      hybridCtx.fillStyle = shadow;
      hybridCtx.beginPath();
      hybridCtx.ellipse(vw * 0.5, groundY + 2, Math.min(vw, vh) * 0.16, Math.min(vw, vh) * 0.032, 0, 0, Math.PI * 2);
      hybridCtx.fill();
      if (!isSorceress) {
        const clipId = (spriteClipOverride ?? player.currentClipId ?? 'idle') as SpriteSheetClipId;
        drawSpriteSheetCharacterTo2D(
          hybridCtx,
          'warrior',
          clipId,
          player.time,
          vw * 0.5,
          groundY,
          Math.min(vh * 0.62, vw * 0.44),
          entry.flipX,
          reducedMotion(),
        );
      } else {
        const rawClip = player.currentClipId ?? 'idle';
        let drewSheet = false;
        if (hasSpriteSheetClip('sorceress', rawClip as SpriteSheetClipId)) {
          drewSheet = drawSpriteSheetCharacterTo2D(
            hybridCtx,
            'sorceress',
            rawClip as SpriteSheetClipId,
            player.time,
            vw * 0.5,
            groundY,
            Math.min(vh * 0.62, vw * 0.44),
            entry.flipX,
            reducedMotion(),
          );
        }
        if (!drewSheet) {
          const clipId = rawClip as HybridClipId;
          const eqMode = equipment?.selectedEquipment ?? 'one-hand';
          const sample = evaluateHybridPose(clipId, player.time, eqMode, reducedMotion());
          drawHybridCharacterTo2D(hybridCtx, hybridCharId, sample, vw * 0.5, groundY, Math.min(vh * 0.72, vw * 0.56), entry.flipX);
        }
      }
    }
    const activeClipLabel = spriteClipOverride ?? player.currentClipId;
    for (const [id, button] of clipButtons) button.setAttribute('aria-pressed', String(activeClipLabel === id));
    for (const [mode, button] of equipmentButtons) button.setAttribute('aria-pressed', String(equipment?.selectedEquipment === mode));
    pauseButton.textContent = paused ? 'Play' : 'Pause';
    pauseButton.disabled = reducedMotion();
    flipButton.textContent = entry.flipX ? 'Face right' : 'Face left';
    scrubber.max = String(duration());
    scrubber.value = String(player.time);
    scrubber.setAttribute('aria-valuetext', `${player.time.toFixed(2)} seconds, frame ${Math.round(player.time * 60)}`);
    timeLabel.textContent = `${player.time.toFixed(2)} / ${duration().toFixed(2)} s · f${Math.round(player.time * 60)}`;
    stats.textContent = `${reducedMotion() ? 'Reduced motion · scrub to inspect | ' : ''}${isPaused() ? 'paused' : 'playing'} | clip=${player.currentClipId} blend=${player.blendWeight.toFixed(2)} | equipment=${equipment?.equipment ?? 'one-hand'} | ${stage.getBackend()} draws=${lastStats.drawCalls} parts=${lastStats.partCount} | lastEvent=${lastEventLabel}`;
    overlay.dataset.equipment = equipment?.equipment ?? 'one-hand';
    overlay.dataset.clip = player.currentClipId ?? '';
    overlay.dataset.motion = reducedMotion() ? 'reduced' : isPaused() ? 'paused' : 'playing';
    overlay.dataset.gripReached = String(equipment?.offhandGripReached ?? true);
    raf = requestAnimationFrame(tick);
  };
  tick(lastTime);

  const handle: RigSpikeHandle = {
    dispose() {
      if (disposed) return;
      disposed = true;
      audioClosed = true;
      player.setAudioSink(null);
      cancelAnimationFrame(raf);
      observer.disconnect();
      batch.dispose();
      stage.dispose();
      overlay.remove();
      delete (window as unknown as { __rigSpike?: RigSpikeHandle }).__rigSpike;
    },
    audioLoading,
    isAudioConnected: () => audioReady && !audioClosed,
    getBackend: () => stage.getBackend(),
    getStats: () => lastStats,
    getPlayback: () => ({ clipId: player.currentClipId, time: player.time, duration: duration(), paused: isPaused(), speed, equipment: equipment?.equipment ?? 'one-hand', flipX: entry.flipX, repeat, reducedMotion: reducedMotion() }),
    selectClip,
    selectEquipment: (mode) => { equipment?.setEquipment(mode); },
    setPaused: (value) => { paused = value; },
    setSpeed: (value) => { speed = Math.max(0.1, Math.min(4, Number.isFinite(value) ? value : 1)); player.setSpeed(speed); speedSelect.value = String(speed); },
    seek,
    selectSkin: (skinName) => player.setSkin(skinName),
    triggerBlendDemo,
  };
  (window as unknown as { __rigSpike?: RigSpikeHandle }).__rigSpike = handle;
  return handle;
}
