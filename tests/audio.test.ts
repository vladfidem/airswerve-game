import { describe, expect, it } from 'vitest';
import {
  midiToFreq,
  getSynthwaveChordRootMidi,
  getPentatonicHitFreq,
  getGravityWaveDropFreqs,
  getRallyHarmonicFreq,
  computeRallyIntensity,
} from '../src/audio/musicScale';
import { SynthwaveAudio } from '../src/audio/SynthwaveAudio';
import { ARENA_CONFIG, type GameSnapshot } from '../src/game/types';

function makeSnapshot(overrides?: Partial<GameSnapshot>): GameSnapshot {
  const basePlayer = (id: 0 | 1) => ({
    id,
    x: id === 0 ? -10 : 10,
    y: 0,
    vx: 0,
    vy: 0,
    radius: ARENA_CONFIG.playerRadius,
    strikeRadius: ARENA_CONFIG.strikeRadius,
    ballInStrikeZone: false,
    smashCooldown: 0,
    dashCooldown: 0,
    dashActiveTime: 0,
    waveCooldown: 0,
    waveCooldownMax: ARENA_CONFIG.waveCooldown,
    hitFlash: 0,
  });

  return {
    tick: 1,
    time: 1,
    status: 'playing',
    serveCountdown: 0,
    serveDirection: { x: 1, y: 0 },
    players: [basePlayer(0), basePlayer(1)],
    ball: {
      active: true,
      x: 0,
      y: 0,
      vx: 14,
      vy: 2,
      radius: ARENA_CONFIG.ballRadius,
      speedMultiplier: 1.0,
      overdrive: false,
      lastHitBy: 0,
      rallyCount: 0,
      trajectoryPreview: [],
    },
    waves: [],
    wells: [],
    score: [0, 0],
    targetScore: 5,
    winner: null,
    maxRallySpeed: 1.0,
    aiDifficulty: 'pro',
    stats: {
      maxBallSpeed: 1.0,
      longestRally: 0,
      perfects: [0, 0],
      smashes: [0, 0],
      wavesUsed: [0, 0],
      clashes: 0,
    },
    ...overrides,
  };
}

describe('procedural synthwave harmonic scale & Gravity Tennis audio', () => {
  it('converts standard MIDI A4 (69) to 440 Hz accurately', () => {
    expect(midiToFreq(69)).toBeCloseTo(440, 4);
    expect(midiToFreq(57)).toBeCloseTo(220, 4);
  });

  it('cycles through the 4-bar F-minor synthwave bass progression', () => {
    // 16 steps per bar -> 64 steps per 4-bar loop
    expect(getSynthwaveChordRootMidi(0)).toBe(29); // F1
    expect(getSynthwaveChordRootMidi(16)).toBe(25); // Db1
    expect(getSynthwaveChordRootMidi(32)).toBe(27); // Eb1
    expect(getSynthwaveChordRootMidi(48)).toBe(24); // C1
    expect(getSynthwaveChordRootMidi(64)).toBe(29); // wraps to F1
  });

  it('escalates pentatonic hit pitch monotonically as rally count climbs', () => {
    const f0 = getPentatonicHitFreq(0);
    const f3 = getPentatonicHitFreq(3);
    const f8 = getPentatonicHitFreq(8);
    expect(f3).toBeGreaterThan(f0);
    expect(f8).toBeGreaterThan(f3);
  });

  it('produces an in-key deep resonant sub-bass drop for Gravity WAVE triggers', () => {
    const fmDrop = getGravityWaveDropFreqs(0);
    const cmDrop = getGravityWaveDropFreqs(48);

    expect(fmDrop.startFreq).toBeGreaterThan(fmDrop.endFreq * 2.5);
    expect(fmDrop.endFreq).toBeCloseTo(midiToFreq(29), 3); // F1 (~43.65 Hz)
    expect(cmDrop.endFreq).toBeCloseTo(midiToFreq(24), 3); // C1 (~32.70 Hz)
    expect(fmDrop.endFreq).toBeLessThan(50);
  });

  it('maps rally energy [0..1] smoothly into an in-key harmonic sweep above chord root', () => {
    const low = getRallyHarmonicFreq(0, 0);
    const high = getRallyHarmonicFreq(1, 0);
    expect(high).toBeGreaterThan(low * 1.9);
  });

  it('ramps synthwave intensity with ball speedMultiplier and rallyCount', () => {
    const idle = computeRallyIntensity(1.0, 0, false);
    const rallyStart = computeRallyIntensity(1.0, 1, true);
    const hotRally = computeRallyIntensity(2.4, 8, true);
    const overdriveRally = computeRallyIntensity(3.4, 15, true);

    expect(rallyStart).toBeGreaterThan(idle);
    expect(hotRally).toBeGreaterThan(rallyStart);
    expect(overdriveRally).toBeGreaterThanOrEqual(hotRally);
    expect(overdriveRally).toBeLessThanOrEqual(1);
  });

  it('tracks snapshot rally intensity, mute toggles, and handles Gravity Tennis SFX safely headless', () => {
    const audio = new SynthwaveAudio();
    expect(audio.isMuted()).toBe(false);
    expect(audio.toggleMute()).toBe(true);
    expect(audio.isMuted()).toBe(true);
    audio.setMuted(false);
    expect(audio.isMuted()).toBe(false);

    const calm = makeSnapshot({ status: 'attract' });
    audio.updateContinuous(calm);
    const calmIntensity = audio.getIntensity();

    const intense = makeSnapshot({
      status: 'playing',
      ball: {
        ...calm.ball,
        speedMultiplier: 2.8,
        overdrive: true,
        rallyCount: 10,
      },
    });
    audio.updateContinuous(intense);
    expect(audio.getIntensity()).toBeGreaterThan(calmIntensity + 0.4);

    // Safe headless event ingestion across all Gravity Tennis SFX types
    expect(() =>
      audio.ingestEvents([
        { type: 'sfx', sound: 'serve', intensity: 0.8 },
        { type: 'sfx', sound: 'bounce', intensity: 0.7, pitchStep: 2 },
        { type: 'sfx', sound: 'smash', intensity: 1.0, pitchStep: 4 },
        { type: 'sfx', sound: 'perfect', intensity: 1.1, pitchStep: 6 },
        { type: 'sfx', sound: 'dash', intensity: 0.6 },
        { type: 'sfx', sound: 'wave', intensity: 1.0 },
        { type: 'sfx', sound: 'clash', intensity: 1.2 },
        { type: 'sfx', sound: 'goal', intensity: 1.0 },
        { type: 'sfx', sound: 'victory', intensity: 1.0 },
      ]),
    ).not.toThrow();

    audio.dispose();
  });
});
