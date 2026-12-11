import { describe, expect, it } from 'vitest';
import { ARENA_CONFIG, ZERO_INPUT } from '../src/game/types';
import { GameSimulation } from '../src/game/engine/GameSimulation';
import { BotController } from '../src/game/engine/BotController';

describe('GameSimulation — Co-op Arena', () => {
  it('slices unshielded enemies caught across a taut tether and emits 40ms hit-stop juice', async () => {
    const sim = await GameSimulation.create({ mode: 'coop' });
    try {
      sim.debugSetPlayers({ x: -5.5, y: 0 }, { x: 5.5, y: 0 });
      sim.debugClearEnemies();
      sim.debugSpawnEnemy({ kind: 'chaser', x: 0, y: 0, hp: 1, shieldHp: 0 });

      sim.step(ARENA_CONFIG.fixedDt, [ZERO_INPUT, ZERO_INPUT]);
      const snap = sim.getSnapshot();
      const events = sim.drainEvents();

      expect(snap.enemies.length).toBe(0);
      expect(snap.score).toBeGreaterThan(0);
      expect(snap.combo).toBeGreaterThanOrEqual(1);
      expect(events.some((e) => e.type === 'hitstop' && e.durationMs >= 40)).toBe(true);
      expect(events.some((e) => e.type === 'callout' && e.key === 'sliced')).toBe(true);
    } finally {
      sim.dispose();
    }
  });

  it('requires a slingshot-boosted partner impact to shatter a shielded enemy', async () => {
    const sim = await GameSimulation.create({ mode: 'coop' });
    try {
      sim.debugSetPlayers({ x: -5.5, y: 0 }, { x: 5.5, y: 0 });
      sim.debugClearEnemies();
      sim.debugSpawnEnemy({ kind: 'shielded', x: 0, y: 0, hp: 2, shieldHp: 1 });

      // Taut beam alone should NOT shatter shield
      sim.step(ARENA_CONFIG.fixedDt, [ZERO_INPUT, ZERO_INPUT]);
      expect(sim.getSnapshot().enemies[0]?.shieldHp).toBe(1);

      // Player 0 triggers slingshot snap to launch Player 1 straight through the shielded brute at (0,0)
      sim.step(ARENA_CONFIG.fixedDt, [
        { moveX: 0, moveY: 0, dash: false, snap: true },
        ZERO_INPUT,
      ]);

      // Advance simulation so slingshot-boosted P1 collides with enemy at origin
      let shattered = false;
      for (let i = 0; i < 60; i++) {
        sim.step(ARENA_CONFIG.fixedDt, [ZERO_INPUT, ZERO_INPUT]);
        const ev = sim.drainEvents();
        if (ev.some((e) => e.type === 'callout' && e.key === 'shatter')) {
          shattered = true;
          break;
        }
      }

      expect(shattered).toBe(true);
    } finally {
      sim.dispose();
    }
  });

  it('marks victory when the Prism Warden boss is defeated', async () => {
    const sim = await GameSimulation.create({ mode: 'coop' });
    try {
      sim.debugSetWave(4);
      sim.debugClearEnemies();
      sim.debugSetPlayers({ x: -5.5, y: 0 }, { x: 5.5, y: 0 });
      sim.debugSpawnEnemy({ kind: 'boss', x: 0, y: 0, hp: 1, shieldHp: 0 });

      sim.step(ARENA_CONFIG.fixedDt, [ZERO_INPUT, ZERO_INPUT]);
      const snap = sim.getSnapshot();
      expect(snap.status).toBe('victory');
    } finally {
      sim.dispose();
    }
  });
});

describe('GameSimulation — Versus 1v1 Kinetic Pinball', () => {
  it('accelerates the unstable orb into overdrive when whipped by the tether snap', async () => {
    const sim = await GameSimulation.create({ mode: 'versus' });
    try {
      sim.debugSetPlayers({ x: -4.5, y: -4 }, { x: -4.5, y: 4 });
      sim.debugSetOrb(-4.2, 0, -14, 0, 1.8);

      sim.step(ARENA_CONFIG.fixedDt, [
        { moveX: 1, moveY: 0, dash: false, snap: true },
        ZERO_INPUT,
      ]);
      const snap = sim.getSnapshot();
      const events = sim.drainEvents();

      expect(snap.orb.speedMultiplier).toBeGreaterThan(2.0);
      expect(snap.orb.overdrive).toBe(true);
      expect(events.some((e) => e.type === 'hitstop')).toBe(true);
    } finally {
      sim.dispose();
    }
  });

  it('awards a goal and declares winner when the orb breaches an end wall at match point', async () => {
    const sim = await GameSimulation.create({ mode: 'versus', versusTarget: 1 });
    try {
      sim.debugSetPlayers({ x: -8, y: 5 }, { x: 8, y: 5 });
      sim.debugSetOrb(ARENA_CONFIG.halfWidth - 0.85, 0, 32, 0, 2.0);

      for (let i = 0; i < 15; i++) {
        sim.step(ARENA_CONFIG.fixedDt, [ZERO_INPUT, ZERO_INPUT]);
        if (sim.getSnapshot().status === 'victory') break;
      }

      const snap = sim.getSnapshot();
      expect(snap.versusScore[0]).toBe(1);
      expect(snap.status).toBe('victory');
      expect(snap.winner).toBe(0);
    } finally {
      sim.dispose();
    }
  });
});

describe('BotController', () => {
  it('produces valid bounded movement vectors in both Co-op and Versus modes', async () => {
    const bot = new BotController(1);

    const coop = await GameSimulation.create({ mode: 'coop' });
    const coopInput = bot.computeInput(coop.getSnapshot());
    expect(Math.hypot(coopInput.moveX, coopInput.moveY)).toBeLessThanOrEqual(1.01);
    coop.dispose();

    const versus = await GameSimulation.create({ mode: 'versus' });
    const versusInput = bot.computeInput(versus.getSnapshot());
    expect(Math.hypot(versusInput.moveX, versusInput.moveY)).toBeLessThanOrEqual(1.01);
    versus.dispose();
  });
});
