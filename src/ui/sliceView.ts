/**
 * Minimal Diegetic Combat UI & Crypt Room View for PIP — the Sword.
 *
 * Layout principles:
 * - Majority of screen (~70%+) shows the painted stone crypt room with animated
 *   skeletal Host + Enemy rigs and wide-open floor space for piles of millions of dice.
 * - Top-Left: Host 4:5 portrait plaque + vertical crimson HP vial, paired with
 *   Pip (the Sword) portrait plaque + vertical cobalt Steel/Durability blade bar + Blade Heat.
 * - Top-Right: Diegetic bronze Gear icon button opening the Settings menu directly.
 * - In-Room (over Enemy): Enemy HP bar + painted fire-ring Telegraphed Attack emblem & warning.
 * - Bottom Actions Area: Attack Altar tray (left), Hand of Dice + Reroll Cup + primary action
 *   (center), and Defense/Parry Shield tray (right) supporting click, drag-and-drop, and keyboard.
 */
import type { SceneFlow } from '../systems/sceneFlow.ts';
import type { AccessibilityStore } from '../systems/accessibility.ts';
import type { SliceLoop, SliceSnapshot } from '../systems/sliceLoop.ts';
import { registerWoff2Fonts } from './uiKitHelpers.ts';
import { CombatStage } from './combatStage.ts';
import { FloorModeScene } from './floorModeScene.ts';
import { buildRoomClearedView } from './roomClearedView.ts';
import {
  fallbackPolyhedronSvgUrl,
  getDieIconSnapshot,
  preloadDieIconSnapshots,
} from '../dice/dieIconSnapshots.ts';
import {
  MAX_RUN_FLOORS,
  advanceToNextFloorProgress,
  alignmentLabel,
  checkJackpotSpill,
  computeHandSizeForProgress,
  createInitialFloorProgress,
  draftThreeRunes,
  enterFloorModeForProgress,
  evaluateRunEnding,
  flattenGhostPassives,
  getActForFloor,
  getGuardDisplay,
  getRoomOptionsForStep,
  grantFightXpToProgress,
  preferredBranchForHost,
  type BladeRuneDef,
  type BladeSocketId,
  type FloorMapOption,
  type FloorRunProgress,
} from '../systems/floorProgression.ts';
import {
  formatBigNum,
  toNumber,
} from '../game/core/bigNum.ts';
import {
  getTotalPoolCount,
  type AllHostClassId,
  type FightHostConfig,
  type FightState,
  type HostClassId,
  type ParryStyleId,
  type TrayBonusId,
  type TurnResolution,
} from '../game/core/index.ts';

export interface SliceViewDeps {
  root: HTMLElement;
  flow: SceneFlow;
  slice: SliceLoop;
  accessibility?: AccessibilityStore;
  isSettingsOpen: () => boolean;
  onOpenSettings: () => void;
  onPause: () => void;
  onReturnTitle: () => void;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

const PARRY_LABELS: Readonly<Record<ParryStyleId, string>> = {
  parry_brace: 'Brace: steel takes full absorbed damage',
  parry_slip: 'Slip: full parry halves steel loss (rounded down)',
  parry_deflect: 'Deflect: +2 parry total with at least one Parry die',
  parry_ward: 'Ward: steel loses 1 less (min 0)',
};

const TRAY_BONUS_LABELS: Readonly<Record<TrayBonusId, string>> = {
  tray_warrior_heavy_swing: 'Heavy Swing: +1 to each Attack die',
  tray_thief_quick_hands: 'Quick Hands: reroll up to 3 dice',
  tray_ranger_steady_guard: 'Steady Guard: +1 to each Parry die',
  tray_sorceress_spell_edge: 'Spell Edge: +2 flat Attack damage (before Heat)',
};

const CLASS_LABELS: Readonly<Record<AllHostClassId, string>> = {
  warrior: 'Warrior',
  thief: 'Thief',
  ranger: 'Ranger',
  sorceress: 'Sorceress',
};

function assetUrl(relPath: string): string {
  const base = import.meta.env.BASE_URL || './';
  const prefix = base.endsWith('/') ? base : `${base}/`;
  return `${prefix}${relPath}`;
}

function portraitForClass(classId: AllHostClassId): string {
  return assetUrl(`assets/ui/portrait_${classId}.png`);
}

function intentGlyphFor(fight: FightState): string {
  if (fight.enemy.target === 'steel') return assetUrl('assets/ui/intent_steel.png');
  if (fight.intent.warning || fight.intent.telegraph === 'crouch') {
    return assetUrl('assets/ui/intent_special.png');
  }
  return assetUrl('assets/ui/intent_host.png');
}

function boneDieArtFor(val: number): string {
  const clamped = Math.max(1, Math.min(6, Math.round(val)));
  return assetUrl(`assets/ui/bone_die_${clamped}.png`);
}

/**
 * Sets the appropriate polyhedral die icon on an <img> element:
 * - d6 uses the painted 6-face bone die art (showing faces 1..6)
 * - d4, d8, d10, d12, d20 render a crisp 3D snapshot of the matching textured GLB model
 */
function applyDieArt(img: HTMLImageElement, faces: number, rolledNum: number): void {
  const roundedFaces = Math.round(faces);
  if (roundedFaces === 6) {
    img.src = boneDieArtFor(rolledNum);
    return;
  }
  const cached = getDieIconSnapshot(roundedFaces, (url) => {
    if (img.isConnected) img.src = url;
  });
  img.src = cached ?? fallbackPolyhedronSvgUrl(roundedFaces);
}

function formatLastResolution(res: TurnResolution): string {
  const dmg = formatBigNum(res.attackDamage, 0);
  const heatUsed = Math.round(toNumber(res.heatUsed));
  const heatPart = heatUsed > 0 ? ` (Heat +${heatUsed * 10}%)` : '';
  if (res.enemyDied) {
    return `Turn ${res.turn}: Dealt ${dmg}${heatPart} — foe slain (+1 Memory Die).`;
  }
  const absorbed = formatBigNum(res.absorbed, 0);
  const overflow = formatBigNum(res.overflow, 0);
  const steelLost = formatBigNum(res.steelLost, 0);
  const bonus = res.fullParry ? ' · Full Parry (+1 Die)' : '';
  return `Turn ${res.turn}: Dealt ${dmg}${heatPart} · ${res.intent.name} ${formatBigNum(res.intent.amount, 0)} (Blocked ${absorbed}, Steel -${steelLost}, Host -${overflow})${bonus}`;
}

function createSvgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number>,
): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  return el;
}

/**
 * Renders a pixel-exact bronze or iron portrait plaque from `public/assets/ui/ui_atlas.png`
 * framing a 4:5 character or Pip portrait inside its window.
 */
function createPortraitPlaque(options: {
  kind: 'host' | 'pip';
  portraitUrl: string;
  alt: string;
}): HTMLElement {
  const wrap = document.createElement('div');
  wrap.className = `diegetic-plaque diegetic-plaque--${options.kind}`;

  // Atlas coords from public/assets/ui/ui_atlas.json & ui.parts.json:
  // plaque_host: x=450, y=4, w=230, h=339; window inset l=46, t=109, r=48, b=60 -> 136x170
  // plaque_pip:  x=684, y=4, w=231, h=339; window inset l=47, t=109, r=48, b=60 -> 136x170
  const isHost = options.kind === 'host';
  const fw = isHost ? 230 : 231;
  const fh = 339;
  const fx = isHost ? 450 : 684;
  const winX = isHost ? 46 : 47;
  const winY = 109;
  const winW = 136;
  const winH = 170;

  const img = document.createElement('img');
  img.className = 'diegetic-plaque-art';
  img.src = options.portraitUrl;
  img.alt = options.alt;
  img.style.left = `${(winX / fw) * 100}%`;
  img.style.top = `${(winY / fh) * 100}%`;
  img.style.width = `${(winW / fw) * 100}%`;
  img.style.height = `${(winH / fh) * 100}%`;

  const svg = createSvgEl('svg', {
    class: 'diegetic-plaque-frame',
    viewBox: `0 0 ${fw} ${fh}`,
    'aria-hidden': 'true',
  });
  const frameImg = createSvgEl('image', {
    href: assetUrl('assets/ui/ui_atlas.png'),
    x: -fx,
    y: -4,
    width: 1493,
    height: 478,
    preserveAspectRatio: 'none',
  });
  svg.appendChild(frameImg);

  wrap.append(img, svg);
  return wrap;
}

let gaugeUidCounter = 0;

/**
 * Renders the vertical painted blood-vial (Host HP) or hammered-iron blade bar (Pip Steel)
 * clipped pixel-accurately from `public/assets/ui/ui_atlas.png`.
 */
function createVerticalGauge(options: {
  kind: 'hp' | 'steel';
  current: number;
  max: number;
  prevRatio: number;
  valueText: string;
  label: string;
  testId: string;
}): HTMLElement {
  const ratio = Math.max(0, Math.min(1, options.max > 0 ? options.current / options.max : 0));
  const ghostRatio = Math.max(ratio, Math.min(1, options.prevRatio));

  const wrap = document.createElement('div');
  wrap.className = `diegetic-gauge diegetic-gauge--${options.kind}`;
  wrap.dataset.testid = options.testId;
  wrap.setAttribute('role', 'progressbar');
  wrap.setAttribute('aria-label', options.label);
  wrap.setAttribute('aria-valuemin', '0');
  wrap.setAttribute('aria-valuemax', String(Math.round(options.max)));
  wrap.setAttribute('aria-valuenow', String(Math.round(options.current)));

  // Exact atlas rects from ui_atlas.json & ui.parts.json:
  // HP:    back (4, 4, 111, 470), chamber (28, 107, 57, 261), fill (977, 4), ghost (1038, 4)
  // Steel: back (234, 4, 104, 470), chamber (40, 89, 25, 305), fill (919, 4), ghost (948, 4)
  const isHp = options.kind === 'hp';
  const gw = isHp ? 111 : 104;
  const gh = 470;
  const backX = isHp ? 4 : 234;
  const chamX = isHp ? 28 : 40;
  const chamY = isHp ? 107 : 89;
  const chamW = isHp ? 57 : 25;
  const chamH = isHp ? 261 : 305;
  const fillAtlasX = isHp ? 977 : 919;
  const ghostAtlasX = isHp ? 1038 : 948;

  gaugeUidCounter += 1;
  const fillClipId = `gauge-fill-clip-${gaugeUidCounter}`;
  const ghostClipId = `gauge-ghost-clip-${gaugeUidCounter}`;

  const svg = createSvgEl('svg', {
    class: 'diegetic-gauge-svg',
    viewBox: `0 0 ${gw} ${gh}`,
    'aria-hidden': 'true',
  });
  const defs = createSvgEl('defs', {});

  const fillH = Math.round(chamH * ratio);
  const fillClip = createSvgEl('clipPath', { id: fillClipId });
  fillClip.appendChild(createSvgEl('rect', {
    x: chamX,
    y: chamY + (chamH - fillH),
    width: chamW,
    height: fillH,
  }));

  const ghostH = Math.round(chamH * ghostRatio);
  const ghostClip = createSvgEl('clipPath', { id: ghostClipId });
  ghostClip.appendChild(createSvgEl('rect', {
    x: chamX,
    y: chamY + (chamH - ghostH),
    width: chamW,
    height: ghostH,
  }));

  defs.append(ghostClip, fillClip);
  svg.appendChild(defs);

  // Dark inner glass backing behind the liquid/steel column
  svg.appendChild(createSvgEl('rect', {
    x: chamX,
    y: chamY,
    width: chamW,
    height: chamH,
    fill: '#0c0a10',
  }));

  const atlasHref = assetUrl('assets/ui/ui_atlas.png');

  // Ghost bar (delayed damage feedback)
  if (ghostH > fillH) {
    const ghostG = createSvgEl('g', { 'clip-path': `url(#${ghostClipId})`, opacity: '0.78' });
    ghostG.appendChild(createSvgEl('image', {
      href: atlasHref,
      x: chamX - ghostAtlasX,
      y: chamY - 4,
      width: 1493,
      height: 478,
      preserveAspectRatio: 'none',
    }));
    svg.appendChild(ghostG);
  }

  // Live fill column
  if (fillH > 0) {
    const fillG = createSvgEl('g', { 'clip-path': `url(#${fillClipId})` });
    fillG.appendChild(createSvgEl('image', {
      href: atlasHref,
      x: chamX - fillAtlasX,
      y: chamY - 4,
      width: 1493,
      height: 478,
      preserveAspectRatio: 'none',
    }));
    svg.appendChild(fillG);
  }

  // Painted brass/iron frame overlay
  svg.appendChild(createSvgEl('image', {
    href: atlasHref,
    x: -backX,
    y: -4,
    width: 1493,
    height: 478,
    preserveAspectRatio: 'none',
  }));

  const readout = document.createElement('div');
  readout.className = 'diegetic-gauge-readout';
  readout.textContent = options.valueText;

  const capLabel = document.createElement('div');
  capLabel.className = 'diegetic-gauge-label';
  capLabel.textContent = options.label;

  wrap.append(svg, readout, capLabel);
  return wrap;
}

function createGearButton(onClick: () => void): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'diegetic-gear-btn';
  btn.dataset.testid = 'btn-settings-gear';
  btn.dataset.tooltip = 'Settings (Audio, Keybinds, Accessibility)';
  btn.setAttribute('aria-label', 'Settings');

  const svg = createSvgEl('svg', {
    viewBox: '0 0 24 24',
    width: 24,
    height: 24,
    'aria-hidden': 'true',
    class: 'diegetic-gear-icon',
  });
  svg.appendChild(createSvgEl('path', {
    fill: 'currentColor',
    d: 'M19.14 12.94c.04-.31.06-.63.06-.94s-.02-.63-.06-.94l2.03-1.58a.5.5 0 0 0 .12-.64l-1.92-3.32a.5.5 0 0 0-.6-.22l-2.39.96a7.03 7.03 0 0 0-1.63-.94l-.36-2.54a.49.49 0 0 0-.49-.42h-3.84a.49.49 0 0 0-.49.42l-.36 2.54c-.58.23-1.12.54-1.63.94l-2.39-.96a.5.5 0 0 0-.6.22L2.71 8.84a.5.5 0 0 0 .12.64l2.03 1.58c-.04.31-.06.63-.06.94s.02.63.06.94l-2.03 1.58a.5.5 0 0 0-.12.64l1.92 3.32c.13.22.39.31.6.22l2.39-.96c.51.4 1.05.72 1.63.94l.36 2.54c.05.24.25.42.49.42h3.84c.24 0 .44-.18.49-.42l.36-2.54c.58-.23 1.12-.54 1.63-.94l2.39.96c.22.09.47 0 .6-.22l1.92-3.32a.5.5 0 0 0-.12-.64l-2.03-1.58zM12 15.6A3.6 3.6 0 1 1 12 8.4a3.6 3.6 0 0 1 0 7.2z',
  }));
  btn.appendChild(svg);
  btn.addEventListener('click', onClick);
  return btn;
}

export class SliceView {
  private readonly deps: SliceViewDeps;
  private readonly layer: HTMLDivElement;
  private readonly stage: CombatStage;
  private readonly uiRoot: HTMLDivElement;
  private readonly selectedForReroll = new Set<number>();
  private unsubSlice: (() => void) | null = null;
  private unsubFlow: (() => void) | null = null;
  private unsubAcc: (() => void) | null = null;
  private lastTurnKey = '';
  private lastRenderedStateKey = '';
  private lastResolutionTurn = -1;
  private lastSeed = -1;
  private lastHpRatio = 1;
  private lastSteelRatio = 1;
  private visible = false;
  private castInProgress = false;
  private bagPeekOpen = false;
  private floorProgress: FloorRunProgress = createInitialFloorProgress();
  private floorModeScene: FloorModeScene | null = null;
  private pendingPostCastSnap: SliceSnapshot | null = null;
  private odometerAtkCurrent = 0;
  private odometerAtkTarget = 0;
  private odometerParryCurrent = 0;
  private odometerParryTarget = 0;
  private odometerRaf = 0;
  private atkOdometerEl: HTMLElement | null = null;
  private parryOdometerEl: HTMLElement | null = null;
  private enemyHpFillEl: HTMLElement | null = null;
  private enemyHpValEl: HTMLElement | null = null;

  constructor(deps: SliceViewDeps) {
    this.deps = deps;
    preloadDieIconSnapshots();

    registerWoff2Fonts([
      { family: 'Bebas Neue', file: 'BebasNeue-Regular.woff2', weight: '400' },
      { family: 'Barlow', file: 'Barlow-Medium.woff2', weight: '500' },
      { family: 'Barlow', file: 'Barlow-SemiBold.woff2', weight: '600' },
    ]);

    this.layer = document.createElement('div');
    this.layer.className = 'slice-layer';
    this.layer.dataset.testid = 'slice-layer';
    this.layer.hidden = true;

    this.stage = new CombatStage();
    this.uiRoot = document.createElement('div');
    this.uiRoot.className = 'slice-ui-overlay';

    this.layer.append(this.stage.root, this.uiRoot);
    deps.root.appendChild(this.layer);

    this.layer.addEventListener('keydown', this.onKeyDown);
    this.unsubSlice = deps.slice.subscribe((snap) => this.render(snap));
    this.unsubFlow = deps.flow.subscribe(() => this.syncVisibility());
    if (deps.accessibility) {
      this.stage.setReducedMotion(deps.accessibility.get().reducedMotion);
      this.unsubAcc = deps.accessibility.subscribe((s) => this.stage.setReducedMotion(s.reducedMotion));
    }
    this.syncVisibility();
  }

  get isVisible(): boolean {
    return this.visible;
  }

  getDiceArenaElement(): HTMLElement {
    return this.stage.diceArena;
  }

  syncVisibility(): void {
    const shouldShow = this.deps.flow.current === 'game' && !this.deps.isSettingsOpen();
    this.visible = shouldShow;
    this.layer.hidden = !shouldShow;
    document.body.classList.toggle('slice-active', shouldShow);
    if (shouldShow) {
      this.render(this.deps.slice.snapshot());
    } else {
      this.stage.setActive(false);
    }
  }

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    if (!this.visible) return;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      const buttons = Array.from(
        this.uiRoot.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'),
      ).filter((el) => el.offsetParent !== null);
      if (buttons.length === 0) return;
      const active = document.activeElement as HTMLButtonElement | null;
      const idx = active ? buttons.indexOf(active) : -1;
      const delta = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1;
      const next = idx < 0 ? 0 : (idx + delta + buttons.length) % buttons.length;
      e.preventDefault();
      buttons[next].focus();
    }
  };

  private startOdometerAnimation(): void {
    if (this.odometerRaf) return;
    const step = () => {
      this.odometerRaf = 0;
      let moving = false;
      if (this.odometerAtkCurrent < this.odometerAtkTarget) {
        const diff = this.odometerAtkTarget - this.odometerAtkCurrent;
        this.odometerAtkCurrent = Math.min(this.odometerAtkTarget, this.odometerAtkCurrent + Math.max(1, Math.ceil(diff * 0.14)));
        moving = true;
      }
      if (this.odometerParryCurrent < this.odometerParryTarget) {
        const diff = this.odometerParryTarget - this.odometerParryCurrent;
        this.odometerParryCurrent = Math.min(this.odometerParryTarget, this.odometerParryCurrent + Math.max(1, Math.ceil(diff * 0.14)));
        moving = true;
      }
      if (this.atkOdometerEl) {
        this.atkOdometerEl.textContent = `${this.odometerAtkCurrent} DMG`;
        this.atkOdometerEl.classList.toggle('diegetic-odometer--rolling', this.odometerAtkCurrent > 0);
      }
      if (this.parryOdometerEl) {
        this.parryOdometerEl.textContent = `${this.odometerParryCurrent} BLK`;
        this.parryOdometerEl.classList.toggle('diegetic-odometer--rolling', this.odometerParryCurrent > 0);
      }
      if (moving && this.visible) {
        this.odometerRaf = requestAnimationFrame(step);
      }
    };
    this.odometerRaf = requestAnimationFrame(step);
  }

  private async triggerCastTurn(): Promise<void> {
    if (this.castInProgress) return;
    const preSnap = this.deps.slice.snapshot();
    if (preSnap.sliceState !== 'fight' || !preSnap.fight) return;

    this.castInProgress = true;
    this.pendingPostCastSnap = null;
    this.odometerAtkCurrent = 0;
    this.odometerAtkTarget = 0;
    this.odometerParryCurrent = 0;
    this.odometerParryTarget = 0;

    // Lock UI immediately in casting state before resolving
    this.renderImmediate(preSnap);

    const useMonolith =
      this.floorProgress.monolithUnlocked &&
      !this.floorProgress.monolithUsedThisFight &&
      this.floorProgress.monolithArmed;
    if (useMonolith) {
      this.floorProgress.monolithUsedThisFight = true;
      this.floorProgress.monolithArmed = false;
    }

    const castResult = this.deps.slice.cast({ monolithDouble: useMonolith });
    const res = castResult.resolution;

    // Check Act 2 Jackpot Spill (Floor 5+, once per floor: 3+ starting dice in same sixth!)
    let jackpotSpillCount = 0;
    if (this.floorProgress.jackpotAvailableThisFloor) {
      const jp = checkJackpotSpill(castResult.triggers);
      if (jp.triggered) {
        this.floorProgress.jackpotAvailableThisFloor = false;
        const poolSize = preSnap.fight.dice.length;
        jackpotSpillCount = Math.min(48, Math.max(12, poolSize * 2));
        this.deps.slice.applyRunBonuses({ addStandardDice: jackpotSpillCount });
      }
    }
    this.lastResolutionTurn = res.turn;
    const atkDmg = toNumber(res.attackDamage);
    const overflow = toNumber(res.overflow);
    const absorbed = toNumber(res.absorbed);
    const steelLost = toNumber(res.steelLost);
    const heat = Math.round(toNumber(res.heatUsed));
    const enemyMaxHp = Math.max(1, toNumber(preSnap.fight.enemy.maxHp));
    const enemyAfterHp = toNumber(res.enemyHpAfter);

    await this.stage.playCastSequence({
      triggers: castResult.triggers,
      hostAttacked: atkDmg > 0,
      hostHurt: overflow > 0,
      hostDied: res.outcome === 'host_fell',
      enemyAttacked: !res.enemyDied,
      enemyHurt: atkDmg > 0,
      enemyDied: res.enemyDied,
      attackDamageLabel: atkDmg > 0 ? `-${formatBigNum(res.attackDamage, 0)}` : undefined,
      parryLabel: absorbed > 0 ? `PARRY ${formatBigNum(res.absorbed, 0)}` : undefined,
      hostDamageLabel: overflow > 0 ? `-${formatBigNum(res.overflow, 0)}` : undefined,
      steelDamageLabel: steelLost > 0 ? `-${formatBigNum(res.steelLost, 0)} STEEL` : undefined,
      bladeHeat: heat,
      monolithDetonation: useMonolith,
      jackpotSpillCount,
      onDieTrigger: (trig) => {
        this.odometerAtkTarget = trig.runningAttackTotal;
        this.odometerParryTarget = trig.runningParryTotal;
        this.startOdometerAnimation();
      },
      onPlayerStrikeImpact: () => {
        if (this.enemyHpFillEl && this.enemyHpValEl) {
          const pct = Math.max(0, Math.min(100, Math.round((enemyAfterHp / enemyMaxHp) * 100)));
          this.enemyHpFillEl.style.width = `${pct}%`;
          this.enemyHpValEl.textContent = `${formatBigNum(res.enemyHpAfter, 0)} / ${formatBigNum(preSnap.fight!.enemy.maxHp, 0)}`;
        }
      },
    });

    this.castInProgress = false;
    const finalSnap = this.pendingPostCastSnap ?? this.deps.slice.snapshot();
    this.pendingPostCastSnap = null;
    if (this.visible) {
      this.renderImmediate(finalSnap);
    }
  }

  private render(snap: SliceSnapshot): void {
    if (!this.visible) return;
    if (this.castInProgress) {
      this.pendingPostCastSnap = snap;
      return;
    }
    this.renderImmediate(snap);
  }

  private renderImmediate(snap: SliceSnapshot): void {
    if (!this.visible) return;

    const fight = snap.fight;
    const turnKey = fight ? `${snap.seed}:${fight.turn}:${fight.phase}:${fight.rerollUsed ? 1 : 0}` : `${snap.seed}:${snap.sliceState}`;
    if (turnKey !== this.lastTurnKey) {
      this.selectedForReroll.clear();
      this.lastTurnKey = turnKey;
    }

    const activeTestId = (document.activeElement as HTMLElement | null)?.dataset.testid ?? null;
    const stateKey = `${snap.sliceState}:${fight?.phase ?? 'none'}`;
    const stateChanged = stateKey !== this.lastRenderedStateKey;
    this.lastRenderedStateKey = stateKey;

    // Sync live crypt room characters & turn combat beats (skip during orchestrated Cast sequence)
    if (!this.castInProgress) {
      this.syncStage(snap);
    }

    this.floorModeScene?.dispose();
    this.floorModeScene = null;
    this.stage.setHideActorsForFloorMode(snap.sliceState === 'host_fell');
    this.uiRoot.replaceChildren();
    this.layer.dataset.sliceState = snap.sliceState;

    switch (snap.sliceState) {
      case 'host_pick':
        this.lastHpRatio = 1;
        this.lastSteelRatio = 1;
        this.floorProgress = createInitialFloorProgress();
        this.renderHostPick(snap);
        break;
      case 'fight':
        this.floorProgress.activeOverlay = 'none';
        if (fight) this.renderFight(snap, fight);
        break;
      case 'win':
        this.handleWinOverlay(snap);
        break;
      case 'shatter':
        this.renderOutcome(snap, 'shatter');
        break;
      case 'host_fell':
        this.handleHostFellOverlay(snap);
        break;
    }

    if (stateChanged) {
      const autoFocusTarget =
        this.uiRoot.querySelector<HTMLElement>('[data-autofocus="true"]:not(:disabled)') ??
        this.uiRoot.querySelector<HTMLElement>('button:not(:disabled)');
      autoFocusTarget?.focus();
    } else if (activeTestId) {
      const same = this.uiRoot.querySelector<HTMLElement>(`[data-testid="${activeTestId}"]:not(:disabled)`);
      if (same) same.focus();
    }
  }

  private syncStage(snap: SliceSnapshot): void {
    const showStage = snap.sliceState === 'fight' || snap.sliceState === 'win' || snap.sliceState === 'shatter' || snap.sliceState === 'host_fell';
    this.stage.root.classList.toggle('crypt-room-stage--dim', snap.sliceState !== 'fight');

    if (snap.fight) {
      const seedReset = snap.seed !== this.lastSeed || snap.fight.turn === 1 && snap.lastResolution === null && this.lastResolutionTurn > 0;
      if (seedReset) {
        this.lastSeed = snap.seed;
        this.lastResolutionTurn = -1;
      }
      this.stage.setCombatants(snap.fight.host.classId, {
        enemyId: snap.fight.enemy.id,
        resetFloorDice: seedReset,
        playPickup: seedReset && snap.sliceState === 'fight',
      });

      // Scatter dice onto the stone floor when the player rolls!
      if (snap.fight.phase === 'player_turn' && snap.lastResolution === null && snap.fight.turn === 1 && this.lastResolutionTurn === -1) {
        const faces = snap.fight.dice.map((d) => (d.rolledValue ? toNumber(d.rolledValue) : 6));
        this.stage.scatterFloorDice(faces, 'bone');
        this.lastResolutionTurn = 0;
      }

      if (snap.lastResolution && snap.lastResolution.turn !== this.lastResolutionTurn) {
        const res = snap.lastResolution;
        this.lastResolutionTurn = res.turn;
        const atkDmg = toNumber(res.attackDamage);
        const overflow = toNumber(res.overflow);
        const absorbed = toNumber(res.absorbed);
        const heat = Math.round(toNumber(res.heatUsed));
        const faces = snap.fight.dice.map((d) => (d.rolledValue ? toNumber(d.rolledValue) : 6));

        this.stage.playTurnBeat({
          hostAttacked: atkDmg > 0,
          hostHurt: overflow > 0,
          hostDied: snap.sliceState === 'host_fell',
          enemyAttacked: !res.enemyDied,
          enemyHurt: atkDmg > 0,
          enemyDied: res.enemyDied,
          attackDamageLabel: atkDmg > 0 ? `-${formatBigNum(res.attackDamage, 0)}` : undefined,
          parryLabel: absorbed > 0 ? `PARRY ${formatBigNum(res.absorbed, 0)}` : undefined,
          rolledFaces: faces,
          bladeHeat: heat,
        });
      }
    } else {
      this.stage.setCombatants('warrior', { resetFloorDice: true });
    }

    this.stage.setActive(this.visible && (showStage || snap.sliceState === 'host_pick'));
  }

  private renderHostPick(snap: SliceSnapshot): void {
    const shell = document.createElement('div');
    shell.className = 'diegetic-screen diegetic-host-pick';
    shell.dataset.testid = 'slice-host-pick';

    const topRight = document.createElement('div');
    topRight.className = 'hud-corner-tr';
    const seedBadge = document.createElement('span');
    seedBadge.className = 'diegetic-seed-pill';
    seedBadge.dataset.testid = 'slice-seed';
    seedBadge.textContent = `Seed ${snap.seed}`;
    const gearBtn = createGearButton(() => this.deps.onOpenSettings());
    topRight.append(seedBadge, gearBtn);

    const header = document.createElement('header');
    header.className = 'diegetic-pick-header';
    const title = document.createElement('h1');
    title.className = 'diegetic-title';
    title.textContent = 'PIP — CHOOSE YOUR HOST';
    const sub = document.createElement('p');
    sub.className = 'diegetic-subtitle';
    sub.textContent = 'Pip waits on the crypt stone. Pick who lifts the blade against the Grave Goblin.';
    header.append(title, sub);

    const grid = document.createElement('div');
    grid.className = 'diegetic-host-grid';
    snap.hosts.forEach((host, idx) => {
      grid.appendChild(this.renderHostCard(host, idx === 0));
    });

    shell.append(topRight, header, grid);
    this.uiRoot.appendChild(shell);
  }

  private renderHostCard(host: FightHostConfig, isFirst: boolean): HTMLElement {
    const card = document.createElement('article');
    card.className = `diegetic-host-card diegetic-host-card--${host.classId}`;
    card.dataset.testid = `host-card-${host.classId}`;

    const top = document.createElement('div');
    top.className = 'diegetic-host-card-top';

    const plaque = createPortraitPlaque({
      kind: 'host',
      portraitUrl: portraitForClass(host.classId),
      alt: host.name,
    });

    const idBlock = document.createElement('div');
    idBlock.className = 'diegetic-host-id';
    const nameEl = document.createElement('h2');
    nameEl.className = 'diegetic-host-name';
    nameEl.textContent = host.name;
    const clsEl = document.createElement('div');
    clsEl.className = 'diegetic-host-class';
    clsEl.textContent = CLASS_LABELS[host.classId];

    const stats = document.createElement('div');
    stats.className = 'diegetic-stat-pills';
    stats.innerHTML =
      `<span class="diegetic-stat diegetic-stat--hp">HP ${formatBigNum(host.maxHp, 0)}</span>` +
      `<span class="diegetic-stat">EGO ${host.ego}</span>` +
      `<span class="diegetic-stat">DRIVE ${host.mapDrive}</span>`;

    idBlock.append(nameEl, clsEl, stats);
    top.append(plaque, idBlock);

    const details = document.createElement('ul');
    details.className = 'diegetic-host-details';
    const parryLi = document.createElement('li');
    parryLi.textContent = PARRY_LABELS[host.parryStyle];
    const trayLi = document.createElement('li');
    trayLi.textContent = TRAY_BONUS_LABELS[host.trayBonus];
    details.append(parryLi, trayLi);

    const pickBtn = this.makeButton(`Wield Pip (${CLASS_LABELS[host.classId]})`, `btn-pick-${host.classId}`, () => {
      const fixedClass: HostClassId = host.classId === 'ranger' ? 'warrior' : host.classId;
      this.deps.slice.pickHost(fixedClass);
    }, 'primary');
    if (isFirst) pickBtn.dataset.autofocus = 'true';

    card.append(top, details, pickBtn);
    return card;
  }

  private renderFight(snap: SliceSnapshot, fight: FightState): void {
    const shell = document.createElement('div');
    shell.className = 'diegetic-fight';
    shell.dataset.testid = 'slice-fight';

    const preview = this.deps.slice.previewResolution();
    const hostHpNum = toNumber(fight.hostHp);
    const hostMaxNum = Math.max(1, toNumber(fight.hostMaxHp));
    const steelNum = toNumber(fight.steel);
    const maxSteelNum = Math.max(1, toNumber(fight.maxSteel));
    const enemyHpNum = toNumber(fight.enemyHp);
    const enemyMaxNum = Math.max(1, toNumber(fight.enemy.maxHp));
    const heatNum = Math.round(toNumber(fight.bladeHeat));
    const poolCount = formatBigNum(getTotalPoolCount(fight), 0);
    const pendingDice = Math.round(toNumber(fight.pendingNewDice));

    const prevHpRatio = this.lastHpRatio;
    const prevSteelRatio = this.lastSteelRatio;
    this.lastHpRatio = hostHpNum / hostMaxNum;
    this.lastSteelRatio = steelNum / maxSteelNum;

    // =========================================================================
    // 1. TOP-LEFT CORNER: Host Portrait + Red HP Vial & Pip Sword + Blue Steel Vial
    // =========================================================================
    const topLeft = document.createElement('aside');
    topLeft.className = 'hud-corner-tl';
    topLeft.dataset.testid = 'hud-top-left';

    // Host unit
    const hostUnit = document.createElement('section');
    hostUnit.className = 'diegetic-unit diegetic-unit--host';
    hostUnit.dataset.testid = 'hud-host';

    const hostRow = document.createElement('div');
    hostRow.className = 'diegetic-unit-row';
    const hostPlaque = createPortraitPlaque({
      kind: 'host',
      portraitUrl: portraitForClass(fight.host.classId),
      alt: fight.host.name,
    });
    const hostGauge = createVerticalGauge({
      kind: 'hp',
      current: hostHpNum,
      max: hostMaxNum,
      prevRatio: prevHpRatio,
      valueText: `${formatBigNum(fight.hostHp, 0)} / ${formatBigNum(fight.hostMaxHp, 0)}`,
      label: 'HP',
      testId: 'hud-host-hp',
    });
    hostRow.append(hostPlaque, hostGauge);

    const hostCaption = document.createElement('div');
    hostCaption.className = 'diegetic-unit-caption';
    hostCaption.textContent = `${fight.host.name} · Lv.${this.floorProgress.hostLevel}`;
    const hostSub = document.createElement('div');
    hostSub.className = 'diegetic-unit-sub';
    hostSub.textContent = `${CLASS_LABELS[fight.host.classId]} · XP ${this.floorProgress.hostXp}/${this.floorProgress.hostXpToNext}`;
    hostUnit.append(hostRow, hostCaption, hostSub);

    // Pip (You — the Sword) unit
    const pipUnit = document.createElement('section');
    pipUnit.className = 'diegetic-unit diegetic-unit--pip';
    pipUnit.dataset.testid = 'hud-pip';

    const pipRow = document.createElement('div');
    pipRow.className = 'diegetic-unit-row';
    const pipPlaque = createPortraitPlaque({
      kind: 'pip',
      portraitUrl: assetUrl('assets/ui/pip_portrait.png'),
      alt: 'Pip the Sword',
    });
    const steelGauge = createVerticalGauge({
      kind: 'steel',
      current: steelNum,
      max: maxSteelNum,
      prevRatio: prevSteelRatio,
      valueText: `${formatBigNum(fight.steel, 0)} / ${formatBigNum(fight.maxSteel, 0)}`,
      label: 'STEEL',
      testId: 'hud-steel',
    });
    pipRow.append(pipPlaque, steelGauge);

    const pipCaption = document.createElement('div');
    pipCaption.className = 'diegetic-unit-caption';
    pipCaption.textContent = 'PIP';

    const heatBadge = document.createElement('div');
    heatBadge.className = `diegetic-heat-pill${heatNum > 0 ? ' diegetic-heat-pill--hot' : ''}`;
    heatBadge.dataset.testid = 'hud-blade-heat';
    heatBadge.textContent = heatNum > 0 ? `Blade Heat: ${heatNum} (+${heatNum * 10}%)` : 'Blade Heat: 0';

    const poolNote = document.createElement('div');
    poolNote.className = 'diegetic-unit-sub';
    poolNote.dataset.testid = 'hud-dice-pool';
    const actInfo = getActForFloor(this.floorProgress.floor);
    const guardInfo = getGuardDisplay(this.floorProgress.guardId);
    const notchTag = this.floorProgress.deathNotches > 0 ? ` · ${this.floorProgress.deathNotches}N` : '';
    const guardTag = this.floorProgress.guardId !== 'guard_plain' ? ` · ${guardInfo.title}` : '';
    poolNote.textContent = `A${actInfo.act} F${this.floorProgress.floor}·R${this.floorProgress.currentRoomIndex}/5 · WP ${this.floorProgress.willpower}/${this.floorProgress.maxWillpower} · Susp ${this.floorProgress.suspicion}/${this.floorProgress.maxSuspicion}${notchTag}${guardTag}`;

    // Compact 4-Socket Blade Strip (Pommel -> Crossguard -> Edge -> Tip) + Ghost Traits
    const socketStrip = document.createElement('div');
    socketStrip.className = 'diegetic-socket-strip';
    socketStrip.dataset.testid = 'hud-blade-sockets';
    const socketOrder: readonly [BladeSocketId, string][] = [
      ['pommel', 'P'],
      ['crossguard', 'C'],
      ['edge', 'E'],
      ['tip', 'T'],
    ];
    for (const [sid, code] of socketOrder) {
      const rune = this.floorProgress.sockets[sid];
      const pill = document.createElement('span');
      pill.className = `diegetic-socket-pill${rune ? ' diegetic-socket-pill--filled' : ''}`;
      pill.textContent = rune ? `${code}:${rune.icon}` : `${code}:·`;
      pill.title = rune ? `${sid.toUpperCase()}: ${rune.name} — ${rune.summary}` : `${sid.toUpperCase()} socket (empty)`;
      socketStrip.appendChild(pill);
    }
    if (this.floorProgress.ghostTraits.length > 0) {
      const ghostPill = document.createElement('span');
      ghostPill.className = 'diegetic-socket-pill diegetic-socket-pill--ghost';
      ghostPill.textContent = `ECHO×${this.floorProgress.ghostTraits.length}`;
      ghostPill.title = this.floorProgress.ghostTraits
        .map((g) => `${g.name} (${g.tier} ×${g.stacks} from ${g.sourceHostName})`)
        .join('\n');
      socketStrip.appendChild(ghostPill);
    }

    pipUnit.append(pipRow, pipCaption, heatBadge, poolNote, socketStrip);
    topLeft.append(hostUnit, pipUnit);

    // =========================================================================
    // 2. TOP-RIGHT CORNER: Minimal Bronze Gear Icon for Settings Menu
    // =========================================================================
    const topRight = document.createElement('div');
    topRight.className = 'hud-corner-tr';
    topRight.dataset.testid = 'hud-top-right';
    const gearBtn = createGearButton(() => this.deps.onOpenSettings());
    topRight.appendChild(gearBtn);

    // =========================================================================
    // 3. IN-ROOM ENEMY TELEGRAPH (Floating right above the Grave Goblin)
    // =========================================================================
    const enemyAnchor = document.createElement('section');
    enemyAnchor.className = 'diegetic-enemy-anchor';
    enemyAnchor.dataset.testid = 'hud-enemy';

    const enemyTitle = document.createElement('div');
    enemyTitle.className = 'diegetic-enemy-name';
    enemyTitle.textContent = `${fight.enemy.name} · T${fight.turn}`;

    const enemyBar = document.createElement('div');
    enemyBar.className = 'diegetic-enemy-hp';
    enemyBar.dataset.testid = 'hud-enemy-hp';
    const enemyFill = document.createElement('div');
    enemyFill.className = 'diegetic-enemy-hp-fill';
    enemyFill.style.width = `${Math.max(0, Math.min(100, Math.round((enemyHpNum / enemyMaxNum) * 100)))}%`;
    const enemyVal = document.createElement('span');
    enemyVal.className = 'diegetic-enemy-hp-val';
    enemyVal.textContent = `${formatBigNum(fight.enemyHp, 0)} / ${formatBigNum(fight.enemy.maxHp, 0)}`;
    this.enemyHpFillEl = enemyFill;
    this.enemyHpValEl = enemyVal;
    enemyBar.append(enemyFill, enemyVal);

    const intentBox = document.createElement('div');
    intentBox.className = 'diegetic-intent-badge';
    intentBox.dataset.testid = 'hud-enemy-intent';

    const intentImg = document.createElement('img');
    intentImg.className = 'diegetic-intent-glyph';
    intentImg.src = intentGlyphFor(fight);
    intentImg.alt = `${fight.intent.name} telegraph`;

    const intentMult = fight.intent.effect?.multiHit;
    const intentAmtText =
      intentMult && intentMult > 1
        ? `${formatBigNum(fight.intent.amount, 0)}×${intentMult}`
        : formatBigNum(fight.intent.amount, 0);

    const intentAmt = document.createElement('span');
    intentAmt.className = 'diegetic-intent-amount';
    intentAmt.textContent = intentAmtText;

    const intentText = document.createElement('div');
    intentText.className = 'diegetic-intent-label';
    intentText.textContent = `${fight.intent.name} ${intentAmtText}`;

    const intentTarget = document.createElement('div');
    intentTarget.className = 'diegetic-intent-target';
    const effTags: string[] = [];
    if (fight.enemy.target === 'steel' || fight.intent.effect?.acidSteel) {
      effTags.push(
        fight.intent.effect?.acidSteel
          ? `ACID -${fight.intent.effect.acidSteel} STEEL`
          : 'HITS PIP STEEL',
      );
    } else {
      effTags.push('TARGETS HOST');
    }
    if (fight.intent.effect?.bleed) effTags.push(`BLEED +${fight.intent.effect.bleed}`);
    if (fight.intent.effect?.fortifyArmor) effTags.push(`SHIELD +${fight.intent.effect.fortifyArmor}`);
    if (fight.intent.effect?.siphonHeal) effTags.push(`SIPHON +${fight.intent.effect.siphonHeal}`);
    if (fight.intent.effect?.rustFace) effTags.push(`RUST -${fight.intent.effect.rustFace} FACE`);
    intentTarget.textContent = effTags.join(' · ');

    const glyphWrap = document.createElement('div');
    glyphWrap.className = 'diegetic-intent-glyph-wrap';
    glyphWrap.append(intentImg, intentAmt);

    intentBox.append(glyphWrap, intentText, intentTarget);
    enemyAnchor.append(enemyTitle, enemyBar);

    // Active Enemy Passives & Defensive Status Badges (Armor, Glass Barrier, Shield, Thorns, Regen)
    const statusRow = document.createElement('div');
    statusRow.className = 'diegetic-enemy-effects';
    const addStatusPill = (label: string, variant: string, tip: string) => {
      const p = document.createElement('span');
      p.className = `diegetic-effect-pill diegetic-effect-pill--${variant}`;
      p.textContent = label;
      p.title = tip;
      statusRow.appendChild(p);
    };
    const shieldNum = fight.enemyShield ? Math.round(toNumber(fight.enemyShield)) : 0;
    if (shieldNum > 0) {
      addStatusPill(`SHIELD ${shieldNum}`, 'shield', `Absorbs ${shieldNum} incoming Attack damage.`);
    }
    const glassHits = fight.enemyGlassHits ?? 0;
    if (glassHits > 0) {
      addStatusPill(`BARRIER ${glassHits}`, 'glass', `Hit-count barrier: strike ${glassHits} more times with Attack dice to shatter.`);
    }
    if (fight.enemy.effects?.flatArmor) {
      addStatusPill(`ARMOR -${fight.enemy.effects.flatArmor}/DIE`, 'armor', `Reduces each individual Attack die by ${fight.enemy.effects.flatArmor}. Heavy dice punch through.`);
    }
    if (fight.enemy.effects?.thorns) {
      addStatusPill(`THORNS ${fight.enemy.effects.thorns}`, 'thorns', `Deals ${fight.enemy.effects.thorns} damage to your Host whenever you attack.`);
    }
    if (fight.enemy.effects?.regenPerTurn) {
      addStatusPill(`REGEN +${fight.enemy.effects.regenPerTurn}`, 'regen', `Heals +${fight.enemy.effects.regenPerTurn} HP at the end of its turn.`);
    }
    if ((fight.hostBleed ?? 0) > 0) {
      addStatusPill(`HOST BLEED ${fight.hostBleed}`, 'bleed', `Host takes ${fight.hostBleed} bleed damage each enemy turn (decays by 1).`);
    }
    if (statusRow.childElementCount > 0) {
      enemyAnchor.appendChild(statusRow);
    }

    enemyAnchor.appendChild(intentBox);

    if (fight.intent.warning) {
      const warn = document.createElement('div');
      warn.className = 'diegetic-warning-pill';
      warn.dataset.testid = 'hud-enemy-warning';
      warn.textContent = fight.intent.warning;
      enemyAnchor.appendChild(warn);
    }

    // =========================================================================
    // 4. BOTTOM ACTIONS AREA: Attack Altar | Hand of Dice + Actions | Defense Shield
    // =========================================================================
    const dock = document.createElement('footer');
    dock.className = 'diegetic-actions-dock';
    dock.dataset.testid = 'actions-dock';

    // Compact 1-line combat beat ticker gently above the center dock (pointer-events none).
    const logTicker = document.createElement('div');
    logTicker.className = 'diegetic-log-ticker';
    logTicker.dataset.testid = 'fight-log';
    logTicker.setAttribute('role', 'status');
    if (this.castInProgress) {
      logTicker.textContent = `Turn ${fight.turn} · Casting dice left-to-right…`;
    } else if (snap.lastResolution) {
      logTicker.textContent = formatLastResolution(snap.lastResolution);
    } else if (fight.phase === 'awaiting_roll') {
      logTicker.textContent = `Turn ${fight.turn} · Drag dice from your Hand to Attack (left) or Parry (right), then Cast`;
    } else {
      logTicker.textContent = `Drag dice between Hand, Attack & Parry · ${TRAY_BONUS_LABELS[fight.host.trayBonus]}`;
    }

    const dockGrid = document.createElement('div');
    dockGrid.className = 'diegetic-dock-grid';

    const attackTray = this.renderTray('attack', fight, preview);
    const handCenter = this.renderHandAndControls(fight, poolCount, pendingDice);
    const parryTray = this.renderTray('parry', fight, preview);

    dockGrid.append(attackTray, handCenter, parryTray);
    dock.append(logTicker, dockGrid);

    shell.append(topLeft, topRight, enemyAnchor, dock);
    this.uiRoot.appendChild(shell);
  }

  private renderHandAndControls(
    fight: FightState,
    poolCount: string,
    pendingDice: number,
  ): HTMLElement {
    const center = document.createElement('section');
    center.className = 'diegetic-hand-hub';
    center.dataset.testid = 'dice-hand';

    const canArrange = !this.castInProgress && (fight.phase === 'awaiting_roll' || fight.phase === 'player_turn');
    const handItems = fight.dice
      .map((die, index) => ({ die, index }))
      .filter((item) => item.die.tray === 'hand');
    const bagItems = fight.dice
      .map((die, index) => ({ die, index }))
      .filter((item) => item.die.tray === 'bag');
    const placedCount = fight.dice.filter((d) => d.tray === 'attack' || d.tray === 'parry').length;

    // Allow dropping dice back into Hand from Attack/Parry trays
    center.addEventListener('dragover', (e) => {
      if (!canArrange) return;
      e.preventDefault();
      center.classList.add('diegetic-hand-hub--dragover');
    });
    center.addEventListener('dragleave', () => {
      center.classList.remove('diegetic-hand-hub--dragover');
    });
    center.addEventListener('drop', (e) => {
      e.preventDefault();
      center.classList.remove('diegetic-hand-hub--dragover');
      if (!canArrange) return;
      const raw = e.dataTransfer?.getData('text/plain');
      const dieIdx = raw !== undefined ? Number.parseInt(raw, 10) : Number.NaN;
      if (Number.isInteger(dieIdx) && dieIdx >= 0 && dieIdx < fight.dice.length) {
        this.deps.slice.reorderDie(dieIdx, 'hand');
      }
    });

    // 1. Center CAST button right in the middle between Attack (left) & Parry (right)
    const controls = document.createElement('div');
    controls.className = 'diegetic-action-controls';

    if (fight.phase === 'awaiting_roll') {
      const castBtn = this.makeButton(this.castInProgress ? 'Casting…' : 'Cast Dice', 'btn-cast', () => {
        void this.triggerCastTurn();
      }, 'primary');
      castBtn.classList.add('diegetic-btn--hero');
      castBtn.disabled = this.castInProgress || placedCount === 0;
      castBtn.title = placedCount === 0
        ? 'Drag dice from your Hand into Attack (left) or Parry (right) to Cast'
        : `Cast ${placedCount} placed dice`;
      castBtn.dataset.autofocus = 'true';
      controls.appendChild(castBtn);

      // Act 2 Payoff: Monolith Die (×2 Attack total, once per fight from Floor 6+)
      if (this.floorProgress.monolithUnlocked) {
        const monoBtn = document.createElement('button');
        monoBtn.type = 'button';
        const used = this.floorProgress.monolithUsedThisFight;
        const armed = this.floorProgress.monolithArmed;
        monoBtn.className = `diegetic-monolith-btn${armed ? ' diegetic-monolith-btn--armed' : ''}`;
        monoBtn.dataset.testid = 'btn-monolith';
        monoBtn.disabled = this.castInProgress || used;
        monoBtn.textContent = used ? 'MONOLITH USED' : armed ? 'MONOLITH ARMED ×2' : 'MONOLITH ×2';
        monoBtn.title = used
          ? 'Monolith Die already detonated this fight'
          : 'Arm Monolith Die to double your Attack tray total (×2) on this Cast!';
        monoBtn.addEventListener('click', () => {
          if (used || this.castInProgress) return;
          this.floorProgress.monolithArmed = !this.floorProgress.monolithArmed;
          this.renderImmediate(this.deps.slice.snapshot());
        });
        controls.appendChild(monoBtn);
      }
    } else if (fight.phase === 'player_turn') {
      const selected = Array.from(this.selectedForReroll).sort((a, b) => a - b);

      // Painted Bone Reroll Cup button
      const rerollBtn = document.createElement('button');
      rerollBtn.type = 'button';
      rerollBtn.className = `diegetic-cup-btn${selected.length > 0 && !fight.rerollUsed ? ' diegetic-cup-btn--ready' : ''}`;
      rerollBtn.dataset.testid = 'btn-reroll';
      rerollBtn.disabled = fight.rerollUsed || selected.length === 0;
      rerollBtn.setAttribute(
        'aria-label',
        fight.rerollUsed ? 'Reroll Used' : `Reroll Selected (${selected.length}/${fight.rerollLimit})`,
      );
      const cupImg = document.createElement('img');
      cupImg.className = 'diegetic-cup-img';
      cupImg.src = assetUrl('assets/ui/reroll_cup.png');
      cupImg.alt = '';
      const cupLabel = document.createElement('span');
      cupLabel.className = 'diegetic-cup-label';
      cupLabel.textContent = fight.rerollUsed ? 'USED' : `REROLL ${selected.length}/${fight.rerollLimit}`;
      rerollBtn.append(cupImg, cupLabel);
      rerollBtn.addEventListener('click', () => {
        if (selected.length === 0 || fight.rerollUsed) return;
        this.deps.slice.reroll(selected);
        this.selectedForReroll.clear();
      });

      const commitBtn = this.makeButton('Commit Turn', 'btn-commit', () => {
        this.deps.slice.confirm();
      }, 'primary');
      commitBtn.classList.add('diegetic-btn--hero');
      commitBtn.dataset.autofocus = 'true';

      controls.append(rerollBtn, commitBtn);
    }

    // 2. HAND OF DICE (randomly drawn from the Bag, displayed ABOVE the Bag — minimal clean pane!)
    const handArea = document.createElement('div');
    handArea.className = 'diegetic-hand-dice-area';
    handArea.dataset.testid = 'hand-dice-strip';

    const handDiceRow = document.createElement('div');
    handDiceRow.className = 'diegetic-hand-dice-row';

    if (handItems.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'diegetic-tray-empty';
      empty.textContent = this.castInProgress ? 'Casting…' : 'Ready to Cast';
      handDiceRow.appendChild(empty);
    } else {
      for (const { die, index } of handItems) {
        const isHydra = die.kind === 'hydra';
        const rolledNum = ((index + fight.turn) % 6) + 1;
        const facesText = isHydra ? `HYDRA d${formatBigNum(die.faces, 0)}` : `d${formatBigNum(die.faces, 0)}`;

        const dieBtn = document.createElement('button');
        dieBtn.type = 'button';
        dieBtn.className = `diegetic-die-btn diegetic-die-btn--hand${isHydra ? ' diegetic-die-btn--hydra' : ''}`;
        dieBtn.dataset.testid = `die-${index}`;
        dieBtn.dataset.tray = 'hand';
        dieBtn.dataset.dieKind = isHydra ? 'hydra' : 'standard';
        dieBtn.disabled = !canArrange;
        dieBtn.draggable = canArrange;
        dieBtn.title = isHydra
          ? 'Hydra Die — drag to Attack or Parry'
          : 'Drag to Attack or Parry';

        const dieImg = document.createElement('img');
        dieImg.className = 'diegetic-die-art';
        applyDieArt(dieImg, toNumber(die.faces), rolledNum);
        dieImg.alt = '';
        dieImg.draggable = false;

        const faceVal = document.createElement('span');
        faceVal.className = 'diegetic-die-face';
        faceVal.textContent = isHydra ? 'HYDRA' : facesText;

        dieBtn.append(dieImg, faceVal);

        dieBtn.addEventListener('dragstart', (e) => {
          if (!canArrange) {
            e.preventDefault();
            return;
          }
          e.dataTransfer?.setData('text/plain', String(index));
          if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
          dieBtn.classList.add('diegetic-die-btn--dragging');
        });
        dieBtn.addEventListener('dragend', () => {
          dieBtn.classList.remove('diegetic-die-btn--dragging');
        });
        dieBtn.addEventListener('click', (e) => {
          if (!canArrange) return;
          this.deps.slice.reorderDie(index, e.shiftKey ? 'parry' : 'attack');
        });

        handDiceRow.appendChild(dieBtn);
      }
    }
    handArea.append(handDiceRow);

    // 3. DICE BAG underneath the Hand (stores remaining dice for future turns)
    const bagDock = document.createElement('div');
    bagDock.className = 'diegetic-bag-dock';
    bagDock.dataset.testid = 'dice-bag';

    const bagBtn = document.createElement('button');
    bagBtn.type = 'button';
    bagBtn.className = 'diegetic-bag-btn';
    bagBtn.dataset.testid = 'btn-dice-bag';
    const hydraInBag = bagItems.filter((b) => b.die.kind === 'hydra').length;
    bagBtn.innerHTML =
      `<span class="diegetic-bag-label">DICE BAG</span>` +
      `<span class="diegetic-bag-count">${bagItems.length} / ${poolCount}${pendingDice > 0 ? ` (+${pendingDice})` : ''}</span>`;
    bagBtn.title = 'Click to inspect dice stored in your bag';
    bagBtn.addEventListener('click', () => {
      this.bagPeekOpen = !this.bagPeekOpen;
      this.render(this.deps.slice.snapshot());
    });
    bagDock.appendChild(bagBtn);

    if (this.bagPeekOpen) {
      const peek = document.createElement('div');
      peek.className = 'diegetic-bag-peek';
      peek.dataset.testid = 'dice-bag-peek';
      const stdInBag = bagItems.length - hydraInBag;
      peek.textContent =
        bagItems.length === 0
          ? 'Bag empty — will reshuffle all dice next turn'
          : `Stored in bag: ${hydraInBag > 0 ? `${hydraInBag}× Hydra d6 · ` : ''}${stdInBag}× d6`;
      bagDock.appendChild(peek);
    }

    center.append(controls, handArea, bagDock);
    return center;
  }

  private renderTray(
    tray: 'attack' | 'parry',
    fight: FightState,
    preview: TurnResolution | null,
  ): HTMLElement {
    const panel = document.createElement('section');
    panel.className = `diegetic-tray diegetic-tray--${tray}`;
    panel.dataset.testid = `tray-${tray}`;

    // Drag-and-drop dropzone wiring so players can drag dice freely between Attack & Defense trays BEFORE casting!
    const canArrange = !this.castInProgress && (fight.phase === 'awaiting_roll' || fight.phase === 'player_turn');
    panel.addEventListener('dragover', (e) => {
      if (!canArrange) return;
      e.preventDefault();
      panel.classList.add('diegetic-tray--dragover');
    });
    panel.addEventListener('dragleave', () => {
      panel.classList.remove('diegetic-tray--dragover');
    });
    panel.addEventListener('drop', (e) => {
      e.preventDefault();
      panel.classList.remove('diegetic-tray--dragover');
      if (!canArrange) return;
      const raw = e.dataTransfer?.getData('text/plain');
      const dieIdx = raw !== undefined ? Number.parseInt(raw, 10) : Number.NaN;
      if (Number.isInteger(dieIdx) && dieIdx >= 0 && dieIdx < fight.dice.length) {
        this.deps.slice.reorderDie(dieIdx, tray);
      }
    });

    const backdrop = document.createElement('img');
    backdrop.className = `diegetic-tray-art diegetic-tray-art--${tray}`;
    backdrop.src = tray === 'attack'
      ? assetUrl('assets/ui/tray_attack_altar.png')
      : assetUrl('assets/ui/tray_parry_shield.png');
    backdrop.alt = '';
    backdrop.setAttribute('aria-hidden', 'true');

    const head = document.createElement('div');
    head.className = 'diegetic-tray-head';

    const title = document.createElement('span');
    title.className = 'diegetic-tray-title';
    title.textContent = tray === 'attack' ? 'ATTACK' : 'DEFENSE';

    const summary = document.createElement('span');
    summary.className = 'diegetic-tray-preview diegetic-odometer';
    summary.dataset.testid = `tray-${tray}-preview`;

    if (tray === 'attack') this.atkOdometerEl = summary;
    else this.parryOdometerEl = summary;

    if (this.castInProgress) {
      summary.textContent = tray === 'attack'
        ? `${this.odometerAtkCurrent} DMG`
        : `${this.odometerParryCurrent} BLK`;
    } else if (preview) {
      if (tray === 'attack') {
        const heatUsed = Math.round(toNumber(preview.heatUsed));
        summary.textContent = heatUsed > 0
          ? `${formatBigNum(preview.attackDamage, 0)} DMG (×${(1 + 0.1 * heatUsed).toFixed(1)})`
          : `${formatBigNum(preview.attackDamage, 0)} DMG`;
      } else if (preview.enemyDied) {
        summary.textContent = `${formatBigNum(preview.parryTotal, 0)} · LETHAL`;
      } else {
        const fullTag = preview.fullParry ? ' · FULL (+1)' : '';
        summary.textContent = `${formatBigNum(preview.parryTotal, 0)} BLK · -${formatBigNum(preview.steelLost, 0)} ST${fullTag}`;
      }
    } else {
      summary.textContent = tray === 'attack' ? '0 DMG' : '0 BLK';
    }

    head.append(title, summary);

    const diceWrap = document.createElement('div');
    diceWrap.className = 'diegetic-tray-dice';

    const matching = fight.dice
      .map((die, index) => ({ die, index }))
      .filter((item) => item.die.tray === tray);

    if (matching.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'diegetic-tray-empty';
      empty.textContent = tray === 'attack' ? 'Drag dice here to attack' : 'Drag or click dice to parry';
      diceWrap.appendChild(empty);
    } else {
      for (const { die, index } of matching) {
        const slot = document.createElement('div');
        slot.className = 'diegetic-die-slot';

        // Allow dropping another die onto this slot to reorder left-to-right!
        slot.addEventListener('dragover', (e) => {
          if (!canArrange) return;
          e.preventDefault();
          e.stopPropagation();
        });
        slot.addEventListener('drop', (e) => {
          e.preventDefault();
          e.stopPropagation();
          panel.classList.remove('diegetic-tray--dragover');
          if (!canArrange) return;
          const raw = e.dataTransfer?.getData('text/plain');
          const fromIdx = raw !== undefined ? Number.parseInt(raw, 10) : Number.NaN;
          if (Number.isInteger(fromIdx) && fromIdx >= 0 && fromIdx < fight.dice.length && fromIdx !== index) {
            this.deps.slice.reorderDie(fromIdx, tray, index);
          }
        });

        const otherTray = tray === 'attack' ? 'parry' : 'attack';
        const isHydra = die.kind === 'hydra';
        const rolledNum = die.rolledValue ? toNumber(die.rolledValue) : ((index + fight.turn) % 6) + 1;
        const valText = die.rolledValue ? formatBigNum(die.rolledValue, 0) : isHydra ? 'HYD' : '?';
        const facesText = isHydra ? `HYDRA d${formatBigNum(die.faces, 0)}` : `d${formatBigNum(die.faces, 0)}`;

        const dieBtn = document.createElement('button');
        dieBtn.type = 'button';
        dieBtn.className = `diegetic-die-btn diegetic-die-btn--${tray}${isHydra ? ' diegetic-die-btn--hydra' : ''}`;
        dieBtn.dataset.testid = `die-${index}`;
        dieBtn.dataset.tray = tray;
        dieBtn.dataset.dieKind = isHydra ? 'hydra' : 'standard';
        dieBtn.disabled = !canArrange;
        dieBtn.draggable = canArrange;
        if (isHydra) {
          dieBtn.title = 'Hydra Die: Clones N copies of the next die to its right (N = rolled face). Each clone rolls subsequently.';
        }
        dieBtn.setAttribute(
          'aria-label',
          isHydra
            ? `Hydra ${facesText} die ${index + 1} in ${tray} tray. Clones next die to its right. Click or drag to move or reorder.`
            : die.rolledValue
              ? `Die ${index + 1}, rolled ${valText} on ${facesText}, in ${tray} tray. Click or drag to move to ${otherTray} tray.`
              : `Unrolled ${facesText} die ${index + 1} in ${tray} tray. Click or drag to move to ${otherTray} tray or reorder.`,
        );

        const dieImg = document.createElement('img');
        dieImg.className = 'diegetic-die-art';
        applyDieArt(dieImg, toNumber(die.faces), rolledNum);
        dieImg.alt = '';
        dieImg.draggable = false;

        const valBadge = document.createElement('span');
        valBadge.className = 'diegetic-die-val';
        valBadge.textContent = valText;

        const faceBadge = document.createElement('span');
        faceBadge.className = 'diegetic-die-face';
        faceBadge.textContent = facesText;

        dieBtn.append(dieImg, valBadge, faceBadge);

        dieBtn.addEventListener('dragstart', (e) => {
          e.dataTransfer?.setData('text/plain', String(index));
          if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
          dieBtn.classList.add('diegetic-die-btn--dragging');
        });
        dieBtn.addEventListener('dragend', () => {
          dieBtn.classList.remove('diegetic-die-btn--dragging');
        });
        dieBtn.addEventListener('click', () => {
          this.deps.slice.setTray([index], otherTray);
        });
        slot.appendChild(dieBtn);

        if (fight.phase === 'player_turn' && !fight.rerollUsed) {
          const isSelected = this.selectedForReroll.has(index);
          const atLimit = !isSelected && this.selectedForReroll.size >= fight.rerollLimit;
          const rrBtn = document.createElement('button');
          rrBtn.type = 'button';
          rrBtn.className = `diegetic-reroll-chip${isSelected ? ' diegetic-reroll-chip--selected' : ''}`;
          rrBtn.dataset.testid = `die-reroll-${index}`;
          rrBtn.disabled = atLimit;
          rrBtn.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
          rrBtn.textContent = isSelected ? 'HELD' : 'REROLL';
          rrBtn.title = isSelected ? 'Marked for reroll' : 'Mark die for reroll';
          rrBtn.addEventListener('click', () => {
            if (this.selectedForReroll.has(index)) {
              this.selectedForReroll.delete(index);
            } else if (this.selectedForReroll.size < fight.rerollLimit) {
              this.selectedForReroll.add(index);
            }
            this.render(this.deps.slice.snapshot());
          });
          slot.appendChild(rrBtn);
        }

        diceWrap.appendChild(slot);
      }
    }

    const body = document.createElement('div');
    body.className = 'diegetic-tray-body';
    body.append(backdrop, diceWrap);

    panel.append(head, body);
    return panel;
  }

  private handleHostFellOverlay(snap: SliceSnapshot): void {
    const fp = this.floorProgress;
    if (fp.activeOverlay !== 'floor_mode') {
      const host = snap.fight?.host;
      enterFloorModeForProgress(
        fp,
        host?.name ?? 'Your Vessel',
        host?.classId ?? 'warrior',
        snap.seed,
      );
    }
    this.renderFloorMode(snap);
  }

  private renderFloorMode(snap: SliceSnapshot): void {
    const fp = this.floorProgress;
    this.floorModeScene?.dispose();
    this.floorModeScene = new FloorModeScene(fp, (cand) => {
      fp.hostLevel = cand.level;
      fp.hostXp = 0;
      fp.hostXpToNext = 10 + 5 * (cand.level - 1);
      fp.hostBaseMaxHp = cand.maxHp;
      fp.suspicion = 0;
      fp.lastLevelUp = null;
      if (!fp.clearedRooms.includes(fp.currentRoomIndex)) {
        fp.clearedRooms.push(fp.currentRoomIndex);
      }
      fp.currentRoomIndex = Math.min(5, fp.currentRoomIndex + 1);
      fp.activeOverlay = 'floor_map';
      this.deps.slice.claimNewHost(
        { classId: cand.classId, name: cand.name, maxHp: cand.maxHp },
        {
          handSize: computeHandSizeForProgress(fp),
          ghostTraitPassives: flattenGhostPassives(fp),
        },
      );
    });
    void snap;
    this.uiRoot.appendChild(this.floorModeScene.root);
  }

  private handleWinOverlay(snap: SliceSnapshot): void {
    const fp = this.floorProgress;
    if (fp.activeOverlay === 'none') {
      if (!fp.clearedRooms.includes(fp.currentRoomIndex)) {
        fp.clearedRooms.push(fp.currentRoomIndex);
      }
      // Award Host XP & apply any level-up Max HP / Hand Size gains!
      if (snap.fight) {
        const roomOpts = getRoomOptionsForStep(fp.currentRoomIndex, fp.floor);
        const roomKind = roomOpts[0]?.kind ?? 'fight';
        const notice = grantFightXpToProgress(
          fp,
          snap.fight.host.name,
          Math.round(toNumber(snap.fight.hostHp)),
          Math.round(toNumber(snap.fight.hostMaxHp)),
          roomKind,
        );
        if (notice.hpGained > 0 || notice.handSizeBonus) {
          this.deps.slice.setHostProgress({
            handSize: computeHandSizeForProgress(fp),
            ghostTraitPassives: flattenGhostPassives(fp),
            hpGained: notice.hpGained,
          });
        }
      }
      if (fp.currentRoomIndex >= 5) {
        fp.activeOverlay = fp.floor >= MAX_RUN_FLOORS ? 'run_ending' : 'floor_clear';
      } else {
        fp.offeredRunes = draftThreeRunes(snap.seed + fp.floor * 31, fp.currentRoomIndex, fp.sockets);
        fp.activeOverlay = 'rune_reward';
      }
    }

    switch (fp.activeOverlay) {
      case 'rune_reward':
        this.renderRuneReward(snap);
        break;
      case 'floor_map':
        this.renderFloorMap(snap);
        break;
      case 'campfire':
        this.renderCampfire(snap);
        break;
      case 'shrine':
        this.renderShrine(snap);
        break;
      case 'guard_forge':
        this.renderGuardForge(snap);
        break;
      case 'floor_clear':
        this.renderFloorClear(snap);
        break;
      case 'run_ending':
        this.renderRunEnding(snap);
        break;
      default:
        this.renderOutcome(snap, 'win');
        break;
    }
  }

  private renderBladeSocketsBar(): HTMLElement {
    const bar = document.createElement('div');
    bar.className = 'run-sockets-bar';
    const order: readonly [BladeSocketId, string][] = [
      ['pommel', 'POMMEL'],
      ['crossguard', 'CROSSGUARD'],
      ['edge', 'EDGE'],
      ['tip', 'TIP'],
    ];
    for (let i = 0; i < order.length; i += 1) {
      const [sid, label] = order[i];
      const rune = this.floorProgress.sockets[sid];
      const slot = document.createElement('div');
      slot.className = `run-socket-box${rune ? ' run-socket-box--filled' : ''}`;
      slot.innerHTML =
        `<span class="run-socket-label">${label}</span>` +
        `<span class="run-socket-val">${rune ? `${rune.icon} ${rune.name}` : 'Empty'}</span>`;
      bar.appendChild(slot);
      if (i < order.length - 1) {
        const arrow = document.createElement('span');
        arrow.className = 'run-socket-arrow';
        arrow.textContent = '→';
        bar.appendChild(arrow);
      }
    }
    return bar;
  }

  private renderRuneReward(snap: SliceSnapshot): void {
    const hostClass = snap.fight?.host.classId ?? 'warrior';
    const view = buildRoomClearedView({
      fp: this.floorProgress,
      hostClass,
      enemyKind: 'goblin',
      onPickRune: (rune) => {
        this.applySocketedRune(rune);
        this.floorProgress.currentRoomIndex += 1;
        this.floorProgress.activeOverlay = 'floor_map';
        this.renderImmediate(this.deps.slice.snapshot());
      },
      onSkip: () => {
        this.floorProgress.currentRoomIndex += 1;
        this.floorProgress.activeOverlay = 'floor_map';
        this.renderImmediate(snap);
      },
    });
    this.uiRoot.appendChild(view);
  }

  private applySocketedRune(rune: BladeRuneDef): void {
    this.floorProgress.sockets[rune.socket] = rune;
    const eff = rune.immediateEffect;
    if (eff?.restoreWillpower) {
      this.floorProgress.willpower = Math.min(
        this.floorProgress.maxWillpower,
        this.floorProgress.willpower + eff.restoreWillpower,
      );
    }
    if (eff?.calmSuspicion) {
      this.floorProgress.suspicion = Math.max(0, this.floorProgress.suspicion - eff.calmSuspicion);
    }
    this.deps.slice.applyRunBonuses({
      ...(eff ?? {}),
      ...(rune.nativeEdgeRuneId ? { edgeRuneId: rune.nativeEdgeRuneId } : {}),
    });
  }

  private renderFloorMap(snap: SliceSnapshot): void {
    const fp = this.floorProgress;
    const fight = snap.fight;
    const hostClass = fight?.host.classId ?? 'warrior';
    const nextOptions = getRoomOptionsForStep(fp.currentRoomIndex, fp.floor);
    const preferredBranch = preferredBranchForHost(hostClass, nextOptions);
    const act = getActForFloor(fp.floor);

    const panel = document.createElement('section');
    panel.className = 'diegetic-map-scroll';
    panel.dataset.testid = 'floor-map-screen';
    panel.style.backgroundImage = `url('${assetUrl('assets/ui/map_parchment_bg.jpg')}')`;

    // Minimal sepia ink header strip
    const head = document.createElement('div');
    head.className = 'diegetic-map-header';
    head.innerHTML =
      `<span class="diegetic-map-title">ACT ${act.act} · FLOOR ${fp.floor}</span>` +
      `<span class="diegetic-map-vitals">WILL ${fp.willpower}/${fp.maxWillpower} · SUSP ${fp.suspicion}/${fp.maxSuspicion}</span>`;

    // Interactive SVG ink-drawn parchment route canvas (viewBox 800x360)
    const mapWrap = document.createElement('div');
    mapWrap.className = 'diegetic-map-canvas';

    const svgNS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('viewBox', '0 0 800 340');
    svg.setAttribute('class', 'diegetic-map-svg');

    // Hand-inked branching trail paths (Room 1 -> R2 A/B -> R3 A/B -> R4 A/B -> R5 Boss)
    const nodePos: Record<string, { x: number; y: number }> = {
      '1A': { x: 105, y: 170 },
      '2A': { x: 265, y: 105 },
      '2B': { x: 265, y: 235 },
      '3A': { x: 430, y: 105 },
      '3B': { x: 430, y: 235 },
      '4A': { x: 585, y: 105 },
      '4B': { x: 585, y: 235 },
      '5A': { x: 715, y: 170 },
    };

    const edges: readonly [string, string][] = [
      ['1A', '2A'], ['1A', '2B'],
      ['2A', '3A'], ['2A', '3B'],
      ['2B', '3A'], ['2B', '3B'],
      ['3A', '4A'], ['3A', '4B'],
      ['3B', '4A'], ['3B', '4B'],
      ['4A', '5A'], ['4B', '5A'],
    ];

    for (const [fromK, toK] of edges) {
      const a = nodePos[fromK];
      const b = nodePos[toK];
      const midX = (a.x + b.x) * 0.5;
      const curveY = (a.y + b.y) * 0.5 + (fromK[1] === toK[1] ? (fromK[1] === 'A' ? -14 : 14) : 0);
      const path = document.createElementNS(svgNS, 'path');
      path.setAttribute('d', `M ${a.x} ${a.y} Q ${midX} ${curveY} ${b.x} ${b.y}`);
      path.setAttribute('fill', 'none');
      path.setAttribute('stroke', '#3a2718');
      path.setAttribute('stroke-width', '3.2');
      path.setAttribute('stroke-dasharray', '9 7');
      path.setAttribute('stroke-linecap', 'round');
      path.setAttribute('opacity', '0.72');
      svg.appendChild(path);
    }

    mapWrap.appendChild(svg);

    const svgIconForKind = (kind: FloorMapOption['kind'], cleared: boolean): string => {
      if (cleared) {
        return '<svg class="diegetic-map-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 13l4 4L19 7"/></svg>';
      }
      switch (kind) {
        case 'campfire':
          return '<svg class="diegetic-map-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3c2 3 5 5 5 9a5 5 0 0 1-10 0c0-2 1-4 2-5 0 2 1 3 2 3 0-3 0-5 1-7z"/><path d="M5 20l14-2M5 18l14 2"/></svg>';
        case 'shrine':
          return '<svg class="diegetic-map-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M6 10h12M8 7v13M16 7v13M5 20h14"/></svg>';
        case 'boss':
          return '<svg class="diegetic-map-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 18l2-10 4 4 3-6 3 6 4-4 2 10H3z"/></svg>';
        case 'elite':
          return '<svg class="diegetic-map-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3a7 7 0 0 0-7 7c0 2.5 1.2 4.4 3 5.5V19h8v-3.5c1.8-1.1 3-3 3-5.5a7 7 0 0 0-7-7z"/><circle cx="9.5" cy="10.5" r="1.2" fill="currentColor"/><circle cx="14.5" cy="10.5" r="1.2" fill="currentColor"/></svg>';
        default:
          return '<svg class="diegetic-map-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 19L18 6M14 6h4v4M19 19L6 6M10 6H6v4"/></svg>';
      }
    };
    const shortLabelForKind = (opt: FloorMapOption): string =>
      opt.kind === 'campfire'
        ? 'Campfire'
        : opt.kind === 'shrine'
          ? 'Shrine'
          : opt.kind === 'boss'
            ? 'Boss'
            : opt.kind === 'elite'
              ? 'Elite'
              : opt.enemyConfig?.target === 'steel'
                ? 'Acid'
                : 'Fight';

    // Place all 5 steps' drawn ink medallions directly on the parchment map!
    for (let step = 1; step <= 5; step += 1) {
      const opts = getRoomOptionsForStep(step, fp.floor, {
        extraShrine: fp.extraShrineThisFloor,
        seed: snap.seed,
      });
      const isCleared = fp.clearedRooms.includes(step);
      const isCurrent = step === fp.currentRoomIndex;

      for (const opt of opts) {
        const key = `${step}${opt.branch}`;
        const pos = nodePos[key];
        if (!pos) continue;

        const isHostChoice = isCurrent && opt.branch === preferredBranch;
        const isWhisperChoice = isCurrent && !isHostChoice;
        const canWhisper = fp.boundHost || fp.willpower > 0;

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className =
          'diegetic-map-node' +
          (isCleared ? ' diegetic-map-node--done' : '') +
          (isHostChoice ? ' diegetic-map-node--drive' : '') +
          (isWhisperChoice ? ' diegetic-map-node--whisper' : '') +
          (!isCurrent && !isCleared ? ' diegetic-map-node--future' : '');
        btn.dataset.testid = `map-node-${opt.id}`;
        btn.style.left = `${(pos.x / 800) * 100}%`;
        btn.style.top = `${(pos.y / 340) * 100}%`;
        btn.disabled = !isCurrent || (isWhisperChoice && !canWhisper);
        btn.title = isHostChoice
          ? `${opt.title} (Host’s Drive)`
          : isWhisperChoice
            ? fp.boundHost
              ? `${opt.title} (Bound Whisper: 0 WP, +2 Susp)`
              : `${opt.title} (Whisper: -1 WP, +1 Susp)`
            : opt.title;

        const glyph = document.createElement('span');
        glyph.className = 'diegetic-map-glyph';
        glyph.innerHTML = svgIconForKind(opt.kind, isCleared);

        const lbl = document.createElement('span');
        lbl.className = 'diegetic-map-lbl';
        lbl.textContent = isWhisperChoice ? `Whisper · ${shortLabelForKind(opt)}` : shortLabelForKind(opt);

        btn.append(glyph, lbl);

        if (isCurrent) {
          btn.addEventListener('click', () => {
            if (isWhisperChoice) {
              if (!fp.boundHost && fp.willpower <= 0) return;
              if (!fp.boundHost) {
                fp.willpower = Math.max(0, fp.willpower - 1);
              }
              fp.suspicion = Math.min(fp.maxSuspicion, fp.suspicion + (fp.boundHost ? 2 : 1));
              fp.alignment = Math.max(-10, fp.alignment - 0.5);
            }
            this.enterMapOption(opt);
          });
        }
        mapWrap.appendChild(btn);
      }
    }

    panel.append(head, mapWrap);
    this.uiRoot.appendChild(panel);
  }

  private enterMapOption(opt: FloorMapOption): void {
    if (opt.kind === 'campfire') {
      this.floorProgress.activeOverlay = 'campfire';
      this.renderImmediate(this.deps.slice.snapshot());
      return;
    }
    if (opt.kind === 'shrine') {
      this.floorProgress.activeShrineKind = opt.shrineKind ?? 'mercy';
      this.floorProgress.activeOverlay = 'shrine';
      this.renderImmediate(this.deps.slice.snapshot());
      return;
    }
    if (opt.enemyConfig) {
      const edgeRuneId = this.floorProgress.sockets.edge?.nativeEdgeRuneId ?? null;
      this.floorProgress.monolithUsedThisFight = false;
      this.floorProgress.monolithArmed = false;
      this.floorProgress.activeOverlay = 'none';
      this.deps.slice.startNextRoomFight(opt.enemyConfig, { edgeRuneId });
    }
  }

  private renderCampfire(snap: SliceSnapshot): void {
    const root = document.createElement('section');
    root.className = 'shrine-diegetic';
    root.dataset.testid = 'campfire-screen';

    const frame = document.createElement('div');
    frame.className = 'shrine-diegetic-frame shrine-diegetic-frame--campfire';
    frame.style.backgroundImage = `url('${assetUrl('assets/ui/campfire_bg.jpg')}')`;

    const veil = document.createElement('div');
    veil.className = 'shrine-diegetic-veil';

    const header = document.createElement('header');
    header.className = 'shrine-diegetic-header';
    const title = document.createElement('h2');
    title.className = 'shrine-diegetic-title';
    title.textContent = 'Smoldering Campfire';
    const sub = document.createElement('p');
    sub.className = 'shrine-diegetic-sub';
    sub.textContent = 'Campfires mend flesh, never Pip’s Steel. Tend your vessel or temper your dice beside the coals.';
    header.append(title, sub);

    const choices = document.createElement('div');
    choices.className = 'shrine-diegetic-choices';

    // Left: Bind Wounds (aligned above the fur bedroll & bandages in the painting)
    const restCard = document.createElement('button');
    restCard.type = 'button';
    restCard.className = 'shrine-altar-plaque shrine-altar-plaque--campfire';
    restCard.dataset.testid = 'campfire-bind-wounds';
    restCard.innerHTML =
      `<svg class="shrine-sigil" viewBox="0 0 36 36" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">` +
      `<path d="M18 6v24M8 18h20"/><circle cx="18" cy="18" r="12" stroke-dasharray="4 3"/></svg>` +
      `<span class="shrine-plaque-name">Bind Wounds</span>` +
      `<span class="shrine-plaque-epitaph">Restore +6 Host HP. Pip’s Steel remains untouched.</span>`;
    restCard.addEventListener('click', () => {
      this.deps.slice.applyRunBonuses({ healHost: 6 });
      this.finishNonCombatRoom();
    });

    // Right: Temper the Bag (aligned above the whetstone & warming dice in the painting)
    const temperCard = document.createElement('button');
    temperCard.type = 'button';
    temperCard.className = 'shrine-altar-plaque shrine-altar-plaque--campfire';
    temperCard.dataset.testid = 'campfire-temper-bag';
    temperCard.innerHTML =
      `<svg class="shrine-sigil" viewBox="0 0 36 36" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">` +
      `<polygon points="18,4 30,11 30,25 18,32 6,25 6,11"/><path d="M18 4v14l12 7M18 18L6 25"/></svg>` +
      `<span class="shrine-plaque-name">Temper the Bag</span>` +
      `<span class="shrine-plaque-epitaph">Forge +1 face onto every die in your Bag and restore +1 Willpower.</span>`;
    temperCard.addEventListener('click', () => {
      this.deps.slice.applyRunBonuses({ addFacesAllDice: 1 });
      this.floorProgress.willpower = Math.min(this.floorProgress.maxWillpower, this.floorProgress.willpower + 1);
      this.finishNonCombatRoom();
    });

    choices.append(restCard, temperCard);
    frame.append(veil, header, choices);
    root.appendChild(frame);
    void snap;
    this.uiRoot.appendChild(root);
  }

  private renderShrine(snap: SliceSnapshot): void {
    const fp = this.floorProgress;
    const kind = fp.activeShrineKind;

    interface ShrineCopy {
      bg: string;
      title: string;
      sub: string;
      goodName: string;
      goodEpitaph: string;
      goodSvg: string;
      evilName: string;
      evilEpitaph: string;
      evilSvg: string;
      onGood: () => void;
      onEvil: () => void;
    }

    const triggerShrineFloorMode = (addDeathNotch: boolean) => {
      const host = snap.fight?.host;
      enterFloorModeForProgress(
        fp,
        host?.name ?? 'Your Vessel',
        host?.classId ?? 'warrior',
        snap.seed,
        { addDeathNotch, boostTraitTier: true },
      );
      this.renderImmediate(this.deps.slice.snapshot());
    };

    const configs: Record<typeof kind, ShrineCopy> = {
      mercy: {
        bg: 'assets/ui/shrine_of_mercy_bg.jpg',
        title: 'Shrine of Mercy',
        sub: 'An ancient stone altar waits in the moonlit clearing. Choose how the blade answers.',
        goodName: 'Mercy Offering',
        goodEpitaph: 'Lay bone upon the silver basin and bow the edge.',
        goodSvg: '<path d="M18 5v26M10 13h16M12 26c2-2 10-2 12 0"/>',
        evilName: 'Blood Tithe',
        evilEpitaph: 'Draw the edge across living flesh and let the iron drink.',
        evilSvg: '<path d="M18 5C18 5 9 16 9 22a9 9 0 0 0 18 0c0-6-9-17-9-17z"/><path d="M15 23a3 3 0 0 0 3 3"/>',
        onGood: () => {
          this.deps.slice.applyRunBonuses({ spendDiceFraction: 0.25, healHostFull: true });
          fp.alignment = Math.min(10, fp.alignment + 1);
          fp.suspicion = Math.max(0, fp.suspicion - 1);
          this.finishNonCombatRoom();
        },
        onEvil: () => {
          this.deps.slice.applyRunBonuses({ bleedHostHalf: true, multiplyDiceFraction: 0.5 });
          fp.alignment = Math.max(-10, fp.alignment - 1);
          this.finishNonCombatRoom();
        },
      },
      release: {
        bg: 'assets/ui/shrine_release_bg.jpg',
        title: 'Shrine of Release',
        sub: 'Broken links rest in silver light; black iron shackles wait in the dark.',
        goodName: 'Release the Vessel',
        goodEpitaph: 'Unclasp the hilt and let the living walk free beneath the moon.',
        goodSvg: '<circle cx="12" cy="18" r="5"/><circle cx="24" cy="18" r="5"/><path d="M16 14l4-4M16 22l4 4"/>',
        evilName: 'Bind the Vessel',
        evilEpitaph: 'Lock the grip into bone until the carrier’s own will yields.',
        evilSvg: '<rect x="8" y="15" width="20" height="14" rx="2"/><path d="M13 15v-4a5 5 0 0 1 10 0v4"/>',
        onGood: () => {
          fp.alignment = Math.min(10, fp.alignment + 3);
          triggerShrineFloorMode(false);
        },
        onEvil: () => {
          fp.alignment = Math.max(-10, fp.alignment - 2);
          fp.boundHost = true;
          this.finishNonCombatRoom();
        },
      },
      altar: {
        bg: 'assets/ui/shrine_altar_bg.jpg',
        title: 'Sanctum Altar',
        sub: 'Twin stone pillars frame a silver brazier and a cold obsidian slab.',
        goodName: 'Anoint the Sanctum',
        goodEpitaph: 'Give a shard of your own steel to awaken another shrine ahead.',
        goodSvg: '<path d="M18 5l3 9 9 3-9 3-3 9-3-9-9-3 9-3 3-9z"/>',
        evilName: 'Sacrifice the Vessel',
        evilEpitaph: 'Offer the carrier upon the obsidian stone and claim their echo.',
        evilSvg: '<path d="M6 26h24M10 26l8-18 8 18M18 14v8"/>',
        onGood: () => {
          this.deps.slice.applyRunBonuses({ spendSteel: 1 });
          fp.alignment = Math.min(10, fp.alignment + 2);
          fp.extraShrineNextFloor = true;
          this.finishNonCombatRoom();
        },
        onEvil: () => {
          this.deps.slice.applyRunBonuses({ multiplyDiceFraction: 0.5 });
          fp.alignment = Math.max(-10, fp.alignment - 3);
          triggerShrineFloorMode(true);
        },
      },
      forge_saint: {
        bg: 'assets/ui/shrine_forge_saint_bg.jpg',
        title: 'Forge-Saint Shrine',
        sub: 'Cold silver rests on the anvil while a molten crucible hungers beside the coals.',
        goodName: 'Tithe of Bone',
        goodEpitaph: 'Cast bone upon the saint’s anvil to mend the blade’s edge.',
        goodSvg: '<path d="M6 16h24l-4 6H10l-4-6zM12 22v6h12v-6M14 10h8"/>',
        evilName: 'Melt a Rune',
        evilEpitaph: 'Unmake an etched rune in white heat to swell your strongest die.',
        evilSvg: '<path d="M18 5c4 5 7 9 7 14a7 7 0 0 1-14 0c0-5 3-9 7-14z"/><path d="M14 21l8-8"/>',
        onGood: () => {
          this.deps.slice.applyRunBonuses({ spendDiceFraction: 0.25, steelRepair: 2 });
          fp.alignment = Math.min(10, fp.alignment + 1);
          this.finishNonCombatRoom();
        },
        onEvil: () => {
          // Melt one socketed rune (tip -> edge -> crossguard -> pommel) to double top die faces
          const meltOrder: readonly BladeSocketId[] = ['tip', 'edge', 'crossguard', 'pommel'];
          let melted = false;
          for (const sid of meltOrder) {
            if (fp.sockets[sid]) {
              fp.sockets[sid] = null;
              melted = true;
              break;
            }
          }
          if (!melted && fp.willpower > 0) {
            fp.willpower -= 1;
          }
          this.deps.slice.applyRunBonuses({
            doubleTopDiceCount: 1,
            edgeRuneId: fp.sockets.edge?.nativeEdgeRuneId ?? null,
          });
          fp.alignment = Math.max(-10, fp.alignment - 2);
          this.finishNonCombatRoom();
        },
      },
      whisper_well: {
        bg: 'assets/ui/shrine_whisper_well_bg.jpg',
        title: 'Whisper Well',
        sub: 'Starlight sleeps in the quiet basin; dark violet smoke curls from the cistern.',
        goodName: 'Still the Waters',
        goodEpitaph: 'Surrender your will into the mirror basin to quiet the carrier’s dread.',
        goodSvg: '<circle cx="18" cy="18" r="11"/><path d="M11 20c3-2 11-2 14 0M13 24c2-1 8-1 10 0"/>',
        evilName: 'Drink the Echo',
        evilEpitaph: 'Draw deep from the dark cistern and hollow their resolve.',
        evilSvg: '<path d="M9 18c2-5 6-8 9-8s7 3 9 8c-2 5-6 8-9 8s-7-3-9-8z"/><circle cx="18" cy="18" r="3"/>',
        onGood: () => {
          fp.willpower = Math.max(0, fp.willpower - 1);
          fp.suspicion = 0;
          fp.alignment = Math.min(10, fp.alignment + 1);
          this.finishNonCombatRoom();
        },
        onEvil: () => {
          fp.maxWillpower = Math.min(5, fp.maxWillpower + 1);
          fp.willpower = Math.min(fp.maxWillpower, fp.willpower + 2);
          fp.alignment = Math.max(-10, fp.alignment - 2);
          this.finishNonCombatRoom();
        },
      },
    };

    const cfg = configs[kind];

    const root = document.createElement('section');
    root.className = 'shrine-diegetic';
    root.dataset.testid = 'shrine-screen';

    const frame = document.createElement('div');
    frame.className = 'shrine-diegetic-frame';
    frame.style.backgroundImage = `url('${assetUrl(cfg.bg)}')`;

    const veil = document.createElement('div');
    veil.className = 'shrine-diegetic-veil';

    const header = document.createElement('header');
    header.className = 'shrine-diegetic-header';
    const title = document.createElement('h2');
    title.className = 'shrine-diegetic-title';
    title.textContent = cfg.title;
    const sub = document.createElement('p');
    sub.className = 'shrine-diegetic-sub';
    sub.textContent = cfg.sub;
    header.append(title, sub);

    const choices = document.createElement('div');
    choices.className = 'shrine-diegetic-choices';

    const goodBtn = document.createElement('button');
    goodBtn.type = 'button';
    goodBtn.className = 'shrine-altar-plaque shrine-altar-plaque--mercy';
    goodBtn.dataset.testid = `shrine-${kind}-good`;
    goodBtn.innerHTML =
      `<svg class="shrine-sigil" viewBox="0 0 36 36" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${cfg.goodSvg}</svg>` +
      `<span class="shrine-plaque-name">${cfg.goodName}</span>` +
      `<span class="shrine-plaque-epitaph">${cfg.goodEpitaph}</span>`;
    goodBtn.addEventListener('click', cfg.onGood);

    const evilBtn = document.createElement('button');
    evilBtn.type = 'button';
    evilBtn.className = 'shrine-altar-plaque shrine-altar-plaque--tithe';
    evilBtn.dataset.testid = `shrine-${kind}-evil`;
    evilBtn.innerHTML =
      `<svg class="shrine-sigil" viewBox="0 0 36 36" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${cfg.evilSvg}</svg>` +
      `<span class="shrine-plaque-name">${cfg.evilName}</span>` +
      `<span class="shrine-plaque-epitaph">${cfg.evilEpitaph}</span>`;
    evilBtn.addEventListener('click', cfg.onEvil);

    choices.append(goodBtn, evilBtn);
    frame.append(veil, header, choices);
    root.appendChild(frame);
    this.uiRoot.appendChild(root);
  }

  private finishNonCombatRoom(): void {
    const fp = this.floorProgress;
    if (!fp.clearedRooms.includes(fp.currentRoomIndex)) {
      fp.clearedRooms.push(fp.currentRoomIndex);
    }
    fp.currentRoomIndex += 1;
    fp.activeOverlay = 'floor_map';
    this.renderImmediate(this.deps.slice.snapshot());
  }

  private renderFloorClear(snap: SliceSnapshot): void {
    const fp = this.floorProgress;
    const act = getActForFloor(fp.floor);
    const nextFloor = fp.floor + 1;
    const nextAct = getActForFloor(nextFloor);

    const panel = document.createElement('section');
    panel.className = 'run-overlay-panel';
    panel.dataset.testid = 'floor-clear-screen';

    const title = document.createElement('h2');
    title.className = 'run-overlay-title';
    title.textContent = `FLOOR ${fp.floor} CLEARED — ${act.name.toUpperCase()}`;

    const sub = document.createElement('p');
    sub.className = 'run-overlay-sub';
    sub.textContent =
      fp.floor === 5
        ? 'The Forge yields Pip’s Monolith Die! Jackpot Spills & Act II–III escalation awaken.'
        : nextFloor === 4 || nextFloor === 7
          ? `A Guard Forge awaits at the threshold of Floor ${nextFloor} (${nextAct.name})!`
          : `Descending to Floor ${nextFloor} of 9 (${nextAct.name}). +1 Willpower restored.`;

    const stats = document.createElement('div');
    stats.className = 'run-map-meta';
    stats.innerHTML =
      `<span>Guard: <strong>${getGuardDisplay(fp.guardId).title}</strong></span>` +
      `<span>${alignmentLabel(fp.alignment)}</span>` +
      `<span>Notches: <strong>${fp.deathNotches}</strong></span>` +
      `<span>Ghost Traits: <strong>${fp.ghostTraits.length}</strong></span>`;

    const descendBtn = this.makeButton(`Descend to Floor ${nextFloor} (${nextAct.name}) →`, 'btn-next-floor', () => {
      const { guardForge } = advanceToNextFloorProgress(fp);
      if (guardForge) {
        this.deps.slice.setGuardId(guardForge.guardId);
        this.deps.slice.applyRunBonuses({ steelRepair: guardForge.steelRepaired });
      }
      this.renderImmediate(this.deps.slice.snapshot());
    }, 'primary');
    descendBtn.classList.add('diegetic-btn--hero');

    panel.append(title, sub, stats, this.renderBladeSocketsBar(), descendBtn);
    void snap;
    this.uiRoot.appendChild(panel);
  }

  private renderGuardForge(snap: SliceSnapshot): void {
    const fp = this.floorProgress;
    const forge = fp.lastGuardForge;
    const guardInfo = getGuardDisplay(fp.guardId);
    const guardVariant =
      fp.guardId === 'guard_chapel_cross'
        ? 'vow'
        : fp.guardId === 'guard_coiled_serpents'
          ? 'devour'
          : 'balance';
    const guardSvg =
      fp.guardId === 'guard_chapel_cross'
        ? '<path d="M18 4v28M8 13h20M13 28h10"/>'
        : fp.guardId === 'guard_coiled_serpents'
          ? '<path d="M9 26c0-5 6-5 6-10s-6-5-6-10M27 26c0-5-6-5-6-10s6-5 6-10M18 5v26"/>'
          : '<path d="M18 6v24M18 16c-5-6-11-6-14-2 4 4 9 5 14 5M18 16c5-6 11-6 14-2-4 4-9 5-14 5"/>';

    const root = document.createElement('section');
    root.className = 'shrine-diegetic';
    root.dataset.testid = 'guard-forge-screen';

    const frame = document.createElement('div');
    frame.className = `shrine-diegetic-frame guard-forge-frame guard-forge-frame--${guardVariant}`;
    frame.style.backgroundImage = `url('${assetUrl('assets/ui/guard_forge_bg.jpg')}')`;

    const veil = document.createElement('div');
    veil.className = 'shrine-diegetic-veil';

    const header = document.createElement('header');
    header.className = 'shrine-diegetic-header';
    const title = document.createElement('h2');
    title.className = 'shrine-diegetic-title';
    title.textContent = `Floor ${fp.floor} Guard Forge`;
    const sub = document.createElement('p');
    sub.className = 'shrine-diegetic-sub';
    sub.textContent = 'The old crossguard cracks away in white heat. Pip’s deeds reshape the steel.';
    header.append(title, sub);

    const centerPlaque = document.createElement('div');
    centerPlaque.className = `guard-forge-plaque guard-forge-plaque--${guardVariant}`;
    centerPlaque.innerHTML =
      `<svg class="guard-forge-sigil" viewBox="0 0 36 36" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${guardSvg}</svg>` +
      `<div class="guard-forge-name">${guardInfo.title}</div>` +
      `<p class="guard-forge-effect">${guardInfo.effect}</p>` +
      `<div class="guard-forge-repair">+${forge?.steelRepaired ?? 4} Pip Steel Reforged</div>`;

    const actions = document.createElement('div');
    actions.className = 'guard-forge-actions';
    const contBtn = document.createElement('button');
    contBtn.type = 'button';
    contBtn.className = 'ending-action-btn ending-action-btn--primary';
    contBtn.dataset.testid = 'btn-forge-continue';
    contBtn.textContent = `Enter Floor ${fp.floor} Map`;
    contBtn.addEventListener('click', () => {
      fp.activeOverlay = 'floor_map';
      this.renderImmediate(this.deps.slice.snapshot());
    });
    actions.appendChild(contBtn);

    frame.append(veil, header, centerPlaque, actions);
    root.appendChild(frame);
    void snap;
    this.uiRoot.appendChild(root);
  }

  private renderRunEnding(snap: SliceSnapshot): void {
    const fp = this.floorProgress;
    const ending = evaluateRunEnding(fp);
    const bgRel =
      ending.kind === 'good'
        ? 'assets/ui/ending_good_bg.jpg'
        : ending.kind === 'evil'
          ? 'assets/ui/ending_evil_bg.jpg'
          : 'assets/ui/ending_mixed_bg.jpg';

    const root = document.createElement('section');
    root.className = 'shrine-diegetic';
    root.dataset.testid = 'run-ending-screen';

    const frame = document.createElement('div');
    frame.className = `shrine-diegetic-frame ending-card-frame ending-card-frame--${ending.kind}`;
    frame.style.backgroundImage = `url('${assetUrl(bgRel)}')`;

    const veil = document.createElement('div');
    veil.className = 'ending-card-veil';

    const header = document.createElement('header');
    header.className = 'shrine-diegetic-header';
    const kicker = document.createElement('div');
    kicker.className = 'ending-card-kicker';
    kicker.textContent = `Final Guard · ${ending.guardTitle}`;
    const title = document.createElement('h2');
    title.className = 'shrine-diegetic-title ending-card-title';
    title.textContent = ending.title;
    header.append(kicker, title);

    const footer = document.createElement('div');
    footer.className = 'ending-card-footer';

    const narration = document.createElement('p');
    narration.className = 'ending-card-narration';
    narration.textContent = ending.narration;

    const epitaph = document.createElement('div');
    epitaph.className = 'ending-card-epitaph';
    epitaph.innerHTML =
      `<span>All 9 Floors Cleared</span>` +
      `<span>Death Notches: <strong>${fp.deathNotches}</strong></span>` +
      `<span>Absorbed Echoes: <strong>${fp.ghostTraits.length}</strong></span>`;

    const row = document.createElement('div');
    row.className = 'guard-forge-actions';
    const againBtn = document.createElement('button');
    againBtn.type = 'button';
    againBtn.className = 'ending-action-btn ending-action-btn--primary';
    againBtn.dataset.testid = 'btn-ending-restart';
    againBtn.textContent = 'Play New Run';
    againBtn.addEventListener('click', () => {
      this.deps.slice.restart();
    });
    const titleBtn = document.createElement('button');
    titleBtn.type = 'button';
    titleBtn.className = 'ending-action-btn';
    titleBtn.dataset.testid = 'btn-ending-title';
    titleBtn.textContent = 'Return to Title';
    titleBtn.addEventListener('click', () => {
      this.deps.onReturnTitle();
    });
    row.append(againBtn, titleBtn);

    footer.append(narration, epitaph, row);
    frame.append(veil, header, footer);
    root.appendChild(frame);
    void snap;
    this.uiRoot.appendChild(root);
  }

  private renderOutcome(snap: SliceSnapshot, kind: 'win' | 'shatter' | 'host_fell'): void {
    const shell = document.createElement('div');
    shell.className = 'diegetic-screen diegetic-screen--center';

    const topRight = document.createElement('div');
    topRight.className = 'hud-corner-tr';
    topRight.appendChild(createGearButton(() => this.deps.onOpenSettings()));

    const panel = document.createElement('div');
    panel.className = `diegetic-outcome diegetic-outcome--${kind}`;
    panel.dataset.testid = kind === 'host_fell' ? 'slice-host-fell' : `slice-${kind}`;

    const heading = document.createElement('h1');
    heading.className = 'diegetic-outcome-title';
    const body = document.createElement('p');
    body.className = 'diegetic-outcome-body';

    if (kind === 'win') {
      heading.textContent = 'VICTORY — PIP ENDURES';
      body.textContent = 'The Grave Goblin falls. The barrow goes deeper.';
    } else if (kind === 'shatter') {
      heading.textContent = 'PIP SHATTERED';
      body.textContent = "Pip's steel reached 0. The blade is broken and the run ends.";
    } else {
      heading.textContent = 'the host fell, Pip remains';
      body.textContent = `${snap.fight?.host.name ?? 'The host'} fell in the crypt, but Pip endures on the stone floor.`;
    }

    const stats = document.createElement('div');
    stats.className = 'diegetic-outcome-stats';
    if (snap.fight) {
      const totalDice = formatBigNum(getTotalPoolCount(snap.fight), 0);
      stats.textContent =
        `Seed ${snap.seed} · Turns ${snap.fight.turn} · Memory Dice ${totalDice}` +
        ` · Pip Steel ${formatBigNum(snap.fight.steel, 0)}/${formatBigNum(snap.fight.maxSteel, 0)}` +
        ` · Host HP ${formatBigNum(snap.fight.hostHp, 0)}/${formatBigNum(snap.fight.hostMaxHp, 0)}`;
    }

    const actions = document.createElement('div');
    actions.className = 'diegetic-outcome-actions';
    const restartBtn = this.makeButton('Restart (Next Seed)', 'btn-slice-restart', () => {
      this.deps.slice.restart();
    }, 'primary');
    restartBtn.dataset.autofocus = 'true';
    const titleBtn = this.makeButton('Return to Title', 'btn-slice-title', () => {
      this.deps.onReturnTitle();
    });
    actions.append(restartBtn, titleBtn);

    panel.append(heading, body, stats);
    if (snap.lastResolution) {
      const lastLine = document.createElement('p');
      lastLine.className = 'diegetic-outcome-log';
      lastLine.textContent = formatLastResolution(snap.lastResolution);
      panel.appendChild(lastLine);
    }
    panel.appendChild(actions);

    shell.append(topRight, panel);
    this.uiRoot.appendChild(shell);
  }

  private makeButton(
    label: string,
    testId: string,
    onClick: () => void,
    variant: 'default' | 'primary' = 'default',
  ): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `diegetic-btn${variant === 'primary' ? ' diegetic-btn--primary' : ''}`;
    btn.dataset.testid = testId;
    btn.textContent = label;
    btn.addEventListener('click', onClick);
    return btn;
  }

  dispose(): void {
    this.floorModeScene?.dispose();
    this.floorModeScene = null;
    if (this.odometerRaf) {
      cancelAnimationFrame(this.odometerRaf);
      this.odometerRaf = 0;
    }
    this.unsubSlice?.();
    this.unsubFlow?.();
    this.unsubAcc?.();
    this.stage.dispose();
    this.layer.removeEventListener('keydown', this.onKeyDown);
    document.body.classList.remove('slice-active');
    this.layer.remove();
  }
}
