/**
 * Browser DOM adapter for src/systems/accessibility.ts.
 */
import { getColorblindPalette, type AccessibilitySettings } from '../systems/accessibility.ts';

export function detectSystemReducedMotion(): boolean {
  try {
    return typeof window !== 'undefined'
      && typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

export function applyAccessibilityToDocument(
  settings: AccessibilitySettings,
  root: HTMLElement | null = typeof document !== 'undefined' ? document.documentElement : null,
): void {
  if (!root) return;
  const palette = getColorblindPalette(settings.colorblindMode);
  root.dataset.reducedMotion = settings.reducedMotion ? 'true' : 'false';
  root.dataset.colorblind = settings.colorblindMode;
  root.dataset.highContrastFocus = settings.highContrastFocus ? 'true' : 'false';
  root.style.setProperty('--ui-text-scale', String(settings.textScale));
  root.style.setProperty('--ui-scale', String(settings.uiScale));
  root.style.setProperty('--ui-bg', palette.bg);
  root.style.setProperty('--ui-surface', palette.surface);
  root.style.setProperty('--ui-border', palette.border);
  root.style.setProperty('--ui-text', palette.text);
  root.style.setProperty('--ui-muted', palette.muted);
  root.style.setProperty('--ui-accent', palette.accent);
  root.style.setProperty('--ui-accent-text', palette.accentText);
  root.style.setProperty('--ui-success', palette.success);
  root.style.setProperty('--ui-warning', palette.warning);
  root.style.setProperty('--ui-danger', palette.danger);
}
