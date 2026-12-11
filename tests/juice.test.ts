import { describe, expect, it } from 'vitest';
import { JuiceState } from '../src/render/JuiceState';

describe('JuiceState (hit-stop, shockwaves, aberration, callouts)', () => {
  it('freezes simulation advance during 40ms hit-stop and resumes cleanly after', () => {
    const juice = new JuiceState();
    juice.ingest([
      { type: 'hitstop', durationMs: 40, aberration: 0.8, shake: 0.6 },
    ]);

    expect(juice.isFrozen()).toBe(true);
    expect(juice.aberration).toBeGreaterThanOrEqual(0.8);

    // 20ms elapsed -> still frozen
    const step1 = juice.advance(0.02);
    expect(step1.simFrozen).toBe(true);

    // another 25ms elapsed -> unfrozen
    const step2 = juice.advance(0.025);
    expect(step2.simFrozen).toBe(false);
  });

  it('propagates gravity shockwaves across the arena grid and expires them', () => {
    const juice = new JuiceState();
    juice.ingest([
      { type: 'shockwave', x: 2, y: -1, strength: 1.5, color: 'lime' },
    ]);

    expect(juice.shockwaves.length).toBe(1);
    const wave = juice.shockwaves[0];
    const r0 = wave.radius;

    juice.advance(0.2);
    expect(juice.shockwaves[0].radius).toBeGreaterThan(r0);

    // After 1.5s wave has dissipated
    juice.advance(1.5);
    expect(juice.shockwaves.length).toBe(0);
  });
});
