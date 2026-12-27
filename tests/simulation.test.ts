import { describe, expect, it } from 'vitest';
import { ARENA_CONFIG, ZERO_INPUT, type AiDifficulty } from '../src/game/types';
import { GameSimulation } from '../src/game/engine/GameSimulation';
import { BotController } from '../src/game/engine/BotController';

describe('GameSimulation — CHROMA COURT (Gravity Tennis)', () => {
  it('transitions from 0.85s serve telegraph into live playing state with a launched ball', async () => {
    const sim = await GameSimulation.create({ status: 'serve' });
    try {
      const initial = sim.getSnapshot();
      expect(initial.status).toBe('serve');
      expect(initial.serveCountdown).toBeCloseTo(ARENA_CONFIG.serveDuration, 2);
      expect(Math.hypot(initial.serveDirection.x, initial.serveDirection.y)).toBeCloseTo(1, 2);

      // Step past 0.85s serve countdown
      for (let i = 0; i < 110; i++) {
        sim.step(ARENA_CONFIG.fixedDt, [ZERO_INPUT, ZERO_INPUT]);
      }

      const snap = sim.getSnapshot();
      const events = sim.drainEvents();
      expect(snap.status).toBe('playing');
      expect(Math.hypot(snap.ball.vx, snap.ball.vy)).toBeGreaterThan(10);
      expect(snap.ball.trajectoryPreview.length).toBe(14);
      expect(events.some((e) => e.type === 'callout' && e.key === 'serve')).toBe(true);
      expect(events.some((e) => e.type === 'sfx' && e.sound === 'serve')).toBe(true);
    } finally {
      sim.dispose();
    }
  });

  it('auto-bounces the ball cleanly across the net on sphere contact', async () => {
    const sim = await GameSimulation.create({ status: 'playing' });
    try {
      sim.debugSetPlayers({ x: -10, y: 0 }, { x: 10, y: 0 });
      sim.debugSetBall(-8.9, 0.2, -15, 0, 1.0);

      for (let i = 0; i < 6; i++) {
        sim.step(ARENA_CONFIG.fixedDt, [ZERO_INPUT, ZERO_INPUT]);
      }

      const snap = sim.getSnapshot();
      const events = sim.drainEvents();
      expect(snap.ball.vx).toBeGreaterThan(10);
      expect(snap.ball.lastHitBy).toBe(0);
      expect(snap.ball.rallyCount).toBeGreaterThanOrEqual(1);
      expect(events.some((e) => e.type === 'sfx' && e.sound === 'bounce')).toBe(true);
    } finally {
      sim.dispose();
    }
  });

  it('triggers directional SMASH inside Strike Ring with speed ramp, 40ms hit-stop, and gravity crater', async () => {
    const sim = await GameSimulation.create({ status: 'playing' });
    try {
      sim.debugSetPlayers({ x: -10, y: 0 }, { x: 10, y: 0 });
      // Inside strikeRadius (2.7) and sweet spot (< 1.95)
      sim.debugSetBall(-8.3, 0, -14, 0, 1.0);

      expect(sim.getSnapshot().players[0].ballInStrikeZone).toBe(true);

      // Hold Up (moveY = 1) + SMASH -> slices upward toward top-right corner!
      sim.step(ARENA_CONFIG.fixedDt, [
        { moveX: 0, moveY: 1, smash: true, wave: false },
        ZERO_INPUT,
      ]);

      const snap = sim.getSnapshot();
      const events = sim.drainEvents();

      expect(snap.ball.vx).toBeGreaterThan(12);
      expect(snap.ball.vy).toBeGreaterThan(6);
      expect(snap.ball.speedMultiplier).toBeGreaterThanOrEqual(1.28);
      expect(snap.stats.smashes[0]).toBe(1);
      expect(snap.stats.longestRally).toBeGreaterThanOrEqual(1);
      expect(snap.stats.maxBallSpeed).toBeCloseTo(snap.ball.speedMultiplier, 4);
      expect(snap.wells.length).toBeGreaterThanOrEqual(1);
      expect(events.some((e) => e.type === 'hitstop' && e.durationMs >= 40)).toBe(true);
      expect(
        events.some((e) => e.type === 'callout' && (e.key === 'smash' || e.key === 'perfect')),
      ).toBe(true);
    } finally {
      sim.dispose();
    }
  });

  it('performs a Dive Dash when SMASH is pressed outside the Strike Ring', async () => {
    const sim = await GameSimulation.create({ status: 'playing' });
    try {
      sim.debugSetPlayers({ x: -10, y: 0 }, { x: 10, y: 0 });
      // Ball far away on opponent side
      sim.debugSetBall(6, 0, 12, 0, 1.0);

      expect(sim.getSnapshot().players[0].ballInStrikeZone).toBe(false);

      sim.step(ARENA_CONFIG.fixedDt, [
        { moveX: 0, moveY: 1, smash: true, wave: false },
        ZERO_INPUT,
      ]);

      const snap = sim.getSnapshot();
      const events = sim.drainEvents();
      expect(snap.players[0].vy).toBeGreaterThan(12);
      expect(snap.players[0].dashCooldown).toBeGreaterThan(0);
      expect(events.some((e) => e.type === 'sfx' && e.sound === 'dash')).toBe(true);
    } finally {
      sim.dispose();
    }
  });

  it('curves a straight-flying ball via WAVE gravity deformation and triggers CLASH on opposing waves', async () => {
    const sim = await GameSimulation.create({ status: 'playing' });
    try {
      sim.debugSetPlayers({ x: -7, y: -3.5 }, { x: 7, y: 3.5 });
      // Ball flying straight horizontally along y = 0
      sim.debugSetBall(-3, 0, 13, 0, 1.0);

      // Both players launch opposing Gravity Waves!
      sim.step(ARENA_CONFIG.fixedDt, [
        { moveX: 0, moveY: 0, smash: false, wave: true },
        { moveX: 0, moveY: 0, smash: false, wave: true },
      ]);

      let sawClash = false;
      let maxAbsVy = 0;

      for (let i = 0; i < 85; i++) {
        sim.step(ARENA_CONFIG.fixedDt, [ZERO_INPUT, ZERO_INPUT]);
        const snap = sim.getSnapshot();
        maxAbsVy = Math.max(maxAbsVy, Math.abs(snap.ball.vy));
        const ev = sim.drainEvents();
        if (ev.some((e) => e.type === 'callout' && e.key === 'clash')) {
          sawClash = true;
        }
      }

      // Gravity waves + wells visibly curved the horizontal ball and triggered CLASH!
      expect(maxAbsVy).toBeGreaterThan(2.0);
      expect(sawClash).toBe(true);
    } finally {
      sim.dispose();
    }
  });

  it('awards goals on baseline breach and declares victory at targetScore (first to 5)', async () => {
    const sim = await GameSimulation.create({ status: 'playing', targetScore: 5 });
    try {
      sim.debugSetPlayers({ x: -10, y: 6 }, { x: 10, y: 6 });
      sim.debugSetScore(4, 2);
      sim.debugSetBall(ARENA_CONFIG.halfWidth - 0.6, 0, 30, 0, 2.0);

      for (let i = 0; i < 15; i++) {
        sim.step(ARENA_CONFIG.fixedDt, [ZERO_INPUT, ZERO_INPUT]);
        if (sim.getSnapshot().status === 'victory') break;
      }

      const snap = sim.getSnapshot();
      const events = sim.drainEvents();
      expect(snap.score).toEqual([5, 2]);
      expect(snap.status).toBe('victory');
      expect(snap.winner).toBe(0);
      expect(events.some((e) => e.type === 'sfx' && e.sound === 'victory')).toBe(true);
    } finally {
      sim.dispose();
    }
  });

  it('runs a live AI-vs-AI Gravity Tennis rally in attract mode while keeping status attract', async () => {
    const sim = await GameSimulation.create({ status: 'attract' });
    try {
      for (let i = 0; i < 240; i++) {
        sim.step(ARENA_CONFIG.fixedDt, [ZERO_INPUT, ZERO_INPUT]);
      }
      const snap = sim.getSnapshot();
      expect(snap.status).toBe('attract');
      expect(snap.ball.active).toBe(true);
    } finally {
      sim.dispose();
    }
  });
});

describe('BotController — 3 AI difficulties', () => {
  it('produces valid bounded inputs across chill, pro, and acid difficulties', async () => {
    const sim = await GameSimulation.create({ status: 'playing' });
    try {
      sim.debugSetPlayers({ x: -9, y: -2 }, { x: 9, y: 0 });
      sim.debugSetBall(7.5, 0.5, 16, 2, 1.4);
      const snap = sim.getSnapshot();

      const difficulties: AiDifficulty[] = ['chill', 'pro', 'acid'];
      for (const diff of difficulties) {
        const bot = new BotController(1, diff);
        const inp = bot.computeInput(snap);
        expect(Math.hypot(inp.moveX, inp.moveY)).toBeLessThanOrEqual(1.01);
        expect(typeof inp.smash).toBe('boolean');
        expect(typeof inp.wave).toBe('boolean');
      }
    } finally {
      sim.dispose();
    }
  });
});
