import {
  ARENA_CONFIG,
  type ArenaConfig,
  type ChasmState,
  type EnemyKind,
  type EnemyState,
  type GameEvent,
  type GameMode,
  type GameSnapshot,
  type OrbState,
  type PlayerId,
  type PlayerInput,
  type PlayerState,
  type Vec2,
} from '../types';
import { RapierWorld } from '../physics/RapierWorld';
import {
  clamp,
  computeWhipLaunchVelocity,
  normalize2,
  segmentCircleIntersection,
} from '../physics/tetherMath';

export interface SimulationOptions {
  mode: GameMode;
  status?: GameSnapshot['status'];
  versusTarget?: number;
  config?: ArenaConfig;
}

export interface DebugEnemySpec {
  kind: EnemyKind;
  x: number;
  y: number;
  hp: number;
  shieldHp: number;
}

const DASH_COOLDOWN = 0.72;
const DASH_ACTIVE_DURATION = 0.22;
const SNAP_COOLDOWN = 0.65;
const SLINGSHOT_BOOST_DURATION = 0.65;
const PLAYER_INVULN_DURATION = 1.05;
const CHASM_FALL_LIMIT = 0.9;
const MAX_TEAM_HP = 5;
const BASE_ORB_SPEED = 13.5;
const MAX_ORB_MULTIPLIER = 4.2;

export class GameSimulation {
  readonly config: ArenaConfig;
  private readonly world: RapierWorld;

  private mode: GameMode;
  private status: GameSnapshot['status'];
  private winner: PlayerId | null = null;
  private tick = 0;
  private time = 0;

  private playerMeta: [
    {
      dashCooldown: number;
      dashActiveTime: number;
      snapCooldown: number;
      slingshotBoostTime: number;
      invulnTime: number;
      overChasm: boolean;
      fallingTime: number;
      prevDash: boolean;
      prevSnap: boolean;
      lastMoveDir: Vec2;
    },
    {
      dashCooldown: number;
      dashActiveTime: number;
      snapCooldown: number;
      slingshotBoostTime: number;
      invulnTime: number;
      overChasm: boolean;
      fallingTime: number;
      prevDash: boolean;
      prevSnap: boolean;
      lastMoveDir: Vec2;
    },
  ];

  private tetherSnapFlash = 0;
  private enemies: EnemyState[] = [];
  private chasms: ChasmState[] = [];
  private nextEntityId = 1;

  // Co-op progression
  private wave = 1;
  private waveClearDelay = 0;
  private score = 0;
  private combo = 0;
  private comboTimer = 0;
  private teamHp = MAX_TEAM_HP;
  private bossShockwaveTimer = 3.2;

  // Versus 1v1 kinetic pinball
  private orbState: OrbState = {
    active: false,
    x: 0,
    y: 0,
    vx: 0,
    vy: 0,
    radius: 0.62,
    speedMultiplier: 1,
    lastTouchBy: null,
    overdrive: false,
    bounces: 0,
  };
  private orbHitCooldown = 0;
  private orbWhipCooldown = 0;
  private orbServeDelay = 0;
  private nextServeDir = 1;
  private versusScore: [number, number] = [0, 0];
  private versusTarget: number;

  private events: GameEvent[] = [];

  private constructor(world: RapierWorld, options: SimulationOptions) {
    this.world = world;
    this.config = world.config;
    this.mode = options.mode;
    this.status = options.status ?? 'playing';
    this.versusTarget = options.versusTarget ?? 5;
    this.playerMeta = [this.createPlayerMeta(1, 0), this.createPlayerMeta(-1, 0)];
    this.setupModeState();
  }

  static async create(options: SimulationOptions): Promise<GameSimulation> {
    const world = await RapierWorld.create(options.config ?? ARENA_CONFIG);
    return new GameSimulation(world, options);
  }

  private createPlayerMeta(dirX: number, dirY: number) {
    return {
      dashCooldown: 0,
      dashActiveTime: 0,
      snapCooldown: 0,
      slingshotBoostTime: 0,
      invulnTime: 0.85,
      overChasm: false,
      fallingTime: 0,
      prevDash: false,
      prevSnap: false,
      lastMoveDir: { x: dirX, y: dirY },
    };
  }

  reset(options: Partial<SimulationOptions> = {}): void {
    this.mode = options.mode ?? this.mode;
    this.status = options.status ?? 'playing';
    this.versusTarget = options.versusTarget ?? this.versusTarget;
    this.winner = null;
    this.tick = 0;
    this.time = 0;
    this.tetherSnapFlash = 0;
    this.enemies = [];
    this.chasms = [];
    this.wave = 1;
    this.waveClearDelay = 0;
    this.score = 0;
    this.combo = 0;
    this.comboTimer = 0;
    this.teamHp = MAX_TEAM_HP;
    this.bossShockwaveTimer = 3.2;
    this.versusScore = [0, 0];
    this.orbHitCooldown = 0;
    this.orbWhipCooldown = 0;
    this.orbServeDelay = 0;
    this.nextServeDir = 1;
    this.events = [];
    this.playerMeta = [this.createPlayerMeta(1, 0), this.createPlayerMeta(-1, 0)];
    this.setupModeState();
  }

  setPaused(paused: boolean): void {
    if (this.status === 'playing' && paused) {
      this.status = 'paused';
    } else if (this.status === 'paused' && !paused) {
      this.status = 'playing';
    }
  }

  private setupModeState(): void {
    if (this.mode === 'coop') {
      this.world.removeOrb();
      this.orbState.active = false;
      this.world.setPlayerPosition(0, -4.5, 0);
      this.world.setPlayerPosition(1, 4.5, 0);
      if (this.status === 'playing') {
        this.spawnCoopWave(1);
      }
    } else {
      this.enemies = [];
      this.chasms = [];
      this.world.setPlayerPosition(0, -9.5, 0);
      this.world.setPlayerPosition(1, 9.5, 0);
      this.serveOrb();
    }
  }

  private serveOrb(): void {
    const dirX = this.nextServeDir;
    this.nextServeDir = -this.nextServeDir;
    const angle = ((this.tick % 7) - 3) * 0.14;
    const vx = Math.cos(angle) * BASE_ORB_SPEED * dirX;
    const vy = Math.sin(angle) * BASE_ORB_SPEED;
    this.world.spawnOrb(0, 0, vx, vy, 0.62);
    this.orbState = {
      active: true,
      x: 0,
      y: 0,
      vx,
      vy,
      radius: 0.62,
      speedMultiplier: 1,
      lastTouchBy: null,
      overdrive: false,
      bounces: 0,
    };
    this.orbHitCooldown = 0;
    this.orbWhipCooldown = 0;
    this.emit({ type: 'shockwave', x: 0, y: 0, strength: 0.7, color: 'lime' });
  }

  private spawnCoopWave(waveNum: number): void {
    this.wave = waveNum;
    this.enemies = [];
    this.chasms = [];

    const hw = this.config.halfWidth - 1.5;
    const hh = this.config.halfHeight - 1.5;

    if (waveNum === 1) {
      this.chasms.push({ id: this.nextEntityId++, x: 0, y: -4.2, radius: 1.75 });
      const pts: Vec2[] = [
        { x: -hw, y: hh },
        { x: hw, y: hh },
        { x: 0, y: hh },
        { x: -hw, y: -hh },
        { x: hw, y: -hh },
      ];
      for (const p of pts) {
        this.addEnemy('chaser', p.x, p.y, 1, 0);
      }
    } else if (waveNum === 2) {
      this.chasms.push(
        { id: this.nextEntityId++, x: -5.2, y: 0, radius: 1.85 },
        { id: this.nextEntityId++, x: 5.2, y: 0, radius: 1.85 },
      );
      this.addEnemy('shielded', 0, hh, 2, 1);
      this.addEnemy('shielded', 0, -hh, 2, 1);
      this.addEnemy('chaser', -hw, hh, 1, 0);
      this.addEnemy('chaser', hw, hh, 1, 0);
      this.addEnemy('chaser', -hw, -hh, 1, 0);
      this.addEnemy('chaser', hw, -hh, 1, 0);
    } else if (waveNum === 3) {
      this.chasms.push(
        { id: this.nextEntityId++, x: 0, y: 3.4, radius: 1.9 },
        { id: this.nextEntityId++, x: 0, y: -3.4, radius: 1.9 },
      );
      this.addEnemy('splitter', -hw, 0, 1, 0);
      this.addEnemy('splitter', hw, 0, 1, 0);
      this.addEnemy('shielded', -hw + 2, hh, 2, 1);
      this.addEnemy('shielded', hw - 2, -hh, 2, 1);
      this.addEnemy('chaser', -hw, -hh, 1, 0);
      this.addEnemy('chaser', hw, hh, 1, 0);
    } else {
      // Wave 4+: PRISM WARDEN BOSS
      this.chasms.push(
        { id: this.nextEntityId++, x: -7.5, y: 4.5, radius: 1.8 },
        { id: this.nextEntityId++, x: 7.5, y: -4.5, radius: 1.8 },
      );
      this.addEnemy('boss', 0, 4.2, 12, 2);
      this.addEnemy('chaser', -hw, -hh, 1, 0);
      this.addEnemy('chaser', hw, -hh, 1, 0);
      this.bossShockwaveTimer = 2.6;
      this.emit({ type: 'callout', key: 'bossPhase', x: 0, y: 4.2, color: 'fuchsia' });
      this.emit({ type: 'shockwave', x: 0, y: 4.2, strength: 1.8, color: 'fuchsia' });
      this.emit({ type: 'sfx', sound: 'bossWave', intensity: 1 });
    }
  }

  private addEnemy(
    kind: EnemyKind,
    x: number,
    y: number,
    hp: number,
    shieldHp: number,
  ): EnemyState {
    const radius =
      kind === 'boss' ? 1.85 : kind === 'shielded' ? 1.05 : kind === 'splitter' ? 0.92 : 0.72;
    const enemy: EnemyState = {
      id: this.nextEntityId++,
      kind,
      x,
      y,
      vx: 0,
      vy: 0,
      radius,
      hp,
      maxHp: hp,
      shieldHp,
      maxShieldHp: shieldHp,
      phase: 1,
      hitFlash: 0,
      angle: 0,
    };
    this.enemies.push(enemy);
    return enemy;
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
    if (this.status === 'paused' || this.status === 'victory' || this.status === 'gameover') {
      return;
    }

    this.tick++;
    this.time += dt;

    if (this.status === 'attract') {
      this.stepAttractMode(dt);
      return;
    }

    // Decay timers
    this.tetherSnapFlash = Math.max(0, this.tetherSnapFlash - dt * 3.8);
    if (this.comboTimer > 0) {
      this.comboTimer -= dt;
      if (this.comboTimer <= 0) {
        this.combo = 0;
      }
    }
    this.orbHitCooldown = Math.max(0, this.orbHitCooldown - dt);
    this.orbWhipCooldown = Math.max(0, this.orbWhipCooldown - dt);

    // Process player abilities (dash & snap/slingshot)
    for (let i = 0; i < 2; i++) {
      const id = i as PlayerId;
      const meta = this.playerMeta[id];
      const inp = inputs[id];

      meta.dashCooldown = Math.max(0, meta.dashCooldown - dt);
      meta.dashActiveTime = Math.max(0, meta.dashActiveTime - dt);
      meta.snapCooldown = Math.max(0, meta.snapCooldown - dt);
      meta.slingshotBoostTime = Math.max(0, meta.slingshotBoostTime - dt);
      meta.invulnTime = Math.max(0, meta.invulnTime - dt);

      if (Math.hypot(inp.moveX, inp.moveY) > 0.15) {
        meta.lastMoveDir = normalize2(inp.moveX, inp.moveY);
      }

      const dashJustPressed = inp.dash && !meta.prevDash;
      const snapJustPressed = inp.snap && !meta.prevSnap;
      meta.prevDash = inp.dash;
      meta.prevSnap = inp.snap;

      if (dashJustPressed && meta.dashCooldown <= 0) {
        const dir =
          Math.hypot(inp.moveX, inp.moveY) > 0.15
            ? normalize2(inp.moveX, inp.moveY)
            : meta.lastMoveDir;
        this.world.applyDashImpulse(id, dir.x, dir.y, 40);
        meta.dashCooldown = DASH_COOLDOWN;
        meta.dashActiveTime = DASH_ACTIVE_DURATION;
        const pos = this.world.getPlayerBodyState(id);
        this.emit({
          type: 'burst',
          x: pos.x,
          y: pos.y,
          count: 18,
          color: id === 0 ? 'cyan' : 'fuchsia',
          speed: 14,
        });
        this.emit({ type: 'sfx', sound: 'dash', intensity: 0.7 });
      }

      if (snapJustPressed && meta.snapCooldown <= 0) {
        this.handleSnapTrigger(id);
      }
    }

    // Step Rapier2D physics
    this.world.step(dt, inputs, true);

    if (this.mode === 'coop') {
      this.stepCoopGameplay(dt);
    } else {
      this.stepVersusGameplay(dt);
    }
  }

  private stepAttractMode(dt: number): void {
    // Choreographed dual-orbit showcase behind the lobby menu
    const t = this.time;
    const target0 = { x: Math.cos(t * 0.9) * 7.2, y: Math.sin(t * 1.35) * 4.4 };
    const target1 = { x: Math.cos(t * 0.9 + Math.PI) * 7.2, y: Math.sin(t * 1.15 + 1.2) * 4.8 };
    const p0 = this.world.getPlayerBodyState(0);
    const p1 = this.world.getPlayerBodyState(1);

    const inp0: PlayerInput = {
      moveX: clamp((target0.x - p0.x) * 0.4, -1, 1),
      moveY: clamp((target0.y - p0.y) * 0.4, -1, 1),
      dash: false,
      snap: false,
    };
    const inp1: PlayerInput = {
      moveX: clamp((target1.x - p1.x) * 0.4, -1, 1),
      moveY: clamp((target1.y - p1.y) * 0.4, -1, 1),
      dash: false,
      snap: false,
    };
    this.world.step(dt, [inp0, inp1], true);
  }

  private handleSnapTrigger(actorId: PlayerId): void {
    const meta = this.playerMeta[actorId];
    const partnerId: PlayerId = actorId === 0 ? 1 : 0;
    const partnerMeta = this.playerMeta[partnerId];
    meta.snapCooldown = SNAP_COOLDOWN;

    // First check Versus Tether Loop Whip if orb is near the tether
    if (this.mode === 'versus' && this.orbState.active) {
      const [p0, p1] = this.world.getPlayerPositions();
      const orbBody = this.world.getOrbBodyState();
      if (orbBody) {
        const hit = segmentCircleIntersection(
          p0,
          p1,
          { x: orbBody.x, y: orbBody.y },
          orbBody.radius + 1.65,
        );
        if (hit.intersects) {
          this.whipOrbWithTether(actorId, p0, p1, orbBody, true);
          this.tetherSnapFlash = 1;
          return;
        }
      }
    }

    // Slingshot partner when tether is stretched
    const slingshotFired = this.world.applySlingshotSnap(actorId);
    if (slingshotFired) {
      partnerMeta.slingshotBoostTime = SLINGSHOT_BOOST_DURATION;
      const wasOverChasm = partnerMeta.overChasm;
      partnerMeta.fallingTime = 0;
      this.tetherSnapFlash = 1;

      const partnerPos = this.world.getPlayerBodyState(partnerId);
      const anchorPos = this.world.getPlayerBodyState(actorId);
      const midX = (partnerPos.x + anchorPos.x) * 0.5;
      const midY = (partnerPos.y + anchorPos.y) * 0.5;

      this.emit({ type: 'hitstop', durationMs: 36, aberration: 0.55, shake: 0.35 });
      this.emit({
        type: 'callout',
        key: wasOverChasm ? 'rescue' : 'slingshot',
        x: midX,
        y: midY,
        color: 'lime',
      });
      this.emit({ type: 'shockwave', x: partnerPos.x, y: partnerPos.y, strength: 1.15, color: 'lime' });
      this.emit({
        type: 'burst',
        x: partnerPos.x,
        y: partnerPos.y,
        count: 32,
        color: 'lime',
        speed: 19,
      });
      this.emit({ type: 'sfx', sound: 'slingshot', intensity: 1 });
    } else {
      // Quick tension pulse even at low stretch
      this.tetherSnapFlash = 0.45;
      this.emit({ type: 'sfx', sound: 'snap', intensity: 0.45 });
    }
  }

  private stepCoopGameplay(dt: number): void {
    const [p0, p1] = this.world.getPlayerPositions();
    const tension = this.world.getTetherTension();
    const slicingActive = tension >= this.config.tetherSliceTension || this.tetherSnapFlash > 0.35;

    // 1. Chasm hazard & partner rescue check
    for (let i = 0; i < 2; i++) {
      const id = i as PlayerId;
      const pos = id === 0 ? p0 : p1;
      const meta = this.playerMeta[id];
      const airborne = meta.dashActiveTime > 0 || meta.slingshotBoostTime > 0;

      let insideChasm = false;
      for (const chasm of this.chasms) {
        if (Math.hypot(pos.x - chasm.x, pos.y - chasm.y) < chasm.radius - 0.15) {
          insideChasm = true;
          break;
        }
      }

      meta.overChasm = insideChasm && !airborne;
      if (meta.overChasm) {
        meta.fallingTime += dt;
        if (meta.fallingTime >= CHASM_FALL_LIMIT) {
          meta.fallingTime = 0;
          const partnerPos = id === 0 ? p1 : p0;
          this.world.setPlayerPosition(id, partnerPos.x * 0.85, partnerPos.y * 0.85);
          this.damageTeam(1, pos.x, pos.y);
        }
      } else {
        meta.fallingTime = Math.max(0, meta.fallingTime - dt * 3);
      }
    }

    // 2. Enemy AI, collisions, slingshot shield-shatter, and taut tether slicing
    const spawnedMinions: EnemyState[] = [];
    const surviving: EnemyState[] = [];

    for (const enemy of this.enemies) {
      enemy.hitFlash = Math.max(0, enemy.hitFlash - dt * 5);
      enemy.angle += dt * (enemy.kind === 'boss' ? 1.4 : 2.6);

      // Steer enemy toward nearest player
      const d0 = Math.hypot(p0.x - enemy.x, p0.y - enemy.y);
      const d1 = Math.hypot(p1.x - enemy.x, p1.y - enemy.y);
      const target = d0 <= d1 ? p0 : p1;
      const toTarget = normalize2(target.x - enemy.x, target.y - enemy.y);

      const moveSpeed =
        enemy.kind === 'boss'
          ? enemy.phase >= 2
            ? 4.8
            : 3.4
          : enemy.kind === 'shielded'
            ? 3.8
            : enemy.kind === 'splitter'
              ? 4.6
              : 5.4;

      enemy.vx += (toTarget.x * moveSpeed - enemy.vx) * Math.min(1, dt * 4.5);
      enemy.vy += (toTarget.y * moveSpeed - enemy.vy) * Math.min(1, dt * 4.5);
      enemy.x = clamp(
        enemy.x + enemy.vx * dt,
        -this.config.halfWidth + enemy.radius,
        this.config.halfWidth - enemy.radius,
      );
      enemy.y = clamp(
        enemy.y + enemy.vy * dt,
        -this.config.halfHeight + enemy.radius,
        this.config.halfHeight - enemy.radius,
      );

      // Boss periodic gravity shockwave attack
      if (enemy.kind === 'boss') {
        this.bossShockwaveTimer -= dt;
        if (this.bossShockwaveTimer <= 0) {
          this.bossShockwaveTimer = enemy.phase >= 2 ? 2.8 : 3.8;
          this.emit({ type: 'shockwave', x: enemy.x, y: enemy.y, strength: 1.9, color: 'fuchsia' });
          this.emit({ type: 'sfx', sound: 'bossWave', intensity: 0.9 });
          // Radial knockback to both players
          for (let pid = 0; pid < 2; pid++) {
            const pPos = pid === 0 ? p0 : p1;
            const push = normalize2(pPos.x - enemy.x, pPos.y - enemy.y);
            this.world.applyDashImpulse(pid as PlayerId, push.x, push.y, 20);
          }
        }
      }

      let defeated = false;

      // Check player collisions (slingshot shatter vs damage)
      for (let pid = 0; pid < 2; pid++) {
        const id = pid as PlayerId;
        const pPos = id === 0 ? p0 : p1;
        const pMeta = this.playerMeta[id];
        const dist = Math.hypot(pPos.x - enemy.x, pPos.y - enemy.y);

        if (dist < this.config.playerRadius + enemy.radius) {
          if (pMeta.slingshotBoostTime > 0) {
            // Slingshot projectile shatters shields & slams enemies!
            if (enemy.shieldHp > 0) {
              enemy.shieldHp = 0;
              enemy.hitFlash = 1;
              this.score += 250;
              this.emit({ type: 'hitstop', durationMs: 45, aberration: 0.85, shake: 0.65 });
              this.emit({ type: 'callout', key: 'shatter', x: enemy.x, y: enemy.y, color: 'fuchsia' });
              this.emit({ type: 'shockwave', x: enemy.x, y: enemy.y, strength: 1.6, color: 'fuchsia' });
              this.emit({
                type: 'burst',
                x: enemy.x,
                y: enemy.y,
                count: 42,
                color: 'fuchsia',
                speed: 22,
              });
              this.emit({ type: 'sfx', sound: 'shieldBreak', intensity: 1 });
            } else {
              enemy.hp -= 2;
              enemy.hitFlash = 1;
              this.emit({ type: 'hitstop', durationMs: 40, aberration: 0.65, shake: 0.5 });
              this.emit({ type: 'burst', x: enemy.x, y: enemy.y, count: 28, color: 'lime', speed: 18 });
              this.emit({ type: 'sfx', sound: 'slice', intensity: 0.9 });
            }
            // Bounce enemy away so single impact doesn't multi-hit every tick
            const knock = normalize2(enemy.x - pPos.x, enemy.y - pPos.y);
            enemy.vx = knock.x * 16;
            enemy.vy = knock.y * 16;
            pMeta.invulnTime = Math.max(pMeta.invulnTime, 0.35);
          } else if (pMeta.invulnTime <= 0 && pMeta.dashActiveTime <= 0) {
            pMeta.invulnTime = PLAYER_INVULN_DURATION;
            const push = normalize2(pPos.x - enemy.x, pPos.y - enemy.y);
            this.world.applyDashImpulse(id, push.x, push.y, 26);
            this.damageTeam(1, pPos.x, pPos.y);
          }
        }
      }

      // Check taut Chroma Tether slice!
      if (!defeated && slicingActive && enemy.hitFlash <= 0.15) {
        const hit = segmentCircleIntersection(p0, p1, { x: enemy.x, y: enemy.y }, enemy.radius + 0.25);
        if (hit.intersects) {
          if (enemy.shieldHp > 0) {
            // Deflect off unbroken shield with spark hint
            enemy.hitFlash = 0.45;
            this.emit({
              type: 'burst',
              x: hit.closest.x,
              y: hit.closest.y,
              count: 14,
              color: 'fuchsia',
              speed: 12,
            });
            this.emit({ type: 'sfx', sound: 'snap', intensity: 0.5 });
          } else {
            const dmg = this.tetherSnapFlash > 0.35 ? 2 : 1;
            enemy.hp -= dmg;
            enemy.hitFlash = 1;
            this.combo++;
            this.comboTimer = 3.2;
            this.score += (enemy.kind === 'boss' ? 400 : 150) * Math.min(8, this.combo);

            // Boss phase shift at half HP
            if (enemy.kind === 'boss' && enemy.phase === 1 && enemy.hp > 0 && enemy.hp <= enemy.maxHp / 2) {
              enemy.phase = 2;
              enemy.shieldHp = 1;
              this.emit({ type: 'callout', key: 'bossPhase', x: enemy.x, y: enemy.y, color: 'fuchsia' });
              this.emit({ type: 'shockwave', x: enemy.x, y: enemy.y, strength: 2.0, color: 'fuchsia' });
            }

            this.emit({ type: 'hitstop', durationMs: 40, aberration: 0.75, shake: 0.48 });
            this.emit({
              type: 'callout',
              key: this.combo >= 4 ? 'overdrive' : 'sliced',
              x: enemy.x,
              y: enemy.y,
              color: 'lime',
            });
            this.emit({ type: 'shockwave', x: enemy.x, y: enemy.y, strength: 1.25, color: 'cyan' });
            this.emit({
              type: 'burst',
              x: enemy.x,
              y: enemy.y,
              count: 36,
              color: 'lime',
              speed: 20,
            });
            this.emit({
              type: 'sfx',
              sound: 'slice',
              intensity: 1,
              pitchStep: Math.min(12, this.combo),
            });
          }
        }
      }

      if (enemy.hp <= 0) {
        defeated = true;
        if (enemy.kind === 'splitter') {
          // Splits into 2 agile chasers
          spawnedMinions.push(
            {
              id: this.nextEntityId++,
              kind: 'chaser',
              x: clamp(enemy.x - 1.2, -this.config.halfWidth + 1, this.config.halfWidth - 1),
              y: enemy.y,
              vx: -7,
              vy: 4,
              radius: 0.62,
              hp: 1,
              maxHp: 1,
              shieldHp: 0,
              maxShieldHp: 0,
              phase: 1,
              hitFlash: 0.6,
              angle: 0,
            },
            {
              id: this.nextEntityId++,
              kind: 'chaser',
              x: clamp(enemy.x + 1.2, -this.config.halfWidth + 1, this.config.halfWidth - 1),
              y: enemy.y,
              vx: 7,
              vy: -4,
              radius: 0.62,
              hp: 1,
              maxHp: 1,
              shieldHp: 0,
              maxShieldHp: 0,
              phase: 1,
              hitFlash: 0.6,
              angle: 0,
            },
          );
        }
        if (enemy.kind === 'boss') {
          this.status = 'victory';
          this.score += 2500;
          this.emit({ type: 'hitstop', durationMs: 70, aberration: 1.0, shake: 1.0 });
          this.emit({ type: 'callout', key: 'ko', x: enemy.x, y: enemy.y, color: 'lime' });
          this.emit({ type: 'shockwave', x: enemy.x, y: enemy.y, strength: 2.5, color: 'lime' });
          this.emit({ type: 'burst', x: enemy.x, y: enemy.y, count: 90, color: 'lime', speed: 28 });
          this.emit({ type: 'sfx', sound: 'victory', intensity: 1 });
        }
      }

      if (!defeated) {
        surviving.push(enemy);
      }
    }

    this.enemies = [...surviving, ...spawnedMinions];

    // Advance wave when all enemies cleared
    if (this.status === 'playing' && this.enemies.length === 0) {
      if (this.wave >= 4) {
        this.status = 'victory';
        this.emit({ type: 'sfx', sound: 'victory', intensity: 1 });
      } else {
        this.waveClearDelay += dt;
        if (this.waveClearDelay >= 1.25) {
          this.waveClearDelay = 0;
          this.teamHp = Math.min(MAX_TEAM_HP, this.teamHp + 1);
          this.spawnCoopWave(this.wave + 1);
        }
      }
    }
  }

  private damageTeam(amount: number, x: number, y: number): void {
    this.teamHp = Math.max(0, this.teamHp - amount);
    this.combo = 0;
    this.emit({ type: 'hitstop', durationMs: 42, aberration: 0.9, shake: 0.7 });
    this.emit({ type: 'shockwave', x, y, strength: 1.4, color: 'fuchsia' });
    this.emit({ type: 'burst', x, y, count: 30, color: 'fuchsia', speed: 18 });
    this.emit({ type: 'sfx', sound: 'damage', intensity: 1 });

    if (this.teamHp <= 0) {
      this.status = 'gameover';
      this.emit({ type: 'callout', key: 'ko', x, y, color: 'fuchsia' });
    }
  }

  private stepVersusGameplay(dt: number): void {
    if (!this.orbState.active) {
      this.orbServeDelay -= dt;
      if (this.orbServeDelay <= 0) {
        this.serveOrb();
      }
      return;
    }

    const orbBody = this.world.getOrbBodyState();
    if (!orbBody) return;

    this.orbState.x = orbBody.x;
    this.orbState.y = orbBody.y;
    this.orbState.vx = orbBody.vx;
    this.orbState.vy = orbBody.vy;

    // Maintain minimum kinetic speed so the pinball never stalls
    const currentSpeed = Math.hypot(orbBody.vx, orbBody.vy);
    const targetMinSpeed = BASE_ORB_SPEED * this.orbState.speedMultiplier;
    if (currentSpeed > 0.1 && currentSpeed < targetMinSpeed * 0.92) {
      const scale = targetMinSpeed / currentSpeed;
      this.world.setOrbVelocity(orbBody.vx * scale, orbBody.vy * scale);
      this.orbState.vx = orbBody.vx * scale;
      this.orbState.vy = orbBody.vy * scale;
    }

    const [p0, p1] = this.world.getPlayerPositions();

    // 1. Player dash/body deflection on the unstable orb
    if (this.orbHitCooldown <= 0) {
      for (let pid = 0; pid < 2; pid++) {
        const id = pid as PlayerId;
        const pPos = id === 0 ? p0 : p1;
        const pMeta = this.playerMeta[id];
        const dist = Math.hypot(orbBody.x - pPos.x, orbBody.y - pPos.y);
        const strikeRange =
          this.config.playerRadius + orbBody.radius + (pMeta.dashActiveTime > 0 ? 0.55 : 0.15);

        if (dist <= strikeRange) {
          const isPowerDash = pMeta.dashActiveTime > 0 || pMeta.slingshotBoostTime > 0;
          const multGain = isPowerDash ? 0.34 : 0.14;
          this.orbState.speedMultiplier = clamp(
            this.orbState.speedMultiplier + multGain,
            1,
            MAX_ORB_MULTIPLIER,
          );
          this.orbState.lastTouchBy = id;
          this.orbState.bounces++;
          this.orbState.overdrive = this.orbState.speedMultiplier >= 2.0;
          this.orbHitCooldown = 0.12;

          // Aim away from striker toward opponent's goal with vertical angle bias
          const pushDir = normalize2(
            orbBody.x - pPos.x + (id === 0 ? 0.45 : -0.45),
            orbBody.y - pPos.y,
          );
          const launchSpeed = BASE_ORB_SPEED * this.orbState.speedMultiplier;
          this.world.setOrbVelocity(pushDir.x * launchSpeed, pushDir.y * launchSpeed);
          this.orbState.vx = pushDir.x * launchSpeed;
          this.orbState.vy = pushDir.y * launchSpeed;

          const color = id === 0 ? 'cyan' : 'fuchsia';
          this.emit({
            type: 'hitstop',
            durationMs: isPowerDash ? 42 : 22,
            aberration: isPowerDash ? 0.7 : 0.3,
            shake: isPowerDash ? 0.5 : 0.25,
          });
          if (this.orbState.overdrive && isPowerDash) {
            this.emit({ type: 'callout', key: 'overdrive', x: orbBody.x, y: orbBody.y, color: 'lime' });
          } else if (isPowerDash) {
            this.emit({ type: 'callout', key: 'snap', x: orbBody.x, y: orbBody.y, color });
          }
          this.emit({ type: 'shockwave', x: orbBody.x, y: orbBody.y, strength: isPowerDash ? 1.3 : 0.7, color });
          this.emit({ type: 'burst', x: orbBody.x, y: orbBody.y, count: isPowerDash ? 34 : 18, color, speed: 20 });
          this.emit({
            type: 'sfx',
            sound: 'orbHit',
            intensity: Math.min(1, 0.5 + this.orbState.speedMultiplier * 0.2),
            pitchStep: Math.min(16, this.orbState.bounces),
          });
          break;
        }
      }
    }

    // 2. Passive Tether Loop Whip when orb hits a taut tether!
    const tension = this.world.getTetherTension();
    if (this.orbWhipCooldown <= 0 && tension >= 0.45) {
      const hit = segmentCircleIntersection(
        p0,
        p1,
        { x: orbBody.x, y: orbBody.y },
        orbBody.radius + 0.32,
      );
      if (hit.intersects) {
        const actorId: PlayerId = this.orbState.lastTouchBy === 0 ? 1 : 0;
        this.whipOrbWithTether(actorId, p0, p1, orbBody, false);
      }
    }

    // 3. Goal breach detection on left (P1 Cyan defends) & right (P2 Fuchsia defends)
    const goalThreshold = this.config.halfWidth - orbBody.radius - 0.12;
    if (orbBody.x <= -goalThreshold) {
      this.scoreVersusGoal(1, orbBody.x, orbBody.y);
    } else if (orbBody.x >= goalThreshold) {
      this.scoreVersusGoal(0, orbBody.x, orbBody.y);
    }
  }

  private whipOrbWithTether(
    actorId: PlayerId,
    p0: Vec2,
    p1: Vec2,
    orbBody: { x: number; y: number; vx: number; vy: number; radius: number },
    isActiveSnap: boolean,
  ): void {
    const gain = isActiveSnap ? 0.55 : 0.28;
    this.orbState.speedMultiplier = clamp(
      this.orbState.speedMultiplier + gain,
      1,
      MAX_ORB_MULTIPLIER,
    );
    this.orbState.lastTouchBy = actorId;
    this.orbState.bounces++;
    this.orbState.overdrive = this.orbState.speedMultiplier >= 2.0;
    this.orbWhipCooldown = 0.24;
    this.orbHitCooldown = 0.14;

    const launch = computeWhipLaunchVelocity(
      p0,
      p1,
      { x: orbBody.x, y: orbBody.y },
      { x: orbBody.vx, y: orbBody.vy },
      1.18 + gain * 0.5,
    );
    const desiredSpeed = Math.max(
      BASE_ORB_SPEED * this.orbState.speedMultiplier,
      Math.hypot(launch.x, launch.y),
    );
    const dir = normalize2(launch.x, launch.y);
    const vx = dir.x * desiredSpeed;
    const vy = dir.y * desiredSpeed;

    this.world.setOrbVelocity(vx, vy);
    this.orbState.vx = vx;
    this.orbState.vy = vy;

    this.emit({ type: 'hitstop', durationMs: isActiveSnap ? 48 : 35, aberration: 0.85, shake: 0.6 });
    this.emit({
      type: 'callout',
      key: this.orbState.overdrive ? 'overdrive' : 'whip',
      x: orbBody.x,
      y: orbBody.y,
      color: 'lime',
    });
    this.emit({ type: 'shockwave', x: orbBody.x, y: orbBody.y, strength: 1.5, color: 'lime' });
    this.emit({ type: 'burst', x: orbBody.x, y: orbBody.y, count: 44, color: 'lime', speed: 24 });
    this.emit({
      type: 'sfx',
      sound: 'orbHit',
      intensity: 1,
      pitchStep: Math.min(18, this.orbState.bounces + 3),
    });
  }

  private scoreVersusGoal(scorer: PlayerId, x: number, y: number): void {
    this.versusScore[scorer]++;
    this.world.removeOrb();
    this.orbState.active = false;
    this.orbServeDelay = 1.15;
    this.nextServeDir = scorer === 0 ? 1 : -1;

    const color = scorer === 0 ? 'cyan' : 'fuchsia';
    this.emit({ type: 'hitstop', durationMs: 60, aberration: 1.0, shake: 0.9 });
    this.emit({ type: 'callout', key: 'goal', x: clamp(x, -12, 12), y, color });
    this.emit({ type: 'shockwave', x, y, strength: 2.2, color });
    this.emit({ type: 'burst', x, y, count: 70, color, speed: 26 });
    this.emit({ type: 'sfx', sound: 'goal', intensity: 1 });

    if (this.versusScore[scorer] >= this.versusTarget) {
      this.winner = scorer;
      this.status = 'victory';
      this.emit({ type: 'sfx', sound: 'victory', intensity: 1 });
    }
  }

  getSnapshot(): GameSnapshot {
    const b0 = this.world.getPlayerBodyState(0);
    const b1 = this.world.getPlayerBodyState(1);
    const length = this.world.getTetherLength();
    const tension = this.world.getTetherTension();

    const makePlayer = (id: PlayerId, b: typeof b0): PlayerState => {
      const m = this.playerMeta[id];
      return {
        id,
        x: b.x,
        y: b.y,
        vx: b.vx,
        vy: b.vy,
        radius: this.config.playerRadius,
        dashCooldown: m.dashCooldown,
        dashActiveTime: m.dashActiveTime,
        snapCooldown: m.snapCooldown,
        slingshotBoostTime: m.slingshotBoostTime,
        invulnTime: m.invulnTime,
        overChasm: m.overChasm,
        fallingTime: m.fallingTime,
      };
    };

    return {
      tick: this.tick,
      time: this.time,
      mode: this.mode,
      status: this.status,
      winner: this.winner,
      players: [makePlayer(0, b0), makePlayer(1, b1)],
      tether: {
        length,
        tension,
        slicingActive: tension >= this.config.tetherSliceTension || this.tetherSnapFlash > 0.35,
        snapFlash: this.tetherSnapFlash,
        midpointX: (b0.x + b1.x) * 0.5,
        midpointY: (b0.y + b1.y) * 0.5,
      },
      enemies: this.enemies.map((e) => ({ ...e })),
      chasms: this.chasms.map((c) => ({ ...c })),
      orb: { ...this.orbState },
      wave: this.wave,
      score: this.score,
      combo: this.combo,
      teamHp: this.teamHp,
      maxTeamHp: MAX_TEAM_HP,
      versusScore: [this.versusScore[0], this.versusScore[1]],
      versusTarget: this.versusTarget,
    };
  }

  // Deterministic test helpers (clearly prefixed with debug*)
  debugSetPlayers(p0: Vec2, p1: Vec2): void {
    this.world.setPlayerPosition(0, p0.x, p0.y);
    this.world.setPlayerPosition(1, p1.x, p1.y);
  }

  debugClearEnemies(): void {
    this.enemies = [];
  }

  debugSpawnEnemy(spec: DebugEnemySpec): void {
    this.addEnemy(spec.kind, spec.x, spec.y, spec.hp, spec.shieldHp);
  }

  debugSetWave(wave: number): void {
    this.wave = wave;
  }

  debugSetOrb(x: number, y: number, vx: number, vy: number, speedMultiplier = 1): void {
    this.world.spawnOrb(x, y, vx, vy, 0.62);
    this.orbState = {
      active: true,
      x,
      y,
      vx,
      vy,
      radius: 0.62,
      speedMultiplier,
      lastTouchBy: null,
      overdrive: speedMultiplier >= 2,
      bounces: 0,
    };
  }

  dispose(): void {
    this.world.dispose();
  }
}
