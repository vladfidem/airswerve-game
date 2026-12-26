import {
  ARENA_CONFIG,
  type AiDifficulty,
  type GameSnapshot,
  type PlayerId,
  type PlayerInput,
} from '../types';
import { clamp, normalize2 } from '../physics/GravityField';

interface DifficultyProfile {
  moveScale: number;
  previewIndex: number;
  trackingJitter: number;
  homeDepth: number;
  smashEngageDist: number;
  allowDashSave: boolean;
  allowWave: boolean;
  waveAggression: number;
}

const DIFFICULTY_PROFILES: Record<AiDifficulty, DifficultyProfile> = {
  chill: {
    moveScale: 0.65,
    previewIndex: 2,
    trackingJitter: 1.05,
    homeDepth: 11.4,
    smashEngageDist: 2.0,
    allowDashSave: false,
    allowWave: true,
    waveAggression: 0.18,
  },
  pro: {
    moveScale: 0.88,
    previewIndex: 6,
    trackingJitter: 0.28,
    homeDepth: 9.8,
    smashEngageDist: 2.55,
    allowDashSave: true,
    allowWave: true,
    waveAggression: 0.58,
  },
  acid: {
    moveScale: 1.0,
    previewIndex: 9,
    trackingJitter: 0.0,
    homeDepth: 8.2,
    smashEngageDist: 2.85,
    allowDashSave: true,
    allowWave: true,
    waveAggression: 0.92,
  },
};

/**
 * Autonomous AI Gravity Tennis rival supporting 3 difficulty levels ('chill' | 'pro' | 'acid').
 * Operates strictly through the standard PlayerInput interface.
 */
export class BotController {
  private readonly id: PlayerId;
  private difficulty: AiDifficulty;
  private prevSmash = false;
  private prevWave = false;

  constructor(id: PlayerId = 1, difficulty: AiDifficulty = 'pro') {
    this.id = id;
    this.difficulty = difficulty;
  }

  setDifficulty(difficulty: AiDifficulty): void {
    this.difficulty = difficulty;
  }

  getDifficulty(): AiDifficulty {
    return this.difficulty;
  }

  computeInput(snapshot: GameSnapshot): PlayerInput {
    const profile = DIFFICULTY_PROFILES[this.difficulty];
    const self = snapshot.players[this.id];
    const rival = snapshot.players[this.id === 0 ? 1 : 0];
    const ball = snapshot.ball;

    const sideSign = this.id === 0 ? -1 : 1;
    const homeX = sideSign * profile.homeDepth;

    // Position gently during serve countdown or inactive ball
    if (snapshot.status === 'serve' || !ball.active) {
      const serveBiasY = clamp(snapshot.serveDirection.y * 4.0, -4.5, 4.5);
      const steer = normalize2(homeX - self.x, serveBiasY - self.y);
      const distHome = Math.hypot(homeX - self.x, serveBiasY - self.y);
      const scale = Math.min(1, distHome * 0.5) * profile.moveScale;
      this.prevSmash = false;
      this.prevWave = false;
      return {
        moveX: steer.x * scale,
        moveY: steer.y * scale,
        smash: false,
        wave: false,
      };
    }

    const ballHeadingTowardSelf = this.id === 0 ? ball.vx < -0.5 : ball.vx > 0.5;
    const ballOnSelfHalf = this.id === 0 ? ball.x < 0 : ball.x > 0;

    // Sample curved trajectory preview so Pro/Acid read gravity bends accurately
    const preview = ball.trajectoryPreview;
    const sampleIdx = Math.min(preview.length - 1, profile.previewIndex);
    const predicted =
      sampleIdx >= 0 ? preview[sampleIdx] : { x: ball.x + ball.vx * 0.14, y: ball.y + ball.vy * 0.14 };

    // Deterministic slight human tracking offset on chill/pro
    const jitterY =
      profile.trackingJitter > 0
        ? Math.sin(snapshot.time * 2.1 + this.id * 1.7) * profile.trackingJitter
        : 0;

    let targetX = homeX;
    let targetY = clamp(predicted.y * 0.55 + jitterY, -ARENA_CONFIG.halfHeight + 1.5, ARENA_CONFIG.halfHeight - 1.5);

    if (ballHeadingTowardSelf || ballOnSelfHalf) {
      // Intercept along curved trajectory inside our court half
      const minX = this.id === 0 ? -ARENA_CONFIG.halfWidth + 1.6 : ARENA_CONFIG.netClearance + 0.6;
      const maxX = this.id === 0 ? -ARENA_CONFIG.netClearance - 0.6 : ARENA_CONFIG.halfWidth - 1.6;
      const desiredInterceptX = this.difficulty === 'acid' ? predicted.x * 0.88 : homeX * 0.45 + predicted.x * 0.55;
      targetX = clamp(desiredInterceptX, minX, maxX);
      targetY = clamp(predicted.y + jitterY, -ARENA_CONFIG.halfHeight + 1.1, ARENA_CONFIG.halfHeight - 1.1);
    }

    const toTarget = normalize2(targetX - self.x, targetY - self.y);
    const distToTarget = Math.hypot(targetX - self.x, targetY - self.y);
    const moveMag = Math.min(1, distToTarget * 0.75) * profile.moveScale;

    let moveX = toTarget.x * moveMag;
    let moveY = toTarget.y * moveMag;

    // Determine SMASH / DIVE-DASH trigger
    const distToBall = Math.hypot(ball.x - self.x, ball.y - self.y);
    let wantsSmash = false;

    if (self.ballInStrikeZone && self.smashCooldown <= 0 && distToBall <= profile.smashEngageDist) {
      // Aim directional slice away from rival's vertical position into open corner!
      const openCornerY = rival.y >= 0 ? -1 : 1;
      moveY = clamp(openCornerY * (this.difficulty === 'chill' ? 0.45 : 0.9), -1, 1);
      moveX = clamp(moveX, -0.5, 0.5);
      // Re-normalize move vector so magnitude never exceeds 1
      const norm = Math.hypot(moveX, moveY);
      if (norm > 1) {
        moveX /= norm;
        moveY /= norm;
      }
      // On chill, occasionally let auto-bounce return instead of smashing every ball
      const chillSmashGate = this.difficulty !== 'chill' || Math.floor(snapshot.time * 2) % 2 === 0;
      wantsSmash = chillSmashGate;
    } else if (
      profile.allowDashSave &&
      ballHeadingTowardSelf &&
      self.dashCooldown <= 0 &&
      distToBall > self.strikeRadius + 1.4 &&
      Math.abs(predicted.y - self.y) > 4.2 &&
      Math.abs(ball.x - self.x) < 7.5
    ) {
      // Dive-dash to reach wide curved corner shots
      wantsSmash = true;
    }

    // Determine strategic Gravity WAVE trigger
    let wantsWave = false;
    if (profile.allowWave && self.waveCooldown <= 0) {
      const ballMidCourt = Math.abs(ball.x) < 7.5;
      const incomingRivalWave = snapshot.waves.some(
        (w) => w.owner !== 'neutral' && w.owner !== this.id && w.radius > 4 && w.radius < 15,
      );
      const outgoingShot = !ballHeadingTowardSelf && ball.lastHitBy === this.id && ballMidCourt;

      if (this.difficulty === 'acid') {
        wantsWave = incomingRivalWave || outgoingShot || (ballHeadingTowardSelf && Math.abs(ball.x) < 4);
      } else if (this.difficulty === 'pro') {
        wantsWave = (outgoingShot || incomingRivalWave) && Math.sin(snapshot.time * 1.9 + this.id) > 1 - profile.waveAggression * 2;
      } else {
        // Chill uses wave occasionally so beginners see the gravity mechanic without getting overwhelmed
        wantsWave = outgoingShot && Math.floor(snapshot.time) % 5 === 0;
      }
    }

    // Emit clean rising edges so buttons don't stay latched
    const smash = wantsSmash && !this.prevSmash;
    const wave = wantsWave && !this.prevWave;
    this.prevSmash = wantsSmash;
    this.prevWave = wantsWave;

    return {
      moveX: clamp(moveX, -1, 1),
      moveY: clamp(moveY, -1, 1),
      smash,
      wave,
    };
  }
}
