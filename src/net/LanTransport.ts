import type {
  ClientSignalMessage,
  GuestRole,
  ServerSignalMessage,
  WirePacket,
} from './SignalingProtocol';

export type TransportChannel = 'none' | 'ws-relay' | 'webrtc';

export interface LanTransportCallbacks {
  onRoomCreated?: (code: string) => void;
  onJoined?: (code: string, role: GuestRole) => void;
  onPeerJoined?: (role: GuestRole) => void;
  onPeerLeft?: () => void;
  onTransportChange?: (channel: TransportChannel) => void;
  onPacket?: (packet: WirePacket) => void;
  onError?: (reason: string) => void;
  onLatency?: (rttMs: number) => void;
}

export interface LanInfo {
  lanIp: string;
  port: number;
  baseOrigin: string;
}

export async function fetchLanInfo(): Promise<LanInfo> {
  try {
    const res = await fetch('/api/lan-info');
    if (res.ok) {
      return (await res.json()) as LanInfo;
    }
  } catch {
    // Fallback to current window origin
  }
  const loc = window.location;
  return {
    lanIp: loc.hostname,
    port: Number(loc.port || (loc.protocol === 'https:' ? 443 : 80)),
    baseOrigin: loc.origin,
  };
}

/**
 * Low-latency LAN transport using WebRTC DataChannels (P2P directly between LAN devices)
 * bootstrapped by the local Bun WebSocket signaling server, with automatic WS relay fallback.
 */
export class LanTransport {
  private ws: WebSocket | null = null;
  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private readonly callbacks: LanTransportCallbacks;
  private isHost = false;
  private peerConnected = false;
  private channel: TransportChannel = 'none';
  private pingTimer: number | null = null;
  private pendingRemoteIce: RTCIceCandidateInit[] = [];
  private closed = false;

  constructor(callbacks: LanTransportCallbacks) {
    this.callbacks = callbacks;
  }

  getChannel(): TransportChannel {
    return this.channel;
  }

  isPeerConnected(): boolean {
    return this.peerConnected;
  }

  async hostRoom(): Promise<void> {
    this.isHost = true;
    await this.openSignalingSocket();
    this.sendSignal({ type: 'create-room' });
  }

  async joinRoom(code: string, role: GuestRole): Promise<void> {
    this.isHost = false;
    await this.openSignalingSocket();
    this.sendSignal({ type: 'join-room', code, role });
  }

  sendPacket(packet: WirePacket): void {
    if (this.dc && this.dc.readyState === 'open') {
      try {
        this.dc.send(JSON.stringify(packet));
        return;
      } catch {
        // Fall through to WS relay
      }
    }
    if (this.peerConnected && this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.sendSignal({ type: 'relay', packet });
    }
  }

  private openSignalingSocket(): Promise<void> {
    return new Promise((resolve, reject) => {
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${proto}//${window.location.host}/ws`;
      const ws = new WebSocket(wsUrl);
      this.ws = ws;

      ws.onopen = () => resolve();
      ws.onerror = () => {
        this.callbacks.onError?.('ws-error');
        reject(new Error('WebSocket signaling connection failed'));
      };
      ws.onmessage = (ev) => {
        if (typeof ev.data !== 'string') return;
        let msg: ServerSignalMessage;
        try {
          msg = JSON.parse(ev.data) as ServerSignalMessage;
        } catch {
          return;
        }
        void this.handleSignal(msg);
      };
      ws.onclose = () => {
        if (!this.closed) {
          this.peerConnected = false;
          this.updateChannel('none');
          this.callbacks.onPeerLeft?.();
        }
      };
    });
  }

  private sendSignal(msg: ClientSignalMessage): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    }
  }

  private async handleSignal(msg: ServerSignalMessage): Promise<void> {
    if (msg.type === 'room-created') {
      this.callbacks.onRoomCreated?.(msg.code);
    } else if (msg.type === 'joined') {
      this.peerConnected = true;
      this.updateChannel('ws-relay');
      this.startPingLoop();
      this.callbacks.onJoined?.(msg.code, msg.role);
    } else if (msg.type === 'peer-joined') {
      this.peerConnected = true;
      this.updateChannel('ws-relay');
      this.startPingLoop();
      this.callbacks.onPeerJoined?.(msg.role);
      if (this.isHost) {
        await this.startWebRtcOffer();
      }
    } else if (msg.type === 'peer-left') {
      this.peerConnected = false;
      this.teardownRtc();
      this.updateChannel('none');
      this.callbacks.onPeerLeft?.();
    } else if (msg.type === 'error') {
      this.callbacks.onError?.(msg.reason);
    } else if (msg.type === 'rtc-offer') {
      await this.handleRtcOffer(msg.sdp);
    } else if (msg.type === 'rtc-answer') {
      if (this.pc) {
        await this.pc.setRemoteDescription({ type: 'answer', sdp: msg.sdp });
        await this.flushPendingRemoteIce();
      }
    } else if (msg.type === 'rtc-ice') {
      try {
        const cand = JSON.parse(msg.candidate) as RTCIceCandidateInit;
        if (this.pc && this.pc.remoteDescription) {
          await this.pc.addIceCandidate(cand);
        } else {
          this.pendingRemoteIce.push(cand);
        }
      } catch {
        // Ignore stale or malformed ICE candidates
      }
    } else if (msg.type === 'relay') {
      this.handleIncomingPacket(msg.packet);
    }
  }

  private createPeerConnection(): RTCPeerConnection | null {
    if (typeof RTCPeerConnection === 'undefined') return null;
    if (this.dc || this.pc) {
      this.teardownRtc();
    }
    // Empty iceServers favors direct zero-hop local LAN host candidates
    const pc = new RTCPeerConnection({ iceServers: [] });
    pc.onicecandidate = (ev) => {
      if (ev.candidate) {
        this.sendSignal({ type: 'rtc-ice', candidate: JSON.stringify(ev.candidate.toJSON()) });
      }
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') {
        if (this.peerConnected) {
          this.updateChannel('ws-relay');
        }
      }
    };
    this.pc = pc;
    return pc;
  }

  private attachDataChannel(dc: RTCDataChannel): void {
    this.dc = dc;
    dc.onopen = () => {
      this.updateChannel('webrtc');
    };
    dc.onclose = () => {
      if (this.peerConnected) {
        this.updateChannel('ws-relay');
      }
    };
    dc.onmessage = (ev) => {
      if (typeof ev.data !== 'string') return;
      try {
        const packet = JSON.parse(ev.data) as WirePacket;
        this.handleIncomingPacket(packet);
      } catch {
        // Ignore malformed packet
      }
    };
  }

  private async startWebRtcOffer(): Promise<void> {
    const pc = this.createPeerConnection();
    if (!pc) return;
    try {
      const dc = pc.createDataChannel('chroma-court-lan', {
        ordered: false,
        maxRetransmits: 0,
      });
      this.attachDataChannel(dc);
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      if (offer.sdp) {
        this.sendSignal({ type: 'rtc-offer', sdp: offer.sdp });
      }
    } catch {
      // Stay cleanly on WS relay
    }
  }

  private async handleRtcOffer(sdp: string): Promise<void> {
    const pc = this.createPeerConnection();
    if (!pc) return;
    try {
      pc.ondatachannel = (ev) => {
        this.attachDataChannel(ev.channel);
      };
      await pc.setRemoteDescription({ type: 'offer', sdp });
      await this.flushPendingRemoteIce();
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      if (answer.sdp) {
        this.sendSignal({ type: 'rtc-answer', sdp: answer.sdp });
      }
    } catch {
      // Stay cleanly on WS relay
    }
  }

  private handleIncomingPacket(packet: WirePacket): void {
    if (packet.t === 'ping') {
      this.sendPacket({ t: 'pong', ts: packet.ts });
      return;
    }
    if (packet.t === 'pong') {
      const rtt = Math.max(1, Math.round(performance.now() - packet.ts));
      this.callbacks.onLatency?.(rtt);
      return;
    }
    this.callbacks.onPacket?.(packet);
  }

  private startPingLoop(): void {
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
    }
    this.pingTimer = window.setInterval(() => {
      if (this.peerConnected) {
        this.sendPacket({ t: 'ping', ts: performance.now() });
      }
    }, 1000);
  }

  private updateChannel(next: TransportChannel): void {
    if (this.channel !== next) {
      this.channel = next;
      this.callbacks.onTransportChange?.(next);
    }
  }

  private async flushPendingRemoteIce(): Promise<void> {
    if (!this.pc || !this.pc.remoteDescription || this.pendingRemoteIce.length === 0) return;
    const queued = this.pendingRemoteIce.splice(0, this.pendingRemoteIce.length);
    for (const cand of queued) {
      if (!this.pc) break;
      try {
        await this.pc.addIceCandidate(cand);
      } catch {
        // Ignore stale ICE candidate
      }
    }
  }

  private teardownRtc(): void {
    this.pendingRemoteIce = [];
    if (this.dc) {
      this.dc.close();
      this.dc = null;
    }
    if (this.pc) {
      this.pc.close();
      this.pc = null;
    }
  }

  dispose(): void {
    this.closed = true;
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    this.teardownRtc();
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }
}
