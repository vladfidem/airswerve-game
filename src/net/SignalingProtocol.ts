import type { GameEvent, GameSnapshot, PlayerInput } from '../game/types';

export type GuestRole = 'pad' | 'screen';

export interface PeerPlayerInfo {
  id?: string;
  nickname: string;
  elo: number;
}

export interface SignalPeer {
  id: string;
  send(payload: string): void;
}

export type ClientSignalMessage =
  | { type: 'create-room'; player?: PeerPlayerInfo }
  | { type: 'join-room'; code: string; role: GuestRole; player?: PeerPlayerInfo }
  | { type: 'rtc-offer'; sdp: string }
  | { type: 'rtc-answer'; sdp: string }
  | { type: 'rtc-ice'; candidate: string }
  | { type: 'relay'; packet: WirePacket };

export type ServerSignalMessage =
  | { type: 'room-created'; code: string }
  | {
      type: 'joined';
      code: string;
      role: GuestRole;
      matchToken?: string;
      opponent?: PeerPlayerInfo;
    }
  | {
      type: 'peer-joined';
      role: GuestRole;
      matchToken?: string;
      opponent?: PeerPlayerInfo;
    }
  | { type: 'peer-left' }
  | { type: 'error'; reason: 'not-found' | 'room-full' | 'invalid-code' }
  | { type: 'rtc-offer'; sdp: string }
  | { type: 'rtc-answer'; sdp: string }
  | { type: 'rtc-ice'; candidate: string }
  | { type: 'relay'; packet: WirePacket };

export type WirePacket =
  | { t: 'in'; input: PlayerInput; seq: number; ts: number }
  | { t: 'snap'; snapshot: GameSnapshot; events: GameEvent[]; ts: number }
  | {
      t: 'pad-hud';
      status: GameSnapshot['status'];
      scoreText: string;
      ballInZone: boolean;
      waveReady: number;
      hitPulse: boolean;
      ts: number;
    }
  | { t: 'ping'; ts: number }
  | { t: 'pong'; ts: number }
  | { t: 'rematch-vote'; ready: boolean }
  | {
      t: 'elo-update';
      matchId: string;
      winnerElo: number;
      loserElo: number;
      winnerDelta: number;
      loserDelta: number;
      winnerId?: string;
      loserId?: string;
    };

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function createMatchToken(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `m-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function generateRoomCode(): string {
  let code = '';
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(4);
    crypto.getRandomValues(bytes);
    for (let i = 0; i < 4; i++) {
      code += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
    }
    return code;
  }
  for (let i = 0; i < 4; i++) {
    code += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
  }
  return code;
}

export function normalizeRoomCode(raw: string): string | null {
  const cleaned = raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (cleaned.length !== 4) return null;
  return cleaned;
}

interface RoomRecord {
  code: string;
  host: SignalPeer;
  hostPlayer?: PeerPlayerInfo;
  guest: SignalPeer | null;
  guestRole: GuestRole | null;
  guestPlayer?: PeerPlayerInfo;
  matchToken?: string;
}

export class LanRoomRegistry {
  private readonly rooms = new Map<string, RoomRecord>();
  private readonly peerToRoom = new Map<string, string>();

  createRoom(host: SignalPeer, hostPlayer?: PeerPlayerInfo): string {
    this.disconnect(host.id);
    let code = generateRoomCode();
    while (this.rooms.has(code)) {
      code = generateRoomCode();
    }
    this.rooms.set(code, {
      code,
      host,
      hostPlayer,
      guest: null,
      guestRole: null,
    });
    this.peerToRoom.set(host.id, code);
    this.sendJson(host, { type: 'room-created', code });
    return code;
  }

  joinRoom(
    rawCode: string,
    guest: SignalPeer,
    role: GuestRole,
    guestPlayer?: PeerPlayerInfo,
  ): { ok: true; code: string; matchToken: string } | { ok: false; reason: 'not-found' | 'room-full' | 'invalid-code' } {
    const code = normalizeRoomCode(rawCode);
    if (!code) {
      this.sendJson(guest, { type: 'error', reason: 'invalid-code' });
      return { ok: false, reason: 'invalid-code' };
    }
    const room = this.rooms.get(code);
    if (!room) {
      this.sendJson(guest, { type: 'error', reason: 'not-found' });
      return { ok: false, reason: 'not-found' };
    }
    if (room.guest && room.guest.id !== guest.id) {
      this.sendJson(guest, { type: 'error', reason: 'room-full' });
      return { ok: false, reason: 'room-full' };
    }

    this.disconnect(guest.id);
    const matchToken = createMatchToken();
    room.guest = guest;
    room.guestRole = role;
    room.guestPlayer = guestPlayer;
    room.matchToken = matchToken;
    this.peerToRoom.set(guest.id, code);

    this.sendJson(guest, {
      type: 'joined',
      code,
      role,
      matchToken,
      ...(room.hostPlayer ? { opponent: room.hostPlayer } : {}),
    });
    this.sendJson(room.host, {
      type: 'peer-joined',
      role,
      matchToken,
      ...(guestPlayer ? { opponent: guestPlayer } : {}),
    });
    return { ok: true, code, matchToken };
  }

  forwardToPartner(senderId: string, msg: ServerSignalMessage): boolean {
    const code = this.peerToRoom.get(senderId);
    if (!code) return false;
    const room = this.rooms.get(code);
    if (!room) return false;

    const target = room.host.id === senderId ? room.guest : room.host;
    if (!target) return false;
    this.sendJson(target, msg);
    return true;
  }

  disconnect(peerId: string): void {
    const code = this.peerToRoom.get(peerId);
    if (!code) return;
    this.peerToRoom.delete(peerId);
    const room = this.rooms.get(code);
    if (!room) return;

    if (room.host.id === peerId) {
      if (room.guest) {
        this.sendJson(room.guest, { type: 'peer-left' });
        this.peerToRoom.delete(room.guest.id);
      }
      this.rooms.delete(code);
    } else if (room.guest?.id === peerId) {
      room.guest = null;
      room.guestRole = null;
      this.sendJson(room.host, { type: 'peer-left' });
    }
  }

  getRoomCount(): number {
    return this.rooms.size;
  }

  private sendJson(peer: SignalPeer, msg: ServerSignalMessage): void {
    try {
      peer.send(JSON.stringify(msg));
    } catch {
      // Peer socket closed before write
    }
  }
}
