/**
 * Harmonic pitch utilities for the F-minor Acid Synthwave procedural audio engine.
 * Keeps every gravity wave sub-bass drop, court resonance swell, and kinetic tennis hit
 * locked to the active 124 BPM synthwave chord progression.
 */

// F minor pentatonic intervals from F: F, Ab, Bb, C, Eb
const F_MINOR_PENTATONIC_SEMITONES = [0, 3, 5, 7, 10] as const;

// 4-bar synthwave progression (16 sixteenth-steps per bar): Fm -> Db -> Eb -> Cm
const CHORD_ROOTS_MIDI = [29, 25, 27, 24] as const; // F1, Db1, Eb1, C1

export const SYNTHWAVE_BPM = 124;
export const SIXTEENTH_NOTE_SEC = 60 / SYNTHWAVE_BPM / 4;

export function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

export function getSynthwaveChordRootMidi(step16: number): number {
  const barIndex = Math.floor((((step16 % 64) + 64) % 64) / 16);
  return CHORD_ROOTS_MIDI[barIndex];
}

export function getArpNoteMidi(step16: number): number {
  const root = getSynthwaveChordRootMidi(step16) + 24; // up 2 octaves
  const pattern = [0, 7, 12, 15, 12, 7, 10, 7];
  return root + pattern[((step16 % pattern.length) + pattern.length) % pattern.length];
}

export function getPentatonicHitFreq(stepIndex: number, baseMidi = 53): number {
  const clamped = Math.max(0, Math.min(20, Math.floor(stepIndex)));
  const octave = Math.floor(clamped / F_MINOR_PENTATONIC_SEMITONES.length);
  const degree = clamped % F_MINOR_PENTATONIC_SEMITONES.length;
  const midi = baseMidi + octave * 12 + F_MINOR_PENTATONIC_SEMITONES[degree];
  return midiToFreq(midi);
}

/**
 * Returns the resonant sub-bass drop frequency pair (startFreq -> endFreq) in key
 * with the current synthwave chord root for Gravity WAVE drops.
 */
export function getGravityWaveDropFreqs(step16: number): { startFreq: number; endFreq: number } {
  const rootMidi = getSynthwaveChordRootMidi(step16);
  return {
    startFreq: midiToFreq(rootMidi + 19), // fifth + octave above sub root (~110-147 Hz)
    endFreq: midiToFreq(rootMidi), // deep sub-bass chord root (~32-44 Hz)
  };
}

/**
 * Maps rally energy [0..1] smoothly into an in-key harmonic frequency above the active chord root.
 */
export function getRallyHarmonicFreq(energy: number, step16: number): number {
  const clamped = Math.max(0, Math.min(1, energy));
  const rootMidi = getSynthwaveChordRootMidi(step16) + 24; // F3 area
  // Sweep smoothly up 14 semitones (root -> fifth -> octave -> ninth) in tune with bar chord
  return midiToFreq(rootMidi + clamped * 14);
}

/**
 * Computes normalized synthwave intensity [0.12..1.0] driven by ball speedMultiplier & rallyCount.
 */
export function computeRallyIntensity(
  speedMultiplier: number,
  rallyCount: number,
  activePlay: boolean,
): number {
  if (!activePlay) {
    return 0.14;
  }
  const speedEnergy = Math.max(0, Math.min(1, (speedMultiplier - 1.0) / 2.2));
  const rallyEnergy = Math.max(0, Math.min(1, rallyCount / 14));
  const combined = Math.min(1, speedEnergy * 0.65 + rallyEnergy * 0.45);
  return Math.max(0.22, Math.min(1, 0.24 + combined * 0.76));
}
