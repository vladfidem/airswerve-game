import type { ComicCalloutKey } from '../i18n/messages';

export type GameMode = 'coop' | 'versus';
export type PlayMode = 'local' | 'bot' | 'lan-host' | 'lan-client' | 'pad';
export type PlayerId = 0 | 1;

export interface Vec2 {
  x: number;
  y: number;
}

export interface PlayerInput {
  /** Normalized movement vector in [-1, 1] */
  moveX: number;
  moveY: number;
  /** Rising-edge or held dash trigger */
  dash: boolean;
  /** Rising-edge or held tether snap / slingshot release trigger */
  snap: boolean;
}

export const ZERO_INPUT: Readonly<PlayerInput> = Object.freeze({
  moveX: 0,
  moveY: 0,
  dash: false,
  snap: false,
});

export interface ArenaConfig {
  readonly halfWidth: number;
  readonly halfHeight: number;
  readonly playerRadius: number;
  readonly tetherRestLength: number;
  readonly tetherMaxLength: number;
  readonly tetherSliceTension: number;
  readonly fixedDt: number;
}

export const ARENA_CONFIG: ArenaConfig = Object.freeze({
  halfWidth: 16,
  halfHeight: 9.5,
  playerRadius: 0.72,
  tetherRestLength: 5.5,
  tetherMaxLength: 13.5,
  tetherSliceTension: 0.58,
  fixedDt: 1 / 120,
});

export interface PlayerState {
  id: PlayerId;
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  dashCooldown: number;
  dashActiveTime: number;
  snapCooldown: number;
  slingshotBoostTime: number;
  invulnTime: number;
  overChasm: boolean;
  fallingTime: number;
}

export type EnemyKind = 'chaser' | 'shielded' | 'splitter' | 'boss';

export interface EnemyState {
  id: number;
  kind: EnemyKind;
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  hp: number;
  maxHp: number;
  shieldHp: number;
  maxShieldHp: number;
  phase: number;
  hitFlash: number;
  angle: number;
}

export interface ChasmState {
  id: number;
  x: number;
  y: number;
  radius: number;
}

export interface OrbState {
  active: boolean;
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  speedMultiplier: number;
  lastTouchBy: PlayerId | null;
  overdrive: boolean;
  bounces: number;
}

export interface ShockwaveEvent {
  id: number;
  x: number;
  y: number;
  strength: number;
  color: 'cyan' | 'fuchsia' | 'lime' | 'white';
}

export type GameEvent =
  | { type: 'hitstop'; durationMs: number; aberration: number; shake: number }
  | { type: 'callout'; key: ComicCalloutKey; x: number; y: number; color: 'cyan' | 'fuchsia' | 'lime' }
  | { type: 'shockwave'; x: number; y: number; strength: number; color: 'cyan' | 'fuchsia' | 'lime' | 'white' }
  | { type: 'burst'; x: number; y: number; count: number; color: 'cyan' | 'fuchsia' | 'lime' | 'white'; speed: number }
  | { type: 'sfx'; sound: 'dash' | 'snap' | 'slice' | 'slingshot' | 'shieldBreak' | 'orbHit' | 'goal' | 'damage' | 'bossWave' | 'victory'; intensity: number; pitchStep?: number };

export interface TetherState {
  length: number;
  tension: number; // 0..1 normalized stretch above rest length
  slicingActive: boolean;
  snapFlash: number; // 0..1 visual flash
  midpointX: number;
  midpointY: number;
}

export interface GameSnapshot {
  tick: number;
  time: number;
  mode: GameMode;
  status: 'attract' | 'playing' | 'paused' | 'victory' | 'gameover';
  winner: PlayerId | null;
  players: [PlayerState, PlayerState];
  tether: TetherState;
  enemies: EnemyState[];
  chasms: ChasmState[];
  orb: OrbState;
  // Co-op metrics
  wave: number;
  score: number;
  combo: number;
  teamHp: number;
  maxTeamHp: number;
  // Versus metrics
  versusScore: [number, number];
  versusTarget: number;
}
