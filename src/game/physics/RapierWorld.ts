import RAPIER from '@dimforge/rapier2d-compat';
import { ARENA_CONFIG, type ArenaConfig, type PlayerId, type PlayerInput, type Vec2 } from '../types';
import { clamp, normalize2 } from './GravityField';

export interface BodyKinematics {
  x: number;
  y: number;
  vx: number;
  vy: number;
}

export interface PlayerHalfBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

const MOVE_ACCEL = 88;
const MAX_MOVE_SPEED = 17.5;
const PLAYER_LINEAR_DAMPING = 5.0;
const WALL_THICKNESS = 1.5;

// Collision groups: (membership << 16) | filter
// Walls (0x0001) collide with Players (0x0002) and Ball (0x0004).
// Players and Ball do not hard-collide in Rapier so GameSimulation controls crisp auto-bounce & SMASH.
const GROUP_WALLS = (0x0001 << 16) | 0x0006;
const GROUP_PLAYERS = (0x0002 << 16) | 0x0001;
const GROUP_BALL = (0x0004 << 16) | 0x0001;

let rapierReadyPromise: Promise<typeof RAPIER> | null = null;

export async function ensureRapier(): Promise<typeof RAPIER> {
  if (!rapierReadyPromise) {
    rapierReadyPromise = RAPIER.init().then(() => RAPIER);
  }
  return rapierReadyPromise;
}

/**
 * Deterministic Rapier2D physics world for Gravity Tennis:
 * - High-restitution top & bottom court walls for crisp bank shots
 * - Open left & right goal baselines for the ball
 * - Strict center-net & baseline court-half clamping for both players
 * - Snappy damped player movement, dive-dash impulses, and CCD-enabled dynamic ball
 */
export class RapierWorld {
  readonly config: ArenaConfig;
  private readonly world: RAPIER.World;
  private readonly playerBodies: [RAPIER.RigidBody, RAPIER.RigidBody];
  private ballBody: RAPIER.RigidBody | null = null;
  private ballRadius: number;
  private disposed = false;

  private constructor(
    config: ArenaConfig,
    world: RAPIER.World,
    playerBodies: [RAPIER.RigidBody, RAPIER.RigidBody],
  ) {
    this.config = config;
    this.ballRadius = config.ballRadius;
    this.world = world;
    this.playerBodies = playerBodies;
  }

  static async create(config: ArenaConfig = ARENA_CONFIG): Promise<RapierWorld> {
    const rapier = await ensureRapier();
    const world = new rapier.World({ x: 0, y: 0 });
    world.integrationParameters.dt = config.fixedDt;

    // Top and bottom bouncy court walls only — left and right goal baselines stay open for the ball!
    const hw = config.halfWidth;
    const hh = config.halfHeight;
    const t = WALL_THICKNESS;

    const wallSpecs: Array<{ x: number; y: number; hx: number; hy: number }> = [
      { x: 0, y: hh + t, hx: hw + t * 4, hy: t },
      { x: 0, y: -(hh + t), hx: hw + t * 4, hy: t },
    ];

    for (const wall of wallSpecs) {
      const bodyDesc = rapier.RigidBodyDesc.fixed().setTranslation(wall.x, wall.y);
      const body = world.createRigidBody(bodyDesc);
      const collider = rapier.ColliderDesc.cuboid(wall.hx, wall.hy)
        .setRestitution(0.98)
        .setFriction(0.0)
        .setCollisionGroups(GROUP_WALLS);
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
        .setRestitution(0.25)
        .setFriction(0.0)
        .setCollisionGroups(GROUP_PLAYERS);
      world.createCollider(collider, body);
      return body;
    };

    const p0 = createPlayerBody(-10.5, 0);
    const p1 = createPlayerBody(10.5, 0);

    return new RapierWorld(config, world, [p0, p1]);
  }

  getPlayerBounds(id: PlayerId): PlayerHalfBounds {
    const padX = this.config.playerRadius + 0.08;
    const maxY = this.config.halfHeight - this.config.playerRadius - 0.05;
    if (id === 0) {
      return {
        minX: -this.config.halfWidth + padX,
        maxX: -this.config.netClearance,
        minY: -maxY,
        maxY,
      };
    }
    return {
      minX: this.config.netClearance,
      maxX: this.config.halfWidth - padX,
      minY: -maxY,
      maxY,
    };
  }

  private clampPlayerToHalf(id: PlayerId): void {
    const body = this.playerBodies[id];
    const bounds = this.getPlayerBounds(id);
    const pos = body.translation();
    const vel = body.linvel();

    const cx = clamp(pos.x, bounds.minX, bounds.maxX);
    const cy = clamp(pos.y, bounds.minY, bounds.maxY);

    let nvx = vel.x;
    let nvy = vel.y;
    let clamped = false;

    if (cx !== pos.x) {
      clamped = true;
      if ((cx === bounds.minX && nvx < 0) || (cx === bounds.maxX && nvx > 0)) {
        nvx = 0;
      }
    }
    if (cy !== pos.y) {
      clamped = true;
      if ((cy === bounds.minY && nvy < 0) || (cy === bounds.maxY && nvy > 0)) {
        nvy = 0;
      }
    }

    if (clamped) {
      body.setTranslation({ x: cx, y: cy }, true);
      body.setLinvel({ x: nvx, y: nvy }, true);
    }
  }

  setPlayerPosition(id: PlayerId, x: number, y: number): void {
    const body = this.playerBodies[id];
    const bounds = this.getPlayerBounds(id);
    body.setTranslation(
      { x: clamp(x, bounds.minX, bounds.maxX), y: clamp(y, bounds.minY, bounds.maxY) },
      true,
    );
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

  getPlayerPositions(): [Vec2, Vec2] {
    const p0 = this.playerBodies[0].translation();
    const p1 = this.playerBodies[1].translation();
    return [
      { x: p0.x, y: p0.y },
      { x: p1.x, y: p1.y },
    ];
  }

  applyDashImpulse(id: PlayerId, dirX: number, dirY: number, impulseMagnitude = 44): void {
    const dir = normalize2(dirX, dirY);
    if (dir.x === 0 && dir.y === 0) return;
    const body = this.playerBodies[id];
    body.applyImpulse({ x: dir.x * impulseMagnitude, y: dir.y * impulseMagnitude }, true);
  }

  applyPlayerNudge(id: PlayerId, dirX: number, dirY: number, impulseMagnitude = 16): void {
    this.applyDashImpulse(id, dirX, dirY, impulseMagnitude);
  }

  spawnBall(x: number, y: number, vx: number, vy: number, radius = this.config.ballRadius): void {
    this.removeBall();
    this.ballRadius = radius;
    const bodyDesc = RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(x, y)
      .setLinvel(vx, vy)
      .setLinearDamping(0.0)
      .lockRotations()
      .setCcdEnabled(true);
    const body = this.world.createRigidBody(bodyDesc);
    const collider = RAPIER.ColliderDesc.ball(radius)
      .setDensity(0.5)
      .setRestitution(1.0)
      .setFriction(0.0)
      .setCollisionGroups(GROUP_BALL);
    this.world.createCollider(collider, body);
    this.ballBody = body;
  }

  removeBall(): void {
    if (this.ballBody) {
      this.world.removeRigidBody(this.ballBody);
      this.ballBody = null;
    }
  }

  setBallVelocity(vx: number, vy: number): void {
    if (this.ballBody) {
      this.ballBody.setLinvel({ x: vx, y: vy }, true);
    }
  }

  setBallPosition(x: number, y: number): void {
    if (this.ballBody) {
      this.ballBody.setTranslation({ x, y }, true);
    }
  }

  getBallBodyState(): (BodyKinematics & { radius: number }) | null {
    if (!this.ballBody) return null;
    const pos = this.ballBody.translation();
    const vel = this.ballBody.linvel();
    return { x: pos.x, y: pos.y, vx: vel.x, vy: vel.y, radius: this.ballRadius };
  }

  step(dt: number, inputs: [PlayerInput, PlayerInput]): void {
    if (this.disposed) return;
    this.world.integrationParameters.dt = dt;

    for (let i = 0; i < 2; i++) {
      const id = i as PlayerId;
      const body = this.playerBodies[id];
      const input = inputs[id];
      const mag = Math.hypot(input.moveX, input.moveY);
      const nx = mag > 1 ? input.moveX / mag : input.moveX;
      const ny = mag > 1 ? input.moveY / mag : input.moveY;

      const vel = body.linvel();
      const speed = Math.hypot(vel.x, vel.y);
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

    this.world.step();

    // Clear per-step forces and enforce court half boundaries
    this.playerBodies[0].resetForces(true);
    this.playerBodies[1].resetForces(true);
    this.clampPlayerToHalf(0);
    this.clampPlayerToHalf(1);

    if (this.ballBody) {
      this.ballBody.resetForces(true);
    }
  }

  dispose(): void {
    if (!this.disposed) {
      this.disposed = true;
      this.world.free();
    }
  }
}
