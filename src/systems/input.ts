/**
 * Typed action input system supporting keyboard, mouse, Gamepad API, touch,
 * rebinding (persisted via SaveSlot), deterministic input recording & replay,
 * and programmatic injection for dev bridge / automation.
 *
 * Core state machine and recorder/replayer are DOM-free.
 */
import { z } from 'zod';
import { SaveSlot, type KeyValueStore } from '../engine/save.ts';

export const InputActionSchema = z.enum([
  'moveUp',
  'moveDown',
  'moveLeft',
  'moveRight',
  'confirm',
  'cancel',
  'pause',
  'primary',
  'secondary',
]);

export type InputAction = z.infer<typeof InputActionSchema>;

export const ALL_INPUT_ACTIONS: readonly InputAction[] = InputActionSchema.options;

export const KeyboardBindingSchema = z.strictObject({
  device: z.literal('keyboard'),
  code: z.string().min(1).max(64),
});

export const MouseBindingSchema = z.strictObject({
  device: z.literal('mouse'),
  button: z.number().int().min(0).max(5),
});

export const GamepadButtonBindingSchema = z.strictObject({
  device: z.literal('gamepadButton'),
  index: z.number().int().min(0).max(31),
});

export const GamepadAxisBindingSchema = z.strictObject({
  device: z.literal('gamepadAxis'),
  index: z.number().int().min(0).max(15),
  direction: z.union([z.literal(-1), z.literal(1)]),
  threshold: z.number().min(0.1).max(0.95).default(0.45),
});

export const TouchBindingSchema = z.strictObject({
  device: z.literal('touch'),
  region: z.string().min(1).max(32),
});

export const InputBindingSchema = z.discriminatedUnion('device', [
  KeyboardBindingSchema,
  MouseBindingSchema,
  GamepadButtonBindingSchema,
  GamepadAxisBindingSchema,
  TouchBindingSchema,
]);

export type InputBinding = z.infer<typeof InputBindingSchema>;

export const KeybindMapSchema = z.strictObject({
  moveUp: z.array(InputBindingSchema),
  moveDown: z.array(InputBindingSchema),
  moveLeft: z.array(InputBindingSchema),
  moveRight: z.array(InputBindingSchema),
  confirm: z.array(InputBindingSchema),
  cancel: z.array(InputBindingSchema),
  pause: z.array(InputBindingSchema),
  primary: z.array(InputBindingSchema),
  secondary: z.array(InputBindingSchema),
});

export type KeybindMap = z.infer<typeof KeybindMapSchema>;

export const InputRecordEventSchema = z.strictObject({
  tick: z.number().int().min(0),
  action: InputActionSchema,
  pressed: z.boolean(),
  value: z.number().min(0).max(1).default(1),
});

export type InputRecordEvent = z.infer<typeof InputRecordEventSchema>;

export const InputRecordingSchema = z.strictObject({
  schemaVersion: z.literal(1),
  seed: z.number().int().optional(),
  events: z.array(InputRecordEventSchema),
});

export type InputRecording = z.infer<typeof InputRecordingSchema>;

export interface ActionState {
  pressed: boolean;
  justPressed: boolean;
  justReleased: boolean;
  value: number;
}

export function defaultKeybinds(): KeybindMap {
  return {
    moveUp: [
      { device: 'keyboard', code: 'KeyW' },
      { device: 'keyboard', code: 'ArrowUp' },
      { device: 'gamepadButton', index: 12 },
      { device: 'gamepadAxis', index: 1, direction: -1, threshold: 0.45 },
    ],
    moveDown: [
      { device: 'keyboard', code: 'KeyS' },
      { device: 'keyboard', code: 'ArrowDown' },
      { device: 'gamepadButton', index: 13 },
      { device: 'gamepadAxis', index: 1, direction: 1, threshold: 0.45 },
    ],
    moveLeft: [
      { device: 'keyboard', code: 'KeyA' },
      { device: 'keyboard', code: 'ArrowLeft' },
      { device: 'gamepadButton', index: 14 },
      { device: 'gamepadAxis', index: 0, direction: -1, threshold: 0.45 },
    ],
    moveRight: [
      { device: 'keyboard', code: 'KeyD' },
      { device: 'keyboard', code: 'ArrowRight' },
      { device: 'gamepadButton', index: 15 },
      { device: 'gamepadAxis', index: 0, direction: 1, threshold: 0.45 },
    ],
    confirm: [
      { device: 'keyboard', code: 'Enter' },
      { device: 'keyboard', code: 'Space' },
      { device: 'gamepadButton', index: 0 },
    ],
    cancel: [
      { device: 'keyboard', code: 'Escape' },
      { device: 'keyboard', code: 'Backspace' },
      { device: 'gamepadButton', index: 1 },
    ],
    pause: [
      { device: 'keyboard', code: 'Escape' },
      { device: 'gamepadButton', index: 9 },
    ],
    primary: [
      { device: 'keyboard', code: 'Space' },
      { device: 'mouse', button: 0 },
      { device: 'gamepadButton', index: 0 },
      { device: 'touch', region: 'primary' },
    ],
    secondary: [
      { device: 'keyboard', code: 'KeyE' },
      { device: 'mouse', button: 2 },
      { device: 'gamepadButton', index: 2 },
      { device: 'touch', region: 'secondary' },
    ],
  };
}

export function formatBindingLabel(binding: InputBinding): string {
  switch (binding.device) {
    case 'keyboard':
      return binding.code.replace(/^Key/, '').replace(/^Digit/, '');
    case 'mouse':
      return `Mouse ${binding.button}`;
    case 'gamepadButton':
      return `Pad B${binding.index}`;
    case 'gamepadAxis':
      return `Pad Axis ${binding.index} ${binding.direction > 0 ? '+' : '-'}`;
    case 'touch':
      return `Touch ${binding.region}`;
  }
}

export interface GamepadLike {
  buttons: readonly { pressed: boolean; value: number }[];
  axes: readonly number[];
}

interface PendingRelease {
  action: InputAction;
  remainingTicks: number;
}

export class InputManager {
  private bindings: KeybindMap;
  private readonly saveSlot: SaveSlot<KeybindMap>;
  private readonly rawKeys = new Set<string>();
  private readonly rawMouse = new Set<number>();
  private readonly rawTouch = new Set<string>();
  private readonly injected = new Map<InputAction, { pressed: boolean; value: number }>();
  private readonly pendingReleases: PendingRelease[] = [];
  private readonly current = new Map<InputAction, ActionState>();
  private readonly previous = new Map<InputAction, boolean>();
  private recordingEvents: InputRecordEvent[] | null = null;
  private replayEvents: InputRecordEvent[] | null = null;
  private replayIndex = 0;
  private tick = 0;
  private readonly listeners = new Set<(bindings: KeybindMap) => void>();

  constructor(options?: { storage?: KeyValueStore | null; key?: string }) {
    this.saveSlot = new SaveSlot<KeybindMap>({
      key: options?.key ?? 'starter_keybinds_v1',
      version: 1,
      defaults: defaultKeybinds,
      storage: options?.storage,
    });
    const loaded = this.saveSlot.load();
    const parsed = loaded ? KeybindMapSchema.safeParse(loaded) : null;
    this.bindings = parsed && parsed.success ? parsed.data : defaultKeybinds();
    for (const action of ALL_INPUT_ACTIONS) {
      this.current.set(action, { pressed: false, justPressed: false, justReleased: false, value: 0 });
      this.previous.set(action, false);
    }
  }

  getBindings(): KeybindMap {
    return structuredClone(this.bindings);
  }

  rebind(action: InputAction, bindings: InputBinding[]): KeybindMap {
    InputActionSchema.parse(action);
    const parsed = z.array(InputBindingSchema).parse(bindings);
    this.bindings = { ...this.bindings, [action]: parsed };
    this.saveSlot.save(this.bindings);
    for (const l of this.listeners) l(this.getBindings());
    return this.getBindings();
  }

  setPrimaryKeyboardBinding(action: InputAction, code: string): KeybindMap {
    const existing = this.bindings[action].filter((b) => b.device !== 'keyboard');
    return this.rebind(action, [{ device: 'keyboard', code }, ...existing]);
  }

  resetBindings(): KeybindMap {
    this.bindings = defaultKeybinds();
    this.saveSlot.save(this.bindings);
    for (const l of this.listeners) l(this.getBindings());
    return this.getBindings();
  }

  subscribeBindings(listener: (bindings: KeybindMap) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  // ---------- raw device feeds ----------

  setKey(code: string, pressed: boolean): void {
    if (pressed) this.rawKeys.add(code);
    else this.rawKeys.delete(code);
  }

  setMouseButton(button: number, pressed: boolean): void {
    if (pressed) this.rawMouse.add(button);
    else this.rawMouse.delete(button);
  }

  setTouchRegion(region: string, pressed: boolean): void {
    if (pressed) this.rawTouch.add(region);
    else this.rawTouch.delete(region);
  }

  clearDevices(): void {
    this.rawKeys.clear();
    this.rawMouse.clear();
    this.rawTouch.clear();
    this.injected.clear();
    this.pendingReleases.length = 0;
  }

  /**
   * Programmatic injection (used by dev bridge, tests, and replay).
   * If durationTicks > 0 and pressed is true, automatically releases after N update() ticks.
   */
  injectAction(action: InputAction, pressed: boolean, value = pressed ? 1 : 0, durationTicks = 0): void {
    InputActionSchema.parse(action);
    const clampedValue = pressed ? Math.min(1, Math.max(0, Number.isFinite(value) ? value : 1)) : 0;
    this.injected.set(action, { pressed, value: clampedValue });
    if (pressed && durationTicks > 0) {
      this.pendingReleases.push({ action, remainingTicks: Math.floor(durationTicks) });
    }
  }

  // ---------- recording & deterministic replay ----------

  startRecording(): void {
    this.recordingEvents = [];
    this.tick = 0;
  }

  stopRecording(seed?: number): InputRecording {
    const events = this.recordingEvents ?? [];
    this.recordingEvents = null;
    return InputRecordingSchema.parse({
      schemaVersion: 1,
      ...(seed !== undefined ? { seed } : {}),
      events,
    });
  }

  get isRecording(): boolean {
    return this.recordingEvents !== null;
  }

  startReplay(recording: InputRecording): void {
    const parsed = InputRecordingSchema.parse(recording);
    this.clearDevices();
    this.replayEvents = [...parsed.events].sort((a, b) => a.tick - b.tick);
    this.replayIndex = 0;
    this.tick = 0;
  }

  stopReplay(): void {
    this.replayEvents = null;
    this.replayIndex = 0;
  }

  get isReplaying(): boolean {
    return this.replayEvents !== null;
  }

  // ---------- tick evaluation ----------

  update(gamepads: readonly (GamepadLike | null)[] = []): void {
    if (this.replayEvents !== null) {
      while (this.replayIndex < this.replayEvents.length && this.replayEvents[this.replayIndex].tick <= this.tick) {
        const ev = this.replayEvents[this.replayIndex++];
        this.injected.set(ev.action, { pressed: ev.pressed, value: ev.pressed ? ev.value : 0 });
      }
    }

    for (const action of ALL_INPUT_ACTIONS) {
      let pressed = false;
      let value = 0;

      const inj = this.injected.get(action);
      if (inj && inj.pressed) {
        pressed = true;
        value = Math.max(value, inj.value);
      }

      if (this.replayEvents === null) {
        for (const binding of this.bindings[action]) {
          const v = this.evaluateBinding(binding, gamepads);
          if (v > 0) {
            pressed = true;
            value = Math.max(value, v);
          }
        }
      }

      const prev = this.previous.get(action) ?? false;
      const justPressed = pressed && !prev;
      const justReleased = !pressed && prev;
      this.current.set(action, { pressed, justPressed, justReleased, value });
      this.previous.set(action, pressed);

      if (this.recordingEvents !== null && (justPressed || justReleased)) {
        this.recordingEvents.push({ tick: this.tick, action, pressed, value });
      }
    }

    // Decrement timed injections so they release on subsequent ticks.
    for (let i = this.pendingReleases.length - 1; i >= 0; i--) {
      const item = this.pendingReleases[i];
      item.remainingTicks -= 1;
      if (item.remainingTicks <= 0) {
        this.injected.delete(item.action);
        this.pendingReleases.splice(i, 1);
      }
    }

    this.tick += 1;
  }

  private evaluateBinding(binding: InputBinding, gamepads: readonly (GamepadLike | null)[]): number {
    switch (binding.device) {
      case 'keyboard':
        return this.rawKeys.has(binding.code) ? 1 : 0;
      case 'mouse':
        return this.rawMouse.has(binding.button) ? 1 : 0;
      case 'touch':
        return this.rawTouch.has(binding.region) ? 1 : 0;
      case 'gamepadButton': {
        let max = 0;
        for (const gp of gamepads) {
          const btn = gp?.buttons[binding.index];
          if (btn && (btn.pressed || btn.value > 0.5)) max = Math.max(max, btn.value || 1);
        }
        return max;
      }
      case 'gamepadAxis': {
        let max = 0;
        for (const gp of gamepads) {
          const axis = gp?.axes[binding.index];
          if (typeof axis === 'number' && Number.isFinite(axis)) {
            const signed = axis * binding.direction;
            if (signed >= binding.threshold) max = Math.max(max, Math.min(1, signed));
          }
        }
        return max;
      }
    }
  }

  getAction(action: InputAction): ActionState {
    return this.current.get(action) ?? { pressed: false, justPressed: false, justReleased: false, value: 0 };
  }

  isPressed(action: InputAction): boolean {
    return this.getAction(action).pressed;
  }

  justPressed(action: InputAction): boolean {
    return this.getAction(action).justPressed;
  }

  justReleased(action: InputAction): boolean {
    return this.getAction(action).justReleased;
  }

  getMoveVector(): { x: number; y: number } {
    const x = this.getAction('moveRight').value - this.getAction('moveLeft').value;
    const y = this.getAction('moveDown').value - this.getAction('moveUp').value;
    const len = Math.hypot(x, y);
    if (len > 1) return { x: x / len, y: y / len };
    return { x, y };
  }

  snapshot(): Record<InputAction, ActionState> {
    const out = {} as Record<InputAction, ActionState>;
    for (const action of ALL_INPUT_ACTIONS) out[action] = { ...this.getAction(action) };
    return out;
  }
}

