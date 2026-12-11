import RAPIER from '@dimforge/rapier2d-compat';
import { ARENA_CONFIG, type ArenaConfig, type PlayerId, type PlayerInput, type Vec2 } from '../types';
import { clamp, computeTetherTension, normalize2 } from './tetherMath';

export interface BodyKinematics {
  x: number;
  y: number;
  vx: number;
  vy: number;
}

const MOVE_ACCEL = 78;
const MAX_MOVE_SPEED = 16.5;
const SPRING_K = 26;
const SPRING_DAMPING = 2.6;
const PLAYER_LINEAR_DAMPING = 4.2;
const WALL_THICKNESS = 1.5;

let rapierReadyPromise: Promise<typeof RAPIER> | null = null;

export async function ensureRapier(): Promise<typeof RAPIER> {
  if (!rapierReadyPromise) {
    rapierReadyPromise = RAPIER.init().then(() => RAPIER);
  }
  return rapierReadyPromise;
}

/**
 * Deterministic Rapier2D physics world encapsulating arena bounds,
 * both neon player spheres, the Hookean elastic tether, and the Versus pinball orb.
 */
export class RapierWorld {
  readonly config: ArenaConfig;
  private readonly world: RAPIER.World;
  private readonly playerBodies: [RAPIER.RigidBody, RAPIER.RigidBody];
  private orbBody: RAPIER.RigidBody | null = null;
  private orbRadius = 0.62;
  private disposed = false;

  private constructor(
    config: ArenaConfig,
    world: RAPIER.World,
    playerBodies: [RAPIER.RigidBody, RAPIER.RigidBody],
  ) {
    this.config = config;
    this.world = world;
    this.playerBodies = playerBodies;
  }

  static async create(config: ArenaConfig = ARENA_CONFIG): Promise<RapierWorld> {
    const rapier = await ensureRapier();
    const world = new rapier.World({ x: 0, y: 0 });
    world.integrationParameters.dt = config.fixedDt;

    // Static arena walls with lively neon pinball restitution
    const hw = config.halfWidth;
    const hh = config.halfHeight;
    const t = WALL_THICKNESS;

    const wallSpecs: Array<{ x: number; y: number; hx: number; hy: number }> = [
      { x: 0, y: hh + t, hx: hw + t * 2, hy: t },
      { x: 0, y: -(hh + t), hx: hw + t * 2, hy: t },
      { x: hw + t, y: 0, hx: t, hy: hh + t * 2 },
      { x: -(hw + t), y: 0, hx: t, hy: hh + t * 2 },
    ];

    for (const wall of wallSpecs) {
      const bodyDesc = rapier.RigidBodyDesc.fixed().setTranslation(wall.x, wall.y);
      const body = world.createRigidBody(bodyDesc);
      const collider = rapier.ColliderDesc.cuboid(wall.hx, wall.hy)
        .setRestitution(0.92)
        .setFriction(0.0);
      world.createCollider(collider, body);
    }

    const createPlayerBody = (startX: number, startY: number): RAPIER.RigidBody => {
      const bodyDesc = rapier.RigidBodyDesc.dynamic()
        .setTranslation(startX, startY)
        .setLinearDamping(PLAYER_LINEAR_DAMPING)
        .lockRotations()
        .setCcdEnabled(true);
      const body = world.createRigidBody(bodyDesc);
      const collider = rapier.ColliderDesc.ball(config.playerRadius)
        .setDensity(1.4)
        .setRestitution(0.85)
        .setFriction(0.0);
      world.createCollider(collider, body);
      return body;
    };

    const p0 = createPlayerBody(-3.5, 0);
    const p1 = createPlayerBody(3.5, 0);

    return new RapierWorld(config, world, [p0, p1]);
  }

  setPlayerPosition(id: PlayerId, x: number, y: number): void {
    const body = this.playerBodies[id];
    const maxX = this.config.halfWidth - this.config.playerRadius - 0.1;
    const maxY = this.config.halfHeight - this.config.playerRadius - 0.1;
    body.setTranslation({ x: clamp(x, -maxX, maxX), y: clamp(y, -maxY, maxY) }, true);
    body.setLinvel({ x: 0, y: 0 }, true);
  }

  setPlayerVelocity(id: PlayerId, vx: number, vy: number): void {
    this.playerBodies[id].setLinvel({ x: vx, y: vy }, true);
  }

  getPlayerBodyState(id: PlayerId): BodyKinematics {
    const body = this.playerBodies[id];
    const pos = body.translation();
    const vel = body.linvel();
    return { x: pos.x, y: pos.y, vx: vel.x, vy: vel.y };
  }

  getTetherLength(): number {
    const a = this.playerBodies[0].translation();
    const b = this.playerBodies[1].translation();
    return Math.hypot(b.x - a.x, b.y - a.y);
  }

  getTetherTension(): number {
    return computeTetherTension(this.getTetherLength(), this.config);
  }

  applyDashImpulse(id: PlayerId, dirX: number, dirY: number, impulseMagnitude = 38): void {
    const dir = normalize2(dirX, dirY);
    if (dir.x === 0 && dir.y === 0) return;
    const body = this.playerBodies[id];
    body.applyImpulse({ x: dir.x * impulseMagnitude, y: dir.y * impulseMagnitude }, true);
  }

  /**
   * Slingshot Snap: anchorId pulls the tethered partner aggressively toward and past
   * the anchor when the beam has built up elastic tension.
   */
  applySlingshotSnap(anchorId: PlayerId): boolean {
    const tension = this.getTetherTension();
    if (tension < 0.25) {
      return false;
    }
    const partnerId: PlayerId = anchorId === 0 ? 1 : 0;
    const anchor = this.playerBodies[anchorId];
    const partner = this.playerBodies[partnerId];
    const aPos = anchor.translation();
    const pPos = partner.translation();
    const dir = normalize2(aPos.x - pPos.x, aPos.y - pPos.y);

    const launchSpeed = 24 + tension * 22;
    partner.setLinvel({ x: dir.x * launchSpeed, y: dir.y * launchSpeed }, true);
    // Slight reactive recoil on anchor for physical weight
    anchor.applyImpulse({ x: -dir.x * 10, y: -dir.y * 10 }, true);
    return true;
  }

  spawnOrb(x: number, y: number, vx: number, vy: number, radius = 0.62): void {
    this.removeOrb();
    this.orbRadius = radius;
    const bodyDesc = RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(x, y)
      .setLinvel(vx, vy)
      .setLinearDamping(0.06)
      .lockRotations()
      .setCcdEnabled(true);
    const body = this.world.createRigidBody(bodyDesc);
    const collider = RAPIER.ColliderDesc.ball(radius)
      .setDensity(0.55)
      .setRestitution(1.02)
      .setFriction(0.0);
    this.world.createCollider(collider, body);
    this.orbBody = body;
  }

  removeOrb(): void {
    if (this.orbBody) {
      this.world.removeRigidBody(this.orbBody);
      this.orbBody = null;
    }
  }

  setOrbVelocity(vx: number, vy: number): void {
    if (this.orbBody) {
      this.orbBody.setLinvel({ x: vx, y: vy }, true);
    }
  }

  setOrbPosition(x: number, y: number): void {
    if (this.orbBody) {
      this.orbBody.setTranslation({ x, y }, true);
    }
  }

  getOrbBodyState(): (BodyKinematics & { radius: number }) | null {
    if (!this.orbBody) return null;
    const pos = this.orbBody.translation();
    const vel = this.orbBody.linvel();
    return { x: pos.x, y: pos.y, vx: vel.x, vy: vel.y, radius: this.orbRadius };
  }

  step(dt: number, inputs: [PlayerInput, PlayerInput], tetherEnabled = true): void {
    if (this.disposed) return;
    this.world.integrationParameters.dt = dt;

    // 1. Player movement forces
    for (let i = 0; i < 2; i++) {
      const id = i as PlayerId;
      const body = this.playerBodies[id];
      const input = inputs[id];
      const mag = Math.hypot(input.moveX, input.moveY);
      const nx = mag > 1 ? input.moveX / mag : input.moveX;
      const ny = mag > 1 ? input.moveY / mag : input.moveY;

      const vel = body.linvel();
      const speed = Math.hypot(vel.x, vel.y);
      // Allow slingshot/dash speeds above MAX_MOVE_SPEED without fighting them,
      // only steer smoothly below cap
      const accelScale = speed > MAX_MOVE_SPEED ? 0.35 : 1.0;
      const mass = body.mass();
      body.addForce(
        {
          x: nx * MOVE_ACCEL * accelScale * mass,
          y: ny * MOVE_ACCEL * accelScale * mass,
        },
        true,
      );
    }

    // 2. Hookean elastic tether spring between Player 0 and Player 1
    if (tetherEnabled) {
      const b0 = this.playerBodies[0];
      const b1 = this.playerBodies[1];
      const p0 = b0.translation();
      const p1 = b1.translation();
      const dx = p1.x - p0.x;
      const dy = p1.y - p0.y;
      const dist = Math.hypot(dx, dy);

      if (dist > this.config.tetherRestLength && dist > 1e-4) {
        const stretch = dist - this.config.tetherRestLength;
        const dirX = dx / dist;
        const dirY = dy / dist;

        const v0 = b0.linvel();
        const v1 = b1.linvel();
        const relVelAlongTether = (v1.x - v0.x) * dirX + (v1.y - v0.y) * dirY;

        // Nonlinear stiff ramp near max length so players feel a taut rubber-band snap
        const tension = computeTetherTension(dist, this.config);
        const stiffness = SPRING_K * (1 + tension * 1.4);
        const forceMag = Math.max(0, stretch * stiffness + relVelAlongTether * SPRING_DAMPING);

        const fx = dirX * forceMag;
        const fy = dirY * forceMag;
        b0.addForce({ x: fx, y: fy }, true);
        b1.addForce({ x: -fx, y: -fy }, true);
      }
    }

    this.world.step();

    // Clear per-step forces so they don't accumulate across ticks
    this.playerBodies[0].resetForces(true);
    this.playerBodies[1].resetForces(true);
    if (this.orbBody) {
      this.orbBody.resetForces(true);
    }
  }

  getPlayerPositions(): [Vec2, Vec2] {
    const p0 = this.playerBodies[0].translation();
    const p1 = this.playerBodies[1].translation();
    return [
      { x: p0.x, y: p0.y },
      { x: p1.x, y: p1.y },
    ];
  }

  dispose(): void {
    if (!this.disposed) {
      this.disposed = true;
      this.world.free();
    }
  }
}
