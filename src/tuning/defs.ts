/**
 * Tunable declarations. Generic starter values for the neutral test scene only;
 * replace them with the game's own tunables after kickoff.
 *
 * Keys are dotted "group.name". Every declaration has a default, and numbers
 * have min/max. The registry validates this at startup.
 */
import type { TunableDecls } from './registry.ts';

export const TUNABLE_DEFS = {
  'scene.speed': {
    kind: 'number', group: 'scene', description: 'Square speed in logical pixels per second',
    default: 180, min: 0, max: 1200, step: 5,
  },
  'scene.squareSize': {
    kind: 'number', group: 'scene', description: 'Square side length in logical pixels',
    default: 48, min: 4, max: 240, step: 1,
  },
  'scene.hueStepMin': {
    kind: 'number', group: 'scene', description: 'Smallest hue change on bounce (degrees)',
    default: 30, min: 0, max: 360, step: 1, integer: true,
  },
  'scene.hueStepMax': {
    kind: 'number', group: 'scene', description: 'Largest hue change on bounce (degrees)',
    default: 90, min: 0, max: 360, step: 1, integer: true,
  },
  'render.showBorder': {
    kind: 'boolean', group: 'render', description: 'Draw the stage border', default: true,
  },
  'render.saturation': {
    kind: 'number', group: 'render', description: 'Square colour saturation (percent)',
    default: 60, min: 0, max: 100, step: 1,
  },
  'render.lightness': {
    kind: 'number', group: 'render', description: 'Square colour lightness (percent)',
    default: 55, min: 0, max: 100, step: 1,
  },
  'render.background': {
    kind: 'enum', group: 'render', description: 'Stage background', default: 'dark',
    options: ['dark', 'darker', 'slate'],
  },
} as const satisfies TunableDecls;

export type AppTunableDecls = typeof TUNABLE_DEFS;
