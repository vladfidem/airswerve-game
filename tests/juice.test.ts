import { describe, expect, it } from 'vitest';
import { JuiceState } from '../src/render/JuiceState';

describe('JuiceState (hit-stop, aberration, directional shake, callouts, bursts)', () => {
  it('freezes simulation advance during 40ms hit-stop and resumes cleanly after', () => {
    const juice = new JuiceState();
    juice.ingest([{ type: 'hitstop', durationMs: 40, aberration: 0.8, shake: 0.6 }]);

    expect(juice.isFrozen()).toBe(true);
    expect(juice.aberration).toBeGreaterThanOrEqual(0.8);

    // 20ms elapsed -> still frozen
    const step1 = juice.advance(0.02);
    expect(step1.simFrozen).toBe(true);

    // another 25ms elapsed -> unfrozen
    const step2 = juice.advance(0.025);
    expect(step2.simFrozen).toBe(false);
    expect(juice.isFrozen()).toBe(false);
  });

  it('applies directional shake recoil and decays aberration and shake cleanly to zero', () => {
    const juice = new JuiceState();
    juice.ingest([
      { type: 'hitstop', durationMs: 40, aberration: 0.9, shake: 0.8 },
      { type: 'callout', key: 'smash', x: -10, y: 0, color: 'cyan' },
    ]);

    juice.advance(0.016);
    expect(Math.hypot(juice.shakeOffsetX, juice.shakeOffsetY)).toBeGreaterThan(0);

    // Explicit directional kick
    juice.addDirectionalShake(1, 0, 0.7);
    juice.advance(0.016);
    expect(juice.shakeOffsetX).not.toBe(0);

    // After 1.5s all transient juice has decayed
    for (let i = 0; i < 60; i++) {
      juice.advance(0.025);
    }
    expect(juice.aberration).toBe(0);
    expect(juice.shake).toBe(0);
    expect(juice.shakeOffsetX).toBe(0);
    expect(juice.shakeOffsetY).toBe(0);
  });

  it('ingests Gravity Tennis comic callouts, preserves keys, caps queue at 3, and expires cleanly', () => {
    const juice = new JuiceState();
    juice.ingest([
      { type: 'callout', key: 'serve', x: 0, y: 0, color: 'cyan' },
      { type: 'callout', key: 'perfect', x: -8, y: 2, color: 'lime' },
      { type: 'callout', key: 'clash', x: 0, y: 0, color: 'lime' },
      { type: 'callout', key: 'goal', x: 16, y: 0, color: 'cyan' },
    ]);

    expect(juice.callouts.length).toBe(3);
    expect(juice.callouts.map((c) => c.key)).toEqual(['perfect', 'clash', 'goal']);
    expect(juice.callouts.map((c) => c.text)).toEqual(['PERFECT!', 'CLASH!', 'GOAL!']);

    // Advance past 0.56s lifetime
    juice.advance(0.65);
    expect(juice.callouts.length).toBe(0);
  });

  it('queues and drains particle burst requests and supports full reset', () => {
    const juice = new JuiceState();
    juice.ingest([
      { type: 'burst', x: 3, y: -2, count: 48, color: 'lime', speed: 12 },
      { type: 'burst', x: -4, y: 1, count: 24, color: 'cyan', speed: 8 },
    ]);

    const drained = juice.drainBursts();
    expect(drained.length).toBe(2);
    expect(drained[0].count).toBe(48);
    expect(juice.drainBursts().length).toBe(0);

    juice.ingest([
      { type: 'hitstop', durationMs: 40, aberration: 1, shake: 1 },
      { type: 'callout', key: 'wave', x: 0, y: 0, color: 'fuchsia' },
    ]);
    juice.reset();
    expect(juice.isFrozen()).toBe(false);
    expect(juice.aberration).toBe(0);
    expect(juice.callouts.length).toBe(0);
  });
});
