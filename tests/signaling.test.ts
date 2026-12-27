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

    // Forward elo-update packet from host to guest
    registry.forwardToPartner(hostPeer.id, {
      type: 'relay',
      packet: {
        t: 'elo-update',
        matchId: 'match-1',
        winnerElo: 1016,
        loserElo: 984,
        winnerDelta: 16,
        loserDelta: -16,
        winnerId: 'h1',
        loserId: 'g1',
      },
    });
    expect(
      sentGuest.some(
        (m: any) =>
          m.type === 'relay' &&
          m.packet?.t === 'elo-update' &&
          m.packet.winnerElo === 1016 &&
          m.packet.loserDelta === -16,
      ),
    ).toBe(true);

    // Disconnect guest notifies host
    registry.disconnect(guestPeer.id);
    expect(sentHost.some((m: any) => m.type === 'peer-left')).toBe(true);
  });

  it('passes matchToken and opponent player info on joined and peer-joined', () => {
    const registry = new LanRoomRegistry();
    const sentHost: any[] = [];
    const sentGuest: any[] = [];

    const hostPeer = { id: 'h1', send: (msg: string) => sentHost.push(JSON.parse(msg)) };
    const guestPeer = { id: 'g1', send: (msg: string) => sentGuest.push(JSON.parse(msg)) };

    const hostInfo = { id: 'h1', nickname: 'Volt', elo: 1120 };
    const guestInfo = { id: 'g1', nickname: 'Pulse', elo: 1080 };

    const code = registry.createRoom(hostPeer, hostInfo);
    const joined = registry.joinRoom(code, guestPeer, 'screen', guestInfo);
    expect(joined.ok).toBe(true);
    if (!joined.ok) return;

    const joinedMsg = sentGuest.find((m) => m.type === 'joined');
    const peerJoinedMsg = sentHost.find((m) => m.type === 'peer-joined');
    expect(joinedMsg?.matchToken).toBe(joined.matchToken);
    expect(joinedMsg?.opponent).toEqual(hostInfo);
    expect(peerJoinedMsg?.matchToken).toBe(joined.matchToken);
    expect(peerJoinedMsg?.opponent).toEqual(guestInfo);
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

describe('LanTransport online routing, STUN & fallback', () => {
  class FakeWebSocket {
    static OPEN = 1;
    static instances: FakeWebSocket[] = [];
    readyState = 0;
    url: string;
    sent: unknown[] = [];
    onopen: (() => void) | null = null;
    onerror: (() => void) | null = null;
    onmessage: ((ev: { data: string }) => void) | null = null;
    onclose: (() => void) | null = null;

    constructor(url: string) {
      this.url = url;
      FakeWebSocket.instances.push(this);
    }

    send(raw: string): void {
      this.sent.push(JSON.parse(raw));
    }

    close(): void {
      this.readyState = 3;
      this.onclose?.();
    }

    triggerOpen(): void {
      this.readyState = FakeWebSocket.OPEN;
      this.onopen?.();
    }

    triggerError(): void {
      this.readyState = 3;
      this.onerror?.();
      this.onclose?.();
    }

    triggerMessage(msg: unknown): void {
      this.onmessage?.({ data: JSON.stringify(msg) });
    }
  }

  function installBrowserMocks() {
    const origWindow = (globalThis as any).window;
    const origWs = (globalThis as any).WebSocket;
    const origFetch = globalThis.fetch;
    const origRtc = (globalThis as any).RTCPeerConnection;

    FakeWebSocket.instances = [];
    (globalThis as any).window = {
      location: { protocol: 'https:', host: 'chroma.example', origin: 'https://chroma.example', hostname: 'chroma.example', port: '' },
      setInterval,
      clearInterval,
    };
    (globalThis as any).WebSocket = FakeWebSocket;

    return () => {
      (globalThis as any).window = origWindow;
      (globalThis as any).WebSocket = origWs;
      globalThis.fetch = origFetch;
      (globalThis as any).RTCPeerConnection = origRtc;
    };
  }

  it('allocates a room via POST /api/rooms and connects to /ws/room/:code', async () => {
    const restore = installBrowserMocks();
    try {
      const { LanTransport } = await import('../src/net/LanTransport');
      globalThis.fetch = (async (url: string, init?: RequestInit) => {
        expect(url).toBe('/api/rooms');
        expect(init?.method).toBe('POST');
        return new Response(JSON.stringify({ code: 'ab2k' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as typeof fetch;

      const joinedEvents: Array<{ role: string; token?: string; opponent?: unknown }> = [];
      const transport = new LanTransport({
        onPeerJoined: (role, matchToken, opponent) => {
          joinedEvents.push({ role, token: matchToken, opponent });
        },
      });

      const hostPromise = transport.hostRoom(undefined, { id: 'p1', nickname: 'Neo', elo: 1050 });
      await new Promise((r) => setTimeout(r, 0));
      expect(FakeWebSocket.instances.length).toBe(1);
      expect(FakeWebSocket.instances[0].url).toBe('wss://chroma.example/ws/room/AB2K');
      FakeWebSocket.instances[0].triggerOpen();
      await hostPromise;

      expect(FakeWebSocket.instances[0].sent[0]).toEqual({
        type: 'create-room',
        player: { id: 'p1', nickname: 'Neo', elo: 1050 },
      });

      FakeWebSocket.instances[0].triggerMessage({
        type: 'peer-joined',
        role: 'screen',
        matchToken: 'tok-99',
        opponent: { id: 'p2', nickname: 'Ace', elo: 1020 },
      });
      expect(joinedEvents).toEqual([
        { role: 'screen', token: 'tok-99', opponent: { id: 'p2', nickname: 'Ace', elo: 1020 } },
      ]);
      transport.dispose();
    } finally {
      restore();
    }
  });

  it('connects directly to /ws/room/:existingCode without POST /api/rooms when hosting matchmaking room', async () => {
    const restore = installBrowserMocks();
    try {
      const { LanTransport } = await import('../src/net/LanTransport');
      let fetchCalled = false;
      globalThis.fetch = (async () => {
        fetchCalled = true;
        return new Response('{}', { status: 500 });
      }) as unknown as typeof fetch;

      const transport = new LanTransport({});
      const hostPromise = transport.hostRoom('QWER', { id: 'p1', nickname: 'Host', elo: 1200 });
      expect(FakeWebSocket.instances[0].url).toBe('wss://chroma.example/ws/room/QWER');
      FakeWebSocket.instances[0].triggerOpen();
      await hostPromise;

      expect(fetchCalled).toBe(false);
      expect(FakeWebSocket.instances[0].sent[0]).toEqual({
        type: 'create-room',
        player: { id: 'p1', nickname: 'Host', elo: 1200 },
      });
      transport.dispose();
    } finally {
      restore();
    }
  });

  it('falls back to /ws when POST /api/rooms fails or room socket errors on join', async () => {
    const restore = installBrowserMocks();
    try {
      const { LanTransport } = await import('../src/net/LanTransport');
      globalThis.fetch = (async () => new Response('nope', { status: 503 })) as unknown as typeof fetch;

      const errors: string[] = [];
      const hostTransport = new LanTransport({ onError: (r) => errors.push(r) });
      const hostPromise = hostTransport.hostRoom();
      await new Promise((r) => setTimeout(r, 0));
      expect(FakeWebSocket.instances[0].url).toBe('wss://chroma.example/ws');
      FakeWebSocket.instances[0].triggerOpen();
      await hostPromise;
      expect(errors).toEqual([]);
      hostTransport.dispose();

      // Join fallback from /ws/room/:code -> /ws
      const joinedCalls: Array<{ code: string; role: string; token?: string; opponent?: unknown }> = [];
      const guestTransport = new LanTransport({
        onError: (r) => errors.push(r),
        onJoined: (code, role, matchToken, opponent) => {
          joinedCalls.push({ code, role, token: matchToken, opponent });
        },
      });
      const joinPromise = guestTransport.joinRoom('CD34', 'screen', {
        id: 'g1',
        nickname: 'Guest',
        elo: 990,
      });
      expect(FakeWebSocket.instances[1].url).toBe('wss://chroma.example/ws/room/CD34');
      FakeWebSocket.instances[1].triggerError();
      await new Promise((r) => setTimeout(r, 0));
      expect(FakeWebSocket.instances[2].url).toBe('wss://chroma.example/ws');
      FakeWebSocket.instances[2].triggerOpen();
      await joinPromise;

      expect(errors).toEqual([]);
      expect(FakeWebSocket.instances[2].sent[0]).toEqual({
        type: 'join-room',
        code: 'CD34',
        role: 'screen',
        player: { id: 'g1', nickname: 'Guest', elo: 990 },
      });

      FakeWebSocket.instances[2].triggerMessage({
        type: 'joined',
        code: 'CD34',
        role: 'screen',
        matchToken: 'tok-77',
        opponent: { id: 'h1', nickname: 'Host', elo: 1000 },
      });
      expect(joinedCalls).toEqual([
        {
          code: 'CD34',
          role: 'screen',
          token: 'tok-77',
          opponent: { id: 'h1', nickname: 'Host', elo: 1000 },
        },
      ]);
      guestTransport.dispose();
    } finally {
      restore();
    }
  });

  it('configures Cloudflare STUN server on RTCPeerConnection', async () => {
    const restore = installBrowserMocks();
    try {
      let capturedConfig: RTCConfiguration | undefined;
      class CapturingRtc {
        connectionState = 'new';
        remoteDescription = null;
        onicecandidate = null;
        onconnectionstatechange = null;
        ondatachannel = null;
        constructor(config?: RTCConfiguration) {
          capturedConfig = config;
        }
        createDataChannel() {
          return { onopen: null, onclose: null, onmessage: null, close() {} };
        }
        async createOffer() {
          return { type: 'offer', sdp: 'v=0' };
        }
        async setLocalDescription() {}
        close() {}
      }
      (globalThis as any).RTCPeerConnection = CapturingRtc;

      const { LanTransport } = await import('../src/net/LanTransport');
      const transport = new LanTransport({});
      const hostPromise = transport.hostRoom('STUN');
      FakeWebSocket.instances[0].triggerOpen();
      await hostPromise;
      FakeWebSocket.instances[0].triggerMessage({ type: 'peer-joined', role: 'screen' });
      await new Promise((r) => setTimeout(r, 0));

      expect(capturedConfig?.iceServers).toEqual([
        { urls: 'stun:stun.cloudflare.com:3478' },
      ]);
      transport.dispose();
    } finally {
      restore();
    }
  });
});

describe('MatchmakingClient', () => {
  class FakeMatchWs {
    static OPEN = 1;
    static instances: FakeMatchWs[] = [];
    readyState = 0;
    url: string;
    sent: unknown[] = [];
    onopen: (() => void) | null = null;
    onerror: (() => void) | null = null;
    onmessage: ((ev: { data: string }) => void) | null = null;
    onclose: (() => void) | null = null;

    constructor(url: string) {
      this.url = url;
      FakeMatchWs.instances.push(this);
    }
    send(raw: string) {
      this.sent.push(JSON.parse(raw));
    }
    close() {
      this.readyState = 3;
      this.onclose?.();
    }
    triggerOpen() {
      this.readyState = FakeMatchWs.OPEN;
      this.onopen?.();
    }
    triggerMessage(msg: unknown) {
      this.onmessage?.({ data: JSON.stringify(msg) });
    }
  }

  it('handles full queue-join -> match-found -> match-accept -> match-ready and cancel flows', async () => {
    const origWindow = (globalThis as any).window;
    const origWs = (globalThis as any).WebSocket;
    FakeMatchWs.instances = [];
    (globalThis as any).window = {
      location: { protocol: 'http:', host: 'localhost:5173' },
    };
    (globalThis as any).WebSocket = FakeMatchWs;

    try {
      const { MatchmakingClient } = await import('../src/net/MatchmakingClient');
      const events: unknown[] = [];
      const states: string[] = [];

      const client = new MatchmakingClient({
        onQueueStatus: (waitingCount) => events.push({ type: 'queue-status', waitingCount }),
        onMatchFound: (msg) => events.push({ type: 'match-found', ...msg }),
        onMatchAccepted: (msg) => events.push({ type: 'match-accepted', ...msg }),
        onMatchReady: (msg) => events.push({ type: 'match-ready', ...msg }),
        onMatchCancelled: (msg) => events.push({ type: 'match-cancelled', ...msg }),
        onStateChange: (s) => states.push(s),
      });

      const joinPromise = client.joinQueue({ playerId: 'p1', nickname: 'Volt', elo: 1010 });
      expect(FakeMatchWs.instances[0].url).toBe('ws://localhost:5173/ws/matchmaking');
      FakeMatchWs.instances[0].triggerOpen();
      await joinPromise;

      const ws = FakeMatchWs.instances[0];
      expect(ws.sent[0]).toEqual({
        type: 'queue-join',
        playerId: 'p1',
        nickname: 'Volt',
        elo: 1010,
      });
      expect(client.getState()).toBe('queued');

      ws.triggerMessage({ type: 'queue-status', waitingCount: 2 });
      ws.triggerMessage({
        type: 'match-found',
        matchId: 'm-1',
        opponent: { nickname: 'Nova', elo: 1040 },
        expiresInSec: 15,
      });
      expect(client.getState()).toBe('match-found');

      client.acceptMatch('m-1');
      expect(client.getState()).toBe('accepted');
      expect(ws.sent[1]).toEqual({ type: 'match-accept', matchId: 'm-1' });

      ws.triggerMessage({ type: 'match-accepted', matchId: 'm-1', acceptedCount: 1 });
      ws.triggerMessage({
        type: 'match-ready',
        matchId: 'm-1',
        roomCode: 'M9K2',
        role: 'host',
        opponent: { nickname: 'Nova', elo: 1040 },
      });
      expect(client.getState()).toBe('ready');

      ws.triggerMessage({
        type: 'match-cancelled',
        matchId: 'm-2',
        reason: 'timeout',
        requeued: true,
      });
      expect(client.getState()).toBe('queued');

      client.declineMatch('m-3');
      expect(ws.sent[2]).toEqual({ type: 'match-decline', matchId: 'm-3' });
      expect(client.getState()).toBe('idle');

      client.leaveQueue();
      expect(ws.sent[3]).toEqual({ type: 'queue-leave' });

      expect(events).toEqual([
        { type: 'queue-status', waitingCount: 2 },
        { type: 'match-found', matchId: 'm-1', opponent: { nickname: 'Nova', elo: 1040 }, expiresInSec: 15 },
        { type: 'match-accepted', matchId: 'm-1', acceptedCount: 1 },
        {
          type: 'match-ready',
          matchId: 'm-1',
          roomCode: 'M9K2',
          role: 'host',
          opponent: { nickname: 'Nova', elo: 1040 },
        },
        { type: 'match-cancelled', matchId: 'm-2', reason: 'timeout', requeued: true },
      ]);
      expect(states).toContain('connecting');
      client.dispose();
    } finally {
      (globalThis as any).window = origWindow;
      (globalThis as any).WebSocket = origWs;
    }
  });
});
