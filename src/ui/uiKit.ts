/**
 * Genre-neutral DOM UI Kit themed exclusively via CSS variables.
 * Provides keyboard & gamepad focus navigation, buttons, sliders, toggles,
 * selects, tooltips, modal dialogs, and toasts.
 */
import type { InputManager } from '../systems/input.ts';

const FOCUSABLE_SELECTOR = 'button:not(:disabled), input:not(:disabled), select:not(:disabled), [tabindex]:not([tabindex="-1"])';

export interface FocusGroupOptions {
  container: HTMLElement;
  onCancel?: () => void;
  wrap?: boolean;
}

/**
 * Manages keyboard (Arrow keys, Home/End, Escape) and gamepad/action
 * focus navigation inside a menu or dialog container.
 */
export class FocusGroup {
  readonly container: HTMLElement;
  private readonly onCancel?: () => void;
  private readonly wrap: boolean;
  private readonly onKeyDownBound: (e: KeyboardEvent) => void;

  constructor(options: FocusGroupOptions) {
    this.container = options.container;
    this.onCancel = options.onCancel;
    this.wrap = options.wrap ?? true;
    this.onKeyDownBound = (e) => this.handleKeyDown(e);
    this.container.addEventListener('keydown', this.onKeyDownBound);
  }

  getItems(): HTMLElement[] {
    return Array.from(this.container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR))
      .filter((el) => el.offsetParent !== null || el.getBoundingClientRect().width > 0);
  }

  focusFirst(): void {
    const items = this.getItems();
    if (items.length > 0) items[0].focus();
  }

  move(delta: number): void {
    const items = this.getItems();
    if (items.length === 0) return;
    const active = document.activeElement as HTMLElement | null;
    const idx = active ? items.indexOf(active) : -1;
    let next = idx < 0 ? 0 : idx + delta;
    if (this.wrap) {
      next = ((next % items.length) + items.length) % items.length;
    } else {
      next = Math.min(items.length - 1, Math.max(0, next));
    }
    items[next].focus();
  }

  activateFocused(): void {
    const active = document.activeElement as HTMLElement | null;
    if (!active || !this.container.contains(active)) return;
    if (active instanceof HTMLButtonElement) {
      active.click();
    } else if (active instanceof HTMLInputElement && active.type === 'checkbox') {
      active.click();
    }
  }

  adjustFocusedSlider(deltaStep: number): void {
    const active = document.activeElement;
    if (active instanceof HTMLInputElement && active.type === 'range') {
      const step = Number(active.step) || 0.05;
      const min = Number(active.min) || 0;
      const max = Number(active.max) || 1;
      const next = Math.min(max, Math.max(min, Number(active.value) + step * deltaStep));
      active.value = String(next);
      active.dispatchEvent(new Event('input', { bubbles: true }));
    }
  }

  /**
   * Drives this FocusGroup from InputManager's directional/confirm/cancel actions
   * (enables Gamepad D-pad / stick / A / B navigation automatically).
   */
  pollInput(input: InputManager): void {
    if (input.justPressed('moveDown')) this.move(1);
    else if (input.justPressed('moveUp')) this.move(-1);
    else if (input.justPressed('moveRight')) this.adjustFocusedSlider(1);
    else if (input.justPressed('moveLeft')) this.adjustFocusedSlider(-1);
    else if (input.justPressed('confirm')) this.activateFocused();
    else if (input.justPressed('cancel')) this.onCancel?.();
  }

  private handleKeyDown(e: KeyboardEvent): void {
    const active = document.activeElement;
    const isRange = active instanceof HTMLInputElement && active.type === 'range';
    const isSelect = active instanceof HTMLSelectElement;

    if (e.key === 'ArrowDown') {
      if (isSelect) return;
      e.preventDefault();
      this.move(1);
    } else if (e.key === 'ArrowUp') {
      if (isSelect) return;
      e.preventDefault();
      this.move(-1);
    } else if (e.key === 'Home') {
      e.preventDefault();
      const items = this.getItems();
      if (items.length > 0) items[0].focus();
    } else if (e.key === 'End') {
      e.preventDefault();
      const items = this.getItems();
      if (items.length > 0) items[items.length - 1].focus();
    } else if (e.key === 'Escape' && this.onCancel) {
      if (!isRange && !isSelect) {
        e.preventDefault();
        this.onCancel();
      }
    }
  }

  dispose(): void {
    this.container.removeEventListener('keydown', this.onKeyDownBound);
  }
}

// ---------- Components ----------

export function createButton(options: {
  label: string;
  onClick: () => void;
  variant?: 'default' | 'primary' | 'danger';
  disabled?: boolean;
  tooltip?: string;
  testId?: string;
}): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = `ui-btn${options.variant ? ` ui-btn--${options.variant}` : ''}`;
  btn.textContent = options.label;
  if (options.disabled) btn.disabled = true;
  if (options.tooltip) btn.dataset.tooltip = options.tooltip;
  if (options.testId) btn.dataset.testid = options.testId;
  btn.addEventListener('click', options.onClick);
  return btn;
}

export function createSlider(options: {
  label: string;
  min: number;
  max: number;
  step: number;
  value: number;
  format?: (value: number) => string;
  onChange: (value: number) => void;
  tooltip?: string;
  testId?: string;
}): { row: HTMLElement; input: HTMLInputElement; setValue: (v: number) => void } {
  const row = document.createElement('label');
  row.className = 'ui-control-row';
  if (options.tooltip) row.dataset.tooltip = options.tooltip;

  const title = document.createElement('span');
  title.className = 'ui-control-label';
  title.textContent = options.label;

  const input = document.createElement('input');
  input.type = 'range';
  input.className = 'ui-slider';
  input.min = String(options.min);
  input.max = String(options.max);
  input.step = String(options.step);
  input.value = String(options.value);
  input.setAttribute('aria-label', options.label);
  if (options.testId) input.dataset.testid = options.testId;

  const readout = document.createElement('span');
  readout.className = 'ui-control-value';
  const fmt = options.format ?? ((v: number) => `${Math.round(v * 100)}%`);
  readout.textContent = fmt(options.value);

  input.addEventListener('input', () => {
    const val = Number(input.value);
    readout.textContent = fmt(val);
    options.onChange(val);
  });

  row.append(title, input, readout);
  return {
    row,
    input,
    setValue: (v: number) => {
      input.value = String(v);
      readout.textContent = fmt(v);
    },
  };
}

export function createToggle(options: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  tooltip?: string;
  testId?: string;
}): { row: HTMLElement; input: HTMLInputElement; setChecked: (v: boolean) => void } {
  const row = document.createElement('label');
  row.className = 'ui-control-row ui-toggle-row';
  if (options.tooltip) row.dataset.tooltip = options.tooltip;

  const title = document.createElement('span');
  title.className = 'ui-control-label';
  title.textContent = options.label;

  const input = document.createElement('input');
  input.type = 'checkbox';
  input.className = 'ui-toggle';
  input.checked = options.checked;
  input.setAttribute('aria-label', options.label);
  if (options.testId) input.dataset.testid = options.testId;

  input.addEventListener('change', () => options.onChange(input.checked));
  row.append(title, input);
  return {
    row,
    input,
    setChecked: (v: boolean) => { input.checked = v; },
  };
}

export function createSelect<T extends string>(options: {
  label: string;
  value: T;
  choices: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
  tooltip?: string;
  testId?: string;
}): { row: HTMLElement; select: HTMLSelectElement; setValue: (v: T) => void } {
  const row = document.createElement('label');
  row.className = 'ui-control-row';
  if (options.tooltip) row.dataset.tooltip = options.tooltip;

  const title = document.createElement('span');
  title.className = 'ui-control-label';
  title.textContent = options.label;

  const select = document.createElement('select');
  select.className = 'ui-select';
  select.setAttribute('aria-label', options.label);
  if (options.testId) select.dataset.testid = options.testId;

  for (const choice of options.choices) {
    const opt = document.createElement('option');
    opt.value = choice.value;
    opt.textContent = choice.label;
    select.appendChild(opt);
  }
  select.value = options.value;
  select.addEventListener('change', () => options.onChange(select.value as T));

  row.append(title, select);
  return {
    row,
    select,
    setValue: (v: T) => { select.value = v; },
  };
}

// ---------- Tooltip Manager ----------

export class TooltipManager {
  private readonly el: HTMLDivElement;
  private readonly root: HTMLElement;
  private readonly onOver: (e: Event) => void;
  private readonly onOut: (e: Event) => void;

  constructor(root: HTMLElement) {
    this.root = root;
    this.el = document.createElement('div');
    this.el.className = 'ui-tooltip';
    this.el.setAttribute('role', 'tooltip');
    this.el.hidden = true;
    root.appendChild(this.el);

    this.onOver = (e) => {
      const target = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-tooltip]');
      if (!target || !target.dataset.tooltip) return;
      if (e.type === 'focusin' && !target.matches(':focus-visible')) return;
      this.show(target, target.dataset.tooltip);
    };
    this.onOut = () => this.hide();

    root.addEventListener('pointerover', this.onOver);
    root.addEventListener('focusin', this.onOver);
    root.addEventListener('pointerout', this.onOut);
    root.addEventListener('focusout', this.onOut);
  }

  show(anchor: HTMLElement, text: string): void {
    this.el.textContent = text;
    this.el.hidden = false;
    const rect = anchor.getBoundingClientRect();
    const fitsRight = rect.right + 10 + 230 < window.innerWidth;
    const left = fitsRight ? rect.right + 10 : Math.min(window.innerWidth - 240, Math.max(8, rect.left));
    const top = fitsRight ? Math.max(8, rect.top) : (rect.bottom + 6 < window.innerHeight - 40 ? rect.bottom + 6 : Math.max(8, rect.top - 32));
    this.el.style.left = `${left}px`;
    this.el.style.top = `${top}px`;
  }

  hide(): void {
    this.el.hidden = true;
  }

  dispose(): void {
    this.root.removeEventListener('pointerover', this.onOver);
    this.root.removeEventListener('focusin', this.onOver);
    this.root.removeEventListener('pointerout', this.onOut);
    this.root.removeEventListener('focusout', this.onOut);
    this.el.remove();
  }
}

// ---------- Toast Manager ----------

export class ToastManager {
  private readonly host: HTMLDivElement;

  constructor(root: HTMLElement) {
    this.host = document.createElement('div');
    this.host.className = 'ui-toast-host';
    this.host.setAttribute('aria-live', 'polite');
    root.appendChild(this.host);
  }

  show(message: string, variant: 'info' | 'success' | 'warning' | 'danger' = 'info', durationMs = 2600): void {
    const item = document.createElement('div');
    item.className = `ui-toast ui-toast--${variant}`;
    item.textContent = message;
    this.host.appendChild(item);
    window.setTimeout(() => { item.remove(); }, Math.max(400, durationMs));
  }

  dispose(): void {
    this.host.remove();
  }
}

// ---------- Modal Dialog Manager ----------

export class DialogManager {
  private readonly root: HTMLElement;
  private activeBackdrop: HTMLElement | null = null;
  private activeFocus: FocusGroup | null = null;

  constructor(root: HTMLElement) {
    this.root = root;
  }

  get isOpen(): boolean {
    return this.activeBackdrop !== null;
  }

  confirm(options: {
    title: string;
    message: string;
    confirmLabel?: string;
    cancelLabel?: string;
  }): Promise<boolean> {
    this.close();
    return new Promise<boolean>((resolve) => {
      const backdrop = document.createElement('div');
      backdrop.className = 'ui-dialog-backdrop';
      backdrop.setAttribute('role', 'dialog');
      backdrop.setAttribute('aria-modal', 'true');

      const panel = document.createElement('div');
      panel.className = 'ui-panel ui-dialog';

      const heading = document.createElement('h2');
      heading.className = 'ui-heading';
      heading.textContent = options.title;

      const body = document.createElement('p');
      body.className = 'ui-body';
      body.textContent = options.message;

      const actions = document.createElement('div');
      actions.className = 'ui-row-actions';

      const finish = (ok: boolean) => {
        this.close();
        resolve(ok);
      };

      const cancelBtn = createButton({ label: options.cancelLabel ?? 'Cancel', onClick: () => finish(false) });
      const confirmBtn = createButton({ label: options.confirmLabel ?? 'Confirm', variant: 'primary', onClick: () => finish(true) });
      actions.append(cancelBtn, confirmBtn);
      panel.append(heading, body, actions);
      backdrop.appendChild(panel);
      this.root.appendChild(backdrop);

      this.activeBackdrop = backdrop;
      this.activeFocus = new FocusGroup({ container: panel, onCancel: () => finish(false) });
      this.activeFocus.focusFirst();
    });
  }

  close(): void {
    this.activeFocus?.dispose();
    this.activeFocus = null;
    this.activeBackdrop?.remove();
    this.activeBackdrop = null;
  }

  dispose(): void {
    this.close();
  }
}
