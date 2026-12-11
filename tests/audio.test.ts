import { describe, expect, it } from 'vitest';
import {
  midiToFreq,
  getSynthwaveChordRootMidi,
  getPentatonicHitFreq,
  getTetherHarmonicFreq,
} from '../src/audio/musicScale';

describe('procedural synthwave harmonic scale', () => {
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

  it('escalates pentatonic hit pitch monotonically as combo/bounce step climbs', () => {
    const f0 = getPentatonicHitFreq(0);
    const f3 = getPentatonicHitFreq(3);
    const f8 = getPentatonicHitFreq(8);
    expect(f3).toBeGreaterThan(f0);
    expect(f8).toBeGreaterThan(f3);
  });

  it('maps tether tension [0..1] smoothly into an in-key harmonic sweep above chord root', () => {
    const low = getTetherHarmonicFreq(0, 0);
    const high = getTetherHarmonicFreq(1, 0);
    expect(high).toBeGreaterThan(low * 1.9);
  });
});
