export interface MatchmakingPlayer {
  playerId: string;
  nickname: string;
  elo: number;
}

export interface MatchmakingOpponent {
  nickname: string;
  elo: number;
}

export type MatchCancelReason = 'declined' | 'timeout' | 'opponent-left';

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
      opponent: MatchmakingOpponent;
      expiresInSec: number;
    }
  | { type: 'match-accepted'; matchId: string; acceptedCount: number }
  | {
      type: 'match-ready';
      matchId: string;
      roomCode: string;
      role: 'host' | 'guest';
      opponent: MatchmakingOpponent;
    }
  | {
      type: 'match-cancelled';
      matchId: string;
      reason: MatchCancelReason;
      requeued: boolean;
    };

export type MatchmakingState =
  | 'idle'
  | 'connecting'
  | 'queued'
  | 'match-found'
  | 'accepted'
  | 'ready'
  | 'error';

export interface MatchmakingCallbacks {
  onQueueStatus?: (waitingCount: number) => void;
  onMatchFound?: (msg: {
    matchId: string;
    opponent: MatchmakingOpponent;
    expiresInSec: number;
  }) => void;
  onMatchAccepted?: (msg: { matchId: string; acceptedCount: number }) => void;
  onMatchReady?: (msg: {
    matchId: string;
    roomCode: string;
    role: 'host' | 'guest';
    opponent: MatchmakingOpponent;
  }) => void;
  onMatchCancelled?: (msg: {
    matchId: string;
    reason: MatchCancelReason;
    requeued: boolean;
  }) => void;
  onStateChange?: (state: MatchmakingState) => void;
  onError?: (reason: string) => void;
  onClose?: () => void;
}

/**
 * WebSocket client for Quick Matchmaking (`/ws/matchmaking`).
 */
export class MatchmakingClient {
  private ws: WebSocket | null = null;
  private readonly callbacks: MatchmakingCallbacks;
  private state: MatchmakingState = 'idle';
  private closed = false;

  constructor(callbacks: MatchmakingCallbacks = {}) {
    this.callbacks = callbacks;
  }

  getState(): MatchmakingState {
    return this.state;
  }

  async joinQueue(player: MatchmakingPlayer): Promise<void> {
    this.closed = false;
    await this.ensureSocket();
    this.send({
      type: 'queue-join',
      playerId: player.playerId,
      nickname: player.nickname,
      elo: player.elo,
    });
    this.setState('queued');
  }

  leaveQueue(): void {
    this.send({ type: 'queue-leave' });
    this.setState('idle');
  }

  acceptMatch(matchId: string): void {
    this.send({ type: 'match-accept', matchId });
    this.setState('accepted');
  }

  declineMatch(matchId: string): void {
    this.send({ type: 'match-decline', matchId });
    this.setState('idle');
  }

  dispose(): void {
    this.closed = true;
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      try {
        ws.close();
      } catch {
        // Ignore close errors
      }
    }
    this.setState('idle');
  }

  private ensureSocket(): Promise<void> {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      return Promise.resolve();
    }

    this.setState('connecting');
    return new Promise((resolve, reject) => {
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${proto}//${window.location.host}/ws/matchmaking`;
      const ws = new WebSocket(wsUrl);
      this.ws = ws;
      let settled = false;

      ws.onopen = () => {
        settled = true;
        resolve();
      };
      ws.onerror = () => {
        if (!settled) {
          settled = true;
          if (this.ws === ws) this.ws = null;
          this.setState('error');
          this.callbacks.onError?.('ws-error');
          reject(new Error('Matchmaking WebSocket connection failed'));
        }
      };
      ws.onmessage = (ev) => {
        if (typeof ev.data !== 'string') return;
        let msg: MatchmakingServerMessage;
        try {
          msg = JSON.parse(ev.data) as MatchmakingServerMessage;
        } catch {
          return;
        }
        this.handleMessage(msg);
      };
      ws.onclose = () => {
        if (!settled) {
          settled = true;
          if (this.ws === ws) this.ws = null;
          this.setState('error');
          this.callbacks.onError?.('ws-closed');
          reject(new Error('Matchmaking WebSocket closed before open'));
          return;
        }
        if (this.ws === ws) {
          this.ws = null;
        }
        if (!this.closed) {
          this.setState('idle');
          this.callbacks.onClose?.();
        }
      };
    });
  }

  private send(msg: MatchmakingClientMessage): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    }
  }

  private handleMessage(msg: MatchmakingServerMessage): void {
    switch (msg.type) {
      case 'queue-status':
        this.callbacks.onQueueStatus?.(msg.waitingCount);
        break;
      case 'match-found':
        this.setState('match-found');
        this.callbacks.onMatchFound?.({
          matchId: msg.matchId,
          opponent: msg.opponent,
          expiresInSec: msg.expiresInSec,
        });
        break;
      case 'match-accepted':
        this.callbacks.onMatchAccepted?.({
          matchId: msg.matchId,
          acceptedCount: msg.acceptedCount,
        });
        break;
      case 'match-ready':
        this.setState('ready');
        this.callbacks.onMatchReady?.({
          matchId: msg.matchId,
          roomCode: msg.roomCode,
          role: msg.role,
          opponent: msg.opponent,
        });
        break;
      case 'match-cancelled':
        this.setState(msg.requeued ? 'queued' : 'idle');
        this.callbacks.onMatchCancelled?.({
          matchId: msg.matchId,
          reason: msg.reason,
          requeued: msg.requeued,
        });
        break;
    }
  }

  private setState(next: MatchmakingState): void {
    if (this.state !== next) {
      this.state = next;
      this.callbacks.onStateChange?.(next);
    }
  }
}
