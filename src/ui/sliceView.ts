/**
 * Playable DOM view for the first fight slice (ENG-05) of PIP — the Sword.
 *
 * Mounts inside #ui-overlay and displays only when SceneFlow is in `game` and
 * Settings is closed. Supports both mouse and keyboard play for:
 *   host_pick -> fight (roll / reroll / attack & parry trays / commit) -> win | shatter | host_fell -> restart
 */
import type { SceneFlow } from '../systems/sceneFlow.ts';
import type { SliceLoop, SliceSnapshot } from '../systems/sliceLoop.ts';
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
  isSettingsOpen: () => boolean;
  onPause: () => void;
  onReturnTitle: () => void;
}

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
  return assetUrl(`assets/art/${classId}/head.png`);
}

function formatLastResolution(res: TurnResolution): string {
  const dmg = formatBigNum(res.attackDamage, 0);
  const heatUsed = Math.round(toNumber(res.heatUsed));
  const heatPart = heatUsed > 0 ? ` (Heat ${heatUsed} -> +${heatUsed * 10}%)` : '';
  if (res.enemyDied) {
    return `Turn ${res.turn}: Dealt ${dmg} damage${heatPart} — Grave Goblin slain! +1 Memory Die.`;
  }
  const absorbed = formatBigNum(res.absorbed, 0);
  const overflow = formatBigNum(res.overflow, 0);
  const steelLost = formatBigNum(res.steelLost, 0);
  const heatAfter = formatBigNum(res.bladeHeatAfter, 0);
  const bonus = res.fullParry ? ' · Full Parry (+1 Memory Die)!' : '';
  return `Turn ${res.turn}: Dealt ${dmg} dmg${heatPart} · ${res.intent.name} ${formatBigNum(res.intent.amount, 0)} (Parried ${absorbed} -> Steel -${steelLost}, Host -${overflow}) · Next Heat ${heatAfter}${bonus}`;
}

export class SliceView {
  private readonly deps: SliceViewDeps;
  private readonly layer: HTMLDivElement;
  private readonly selectedForReroll = new Set<number>();
  private unsubSlice: (() => void) | null = null;
  private unsubFlow: (() => void) | null = null;
  private lastTurnKey = '';
  private lastRenderedStateKey = '';
  private visible = false;

  constructor(deps: SliceViewDeps) {
    this.deps = deps;
    this.layer = document.createElement('div');
    this.layer.className = 'slice-layer';
    this.layer.dataset.testid = 'slice-layer';
    this.layer.hidden = true;
    deps.root.appendChild(this.layer);

    this.layer.addEventListener('keydown', this.onKeyDown);
    this.unsubSlice = deps.slice.subscribe((snap) => this.render(snap));
    this.unsubFlow = deps.flow.subscribe(() => this.syncVisibility());
    this.syncVisibility();
  }

  get isVisible(): boolean {
    return this.visible;
  }

  syncVisibility(): void {
    const shouldShow = this.deps.flow.current === 'game' && !this.deps.isSettingsOpen();
    this.visible = shouldShow;
    this.layer.hidden = !shouldShow;
    document.body.classList.toggle('slice-active', shouldShow);
    if (shouldShow) {
      this.render(this.deps.slice.snapshot());
    }
  }

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    if (!this.visible) return;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      const buttons = Array.from(
        this.layer.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'),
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

  private render(snap: SliceSnapshot): void {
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

    this.layer.replaceChildren();
    this.layer.dataset.sliceState = snap.sliceState;

    switch (snap.sliceState) {
      case 'host_pick':
        this.renderHostPick(snap);
        break;
      case 'fight':
        if (fight) this.renderFight(snap, fight);
        break;
      case 'win':
        this.renderOutcome(snap, 'win');
        break;
      case 'shatter':
        this.renderOutcome(snap, 'shatter');
        break;
      case 'host_fell':
        this.renderOutcome(snap, 'host_fell');
        break;
    }

    // Preserve or advance keyboard focus only while this layer is active.
    if (stateChanged) {
      const autoFocusTarget =
        this.layer.querySelector<HTMLElement>('[data-autofocus="true"]:not(:disabled)') ??
        this.layer.querySelector<HTMLElement>('button:not(:disabled)');
      autoFocusTarget?.focus();
    } else if (activeTestId) {
      const same = this.layer.querySelector<HTMLElement>(`[data-testid="${activeTestId}"]:not(:disabled)`);
      if (same) same.focus();
    }
  }

  private renderHostPick(snap: SliceSnapshot): void {
    const shell = document.createElement('div');
    shell.className = 'slice-shell slice-host-pick';
    shell.dataset.testid = 'slice-host-pick';

    const header = document.createElement('header');
    header.className = 'slice-header';

    const titleWrap = document.createElement('div');
    const title = document.createElement('h1');
    title.className = 'slice-title';
    title.textContent = 'PIP — Choose Your Host';
    const sub = document.createElement('p');
    sub.className = 'slice-subtitle';
    sub.textContent = 'Pip waits on the crypt floor. Pick who lifts the blade against the Grave Goblin.';
    titleWrap.append(title, sub);

    const meta = document.createElement('div');
    meta.className = 'slice-header-actions';
    const seedBadge = document.createElement('span');
    seedBadge.className = 'slice-pill';
    seedBadge.dataset.testid = 'slice-seed';
    seedBadge.textContent = `Seed ${snap.seed}`;
    const pauseBtn = this.makeButton('Pause', 'btn-slice-pause', () => this.deps.onPause());
    meta.append(seedBadge, pauseBtn);
    header.append(titleWrap, meta);

    const grid = document.createElement('div');
    grid.className = 'slice-host-grid';

    snap.hosts.forEach((host, idx) => {
      grid.appendChild(this.renderHostCard(host, idx === 0));
    });

    shell.append(header, grid);
    this.layer.appendChild(shell);
  }

  private renderHostCard(host: FightHostConfig, isFirst: boolean): HTMLElement {
    const card = document.createElement('article');
    card.className = `slice-host-card slice-host-card--${host.classId}`;
    card.dataset.testid = `host-card-${host.classId}`;

    const top = document.createElement('div');
    top.className = 'slice-host-card-top';

    const img = document.createElement('img');
    img.className = 'slice-portrait';
    img.src = portraitForClass(host.classId);
    img.alt = host.name;

    const idBlock = document.createElement('div');
    const nameEl = document.createElement('h2');
    nameEl.className = 'slice-host-name';
    nameEl.textContent = host.name;
    const clsEl = document.createElement('div');
    clsEl.className = 'slice-host-class';
    clsEl.textContent = CLASS_LABELS[host.classId];
    idBlock.append(nameEl, clsEl);
    top.append(img, idBlock);

    const stats = document.createElement('div');
    stats.className = 'slice-stat-row';
    stats.innerHTML =
      `<span class="slice-stat slice-stat--hp">HP ${formatBigNum(host.maxHp, 0)}</span>` +
      `<span class="slice-stat">Ego ${host.ego}</span>` +
      `<span class="slice-stat">Drive ${host.mapDrive}</span>`;

    const details = document.createElement('ul');
    details.className = 'slice-host-details';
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

    card.append(top, stats, details, pickBtn);
    return card;
  }

  private renderFight(snap: SliceSnapshot, fight: FightState): void {
    const shell = document.createElement('div');
    shell.className = 'slice-shell slice-fight';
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

    // ---------- Top status bar: Host | Pip | Enemy ----------
    const topBar = document.createElement('div');
    topBar.className = 'slice-fight-top';

    // Host card
    const hostPanel = document.createElement('section');
    hostPanel.className = 'slice-status-card slice-status-card--host';
    hostPanel.dataset.testid = 'hud-host';

    const hostRow = document.createElement('div');
    hostRow.className = 'slice-status-head';
    const hostImg = document.createElement('img');
    hostImg.className = 'slice-portrait slice-portrait--sm';
    hostImg.src = portraitForClass(fight.host.classId);
    hostImg.alt = fight.host.name;
    const hostMeta = document.createElement('div');
    hostMeta.className = 'slice-status-meta';
    const hostName = document.createElement('div');
    hostName.className = 'slice-status-name';
    hostName.textContent = fight.host.name;
    const hostNote = document.createElement('div');
    hostNote.className = 'slice-status-note';
    hostNote.textContent = `${CLASS_LABELS[fight.host.classId]} · ${fight.host.parryStyle.replace('parry_', '')}`;
    hostMeta.append(hostName, hostNote);
    hostRow.append(hostImg, hostMeta);

    const hostBar = this.makeBar('Host HP', `${formatBigNum(fight.hostHp, 0)} / ${formatBigNum(fight.hostMaxHp, 0)}`, hostHpNum / hostMaxNum, 'host-hp', 'hud-host-hp');
    hostPanel.append(hostRow, hostBar);

    // Pip sword card
    const pipPanel = document.createElement('section');
    pipPanel.className = 'slice-status-card slice-status-card--pip';
    pipPanel.dataset.testid = 'hud-pip';

    const pipRow = document.createElement('div');
    pipRow.className = 'slice-status-head';
    const pipImg = document.createElement('img');
    pipImg.className = 'slice-portrait slice-portrait--sm slice-portrait--sword';
    pipImg.src = assetUrl('assets/art/warrior/oath.png');
    pipImg.alt = 'Pip the Sword';
    const pipMeta = document.createElement('div');
    pipMeta.className = 'slice-status-meta';
    const pipName = document.createElement('div');
    pipName.className = 'slice-status-name';
    pipName.textContent = 'Pip (the Sword)';
    const pipPool = document.createElement('div');
    pipPool.className = 'slice-status-note';
    pipPool.dataset.testid = 'hud-dice-pool';
    pipPool.textContent = `${poolCount} Memory Dice${pendingDice > 0 ? ` (+${pendingDice} next turn)` : ''}`;
    pipMeta.append(pipName, pipPool);
    pipRow.append(pipImg, pipMeta);

    const steelBar = this.makeBar('Pip Steel', `${formatBigNum(fight.steel, 0)} / ${formatBigNum(fight.maxSteel, 0)}`, steelNum / maxSteelNum, 'steel', 'hud-steel');

    const heatRow = document.createElement('div');
    heatRow.className = `slice-heat-badge${heatNum > 0 ? ' slice-heat-badge--hot' : ''}`;
    heatRow.dataset.testid = 'hud-blade-heat';
    heatRow.textContent = `Blade Heat: ${heatNum} (+${heatNum * 10}% next Attack)`;
    pipPanel.append(pipRow, steelBar, heatRow);

    // Enemy card
    const enemyPanel = document.createElement('section');
    enemyPanel.className = 'slice-status-card slice-status-card--enemy';
    enemyPanel.dataset.testid = 'hud-enemy';

    const enemyRow = document.createElement('div');
    enemyRow.className = 'slice-status-head';
    const enemyImg = document.createElement('img');
    enemyImg.className = 'slice-portrait slice-portrait--sm';
    enemyImg.src = assetUrl('assets/art/goblin/head.png');
    enemyImg.alt = fight.enemy.name;
    const enemyMeta = document.createElement('div');
    enemyMeta.className = 'slice-status-meta';
    const enemyName = document.createElement('div');
    enemyName.className = 'slice-status-name';
    enemyName.textContent = `${fight.enemy.name} · Turn ${fight.turn}`;
    const intentRow = document.createElement('div');
    intentRow.className = 'slice-intent-line';
    intentRow.dataset.testid = 'hud-enemy-intent';
    intentRow.textContent = `Intent: ${fight.intent.name} ${formatBigNum(fight.intent.amount, 0)} (${fight.intent.telegraph})`;
    enemyMeta.append(enemyName, intentRow);
    enemyRow.append(enemyImg, enemyMeta);

    const enemyBar = this.makeBar('Enemy HP', `${formatBigNum(fight.enemyHp, 0)} / ${formatBigNum(fight.enemy.maxHp, 0)}`, enemyHpNum / enemyMaxNum, 'enemy-hp', 'hud-enemy-hp');
    enemyPanel.append(enemyRow, enemyBar);

    if (fight.intent.warning) {
      const warn = document.createElement('div');
      warn.className = 'slice-warning-pill';
      warn.dataset.testid = 'hud-enemy-warning';
      warn.textContent = fight.intent.warning;
      enemyPanel.appendChild(warn);
    }

    topBar.append(hostPanel, pipPanel, enemyPanel);

    // ---------- Middle trays: Attack & Parry ----------
    const trays = document.createElement('div');
    trays.className = 'slice-trays';

    const attackTray = this.renderTray('attack', fight, preview);
    const parryTray = this.renderTray('parry', fight, preview);
    trays.append(attackTray, parryTray);

    // ---------- Action controls ----------
    const footer = document.createElement('div');
    footer.className = 'slice-fight-footer';

    const logBox = document.createElement('div');
    logBox.className = 'slice-log';
    logBox.dataset.testid = 'fight-log';
    logBox.setAttribute('role', 'status');
    if (snap.lastResolution) {
      logBox.textContent = formatLastResolution(snap.lastResolution);
    } else if (fight.phase === 'awaiting_roll') {
      logBox.textContent = `Seed ${snap.seed} · Roll Pip's Memory Dice to start Turn ${fight.turn}.`;
    } else {
      logBox.textContent = `Click any die to move it between Attack and Parry. ${TRAY_BONUS_LABELS[fight.host.trayBonus]}.`;
    }

    const actions = document.createElement('div');
    actions.className = 'slice-actions';

    if (fight.phase === 'awaiting_roll') {
      const rollBtn = this.makeButton('Roll Dice', 'btn-roll', () => {
        this.deps.slice.roll();
      }, 'primary');
      rollBtn.dataset.autofocus = 'true';
      actions.appendChild(rollBtn);
    } else if (fight.phase === 'player_turn') {
      const selected = Array.from(this.selectedForReroll).sort((a, b) => a - b);
      const rerollBtn = this.makeButton(
        fight.rerollUsed ? 'Reroll Used' : `Reroll Selected (${selected.length}/${fight.rerollLimit})`,
        'btn-reroll',
        () => {
          if (selected.length === 0 || fight.rerollUsed) return;
          this.deps.slice.reroll(selected);
          this.selectedForReroll.clear();
        },
      );
      rerollBtn.disabled = fight.rerollUsed || selected.length === 0;

      const commitBtn = this.makeButton('Commit Turn', 'btn-commit', () => {
        this.deps.slice.confirm();
      }, 'primary');
      commitBtn.dataset.autofocus = 'true';

      actions.append(rerollBtn, commitBtn);
    }

    const restartBtn = this.makeButton('Restart', 'btn-fight-restart', () => {
      this.deps.slice.restart();
    });
    const pauseBtn = this.makeButton('Pause', 'btn-fight-pause', () => {
      this.deps.onPause();
    });
    actions.append(restartBtn, pauseBtn);

    footer.append(logBox, actions);
    shell.append(topBar, trays, footer);
    this.layer.appendChild(shell);
  }

  private renderTray(
    tray: 'attack' | 'parry',
    fight: FightState,
    preview: TurnResolution | null,
  ): HTMLElement {
    const panel = document.createElement('section');
    panel.className = `slice-tray slice-tray--${tray}`;
    panel.dataset.testid = `tray-${tray}`;

    const head = document.createElement('div');
    head.className = 'slice-tray-head';

    const title = document.createElement('h2');
    title.className = 'slice-tray-title';
    title.textContent = tray === 'attack' ? 'Attack Tray' : 'Parry Tray';

    const summary = document.createElement('span');
    summary.className = 'slice-tray-summary';
    summary.dataset.testid = `tray-${tray}-preview`;

    if (preview) {
      if (tray === 'attack') {
        const heatUsed = Math.round(toNumber(preview.heatUsed));
        summary.textContent = heatUsed > 0
          ? `Damage: ${formatBigNum(preview.attackDamage, 0)} (Base ${formatBigNum(preview.baseAttack, 0)} × ${(1 + 0.1 * heatUsed).toFixed(1)})`
          : `Damage: ${formatBigNum(preview.attackDamage, 0)}`;
      } else if (preview.enemyDied) {
        summary.textContent = `Parry: ${formatBigNum(preview.parryTotal, 0)} · Enemy slain before strike`;
      } else {
        const fullTag = preview.fullParry ? ' · FULL PARRY (+1 Die)' : '';
        summary.textContent = `Parry: ${formatBigNum(preview.parryTotal, 0)} · Steel -${formatBigNum(preview.steelLost, 0)} · Host -${formatBigNum(preview.overflow, 0)}${fullTag}`;
      }
    } else {
      summary.textContent = fight.phase === 'awaiting_roll' ? 'Awaiting roll...' : '';
    }

    head.append(title, summary);

    const diceWrap = document.createElement('div');
    diceWrap.className = 'slice-dice-list';

    const matching = fight.dice
      .map((die, index) => ({ die, index }))
      .filter((item) => item.die.tray === tray);

    if (matching.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'slice-tray-empty';
      empty.textContent = tray === 'attack'
        ? 'No Attack dice — Heat still resets to 0 on commit.'
        : 'Click any Attack die to move it here and guard the host.';
      diceWrap.appendChild(empty);
    } else {
      for (const { die, index } of matching) {
        const slot = document.createElement('div');
        slot.className = 'slice-die-slot';

        const otherTray = tray === 'attack' ? 'parry' : 'attack';
        const valText = die.rolledValue ? formatBigNum(die.rolledValue, 0) : '?';
        const facesText = `d${formatBigNum(die.faces, 0)}`;

        const dieBtn = document.createElement('button');
        dieBtn.type = 'button';
        dieBtn.className = `slice-die-btn slice-die-btn--${tray}`;
        dieBtn.dataset.testid = `die-${index}`;
        dieBtn.dataset.tray = tray;
        dieBtn.disabled = fight.phase !== 'player_turn';
        dieBtn.setAttribute('aria-label', `Die ${index + 1}, rolled ${valText} on ${facesText}, in ${tray} tray. Activate to move to ${otherTray} tray.`);
        dieBtn.innerHTML = `<span class="slice-die-val">${valText}</span><span class="slice-die-faces">${facesText}</span><span class="slice-die-hint">-> ${otherTray}</span>`;
        dieBtn.addEventListener('click', () => {
          this.deps.slice.setTray([index], otherTray);
        });
        slot.appendChild(dieBtn);

        if (fight.phase === 'player_turn' && !fight.rerollUsed) {
          const isSelected = this.selectedForReroll.has(index);
          const atLimit = !isSelected && this.selectedForReroll.size >= fight.rerollLimit;
          const rrBtn = document.createElement('button');
          rrBtn.type = 'button';
          rrBtn.className = `slice-reroll-chip${isSelected ? ' slice-reroll-chip--selected' : ''}`;
          rrBtn.dataset.testid = `die-reroll-${index}`;
          rrBtn.disabled = atLimit;
          rrBtn.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
          rrBtn.textContent = isSelected ? 'Reroll ✓' : 'Reroll';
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

    panel.append(head, diceWrap);
    return panel;
  }

  private renderOutcome(snap: SliceSnapshot, kind: 'win' | 'shatter' | 'host_fell'): void {
    const panel = document.createElement('div');
    panel.className = `slice-outcome slice-outcome--${kind}`;
    panel.dataset.testid = kind === 'host_fell' ? 'slice-host-fell' : `slice-${kind}`;

    const heading = document.createElement('h1');
    heading.className = 'slice-outcome-title';
    const body = document.createElement('p');
    body.className = 'slice-outcome-body';

    if (kind === 'win') {
      heading.textContent = 'Victory — Pip Endures';
      body.textContent = 'The Grave Goblin falls. The barrow goes deeper.';
    } else if (kind === 'shatter') {
      heading.textContent = 'Pip Shattered';
      body.textContent = "Pip's steel reached 0. The blade is broken and the run ends.";
    } else {
      heading.textContent = 'the host fell, Pip remains';
      body.textContent = `${snap.fight?.host.name ?? 'The host'} fell in the crypt, but Pip endures on the stone floor.`;
    }

    const stats = document.createElement('div');
    stats.className = 'slice-outcome-stats';
    if (snap.fight) {
      const totalDice = formatBigNum(getTotalPoolCount(snap.fight), 0);
      stats.textContent =
        `Seed ${snap.seed} · Turns ${snap.fight.turn} · Memory Dice ${totalDice}` +
        ` · Pip Steel ${formatBigNum(snap.fight.steel, 0)}/${formatBigNum(snap.fight.maxSteel, 0)}` +
        ` · Host HP ${formatBigNum(snap.fight.hostHp, 0)}/${formatBigNum(snap.fight.hostMaxHp, 0)}`;
    }

    const actions = document.createElement('div');
    actions.className = 'slice-actions slice-actions--center';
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
      lastLine.className = 'slice-outcome-log';
      lastLine.textContent = formatLastResolution(snap.lastResolution);
      panel.appendChild(lastLine);
    }
    panel.appendChild(actions);

    const shell = document.createElement('div');
    shell.className = 'slice-shell slice-shell--center';
    shell.appendChild(panel);
    this.layer.appendChild(shell);
  }

  private makeBar(label: string, valueText: string, ratio: number, kind: string, testId: string): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = `slice-bar slice-bar--${kind}`;
    wrap.dataset.testid = testId;

    const row = document.createElement('div');
    row.className = 'slice-bar-label';
    const lbl = document.createElement('span');
    lbl.textContent = label;
    const val = document.createElement('span');
    val.className = 'slice-bar-val';
    val.textContent = valueText;
    row.append(lbl, val);

    const track = document.createElement('div');
    track.className = 'slice-bar-track';
    const fill = document.createElement('div');
    fill.className = 'slice-bar-fill';
    const pct = Math.max(0, Math.min(100, Math.round(ratio * 100)));
    fill.style.width = `${pct}%`;
    track.appendChild(fill);

    wrap.append(row, track);
    return wrap;
  }

  private makeButton(
    label: string,
    testId: string,
    onClick: () => void,
    variant: 'default' | 'primary' = 'default',
  ): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `ui-btn${variant === 'primary' ? ' ui-btn--primary' : ''}`;
    btn.dataset.testid = testId;
    btn.textContent = label;
    btn.addEventListener('click', onClick);
    return btn;
  }

  dispose(): void {
    this.unsubSlice?.();
    this.unsubFlow?.();
    this.layer.removeEventListener('keydown', this.onKeyDown);
    document.body.classList.remove('slice-active');
    this.layer.remove();
  }
}
