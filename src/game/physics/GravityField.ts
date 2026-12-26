import {
  ARENA_CONFIG,
  type AccentColor,
  type GravityWaveState,
  type GravityWellState,
  type PlayerId,
  type Vec2,
} from '../types';

export interface GravitySample {
  /** Vertical court grid displacement (+ wave crests, - gravity well craters) */
  heightZ: number;
  /** Gravitational acceleration applied to the ball on the X axis */
  forceX: number;
  /** Gravitational acceleration applied to the ball on the Y axis */
  forceY: number;
  /** Normalized visual glow intensity along crests and craters (0..2+) */
  energy: number;
}

export interface GravityClash {
  x: number;
  y: number;
  strength: number;
  waveAId: number;
  waveBId: number;
}

export const WAVE_PROPAGATION_SPEED = 18;
export const DEFAULT_WAVE_MAX_RADIUS = 28;
const WAVE_RING_SIGMA = 1.65;
const WAVE_FORCE_SCALE = 28;
const WELL_FORCE_SCALE = 165;
const CLASH_RING_TOLERANCE = 1.35;

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function normalize2(x: number, y: number): Vec2 {
  const len = Math.hypot(x, y);
  if (len < 1e-6) {
    return { x: 0, y: 0 };
  }
  return { x: x / len, y: y / len };
}

function ownerColor(owner: PlayerId | 'neutral'): 'cyan' | 'fuchsia' | 'lime' {
  if (owner === 0) return 'cyan';
  if (owner === 1) return 'fuchsia';
  return 'lime';
}

/**
 * Pure sampling function shared identically by both 120 Hz physics simulation
 * and the Three.js WebGPU deformable court mesh ("What You See Is What Moves the Ball").
 */
export function sampleGravityField(
  x: number,
  y: number,
  waves: readonly GravityWaveState[],
  wells: readonly GravityWellState[],
): GravitySample {
  let heightZ = 0;
  let forceX = 0;
  let forceY = 0;
  let energy = 0;

  // 1. Expanding circular gravity waves
  for (let i = 0; i < waves.length; i++) {
    const w = waves[i];
    const life = 1 - clamp(w.age / Math.max(0.001, w.duration), 0, 1);
    if (life <= 0) continue;

    const dx = x - w.x;
    const dy = y - w.y;
    const dist = Math.hypot(dx, dy);
    const ringDelta = dist - w.radius;

    // Early cull far outside the ring envelope for 68x42 grid performance
    if (Math.abs(ringDelta) > WAVE_RING_SIGMA * 3.5) continue;

    const ringGaussian = Math.exp(-(ringDelta * ringDelta) / (2 * WAVE_RING_SIGMA * WAVE_RING_SIGMA));
    const fade = Math.pow(life, 0.72);
    const amp = w.strength * fade;

    // Crest rises along the wave front with a shallow wake behind it
    const crest = Math.cos((ringDelta / WAVE_RING_SIGMA) * 1.1) * ringGaussian;
    heightZ += crest * 1.35 * amp;
    energy += ringGaussian * amp;

    // Outward normal force perpendicular to the circular wave crest
    if (dist > 1e-4) {
      const invDist = 1 / dist;
      const forceMag = ringGaussian * amp * WAVE_FORCE_SCALE;
      forceX += dx * invDist * forceMag;
      forceY += dy * invDist * forceMag;
    }
  }

  // 2. Stationary gravity wells / craters
  for (let i = 0; i < wells.length; i++) {
    const well = wells[i];
    const life = 1 - clamp(well.age / Math.max(0.001, well.duration), 0, 1);
    if (life <= 0) continue;

    const dx = well.x - x;
    const dy = well.y - y;
    const distSq = dx * dx + dy * dy;
    const maxEffectRadius = well.radius * 3.0;
    if (distSq > maxEffectRadius * maxEffectRadius) continue;

    const dist = Math.sqrt(distSq);
    const fade = Math.pow(life, 0.65);

    const rNorm = dist / Math.max(0.25, well.radius);
    const craterGauss = Math.exp(-rNorm * rNorm * 1.35);

    // Crater depresses the grid downward and glows along its rim/core
    heightZ -= craterGauss * well.depth * 1.45 * fade;
    energy += craterGauss * well.depth * 0.9 * fade;

    // Smoothly softened gravitational attraction pulling/bending trajectories around the well
    if (dist > 1e-4) {
      const softeningSq = well.radius * well.radius * 0.36;
      const falloffNorm = dist / (well.radius * 2.25);
      const falloff = Math.exp(-falloffNorm * falloffNorm);
      const pullMag =
        (well.depth * WELL_FORCE_SCALE * fade * falloff * dist) /
        Math.pow(distSq + softeningSq, 1.15);
      const invDist = 1 / dist;
      forceX += dx * invDist * pullMag;
      forceY += dy * invDist * pullMag;
    }
  }

  return { heightZ, forceX, forceY, energy };
}

/**
 * Unified deterministic GravityField storing active expanding waves and temporary
 * gravity craters, detecting opposing wave CLASH resonance, and predicting curved
 * ball trajectories.
 */
export class GravityField {
  private waves: GravityWaveState[] = [];
  private wells: GravityWellState[] = [];
  private clashedPairs = new Set<string>();
  private nextId = 1;

  reset(): void {
    this.waves = [];
    this.wells = [];
    this.clashedPairs.clear();
    this.nextId = 1;
  }

  spawnWave(
    x: number,
    y: number,
    owner: PlayerId | 'neutral',
    strength = 1.0,
    options?: { maxRadius?: number; duration?: number; color?: AccentColor },
  ): GravityWaveState {
    const maxRadius = options?.maxRadius ?? DEFAULT_WAVE_MAX_RADIUS;
    const duration = options?.duration ?? maxRadius / WAVE_PROPAGATION_SPEED;
    const wave: GravityWaveState = {
      id: this.nextId++,
      x,
      y,
      radius: 0.4,
      maxRadius,
      strength,
      owner,
      age: 0,
      duration,
      color: options?.color ?? ownerColor(owner),
    };
    this.waves.push(wave);
    return wave;
  }

  spawnWell(
    x: number,
    y: number,
    owner: PlayerId | 'neutral',
    depth = 1.0,
    radius = 4.2,
    duration = 2.4,
    color?: 'cyan' | 'fuchsia' | 'lime',
  ): GravityWellState {
    const well: GravityWellState = {
      id: this.nextId++,
      x,
      y,
      radius,
      depth,
      owner,
      age: 0,
      duration,
      color: color ?? ownerColor(owner),
    };
    this.wells.push(well);
    return well;
  }

  /**
   * Advances all waves and wells by `dt` seconds and detects opposing player wave overlaps (CLASH!).
   * When opposing waves clash, a central Acid Lime resonance crater is spawned automatically.
   */
  step(dt: number): GravityClash[] {
    for (let i = this.waves.length - 1; i >= 0; i--) {
      const w = this.waves[i];
      w.age += dt;
      const speed = w.maxRadius / Math.max(0.001, w.duration);
      w.radius = Math.min(w.maxRadius, w.radius + speed * dt);
      if (w.age >= w.duration) {
        this.waves.splice(i, 1);
      }
    }

    for (let i = this.wells.length - 1; i >= 0; i--) {
      const well = this.wells[i];
      well.age += dt;
      if (well.age >= well.duration) {
        this.wells.splice(i, 1);
      }
    }

    const clashes: GravityClash[] = [];

    for (let i = 0; i < this.waves.length; i++) {
      const a = this.waves[i];
      if (a.owner === 'neutral') continue;

      for (let j = i + 1; j < this.waves.length; j++) {
        const b = this.waves[j];
        if (b.owner === 'neutral' || b.owner === a.owner) continue;

        const pairKey = a.id < b.id ? `${a.id}:${b.id}` : `${b.id}:${a.id}`;
        if (this.clashedPairs.has(pairKey)) continue;

        const centerDist = Math.hypot(b.x - a.x, b.y - a.y);
        const ringsOverlap =
          a.radius + b.radius >= centerDist - CLASH_RING_TOLERANCE &&
          Math.abs(a.radius - b.radius) <= centerDist + CLASH_RING_TOLERANCE;

        if (ringsOverlap) {
          this.clashedPairs.add(pairKey);
          const totalR = Math.max(0.001, a.radius + b.radius);
          const t = clamp(a.radius / totalR, 0.15, 0.85);
          const clashX = clamp(
            a.x + (b.x - a.x) * t,
            -ARENA_CONFIG.halfWidth + 2,
            ARENA_CONFIG.halfWidth - 2,
          );
          const clashY = clamp(
            a.y + (b.y - a.y) * t,
            -ARENA_CONFIG.halfHeight + 1.5,
            ARENA_CONFIG.halfHeight - 1.5,
          );
          const clashStrength = Math.min(2.2, (a.strength + b.strength) * 0.85);

          this.spawnWell(clashX, clashY, 'neutral', 1.55, 4.8, 2.6, 'lime');
          clashes.push({
            x: clashX,
            y: clashY,
            strength: clashStrength,
            waveAId: a.id,
            waveBId: b.id,
          });
        }
      }
    }

    return clashes;
  }

  sample(x: number, y: number): GravitySample {
    return sampleGravityField(x, y, this.waves, this.wells);
  }

  /**
   * Forward-integrates the ball path through the live GravityField to render
   * a curved holographic Trajectory Ribbon.
   */
  predictTrajectory(
    x: number,
    y: number,
    vx: number,
    vy: number,
    steps = 14,
    dt = 0.025,
    wallLimitY = ARENA_CONFIG.halfHeight - ARENA_CONFIG.ballRadius,
  ): Vec2[] {
    const points: Vec2[] = [];
    let px = x;
    let py = y;
    let pvx = vx;
    let pvy = vy;

    const baseSpeed = Math.hypot(vx, vy);
    const maxSpeed = Math.max(baseSpeed * 1.45, 44);

    for (let i = 0; i < steps; i++) {
      const sample = sampleGravityField(px, py, this.waves, this.wells);
      pvx += sample.forceX * dt;
      pvy += sample.forceY * dt;

      const curSpeed = Math.hypot(pvx, pvy);
      if (curSpeed > maxSpeed && curSpeed > 1e-4) {
        const s = maxSpeed / curSpeed;
        pvx *= s;
        pvy *= s;
      }

      px += pvx * dt;
      py += pvy * dt;

      // Reflect off top/bottom bouncy court walls
      if (py > wallLimitY) {
        py = wallLimitY - (py - wallLimitY);
        pvy = -Math.abs(pvy);
      } else if (py < -wallLimitY) {
        py = -wallLimitY + (-wallLimitY - py);
        pvy = Math.abs(pvy);
      }

      points.push({ x: px, y: py });
    }

    return points;
  }

  getWaves(): GravityWaveState[] {
    return this.waves.map((w) => ({ ...w }));
  }

  getWells(): GravityWellState[] {
    return this.wells.map((w) => ({ ...w }));
  }

  /** Direct read-only view for internal hot-path checks without cloning */
  getWavesRef(): readonly GravityWaveState[] {
    return this.waves;
  }

  getWellsRef(): readonly GravityWellState[] {
    return this.wells;
  }
}
