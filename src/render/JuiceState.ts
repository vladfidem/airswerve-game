import { COMIC_CALLOUTS, type ComicCalloutKey } from '../i18n/messages';
import type { AccentColor, GameEvent } from '../game/types';

export interface ActiveCallout {
  id: number;
  key: ComicCalloutKey;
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
  color: AccentColor;
  speed: number;
}

/**
 * Manages transient game-feel state: 40ms hit-stop freezes, radial chromatic aberration,
 * directional camera shake, Spider-Verse comic callouts, and GPU particle burst queues.
 *
 * Court floor deformation is driven directly by the authoritative GravityField
 * waves and wells in GameSnapshot ("What You See Is What Moves the Ball").
 */
export class JuiceState {
  hitStopRemainingSec = 0;
  aberration = 0;
  shake = 0;
  shakeOffsetX = 0;
  shakeOffsetY = 0;
  callouts: ActiveCallout[] = [];
  pendingBursts: BurstRequest[] = [];

  private nextCalloutId = 1;
  private shakeSeed = 0;
  private shakeDirX = 0;
  private shakeDirY = 0;

  isFrozen(): boolean {
    return this.hitStopRemainingSec > 0;
  }

  reset(): void {
    this.hitStopRemainingSec = 0;
    this.aberration = 0;
    this.shake = 0;
    this.shakeOffsetX = 0;
    this.shakeOffsetY = 0;
    this.shakeDirX = 0;
    this.shakeDirY = 0;
    this.callouts = [];
    this.pendingBursts = [];
  }

  addDirectionalShake(dirX: number, dirY: number, strength: number): void {
    const len = Math.hypot(dirX, dirY);
    if (len > 1e-4) {
      this.shakeDirX = (dirX / len) * Math.min(1.2, strength);
      this.shakeDirY = (dirY / len) * Math.min(1.2, strength);
    }
    this.shake = Math.min(1.3, Math.max(this.shake, strength));
  }

  ingest(events: readonly GameEvent[]): void {
    let impactX: number | null = null;
    let impactY: number | null = null;
    let hitstopShake = 0;

    for (const ev of events) {
      if (ev.type === 'hitstop') {
        this.hitStopRemainingSec = Math.max(this.hitStopRemainingSec, ev.durationMs / 1000);
        this.aberration = Math.min(1, Math.max(this.aberration, ev.aberration));
        this.shake = Math.min(1.3, Math.max(this.shake, ev.shake));
        hitstopShake = Math.max(hitstopShake, ev.shake);
      } else if (ev.type === 'callout') {
        const tilt = ((this.nextCalloutId % 3) - 1) * 5 - 3;
        this.callouts.push({
          id: this.nextCalloutId++,
          key: ev.key,
          text: COMIC_CALLOUTS[ev.key],
          x: ev.x,
          y: ev.y,
          color: ev.color,
          age: 0,
          duration: 0.56,
          tiltDeg: tilt,
        });
        if (this.callouts.length > 3) {
          this.callouts.shift();
        }
        impactX = ev.x;
        impactY = ev.y;
      } else if (ev.type === 'burst') {
        this.pendingBursts.push({
          x: ev.x,
          y: ev.y,
          count: ev.count,
          color: ev.color,
          speed: ev.speed,
        });
        if (impactX === null) {
          impactX = ev.x;
          impactY = ev.y;
        }
      }
    }

    // Bias shake with a crisp directional recoil impulse away from the impact point
    if (hitstopShake > 0.05 && impactX !== null && impactY !== null) {
      const len = Math.hypot(impactX, impactY);
      if (len > 0.25) {
        this.shakeDirX = -(impactX / len) * hitstopShake * 0.45;
        this.shakeDirY = -(impactY / len) * hitstopShake * 0.45;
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
    this.shake = Math.max(0, this.shake - dt * 4.4);

    const dirDecay = Math.exp(-dt * 14);
    this.shakeDirX *= dirDecay;
    this.shakeDirY *= dirDecay;

    this.shakeSeed += dt * 82;
    if (this.shake > 0.01 || Math.hypot(this.shakeDirX, this.shakeDirY) > 0.005) {
      const mag = this.shake * 0.62;
      this.shakeOffsetX = Math.sin(this.shakeSeed * 1.7) * mag + this.shakeDirX;
      this.shakeOffsetY = Math.cos(this.shakeSeed * 2.3) * mag + this.shakeDirY;
    } else {
      this.shakeOffsetX = 0;
      this.shakeOffsetY = 0;
      this.shakeDirX = 0;
      this.shakeDirY = 0;
    }

    for (let i = this.callouts.length - 1; i >= 0; i--) {
      const c = this.callouts[i];
      c.age += dt;
      if (c.age >= c.duration) {
        this.callouts.splice(i, 1);
      }
    }

    return { simFrozen };
  }
}
