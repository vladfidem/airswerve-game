import { describe, expect, it } from 'vitest';
import {
  LanRoomRegistry,
  generateRoomCode,
  normalizeRoomCode,
} from '../src/net/SignalingProtocol';

describe('LAN SignalingProtocol & RoomRegistry', () => {
  it('generates readable 4-character codes without ambiguous glyphs', () => {
    for (let i = 0; i < 30; i++) {
      const code = generateRoomCode();
      expect(code).toMatch(/^[A-HJ-NP-Z2-9]{4}$/);
    }
    expect(normalizeRoomCode(' ab2k ')).toBe('AB2K');
    expect(normalizeRoomCode('123')).toBeNull();
  });

  it('pairs a host and guest peer, forwards WebRTC signaling, and cleans up on disconnect', () => {
    const registry = new LanRoomRegistry();
    const sentHost: unknown[] = [];
    const sentGuest: unknown[] = [];

    const hostPeer = { id: 'h1', send: (msg: string) => sentHost.push(JSON.parse(msg)) };
    const guestPeer = { id: 'g1', send: (msg: string) => sentGuest.push(JSON.parse(msg)) };

    const code = registry.createRoom(hostPeer, 'coop');
    expect(code.length).toBe(4);

    const joined = registry.joinRoom(code, guestPeer, 'pad');
    expect(joined.ok).toBe(true);
    expect(sentHost.some((m: any) => m.type === 'peer-joined' && m.role === 'pad')).toBe(true);
    expect(sentGuest.some((m: any) => m.type === 'joined' && m.code === code)).toBe(true);

    // Forward WebRTC SDP offer from host to guest
    registry.forwardToPartner(hostPeer.id, { type: 'rtc-offer', sdp: 'v=0...' });
    expect(sentGuest.some((m: any) => m.type === 'rtc-offer' && m.sdp === 'v=0...')).toBe(true);

    // Disconnect guest notifies host
    registry.disconnect(guestPeer.id);
    expect(sentHost.some((m: any) => m.type === 'peer-left')).toBe(true);
  });

  it('rejects joining an unknown or full room cleanly', () => {
    const registry = new LanRoomRegistry();
    const noop = (id: string) => ({ id, send: () => {} });

    expect(registry.joinRoom('ZZZZ', noop('g1'), 'screen').ok).toBe(false);

    const code = registry.createRoom(noop('h1'), 'versus');
    expect(registry.joinRoom(code, noop('g1'), 'screen').ok).toBe(true);
    expect(registry.joinRoom(code, noop('g2'), 'pad').ok).toBe(false);
  });
});
