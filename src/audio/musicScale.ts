/**
 * Harmonic pitch utilities for the F-minor Acid Synthwave procedural audio engine.
 * Keeps every tether tension swell and kinetic impact locked to the active beat key.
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
  return root + pattern[step16 % pattern.length];
}

export function getPentatonicHitFreq(stepIndex: number, baseMidi = 53): number {
  const clamped = Math.max(0, Math.min(20, Math.floor(stepIndex)));
  const octave = Math.floor(clamped / F_MINOR_PENTATONIC_SEMITONES.length);
  const degree = clamped % F_MINOR_PENTATONIC_SEMITONES.length;
  const midi = baseMidi + octave * 12 + F_MINOR_PENTATONIC_SEMITONES[degree];
  return midiToFreq(midi);
}

export function getTetherHarmonicFreq(tension: number, step16: number): number {
  const clamped = Math.max(0, Math.min(1, tension));
  const rootMidi = getSynthwaveChordRootMidi(step16) + 24; // F3 area
  // Sweep smoothly up 14 semitones (root -> fifth -> octave -> ninth) in tune with bar chord
  return midiToFreq(rootMidi + clamped * 14);
}
