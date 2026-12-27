import os from 'node:os';
import path from 'node:path';
import {
  LanRoomRegistry,
  type ClientSignalMessage,
  type SignalPeer,
} from '../src/net/SignalingProtocol';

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

const registry = new LanRoomRegistry();
let peerSeq = 1;

interface WsData {
  peer: SignalPeer;
}

const server = Bun.serve<WsData>({
  hostname: '0.0.0.0',
  port: PORT,
  async fetch(req, srv) {
    const url = new URL(req.url);

    // WebSocket signaling & fallback relay endpoint
    if (url.pathname === '/ws') {
      const id = `p${peerSeq++}`;
      const upgraded = srv.upgrade(req, {
        data: {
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
      return Response.json(
        {
          lanIp,
          port: CLIENT_PORT,
          signalingPort: PORT,
          baseOrigin,
          rooms: registry.getRoomCount(),
        },
        {
          headers: { 'Access-Control-Allow-Origin': '*' },
        },
      );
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

    return new Response('CHROMA COURT LAN Signaling Server Online', {
      status: 200,
      headers: { 'Content-Type': 'text/plain' },
    });
  },
  websocket: {
    open(ws) {
      ws.data.peer.send = (payload: string) => {
        ws.send(payload);
      };
    },
    message(ws, raw) {
      if (typeof raw !== 'string') return;
      let msg: ClientSignalMessage;
      try {
        msg = JSON.parse(raw) as ClientSignalMessage;
      } catch {
        return;
      }

      const peer = ws.data.peer;
      if (msg.type === 'create-room') {
        registry.createRoom(peer);
      } else if (msg.type === 'join-room') {
        registry.joinRoom(msg.code, peer, msg.role);
      } else if (
        msg.type === 'rtc-offer' ||
        msg.type === 'rtc-answer' ||
        msg.type === 'rtc-ice' ||
        msg.type === 'relay'
      ) {
        registry.forwardToPartner(peer.id, msg);
      }
    },
    close(ws) {
      registry.disconnect(ws.data.peer.id);
    },
  },
});

const lanIp = detectLanIpv4();
console.log(
  `[CHROMA COURT] Signaling server listening on http://0.0.0.0:${server.port} (LAN: http://${lanIp}:${CLIENT_PORT})`,
);
