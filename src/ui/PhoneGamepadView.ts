import type { PlayerInput } from '../game/types';
import { t, type Locale } from '../i18n/messages';
import { GyroInput } from '../input/GyroInput';
import { LanTransport, type TransportChannel } from '../net/LanTransport';
import type { WirePacket } from '../net/SignalingProtocol';

export interface PhonePadOptions {
  root: HTMLElement;
  roomCode: string;
  locale: Locale;
  onExit: () => void;
  onToggleLocale: () => void;
}

/**
 * Full-screen Tactile Mobile Gamepad + Gyroscope controller for Player 2 (Fuchsia).
 * Joins a LAN Airswerve room via QR code in 1 second and streams inputs over WebRTC P2P / WS relay.
 */
export class PhoneGamepadView {
  private readonly root: HTMLElement;
  private readonly roomCode: string;
  private locale: Locale;
  private readonly onExit: () => void;
  private readonly onToggleLocale: () => void;

  private readonly gyro = new GyroInput();
  private readonly transport: LanTransport;
  private stickVec = { x: 0, y: 0 };
  private smashPressed = false;
  private wavePressed = false;
  private stickPointerId: number | null = null;
  private stickOrigin = { x: 0, y: 0 };

  private seq = 1;
  private sendTimer: number | null = null;
  private connected = false;
  private hasUserGesture = false;
  private channel: TransportChannel = 'none';
  private rttMs: number | null = null;
  private ballInZone = false;
  private waveReady = 1;
  private scoreText = '0 : 0';

  private statusEl!: HTMLElement;
  private channelEl!: HTMLElement;
  private latencyEl!: HTMLElement;
  private waveBarFillEl!: HTMLElement;
  private scoreEl!: HTMLElement;
  private knobEl!: HTMLElement;
  private gyroBtn!: HTMLButtonElement;
  private smashBtn!: HTMLButtonElement;
  private smashSubEl!: HTMLElement;
  private waveBtn!: HTMLButtonElement;
  private waveSubEl!: HTMLElement;
  private waveProgressEl!: HTMLElement;

  constructor(options: PhonePadOptions) {
    this.root = options.root;
    this.roomCode = options.roomCode;
    this.locale = options.locale;
    this.onExit = options.onExit;
    this.onToggleLocale = options.onToggleLocale;

    this.transport = new LanTransport({
      onJoined: () => {
        this.connected = true;
        this.updateStatusUi();
        this.vibrate(25);
      },
      onPeerLeft: () => {
        this.connected = false;
        this.updateStatusUi();
      },
      onTransportChange: (ch) => {
        this.channel = ch;
        this.updateStatusUi();
      },
      onLatency: (ms) => {
        this.rttMs = ms;
        if (this.latencyEl) {
          this.latencyEl.textContent = `${ms} ${t(this.locale, 'padLatency')}`;
        }
      },
      onPacket: (pkt) => this.handlePacket(pkt),
      onError: () => {
        this.connected = false;
        this.updateStatusUi();
      },
    });

    this.render();
    void this.transport.joinRoom(this.roomCode, 'pad');

    // Stream inputs at 60 Hz for ultra-responsive feel
    this.sendTimer = window.setInterval(() => this.emitInput(), 1000 / 60);
  }

  setLocale(locale: Locale): void {
    this.locale = locale;
    this.render();
  }

  private render(): void {
    const loc = this.locale;
    this.root.innerHTML = `
      <div class="pad-shell" data-pad-shell>
        <div class="pad-header">
          <div class="pad-header-top">
            <div class="pad-title">${t(loc, 'padTitle')} · ${this.roomCode}</div>
            <div class="pad-header-controls">
              <button type="button" class="btn btn--compact" data-pad-gyro>${
                this.gyro.isEnabled() ? t(loc, 'padGyroOn') : t(loc, 'padGyroOff')
              }</button>
              <button type="button" class="btn btn--compact" data-pad-lang>${loc.toUpperCase()}</button>
              <button type="button" class="btn btn--compact" data-pad-exit aria-label="${t(loc, 'ariaExit')}">✕</button>
            </div>
          </div>
          <div class="pad-header-meta">
            <span class="badge badge--lime" data-pad-status></span>
            <span class="badge" data-pad-channel></span>
            <span class="badge" data-pad-rtt>--</span>
            <span class="badge badge--fuchsia" data-pad-score>${this.scoreText}</span>
          </div>
        </div>

        <div class="pad-tension-bar" aria-label="${t(loc, 'ariaWaveCharge')}">
          <div class="pad-tension-fill" data-pad-wave-bar></div>
        </div>

        <div class="pad-body">
          <div class="stick-zone" data-stick-zone>
            <div class="stick-base">
              <div class="stick-knob" data-stick-knob></div>
            </div>
            <div class="stick-hint">${t(loc, 'padMoveHint')}</div>
          </div>

          <div class="pad-triggers">
            <button type="button" class="pad-btn pad-btn--smash" data-btn-smash>
              <span class="pad-btn-main">${t(loc, 'padSmash')}</span>
              <span class="pad-btn-sub" data-smash-sub></span>
            </button>
            <button type="button" class="pad-btn pad-btn--wave" data-btn-wave>
              <span class="pad-btn-fill" data-wave-progress></span>
              <span class="pad-btn-main">${t(loc, 'padWave')}</span>
              <span class="pad-btn-sub" data-wave-sub>${t(loc, 'padWaveReady')}</span>
            </button>
          </div>
        </div>
      </div>
    `;

    this.statusEl = this.root.querySelector('[data-pad-status]') as HTMLElement;
    this.channelEl = this.root.querySelector('[data-pad-channel]') as HTMLElement;
    this.latencyEl = this.root.querySelector('[data-pad-rtt]') as HTMLElement;
    this.waveBarFillEl = this.root.querySelector('[data-pad-wave-bar]') as HTMLElement;
    this.scoreEl = this.root.querySelector('[data-pad-score]') as HTMLElement;
    this.knobEl = this.root.querySelector('[data-stick-knob]') as HTMLElement;
    this.gyroBtn = this.root.querySelector('[data-pad-gyro]') as HTMLButtonElement;
    this.smashBtn = this.root.querySelector('[data-btn-smash]') as HTMLButtonElement;
    this.smashSubEl = this.root.querySelector('[data-smash-sub]') as HTMLElement;
    this.waveBtn = this.root.querySelector('[data-btn-wave]') as HTMLButtonElement;
    this.waveSubEl = this.root.querySelector('[data-wave-sub]') as HTMLElement;
    this.waveProgressEl = this.root.querySelector('[data-wave-progress]') as HTMLElement;

    this.root.querySelector('[data-pad-shell]')?.addEventListener(
      'pointerdown',
      () => {
        this.hasUserGesture = true;
      },
      { passive: true },
    );

    this.root.querySelector('[data-pad-lang]')?.addEventListener('click', () => {
      this.onToggleLocale();
    });
    this.root.querySelector('[data-pad-exit]')?.addEventListener('click', () => {
      this.onExit();
    });

    this.gyroBtn.addEventListener('click', async () => {
      this.hasUserGesture = true;
      if (!this.gyro.isSupported()) {
        this.gyroBtn.textContent = t(this.locale, 'padGyroUnsupported');
        return;
      }
      if (this.gyro.isEnabled()) {
        this.gyro.disable();
        this.gyroBtn.textContent = t(this.locale, 'padGyroOff');
      } else {
        const ok = await this.gyro.enable();
        this.gyroBtn.textContent = ok
          ? t(this.locale, 'padGyroOn')
          : t(this.locale, 'padGyroUnsupported');
        if (ok) this.vibrate(20);
      }
    });

    this.bindStick(this.root.querySelector('[data-stick-zone]') as HTMLElement);
    this.bindTrigger(this.smashBtn, 'smash');
    this.bindTrigger(this.waveBtn, 'wave');
    this.updateStatusUi();
    this.updateLiveIndicators();
  }

  private bindStick(zone: HTMLElement): void {
    const maxDist = 56;
    zone.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.hasUserGesture = true;
      zone.setPointerCapture(e.pointerId);
      this.stickPointerId = e.pointerId;
      const rect = zone.getBoundingClientRect();
      this.stickOrigin = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      this.updateStickFromPointer(e.clientX, e.clientY, maxDist);
    });

    zone.addEventListener('pointermove', (e) => {
      if (e.pointerId !== this.stickPointerId) return;
      e.preventDefault();
      this.updateStickFromPointer(e.clientX, e.clientY, maxDist);
    });

    const release = (e: PointerEvent) => {
      if (e.pointerId !== this.stickPointerId) return;
      this.stickPointerId = null;
      this.stickVec = { x: 0, y: 0 };
      this.knobEl.style.transform = 'translate3d(0, 0, 0)';
    };
    zone.addEventListener('pointerup', release);
    zone.addEventListener('pointercancel', release);
  }

  private updateStickFromPointer(cx: number, cy: number, maxDist: number): void {
    const dx = cx - this.stickOrigin.x;
    const dy = cy - this.stickOrigin.y;
    const dist = Math.hypot(dx, dy);
    const clamped = Math.min(dist, maxDist);
    const angle = Math.atan2(dy, dx);
    const ox = dist > 2 ? Math.cos(angle) * clamped : 0;
    const oy = dist > 2 ? Math.sin(angle) * clamped : 0;

    this.knobEl.style.transform = `translate3d(${ox.toFixed(1)}px, ${oy.toFixed(1)}px, 0)`;
    // Invert Y so dragging up moves +Y in game world
    this.stickVec = {
      x: ox / maxDist,
      y: -oy / maxDist,
    };
  }

  private bindTrigger(btn: HTMLButtonElement, kind: 'smash' | 'wave'): void {
    const down = (e: PointerEvent) => {
      e.preventDefault();
      this.hasUserGesture = true;
      btn.setPointerCapture(e.pointerId);
      btn.classList.add('pad-btn--active');
      if (kind === 'smash') this.smashPressed = true;
      else this.wavePressed = true;
      this.vibrate(kind === 'wave' ? 32 : this.ballInZone ? 26 : 16);
    };
    const up = () => {
      btn.classList.remove('pad-btn--active');
      if (kind === 'smash') this.smashPressed = false;
      else this.wavePressed = false;
    };
    btn.addEventListener('pointerdown', down);
    btn.addEventListener('pointerup', up);
    btn.addEventListener('pointercancel', up);
  }

  private emitInput(): void {
    if (!this.connected) return;
    const gyroVec = this.gyro.isEnabled() ? this.gyro.getVector() : { x: 0, y: 0 };
    const useStick = Math.hypot(this.stickVec.x, this.stickVec.y) > 0.08;
    const input: PlayerInput = {
      moveX: useStick ? this.stickVec.x : gyroVec.x,
      moveY: useStick ? this.stickVec.y : gyroVec.y,
      smash: this.smashPressed,
      wave: this.wavePressed,
    };
    this.transport.sendPacket({
      t: 'in',
      input,
      seq: this.seq++,
      ts: performance.now(),
    });
  }

  private handlePacket(pkt: WirePacket): void {
    if (pkt.t === 'pad-hud') {
      const enteredZone = pkt.ballInZone && !this.ballInZone;
      this.ballInZone = pkt.ballInZone;
      this.waveReady = Math.max(0, Math.min(1, pkt.waveReady));
      this.scoreText = pkt.scoreText;

      this.updateLiveIndicators();

      if (pkt.hitPulse) {
        this.vibrate(42);
      } else if (enteredZone) {
        this.vibrate(14);
      }
    }
  }

  private updateLiveIndicators(): void {
    const pct = Math.round(this.waveReady * 100);
    const isWaveReady = this.waveReady >= 0.99;

    if (this.waveBarFillEl) {
      this.waveBarFillEl.style.width = `${pct}%`;
      this.waveBarFillEl.classList.toggle('pad-tension-fill--zone', this.ballInZone);
    }
    if (this.scoreEl) {
      this.scoreEl.textContent = this.scoreText;
    }
    if (this.smashBtn) {
      this.smashBtn.classList.toggle('pad-btn--in-zone', this.ballInZone);
    }
    if (this.smashSubEl) {
      this.smashSubEl.textContent = this.ballInZone ? t(this.locale, 'padInZone') : '';
    }
    if (this.waveBtn) {
      this.waveBtn.classList.toggle('pad-btn--wave-ready', isWaveReady);
      this.waveBtn.classList.toggle('pad-btn--wave-charging', !isWaveReady);
    }
    if (this.waveProgressEl) {
      this.waveProgressEl.style.width = `${pct}%`;
    }
    if (this.waveSubEl) {
      this.waveSubEl.textContent = isWaveReady ? t(this.locale, 'padWaveReady') : `${pct}%`;
    }
  }

  private updateStatusUi(): void {
    if (this.statusEl) {
      this.statusEl.textContent = this.connected
        ? t(this.locale, 'padConnected')
        : t(this.locale, 'padConnecting');
    }
    if (this.channelEl) {
      this.channelEl.textContent =
        this.channel === 'webrtc'
          ? t(this.locale, 'lanTransportRtc')
          : this.channel === 'ws-relay'
            ? t(this.locale, 'lanTransportWs')
            : '...';
    }
    if (this.latencyEl && this.rttMs !== null) {
      this.latencyEl.textContent = `${this.rttMs} ${t(this.locale, 'padLatency')}`;
    }
  }

  private vibrate(ms: number): void {
    if (!this.hasUserGesture) return;
    try {
      navigator.vibrate?.(ms);
    } catch {
      // Ignore on devices without vibration support
    }
  }

  dispose(): void {
    if (this.sendTimer !== null) {
      clearInterval(this.sendTimer);
      this.sendTimer = null;
    }
    this.gyro.dispose();
    this.transport.dispose();
  }
}
