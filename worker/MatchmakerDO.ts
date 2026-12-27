import { DurableObject } from 'cloudflare:workers';
import { logJson } from './elo';
import {
  MatchmakerEngine,
  type MatchmakerState,
  type MatchmakerStepResult,
  type MatchmakingClientMessage,
} from './matchmaker';
import type { RoomDO } from './RoomDO';

interface MatchmakerEnv {
  ROOM_DO: DurableObjectNamespace<RoomDO>;
}

interface SocketAttachment {
  connId: string;
}

/**
 * SQLite-backed Durable Object running the global quick-matchmaking queue with WebSocket Hibernation.
 */
export class MatchmakerDO extends DurableObject<MatchmakerEnv> {
  constructor(ctx: DurableObjectState, env: MatchmakerEnv) {
    super(ctx, env);
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    this.ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS matchmaker_state (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          state_json TEXT NOT NULL
        );
      `);
    });
  }

  override async fetch(request: Request): Promise<Response> {
    if (request.headers.get('Upgrade') !== 'websocket') {
      return new Response('Expected WebSocket upgrade', { status: 426 });
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    const connId = crypto.randomUUID();

    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ connId } satisfies SocketAttachment);

    const engine = this.loadEngine();
    this.sendJson(server, {
      type: 'queue-status',
      waitingCount: engine.getQueueCount(),
    });

    return new Response(null, {
      status: 101,
      webSocket: client,
    });
  }

  override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== 'string') return;

    let msg: MatchmakingClientMessage;
    try {
      msg = JSON.parse(message) as MatchmakingClientMessage;
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return;

    const connId = this.getConnId(ws);
    if (!connId) return;

    const engine = this.loadEngine();
    const result = engine.handleMessage(connId, msg);
    this.saveEngine(engine);

    await this.applyStepResult(result);
  }

  override async webSocketClose(ws: WebSocket): Promise<void> {
    await this.handleDisconnect(ws);
  }

  override async webSocketError(ws: WebSocket): Promise<void> {
    await this.handleDisconnect(ws);
  }

  override async alarm(): Promise<void> {
    const engine = this.loadEngine();
    const result = engine.tickTimeouts(Date.now());
    this.saveEngine(engine);

    await this.applyStepResult(result);
    logJson('info', 'matchmaker.alarm', {
      waitingCount: engine.getQueueCount(),
      pendingOffers: engine.getPendingOfferCount(),
      emitted: result.messages.length,
    });
  }

  private async handleDisconnect(ws: WebSocket): Promise<void> {
    const connId = this.getConnId(ws);
    if (!connId) return;

    const engine = this.loadEngine();
    const result = engine.disconnect(connId);
    this.saveEngine(engine);

    await this.applyStepResult(result);
    try {
      if (ws.readyState === WebSocket.READY_STATE_OPEN) {
        ws.close(1000, 'closed');
      }
    } catch {
      // Ignore already-closed sockets
    }
  }

  private async applyStepResult(result: MatchmakerStepResult): Promise<void> {
    // Initialize RoomDOs before delivering match-ready so either peer can connect immediately
    for (const room of result.readyRooms) {
      try {
        const stub = this.env.ROOM_DO.getByName(room.roomCode);
        await stub.init(room.roomCode);
        logJson('info', 'matchmaker.room_initialized', {
          matchId: room.matchId,
          roomCode: room.roomCode,
        });
      } catch (err) {
        logJson('error', 'matchmaker.room_init_failed', {
          matchId: room.matchId,
          roomCode: room.roomCode,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    if (result.nextAlarmAt !== null) {
      await this.ctx.storage.setAlarm(Math.max(Date.now() + 250, result.nextAlarmAt));
    } else {
      await this.ctx.storage.deleteAlarm();
    }

    const socketByConnId = new Map<string, WebSocket>();
    for (const ws of this.ctx.getWebSockets()) {
      const id = this.getConnId(ws);
      if (id) socketByConnId.set(id, ws);
    }

    for (const outbound of result.messages) {
      const target = socketByConnId.get(outbound.connId);
      if (!target) continue;
      this.sendJson(target, outbound.message);
    }
  }

  private loadEngine(): MatchmakerEngine {
    const engine = new MatchmakerEngine();
    const rows = this.ctx.storage.sql
      .exec<{ state_json: string }>('SELECT state_json FROM matchmaker_state WHERE id = 1')
      .toArray();
    if (rows.length > 0) {
      try {
        const parsed = JSON.parse(rows[0].state_json) as MatchmakerState;
        engine.importState(parsed);
      } catch (err) {
        logJson('error', 'matchmaker.state_corrupt', {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    return engine;
  }

  private saveEngine(engine: MatchmakerEngine): void {
    const json = JSON.stringify(engine.exportState());
    this.ctx.storage.sql.exec(
      'INSERT INTO matchmaker_state (id, state_json) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET state_json = excluded.state_json',
      json,
    );
  }

  private getConnId(ws: WebSocket): string | null {
    const raw = ws.deserializeAttachment() as SocketAttachment | null;
    return raw && typeof raw.connId === 'string' ? raw.connId : null;
  }

  private sendJson(ws: WebSocket, payload: unknown): void {
    try {
      ws.send(JSON.stringify(payload));
    } catch {
      // Socket closed before write
    }
  }
}
