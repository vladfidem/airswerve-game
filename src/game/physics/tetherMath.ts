import type { ArenaConfig, Vec2 } from '../types';

export interface SegmentIntersection {
  intersects: boolean;
  distance: number;
  t: number;
  closest: Vec2;
}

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

export function computeTetherTension(distance: number, config: ArenaConfig): number {
  if (distance <= config.tetherRestLength) {
    return 0;
  }
  const span = Math.max(0.001, config.tetherMaxLength - config.tetherRestLength);
  return clamp((distance - config.tetherRestLength) / span, 0, 1);
}

export function segmentCircleIntersection(
  a: Vec2,
  b: Vec2,
  center: Vec2,
  radius: number,
): SegmentIntersection {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const abLenSq = abx * abx + aby * aby;

  let t = 0;
  if (abLenSq > 1e-8) {
    t = clamp(((center.x - a.x) * abx + (center.y - a.y) * aby) / abLenSq, 0, 1);
  }

  const closest = {
    x: a.x + abx * t,
    y: a.y + aby * t,
  };

  const distance = Math.hypot(center.x - closest.x, center.y - closest.y);
  return {
    intersects: distance <= radius,
    distance,
    t,
    closest,
  };
}

/**
 * Computes the reflected/whipped exit velocity when the unstable pinball orb
 * hits or gets caught by the elastic Chroma Tether segment (a -> b).
 */
export function computeWhipLaunchVelocity(
  a: Vec2,
  b: Vec2,
  orbPos: Vec2,
  orbVel: Vec2,
  boostFactor: number,
): Vec2 {
  const seg = normalize2(b.x - a.x, b.y - a.y);
  // Perpendicular normal to the tether
  let nx = -seg.y;
  let ny = seg.x;

  // Point the normal toward the side the orb is currently on (or away from incoming vel)
  const midX = (a.x + b.x) * 0.5;
  const midY = (a.y + b.y) * 0.5;
  const toOrbX = orbPos.x - midX;
  const toOrbY = orbPos.y - midY;
  const sideDot = toOrbX * nx + toOrbY * ny;
  if (sideDot < 0) {
    nx = -nx;
    ny = -ny;
  }

  const inSpeed = Math.hypot(orbVel.x, orbVel.y);
  const targetSpeed = Math.max(14, inSpeed * boostFactor);

  // Blend reflected direction with strong normal launch so tether whip feels crisp & directional
  const vn = orbVel.x * nx + orbVel.y * ny;
  const rx = orbVel.x - 2 * Math.min(0, vn) * nx;
  const ry = orbVel.y - 2 * Math.min(0, vn) * ny;
  const rNorm = normalize2(rx, ry);

  const dir = normalize2(rNorm.x * 0.35 + nx * 0.65, rNorm.y * 0.35 + ny * 0.65);
  return {
    x: dir.x * targetSpeed,
    y: dir.y * targetSpeed,
  };
}
