import { describe, expect, it } from 'vitest';
import { ARENA_CONFIG } from '../src/game/types';
import {
  computeTetherTension,
  segmentCircleIntersection,
  computeWhipLaunchVelocity,
} from '../src/game/physics/tetherMath';
import { RapierWorld } from '../src/game/physics/RapierWorld';

describe('tether geometry & math', () => {
  it('returns zero tension inside rest length and ramps to 1 at max length', () => {
    expect(computeTetherTension(3, ARENA_CONFIG)).toBe(0);
    expect(computeTetherTension(ARENA_CONFIG.tetherRestLength, ARENA_CONFIG)).toBe(0);

    const mid = (ARENA_CONFIG.tetherRestLength + ARENA_CONFIG.tetherMaxLength) / 2;
    expect(computeTetherTension(mid, ARENA_CONFIG)).toBeCloseTo(0.5, 4);
    expect(computeTetherTension(ARENA_CONFIG.tetherMaxLength + 5, ARENA_CONFIG)).toBe(1);
  });

  it('detects circle intersection along the tether segment with closest point', () => {
    const hit = segmentCircleIntersection(
      { x: -5, y: 0 },
      { x: 5, y: 0 },
      { x: 1, y: 0.4 },
      0.7,
    );
    expect(hit.intersects).toBe(true);
    expect(hit.closest.x).toBeCloseTo(1, 4);
    expect(hit.closest.y).toBeCloseTo(0, 4);

    const miss = segmentCircleIntersection(
      { x: -5, y: 0 },
      { x: 5, y: 0 },
      { x: 1, y: 2.5 },
      0.7,
    );
    expect(miss.intersects).toBe(false);
  });

  it('launches an orb perpendicular to a taut tether with boosted speed', () => {
    const launch = computeWhipLaunchVelocity(
      { x: 0, y: -4 },
      { x: 0, y: 4 },
      { x: 2, y: 0 },
      { x: -10, y: 0 },
      1.5,
    );
    // Tether runs vertically along x=0, orb is on +x side -> launches in +x direction faster than incoming
    expect(launch.x).toBeGreaterThan(14);
    expect(Math.hypot(launch.x, launch.y)).toBeGreaterThan(14);
  });
});

describe('RapierWorld deterministic 2D physics', () => {
  it('pulls two stretched avatars back together via the elastic tether spring', async () => {
    const world = await RapierWorld.create(ARENA_CONFIG);
    try {
      world.setPlayerPosition(0, -6, 0);
      world.setPlayerPosition(1, 6, 0);
      const initialDist = world.getTetherLength();
      expect(initialDist).toBeCloseTo(12, 2);

      for (let i = 0; i < 60; i++) {
        world.step(ARENA_CONFIG.fixedDt, [
          { moveX: 0, moveY: 0, dash: false, snap: false },
          { moveX: 0, moveY: 0, dash: false, snap: false },
        ]);
      }

      expect(world.getTetherLength()).toBeLessThan(initialDist - 1.5);
    } finally {
      world.dispose();
    }
  });

  it('keeps players bounded inside the arena walls on high-speed dash', async () => {
    const world = await RapierWorld.create(ARENA_CONFIG);
    try {
      world.setPlayerPosition(0, ARENA_CONFIG.halfWidth - 1.5, 0);
      world.setPlayerPosition(1, ARENA_CONFIG.halfWidth - 3.5, 0);
      world.applyDashImpulse(0, 1, 0, 45);

      for (let i = 0; i < 40; i++) {
        world.step(ARENA_CONFIG.fixedDt, [
          { moveX: 1, moveY: 0, dash: false, snap: false },
          { moveX: 0, moveY: 0, dash: false, snap: false },
        ]);
      }

      const p0 = world.getPlayerBodyState(0);
      expect(p0.x).toBeLessThanOrEqual(ARENA_CONFIG.halfWidth - ARENA_CONFIG.playerRadius + 0.15);
    } finally {
      world.dispose();
    }
  });

  it('catapults the tethered partner when slingshot snap is triggered under tension', async () => {
    const world = await RapierWorld.create(ARENA_CONFIG);
    try {
      world.setPlayerPosition(0, -5, 0);
      world.setPlayerPosition(1, 5, 0);

      const triggered = world.applySlingshotSnap(0);
      expect(triggered).toBe(true);

      const p1 = world.getPlayerBodyState(1);
      // Player 1 is flung hard toward Player 0 (-x direction)
      expect(p1.vx).toBeLessThan(-18);
    } finally {
      world.dispose();
    }
  });

  it('bounces the dynamic pinball orb off arena walls with high restitution', async () => {
    const world = await RapierWorld.create(ARENA_CONFIG);
    try {
      world.spawnOrb(0, ARENA_CONFIG.halfHeight - 1.2, 0, 22);
      for (let i = 0; i < 30; i++) {
        world.step(ARENA_CONFIG.fixedDt, [
          { moveX: 0, moveY: 0, dash: false, snap: false },
          { moveX: 0, moveY: 0, dash: false, snap: false },
        ]);
      }
      const orb = world.getOrbBodyState();
      expect(orb).not.toBeNull();
      // Reflected downward after hitting top wall
      expect(orb!.vy).toBeLessThan(-10);
    } finally {
      world.dispose();
    }
  });
});
