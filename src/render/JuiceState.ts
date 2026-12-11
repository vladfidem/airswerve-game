import { COMIC_CALLOUTS } from '../i18n/messages';
import type { GameEvent } from '../game/types';

export interface ActiveShockwave {
  x: number;
  y: number;
  radius: number;
  maxRadius: number;
  strength: number;
  age: number;
  duration: number;
  color: 'cyan' | 'fuchsia' | 'lime' | 'white';
}

export interface ActiveCallout {
  id: number;
  text: string;
  x: number;
  y: number;
  color: 'cyan' | 'fuchsia' | 'lime';
  age: number;
  duration: number;
  tiltDeg: number;
}

export interface BurstRequest {
  x: number;
  y: number;
  count: number;
  color: 'cyan' | 'fuchsia' | 'lime' | 'white';
  speed: number;
}

export class JuiceState {
  hitStopRemainingSec = 0;
  aberration = 0;
  shake = 0;
  shakeOffsetX = 0;
  shakeOffsetY = 0;
  shockwaves: ActiveShockwave[] = [];
  callouts: ActiveCallout[] = [];
  pendingBursts: BurstRequest[] = [];

  private nextCalloutId = 1;
  private shakeSeed = 0;

  isFrozen(): boolean {
    return this.hitStopRemainingSec > 0;
  }

  ingest(events: readonly GameEvent[]): void {
    for (const ev of events) {
      if (ev.type === 'hitstop') {
        this.hitStopRemainingSec = Math.max(this.hitStopRemainingSec, ev.durationMs / 1000);
        this.aberration = Math.min(1, Math.max(this.aberration, ev.aberration));
        this.shake = Math.min(1.2, Math.max(this.shake, ev.shake));
      } else if (ev.type === 'shockwave') {
        this.shockwaves.push({
          x: ev.x,
          y: ev.y,
          radius: 0.4,
          maxRadius: 10 + ev.strength * 6,
          strength: ev.strength,
          age: 0,
          duration: 0.85,
          color: ev.color,
        });
        // Keep wave count bounded for crisp GPU/CPU grid deformation
        if (this.shockwaves.length > 8) {
          this.shockwaves.shift();
        }
      } else if (ev.type === 'callout') {
        const tilt = ((this.nextCalloutId % 3) - 1) * 7 - 5;
        this.callouts.push({
          id: this.nextCalloutId++,
          text: COMIC_CALLOUTS[ev.key],
          x: ev.x,
          y: ev.y,
          color: ev.color,
          age: 0,
          duration: 0.72,
          tiltDeg: tilt,
        });
        if (this.callouts.length > 8) {
          this.callouts.shift();
        }
      } else if (ev.type === 'burst') {
        this.pendingBursts.push({
          x: ev.x,
          y: ev.y,
          count: ev.count,
          color: ev.color,
          speed: ev.speed,
        });
      }
    }
  }

  drainBursts(): BurstRequest[] {
    if (this.pendingBursts.length === 0) return [];
    const out = this.pendingBursts;
    this.pendingBursts = [];
    return out;
  }

  advance(dt: number): { simFrozen: boolean } {
    if (this.hitStopRemainingSec > 0) {
      this.hitStopRemainingSec = Math.max(0, this.hitStopRemainingSec - dt);
    }
    const simFrozen = this.hitStopRemainingSec > 0;

    this.aberration = Math.max(0, this.aberration - dt * 3.4);
    this.shake = Math.max(0, this.shake - dt * 4.2);

    this.shakeSeed += dt * 78;
    if (this.shake > 0.01) {
      const mag = this.shake * 0.65;
      this.shakeOffsetX = Math.sin(this.shakeSeed * 1.7) * mag;
      this.shakeOffsetY = Math.cos(this.shakeSeed * 2.3) * mag;
    } else {
      this.shakeOffsetX = 0;
      this.shakeOffsetY = 0;
    }

    // Advance shockwaves
    for (let i = this.shockwaves.length - 1; i >= 0; i--) {
      const w = this.shockwaves[i];
      w.age += dt;
      const progress = w.age / w.duration;
      w.radius = 0.4 + progress * w.maxRadius;
      if (w.age >= w.duration) {
        this.shockwaves.splice(i, 1);
      }
    }

    // Advance comic callouts
    for (let i = this.callouts.length - 1; i >= 0; i--) {
      const c = this.callouts[i];
      c.age += dt;
      if (c.age >= c.duration) {
        this.callouts.splice(i, 1);
      }
    }

    return { simFrozen };
  }

  /**
   * Computes vertical gravity-wave floor displacement at arena point (x, y).
   */
  sampleFloorDisplacement(x: number, y: number): { z: number; energy: number } {
    let z = 0;
    let energy = 0;
    for (let i = 0; i < this.shockwaves.length; i++) {
      const w = this.shockwaves[i];
      const dist = Math.hypot(x - w.x, y - w.y);
      const band = Math.abs(dist - w.radius);
      if (band < 2.8) {
        const env = (1 - band / 2.8) * (1 - w.age / w.duration);
        const waveVal = Math.cos((band / 2.8) * Math.PI * 0.5);
        z -= env * waveVal * w.strength * 1.15;
        energy += env * w.strength;
      }
    }
    return { z, energy: Math.min(1.5, energy) };
  }
}
