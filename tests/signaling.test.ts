import { describe, expect, it } from 'vitest';
import {
  LanRoomRegistry,
  generateRoomCode,
  normalizeRoomCode,
  type WirePacket,
} from '../src/net/SignalingProtocol';

describe('LAN SignalingProtocol & RoomRegistry (Gravity Tennis)', () => {
  it('generates readable 4-character codes without ambiguous glyphs', () => {
    for (let i = 0; i < 30; i++) {
      const code = generateRoomCode();
      expect(code).toMatch(/^[A-HJ-NP-Z2-9]{4}$/);
    }
    expect(normalizeRoomCode(' ab2k ')).toBe('AB2K');
    expect(normalizeRoomCode('123')).toBeNull();
  });

  it('pairs a host and guest peer, forwards WebRTC signaling & Gravity Tennis pad-hud packets, and cleans up on disconnect', () => {
    const registry = new LanRoomRegistry();
    const sentHost: unknown[] = [];
    const sentGuest: unknown[] = [];

    const hostPeer = { id: 'h1', send: (msg: string) => sentHost.push(JSON.parse(msg)) };
    const guestPeer = { id: 'g1', send: (msg: string) => sentGuest.push(JSON.parse(msg)) };

    const code = registry.createRoom(hostPeer);
    expect(code.length).toBe(4);
    expect(sentHost.some((m: any) => m.type === 'room-created' && m.code === code)).toBe(true);

    const joined = registry.joinRoom(code, guestPeer, 'pad');
    expect(joined.ok).toBe(true);
    expect(sentHost.some((m: any) => m.type === 'peer-joined' && m.role === 'pad')).toBe(true);
    expect(sentGuest.some((m: any) => m.type === 'joined' && m.code === code && m.role === 'pad')).toBe(true);

    // Forward WebRTC SDP offer from host to guest
    registry.forwardToPartner(hostPeer.id, { type: 'rtc-offer', sdp: 'v=0...' });
    expect(sentGuest.some((m: any) => m.type === 'rtc-offer' && m.sdp === 'v=0...')).toBe(true);

    // Forward pad-hud telemetry packet with Gravity Tennis fields
    const hudPacket: WirePacket = {
      t: 'pad-hud',
      status: 'playing',
      scoreText: '3 : 2',
      ballInZone: true,
      waveReady: 1,
      hitPulse: true,
      ts: 1234,
    };
    expect(registry.forwardToPartner(hostPeer.id, { type: 'relay', packet: hudPacket })).toBe(true);
    expect(
      sentGuest.some(
        (m: any) =>
          m.type === 'relay' &&
          m.packet?.t === 'pad-hud' &&
          m.packet.ballInZone === true &&
          m.packet.waveReady === 1 &&
          m.packet.scoreText === '3 : 2',
      ),
    ).toBe(true);

    // Forward PlayerInput { moveX, moveY, smash, wave } from phone pad to host
    const inPacket: WirePacket = {
      t: 'in',
      input: { moveX: 0.4, moveY: -0.8, smash: true, wave: false },
      seq: 7,
      ts: 1250,
    };
    expect(registry.forwardToPartner(guestPeer.id, { type: 'relay', packet: inPacket })).toBe(true);
    expect(
      sentHost.some(
        (m: any) =>
          m.type === 'relay' &&
          m.packet?.t === 'in' &&
          m.packet.input.smash === true &&
          m.packet.input.wave === false,
      ),
    ).toBe(true);

    // Forward synchronous rematch vote packet from guest to host
    registry.forwardToPartner(guestPeer.id, {
      type: 'relay',
      packet: { t: 'rematch-vote', ready: true },
    });
    expect(
      sentHost.some((m: any) => m.type === 'relay' && m.packet?.t === 'rematch-vote' && m.packet?.ready === true),
    ).toBe(true);

    // Disconnect guest notifies host
    registry.disconnect(guestPeer.id);
    expect(sentHost.some((m: any) => m.type === 'peer-left')).toBe(true);
  });

  it('rejects joining an unknown or full room cleanly', () => {
    const registry = new LanRoomRegistry();
    const noop = (id: string) => ({ id, send: () => {} });

    expect(registry.joinRoom('ZZZZ', noop('g1'), 'screen').ok).toBe(false);

    const code = registry.createRoom(noop('h1'));
    expect(registry.joinRoom(code, noop('g1'), 'screen').ok).toBe(true);
    expect(registry.joinRoom(code, noop('g2'), 'pad').ok).toBe(false);
  });

  it('buffers early rtc-ice candidates until setRemoteDescription resolves', async () => {
    const { LanTransport } = await import('../src/net/LanTransport');
    const addedCandidates: RTCIceCandidateInit[] = [];
    let resolveRemoteDesc!: () => void;

    class FakePeerConnection {
      remoteDescription: RTCSessionDescriptionInit | null = null;
      onicecandidate: ((ev: { candidate: null }) => void) | null = null;
      onconnectionstatechange: (() => void) | null = null;
      ondatachannel: ((ev: { channel: unknown }) => void) | null = null;
      connectionState = 'new';

      async setRemoteDescription(desc: RTCSessionDescriptionInit): Promise<void> {
        await new Promise<void>((resolve) => {
          resolveRemoteDesc = () => {
            this.remoteDescription = desc;
            resolve();
          };
        });
      }

      async createAnswer(): Promise<RTCSessionDescriptionInit> {
        return { type: 'answer', sdp: 'v=0-answer' };
      }

      async setLocalDescription(_desc: RTCSessionDescriptionInit): Promise<void> {}

      async addIceCandidate(cand: RTCIceCandidateInit): Promise<void> {
        if (!this.remoteDescription) {
          throw new Error('InvalidStateError: remoteDescription not set');
        }
        addedCandidates.push(cand);
      }

      close(): void {}
    }

    const origRtc = globalThis.RTCPeerConnection;
    (globalThis as unknown as { RTCPeerConnection: unknown }).RTCPeerConnection = FakePeerConnection;

    try {
      const transport = new LanTransport({});
      const handleSignal = (transport as unknown as {
        handleSignal: (msg: unknown) => Promise<void>;
      }).handleSignal.bind(transport);

      const offerPromise = handleSignal({ type: 'rtc-offer', sdp: 'v=0-offer' });
      // Candidate arrives before setRemoteDescription finishes
      await handleSignal({
        type: 'rtc-ice',
        candidate: JSON.stringify({ candidate: 'candidate:1 1 udp 1 127.0.0.1 5000 typ host' }),
      });
      expect(addedCandidates.length).toBe(0);

      resolveRemoteDesc();
      await offerPromise;

      expect(addedCandidates.length).toBe(1);
      expect(addedCandidates[0]?.candidate).toContain('127.0.0.1');
      transport.dispose();
    } finally {
      (globalThis as unknown as { RTCPeerConnection: unknown }).RTCPeerConnection = origRtc;
    }
  });
});
