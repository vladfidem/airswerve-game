import type { PlayerId, Vec2 } from '../game/types';
import { clamp } from '../game/physics/GravityField';

export type CourtOrientation = 'horizontal' | 'vertical-p1' | 'vertical-p2';

/**
 * Resolves the camera/input orientation from viewport dimensions and local player side.
 * - Landscape (`width >= height`): classic horizontal court (Cyan -X left, Fuchsia +X right).
 * - Portrait (`height > width`): vertical court rotated 90° so the local player is always
 *   at the bottom and the opponent is always at the top.
 */
export function resolveCourtOrientation(
  width: number,
  height: number,
  localSide: PlayerId,
): CourtOrientation {
  if (width >= height) {
    return 'horizontal';
  }
  return localSide === 1 ? 'vertical-p2' : 'vertical-p1';
}

/**
 * Converts a 2D screen-space directional vector (`+X` right, `+Y` up) into
 * authoritative world coordinates for the given court orientation.
 */
export function screenDirToWorld(
  screenX: number,
  screenY: number,
  orientation: CourtOrientation,
): Vec2 {
  const cleanZero = (v: number) => (v === 0 ? 0 : v);
  if (orientation === 'vertical-p1') {
    // Cyan (-X) bottom, Fuchsia (+X) top -> up is +X, right is -Y
    return { x: cleanZero(screenY), y: cleanZero(-screenX) };
  }
  if (orientation === 'vertical-p2') {
    // Fuchsia (+X) bottom, Cyan (-X) top -> up is -X, right is +Y
    return { x: cleanZero(-screenY), y: cleanZero(screenX) };
  }
  return { x: cleanZero(screenX), y: cleanZero(screenY) };
}

/**
 * Smooth proportional steering vector from current player position toward a
 * world-space pointer/touch target, clamped to magnitude <= 1 with a deadzone
 * to prevent jitter when parked directly on the cursor.
 */
export function worldTargetToMoveInput(
  playerPos: Vec2,
  targetPos: Vec2,
  deadzone = 0.22,
  fullSpeedDist = 1.6,
): Vec2 {
  const dx = targetPos.x - playerPos.x;
  const dy = targetPos.y - playerPos.y;
  const dist = Math.hypot(dx, dy);

  if (dist <= deadzone || dist < 1e-6) {
    return { x: 0, y: 0 };
  }

  const span = Math.max(0.001, fullSpeedDist - deadzone);
  const strength = clamp((dist - deadzone) / span, 0, 1);
  return {
    x: (dx / dist) * strength,
    y: (dy / dist) * strength,
  };
}
