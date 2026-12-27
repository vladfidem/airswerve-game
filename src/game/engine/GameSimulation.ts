import {
  ARENA_CONFIG,
  type AiDifficulty,
  type ArenaConfig,
  type BallState,
  type GameEvent,
  type GameSnapshot,
  type GameStatus,
  type PlayerId,
  type PlayerInput,
  type PlayerState,
  type Vec2,
} from '../types';
import { GravityField, clamp, normalize2 } from '../physics/GravityField';
import { RapierWorld } from '../physics/RapierWorld';
import { BotController } from './BotController';

export interface SimulationOptions {
  status?: GameStatus;
  targetScore?: number;
  aiDifficulty?: AiDifficulty;
  config?: ArenaConfig;
}

interface PlayerMeta {
  smashCooldown: number;
  dashCooldown: number;
  dashActiveTime: number;
  waveCooldown: number;
  hitFlash: number;
  ballInStrikeZone: boolean;
  prevSmash: boolean;
  prevWave: boolean;
  lastMoveDir: Vec2;
}

const BASE_BALL_SPEED = 13.0;
const MAX_BALL_MULTIPLIER = 3.4;
const MIN_HORIZONTAL_SPEED = 4.6;
const DASH_ACTIVE_DURATION = 0.18;
const PERFECT_STRIKE_DIST = 1.95;

/**
 * Deterministic 120 Hz Gravity Tennis simulation engine.
 * Combines Rapier2D court physics with the unified GravityField so every wave
 * and crater deforming the court floor physically steers the ball in real time.
 */
export class GameSimulation {
  readonly config: ArenaConfig;
  private readonly world: RapierWorld;
  private readonly field = new GravityField();
  private readonly attractBots: [BotController, BotController] = [
    new BotController(0, 'pro'),
    new BotController(1, 'acid'),
  ];

  private status: GameStatus;
  private pausedFromStatus: 'serve' | 'playing' = 'playing';
  private aiDifficulty: AiDifficulty;
  private targetScore: number;
  private winner: PlayerId | null = null;
  private tick = 0;
  private time = 0;

  private serveCountdown = 0;
  private serveDirection: Vec2 = { x: 1, y: 0 };
  private nextServeDir: 1 | -1 = 1;
  private attractServing = true;

  private score: [number, number] = [0, 0];
  private maxRallySpeed = 1.0;
  private longestRally = 0;
  private perfects: [number, number] = [0, 0];
  private smashes: [number, number] = [0, 0];
  private wavesUsed: [number, number] = [0, 0];
  private clashes = 0;

  private playerMeta: [PlayerMeta, PlayerMeta];
  private ballHitCooldown: [number, number] = [0, 0];
  private curveCalloutCooldown = 0;
  private nudgedWaveIds = new Set<number>();

  private ballState: BallState;
  private events: GameEvent[] = [];

  private constructor(world: RapierWorld, options: SimulationOptions) {
    this.world = world;
    this.config = world.config;
    this.status = options.status ?? 'serve';
    this.targetScore = options.targetScore ?? this.config.targetScore;
    this.aiDifficulty = options.aiDifficulty ?? 'pro';
    this.playerMeta = [this.createPlayerMeta(1, 0), this.createPlayerMeta(-1, 0)];
    this.ballState = this.createEmptyBall();
    this.setupInitialMatchState();
  }

  static async create(options: SimulationOptions = {}): Promise<GameSimulation> {
    const world = await RapierWorld.create(options.config ?? ARENA_CONFIG);
    return new GameSimulation(world, options);
  }

  private createPlayerMeta(dirX: number, dirY: number): PlayerMeta {
    return {
      smashCooldown: 0,
      dashCooldown: 0,
      dashActiveTime: 0,
      waveCooldown: 0,
      hitFlash: 0,
      ballInStrikeZone: false,
      prevSmash: false,
      prevWave: false,
      lastMoveDir: { x: dirX, y: dirY },
    };
  }

  private createEmptyBall(): BallState {
    return {
      active: false,
      x: 0,
      y: 0,
      vx: 0,
      vy: 0,
      radius: this.config.ballRadius,
      speedMultiplier: 1,
      overdrive: false,
      lastHitBy: null,
      rallyCount: 0,
      trajectoryPreview: [],
    };
  }

  private setupInitialMatchState(): void {
    this.world.setPlayerPosition(0, -10.5, 0);
    this.world.setPlayerPosition(1, 10.5, 0);
    this.field.reset();
    this.nudgedWaveIds.clear();
    this.ballHitCooldown = [0, 0];
    this.curveCalloutCooldown = 0;

    if (this.status === 'attract') {
      this.startServe(1, true);
    } else if (this.status === 'serve') {
      this.startServe(1, false);
    } else if (this.status === 'playing') {
      this.launchServeBall(1);
    }
  }

  reset(options: Partial<SimulationOptions> = {}): void {
    this.status = options.status ?? 'serve';
    this.targetScore = options.targetScore ?? this.targetScore;
    this.aiDifficulty = options.aiDifficulty ?? this.aiDifficulty;
    this.winner = null;
    this.tick = 0;
    this.time = 0;
    this.score = [0, 0];
    this.maxRallySpeed = 1.0;
    this.longestRally = 0;
    this.perfects = [0, 0];
    this.smashes = [0, 0];
    this.wavesUsed = [0, 0];
    this.clashes = 0;
    this.nextServeDir = 1;
    this.events = [];
    this.playerMeta = [this.createPlayerMeta(1, 0), this.createPlayerMeta(-1, 0)];
    this.setupInitialMatchState();
  }

  setAiDifficulty(difficulty: AiDifficulty): void {
    this.aiDifficulty = difficulty;
  }

  setPaused(paused: boolean): void {
    if ((this.status === 'playing' || this.status === 'serve') && paused) {
      this.pausedFromStatus = this.status;
      this.status = 'paused';
    } else if (this.status === 'paused' && !paused) {
      this.status = this.pausedFromStatus;
    }
  }

  private startServe(dirX: 1 | -1, isAttract: boolean): void {
    this.nextServeDir = dirX;
    this.serveCountdown = this.config.serveDuration;
    this.attractServing = isAttract;
    if (!isAttract) {
      this.status = 'serve';
    }

    // Gentle deterministic launch angle so every serve feels natural and readable
    const angleSeed = ((this.score[0] * 3 + this.score[1] * 5 + this.tick) % 5) - 2;
    const angle = angleSeed * 0.13;
    this.serveDirection = normalize2(Math.cos(angle) * dirX, Math.sin(angle));

    this.world.removeBall();
    this.ballState = {
      active: true,
      x: 0,
      y: 0,
      vx: 0,
      vy: 0,
      radius: this.config.ballRadius,
      speedMultiplier: 1,
      overdrive: false,
      lastHitBy: null,
      rallyCount: 0,
      trajectoryPreview: this.field.predictTrajectory(
        0,
        0,
        this.serveDirection.x * BASE_BALL_SPEED,
        this.serveDirection.y * BASE_BALL_SPEED,
        10,
        0.025,
      ),
    };
  }

  private launchServeBall(dirX: 1 | -1): void {
    const dir =
      Math.hypot(this.serveDirection.x, this.serveDirection.y) > 0.5
        ? this.serveDirection
        : { x: dirX, y: 0 };
    const vx = dir.x * BASE_BALL_SPEED;
    const vy = dir.y * BASE_BALL_SPEED;

    this.world.spawnBall(0, 0, vx, vy, this.config.ballRadius);
    this.ballState = {
      active: true,
      x: 0,
      y: 0,
      vx,
      vy,
      radius: this.config.ballRadius,
      speedMultiplier: 1,
      overdrive: false,
      lastHitBy: null,
      rallyCount: 0,
      trajectoryPreview: this.field.predictTrajectory(0, 0, vx, vy, 14, 0.025),
    };
    this.ballHitCooldown = [0, 0];

    this.field.spawnWave(0, 0, 'neutral', 0.55, { maxRadius: 11, color: 'lime' });
    this.emit({ type: 'callout', key: 'serve', x: 0, y: 1.6, color: 'lime' });
    this.emit({ type: 'burst', x: 0, y: 0, count: 22, color: 'lime', speed: 15 });
    this.emit({ type: 'sfx', sound: 'serve', intensity: 0.85 });
  }

  private emit(event: GameEvent): void {
    this.events.push(event);
  }

  drainEvents(): GameEvent[] {
    if (this.events.length === 0) return [];
    const out = this.events;
    this.events = [];
    return out;
  }

  step(dt: number, inputs: [PlayerInput, PlayerInput]): void {
    if (this.status === 'paused' || this.status === 'victory') {
      return;
    }

    this.tick++;
    this.time += dt;

    // In attract mode, run live AI-vs-AI Gravity Tennis rally behind the hero lobby
    const effectiveInputs: [PlayerInput, PlayerInput] =
      this.status === 'attract'
        ? [
            this.attractBots[0].computeInput(this.getSnapshot()),
            this.attractBots[1].computeInput(this.getSnapshot()),
          ]
        : inputs;

    // 1. Decay timers
    this.ballHitCooldown[0] = Math.max(0, this.ballHitCooldown[0] - dt);
    this.ballHitCooldown[1] = Math.max(0, this.ballHitCooldown[1] - dt);
    this.curveCalloutCooldown = Math.max(0, this.curveCalloutCooldown - dt);

    for (let i = 0; i < 2; i++) {
      const m = this.playerMeta[i as PlayerId];
      m.smashCooldown = Math.max(0, m.smashCooldown - dt);
      m.dashCooldown = Math.max(0, m.dashCooldown - dt);
      m.dashActiveTime = Math.max(0, m.dashActiveTime - dt);
      m.waveCooldown = Math.max(0, m.waveCooldown - dt);
      m.hitFlash = Math.max(0, m.hitFlash - dt * 3.8);
    }

    const isServing = this.status === 'serve' || (this.status === 'attract' && this.attractServing);

    // 2. Refresh Strike Zone readiness before reading rising-edge SMASH triggers
    this.updateStrikeZones(isServing);

    // 3. Process player SMASH / DIVE-DASH & WAVE abilities
    for (let i = 0; i < 2; i++) {
      const id = i as PlayerId;
      const meta = this.playerMeta[id];
      const inp = effectiveInputs[id];

      if (Math.hypot(inp.moveX, inp.moveY) > 0.15) {
        meta.lastMoveDir = normalize2(inp.moveX, inp.moveY);
      }

      const smashJustPressed = inp.smash && !meta.prevSmash;
      const waveJustPressed = inp.wave && !meta.prevWave;
      meta.prevSmash = inp.smash;
      meta.prevWave = inp.wave;

      if (smashJustPressed) {
        this.handleSmashOrDash(id, inp, isServing);
      }

      if (waveJustPressed && meta.waveCooldown <= 0) {
        this.handleWaveTrigger(id);
      }
    }

    // 4. Advance GravityField (waves expand, wells decay, opposing waves CLASH!)
    const clashes = this.field.step(dt);
    for (const clash of clashes) {
      this.handleGravityClash(clash.x, clash.y, clash.strength);
    }
    this.applyWaveNudgesToPlayers();

    // 5. Serve countdown transition vs live ball physics
    if (isServing) {
      this.world.step(dt, effectiveInputs);
      this.serveCountdown = Math.max(0, this.serveCountdown - dt);
      this.ballState.trajectoryPreview = this.field.predictTrajectory(
        0,
        0,
        this.serveDirection.x * BASE_BALL_SPEED,
        this.serveDirection.y * BASE_BALL_SPEED,
        10,
        0.025,
      );

      if (this.serveCountdown <= 0) {
        if (this.status === 'serve') {
          this.status = 'playing';
        }
        this.attractServing = false;
        this.launchServeBall(this.nextServeDir);
      }
      this.updateStrikeZones(false);
      return;
    }

    // 6. Apply unified GravityField forces to the live ball before stepping Rapier2D
    const preBall = this.world.getBallBodyState();
    const prevVy = preBall ? preBall.vy : 0;

    if (preBall && this.ballState.active) {
      const g = this.field.sample(preBall.x, preBall.y);
      let vx = preBall.vx + g.forceX * dt;
      let vy = preBall.vy + g.forceY * dt;

      // Prevent near-vertical stall and enforce exciting arcade speed band
      const minSpeed = BASE_BALL_SPEED * this.ballState.speedMultiplier * 0.94;
      const maxSpeed = BASE_BALL_SPEED * MAX_BALL_MULTIPLIER * 1.12;
      if (Math.abs(vx) < MIN_HORIZONTAL_SPEED) {
        const signX = vx === 0 ? (preBall.x >= 0 ? -1 : 1) : Math.sign(vx);
        vx = signX * MIN_HORIZONTAL_SPEED;
      }

      const speed = Math.hypot(vx, vy);
      if (speed > 1e-4) {
        if (speed < minSpeed) {
          const s = minSpeed / speed;
          vx *= s;
          vy *= s;
        } else if (speed > maxSpeed) {
          const s = maxSpeed / speed;
          vx *= s;
          vy *= s;
        }
      }

      this.world.setBallVelocity(vx, vy);

      // Emit crisp CURVE! callout when strong gravity force bends the ball laterally
      if (
        this.curveCalloutCooldown <= 0 &&
        Math.abs(g.forceY) > 15 &&
        this.ballState.rallyCount >= 1
      ) {
        this.curveCalloutCooldown = 2.2;
        const color =
          this.ballState.lastHitBy === 0
            ? 'cyan'
            : this.ballState.lastHitBy === 1
              ? 'fuchsia'
              : 'lime';
        this.emit({ type: 'callout', key: 'curve', x: preBall.x, y: preBall.y, color });
      }
    }

    // 7. Step deterministic Rapier2D world
    this.world.step(dt, effectiveInputs);

    // 8. Sync ball state, detect top/bottom bank-shot bounce, auto-return, and goal baselines
    const postBall = this.world.getBallBodyState();
    if (!postBall || !this.ballState.active) {
      this.updateStrikeZones(false);
      return;
    }

    this.ballState.x = postBall.x;
    this.ballState.y = postBall.y;
    this.ballState.vx = postBall.vx;
    this.ballState.vy = postBall.vy;

    // Detect crisp bank-shot wall ricochet
    if (prevVy !== 0 && Math.sign(postBall.vy) !== Math.sign(prevVy) && Math.abs(postBall.y) > this.config.halfHeight - 1.5) {
      this.emit({
        type: 'burst',
        x: postBall.x,
        y: clamp(postBall.y, -this.config.halfHeight, this.config.halfHeight),
        count: 14,
        color: 'white',
        speed: 12,
      });
      this.emit({ type: 'sfx', sound: 'bounce', intensity: 0.45 });
    }

    // Auto-return bounce on player sphere contact
    this.checkAutoBounce(postBall);

    // Goal baseline check (ball crosses x < -halfWidth or x > +halfWidth)
    const liveBall = this.world.getBallBodyState();
    if (liveBall && this.ballState.active) {
      this.ballState.x = liveBall.x;
      this.ballState.y = liveBall.y;
      this.ballState.vx = liveBall.vx;
      this.ballState.vy = liveBall.vy;

      if (liveBall.x < -this.config.halfWidth) {
        this.scoreGoal(1, -this.config.halfWidth, liveBall.y);
      } else if (liveBall.x > this.config.halfWidth) {
        this.scoreGoal(0, this.config.halfWidth, liveBall.y);
      } else {
        this.ballState.trajectoryPreview = this.field.predictTrajectory(
          liveBall.x,
          liveBall.y,
          liveBall.vx,
          liveBall.vy,
          14,
          0.025,
        );
      }
    }

    this.updateStrikeZones(false);
  }

  private updateStrikeZones(isServing: boolean): void {
    const [p0, p1] = this.world.getPlayerPositions();
    const ball = this.world.getBallBodyState();

    for (let i = 0; i < 2; i++) {
      const id = i as PlayerId;
      const meta = this.playerMeta[id];
      if (isServing || !ball || !this.ballState.active || this.ballHitCooldown[id] > 0) {
        meta.ballInStrikeZone = false;
        continue;
      }
      const p = id === 0 ? p0 : p1;
      const dist = Math.hypot(ball.x - p.x, ball.y - p.y);
      meta.ballInStrikeZone = dist <= this.config.strikeRadius + ball.radius * 0.35;
    }
  }

  private handleSmashOrDash(id: PlayerId, inp: PlayerInput, isServing: boolean): void {
    const meta = this.playerMeta[id];
    const ball = this.world.getBallBodyState();
    const p = this.world.getPlayerBodyState(id);

    // Active SMASH when ball is inside the highlighted Strike Ring
    if (!isServing && ball && this.ballState.active && meta.ballInStrikeZone && meta.smashCooldown <= 0) {
      const dist = Math.hypot(ball.x - p.x, ball.y - p.y);
      const isPerfect = dist <= PERFECT_STRIKE_DIST;
      const wasOverdrive = this.ballState.overdrive;

      const multGain = isPerfect ? 0.42 : 0.28;
      this.ballState.speedMultiplier = clamp(
        this.ballState.speedMultiplier + multGain,
        1,
        MAX_BALL_MULTIPLIER,
      );
      this.ballState.lastHitBy = id;
      this.ballState.rallyCount++;
      this.ballState.overdrive = this.ballState.speedMultiplier >= 2.0;
      this.maxRallySpeed = Math.max(this.maxRallySpeed, this.ballState.speedMultiplier);
      this.longestRally = Math.max(this.longestRally, this.ballState.rallyCount);
      this.smashes[id]++;
      if (isPerfect) {
        this.perfects[id]++;
      }

      // Directional SMASH aim: hold Up/Down to slice sharply into corners
      const dirX = id === 0 ? 1 : -1;
      const aimY = clamp(inp.moveY * 0.78 + (ball.y - p.y) * 0.16, -0.78, 0.78);
      const aimDir = normalize2(dirX, aimY);
      const launchSpeed = BASE_BALL_SPEED * this.ballState.speedMultiplier;

      const vx = aimDir.x * launchSpeed;
      const vy = aimDir.y * launchSpeed;
      this.world.setBallVelocity(vx, vy);
      this.ballState.vx = vx;
      this.ballState.vy = vy;

      meta.smashCooldown = this.config.smashCooldown;
      meta.hitFlash = 1.0;
      this.ballHitCooldown[id] = 0.16;

      const color = id === 0 ? 'cyan' : 'fuchsia';
      // Spawn gravity crater at smash impact + punchy ripple wave
      this.field.spawnWell(
        clamp(ball.x, -this.config.halfWidth + 2, this.config.halfWidth - 2),
        clamp(ball.y, -this.config.halfHeight + 1.5, this.config.halfHeight - 1.5),
        id,
        isPerfect ? 1.25 : 0.9,
        4.0,
        2.4,
      );
      this.field.spawnWave(ball.x, ball.y, 'neutral', isPerfect ? 0.75 : 0.45, {
        maxRadius: 11,
        color,
      });

      this.emit({
        type: 'hitstop',
        durationMs: isPerfect ? 48 : 40,
        aberration: isPerfect ? 0.85 : 0.65,
        shake: isPerfect ? 0.65 : 0.45,
      });

      const calloutKey =
        !wasOverdrive && this.ballState.overdrive
          ? 'overdrive'
          : isPerfect
            ? 'perfect'
            : 'smash';
      this.emit({
        type: 'callout',
        key: calloutKey,
        x: ball.x,
        y: ball.y,
        color: calloutKey === 'overdrive' || isPerfect ? 'lime' : color,
      });
      this.emit({
        type: 'burst',
        x: ball.x,
        y: ball.y,
        count: isPerfect ? 44 : 30,
        color: isPerfect ? 'lime' : color,
        speed: isPerfect ? 24 : 19,
      });
      this.emit({
        type: 'sfx',
        sound: isPerfect ? 'perfect' : 'smash',
        intensity: Math.min(1, 0.65 + this.ballState.speedMultiplier * 0.15),
        pitchStep: Math.min(14, this.ballState.rallyCount),
      });
      return;
    }

    // Outside Strike Ring: snappy Dive Dash toward movement direction
    if (meta.dashCooldown <= 0) {
      const dir =
        Math.hypot(inp.moveX, inp.moveY) > 0.15
          ? normalize2(inp.moveX, inp.moveY)
          : meta.lastMoveDir;
      this.world.applyDashImpulse(id, dir.x, dir.y, 44);
      meta.dashCooldown = this.config.dashCooldown;
      meta.dashActiveTime = DASH_ACTIVE_DURATION;
      meta.hitFlash = 0.45;
      this.emit({
        type: 'burst',
        x: p.x,
        y: p.y,
        count: 16,
        color: id === 0 ? 'cyan' : 'fuchsia',
        speed: 14,
      });
      this.emit({ type: 'sfx', sound: 'dash', intensity: 0.7 });
    }
  }

  private handleWaveTrigger(id: PlayerId): void {
    const meta = this.playerMeta[id];
    const p = this.world.getPlayerBodyState(id);
    const color = id === 0 ? 'cyan' : 'fuchsia';

    meta.waveCooldown = this.config.waveCooldown;
    meta.hitFlash = 0.8;
    this.wavesUsed[id]++;

    // Expanding gravity wave crossing the entire court
    this.field.spawnWave(p.x, p.y, id, 1.2, { maxRadius: 28, color });

    // Localized gravity well slightly ahead of player to bend incoming/outgoing arcs
    const aheadX = clamp(
      p.x + (id === 0 ? 3.8 : -3.8),
      -this.config.halfWidth + 2.5,
      this.config.halfWidth - 2.5,
    );
    const wellY = clamp(p.y, -this.config.halfHeight + 2, this.config.halfHeight - 2);
    this.field.spawnWell(aheadX, wellY, id, 1.05, 4.3, 2.4, color);

    this.emit({ type: 'callout', key: 'wave', x: p.x, y: p.y + 1.2, color });
    this.emit({ type: 'burst', x: p.x, y: p.y, count: 26, color, speed: 17 });
    this.emit({ type: 'sfx', sound: 'wave', intensity: 0.95 });
  }

  private handleGravityClash(x: number, y: number, strength: number): void {
    this.clashes++;
    this.emit({
      type: 'hitstop',
      durationMs: 42,
      aberration: Math.min(1, 0.75 + strength * 0.15),
      shake: 0.7,
    });
    this.emit({ type: 'callout', key: 'clash', x, y, color: 'lime' });
    this.emit({ type: 'burst', x, y, count: 48, color: 'lime', speed: 25 });
    this.emit({ type: 'sfx', sound: 'clash', intensity: 1.0 });

    // If ball is near the resonance clash, spike its curvature!
    const ball = this.world.getBallBodyState();
    if (ball && this.ballState.active) {
      const dist = Math.hypot(ball.x - x, ball.y - y);
      if (dist < 7.5) {
        const perp = normalize2(-ball.vy, ball.vx);
        const kick = 7.5;
        this.world.setBallVelocity(ball.vx + perp.x * kick, ball.vy + perp.y * kick);
      }
    }
  }

  private applyWaveNudgesToPlayers(): void {
    const waves = this.field.getWavesRef();
    const positions = this.world.getPlayerPositions();

    for (let i = 0; i < waves.length; i++) {
      const w = waves[i];
      if (w.owner === 'neutral' || w.age < 0.08) continue;
      if (this.nudgedWaveIds.has(w.id)) continue;

      const oppId: PlayerId = w.owner === 0 ? 1 : 0;
      const oppPos = positions[oppId];
      const dist = Math.hypot(oppPos.x - w.x, oppPos.y - w.y);

      if (Math.abs(dist - w.radius) <= 1.05) {
        this.nudgedWaveIds.add(w.id);
        const push = normalize2(oppPos.x - w.x, oppPos.y - w.y);
        this.world.applyPlayerNudge(oppId, push.x, push.y, 18 * w.strength);
        this.playerMeta[oppId].hitFlash = Math.max(this.playerMeta[oppId].hitFlash, 0.5);
        this.emit({
          type: 'burst',
          x: oppPos.x,
          y: oppPos.y,
          count: 14,
          color: w.owner === 0 ? 'cyan' : 'fuchsia',
          speed: 12,
        });
      }
    }
  }

  private checkAutoBounce(ball: { x: number; y: number; vx: number; vy: number; radius: number }): void {
    const contactDist = this.config.playerRadius + ball.radius + 0.14;

    for (let i = 0; i < 2; i++) {
      const id = i as PlayerId;
      if (this.ballHitCooldown[id] > 0) continue;

      const p = this.world.getPlayerBodyState(id);
      const dist = Math.hypot(ball.x - p.x, ball.y - p.y);
      if (dist <= contactDist) {
        this.ballState.speedMultiplier = clamp(
          this.ballState.speedMultiplier + 0.08,
          1,
          MAX_BALL_MULTIPLIER,
        );
        this.ballState.lastHitBy = id;
        this.ballState.rallyCount++;
        this.ballState.overdrive = this.ballState.speedMultiplier >= 2.0;
        this.maxRallySpeed = Math.max(this.maxRallySpeed, this.ballState.speedMultiplier);
        this.longestRally = Math.max(this.longestRally, this.ballState.rallyCount);

        const dirX = id === 0 ? 1 : -1;
        const dirY = clamp((ball.y - p.y) * 0.52 + p.vy * 0.035, -0.68, 0.68);
        const aim = normalize2(dirX, dirY);
        const speed = BASE_BALL_SPEED * this.ballState.speedMultiplier;

        // Nudge ball cleanly outside player contact radius so it never double-hits
        const safeX = p.x + dirX * (contactDist + 0.06);
        this.world.setBallPosition(safeX, ball.y);
        this.world.setBallVelocity(aim.x * speed, aim.y * speed);

        this.ballHitCooldown[id] = 0.16;
        this.playerMeta[id].hitFlash = 0.72;

        const color = id === 0 ? 'cyan' : 'fuchsia';
        this.emit({ type: 'hitstop', durationMs: 18, aberration: 0.25, shake: 0.2 });
        this.emit({ type: 'burst', x: ball.x, y: ball.y, count: 18, color, speed: 15 });
        this.emit({
          type: 'sfx',
          sound: 'bounce',
          intensity: Math.min(1, 0.5 + this.ballState.speedMultiplier * 0.15),
          pitchStep: Math.min(12, this.ballState.rallyCount),
        });
        break;
      }
    }
  }

  private scoreGoal(scorer: PlayerId, x: number, y: number): void {
    this.score[scorer]++;
    const wasAce = this.ballState.rallyCount === 0;

    this.world.removeBall();
    this.ballState.active = false;
    this.ballState.trajectoryPreview = [];

    const color = scorer === 0 ? 'cyan' : 'fuchsia';
    this.field.spawnWave(x, clamp(y, -this.config.halfHeight, this.config.halfHeight), scorer, 1.85, {
      maxRadius: 34,
      color,
    });

    this.emit({ type: 'hitstop', durationMs: 62, aberration: 1.0, shake: 0.92 });

    const isMatchPoint =
      this.status !== 'attract' &&
      this.score[scorer] === this.targetScore - 1 &&
      this.score[scorer] < this.targetScore;

    this.emit({
      type: 'callout',
      key: isMatchPoint ? 'matchPoint' : wasAce ? 'ace' : 'goal',
      x: clamp(x, -12, 12),
      y: clamp(y, -6, 6),
      color,
    });
    this.emit({ type: 'burst', x, y, count: 72, color, speed: 27 });
    this.emit({ type: 'sfx', sound: 'goal', intensity: 1.0 });

    const nextDir: 1 | -1 = scorer === 0 ? 1 : -1;

    if (this.status === 'attract') {
      if (this.score[scorer] >= this.targetScore) {
        this.score = [0, 0];
      }
      this.startServe(nextDir, true);
      return;
    }

    if (this.score[scorer] >= this.targetScore) {
      this.winner = scorer;
      this.status = 'victory';
      this.emit({ type: 'sfx', sound: 'victory', intensity: 1.0 });
      return;
    }

    this.startServe(nextDir, false);
  }

  getSnapshot(): GameSnapshot {
    const b0 = this.world.getPlayerBodyState(0);
    const b1 = this.world.getPlayerBodyState(1);

    const makePlayer = (id: PlayerId, b: typeof b0): PlayerState => {
      const m = this.playerMeta[id];
      return {
        id,
        x: b.x,
        y: b.y,
        vx: b.vx,
        vy: b.vy,
        radius: this.config.playerRadius,
        strikeRadius: this.config.strikeRadius,
        ballInStrikeZone: m.ballInStrikeZone,
        smashCooldown: m.smashCooldown,
        dashCooldown: m.dashCooldown,
        dashActiveTime: m.dashActiveTime,
        waveCooldown: m.waveCooldown,
        waveCooldownMax: this.config.waveCooldown,
        hitFlash: m.hitFlash,
      };
    };

    return {
      tick: this.tick,
      time: this.time,
      status: this.status,
      serveCountdown: this.serveCountdown,
      serveDirection: { ...this.serveDirection },
      players: [makePlayer(0, b0), makePlayer(1, b1)],
      ball: {
        ...this.ballState,
        trajectoryPreview: this.ballState.trajectoryPreview.map((pt) => ({ ...pt })),
      },
      waves: this.field.getWaves(),
      wells: this.field.getWells(),
      score: [this.score[0], this.score[1]],
      targetScore: this.targetScore,
      winner: this.winner,
      maxRallySpeed: this.maxRallySpeed,
      aiDifficulty: this.aiDifficulty,
      stats: {
        maxBallSpeed: this.maxRallySpeed,
        longestRally: this.longestRally,
        perfects: [this.perfects[0], this.perfects[1]],
        smashes: [this.smashes[0], this.smashes[1]],
        wavesUsed: [this.wavesUsed[0], this.wavesUsed[1]],
        clashes: this.clashes,
      },
    };
  }

  // Deterministic test helpers
  debugSetPlayers(p0: Vec2, p1: Vec2): void {
    this.world.setPlayerPosition(0, p0.x, p0.y);
    this.world.setPlayerPosition(1, p1.x, p1.y);
  }

  debugSetBall(x: number, y: number, vx: number, vy: number, speedMultiplier = 1): void {
    this.status = 'playing';
    this.attractServing = false;
    this.serveCountdown = 0;
    this.world.spawnBall(x, y, vx, vy, this.config.ballRadius);
    this.ballState = {
      active: true,
      x,
      y,
      vx,
      vy,
      radius: this.config.ballRadius,
      speedMultiplier,
      overdrive: speedMultiplier >= 2,
      lastHitBy: null,
      rallyCount: 0,
      trajectoryPreview: this.field.predictTrajectory(x, y, vx, vy, 14, 0.025),
    };
    this.ballHitCooldown = [0, 0];
    this.updateStrikeZones(false);
  }

  debugSetScore(s0: number, s1: number): void {
    this.score = [s0, s1];
  }

  debugGetField(): GravityField {
    return this.field;
  }

  dispose(): void {
    this.world.dispose();
  }
}
