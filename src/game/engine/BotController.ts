import { ARENA_CONFIG, type GameSnapshot, type PlayerId, type PlayerInput } from '../types';
import { clamp, normalize2 } from '../physics/tetherMath';

/**
 * Autonomous AI controller for Player 2 (or Player 1) operating strictly
 * through the standard PlayerInput interface.
 */
export class BotController {
  private readonly id: PlayerId;

  constructor(id: PlayerId = 1) {
    this.id = id;
  }

  computeInput(snapshot: GameSnapshot): PlayerInput {
    const self = snapshot.players[this.id];
    const partner = snapshot.players[this.id === 0 ? 1 : 0];

    if (snapshot.mode === 'coop') {
      return this.computeCoopInput(snapshot, self, partner);
    }
    return this.computeVersusInput(snapshot, self, partner);
  }

  private computeCoopInput(
    snapshot: GameSnapshot,
    self: GameSnapshot['players'][0],
    partner: GameSnapshot['players'][0],
  ): PlayerInput {
    // 1. Rescue partner if sinking over a chasm!
    if (partner.overChasm && partner.fallingTime > 0.25) {
      const away = normalize2(self.x - partner.x, self.y - partner.y);
      return {
        moveX: away.x,
        moveY: away.y,
        dash: false,
        snap: snapshot.tether.tension >= 0.28,
      };
    }

    // 2. Avoid chasms ourselves
    for (const chasm of snapshot.chasms) {
      const dist = Math.hypot(self.x - chasm.x, self.y - chasm.y);
      if (dist < chasm.radius + 1.4) {
        const escape = normalize2(self.x - chasm.x, self.y - chasm.y);
        return {
          moveX: escape.x,
          moveY: escape.y,
          dash: dist < chasm.radius + 0.3 && self.dashCooldown <= 0,
          snap: false,
        };
      }
    }

    // 3. Pick highest-priority enemy (shielded or closest) and flank opposite the partner
    //    so the Chroma Tether stretches straight across the enemy!
    if (snapshot.enemies.length > 0) {
      const target = snapshot.enemies.reduce((best, cur) => {
        const dCur = Math.hypot(cur.x - self.x, cur.y - self.y);
        const dBest = Math.hypot(best.x - self.x, best.y - self.y);
        return dCur < dBest ? cur : best;
      });

      // Desired position is on the far side of target from partner, ~4.5 units beyond enemy
      const fromPartner = normalize2(target.x - partner.x, target.y - partner.y);
      const flankX = clamp(
        target.x + fromPartner.x * 4.8,
        -ARENA_CONFIG.halfWidth + 2,
        ARENA_CONFIG.halfWidth - 2,
      );
      const flankY = clamp(
        target.y + fromPartner.y * 4.8,
        -ARENA_CONFIG.halfHeight + 2,
        ARENA_CONFIG.halfHeight - 2,
      );

      const steer = normalize2(flankX - self.x, flankY - self.y);
      const distToFlank = Math.hypot(flankX - self.x, flankY - self.y);

      // If enemy is shielded and we have tension aligned through it, trigger snap to catapult partner!
      const shouldSnap =
        target.shieldHp > 0 &&
        snapshot.tether.tension > 0.52 &&
        self.snapCooldown <= 0;

      return {
        moveX: distToFlank > 0.6 ? steer.x : 0,
        moveY: distToFlank > 0.6 ? steer.y : 0,
        dash: distToFlank > 7.5 && self.dashCooldown <= 0,
        snap: shouldSnap,
      };
    }

    // Idle orbit around center
    const toHome = normalize2(4.5 - self.x, 0 - self.y);
    return { moveX: toHome.x * 0.5, moveY: toHome.y * 0.5, dash: false, snap: false };
  }

  private computeVersusInput(
    snapshot: GameSnapshot,
    self: GameSnapshot['players'][0],
    _partner: GameSnapshot['players'][0],
  ): PlayerInput {
    const orb = snapshot.orb;
    const defendX = this.id === 1 ? ARENA_CONFIG.halfWidth - 4.2 : -ARENA_CONFIG.halfWidth + 4.2;

    if (!orb.active) {
      const toDef = normalize2(defendX - self.x, -self.y);
      return { moveX: toDef.x * 0.6, moveY: toDef.y * 0.6, dash: false, snap: false };
    }

    // Predict orb position slightly ahead
    const leadT = 0.16;
    const predX = clamp(
      orb.x + orb.vx * leadT,
      -ARENA_CONFIG.halfWidth + 1.5,
      ARENA_CONFIG.halfWidth - 1.5,
    );
    const predY = clamp(
      orb.y + orb.vy * leadT,
      -ARENA_CONFIG.halfHeight + 1.5,
      ARENA_CONFIG.halfHeight - 1.5,
    );

    const orbHeadingTowardSelf = this.id === 1 ? orb.vx > 0 : orb.vx < 0;
    const targetX = orbHeadingTowardSelf
      ? clamp(predX, this.id === 1 ? -1 : -ARENA_CONFIG.halfWidth + 2, this.id === 1 ? ARENA_CONFIG.halfWidth - 1.5 : 1)
      : defendX;
    const targetY = predY;

    const toTarget = normalize2(targetX - self.x, targetY - self.y);
    const distToOrb = Math.hypot(orb.x - self.x, orb.y - self.y);

    const dash = distToOrb < 3.4 && orbHeadingTowardSelf && self.dashCooldown <= 0;
    const snap = distToOrb < 4.5 && snapshot.tether.tension > 0.45 && self.snapCooldown <= 0;

    return {
      moveX: toTarget.x,
      moveY: toTarget.y,
      dash,
      snap,
    };
  }
}
