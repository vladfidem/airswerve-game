import type { ComicCalloutKey } from '../i18n/messages';

export type PlayMode = 'local' | 'bot' | 'lan-host' | 'lan-client' | 'pad';
export type PlayerId = 0 | 1;
export type AiDifficulty = 'chill' | 'pro' | 'acid';
export type GameStatus = 'attract' | 'serve' | 'playing' | 'paused' | 'victory';
export type AccentColor = 'cyan' | 'fuchsia' | 'lime' | 'white';

export type SfxSound =
  | 'serve'
  | 'bounce'
  | 'smash'
  | 'perfect'
  | 'dash'
  | 'wave'
  | 'clash'
  | 'goal'
  | 'victory';

export interface Vec2 {
  x: number;
  y: number;
}

export interface PlayerInput {
  /** Normalized movement vector in [-1, 1] */
  moveX: number;
  moveY: number;
  /** Rising-edge or held SMASH (inside strike ring) / DIVE DASH (outside ring) */
  smash: boolean;
  /** Rising-edge or held Gravity WAVE trigger */
  wave: boolean;
}

export const ZERO_INPUT: Readonly<PlayerInput> = Object.freeze({
  moveX: 0,
  moveY: 0,
  smash: false,
  wave: false,
});

export interface ArenaConfig {
  readonly halfWidth: number;
  readonly halfHeight: number;
  readonly playerRadius: number;
  readonly ballRadius: number;
  readonly strikeRadius: number;
  readonly netClearance: number;
  readonly targetScore: number;
  readonly serveDuration: number;
  readonly waveCooldown: number;
  readonly dashCooldown: number;
  readonly smashCooldown: number;
  readonly fixedDt: number;
}

export const ARENA_CONFIG: ArenaConfig = Object.freeze({
  halfWidth: 16,
  halfHeight: 9.5,
  playerRadius: 0.72,
  ballRadius: 0.56,
  strikeRadius: 2.7,
  netClearance: 1.1,
  targetScore: 5,
  serveDuration: 0.85,
  waveCooldown: 1.35,
  dashCooldown: 0.55,
  smashCooldown: 0.2,
  fixedDt: 1 / 120,
});

export interface GravityWaveState {
  id: number;
  x: number;
  y: number;
  radius: number;
  maxRadius: number;
  strength: number;
  owner: PlayerId | 'neutral';
  age: number;
  duration: number;
  color: AccentColor;
}

export interface GravityWellState {
  id: number;
  x: number;
  y: number;
  radius: number;
  depth: number;
  owner: PlayerId | 'neutral';
  age: number;
  duration: number;
  color: 'cyan' | 'fuchsia' | 'lime';
}

export interface BallState {
  active: boolean;
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  speedMultiplier: number;
  overdrive: boolean;
  lastHitBy: PlayerId | null;
  rallyCount: number;
  trajectoryPreview: Vec2[];
}

export interface PlayerState {
  id: PlayerId;
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  strikeRadius: number;
  ballInStrikeZone: boolean;
  smashCooldown: number;
  dashCooldown: number;
  dashActiveTime: number;
  waveCooldown: number;
  waveCooldownMax: number;
  hitFlash: number;
}

export type GameEvent =
  | { type: 'hitstop'; durationMs: number; aberration: number; shake: number }
  | { type: 'callout'; key: ComicCalloutKey; x: number; y: number; color: 'cyan' | 'fuchsia' | 'lime' }
  | { type: 'burst'; x: number; y: number; count: number; color: AccentColor; speed: number }
  | { type: 'sfx'; sound: SfxSound; intensity: number; pitchStep?: number };

export interface MatchStats {
  maxBallSpeed: number;
  longestRally: number;
  perfects: [number, number];
  smashes: [number, number];
  wavesUsed: [number, number];
  clashes: number;
}

export interface GameSnapshot {
  tick: number;
  time: number;
  status: GameStatus;
  serveCountdown: number;
  serveDirection: Vec2;
  players: [PlayerState, PlayerState];
  ball: BallState;
  waves: GravityWaveState[];
  wells: GravityWellState[];
  score: [number, number];
  targetScore: number;
  winner: PlayerId | null;
  maxRallySpeed: number;
  aiDifficulty: AiDifficulty;
  stats: MatchStats;
}
