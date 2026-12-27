import { describe, expect, it } from 'vitest';
import {
  resolveCourtOrientation,
  screenDirToWorld,
  worldTargetToMoveInput,
} from '../src/input/orientationMath';

describe('orientationMath', () => {
  it('selects horizontal on landscape and player-bottom vertical on portrait', () => {
    expect(resolveCourtOrientation(1280, 800, 0)).toBe('horizontal');
    expect(resolveCourtOrientation(1280, 800, 1)).toBe('horizontal');
    expect(resolveCourtOrientation(800, 800, 0)).toBe('horizontal');
    expect(resolveCourtOrientation(390, 844, 0)).toBe('vertical-p1');
    expect(resolveCourtOrientation(390, 844, 1)).toBe('vertical-p2');
  });

  it('rotates screen directions accurately for horizontal, vertical-p1, and vertical-p2', () => {
    // Horizontal: identity
    expect(screenDirToWorld(1, 0, 'horizontal')).toEqual({ x: 1, y: 0 });
    expect(screenDirToWorld(0, 1, 'horizontal')).toEqual({ x: 0, y: 1 });

    // Vertical P1 (Cyan -X bottom, Fuchsia +X top): up -> +X, right -> -Y
    expect(screenDirToWorld(0, 1, 'vertical-p1')).toEqual({ x: 1, y: 0 });
    expect(screenDirToWorld(1, 0, 'vertical-p1')).toEqual({ x: 0, y: -1 });

    // Vertical P2 (Fuchsia +X bottom, Cyan -X top): up -> -X, right -> +Y
    expect(screenDirToWorld(0, 1, 'vertical-p2')).toEqual({ x: -1, y: 0 });
    expect(screenDirToWorld(1, 0, 'vertical-p2')).toEqual({ x: 0, y: 1 });
  });

  it('computes smooth clamped proportional steering with deadzone', () => {
    // Inside deadzone -> zero
    expect(worldTargetToMoveInput({ x: 0, y: 0 }, { x: 0.1, y: 0.1 })).toEqual({ x: 0, y: 0 });

    // Mid-distance -> partial smooth magnitude between 0 and 1
    const mid = worldTargetToMoveInput({ x: 0, y: 0 }, { x: 0.91, y: 0 }, 0.22, 1.6);
    expect(mid.x).toBeCloseTo(0.5, 2);
    expect(mid.y).toBeCloseTo(0, 4);

    // Far target -> clamped unit magnitude
    const far = worldTargetToMoveInput({ x: 0, y: 0 }, { x: 10, y: 10 }, 0.22, 1.6);
    expect(Math.hypot(far.x, far.y)).toBeCloseTo(1, 4);
    expect(far.x).toBeCloseTo(Math.SQRT1_2, 4);
    expect(far.y).toBeCloseTo(Math.SQRT1_2, 4);
  });
});
