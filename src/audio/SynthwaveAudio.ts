import type { GameEvent, GameSnapshot, SfxSound } from '../game/types';
import {
  SIXTEENTH_NOTE_SEC,
  computeRallyIntensity,
  getArpNoteMidi,
  getGravityWaveDropFreqs,
  getPentatonicHitFreq,
  getRallyHarmonicFreq,
  getSynthwaveChordRootMidi,
  midiToFreq,
} from './musicScale';

/**
 * Procedural Web Audio API Synthwave Synthesizer for CHROMA COURT (Gravity Tennis).
 * Generates a dynamic 124 BPM synthwave beat whose energy scales with ball speedMultiplier
 * and rallyCount, a continuous subtle gravity-field harmonic hum, and in-key musical SFX.
 */
export class SynthwaveAudio {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private fieldOscA: OscillatorNode | null = null;
  private fieldOscB: OscillatorNode | null = null;
  private fieldFilter: BiquadFilterNode | null = null;
  private fieldGain: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;

  private muted = false;
  private started = false;
  private step16 = 0;
  private nextStepTime = 0;
  private intensity = 0.24;
  private schedulerId: number | null = null;

  isMuted(): boolean {
    return this.muted;
  }

  getIntensity(): number {
    return this.intensity;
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
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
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
      this.setupFieldDrone(this.ctx, this.masterGain);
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
    const length = Math.floor(ctx.sampleRate * 0.45);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    return buffer;
  }

  private setupFieldDrone(ctx: AudioContext, dest: AudioNode): void {
    this.fieldOscA = ctx.createOscillator();
    this.fieldOscB = ctx.createOscillator();
    this.fieldFilter = ctx.createBiquadFilter();
    this.fieldGain = ctx.createGain();

    this.fieldOscA.type = 'sawtooth';
    this.fieldOscB.type = 'triangle';
    this.fieldOscB.detune.value = 8;

    this.fieldFilter.type = 'bandpass';
    this.fieldFilter.frequency.value = 280;
    this.fieldFilter.Q.value = 4.0;

    this.fieldGain.gain.value = 0;

    this.fieldOscA.connect(this.fieldFilter);
    this.fieldOscB.connect(this.fieldFilter);
    this.fieldFilter.connect(this.fieldGain);
    this.fieldGain.connect(dest);

    this.fieldOscA.start();
    this.fieldOscB.start();
  }

  updateContinuous(snapshot: GameSnapshot): void {
    const activePlay = snapshot.status === 'playing' || snapshot.status === 'serve';
    this.intensity = computeRallyIntensity(
      snapshot.ball.speedMultiplier,
      snapshot.ball.rallyCount,
      activePlay,
    );

    if (
      !this.ctx ||
      !this.fieldOscA ||
      !this.fieldOscB ||
      !this.fieldFilter ||
      !this.fieldGain
    ) {
      return;
    }

    const fieldActivity = Math.min(
      1,
      snapshot.waves.length * 0.28 +
        snapshot.wells.length * 0.22 +
        (snapshot.ball.overdrive ? 0.45 : 0),
    );
    const now = this.ctx.currentTime;
    const freq = getRallyHarmonicFreq(fieldActivity, this.step16);
    this.fieldOscA.frequency.setTargetAtTime(freq, now, 0.04);
    this.fieldOscB.frequency.setTargetAtTime(freq * 1.5, now, 0.04);
    this.fieldFilter.frequency.setTargetAtTime(220 + fieldActivity * 1450, now, 0.04);

    const targetGain =
      snapshot.status === 'playing' && fieldActivity > 0.05 ? 0.015 + fieldActivity * 0.075 : 0;
    this.fieldGain.gain.setTargetAtTime(targetGain, now, 0.05);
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

    // 4. Shimmering Acid Synthwave Arpeggio on 8th/16th steps as rally intensity climbs
    if (this.intensity > 0.22 && (beatInBar % 2 === 0 || this.intensity > 0.62)) {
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

  private playSnare(time: number, volScale = 1): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 1750;
    filter.Q.value = 0.9;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.18 * (0.6 + this.intensity * 0.4) * volScale, time);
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
    filter.frequency.setValueAtTime(220 + this.intensity * 540, time);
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
    filter.frequency.setValueAtTime(920 + this.intensity * 2650, time);

    gain.gain.setValueAtTime(vol, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + 0.11);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);
    osc.start(time);
    osc.stop(time + 0.12);
  }

  /**
   * Deep resonant sub-bass gravity drop locked to the active synthwave bar chord.
   */
  private playGravityWaveDrop(start: number, intensity: number): void {
    if (!this.ctx || !this.masterGain) return;
    const { startFreq, endFreq } = getGravityWaveDropFreqs(this.step16);
    const dur = 0.42;

    // 1. Sub-bass sine/triangle dive
    const subOsc = this.ctx.createOscillator();
    const subGain = this.ctx.createGain();
    subOsc.type = 'sine';
    subOsc.frequency.setValueAtTime(startFreq * 1.15, start);
    subOsc.frequency.exponentialRampToValueAtTime(Math.max(28, endFreq), start + dur);
    subGain.gain.setValueAtTime(0.46 * Math.min(1.2, intensity), start);
    subGain.gain.exponentialRampToValueAtTime(0.001, start + dur + 0.04);
    subOsc.connect(subGain);
    subGain.connect(this.masterGain);
    subOsc.start(start);
    subOsc.stop(start + dur + 0.05);

    // 2. Resonant lowpass sawtooth gravity warp sweep
    const warpOsc = this.ctx.createOscillator();
    const filter = this.ctx.createBiquadFilter();
    const warpGain = this.ctx.createGain();
    warpOsc.type = 'sawtooth';
    warpOsc.frequency.setValueAtTime(startFreq * 2, start);
    warpOsc.frequency.exponentialRampToValueAtTime(Math.max(36, endFreq * 1.5), start + dur);

    filter.type = 'lowpass';
    filter.Q.value = 9.5;
    filter.frequency.setValueAtTime(1450, start);
    filter.frequency.exponentialRampToValueAtTime(110, start + dur);

    warpGain.gain.setValueAtTime(0.24 * Math.min(1.2, intensity), start);
    warpGain.gain.exponentialRampToValueAtTime(0.001, start + dur);

    warpOsc.connect(filter);
    filter.connect(warpGain);
    warpGain.connect(this.masterGain);
    warpOsc.start(start);
    warpOsc.stop(start + dur + 0.02);
  }

  private playSfx(sound: SfxSound, intensity: number, pitchStep: number): void {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const amp = Math.max(0.2, Math.min(1.3, intensity));

    if (sound === 'serve') {
      const f0 = getPentatonicHitFreq(2, 53);
      const f1 = getPentatonicHitFreq(5, 53);
      this.playSweep(now, f0 * 0.75, f1, 0.16, 'triangle', 0.24 * amp);
      this.playSweep(now + 0.03, f1, f1 * 1.5, 0.12, 'sine', 0.18 * amp);
    } else if (sound === 'bounce') {
      const f = getPentatonicHitFreq(pitchStep, 57);
      this.playSweep(now, f * 1.15, f * 0.92, 0.09, 'triangle', 0.24 * amp);
    } else if (sound === 'smash') {
      const f = getPentatonicHitFreq(pitchStep + 2, 57);
      this.playSweep(now, f * 1.8, f, 0.16, 'sawtooth', 0.34 * amp);
      this.playSweep(now + 0.015, f * 1.25, f * 2.0, 0.11, 'square', 0.18 * amp);
      this.playKick(now);
    } else if (sound === 'perfect') {
      const f = getPentatonicHitFreq(pitchStep + 4, 60);
      this.playSweep(now, f * 1.5, f * 2.0, 0.22, 'sawtooth', 0.32 * amp);
      this.playSweep(now + 0.02, f * 2.0, f * 3.0, 0.18, 'triangle', 0.24 * amp);
      this.playKick(now);
      this.playSnare(now, 0.7);
    } else if (sound === 'dash') {
      this.playSweep(now, 240, 720, 0.1, 'triangle', 0.2 * amp);
    } else if (sound === 'wave') {
      this.playGravityWaveDrop(now, amp);
    } else if (sound === 'clash') {
      this.playGravityWaveDrop(now, amp * 1.15);
      const f = getPentatonicHitFreq(6, 53);
      this.playSweep(now, f * 2.6, f * 0.65, 0.3, 'sawtooth', 0.34 * amp);
      this.playSweep(now + 0.025, f * 1.9, f * 3.2, 0.22, 'square', 0.2 * amp);
      this.playSnare(now, 1.2);
    } else if (sound === 'goal') {
      this.playGravityWaveDrop(now, 1.1);
      [0, 3, 5, 7].forEach((s, idx) => {
        const f = getPentatonicHitFreq(s, 53);
        this.playSweep(now + idx * 0.055, f, f * 1.02, 0.26, 'sawtooth', 0.28);
      });
    } else if (sound === 'victory') {
      [0, 2, 4, 5, 7, 10].forEach((s, idx) => {
        const f = getPentatonicHitFreq(s, 60);
        this.playSweep(now + idx * 0.075, f, f * 1.01, 0.34, 'triangle', 0.28);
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
