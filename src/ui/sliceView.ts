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
    const notchTag = this.floorProgress.deathNotches > 0 ? ` · ☠${this.floorProgress.deathNotches}` : '';
    const guardTag = this.floorProgress.guardId !== 'guard_plain' ? ` · ${guardInfo.icon}${guardInfo.title}` : '';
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
      ghostPill.textContent = `👻×${this.floorProgress.ghostTraits.length}`;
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

    const intentAmt = document.createElement('span');
    intentAmt.className = 'diegetic-intent-amount';
    intentAmt.textContent = formatBigNum(fight.intent.amount, 0);

    const intentText = document.createElement('div');
    intentText.className = 'diegetic-intent-label';
    intentText.textContent = `${fight.intent.name} ${formatBigNum(fight.intent.amount, 0)}`;

    const intentTarget = document.createElement('div');
    intentTarget.className = 'diegetic-intent-target';
    intentTarget.textContent = fight.enemy.target === 'steel' ? 'HITS PIP STEEL' : 'TARGETS HOST';

    const glyphWrap = document.createElement('div');
    glyphWrap.className = 'diegetic-intent-glyph-wrap';
    glyphWrap.append(intentImg, intentAmt);

    intentBox.append(glyphWrap, intentText, intentTarget);
    enemyAnchor.append(enemyTitle, enemyBar, intentBox);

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
      const castBtn = this.makeButton(this.castInProgress ? 'Casting…' : '⚔ Cast Dice', 'btn-cast', () => {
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
        monoBtn.textContent = used ? '🪨 USED' : armed ? '🪨 ARMED ×2' : '🪨 MONOLITH ×2';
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
        const facesText = isHydra ? `🐍 d${formatBigNum(die.faces, 0)}` : `d${formatBigNum(die.faces, 0)}`;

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
        faceVal.textContent = isHydra ? '🐍' : facesText;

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
      `<span class="diegetic-bag-icon">🎒</span>` +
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
          : `Stored in bag: ${hydraInBag > 0 ? `${hydraInBag}× 🐍 Hydra d6 · ` : ''}${stdInBag}× d6`;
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
        const valText = die.rolledValue ? formatBigNum(die.rolledValue, 0) : isHydra ? '🐍' : '?';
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
          rrBtn.textContent = isSelected ? '✓' : '↻';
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
    const panel = document.createElement('section');
    panel.className = 'run-overlay-panel run-overlay-panel--floor-mode';
    panel.dataset.testid = 'floor-mode-screen';

    const title = document.createElement('h2');
    title.className = 'run-overlay-title';
    title.textContent = '☠ FLOOR MODE — NO HOST';

    const trait = fp.lastFallenTrait;
    const sub = document.createElement('p');
    sub.className = 'run-overlay-sub';
    sub.innerHTML =
      `<strong>${fp.lastFallenHostName ?? 'Your host'}</strong> fell in Room ${fp.currentRoomIndex}. ` +
      `Pip clangs to the muddy earth — room loot lost, but Pip keeps all Dice & Runes!`;

    const notchBanner = document.createElement('div');
    notchBanner.className = 'run-notch-banner';
    notchBanner.innerHTML =
      `<span>☠ Death Notches: <strong>${fp.deathNotches}</strong></span>` +
      (trait
        ? `<span>👻 Absorbed: <strong>${trait.name} (${trait.tier.toUpperCase()} ×${trait.stacks})</strong> — ${trait.summary}</span>`
        : '');

    const prompt = document.createElement('div');
    prompt.className = 'run-map-meta';
    prompt.textContent = 'Three strangers approach the fallen blade. Flash your runes to claim a new vessel:';

    const grid = document.createElement('div');
    grid.className = 'run-choice-grid';

    const portraitByClass: Record<'warrior' | 'thief' | 'sorceress', string> = {
      warrior: assetUrl('assets/ui/portrait_warrior.png'),
      thief: assetUrl('assets/ui/portrait_thief.png'),
      sorceress: assetUrl('assets/ui/portrait_sorceress.png'),
    };

    for (const cand of fp.floorModeCandidates) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'run-choice-card run-choice-card--whisper';
      card.dataset.testid = `floor-mode-pick-${cand.classId}`;
      card.innerHTML =
        `<span class="run-choice-tag">${cand.classId.toUpperCase()} · LV.${cand.level} · ${cand.maxHp} HP</span>` +
        `<img class="run-cand-portrait" src="${portraitByClass[cand.classId]}" alt="${cand.name}" />` +
        `<span class="run-choice-name">${cand.name}</span>` +
        `<span class="run-choice-desc">🧭 ${cand.driveLabel} · Ego ${cand.ego}<br/>👻 If lost: ${cand.ghostPreview}</span>`;
      card.addEventListener('click', () => {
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
      grid.appendChild(card);
    }

    panel.append(title, sub, notchBanner, prompt, grid);
    void snap;
    this.uiRoot.appendChild(panel);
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
    const panel = document.createElement('section');
    panel.className = 'run-overlay-panel';
    panel.dataset.testid = 'rune-reward-screen';

    const title = document.createElement('h2');
    title.className = 'run-overlay-title';
    title.textContent = `ROOM ${this.floorProgress.currentRoomIndex} CLEARED — SOCKET A RUNE`;

    const sub = document.createElement('p');
    sub.className = 'run-overlay-sub';
    sub.textContent = 'Energy flows Pommel → Crossguard → Edge → Tip. Choose 1 of 3 runes to etch into Pip.';

    const lvl = this.floorProgress.lastLevelUp;
    let lvlBanner: HTMLElement | null = null;
    if (lvl) {
      lvlBanner = document.createElement('div');
      lvlBanner.className = `run-level-banner${lvl.levelsGained > 0 ? ' run-level-banner--up' : ''}`;
      lvlBanner.textContent =
        lvl.levelsGained > 0
          ? `⬆ LEVEL UP! ${lvl.hostName} reached Lv.${lvl.newLevel} (+${lvl.xpGained} XP · +${lvl.hpGained} Max HP${lvl.handSizeBonus ? ' · +1 HAND SIZE!' : ''})`
          : `${lvl.hostName} gained +${lvl.xpGained} XP (Lv.${lvl.newLevel} · ${this.floorProgress.hostXp}/${this.floorProgress.hostXpToNext})`;
    }

    const grid = document.createElement('div');
    grid.className = 'run-choice-grid';

    for (const rune of this.floorProgress.offeredRunes) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'run-choice-card';
      card.dataset.testid = `rune-pick-${rune.id}`;
      card.innerHTML =
        `<span class="run-choice-tag">${rune.socket.toUpperCase()} SOCKET</span>` +
        `<span class="run-choice-icon">${rune.icon}</span>` +
        `<span class="run-choice-name">${rune.name}</span>` +
        `<span class="run-choice-desc">${rune.summary}</span>`;
      card.addEventListener('click', () => {
        this.applySocketedRune(rune);
        this.floorProgress.currentRoomIndex += 1;
        this.floorProgress.activeOverlay = 'floor_map';
        this.renderImmediate(this.deps.slice.snapshot());
      });
      grid.appendChild(card);
    }

    const skipBtn = this.makeButton('Skip Rune → Open Map', 'btn-skip-rune', () => {
      this.floorProgress.currentRoomIndex += 1;
      this.floorProgress.activeOverlay = 'floor_map';
      this.renderImmediate(snap);
    });
    skipBtn.classList.add('run-secondary-btn');

    if (lvlBanner) {
      panel.append(title, sub, lvlBanner, this.renderBladeSocketsBar(), grid, skipBtn);
    } else {
      panel.append(title, sub, this.renderBladeSocketsBar(), grid, skipBtn);
    }
    this.uiRoot.appendChild(panel);
  }

  private applySocketedRune(rune: BladeRuneDef): void {
    this.floorProgress.sockets[rune.socket] = rune;
    const eff = rune.immediateEffect;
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
      `<span class="diegetic-map-vitals">🔮 ${fp.willpower}/${fp.maxWillpower} · 👁 ${fp.suspicion}/${fp.maxSuspicion}</span>`;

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

    const iconForKind = (kind: FloorMapOption['kind']): string =>
      kind === 'campfire' ? '🔥' : kind === 'shrine' ? '⛩' : kind === 'boss' ? '👑' : kind === 'elite' ? '💀' : '⚔';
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
      const opts = getRoomOptionsForStep(step, fp.floor);
      const isCleared = fp.clearedRooms.includes(step);
      const isCurrent = step === fp.currentRoomIndex;

      for (const opt of opts) {
        const key = `${step}${opt.branch}`;
        const pos = nodePos[key];
        if (!pos) continue;

        const isHostChoice = isCurrent && opt.branch === preferredBranch;
        const isWhisperChoice = isCurrent && !isHostChoice;
        const canWhisper = fp.willpower > 0;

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
            ? `${opt.title} (Whisper: -1 WP, +1 Susp)`
            : opt.title;

        const glyph = document.createElement('span');
        glyph.className = 'diegetic-map-glyph';
        glyph.textContent = isCleared ? '✓' : iconForKind(opt.kind);

        const lbl = document.createElement('span');
        lbl.className = 'diegetic-map-lbl';
        lbl.textContent = isWhisperChoice ? `🔮 ${shortLabelForKind(opt)}` : shortLabelForKind(opt);

        btn.append(glyph, lbl);

        if (isCurrent) {
          btn.addEventListener('click', () => {
            if (isWhisperChoice) {
              if (fp.willpower <= 0) return;
              fp.willpower = Math.max(0, fp.willpower - 1);
              fp.suspicion = Math.min(fp.maxSuspicion, fp.suspicion + 1);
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
    const panel = document.createElement('section');
    panel.className = 'run-overlay-panel';
    panel.dataset.testid = 'campfire-screen';

    const title = document.createElement('h2');
    title.className = 'run-overlay-title';
    title.textContent = '🔥 SMOLDERING CAMPFIRE';

    const sub = document.createElement('p');
    sub.className = 'run-overlay-sub';
    sub.textContent = 'Campfires mend flesh, never Pip’s Steel. Rest your vessel or temper your dice.';

    const grid = document.createElement('div');
    grid.className = 'run-choice-grid';

    const restCard = document.createElement('button');
    restCard.type = 'button';
    restCard.className = 'run-choice-card';
    restCard.innerHTML =
      `<span class="run-choice-tag">MEND HOST</span>` +
      `<span class="run-choice-icon">❤</span>` +
      `<span class="run-choice-name">Bind Wounds</span>` +
      `<span class="run-choice-desc">Restore +6 Host HP (Pip’s Steel stays unchanged).</span>`;
    restCard.addEventListener('click', () => {
      this.deps.slice.applyRunBonuses({ healHost: 6 });
      this.finishNonCombatRoom();
    });

    const temperCard = document.createElement('button');
    temperCard.type = 'button';
    temperCard.className = 'run-choice-card';
    temperCard.innerHTML =
      `<span class="run-choice-tag">FORGE DICE</span>` +
      `<span class="run-choice-icon">🎲</span>` +
      `<span class="run-choice-name">Temper the Bag</span>` +
      `<span class="run-choice-desc">Add +1 face to every die in your Bag and restore +1 Willpower.</span>`;
    temperCard.addEventListener('click', () => {
      this.deps.slice.applyRunBonuses({ addFacesAllDice: 1 });
      this.floorProgress.willpower = Math.min(this.floorProgress.maxWillpower, this.floorProgress.willpower + 1);
      this.finishNonCombatRoom();
    });

    grid.append(restCard, temperCard);
    panel.append(title, sub, grid);
    void snap;
    this.uiRoot.appendChild(panel);
  }

  private renderShrine(snap: SliceSnapshot): void {
    const panel = document.createElement('section');
    panel.className = 'run-overlay-panel';
    panel.dataset.testid = 'shrine-screen';

    const title = document.createElement('h2');
    title.className = 'run-overlay-title';
    title.textContent = '⛩ SHRINE OF MERCY';

    const sub = document.createElement('p');
    sub.className = 'run-overlay-sub';
    sub.textContent = 'A weathered stone altar asks what kind of blade Pip will become.';

    const grid = document.createElement('div');
    grid.className = 'run-choice-grid';

    const goodCard = document.createElement('button');
    goodCard.type = 'button';
    goodCard.className = 'run-choice-card run-choice-card--drive';
    goodCard.innerHTML =
      `<span class="run-choice-tag">VOW (+1 ALIGNMENT)</span>` +
      `<span class="run-choice-icon">✝</span>` +
      `<span class="run-choice-name">Mercy Offering</span>` +
      `<span class="run-choice-desc">Spend 25% of Pip’s dice to fully heal your Host and calm Suspicion (−1).</span>`;
    goodCard.addEventListener('click', () => {
      this.deps.slice.applyRunBonuses({ spendDiceFraction: 0.25, healHostFull: true });
      this.floorProgress.alignment = Math.min(10, this.floorProgress.alignment + 1);
      this.floorProgress.suspicion = Math.max(0, this.floorProgress.suspicion - 1);
      this.finishNonCombatRoom();
    });

    const evilCard = document.createElement('button');
    evilCard.type = 'button';
    evilCard.className = 'run-choice-card run-choice-card--whisper';
    evilCard.innerHTML =
      `<span class="run-choice-tag">DEVOUR (−1 ALIGNMENT)</span>` +
      `<span class="run-choice-icon">🩸</span>` +
      `<span class="run-choice-name">Blood Tithe</span>` +
      `<span class="run-choice-desc">Bleed your Host to half HP to multiply your Dice Bag by ×1.5!</span>`;
    evilCard.addEventListener('click', () => {
      this.deps.slice.applyRunBonuses({ bleedHostHalf: true, multiplyDiceFraction: 0.5 });
      this.floorProgress.alignment = Math.max(-10, this.floorProgress.alignment - 1);
      this.finishNonCombatRoom();
    });

    grid.append(goodCard, evilCard);
    panel.append(title, sub, grid);
    void snap;
    this.uiRoot.appendChild(panel);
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
    title.textContent = `👑 FLOOR ${fp.floor} CLEARED — ${act.name.toUpperCase()}`;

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
      `<span>⚔ Guard: <strong>${getGuardDisplay(fp.guardId).title}</strong></span>` +
      `<span>⚖ ${alignmentLabel(fp.alignment)}</span>` +
      `<span>☠ Notches: <strong>${fp.deathNotches}</strong></span>` +
      `<span>👻 Ghost Traits: <strong>${fp.ghostTraits.length}</strong></span>`;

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

    const panel = document.createElement('section');
    panel.className = 'run-overlay-panel';
    panel.dataset.testid = 'guard-forge-screen';

    const title = document.createElement('h2');
    title.className = 'run-overlay-title';
    title.textContent = `⚒ FLOOR ${fp.floor} GUARD FORGE`;

    const sub = document.createElement('p');
    sub.className = 'run-overlay-sub';
    sub.textContent = 'The old crossguard cracks away in white heat. Pip’s alignment reshapes the steel:';

    const card = document.createElement('div');
    card.className = 'run-choice-card run-choice-card--drive';
    card.style.maxWidth = '460px';
    card.innerHTML =
      `<span class="run-choice-tag">${alignmentLabel(fp.alignment).toUpperCase()}</span>` +
      `<span class="run-choice-icon">${guardInfo.icon}</span>` +
      `<span class="run-choice-name">${guardInfo.title}</span>` +
      `<span class="run-choice-desc">${guardInfo.effect}<br/>⚒ +${forge?.steelRepaired ?? 4} Pip Steel Repaired!</span>`;

    const contBtn = this.makeButton(`Enter Floor ${fp.floor} Map →`, 'btn-forge-continue', () => {
      fp.activeOverlay = 'floor_map';
      this.renderImmediate(this.deps.slice.snapshot());
    }, 'primary');
    contBtn.classList.add('diegetic-btn--hero');

    panel.append(title, sub, card, contBtn);
    void snap;
    this.uiRoot.appendChild(panel);
  }

  private renderRunEnding(snap: SliceSnapshot): void {
    const fp = this.floorProgress;
    const ending = evaluateRunEnding(fp);

    const panel = document.createElement('section');
    panel.className = 'run-overlay-panel';
    panel.dataset.testid = 'run-ending-screen';

    const title = document.createElement('h2');
    title.className = 'run-overlay-title';
    title.textContent = ending.title;

    const sub = document.createElement('p');
    sub.className = 'run-overlay-sub';
    sub.textContent = ending.narration;

    const stats = document.createElement('div');
    stats.className = 'run-map-meta';
    stats.innerHTML =
      `<span>👑 All 9 Floors Cleared</span>` +
      `<span>⚔ Final Guard: <strong>${ending.guardTitle}</strong></span>` +
      `<span>⚖ ${alignmentLabel(fp.alignment)}</span>` +
      `<span>☠ Death Notches: <strong>${fp.deathNotches}</strong></span>`;

    const row = document.createElement('div');
    row.style.cssText = 'display:flex;gap:10px;margin-top:6px;';
    const againBtn = this.makeButton('Play New Run', 'btn-ending-restart', () => {
      this.deps.slice.restart();
    }, 'primary');
    const titleBtn = this.makeButton('Return to Title', 'btn-ending-title', () => {
      this.deps.onReturnTitle();
    });
    row.append(againBtn, titleBtn);

    panel.append(title, sub, stats, this.renderBladeSocketsBar(), row);
    void snap;
    this.uiRoot.appendChild(panel);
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
