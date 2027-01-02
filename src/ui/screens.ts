/**
 * Genre-neutral screens mounted in the DOM HUD layer:
 * Title, Pause, Settings (audio volumes, keybinds, accessibility, fullscreen),
 * Ending, Credits, and the SceneFlow fade curtain.
 */
import type { BootAssetLoader, BootAssetsStatus } from '../assets/boot.ts';
import type { SceneFlow, FlowSnapshot } from '../systems/sceneFlow.ts';
import type { InputManager, InputAction } from '../systems/input.ts';
import { ALL_INPUT_ACTIONS, formatBindingLabel } from '../systems/input.ts';
import type { AudioMixer } from './audioWeb.ts';
import type { AccessibilityStore, ColorblindMode } from '../systems/accessibility.ts';
import type { Telemetry } from '../systems/telemetry.ts';
import type { PerfGuard } from '../dice/perfGuard.ts';
import type { FightHostConfig, HostClassId } from '../game/core/fightContentAdapter.ts';
import { formatBigNum } from '../game/core/bigNum.ts';
import { TitleSceneCanvas } from './titleSceneCanvas.ts';
import {
  DialogManager,
  FocusGroup,
  ToastManager,
  TooltipManager,
  createButton,
  createSelect,
  createSlider,
  createToggle,
} from './uiKit.ts';

type BootScreenSource = Pick<BootAssetLoader, 'status' | 'subscribe'>;

export interface ScreenManagerDeps {
  bootAssets?: BootScreenSource;
  root: HTMLElement;
  flow: SceneFlow;
  input: InputManager;
  audio: AudioMixer;
  accessibility: AccessibilityStore;
  hasContinueSave: () => boolean;
  onStartNew: (hostClass?: HostClassId) => void;
  getPlayableHosts?: () => readonly FightHostConfig[];
  onContinue: () => void;
  onSaveSlot: () => void;
  onToggleFullscreen: () => void;
  getRunStats: () => { tick: number; bounces: number; seed: number };
  onSettingsChange?: (open: boolean) => void;
  telemetry?: Telemetry;
  perfGuard?: PerfGuard;
}

const ACTION_LABELS: Readonly<Record<InputAction, string>> = {
  moveUp: 'Move Up',
  moveDown: 'Move Down',
  moveLeft: 'Move Left',
  moveRight: 'Move Right',
  confirm: 'Confirm',
  cancel: 'Cancel',
  pause: 'Pause',
  primary: 'Primary Action',
  secondary: 'Secondary Action',
};

const COLORBLIND_CHOICES: readonly { value: ColorblindMode; label: string }[] = [
  { value: 'none', label: 'Default' },
  { value: 'protanopia', label: 'Protanopia' },
  { value: 'deuteranopia', label: 'Deuteranopia' },
  { value: 'tritanopia', label: 'Tritanopia' },
  { value: 'high-contrast', label: 'High Contrast' },
];

export class ScreenManager {
  private readonly deps: ScreenManagerDeps;
  private readonly layer: HTMLDivElement;
  private readonly curtain: HTMLDivElement;
  private readonly tooltips: TooltipManager;
  readonly toasts: ToastManager;
  readonly dialogs: DialogManager;

  private activeFocus: FocusGroup | null = null;
  private settingsOpen = false;
  private rebindingAction: InputAction | null = null;
  private rebindCleanup: (() => void) | null = null;
  private unsubFlow: (() => void) | null = null;
  private unsubBoot: (() => void) | null = null;
  private titleScene: TitleSceneCanvas | null = null;
  private renderedScene: { current: FlowSnapshot['current']; transitionCount: number } | null = null;

  constructor(deps: ScreenManagerDeps) {
    this.deps = deps;

    this.layer = document.createElement('div');
    this.layer.className = 'ui-screen-layer';
    deps.root.appendChild(this.layer);

    this.curtain = document.createElement('div');
    this.curtain.className = 'ui-fade-curtain';
    this.curtain.style.opacity = '0';
    deps.root.appendChild(this.curtain);

    this.tooltips = new TooltipManager(deps.root);
    this.toasts = new ToastManager(deps.root);
    this.dialogs = new DialogManager(deps.root);

    // Scene flow also notifies listeners when a fade starts or ends. Keep the mounted
    // screen (and the player's focus) until the scene itself changes.
    this.unsubFlow = deps.flow.subscribe((snap) => {
      const rendered = this.renderedScene;
      if (rendered && rendered.current === snap.current && rendered.transitionCount === snap.transitionCount) {
        this.updateFade();
        return;
      }
      this.render(snap);
    });
    if (deps.bootAssets) {
      this.unsubBoot = deps.bootAssets.subscribe((status) => this.updateBootProgress(status));
    }
    this.render(deps.flow.snapshot());
  }

  get isSettingsOpen(): boolean {
    return this.settingsOpen;
  }

  openSettings(): void {
    this.settingsOpen = true;
    this.deps.onSettingsChange?.(true);
    this.render(this.deps.flow.snapshot());
  }

  closeSettings(): void {
    this.cancelRebind();
    this.settingsOpen = false;
    this.deps.onSettingsChange?.(false);
    this.render(this.deps.flow.snapshot());
  }

  updateFade(): void {
    const alpha = this.deps.flow.alpha;
    this.curtain.style.opacity = alpha > 0.001 ? String(alpha) : '0';
    this.curtain.style.pointerEvents = alpha > 0.05 ? 'auto' : 'none';
  }

  pollGamepadNav(): void {
    if (this.rebindingAction || this.dialogs.isOpen) return;
    if (this.activeFocus && (this.settingsOpen || this.deps.flow.current !== 'game')) {
      this.activeFocus.pollInput(this.deps.input);
    }
  }

  render(snap: FlowSnapshot): void {
    this.renderedScene = { current: snap.current, transitionCount: snap.transitionCount };
    this.cancelRebind();
    this.titleScene?.dispose();
    this.titleScene = null;
    this.activeFocus?.dispose();
    this.activeFocus = null;
    this.layer.replaceChildren();
    this.updateFade();

    if (this.settingsOpen) {
      this.renderSettings();
      return;
    }

    switch (snap.current) {
      case 'boot':
        this.renderBoot();
        break;
      case 'title':
        this.renderTitle();
        break;
      case 'pause':
        this.renderPause();
        break;
      case 'ending':
        this.renderEnding();
        break;
      case 'credits':
        this.renderCredits();
        break;
      case 'game':
        this.layer.dataset.screen = 'game';
        break;
    }
  }

  private mountScreen(name: string, panel: HTMLElement, onCancel?: () => void): void {
    this.layer.dataset.screen = name;
    const backdrop = document.createElement('div');
    backdrop.className = 'ui-screen-backdrop';
    backdrop.appendChild(panel);
    this.layer.appendChild(backdrop);
    this.activeFocus = new FocusGroup({ container: panel, onCancel });
    this.activeFocus.focusFirst();
  }

  private renderBoot(): void {
    const panel = document.createElement('div');
    panel.className = 'ui-panel ui-menu-panel';
    panel.dataset.testid = 'boot-screen';
    const h = document.createElement('h1');
    h.className = 'ui-title';
    h.textContent = 'Loading...';
    panel.appendChild(h);
    if (this.deps.bootAssets) {
      const bar = document.createElement('progress');
      bar.className = 'ui-boot-progress';
      bar.dataset.testid = 'boot-progress';
      bar.max = 1;
      bar.value = 0;
      bar.setAttribute('aria-label', 'Loading assets');
      const text = document.createElement('p');
      text.className = 'ui-boot-progress-text';
      text.dataset.testid = 'boot-progress-text';
      text.setAttribute('role', 'status');
      panel.append(bar, text);
    }
    this.mountScreen('boot', panel);
    if (this.deps.bootAssets) this.updateBootProgress(this.deps.bootAssets.status());
  }

  private updateBootProgress(status: BootAssetsStatus): void {
    const bar = this.layer.querySelector<HTMLProgressElement>('[data-testid="boot-progress"]');
    const text = this.layer.querySelector<HTMLElement>('[data-testid="boot-progress-text"]');
    if (!bar || !text) return;
    bar.value = status.progress;
    const percent = Math.round(status.progress * 100);
    if (status.manifest === 'pending') {
      text.textContent = 'Reading asset list...';
    } else {
      text.textContent = String(status.completed) + ' / ' + String(status.total) + ' assets (' + String(percent) + '%)';
    }
  }

  private renderTitle(): void {
    this.layer.dataset.screen = 'title';

    const shell = document.createElement('div');
    shell.className = 'title-screen-shell';
    shell.dataset.testid = 'title-screen';

    // Animated Pip skyfall + cracking stone + white/purple/green lightning + menacing castle + dark woods
    const titleScene = new TitleSceneCanvas({
      reducedMotion: this.deps.accessibility.get().reducedMotion,
      audioHooks: {
        onSlam: () => {
          this.deps.audio.playTone({ bus: 'sfx', frequency: 88, duration: 0.24, type: 'sawtooth', volume: 0.22 });
          this.deps.audio.playTone({ bus: 'sfx', frequency: 210, duration: 0.14, type: 'triangle', volume: 0.16 });
        },
        onCrack: () => {
          this.deps.audio.playTone({ bus: 'sfx', frequency: 64, duration: 0.3, type: 'square', volume: 0.14 });
        },
      },
    });
    this.titleScene = titleScene;
    shell.appendChild(titleScene.canvas);

    // Subtle top-left title crest leaving the center castle, storm, and falling sword wide open
    const crest = document.createElement('header');
    crest.className = 'title-crest';
    const title = document.createElement('h1');
    title.className = 'title-logo';
    title.textContent = 'PIP';
    const sub = document.createElement('p');
    sub.className = 'title-tagline';
    sub.textContent = 'THE SWORD';
    crest.append(title, sub);
    shell.appendChild(crest);

    // Right-aligned dark-fantasy menu column
    const menu = document.createElement('aside');
    menu.className = 'title-menu-column';

    // --- 1. Start Normal Run by Character ---
    const playSec = document.createElement('section');
    playSec.className = 'title-card';

    const playHeader = document.createElement('div');
    playHeader.className = 'title-card-header';
    playHeader.textContent = 'CHOOSE A VESSEL';
    playSec.appendChild(playHeader);

    const charList = document.createElement('div');
    charList.className = 'title-char-list';

    const hosts = this.deps.getPlayableHosts?.() ?? [];
    const fallbackHosts: { classId: HostClassId; name: string; hp: string; role: string }[] = [
      { classId: 'warrior', name: 'Brannoc', hp: '12', role: 'Strength · Heavy Swing' },
      { classId: 'thief', name: 'Sella', hp: '10', role: 'Agility · Quick Hands' },
      { classId: 'sorceress', name: 'Vesna', hp: '8', role: 'Arcane · Spell Edge' },
    ];

    const roleByClass: Record<HostClassId, string> = {
      warrior: 'Strength · Heavy Swing',
      thief: 'Agility · Quick Hands',
      sorceress: 'Arcane · Spell Edge',
    };
    const portraitByClass: Record<HostClassId, string> = {
      warrior: './assets/ui/portrait_warrior.png',
      thief: './assets/ui/portrait_thief.png',
      sorceress: './assets/ui/portrait_sorceress.png',
    };

    const charEntries =
      hosts.length > 0
        ? hosts
            .filter((h): h is FightHostConfig & { classId: HostClassId } =>
              h.classId === 'warrior' || h.classId === 'thief' || h.classId === 'sorceress',
            )
            .map((h) => ({
              classId: h.classId,
              name: h.name,
              hp: formatBigNum(h.maxHp),
              role: roleByClass[h.classId],
            }))
        : fallbackHosts;

    for (const c of charEntries) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'title-char-btn';
      btn.dataset.testid = `btn-start-${c.classId}`;

      const img = document.createElement('img');
      img.className = 'title-char-portrait';
      img.src = portraitByClass[c.classId];
      img.alt = c.name;

      const info = document.createElement('span');
      info.className = 'title-char-info';

      const nameRow = document.createElement('span');
      nameRow.className = 'title-char-name';
      nameRow.textContent = `${c.name} `;

      const classTag = document.createElement('span');
      classTag.className = 'title-char-class';
      classTag.textContent = c.classId.toUpperCase();
      nameRow.appendChild(classTag);

      const metaRow = document.createElement('span');
      metaRow.className = 'title-char-meta';
      metaRow.textContent = `${c.role} · ${c.hp} HP`;

      info.append(nameRow, metaRow);
      btn.append(img, info);

      btn.addEventListener('click', () => {
        this.deps.audio.playTone({ bus: 'ui', frequency: 520, duration: 0.08 });
        this.deps.onStartNew(c.classId);
      });
      charList.appendChild(btn);
    }

    const utilRow = document.createElement('div');
    utilRow.className = 'title-util-row';

    const startDefaultBtn = createButton({
      label: 'Host Select',
      variant: 'primary',
      tooltip: 'Start a new run at the host selection screen',
      testId: 'btn-start',
      onClick: () => {
        this.deps.audio.playTone({ bus: 'ui', frequency: 520, duration: 0.08 });
        this.deps.onStartNew();
      },
    });
    startDefaultBtn.classList.add('title-mini-btn');

    const continueBtn = createButton({
      label: 'Continue',
      disabled: !this.deps.hasContinueSave(),
      tooltip: 'Load the most recent saved slot',
      testId: 'btn-continue',
      onClick: () => {
        this.deps.audio.playTone({ bus: 'ui', frequency: 480, duration: 0.08 });
        this.deps.onContinue();
      },
    });
    continueBtn.classList.add('title-mini-btn');

    utilRow.append(startDefaultBtn, continueBtn);
    playSec.append(charList, utilRow);

    // --- 2. Spike Tests Launcher ---
    const spikeSec = document.createElement('section');
    spikeSec.className = 'title-card title-card--spikes';

    const spikeHeader = document.createElement('div');
    spikeHeader.className = 'title-card-header';
    spikeHeader.textContent = 'SPIKE TESTS';
    spikeSec.appendChild(spikeHeader);

    const spikeGrid = document.createElement('div');
    spikeGrid.className = 'title-spike-grid';

    const spikes: readonly { id: string; label: string; query: string; desc: string }[] = [
      { id: 'hydra', label: 'Hydra Dune Lab', query: '?spike=hydra', desc: 'Side-view 3-tier baked polyhedral dune scaling' },
      { id: 'dice', label: '3-Tier Dice Spike', query: '?spike=dice', desc: 'Rapier3D + instanced WebGL2 dice sandbox' },
      { id: 'rig-warrior', label: 'Warrior Rig', query: '?spike=rig&character=warrior', desc: 'Warrior GodModeAI & hybrid animation viewer' },
      { id: 'rig-sorceress', label: 'Sorceress Rig', query: '?spike=rig&character=sorceress', desc: 'Sorceress GodModeAI & hybrid animation viewer' },
      { id: 'dicebench', label: 'Physics Bench', query: '?spike=dicebench', desc: 'Headless dice physics benchmark harness' },
    ];

    for (const sp of spikes) {
      const btn = createButton({
        label: sp.label,
        tooltip: sp.desc,
        testId: `btn-spike-${sp.id}`,
        onClick: () => {
          this.deps.audio.playTone({ bus: 'ui', frequency: 460, duration: 0.06 });
          window.location.assign(sp.query);
        },
      });
      btn.classList.add('title-spike-btn');
      spikeGrid.appendChild(btn);
    }
    spikeSec.appendChild(spikeGrid);

    // --- 3. Footer actions (Settings, Credits, Replay Slam) ---
    const footRow = document.createElement('div');
    footRow.className = 'title-foot-row';

    const settingsBtn = createButton({
      label: 'Settings',
      tooltip: 'Audio, keybinds, accessibility, and display options',
      testId: 'btn-settings',
      onClick: () => {
        this.deps.audio.playTone({ bus: 'ui', frequency: 440, duration: 0.06 });
        this.openSettings();
      },
    });
    settingsBtn.classList.add('title-foot-btn');

    const creditsBtn = createButton({
      label: 'Credits',
      tooltip: 'View engine & systems credits',
      testId: 'btn-credits',
      onClick: () => {
        this.deps.audio.playTone({ bus: 'ui', frequency: 400, duration: 0.06 });
        this.deps.flow.transition('credits');
      },
    });
    creditsBtn.classList.add('title-foot-btn');

    const replayBtn = createButton({
      label: 'Replay Slam',
      tooltip: 'Replay Pip falling from the sky',
      testId: 'btn-replay-slam',
      onClick: () => {
        titleScene.replayDrop();
      },
    });
    replayBtn.classList.add('title-foot-btn');

    footRow.append(settingsBtn, creditsBtn, replayBtn);

    menu.append(playSec, spikeSec, footRow);
    shell.appendChild(menu);

    this.layer.appendChild(shell);
    this.activeFocus = new FocusGroup({ container: menu });
    this.activeFocus.focusFirst();
  }

  private renderPause(): void {
    const panel = document.createElement('div');
    panel.className = 'ui-panel ui-menu-panel';
    panel.dataset.testid = 'pause-screen';

    const heading = document.createElement('h2');
    heading.className = 'ui-heading';
    heading.textContent = 'Paused';

    const nav = document.createElement('div');
    nav.className = 'ui-menu-stack';

    nav.append(
      createButton({
        label: 'Resume',
        variant: 'primary',
        testId: 'btn-resume',
        onClick: () => {
          this.deps.audio.playTone({ bus: 'ui', frequency: 520, duration: 0.06 });
          this.deps.flow.transition('game', { instant: true });
        },
      }),
      createButton({
        label: 'Settings',
        testId: 'btn-pause-settings',
        onClick: () => this.openSettings(),
      }),
      createButton({
        label: 'Save Slot 1',
        testId: 'btn-save-slot',
        onClick: () => {
          this.deps.onSaveSlot();
          this.toasts.show('Saved to Slot 1', 'success');
        },
      }),
      createButton({
        label: 'End Run',
        testId: 'btn-end-run',
        onClick: () => {
          this.deps.telemetry?.runEnd('quit');
          this.deps.flow.transition('ending');
        },
      }),
      createButton({
        label: 'Return to Title',
        variant: 'danger',
        testId: 'btn-return-title',
        onClick: () => {
          this.deps.telemetry?.runEnd('abandoned');
          this.deps.flow.transition('title');
        },
      }),
    );

    panel.append(heading, nav);
    this.mountScreen('pause', panel, () => {
      this.deps.flow.transition('game', { instant: true });
    });
  }

  private renderEnding(): void {
    const stats = this.deps.getRunStats();
    const panel = document.createElement('div');
    panel.className = 'ui-panel ui-menu-panel';
    panel.dataset.testid = 'ending-screen';

    const heading = document.createElement('h2');
    heading.className = 'ui-heading';
    heading.textContent = 'Run Complete';

    const summary = document.createElement('p');
    summary.className = 'ui-body';
    summary.textContent = `Seed ${stats.seed} · Ticks ${stats.tick} · Bounces ${stats.bounces}`;

    const nav = document.createElement('div');
    nav.className = 'ui-menu-stack';

    nav.append(
      createButton({
        label: 'Play Again',
        variant: 'primary',
        testId: 'btn-play-again',
        onClick: () => {
          this.deps.telemetry?.runEnd('complete');
          this.deps.onStartNew();
        },
      }),
      createButton({
        label: 'Credits',
        testId: 'btn-ending-credits',
        onClick: () => this.deps.flow.transition('credits'),
      }),
      createButton({
        label: 'Title Screen',
        testId: 'btn-ending-title',
        onClick: () => this.deps.flow.transition('title'),
      }),
    );

    panel.append(heading, summary, nav);
    this.mountScreen('ending', panel, () => this.deps.flow.transition('title'));
  }

  private renderCredits(): void {
    const panel = document.createElement('div');
    panel.className = 'ui-panel ui-menu-panel';
    panel.dataset.testid = 'credits-screen';

    const heading = document.createElement('h2');
    heading.className = 'ui-heading';
    heading.textContent = 'Credits';

    const body = document.createElement('p');
    body.className = 'ui-body';
    body.textContent = 'Reusable game systems harness: scene flow, input, UI kit, WebAudio mixer, camera, motion, particles, game feel, accessibility, and versioned save slots.';

    const privacy = document.createElement('p');
    privacy.className = 'ui-body';
    privacy.dataset.testid = 'credits-privacy';
    privacy.textContent = this.deps.telemetry?.networkAllowed
      ? 'This game sends anonymous gameplay stats (scenes reached, runs, errors, session length) to help improve it. No names, accounts, IP addresses or device fingerprints are collected. You can turn this off in Settings.'
      : 'Anonymous gameplay stats are not sent anywhere in this build. You can change the telemetry setting at any time in Settings.';

    const nav = document.createElement('div');
    nav.className = 'ui-menu-stack';
    nav.append(
      createButton({
        label: 'Back to Title',
        variant: 'primary',
        testId: 'btn-credits-back',
        onClick: () => this.deps.flow.transition('title'),
      }),
    );

    panel.append(heading, body, privacy, nav);
    this.mountScreen('credits', panel, () => this.deps.flow.transition('title'));
  }

  private renderSettings(): void {
    const panel = document.createElement('div');
    panel.className = 'ui-panel ui-settings-panel';
    panel.dataset.testid = 'settings-screen';

    const header = document.createElement('div');
    header.className = 'ui-settings-header';
    const heading = document.createElement('h2');
    heading.className = 'ui-heading';
    heading.textContent = 'Settings';
    const closeBtn = createButton({
      label: 'Back',
      variant: 'primary',
      testId: 'btn-settings-back',
      onClick: () => this.closeSettings(),
    });
    header.append(heading, closeBtn);

    const grid = document.createElement('div');
    grid.className = 'ui-settings-grid';

    // --- Audio section ---
    const audioSec = document.createElement('section');
    audioSec.className = 'ui-section';
    const audioH = document.createElement('h3');
    audioH.className = 'ui-section-title';
    audioH.textContent = 'Audio';
    audioSec.appendChild(audioH);

    const audioSettings = this.deps.audio.model.getSettings();
    audioSec.append(
      createSlider({
        label: 'Master',
        min: 0,
        max: 1,
        step: 0.05,
        value: audioSettings.master,
        testId: 'slider-master',
        onChange: (v) => this.deps.audio.model.setVolume('master', v),
      }).row,
      createSlider({
        label: 'Music',
        min: 0,
        max: 1,
        step: 0.05,
        value: audioSettings.music,
        testId: 'slider-music',
        onChange: (v) => this.deps.audio.model.setVolume('music', v),
      }).row,
      createSlider({
        label: 'SFX',
        min: 0,
        max: 1,
        step: 0.05,
        value: audioSettings.sfx,
        testId: 'slider-sfx',
        onChange: (v) => this.deps.audio.model.setVolume('sfx', v),
      }).row,
      createSlider({
        label: 'UI',
        min: 0,
        max: 1,
        step: 0.05,
        value: audioSettings.ui,
        testId: 'slider-ui',
        onChange: (v) => this.deps.audio.model.setVolume('ui', v),
      }).row,
      createToggle({
        label: 'Mute All',
        checked: audioSettings.muted,
        testId: 'toggle-mute',
        onChange: (checked) => this.deps.audio.model.setMuted(checked),
      }).row,
      createButton({
        label: 'Test Sound',
        testId: 'btn-test-sound',
        onClick: () => {
          this.deps.audio.playTone({ bus: 'sfx', frequency: 587, duration: 0.14, duckMusic: true });
          this.toasts.show('Played test tone on SFX bus', 'info', 1400);
        },
      }),
    );

    // --- Accessibility & Display section ---
    const accessSec = document.createElement('section');
    accessSec.className = 'ui-section';
    const accessH = document.createElement('h3');
    accessH.className = 'ui-section-title';
    accessH.textContent = 'Accessibility & Display';
    accessSec.appendChild(accessH);

    const acc = this.deps.accessibility.get();
    accessSec.append(
      createToggle({
        label: 'Reduced Motion',
        checked: acc.reducedMotion,
        tooltip: 'Disables camera shake, flashes, hit-pause, and fade animations',
        testId: 'toggle-reduced-motion',
        onChange: (checked) => this.deps.accessibility.update({ reducedMotion: checked }),
      }).row,
      createSelect<ColorblindMode>({
        label: 'Color Palette',
        value: acc.colorblindMode,
        choices: COLORBLIND_CHOICES,
        tooltip: 'Colorblind-safe neutral UI & indicator palette',
        testId: 'select-colorblind',
        onChange: (mode) => this.deps.accessibility.update({ colorblindMode: mode }),
      }).row,
      createSlider({
        label: 'UI Scale',
        min: 0.7,
        max: 1.3,
        step: 0.05,
        value: acc.uiScale,
        format: (v) => `${Math.round(v * 100)}%`,
        testId: 'slider-ui-scale',
        onChange: (v) => this.deps.accessibility.update({ uiScale: v }),
      }).row,
      createSlider({
        label: 'Text Scale',
        min: 0.75,
        max: 1.75,
        step: 0.05,
        value: acc.textScale,
        format: (v) => `${Math.round(v * 100)}%`,
        testId: 'slider-text-scale',
        onChange: (v) => this.deps.accessibility.update({ textScale: v }),
      }).row,
      createToggle({
        label: 'High-Contrast Focus',
        checked: acc.highContrastFocus,
        testId: 'toggle-focus-ring',
        onChange: (checked) => this.deps.accessibility.update({ highContrastFocus: checked }),
      }).row,
      createButton({
        label: 'Toggle Fullscreen',
        testId: 'btn-fullscreen',
        onClick: () => this.deps.onToggleFullscreen(),
      }),
    );

    if (this.deps.perfGuard) {
      const pg = this.deps.perfGuard;
      const pgSettings = pg.getSettings();
      accessSec.append(
        createToggle({
          label: 'Auto Performance Guard',
          checked: pgSettings.enabled,
          tooltip: 'Automatically lowers the hero-die cap when frame time exceeds the target budget',
          testId: 'toggle-perf-guard',
          onChange: (checked) => pg.updateSettings({ enabled: checked }),
        }).row,
        createSlider({
          label: 'Frame Budget (ms)',
          min: 16,
          max: 50,
          step: 1,
          value: pgSettings.targetFrameMs,
          format: (v) => Math.round(v) + ' ms',
          testId: 'slider-perf-target-ms',
          onChange: (v) => pg.updateSettings({ targetFrameMs: v }),
        }).row,
      );
    }


    // --- Keybinds section ---
    const keysSec = document.createElement('section');
    keysSec.className = 'ui-section ui-section--wide';
    const keysH = document.createElement('h3');
    keysH.className = 'ui-section-title';
    keysH.textContent = 'Keybinds';
    keysSec.appendChild(keysH);

    const keyGrid = document.createElement('div');
    keyGrid.className = 'ui-keybind-list';
    const bindings = this.deps.input.getBindings();

    for (const action of ALL_INPUT_ACTIONS) {
      const row = document.createElement('div');
      row.className = 'ui-control-row';
      const lbl = document.createElement('span');
      lbl.className = 'ui-control-label';
      lbl.textContent = ACTION_LABELS[action];

      const primary = bindings[action].find((b) => b.device === 'keyboard') ?? bindings[action][0];
      const btn = createButton({
        label: primary ? formatBindingLabel(primary) : 'Unbound',
        testId: `keybind-${action}`,
        tooltip: 'Click and press a key to rebind',
        onClick: () => this.beginRebind(action, btn),
      });
      row.append(lbl, btn);
      keyGrid.appendChild(row);
    }

    const resetKeysBtn = createButton({
      label: 'Reset Keybinds',
      testId: 'btn-reset-keybinds',
      onClick: () => {
        this.deps.input.resetBindings();
        this.toasts.show('Keybinds reset to defaults', 'info');
        this.render(this.deps.flow.snapshot());
      },
    });
    keysSec.append(keyGrid, resetKeysBtn);

    // --- Privacy section ---
    const telemetry = this.deps.telemetry;
    if (telemetry) {
      const privacySec = document.createElement('section');
      privacySec.className = 'ui-section';
      const privacyH = document.createElement('h3');
      privacyH.className = 'ui-section-title';
      privacyH.textContent = 'Privacy';
      privacySec.appendChild(privacyH);
      privacySec.appendChild(
        createToggle({
          label: 'Share anonymous gameplay stats',
          checked: telemetry.playerEnabled,
          tooltip: 'Scenes reached, runs, errors and session length. No personal data. Turn off to stop all telemetry.',
          testId: 'toggle-telemetry',
          onChange: (checked) => telemetry.setPlayerEnabled(checked),
        }).row,
      );
      grid.append(audioSec, accessSec);
      grid.appendChild(privacySec);
      grid.appendChild(keysSec);
      panel.append(header, grid);
      this.mountScreen('settings', panel, () => this.closeSettings());
      return;
    }
    grid.append(audioSec, accessSec, keysSec);
    panel.append(header, grid);
    this.mountScreen('settings', panel, () => this.closeSettings());
  }

  private beginRebind(action: InputAction, btn: HTMLButtonElement): void {
    this.cancelRebind();
    this.rebindingAction = action;
    btn.textContent = 'Press key...';
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.code === 'Escape') {
        this.cancelRebind();
        this.render(this.deps.flow.snapshot());
        return;
      }
      this.deps.input.setPrimaryKeyboardBinding(action, e.code);
      this.cancelRebind();
      this.toasts.show(`Rebound ${ACTION_LABELS[action]} to ${e.code}`, 'success');
      this.render(this.deps.flow.snapshot());
    };
    window.addEventListener('keydown', onKey, { capture: true });
    this.rebindCleanup = () => window.removeEventListener('keydown', onKey, { capture: true });
  }

  private cancelRebind(): void {
    this.rebindCleanup?.();
    this.rebindCleanup = null;
    this.rebindingAction = null;
  }

  dispose(): void {
    this.cancelRebind();
    this.titleScene?.dispose();
    this.titleScene = null;
    this.unsubFlow?.();
    this.unsubBoot?.();
    this.activeFocus?.dispose();
    this.tooltips.dispose();
    this.toasts.dispose();
    this.dialogs.dispose();
    this.layer.remove();
    this.curtain.remove();
  }
}
