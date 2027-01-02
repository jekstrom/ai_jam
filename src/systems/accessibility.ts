/**
 * Accessibility settings, colorblind-safe palette hooks, reduced motion,
 * text scaling, and persistence via SaveSlot.
 *
 * Core logic is DOM-free; applyAccessibilityToDocument() is an explicit browser helper.
 */
import { z } from 'zod';
import { SaveSlot, type KeyValueStore } from '../engine/save.ts';

export const ColorblindModeSchema = z.enum([
  'none',
  'protanopia',
  'deuteranopia',
  'tritanopia',
  'high-contrast',
]);

export type ColorblindMode = z.infer<typeof ColorblindModeSchema>;

export const AccessibilitySettingsSchema = z.strictObject({
  reducedMotion: z.boolean().default(false),
  colorblindMode: ColorblindModeSchema.default('none'),
  textScale: z.number().min(0.75).max(1.75).finite().default(1),
  uiScale: z.number().min(0.7).max(1.3).finite().default(1),
  highContrastFocus: z.boolean().default(false),
});

export type AccessibilitySettings = z.infer<typeof AccessibilitySettingsSchema>;

export const AccessibilityPatchSchema = z.strictObject({
  reducedMotion: z.boolean().optional(),
  colorblindMode: ColorblindModeSchema.optional(),
  textScale: z.number().min(0.75).max(1.75).finite().optional(),
  uiScale: z.number().min(0.7).max(1.3).finite().optional(),
  highContrastFocus: z.boolean().optional(),
});
export type AccessibilityPatch = z.infer<typeof AccessibilityPatchSchema>;

export interface SemanticPalette {
  bg: string;
  surface: string;
  border: string;
  text: string;
  muted: string;
  accent: string;
  accentText: string;
  success: string;
  warning: string;
  danger: string;
}

/**
 * Okabe-Ito / colorblind-safe neutral semantic palettes.
 * Themes only via CSS variables; no game-specific branding.
 */
const PALETTES: Readonly<Record<ColorblindMode, SemanticPalette>> = {
  none: {
    bg: '#111318',
    surface: '#1b1f28',
    border: '#32394a',
    text: '#eef1f6',
    muted: '#9ba3b4',
    accent: '#4f8ff7',
    accentText: '#0b0e14',
    success: '#3fb950',
    warning: '#d29922',
    danger: '#f85149',
  },
  protanopia: {
    bg: '#111318',
    surface: '#1b1f28',
    border: '#3a4254',
    text: '#f2f4f8',
    muted: '#a4aec0',
    accent: '#0072b2',
    accentText: '#ffffff',
    success: '#56b4e9',
    warning: '#f0e442',
    danger: '#e69f00',
  },
  deuteranopia: {
    bg: '#111318',
    surface: '#1b1f28',
    border: '#3a4254',
    text: '#f2f4f8',
    muted: '#a4aec0',
    accent: '#0072b2',
    accentText: '#ffffff',
    success: '#56b4e9',
    warning: '#f0e442',
    danger: '#d55e00',
  },
  tritanopia: {
    bg: '#111318',
    surface: '#1b1f28',
    border: '#3a4254',
    text: '#f2f4f8',
    muted: '#a4aec0',
    accent: '#cc79a7',
    accentText: '#0b0e14',
    success: '#009e73',
    warning: '#f0e442',
    danger: '#d55e00',
  },
  'high-contrast': {
    bg: '#000000',
    surface: '#0d0d0d',
    border: '#ffffff',
    text: '#ffffff',
    muted: '#d4d4d4',
    accent: '#ffeb3b',
    accentText: '#000000',
    success: '#00e676',
    warning: '#ffab00',
    danger: '#ff5252',
  },
};

export function getColorblindPalette(mode: ColorblindMode): SemanticPalette {
  return PALETTES[mode];
}

export function defaultAccessibilitySettings(preferReducedMotion = false): AccessibilitySettings {
  return {
    reducedMotion: preferReducedMotion,
    colorblindMode: 'none',
    textScale: 1,
    uiScale: 1,
    highContrastFocus: false,
  };
}

export function clampTextScale(scale: number): number {
  if (!Number.isFinite(scale)) return 1;
  return Math.min(1.75, Math.max(0.75, Math.round(scale * 100) / 100));
}

export type AccessibilityListener = (settings: AccessibilitySettings) => void;

export class AccessibilityStore {
  private settings: AccessibilitySettings;
  private readonly saveSlot: SaveSlot<AccessibilitySettings>;
  private readonly listeners = new Set<AccessibilityListener>();

  constructor(options?: { storage?: KeyValueStore | null; key?: string; preferReducedMotion?: boolean }) {
    const preferReduced = options?.preferReducedMotion ?? false;
    this.saveSlot = new SaveSlot<AccessibilitySettings>({
      key: options?.key ?? 'starter_accessibility_v1',
      version: 1,
      defaults: () => defaultAccessibilitySettings(preferReduced),
      storage: options?.storage,
    });
    const loaded = this.saveSlot.load();
    const parsed = loaded ? AccessibilitySettingsSchema.safeParse(loaded) : null;
    this.settings = parsed && parsed.success ? parsed.data : defaultAccessibilitySettings(preferReduced);
  }

  get(): AccessibilitySettings {
    return { ...this.settings };
  }

  palette(): SemanticPalette {
    return getColorblindPalette(this.settings.colorblindMode);
  }

  update(patch: AccessibilityPatch): AccessibilitySettings {
    const parsedPatch = AccessibilityPatchSchema.parse(patch);
    const merged: AccessibilitySettings = AccessibilitySettingsSchema.parse({
      ...this.settings,
      ...parsedPatch,
      textScale: parsedPatch.textScale !== undefined ? clampTextScale(parsedPatch.textScale) : this.settings.textScale,
    });
    this.settings = merged;
    this.saveSlot.save(merged);
    for (const listener of this.listeners) listener(this.get());
    return this.get();
  }

  reset(): AccessibilitySettings {
    this.settings = defaultAccessibilitySettings(false);
    this.saveSlot.save(this.settings);
    for (const listener of this.listeners) listener(this.get());
    return this.get();
  }

  subscribe(listener: AccessibilityListener): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }
}

