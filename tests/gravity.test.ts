import { describe, expect, it } from 'vitest';
import { GravityField, sampleGravityField, WAVE_PROPAGATION_SPEED } from '../src/game/physics/GravityField';

describe('GravityField — unified wave, well, clash & trajectory math', () => {
  it('propagates expanding gravity waves outward and generates crest heightZ, energy, and radial force', () => {
    const field = new GravityField();
    const wave = field.spawnWave(-6, 0, 0, 1.2);
    const initialRadius = wave.radius;

    // Advance 0.25s -> wave expands outward by ~4.5 units
    field.step(0.25);
    const activeWaves = field.getWaves();
    expect(activeWaves).toHaveLength(1);
    expect(activeWaves[0].radius).toBeGreaterThan(initialRadius + WAVE_PROPAGATION_SPEED * 0.2);

    // Sample right on the advancing crest to the right of origin
    const crestX = -6 + activeWaves[0].radius;
    const onCrest = field.sample(crestX, 0);
    expect(onCrest.heightZ).toBeGreaterThan(0.5);
    expect(onCrest.energy).toBeGreaterThan(0.5);
    expect(onCrest.forceX).toBeGreaterThan(10);
    expect(Math.abs(onCrest.forceY)).toBeLessThan(0.01);

    // Pure standalone helper matches GravityField.sample identically
    const direct = sampleGravityField(crestX, 0, field.getWaves(), field.getWells());
    expect(direct).toEqual(onCrest);
  });

  it('creates a depressed gravity well crater that attracts nearby objects toward its center', () => {
    const field = new GravityField();
    field.spawnWell(2, 4, 1, 1.3, 4.2, 2.4);

    // Center has negative heightZ (crater depression) and elevated glow energy
    const atCenter = field.sample(2, 4);
    expect(atCenter.heightZ).toBeLessThan(-0.8);
    expect(atCenter.energy).toBeGreaterThan(0.5);

    // Point below the well is pulled upward (+Y) toward (2, 4)
    const below = field.sample(2, 1);
    expect(below.forceY).toBeGreaterThan(8);
    expect(Math.abs(below.forceX)).toBeLessThan(0.01);

    // Well decays and expires after its duration
    field.step(2.5);
    expect(field.getWells()).toHaveLength(0);
  });

  it('detects opposing player wave CLASH and erupts a central neutral resonance crater once', () => {
    const field = new GravityField();
    field.spawnWave(-6, 0, 0, 1.1);
    field.spawnWave(6, 0, 1, 1.1);

    let clashes = [];
    for (let i = 0; i < 60; i++) {
      const stepClashes = field.step(1 / 60);
      clashes.push(...stepClashes);
    }

    // Exactly one clash between this pair of opposing waves, centered near x=0
    expect(clashes).toHaveLength(1);
    expect(Math.abs(clashes[0].x)).toBeLessThan(1.0);
    expect(clashes[0].y).toBeCloseTo(0, 3);

    // Resonance crater spawned automatically as an Acid Lime neutral well
    const wells = field.getWells();
    expect(wells.some((w) => w.owner === 'neutral' && w.color === 'lime')).toBe(true);
  });

  it('predicts a curved trajectory bending toward a gravity well and reflecting off top/bottom walls', () => {
    const field = new GravityField();
    const straight = field.predictTrajectory(-5, 0, 16, 0, 14, 0.025);
    expect(straight).toHaveLength(14);
    expect(Math.abs(straight[13].y)).toBeLessThan(0.001);

    // Add a gravity well above the horizontal path -> trajectory visibly curves upward (+Y)
    field.spawnWell(0, 3.2, 0, 1.4, 4.5, 2.4);
    const curved = field.predictTrajectory(-5, 0, 16, 0, 14, 0.025);
    expect(curved).toHaveLength(14);
    expect(curved[13].y).toBeGreaterThan(0.5);

    // Verify top wall reflection stays inside court Y bounds
    const banked = field.predictTrajectory(0, 8.2, 12, 20, 14, 0.025);
    for (const pt of banked) {
      expect(Math.abs(pt.y)).toBeLessThanOrEqual(9.5);
    }
  });
});
