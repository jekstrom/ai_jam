import { CanvasRigRenderer, type RigBounds } from './canvasRigRenderer.ts';
import { EquipmentRigPlayer, EQUIPMENT_MODES } from './equipment.ts';
import type { RigPlayer } from './player.ts';
import type { CompiledClip } from './solver.ts';

/** One camera envelope covers every action and equipment state, including dropped props. */
export function measureCharacterBounds(
  player: RigPlayer,
  clips: readonly CompiledClip[],
  renderer: CanvasRigRenderer,
): RigBounds {
  const bounds: RigBounds = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  const equipment = player instanceof EquipmentRigPlayer ? player : null;
  const originalMode = equipment?.selectedEquipment ?? 'one-hand';
  for (const mode of equipment ? EQUIPMENT_MODES : ['one-hand'] as const) {
    for (const clip of clips) {
      equipment?.setEquipment(mode);
      player.play(clip.id);
      for (let sample = 0; sample <= 48; sample++) {
        // Loop endpoints wrap to zero; the preceding samples still cover their motion.
        player.seek(clip.duration * sample / 48);
        renderer.includeBounds(player.pose, bounds);
      }
    }
  }
  if (!Number.isFinite(bounds.minX) || bounds.maxX <= bounds.minX || bounds.maxY <= bounds.minY) {
    throw new Error('Character has no visible parts');
  }
  player.play('idle');
  equipment?.setEquipment(originalMode);
  return bounds;
}
