import type { GameEvent, GameSnapshot } from '../game/types';
import {
  SIXTEENTH_NOTE_SEC,
  getArpNoteMidi,
  getPentatonicHitFreq,
  getSynthwaveChordRootMidi,
  getTetherHarmonicFreq,
  midiToFreq,
} from './musicScale';

/**
 * Procedural Web Audio API Synthwave Synthesizer.
 * Generates a dynamic 124 BPM synthwave beat + continuous harmonic tether string
 * + musical impact SFX tuned to the active chord progression.
 */
export class SynthwaveAudio {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private tetherOscA: OscillatorNode | null = null;
  private tetherOscB: OscillatorNode | null = null;
  private tetherFilter: BiquadFilterNode | null = null;
  private tetherGain: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;

  private muted = false;
  private started = false;
  private step16 = 0;
  private nextStepTime = 0;
  private intensity = 0.25;
  private schedulerId: number | null = null;

  isMuted(): boolean {
    return this.muted;
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(muted ? 0 : 0.42, this.ctx.currentTime, 0.03);
    }
  }

  toggleMute(): boolean {
    this.setMuted(!this.muted);
    return this.muted;
  }

  /** Must be invoked from a user gesture (click / keydown / pointerdown). */
  unlock(): void {
    if (typeof window === 'undefined') return;
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    if (!this.ctx) {
      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.muted ? 0 : 0.42;

      // Subtle compressor for punchy neon arcade loudness without clipping
      const comp = this.ctx.createDynamicsCompressor();
      comp.threshold.value = -14;
      comp.ratio.value = 5;
      this.masterGain.connect(comp);
      comp.connect(this.ctx.destination);

      this.noiseBuffer = this.createNoiseBuffer(this.ctx);
      this.setupTetherDrone(this.ctx, this.masterGain);
    }

    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }

    if (!this.started && this.ctx) {
      this.started = true;
      this.nextStepTime = this.ctx.currentTime + 0.06;
      this.schedulerId = window.setInterval(() => this.scheduleBeat(), 25);
    }
  }

  private createNoiseBuffer(ctx: AudioContext): AudioBuffer {
    const length = Math.floor(ctx.sampleRate * 0.4);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    return buffer;
  }

  private setupTetherDrone(ctx: AudioContext, dest: AudioNode): void {
    this.tetherOscA = ctx.createOscillator();
    this.tetherOscB = ctx.createOscillator();
    this.tetherFilter = ctx.createBiquadFilter();
    this.tetherGain = ctx.createGain();

    this.tetherOscA.type = 'sawtooth';
    this.tetherOscB.type = 'triangle';
    this.tetherOscB.detune.value = 9;

    this.tetherFilter.type = 'bandpass';
    this.tetherFilter.frequency.value = 320;
    this.tetherFilter.Q.value = 4.5;

    this.tetherGain.gain.value = 0;

    this.tetherOscA.connect(this.tetherFilter);
    this.tetherOscB.connect(this.tetherFilter);
    this.tetherFilter.connect(this.tetherGain);
    this.tetherGain.connect(dest);

    this.tetherOscA.start();
    this.tetherOscB.start();
  }

  updateContinuous(snapshot: GameSnapshot): void {
    if (!this.ctx || !this.tetherOscA || !this.tetherOscB || !this.tetherFilter || !this.tetherGain) {
      return;
    }

    const activePlay = snapshot.status === 'playing';
    const tension = snapshot.tether.tension;

    // Intensity ramps synthwave arp & filter brightness during hot rallies/combos
    const modeEnergy =
      snapshot.mode === 'versus'
        ? Math.min(1, (snapshot.orb.speedMultiplier - 1) * 0.55)
        : Math.min(1, snapshot.combo * 0.16 + (snapshot.wave - 1) * 0.18);
    this.intensity = activePlay ? Math.max(0.2, Math.min(1, 0.25 + modeEnergy * 0.75)) : 0.12;

    const now = this.ctx.currentTime;
    const freq = getTetherHarmonicFreq(tension, this.step16);
    this.tetherOscA.frequency.setTargetAtTime(freq, now, 0.03);
    this.tetherOscB.frequency.setTargetAtTime(freq * 1.5, now, 0.03);
    this.tetherFilter.frequency.setTargetAtTime(260 + tension * 1800, now, 0.03);

    const targetGain = activePlay && tension > 0.06 ? 0.02 + tension * 0.11 : 0;
    this.tetherGain.gain.setTargetAtTime(targetGain, now, 0.04);
  }

  ingestEvents(events: readonly GameEvent[]): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    for (const ev of events) {
      if (ev.type === 'sfx') {
        this.playSfx(ev.sound, ev.intensity, ev.pitchStep ?? 0);
      }
    }
  }

  private scheduleBeat(): void {
    if (!this.ctx || !this.masterGain) return;
    const lookahead = 0.12;
    while (this.nextStepTime < this.ctx.currentTime + lookahead) {
      this.triggerStep(this.step16, this.nextStepTime);
      this.nextStepTime += SIXTEENTH_NOTE_SEC;
      this.step16 = (this.step16 + 1) % 64;
    }
  }

  private triggerStep(step: number, time: number): void {
    if (!this.ctx || !this.masterGain) return;
    const beatInBar = step % 16;

    // 1. Four-on-the-floor punchy synthwave kick
    if (beatInBar % 4 === 0) {
      this.playKick(time);
    }

    // 2. Gated snare on beats 2 & 4
    if (beatInBar === 4 || beatInBar === 12) {
      this.playSnare(time);
    }

    // 3. Driving 16th-note sawtooth bassline (duck slightly on kick)
    const bassMidi = getSynthwaveChordRootMidi(step);
    const bassFreq = midiToFreq(bassMidi);
    const bassVol = beatInBar % 4 === 0 ? 0.12 : 0.2;
    this.playBassNote(time, bassFreq, bassVol);

    // 4. Shimmering Acid Synthwave Arpeggio on 8th/16th steps as intensity rises
    if (this.intensity > 0.22 && (beatInBar % 2 === 0 || this.intensity > 0.65)) {
      const arpFreq = midiToFreq(getArpNoteMidi(step));
      this.playArpNote(time, arpFreq, 0.04 + this.intensity * 0.075);
    }
  }

  private playKick(time: number): void {
    if (!this.ctx || !this.masterGain) return;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(145, time);
    osc.frequency.exponentialRampToValueAtTime(42, time + 0.09);

    gain.gain.setValueAtTime(0.45, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + 0.16);

    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(time);
    osc.stop(time + 0.17);
  }

  private playSnare(time: number): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 1750;
    filter.Q.value = 0.9;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.18 * (0.6 + this.intensity * 0.4), time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + 0.14);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);
    src.start(time);
    src.stop(time + 0.15);
  }

  private playBassNote(time: number, freq: number, vol: number): void {
    if (!this.ctx || !this.masterGain) return;
    const osc = this.ctx.createOscillator();
    const filter = this.ctx.createBiquadFilter();
    const gain = this.ctx.createGain();

    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(freq, time);

    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(220 + this.intensity * 520, time);
    filter.frequency.exponentialRampToValueAtTime(130, time + SIXTEENTH_NOTE_SEC * 0.9);
    filter.Q.value = 3.2;

    gain.gain.setValueAtTime(vol, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + SIXTEENTH_NOTE_SEC * 0.95);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);
    osc.start(time);
    osc.stop(time + SIXTEENTH_NOTE_SEC);
  }

  private playArpNote(time: number, freq: number, vol: number): void {
    if (!this.ctx || !this.masterGain) return;
    const osc = this.ctx.createOscillator();
    const filter = this.ctx.createBiquadFilter();
    const gain = this.ctx.createGain();

    osc.type = 'square';
    osc.frequency.setValueAtTime(freq, time);

    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(900 + this.intensity * 2600, time);

    gain.gain.setValueAtTime(vol, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + 0.11);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);
    osc.start(time);
    osc.stop(time + 0.12);
  }

  private playSfx(
    sound: Extract<GameEvent, { type: 'sfx' }>['sound'],
    intensity: number,
    pitchStep: number,
  ): void {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;

    if (sound === 'dash') {
      this.playSweep(now, 240, 680, 0.11, 'triangle', 0.2 * intensity);
    } else if (sound === 'snap') {
      const f = getPentatonicHitFreq(pitchStep + 2, 65);
      this.playSweep(now, f * 1.4, f, 0.12, 'sawtooth', 0.22 * intensity);
    } else if (sound === 'slingshot') {
      const f = getPentatonicHitFreq(3, 53);
      this.playSweep(now, f * 0.6, f * 2.2, 0.22, 'sawtooth', 0.34);
    } else if (sound === 'slice') {
      const f = getPentatonicHitFreq(pitchStep, 60);
      this.playSweep(now, f * 2.0, f, 0.18, 'sawtooth', 0.32);
      this.playSweep(now + 0.02, f * 1.5, f * 3.0, 0.12, 'square', 0.16);
    } else if (sound === 'shieldBreak') {
      const f = getPentatonicHitFreq(5, 53);
      this.playSweep(now, f * 2.4, f * 0.5, 0.28, 'sawtooth', 0.38);
      this.playSnare(now);
    } else if (sound === 'orbHit') {
      const f = getPentatonicHitFreq(pitchStep, 57);
      this.playSweep(now, f, f * 1.5, 0.14, 'square', 0.28 * intensity);
    } else if (sound === 'goal') {
      [0, 3, 5, 7].forEach((s, idx) => {
        const f = getPentatonicHitFreq(s, 53);
        this.playSweep(now + idx * 0.055, f, f * 1.02, 0.24, 'sawtooth', 0.26);
      });
    } else if (sound === 'damage') {
      this.playSweep(now, 175, 52, 0.26, 'sawtooth', 0.38);
    } else if (sound === 'bossWave') {
      this.playSweep(now, 110, 44, 0.48, 'sawtooth', 0.35);
    } else if (sound === 'victory') {
      [0, 2, 4, 5, 7].forEach((s, idx) => {
        const f = getPentatonicHitFreq(s, 60);
        this.playSweep(now + idx * 0.08, f, f * 1.01, 0.32, 'triangle', 0.28);
      });
    }
  }

  private playSweep(
    start: number,
    startFreq: number,
    endFreq: number,
    duration: number,
    type: OscillatorType,
    vol: number,
  ): void {
    if (!this.ctx || !this.masterGain) return;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(20, startFreq), start);
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), start + duration);

    gain.gain.setValueAtTime(vol, start);
    gain.gain.exponentialRampToValueAtTime(0.001, start + duration);

    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(start);
    osc.stop(start + duration + 0.01);
  }

  dispose(): void {
    if (this.schedulerId !== null) {
      clearInterval(this.schedulerId);
      this.schedulerId = null;
    }
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
  }
}
