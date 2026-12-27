import { DurableObject } from 'cloudflare:workers';
import {
  logJson,
  normalizeRoomCode,
  sanitizePeerPlayer,
  type PeerPlayerInfo,
} from './elo';

export type GuestRole = 'screen' | 'pad';

interface SocketAttachment {
  slot: 'host' | 'guest' | 'unassigned';
  guestRole?: GuestRole;
  player?: PeerPlayerInfo;
}

type RoomClientMessage =
  | { type: 'create-room'; player?: PeerPlayerInfo }
  | { type: 'join-room'; code: string; role: GuestRole; player?: PeerPlayerInfo }
  | { type: 'rtc-offer'; sdp: string }
  | { type: 'rtc-answer'; sdp: string }
  | { type: 'rtc-ice'; candidate: string }
  | { type: 'relay'; packet: unknown };

const ROOM_TTL_MS = 30 * 60 * 1000;

/**
 * SQLite-backed Durable Object managing WebSocket signaling, pairing, and fallback relay for one room.
 */
export class RoomDO extends DurableObject {
  constructor(ctx: DurableObjectState, env: Record<string, unknown>) {
    super(ctx, env);
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    this.ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS room_meta (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );
      `);
    });
  }

  async init(rawCode: string): Promise<{ ok: boolean; code: string | null }> {
    const code = normalizeRoomCode(rawCode);
    if (!code) return { ok: false, code: null };

    const existing = this.getMeta('initialized');
    if (existing === '1') {
      return { ok: false, code: this.getMeta('code') };
    }

    this.setMeta('initialized', '1');
    this.setMeta('code', code);
    this.setMeta('created_at', new Date().toISOString());
    await this.ctx.storage.setAlarm(Date.now() + ROOM_TTL_MS);

    logJson('info', 'room.init', { code });
    return { ok: true, code };
  }

  async exists(): Promise<boolean> {
    return this.getMeta('initialized') === '1';
  }

  override async fetch(request: Request): Promise<Response> {
    const upgradeHeader = request.headers.get('Upgrade');
    if (upgradeHeader !== 'websocket') {
      return new Response('Expected WebSocket upgrade', { status: 426 });
    }

    const url = new URL(request.url);
    const codeParam = url.searchParams.get('code');
    if (codeParam) {
      const normalized = normalizeRoomCode(codeParam);
      if (normalized && !this.getMeta('code')) {
        this.setMeta('code', normalized);
      }
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);

    this.ctx.acceptWebSocket(server);
    const initialAttachment: SocketAttachment = { slot: 'unassigned' };
    server.serializeAttachment(initialAttachment);

    await this.ctx.storage.setAlarm(Date.now() + ROOM_TTL_MS);

    return new Response(null, {
      status: 101,
      webSocket: client,
    });
  }

  override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== 'string') return;

    let msg: RoomClientMessage;
    try {
      msg = JSON.parse(message) as RoomClientMessage;
    } catch {
      return;
    }

    if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return;

    if (msg.type === 'create-room') {
      const code = this.getMeta('code');
      if (!code) {
        this.sendJson(ws, { type: 'error', reason: 'invalid-code' });
        return;
      }

      // Close any stale host socket if a different socket takes host slot
      const existingHost = this.findSocketBySlot('host', ws);
      if (existingHost) {
        this.safeClose(existingHost, 1000, 'replaced');
      }

      const player = sanitizePeerPlayer(msg.player);
      this.setMeta('initialized', '1');
      ws.serializeAttachment({ slot: 'host', player } satisfies SocketAttachment);
      await this.ctx.storage.setAlarm(Date.now() + ROOM_TTL_MS);

      this.sendJson(ws, { type: 'room-created', code });
      logJson('info', 'room.created', { code, hasPlayer: Boolean(player) });

      // Handle matchmaking race: guest arrived before host
      const waitingGuest = this.findSocketBySlot('guest');
      if (waitingGuest) {
        this.pairPeers(ws, waitingGuest);
      }
      return;
    }

    if (msg.type === 'join-room') {
      const requestedCode = normalizeRoomCode(msg.code ?? '');
      const storedCode = this.getMeta('code');
      if (!requestedCode || (storedCode && requestedCode !== storedCode)) {
        this.sendJson(ws, { type: 'error', reason: 'invalid-code' });
        return;
      }

      const role: GuestRole = msg.role === 'pad' ? 'pad' : 'screen';
      const initialized = this.getMeta('initialized') === '1';
      const host = this.findSocketBySlot('host');

      if (!initialized && !host) {
        this.sendJson(ws, { type: 'error', reason: 'not-found' });
        return;
      }

      const existingGuest = this.findSocketBySlot('guest', ws);
      if (existingGuest) {
        this.sendJson(ws, { type: 'error', reason: 'room-full' });
        return;
      }

      const player = sanitizePeerPlayer(msg.player);
      ws.serializeAttachment({
        slot: 'guest',
        guestRole: role,
        player,
      } satisfies SocketAttachment);
      await this.ctx.storage.setAlarm(Date.now() + ROOM_TTL_MS);

      if (host) {
        this.pairPeers(host, ws);
      }
      return;
    }

    if (
      msg.type === 'rtc-offer' ||
      msg.type === 'rtc-answer' ||
      msg.type === 'rtc-ice' ||
      msg.type === 'relay'
    ) {
      const attachment = this.getAttachment(ws);
      if (attachment.slot !== 'host' && attachment.slot !== 'guest') return;
      const targetSlot = attachment.slot === 'host' ? 'guest' : 'host';
      const partner = this.findSocketBySlot(targetSlot, ws);
      if (!partner) return;
      try {
        partner.send(message);
      } catch {
        // Partner disconnected before write
      }
    }
  }

  override async webSocketClose(ws: WebSocket): Promise<void> {
    this.handleDisconnect(ws);
  }

  override async webSocketError(ws: WebSocket): Promise<void> {
    this.handleDisconnect(ws);
  }

  override async alarm(): Promise<void> {
    const code = this.getMeta('code');
    const sockets = this.ctx.getWebSockets();
    for (const ws of sockets) {
      this.safeClose(ws, 1000, 'room-expired');
    }
    this.ctx.storage.sql.exec('DELETE FROM room_meta');
    await this.ctx.storage.deleteAll();
    logJson('info', 'room.expired', { code, closedSockets: sockets.length });
  }

  private pairPeers(host: WebSocket, guest: WebSocket): void {
    const code = this.getMeta('code');
    if (!code) return;

    const hostAtt = this.getAttachment(host);
    const guestAtt = this.getAttachment(guest);
    const role: GuestRole = guestAtt.guestRole === 'pad' ? 'pad' : 'screen';
    const matchToken = crypto.randomUUID();

    this.setMeta('match_token', matchToken);

    this.sendJson(guest, {
      type: 'joined',
      code,
      role,
      matchToken,
      ...(hostAtt.player ? { opponent: hostAtt.player } : {}),
    });
    this.sendJson(host, {
      type: 'peer-joined',
      role,
      matchToken,
      ...(guestAtt.player ? { opponent: guestAtt.player } : {}),
    });

    logJson('info', 'room.paired', { code, role, matchToken });
  }

  private handleDisconnect(ws: WebSocket): void {
    const att = this.getAttachment(ws);
    const code = this.getMeta('code');

    if (att.slot === 'host') {
      const guest = this.findSocketBySlot('guest', ws);
      if (guest) {
        this.sendJson(guest, { type: 'peer-left' });
      }
      logJson('info', 'room.host_left', { code });
    } else if (att.slot === 'guest') {
      const host = this.findSocketBySlot('host', ws);
      if (host) {
        this.sendJson(host, { type: 'peer-left' });
      }
      logJson('info', 'room.guest_left', { code });
    }

    this.safeClose(ws, 1000, 'closed');
  }

  private findSocketBySlot(slot: 'host' | 'guest', exclude?: WebSocket): WebSocket | null {
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === exclude) continue;
      if (ws.readyState === WebSocket.READY_STATE_CLOSED) continue;
      const att = this.getAttachment(ws);
      if (att.slot === slot) return ws;
    }
    return null;
  }

  private getAttachment(ws: WebSocket): SocketAttachment {
    const raw = ws.deserializeAttachment() as SocketAttachment | null;
    if (!raw || typeof raw !== 'object' || !raw.slot) {
      return { slot: 'unassigned' };
    }
    return raw;
  }

  private getMeta(key: string): string | null {
    const rows = this.ctx.storage.sql
      .exec<{ value: string }>('SELECT value FROM room_meta WHERE key = ?', key)
      .toArray();
    return rows.length > 0 ? rows[0].value : null;
  }

  private setMeta(key: string, value: string): void {
    this.ctx.storage.sql.exec(
      'INSERT INTO room_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      key,
      value,
    );
  }

  private sendJson(ws: WebSocket, payload: Record<string, unknown>): void {
    try {
      ws.send(JSON.stringify(payload));
    } catch {
      // Socket closed before write
    }
  }

  private safeClose(ws: WebSocket, code: number, reason: string): void {
    try {
      if (ws.readyState === WebSocket.READY_STATE_OPEN || ws.readyState === WebSocket.READY_STATE_CONNECTING) {
        ws.close(code, reason);
      }
    } catch {
      // Ignore already-closed sockets
    }
  }
}
