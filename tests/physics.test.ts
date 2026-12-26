import { describe, expect, it } from 'vitest';
import { ARENA_CONFIG, ZERO_INPUT } from '../src/game/types';
import { RapierWorld } from '../src/game/physics/RapierWorld';

describe('RapierWorld — Gravity Tennis court physics', () => {
  it('clamps Player 1 (left) and Player 2 (right) strictly to their own side of the center net', async () => {
    const world = await RapierWorld.create(ARENA_CONFIG);
    try {
      world.setPlayerPosition(0, -2, 0);
      world.setPlayerPosition(1, 2, 0);

      // Dash both players aggressively straight toward the center net (x = 0)
      world.applyDashImpulse(0, 1, 0, 55);
      world.applyDashImpulse(1, -1, 0, 55);

      for (let i = 0; i < 45; i++) {
        world.step(ARENA_CONFIG.fixedDt, [
          { moveX: 1, moveY: 0, smash: false, wave: false },
          { moveX: -1, moveY: 0, smash: false, wave: false },
        ]);
      }

      const p0 = world.getPlayerBodyState(0);
      const p1 = world.getPlayerBodyState(1);
      expect(p0.x).toBeLessThanOrEqual(-ARENA_CONFIG.netClearance + 1e-4);
      expect(p1.x).toBeGreaterThanOrEqual(ARENA_CONFIG.netClearance - 1e-4);
    } finally {
      world.dispose();
    }
  });

  it('keeps players bounded within outer baselines and top/bottom court walls on dive-dash', async () => {
    const world = await RapierWorld.create(ARENA_CONFIG);
    try {
      world.setPlayerPosition(0, -ARENA_CONFIG.halfWidth + 2, ARENA_CONFIG.halfHeight - 1.5);
      world.applyDashImpulse(0, -1, 1, 50);

      for (let i = 0; i < 40; i++) {
        world.step(ARENA_CONFIG.fixedDt, [
          { moveX: -1, moveY: 1, smash: false, wave: false },
          ZERO_INPUT,
        ]);
      }

      const p0 = world.getPlayerBodyState(0);
      const bounds = world.getPlayerBounds(0);
      expect(p0.x).toBeGreaterThanOrEqual(bounds.minX - 1e-4);
      expect(p0.y).toBeLessThanOrEqual(bounds.maxY + 1e-4);
    } finally {
      world.dispose();
    }
  });

  it('bounces the dynamic ball crisply off top and bottom walls with high restitution', async () => {
    const world = await RapierWorld.create(ARENA_CONFIG);
    try {
      world.spawnBall(0, ARENA_CONFIG.halfHeight - 1.1, 10, 22);
      for (let i = 0; i < 25; i++) {
        world.step(ARENA_CONFIG.fixedDt, [ZERO_INPUT, ZERO_INPUT]);
      }

      const ball = world.getBallBodyState();
      expect(ball).not.toBeNull();
      // Reflected downward with high restitution while maintaining horizontal velocity
      expect(ball!.vy).toBeLessThan(-18);
      expect(ball!.vx).toBeGreaterThan(8);
    } finally {
      world.dispose();
    }
  });

  it('leaves left and right goal baselines open so the ball crosses beyond ±halfWidth', async () => {
    const world = await RapierWorld.create(ARENA_CONFIG);
    try {
      world.spawnBall(ARENA_CONFIG.halfWidth - 1.0, 0, 24, 0);
      for (let i = 0; i < 20; i++) {
        world.step(ARENA_CONFIG.fixedDt, [ZERO_INPUT, ZERO_INPUT]);
      }

      const ball = world.getBallBodyState();
      expect(ball).not.toBeNull();
      expect(ball!.x).toBeGreaterThan(ARENA_CONFIG.halfWidth + 0.5);
    } finally {
      world.dispose();
    }
  });

  it('applies snappy dive-dash impulses in the requested direction', async () => {
    const world = await RapierWorld.create(ARENA_CONFIG);
    try {
      world.setPlayerPosition(0, -8, 0);
      world.applyDashImpulse(0, 0, 1, 44);
      const p0 = world.getPlayerBodyState(0);
      expect(p0.vy).toBeGreaterThan(15);
    } finally {
      world.dispose();
    }
  });
});
