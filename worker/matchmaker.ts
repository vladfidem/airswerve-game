import {
  clampElo,
  generateSecureRoomCode,
  sanitizeNickname,
  sanitizePlayerId,
} from './elo';

export const OFFER_TIMEOUT_MS = 15_000;
export const OFFER_EXPIRES_IN_SEC = OFFER_TIMEOUT_MS / 1000;
export const BASE_ELO_WINDOW = 200;
export const ELO_WINDOW_STEP = 100;
export const ELO_WINDOW_INTERVAL_MS = 5_000;
export const MAX_ELO_WINDOW_WAIT_MS = 25_000;

export type MatchmakingClientMessage =
  | { type: 'queue-join'; playerId: string; nickname: string; elo: number }
  | { type: 'queue-leave' }
  | { type: 'match-accept'; matchId: string }
  | { type: 'match-decline'; matchId: string };

export type MatchmakingServerMessage =
  | { type: 'queue-status'; waitingCount: number }
  | {
      type: 'match-found';
      matchId: string;
      opponent: { nickname: string; elo: number };
      expiresInSec: number;
    }
  | { type: 'match-accepted'; matchId: string; acceptedCount: number }
  | {
      type: 'match-ready';
      matchId: string;
      roomCode: string;
      role: 'host' | 'guest';
      opponent: { nickname: string; elo: number };
    }
  | {
      type: 'match-cancelled';
      matchId: string;
      reason: 'declined' | 'timeout' | 'opponent-left';
      requeued: boolean;
    };

export interface QueuedPlayer {
  connId: string;
  playerId: string;
  nickname: string;
  elo: number;
  joinedAt: number;
}

export interface PendingOffer {
  matchId: string;
  host: QueuedPlayer;
  guest: QueuedPlayer;
  createdAt: number;
  expiresAt: number;
  accepted: string[]; // playerIds who accepted
}

export interface MatchmakerState {
  queue: QueuedPlayer[];
  offers: PendingOffer[];
}

export interface OutboundMessage {
  connId: string;
  message: MatchmakingServerMessage;
}

export interface ReadyRoomAllocation {
  matchId: string;
  roomCode: string;
}

export interface MatchmakerStepResult {
  messages: OutboundMessage[];
  readyRooms: ReadyRoomAllocation[];
  nextAlarmAt: number | null;
}

export interface MatchmakerEngineOptions {
  now?: () => number;
  createMatchId?: () => string;
  createRoomCode?: () => string;
  offerTimeoutMs?: number;
}

function effectiveEloWindow(waitMs: number): number {
  if (waitMs >= MAX_ELO_WINDOW_WAIT_MS) return Number.POSITIVE_INFINITY;
  const steps = Math.max(0, Math.floor(waitMs / ELO_WINDOW_INTERVAL_MS));
  return BASE_ELO_WINDOW + steps * ELO_WINDOW_STEP;
}

/**
 * Pure, serializable matchmaking state machine shared by MatchmakerDO, local Bun server, and tests.
 */
export class MatchmakerEngine {
  private queue: QueuedPlayer[] = [];
  private offers = new Map<string, PendingOffer>();
  private readonly now: () => number;
  private readonly createMatchId: () => string;
  private readonly createRoomCode: () => string;
  private readonly offerTimeoutMs: number;

  constructor(options: MatchmakerEngineOptions = {}) {
    this.now = options.now ?? (() => Date.now());
    this.createMatchId = options.createMatchId ?? (() => crypto.randomUUID());
    this.createRoomCode = options.createRoomCode ?? (() => generateSecureRoomCode());
    this.offerTimeoutMs = options.offerTimeoutMs ?? OFFER_TIMEOUT_MS;
  }

  exportState(): MatchmakerState {
    return {
      queue: this.queue.map((p) => ({ ...p })),
      offers: Array.from(this.offers.values()).map((o) => ({
        ...o,
        host: { ...o.host },
        guest: { ...o.guest },
        accepted: [...o.accepted],
      })),
    };
  }

  importState(state: Partial<MatchmakerState> | null | undefined): void {
    this.queue = Array.isArray(state?.queue)
      ? state.queue.map((p) => ({ ...p }))
      : [];
    this.offers = new Map();
    if (Array.isArray(state?.offers)) {
      for (const offer of state.offers) {
        this.offers.set(offer.matchId, {
          ...offer,
          host: { ...offer.host },
          guest: { ...offer.guest },
          accepted: [...offer.accepted],
        });
      }
    }
  }

  getQueueCount(): number {
    return this.queue.length;
  }

  getPendingOfferCount(): number {
    return this.offers.size;
  }

  getActiveConnectionIds(): string[] {
    const ids = new Set<string>();
    for (const p of this.queue) ids.add(p.connId);
    for (const o of this.offers.values()) {
      ids.add(o.host.connId);
      ids.add(o.guest.connId);
    }
    return Array.from(ids);
  }

  handleMessage(connId: string, msg: MatchmakingClientMessage): MatchmakerStepResult {
    const messages: OutboundMessage[] = [];
    const readyRooms: ReadyRoomAllocation[] = [];
    const now = this.now();

    this.collectTimeouts(now, messages);

    switch (msg.type) {
      case 'queue-join': {
        const playerId = sanitizePlayerId(msg.playerId);
        if (!playerId) break;

        const nickname = sanitizeNickname(msg.nickname, playerId);
        const elo = clampElo(msg.elo);

        // Remove any stale entry for this connection or playerId
        this.removeFromQueueByConnOrPlayer(connId, playerId);
        this.cancelOffersFor(connId, playerId, 'opponent-left', true, messages);

        this.queue.push({
          connId,
          playerId,
          nickname,
          elo,
          joinedAt: now,
        });

        this.tryMatch(now, messages);
        this.broadcastQueueStatus(messages);
        break;
      }

      case 'queue-leave': {
        const removedQueue = this.removeFromQueueByConnOrPlayer(connId, null);
        const cancelledOffer = this.cancelOffersFor(connId, null, 'opponent-left', true, messages);
        if (cancelledOffer) {
          this.tryMatch(now, messages);
        }
        if (removedQueue || cancelledOffer) {
          this.broadcastQueueStatus(messages);
        }
        break;
      }

      case 'match-accept': {
        const offer = this.offers.get(msg.matchId);
        if (!offer) break;

        const player = this.findOfferParticipant(offer, connId);
        if (!player) break;

        if (!offer.accepted.includes(player.playerId)) {
          offer.accepted.push(player.playerId);
        }

        if (offer.accepted.length < 2) {
          const acceptedMsg: MatchmakingServerMessage = {
            type: 'match-accepted',
            matchId: offer.matchId,
            acceptedCount: offer.accepted.length,
          };
          messages.push({ connId: offer.host.connId, message: acceptedMsg });
          messages.push({ connId: offer.guest.connId, message: acceptedMsg });
        } else {
          this.offers.delete(offer.matchId);
          const roomCode = this.createRoomCode();
          readyRooms.push({ matchId: offer.matchId, roomCode });

          messages.push({
            connId: offer.host.connId,
            message: {
              type: 'match-ready',
              matchId: offer.matchId,
              roomCode,
              role: 'host',
              opponent: { nickname: offer.guest.nickname, elo: offer.guest.elo },
            },
          });
          messages.push({
            connId: offer.guest.connId,
            message: {
              type: 'match-ready',
              matchId: offer.matchId,
              roomCode,
              role: 'guest',
              opponent: { nickname: offer.host.nickname, elo: offer.host.elo },
            },
          });
        }
        break;
      }

      case 'match-decline': {
        const offer = this.offers.get(msg.matchId);
        if (!offer) break;

        const decliner = this.findOfferParticipant(offer, connId);
        if (!decliner) break;

        this.offers.delete(offer.matchId);
        const other = offer.host.connId === decliner.connId ? offer.guest : offer.host;

        messages.push({
          connId: decliner.connId,
          message: {
            type: 'match-cancelled',
            matchId: offer.matchId,
            reason: 'declined',
            requeued: false,
          },
        });

        this.requeueWithPriority(other);
        messages.push({
          connId: other.connId,
          message: {
            type: 'match-cancelled',
            matchId: offer.matchId,
            reason: 'declined',
            requeued: true,
          },
        });

        this.tryMatch(now, messages);
        this.broadcastQueueStatus(messages);
        break;
      }
    }

    return {
      messages,
      readyRooms,
      nextAlarmAt: this.computeNextAlarmAt(now),
    };
  }

  disconnect(connId: string): MatchmakerStepResult {
    const messages: OutboundMessage[] = [];
    const now = this.now();

    this.collectTimeouts(now, messages);

    const removedQueue = this.removeFromQueueByConnOrPlayer(connId, null);
    const cancelledOffer = this.cancelOffersFor(connId, null, 'opponent-left', true, messages);
    if (cancelledOffer) {
      this.tryMatch(now, messages);
    }
    if (removedQueue || cancelledOffer) {
      this.broadcastQueueStatus(messages);
    }

    return {
      messages,
      readyRooms: [],
      nextAlarmAt: this.computeNextAlarmAt(now),
    };
  }

  tickTimeouts(nowOverride?: number): MatchmakerStepResult {
    const messages: OutboundMessage[] = [];
    const now = nowOverride ?? this.now();

    const expired = this.collectTimeouts(now, messages);
    const matched = this.tryMatch(now, messages);
    if (expired || matched) {
      this.broadcastQueueStatus(messages);
    }

    return {
      messages,
      readyRooms: [],
      nextAlarmAt: this.computeNextAlarmAt(now),
    };
  }

  private findOfferParticipant(offer: PendingOffer, connId: string): QueuedPlayer | null {
    if (offer.host.connId === connId) return offer.host;
    if (offer.guest.connId === connId) return offer.guest;
    return null;
  }

  private removeFromQueueByConnOrPlayer(connId: string, playerId: string | null): boolean {
    const before = this.queue.length;
    this.queue = this.queue.filter(
      (p) => p.connId !== connId && (playerId === null || p.playerId !== playerId),
    );
    return this.queue.length !== before;
  }

  private requeueWithPriority(player: QueuedPlayer): void {
    if (this.queue.some((p) => p.playerId === player.playerId || p.connId === player.connId)) {
      return;
    }
    this.queue.push({ ...player });
    this.queue.sort((a, b) => a.joinedAt - b.joinedAt);
  }

  private cancelOffersFor(
    connId: string,
    playerId: string | null,
    reason: 'opponent-left',
    notifyOther: boolean,
    messages: OutboundMessage[],
  ): boolean {
    let cancelled = false;
    for (const [matchId, offer] of Array.from(this.offers.entries())) {
      const hostMatches =
        offer.host.connId === connId || (playerId !== null && offer.host.playerId === playerId);
      const guestMatches =
        offer.guest.connId === connId || (playerId !== null && offer.guest.playerId === playerId);
      if (!hostMatches && !guestMatches) continue;

      this.offers.delete(matchId);
      cancelled = true;
      const other = hostMatches ? offer.guest : offer.host;
      if (notifyOther) {
        this.requeueWithPriority(other);
        messages.push({
          connId: other.connId,
          message: {
            type: 'match-cancelled',
            matchId,
            reason,
            requeued: true,
          },
        });
      }
    }
    return cancelled;
  }

  private collectTimeouts(now: number, messages: OutboundMessage[]): boolean {
    let expiredAny = false;
    for (const [matchId, offer] of Array.from(this.offers.entries())) {
      if (offer.expiresAt > now) continue;
      this.offers.delete(matchId);
      expiredAny = true;

      for (const participant of [offer.host, offer.guest]) {
        const didAccept = offer.accepted.includes(participant.playerId);
        if (didAccept) {
          this.requeueWithPriority(participant);
        }
        messages.push({
          connId: participant.connId,
          message: {
            type: 'match-cancelled',
            matchId,
            reason: 'timeout',
            requeued: didAccept,
          },
        });
      }
    }
    return expiredAny;
  }

  private tryMatch(now: number, messages: OutboundMessage[]): boolean {
    let matchedAny = false;

    while (this.queue.length >= 2) {
      let bestPair: [number, number, number] | null = null;

      for (let i = 0; i < this.queue.length; i++) {
        const a = this.queue[i];
        for (let j = i + 1; j < this.queue.length; j++) {
          const b = this.queue[j];
          if (a.playerId === b.playerId) continue;

          const longestWait = Math.max(now - a.joinedAt, now - b.joinedAt);
          const window = effectiveEloWindow(longestWait);
          const diff = Math.abs(a.elo - b.elo);
          if (diff <= window) {
            if (!bestPair || diff < bestPair[2]) {
              bestPair = [i, j, diff];
            }
          }
        }
      }

      if (!bestPair) break;

      const [idxA, idxB] = bestPair;
      const first = this.queue[idxA];
      const second = this.queue[idxB];
      // Remove higher index first so lower index stays valid
      this.queue.splice(idxB, 1);
      this.queue.splice(idxA, 1);

      const host = first.joinedAt <= second.joinedAt ? first : second;
      const guest = host === first ? second : first;
      const matchId = this.createMatchId();
      const expiresInSec = Math.max(1, Math.round(this.offerTimeoutMs / 1000));

      this.offers.set(matchId, {
        matchId,
        host,
        guest,
        createdAt: now,
        expiresAt: now + this.offerTimeoutMs,
        accepted: [],
      });

      messages.push({
        connId: host.connId,
        message: {
          type: 'match-found',
          matchId,
          opponent: { nickname: guest.nickname, elo: guest.elo },
          expiresInSec,
        },
      });
      messages.push({
        connId: guest.connId,
        message: {
          type: 'match-found',
          matchId,
          opponent: { nickname: host.nickname, elo: host.elo },
          expiresInSec,
        },
      });

      matchedAny = true;
    }

    return matchedAny;
  }

  private broadcastQueueStatus(messages: OutboundMessage[]): void {
    const statusMsg: MatchmakingServerMessage = {
      type: 'queue-status',
      waitingCount: this.queue.length,
    };
    for (const player of this.queue) {
      messages.push({ connId: player.connId, message: statusMsg });
    }
  }

  private computeNextAlarmAt(now: number): number | null {
    let earliest: number | null = null;

    for (const offer of this.offers.values()) {
      if (earliest === null || offer.expiresAt < earliest) {
        earliest = offer.expiresAt;
      }
    }

    // If 2+ players are waiting with different Elo, wake when the next Elo window step opens
    if (this.queue.length >= 2) {
      let oldestJoinedAt = this.queue[0].joinedAt;
      for (const p of this.queue) {
        if (p.joinedAt < oldestJoinedAt) oldestJoinedAt = p.joinedAt;
      }
      const waitMs = Math.max(0, now - oldestJoinedAt);
      if (waitMs < MAX_ELO_WINDOW_WAIT_MS) {
        const nextStepMs =
          (Math.floor(waitMs / ELO_WINDOW_INTERVAL_MS) + 1) * ELO_WINDOW_INTERVAL_MS;
        const wakeAt = oldestJoinedAt + nextStepMs;
        if (earliest === null || wakeAt < earliest) {
          earliest = wakeAt;
        }
      }
    }

    return earliest;
  }
}
