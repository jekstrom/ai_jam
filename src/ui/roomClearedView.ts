/**
 * Diegetic Room Cleared & Spoils UI:
 * - Left: Composable colored Heavy Metal comic-book panel showing the active adventurer
 *   picking through the slain enemy corpse's loot (swappable hero × enemy layers).
 * - Center: Pip the Sword with its 4 physical directional rune sockets (Pommel -> Crossguard
 *   -> Edge -> Tip) showing empty iron recesses or glowing etched Norse runes, with live
 *   target-socket highlight when hovering a reward rune.
 * - Right: Carved rune spoil medallions with diegetic vellum hover tooltips (zero emojis).
 */
import type { AllHostClassId } from '../game/core/index.ts';
import type {
  BladeRuneDef,
  BladeSocketId,
  FloorRunProgress,
} from '../systems/floorProgression.ts';

function assetUrl(relPath: string): string {
  const base = import.meta.env.BASE_URL || './';
  const prefix = base.endsWith('/') ? base : `${base}/`;
  return `${prefix}${relPath}`;
}

/** Custom etched Norse/Elder-Futhark SVG rune sigils (zero emojis). */
function runeSvgFor(runeId: string): string {
  let path = '';
  switch (runeId) {
    case 'rune_pommel_ember':
      path = '<path d="M16 4 L16 28 M16 10 L24 6 M16 17 L24 13"/>'; // Ansuz
      break;
    case 'rune_pommel_quicksilver':
      path = '<path d="M12 4 L12 28 M12 6 L22 12 L12 18 L23 28"/>'; // Raido
      break;
    case 'rune_guard_iron':
      path = '<path d="M9 27 L9 9 L21 15 L23 27"/>'; // Uruz
      break;
    case 'rune_guard_vengeance':
      path = '<path d="M11 4 L11 28 M11 10 L23 16 L11 22"/>'; // Thurisaz
      break;
    case 'rune_edge_whetstone':
      path = '<path d="M16 4 L16 28 M8 12 L16 4 L24 12"/>'; // Tiwaz
      break;
    case 'rune_edge_twin':
      path = '<path d="M9 6 L23 26 M23 6 L9 26"/>'; // Gebo
      break;
    case 'rune_tip_hydra':
      path = '<path d="M16 28 L16 6 M16 15 L8 7 M16 15 L24 7"/>'; // Algiz
      break;
    case 'rune_tip_crucible':
      path = '<path d="M21 5 L10 15 L22 17 L11 27"/>'; // Sowilo
      break;
    default:
      path = '<path d="M16 4 L24 16 L16 28 L8 16 Z M16 9 L16 23"/>';
      break;
  }
  return (
    `<svg class="room-cleared-rune-svg" viewBox="0 0 32 32" fill="none" ` +
    `stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">` +
    `${path}</svg>`
  );
}

const SOCKET_LAYOUT: ReadonlyArray<{
  id: BladeSocketId;
  label: string;
  /** Vertical percentage along upright tip-down Pip sword image (`pip_title_sword.png`). */
  topPct: number;
}> = [
  { id: 'pommel', label: 'Pommel', topPct: 9 },
  { id: 'crossguard', label: 'Crossguard', topPct: 29 },
  { id: 'edge', label: 'Edge', topPct: 55 },
  { id: 'tip', label: 'Tip', topPct: 81 },
];

export interface RoomClearedOptions {
  fp: FloorRunProgress;
  hostClass: AllHostClassId;
  enemyKind?: 'goblin';
  onPickRune: (rune: BladeRuneDef) => void;
  onSkip: () => void;
}

export function buildRoomClearedView(opts: RoomClearedOptions): HTMLElement {
  const { fp, hostClass, onPickRune, onSkip } = opts;
  const enemyKind = opts.enemyKind ?? 'goblin';

  const root = document.createElement('section');
  root.className = 'room-cleared-diegetic';
  root.dataset.testid = 'rune-reward-screen';

  // Floating diegetic hover tooltip shared by offered runes & Pip's physical sockets
  const tooltip = document.createElement('div');
  tooltip.className = 'room-cleared-tooltip';
  tooltip.hidden = true;
  tooltip.setAttribute('role', 'tooltip');

  const showTooltip = (anchor: HTMLElement, html: string) => {
    tooltip.innerHTML = html;
    tooltip.hidden = false;
    const rootRect = root.getBoundingClientRect();
    const aRect = anchor.getBoundingClientRect();
    const tipW = tooltip.offsetWidth || 256;
    const tipH = tooltip.offsetHeight || 150;
    let left = aRect.left - rootRect.left - tipW - 14;
    if (left < 16) {
      left = aRect.right - rootRect.left + 14;
    }
    left = Math.max(16, Math.min(rootRect.width - tipW - 16, left));
    let top = aRect.top - rootRect.top + aRect.height * 0.5 - tipH * 0.5;
    top = Math.max(16, Math.min(rootRect.height - tipH - 16, top));
    tooltip.style.left = `${Math.round(left)}px`;
    tooltip.style.top = `${Math.round(top)}px`;
  };

  const hideTooltip = () => {
    tooltip.hidden = true;
  };

  // === 1. LEFT: Composable Colored Heavy Metal Comic-Book Loot Panel ===
  const comicCol = document.createElement('div');
  comicCol.className = 'room-cleared-comic-col';

  const comicFrame = document.createElement('div');
  comicFrame.className = 'room-cleared-comic-panel';
  comicFrame.dataset.testid = 'room-cleared-comic-panel';

  const comicBg = document.createElement('div');
  comicBg.className = 'room-cleared-comic-bg';

  const corpseImg = document.createElement('img');
  corpseImg.className = 'room-cleared-corpse-img';
  corpseImg.src = assetUrl(`assets/loot/corpse_${enemyKind}.png`);
  corpseImg.alt = 'Slain enemy corpse with spilled spoils';
  corpseImg.draggable = false;

  const looterImg = document.createElement('img');
  looterImg.className = `room-cleared-looter-img room-cleared-looter-img--${hostClass}`;
  looterImg.src = assetUrl(`assets/loot/looter_${hostClass}.png`);
  looterImg.alt = 'Adventurer picking through the spoils';
  looterImg.draggable = false;

  // Classic inked comic-book caption box in top-left of panel
  const caption = document.createElement('div');
  caption.className = 'room-cleared-caption';
  const capTitle = document.createElement('div');
  capTitle.className = 'room-cleared-caption-title';
  capTitle.textContent = `Room ${fp.currentRoomIndex} Cleared`;
  caption.appendChild(capTitle);

  const lvl = fp.lastLevelUp;
  if (lvl) {
    const capSub = document.createElement('div');
    capSub.className = `room-cleared-caption-sub${lvl.levelsGained > 0 ? ' room-cleared-caption-sub--up' : ''}`;
    capSub.textContent =
      lvl.levelsGained > 0
        ? `${lvl.hostName} reached Lv.${lvl.newLevel} (+${lvl.xpGained} XP · +${lvl.hpGained} Max HP${lvl.handSizeBonus ? ' · +1 Hand' : ''})`
        : `${lvl.hostName} +${lvl.xpGained} XP (Lv.${lvl.newLevel} · ${fp.hostXp}/${fp.hostXpToNext})`;
    caption.appendChild(capSub);
  }

  comicFrame.append(comicBg, corpseImg, looterImg, caption);
  comicCol.appendChild(comicFrame);

  // === 2. CENTER: Pip the Sword with 4 Physical Directional Rune Sockets ===
  const swordCol = document.createElement('div');
  swordCol.className = 'room-cleared-sword-col';

  const swordStage = document.createElement('div');
  swordStage.className = 'room-cleared-sword-stage';

  const swordImg = document.createElement('img');
  swordImg.className = 'room-cleared-sword-img';
  swordImg.src = assetUrl('assets/ui/pip_title_sword.png');
  swordImg.alt = 'Pip the Sword with rune sockets';
  swordImg.draggable = false;

  const flowLine = document.createElement('div');
  flowLine.className = 'room-cleared-flow-line';
  flowLine.setAttribute('aria-hidden', 'true');

  swordStage.append(swordImg, flowLine);

  const socketEls = new Map<BladeSocketId, HTMLButtonElement>();
  for (const s of SOCKET_LAYOUT) {
    const current = fp.sockets[s.id];
    const slotBtn = document.createElement('button');
    slotBtn.type = 'button';
    slotBtn.className = `room-cleared-socket${current ? ' room-cleared-socket--filled' : ''}`;
    slotBtn.dataset.socket = s.id;
    slotBtn.style.top = `${s.topPct}%`;
    slotBtn.setAttribute(
      'aria-label',
      current
        ? `${s.label} Socket: ${current.name} — ${current.summary}`
        : `${s.label} Socket: Empty`,
    );

    const med = document.createElement('span');
    med.className = 'room-cleared-socket-medallion';
    med.innerHTML = current
      ? runeSvgFor(current.id)
      : '<span class="room-cleared-socket-dot"></span>';

    const tag = document.createElement('span');
    tag.className = 'room-cleared-socket-tag';
    tag.textContent = current ? current.name : `${s.label} · Empty`;

    slotBtn.append(med, tag);

    const tipHtml = current
      ? `<div class="rc-tip-head"><span class="rc-tip-name">${current.name}</span><span class="rc-tip-tag">${s.label} Socket · Etched</span></div>` +
        `<p class="rc-tip-desc">${current.summary}</p>`
      : `<div class="rc-tip-head"><span class="rc-tip-name">${s.label} Socket</span><span class="rc-tip-tag">Empty Recess</span></div>` +
        `<p class="rc-tip-desc">Unetched iron slot on Pip. Energy flows Pommel → Crossguard → Edge → Tip.</p>`;

    slotBtn.addEventListener('pointerenter', () => showTooltip(slotBtn, tipHtml));
    slotBtn.addEventListener('pointerleave', hideTooltip);
    slotBtn.addEventListener('focus', () => showTooltip(slotBtn, tipHtml));
    slotBtn.addEventListener('blur', hideTooltip);

    socketEls.set(s.id, slotBtn);
    swordStage.appendChild(slotBtn);
  }

  const flowNote = document.createElement('div');
  flowNote.className = 'room-cleared-flow-note';
  flowNote.textContent = 'Pommel → Crossguard → Edge → Tip';

  swordCol.append(swordStage, flowNote);

  // === 3. RIGHT: Spoils & New Rune Options (Hover Tooltips + Target Socket Preview) ===
  const spoilsCol = document.createElement('aside');
  spoilsCol.className = 'room-cleared-spoils-col';

  const spoilsHead = document.createElement('div');
  spoilsHead.className = 'room-cleared-spoils-head';
  const spoilsTitle = document.createElement('h3');
  spoilsTitle.className = 'room-cleared-spoils-title';
  spoilsTitle.textContent = 'Etch a Rune';
  const spoilsSub = document.createElement('span');
  spoilsSub.className = 'room-cleared-spoils-sub';
  spoilsSub.textContent = 'Hover to inspect · Click to socket';
  spoilsHead.append(spoilsTitle, spoilsSub);

  const spoilsList = document.createElement('div');
  spoilsList.className = 'room-cleared-spoils-list';

  for (const rune of fp.offeredRunes) {
    const existing = fp.sockets[rune.socket];
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'room-cleared-rune-btn';
    card.dataset.testid = `rune-pick-${rune.id}`;

    const sigil = document.createElement('span');
    sigil.className = 'room-cleared-rune-sigil';
    sigil.innerHTML = runeSvgFor(rune.id);

    const meta = document.createElement('span');
    meta.className = 'room-cleared-rune-meta';

    const nameEl = document.createElement('span');
    nameEl.className = 'room-cleared-rune-name';
    nameEl.textContent = rune.name;

    const sockEl = document.createElement('span');
    sockEl.className = 'room-cleared-rune-socket';
    const sockLabel = rune.socket.charAt(0).toUpperCase() + rune.socket.slice(1);
    sockEl.textContent = existing
      ? `${sockLabel} Socket · Replaces ${existing.name}`
      : `${sockLabel} Socket`;

    meta.append(nameEl, sockEl);
    card.append(sigil, meta);

    const tipHtml =
      `<div class="rc-tip-head">` +
      `  <span class="rc-tip-name">${rune.name}</span>` +
      `  <span class="rc-tip-tag">${sockLabel} Socket</span>` +
      `</div>` +
      `<p class="rc-tip-desc">${rune.summary}</p>` +
      (existing
        ? `<div class="rc-tip-replace">Replaces current ${sockLabel} rune: <strong>${existing.name}</strong></div>`
        : `<div class="rc-tip-cta">Click to etch into Pip’s ${sockLabel}</div>`);

    const onEnter = () => {
      socketEls.get(rune.socket)?.classList.add('room-cleared-socket--target');
      showTooltip(card, tipHtml);
    };
    const onLeave = () => {
      socketEls.get(rune.socket)?.classList.remove('room-cleared-socket--target');
      hideTooltip();
    };
    card.addEventListener('pointerenter', onEnter);
    card.addEventListener('pointerleave', onLeave);
    card.addEventListener('focus', onEnter);
    card.addEventListener('blur', onLeave);
    card.addEventListener('click', () => {
      hideTooltip();
      onPickRune(rune);
    });

    spoilsList.appendChild(card);
  }

  const skipBtn = document.createElement('button');
  skipBtn.type = 'button';
  skipBtn.className = 'room-cleared-skip-btn';
  skipBtn.dataset.testid = 'btn-skip-rune';
  skipBtn.textContent = 'Leave Spoils · Open Map';
  skipBtn.addEventListener('click', () => {
    hideTooltip();
    onSkip();
  });

  spoilsCol.append(spoilsHead, spoilsList, skipBtn);

  const stage = document.createElement('div');
  stage.className = 'room-cleared-stage';
  stage.append(comicCol, swordCol, spoilsCol);

  root.append(stage, tooltip);
  return root;
}
