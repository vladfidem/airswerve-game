import os from 'node:os';
import path from 'node:path';
import type { ServerWebSocket } from 'bun';
import {
  LanRoomRegistry,
  type ClientSignalMessage,
  type SignalPeer,
} from '../src/net/SignalingProtocol';
import {
  STARTING_ELO,
  calculateElo,
  generateSecureRoomCode,
  normalizeRoomCode,
  sanitizePeerPlayer,
  sanitizePlayerId,
  validateMatchResult,
  type EloResult,
  type LeaderboardEntry,
  type LeaderboardResponse,
  type PeerPlayerInfo,
} from '../worker/elo';
import {
  MatchmakerEngine,
  type MatchmakerStepResult,
  type MatchmakingClientMessage,
} from '../worker/matchmaker';

const isProd = process.env.NODE_ENV === 'production';
const PORT = Number(process.env.PORT ?? (isProd ? 3000 : 3001));
const CLIENT_PORT = Number(process.env.CLIENT_PORT ?? (isProd ? PORT : 5173));
const DIST_DIR = path.resolve(process.cwd(), 'dist');

export function detectLanIpv4(): string {
  const ifaces = os.networkInterfaces();
  const preferredOrder = ['en0', 'en1', 'wlan0', 'wlp', 'eth0'];

  const candidates: Array<{ name: string; address: string }> = [];
  for (const [name, list] of Object.entries(ifaces)) {
    if (!list) continue;
    for (const info of list) {
      if (info.family === 'IPv4' && !info.internal) {
        candidates.push({ name, address: info.address });
      }
    }
  }

  for (const pref of preferredOrder) {
    const match = candidates.find((c) => c.name.startsWith(pref));
    if (match) return match.address;
  }

  return candidates[0]?.address ?? '127.0.0.1';
}

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

function jsonResponse(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: CORS_HEADERS });
}

// Legacy /ws room registry
const legacyRegistry = new LanRoomRegistry();

// Online-parity /ws/room/:code room registry
interface OnlineRoomSlot {
  id: string;
  ws: ServerWebSocket<WsData>;
  player?: PeerPlayerInfo;
  guestRole?: 'screen' | 'pad';
}

interface OnlineRoom {
  code: string;
  host: OnlineRoomSlot | null;
  guest: OnlineRoomSlot | null;
}

const onlineRooms = new Map<string, OnlineRoom>();
const onlinePeerRoom = new Map<string, string>();

function allocateOnlineRoom(preferredCode?: string): string {
  if (preferredCode) {
    const normalized = normalizeRoomCode(preferredCode);
    if (normalized) {
      if (!onlineRooms.has(normalized)) {
        onlineRooms.set(normalized, { code: normalized, host: null, guest: null });
      }
      return normalized;
    }
  }
  let code = generateSecureRoomCode();
  while (onlineRooms.has(code)) {
    code = generateSecureRoomCode();
  }
  onlineRooms.set(code, { code, host: null, guest: null });
  return code;
}

function safeSendJson(ws: ServerWebSocket<WsData>, payload: unknown): void {
  try {
    ws.send(JSON.stringify(payload));
  } catch {
    // Socket closed before write
  }
}

function pairOnlineRoom(room: OnlineRoom): void {
  if (!room.host || !room.guest) return;
  const role = room.guest.guestRole ?? 'screen';
  const matchToken = crypto.randomUUID();

  safeSendJson(room.guest.ws, {
    type: 'joined',
    code: room.code,
    role,
    matchToken,
    ...(room.host.player ? { opponent: room.host.player } : {}),
  });
  safeSendJson(room.host.ws, {
    type: 'peer-joined',
    role,
    matchToken,
    ...(room.guest.player ? { opponent: room.guest.player } : {}),
  });
}

function disconnectOnlinePeer(peerId: string): void {
  const code = onlinePeerRoom.get(peerId);
  if (!code) return;
  onlinePeerRoom.delete(peerId);
  const room = onlineRooms.get(code);
  if (!room) return;

  if (room.host?.id === peerId) {
    room.host = null;
    if (room.guest) {
      safeSendJson(room.guest.ws, { type: 'peer-left' });
    } else {
      onlineRooms.delete(code);
    }
  } else if (room.guest?.id === peerId) {
    room.guest = null;
    if (room.host) {
      safeSendJson(room.host.ws, { type: 'peer-left' });
    } else {
      onlineRooms.delete(code);
    }
  }
}

// Matchmaking engine parity (shared with Cloudflare MatchmakerDO)
const matchmaker = new MatchmakerEngine();
const matchmakerSockets = new Map<string, ServerWebSocket<WsData>>();
let matchmakerTimer: ReturnType<typeof setTimeout> | null = null;

function applyMatchmakerResult(result: MatchmakerStepResult): void {
  for (const room of result.readyRooms) {
    allocateOnlineRoom(room.roomCode);
  }

  if (matchmakerTimer) {
    clearTimeout(matchmakerTimer);
    matchmakerTimer = null;
  }
  if (result.nextAlarmAt !== null) {
    const delayMs = Math.max(50, result.nextAlarmAt - Date.now());
    matchmakerTimer = setTimeout(() => {
      matchmakerTimer = null;
      const tickResult = matchmaker.tickTimeouts(Date.now());
      applyMatchmakerResult(tickResult);
    }, delayMs);
  }

  for (const outbound of result.messages) {
    const target = matchmakerSockets.get(outbound.connId);
    if (!target) continue;
    safeSendJson(target, outbound.message);
  }
}

// In-memory leaderboard & match dedup store (parity with D1 schema)
interface StoredPlayer {
  id: string;
  nickname: string;
  elo: number;
  wins: number;
  losses: number;
  bestSpeed: number;
  bestRally: number;
  updatedAt: string;
}

const playersStore = new Map<string, StoredPlayer>();
const matchesStore = new Map<string, EloResult>();

function sortPlayers(): StoredPlayer[] {
  return Array.from(playersStore.values()).sort((a, b) => {
    if (b.elo !== a.elo) return b.elo - a.elo;
    if (b.wins !== a.wins) return b.wins - a.wins;
    return a.updatedAt.localeCompare(b.updatedAt);
  });
}

function toLeaderboardEntry(player: StoredPlayer, rank: number): LeaderboardEntry {
  return {
    rank,
    id: player.id,
    nickname: player.nickname,
    elo: player.elo,
    wins: player.wins,
    losses: player.losses,
    bestSpeed: player.bestSpeed,
    bestRally: player.bestRally,
  };
}

let peerSeq = 1;

type WsData =
  | { kind: 'legacy'; peer: SignalPeer }
  | { kind: 'room'; peerId: string; code: string }
  | { kind: 'matchmaking'; connId: string };

const server = Bun.serve<WsData>({
  hostname: '0.0.0.0',
  port: PORT,
  async fetch(req, srv) {
    const url = new URL(req.url);

    if (req.method === 'OPTIONS' && url.pathname.startsWith('/api/')) {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    // Allocate an online room code
    if (url.pathname === '/api/rooms' && req.method === 'POST') {
      const code = allocateOnlineRoom();
      return jsonResponse({ code }, 201);
    }

    // Leaderboard query
    if (url.pathname === '/api/leaderboard' && req.method === 'GET') {
      const playerId = sanitizePlayerId(url.searchParams.get('playerId'));
      const sorted = sortPlayers();
      const entries = sorted.slice(0, 25).map((p, idx) => toLeaderboardEntry(p, idx + 1));
      let self = playerId ? entries.find((e) => e.id === playerId) : undefined;
      if (playerId && !self) {
        const idx = sorted.findIndex((p) => p.id === playerId);
        if (idx >= 0) {
          self = toLeaderboardEntry(sorted[idx], idx + 1);
        }
      }
      const payload: LeaderboardResponse = self ? { entries, self } : { entries };
      return jsonResponse(payload);
    }

    // Match result & Elo update
    if (url.pathname === '/api/match-result' && req.method === 'POST') {
      let rawBody: unknown;
      try {
        rawBody = await req.json();
      } catch {
        return jsonResponse({ error: 'Invalid JSON body' }, 400);
      }

      const validated = validateMatchResult(rawBody);
      if (!validated.ok) {
        return jsonResponse({ error: validated.error }, 400);
      }
      const data = validated.data;

      const existing = matchesStore.get(data.matchId);
      if (existing) {
        return jsonResponse({ ...existing, duplicate: true });
      }

      const winnerPrev = playersStore.get(data.winner.id);
      const loserPrev = playersStore.get(data.loser.id);
      const eloResult = calculateElo(
        winnerPrev?.elo ?? STARTING_ELO,
        loserPrev?.elo ?? STARTING_ELO,
      );
      const nowIso = new Date().toISOString();

      matchesStore.set(data.matchId, eloResult);
      playersStore.set(data.winner.id, {
        id: data.winner.id,
        nickname: data.winner.nickname,
        elo: eloResult.winnerElo,
        wins: (winnerPrev?.wins ?? 0) + 1,
        losses: winnerPrev?.losses ?? 0,
        bestSpeed: Math.max(winnerPrev?.bestSpeed ?? 0, data.maxSpeed),
        bestRally: Math.max(winnerPrev?.bestRally ?? 0, data.longestRally),
        updatedAt: nowIso,
      });
      playersStore.set(data.loser.id, {
        id: data.loser.id,
        nickname: data.loser.nickname,
        elo: eloResult.loserElo,
        wins: loserPrev?.wins ?? 0,
        losses: (loserPrev?.losses ?? 0) + 1,
        bestSpeed: Math.max(loserPrev?.bestSpeed ?? 0, data.maxSpeed),
        bestRally: Math.max(loserPrev?.bestRally ?? 0, data.longestRally),
        updatedAt: nowIso,
      });

      return jsonResponse(eloResult);
    }

    // Room WebSocket endpoint (online-parity)
    if (url.pathname.startsWith('/ws/room/')) {
      const code = normalizeRoomCode(url.pathname.slice('/ws/room/'.length));
      if (!code) {
        return jsonResponse({ error: 'Invalid room code' }, 400);
      }
      const peerId = `r${peerSeq++}`;
      const upgraded = srv.upgrade(req, {
        data: { kind: 'room', peerId, code },
      });
      if (upgraded) return undefined;
      return new Response('WebSocket upgrade failed', { status: 400 });
    }

    // Quick matchmaking WebSocket endpoint
    if (url.pathname === '/ws/matchmaking') {
      const connId = crypto.randomUUID();
      const upgraded = srv.upgrade(req, {
        data: { kind: 'matchmaking', connId },
      });
      if (upgraded) return undefined;
      return new Response('WebSocket upgrade failed', { status: 400 });
    }

    // Legacy WebSocket signaling & fallback relay endpoint
    if (url.pathname === '/ws') {
      const id = `p${peerSeq++}`;
      const upgraded = srv.upgrade(req, {
        data: {
          kind: 'legacy',
          peer: {
            id,
            send: () => {},
          },
        },
      });
      if (upgraded) return undefined;
      return new Response('WebSocket upgrade failed', { status: 400 });
    }

    // LAN discovery metadata for instant QR code generation
    if (url.pathname === '/api/lan-info') {
      const lanIp = detectLanIpv4();
      const baseOrigin = `http://${lanIp}:${CLIENT_PORT}`;
      return jsonResponse({
        lanIp,
        port: CLIENT_PORT,
        signalingPort: PORT,
        baseOrigin,
        mode: 'lan',
        rooms: legacyRegistry.getRoomCount() + onlineRooms.size,
      });
    }

    // Production static asset serving from dist/
    if (isProd) {
      const safePath = url.pathname === '/' ? '/index.html' : url.pathname;
      const filePath = path.join(DIST_DIR, safePath);
      const file = Bun.file(filePath);
      if (await file.exists()) {
        if (safePath.endsWith('.webmanifest')) {
          return new Response(file, {
            headers: { 'Content-Type': 'application/manifest+json; charset=utf-8' },
          });
        }
        return new Response(file);
      }
      const fallback = Bun.file(path.join(DIST_DIR, 'index.html'));
      if (await fallback.exists()) {
        return new Response(fallback);
      }
    }

    return new Response('CHROMA COURT Signaling Server Online', {
      status: 200,
      headers: { 'Content-Type': 'text/plain' },
    });
  },
  websocket: {
    open(ws) {
      if (ws.data.kind === 'legacy') {
        ws.data.peer.send = (payload: string) => {
          ws.send(payload);
        };
      } else if (ws.data.kind === 'matchmaking') {
        matchmakerSockets.set(ws.data.connId, ws);
        safeSendJson(ws, {
          type: 'queue-status',
          waitingCount: matchmaker.getQueueCount(),
        });
      }
    },
    message(ws, raw) {
      if (typeof raw !== 'string') return;
      if (raw === 'ping') {
        ws.send('pong');
        return;
      }

      if (ws.data.kind === 'legacy') {
        let msg: ClientSignalMessage;
        try {
          msg = JSON.parse(raw) as ClientSignalMessage;
        } catch {
          return;
        }

        const peer = ws.data.peer;
        if (msg.type === 'create-room') {
          legacyRegistry.createRoom(peer);
        } else if (msg.type === 'join-room') {
          legacyRegistry.joinRoom(msg.code, peer, msg.role);
        } else if (
          msg.type === 'rtc-offer' ||
          msg.type === 'rtc-answer' ||
          msg.type === 'rtc-ice' ||
          msg.type === 'relay'
        ) {
          legacyRegistry.forwardToPartner(peer.id, msg);
        }
        return;
      }

      if (ws.data.kind === 'matchmaking') {
        let msg: MatchmakingClientMessage;
        try {
          msg = JSON.parse(raw) as MatchmakingClientMessage;
        } catch {
          return;
        }
        if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return;
        const result = matchmaker.handleMessage(ws.data.connId, msg);
        applyMatchmakerResult(result);
        return;
      }

      if (ws.data.kind === 'room') {
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(raw) as Record<string, unknown>;
        } catch {
          return;
        }
        if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return;

        const { peerId, code } = ws.data;

        if (msg.type === 'create-room') {
          disconnectOnlinePeer(peerId);
          const room = onlineRooms.get(code) ?? { code, host: null, guest: null };
          onlineRooms.set(code, room);
          room.host = {
            id: peerId,
            ws,
            player: sanitizePeerPlayer(msg.player),
          };
          onlinePeerRoom.set(peerId, code);
          safeSendJson(ws, { type: 'room-created', code });
          if (room.guest) {
            pairOnlineRoom(room);
          }
          return;
        }

        if (msg.type === 'join-room') {
          const requestedCode = normalizeRoomCode(typeof msg.code === 'string' ? msg.code : '');
          if (!requestedCode || requestedCode !== code) {
            safeSendJson(ws, { type: 'error', reason: 'invalid-code' });
            return;
          }
          const room = onlineRooms.get(code);
          if (!room) {
            safeSendJson(ws, { type: 'error', reason: 'not-found' });
            return;
          }
          if (room.guest && room.guest.id !== peerId) {
            safeSendJson(ws, { type: 'error', reason: 'room-full' });
            return;
          }
          disconnectOnlinePeer(peerId);
          room.guest = {
            id: peerId,
            ws,
            guestRole: msg.role === 'pad' ? 'pad' : 'screen',
            player: sanitizePeerPlayer(msg.player),
          };
          onlinePeerRoom.set(peerId, code);
          onlineRooms.set(code, room);
          if (room.host) {
            pairOnlineRoom(room);
          }
          return;
        }

        if (
          msg.type === 'rtc-offer' ||
          msg.type === 'rtc-answer' ||
          msg.type === 'rtc-ice' ||
          msg.type === 'relay'
        ) {
          const room = onlineRooms.get(code);
          if (!room) return;
          const target = room.host?.id === peerId ? room.guest : room.host;
          if (!target) return;
          try {
            target.ws.send(raw);
          } catch {
            // Peer closed before write
          }
        }
      }
    },
    close(ws) {
      if (ws.data.kind === 'legacy') {
        legacyRegistry.disconnect(ws.data.peer.id);
      } else if (ws.data.kind === 'room') {
        disconnectOnlinePeer(ws.data.peerId);
      } else if (ws.data.kind === 'matchmaking') {
        matchmakerSockets.delete(ws.data.connId);
        const result = matchmaker.disconnect(ws.data.connId);
        applyMatchmakerResult(result);
      }
    },
  },
});

const lanIp = detectLanIpv4();
console.log(
  `[CHROMA COURT] Signaling server listening on http://0.0.0.0:${server.port} (LAN: http://${lanIp}:${CLIENT_PORT})`,
);
