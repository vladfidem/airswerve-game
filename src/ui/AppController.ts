import QRCode from 'qrcode';
import {
  ARENA_CONFIG,
  ZERO_INPUT,
  type AiDifficulty,
  type GameEvent,
  type GameSnapshot,
  type PlayerInput,
  type PlayMode,
} from '../game/types';
import { GameSimulation } from '../game/engine/GameSimulation';
import { BotController } from '../game/engine/BotController';
import { ChromaRenderer } from '../render/ChromaRenderer';
import { JuiceState } from '../render/JuiceState';
import { ComicCalloutLayer } from '../render/ComicCalloutLayer';
import { SynthwaveAudio } from '../audio/SynthwaveAudio';
import { LocalInputManager } from '../input/LocalInputManager';
import {
  LanTransport,
  fetchLanInfo,
  type LanInfo,
  type TransportChannel,
} from '../net/LanTransport';
import { normalizeRoomCode, type GuestRole, type WirePacket } from '../net/SignalingProtocol';
import { detectDefaultLocale, t, type Locale } from '../i18n/messages';
import { PhoneGamepadView } from './PhoneGamepadView';

type UiView = 'lobby' | 'lan-host' | 'lan-join' | 'playing' | 'pad';

export class AppController {
  private readonly stageEl: HTMLElement;
  private readonly calloutEl: HTMLElement;
  private readonly uiRoot: HTMLElement;

  private sim!: GameSimulation;
  private renderer: ChromaRenderer | null = null;
  private callouts!: ComicCalloutLayer;
  private readonly juice = new JuiceState();
  private readonly audio = new SynthwaveAudio();
  private readonly input = new LocalInputManager();
  private readonly bot = new BotController(1, 'pro');

  private locale: Locale = detectDefaultLocale();
  private aiDifficulty: AiDifficulty = 'pro';
  private playMode: PlayMode = 'bot';
  private view: UiView = 'lobby';

  // LAN session state
  private lan: LanTransport | null = null;
  private lanInfo: LanInfo | null = null;
  private roomCode = '';
  private lanPeerConnected = false;
  private lanGuestRole: GuestRole | null = null;
  private lanChannel: TransportChannel = 'none';
  private lanRttMs: number | null = null;
  private lanError = '';
  private remoteP2Input: PlayerInput = { ...ZERO_INPUT };
  private remoteSnapshot: GameSnapshot | null = null;
  private netSendAccum = 0;
  private netSeq = 1;
  private padView: PhoneGamepadView | null = null;

  // Loop & HUD refs
  private rafId = 0;
  private lastFrameMs = 0;
  private simAccum = 0;
  private lastHudStatus: GameSnapshot['status'] = 'attract';
  private hudRefs: {
    score0?: HTMLElement;
    score1?: HTMLElement;
    scoreMeta?: HTMLElement;
    ballSpeed?: HTMLElement;
    wavePill?: HTMLElement;
    waveLabel?: HTMLElement;
    waveFill?: HTMLElement;
    netBadge?: HTMLElement;
  } = {};

  private readonly onResize = () => {
    this.renderer?.resize();
  };

  private readonly onKeyDown = (e: KeyboardEvent) => {
    if (e.code === 'Escape' && this.view === 'playing' && this.playMode !== 'lan-client') {
      const snap = this.sim.getSnapshot();
      if (snap.status === 'playing' || snap.status === 'serve' || snap.status === 'paused') {
        this.sim.setPaused(snap.status !== 'paused');
        this.renderUi();
      }
    }
  };

  constructor(stageEl: HTMLElement, calloutEl: HTMLElement, uiRoot: HTMLElement) {
    this.stageEl = stageEl;
    this.calloutEl = calloutEl;
    this.uiRoot = uiRoot;
  }

  async init(): Promise<void> {
    document.documentElement.lang = this.locale;

    const params = new URLSearchParams(window.location.search);
    const joinParam = params.get('join');
    const roleParam = params.get('role');

    // Phone tactile gamepad deep-link skips WebGPU 3D initialization for instant 1-second join!
    if (joinParam && roleParam === 'pad') {
      const code = normalizeRoomCode(joinParam);
      if (code) {
        this.enterPhonePad(code);
        return;
      }
    }

    this.sim = await GameSimulation.create({
      status: 'attract',
      aiDifficulty: this.aiDifficulty,
    });
    try {
      this.renderer = await ChromaRenderer.create(this.stageEl);
      this.renderer.resize();
    } catch {
      this.renderer = null;
    }
    this.callouts = new ComicCalloutLayer(this.calloutEl);

    window.addEventListener('resize', this.onResize);
    window.addEventListener('keydown', this.onKeyDown);

    // Fetch LAN IP info in background
    void fetchLanInfo().then((info) => {
      this.lanInfo = info;
      if (this.view === 'lan-host') {
        void this.renderLanHostPanel();
      }
    });

    // Direct 2nd-laptop join via URL (?join=XXXX&role=screen)
    if (joinParam) {
      const code = normalizeRoomCode(joinParam);
      if (code) {
        this.roomCode = code;
        this.startLanJoin(code, 'screen');
      } else {
        this.renderUi();
      }
    } else {
      this.renderUi();
    }

    this.lastFrameMs = performance.now();
    this.rafId = requestAnimationFrame(this.frameLoop);
  }

  private enterPhonePad(code: string): void {
    this.view = 'pad';
    this.roomCode = code;
    this.padView?.dispose();
    this.padView = new PhoneGamepadView({
      root: this.uiRoot,
      roomCode: code,
      locale: this.locale,
      onExit: () => {
        window.location.href = '/';
      },
      onToggleLocale: () => {
        this.locale = this.locale === 'uk' ? 'en' : 'uk';
        document.documentElement.lang = this.locale;
        this.padView?.setLocale(this.locale);
      },
    });
  }

  private readonly frameLoop = (nowMs: number) => {
    const dt = Math.min(0.05, Math.max(0.001, (nowMs - this.lastFrameMs) / 1000));
    this.lastFrameMs = nowMs;

    const { simFrozen } = this.juice.advance(dt);
    let snapshot: GameSnapshot;

    if (this.playMode === 'lan-client' && this.view === 'playing') {
      // Guest laptop sends P2 input and renders authoritative host snapshot
      this.netSendAccum += dt;
      if (this.netSendAccum >= 1 / 60) {
        this.netSendAccum = 0;
        const p2Inp = this.input.readPlayer1(true);
        this.lan?.sendPacket({
          t: 'in',
          input: p2Inp,
          seq: this.netSeq++,
          ts: nowMs,
        });
      }
      snapshot = this.remoteSnapshot ?? this.sim.getSnapshot();
    } else {
      // Local / Bot / LAN Host authoritative 120 Hz fixed-timestep simulation
      if (!simFrozen) {
        this.simAccum += dt;
        const fixedDt = ARENA_CONFIG.fixedDt;
        let steps = 0;
        const collectedEvents: GameEvent[] = [];

        while (this.simAccum >= fixedDt && steps < 6) {
          const inputs = this.resolveInputs();
          this.sim.step(fixedDt, inputs);
          const ev = this.sim.drainEvents();
          if (ev.length > 0) {
            collectedEvents.push(...ev);
          }
          this.simAccum -= fixedDt;
          steps++;
        }

        if (collectedEvents.length > 0) {
          this.juice.ingest(collectedEvents);
          this.audio.ingestEvents(collectedEvents);
          this.broadcastHostPackets(collectedEvents, nowMs);
        }
      }

      snapshot = this.sim.getSnapshot();

      // Stream state to LAN guest (phone pad or 2nd laptop screen) at 60 Hz
      if (this.playMode === 'lan-host' && this.lan?.isPeerConnected()) {
        this.netSendAccum += dt;
        if (this.netSendAccum >= 1 / 60) {
          this.netSendAccum = 0;
          this.broadcastHostPackets([], nowMs);
        }
      }
    }

    this.audio.updateContinuous(snapshot);
    if (this.renderer) {
      this.renderer.render(snapshot, this.juice, dt);
      this.callouts.sync(this.juice.callouts, this.renderer);
    }

    if (this.view === 'playing') {
      this.updateLiveHud(snapshot);
      if (snapshot.status !== this.lastHudStatus) {
        this.lastHudStatus = snapshot.status;
        if (snapshot.status === 'victory' || snapshot.status === 'paused') {
          this.renderUi();
        }
      }
    }

    this.rafId = requestAnimationFrame(this.frameLoop);
  };

  private resolveInputs(): [PlayerInput, PlayerInput] {
    if (this.view !== 'playing') {
      return [ZERO_INPUT, ZERO_INPUT];
    }
    if (this.playMode === 'local') {
      return [this.input.readPlayer1(false), this.input.readPlayer2()];
    }
    if (this.playMode === 'bot') {
      return [this.input.readPlayer1(true), this.bot.computeInput(this.sim.getSnapshot())];
    }
    if (this.playMode === 'lan-host') {
      const p2 = this.lanPeerConnected
        ? this.remoteP2Input
        : this.bot.computeInput(this.sim.getSnapshot());
      return [this.input.readPlayer1(true), p2];
    }
    return [ZERO_INPUT, ZERO_INPUT];
  }

  private broadcastHostPackets(events: GameEvent[], nowMs: number): void {
    if (this.playMode !== 'lan-host' || !this.lan?.isPeerConnected()) return;
    const snap = this.sim.getSnapshot();

    if (this.lanGuestRole === 'pad') {
      const p2 = snap.players[1];
      const waveReady =
        p2.waveCooldownMax > 0
          ? Math.max(0, Math.min(1, 1 - p2.waveCooldown / p2.waveCooldownMax))
          : 1;
      const hitPulse = events.some((e) => e.type === 'hitstop');
      const scoreText = `${snap.score[0]} : ${snap.score[1]}`;

      this.lan.sendPacket({
        t: 'pad-hud',
        status: snap.status,
        scoreText,
        ballInZone: p2.ballInStrikeZone,
        waveReady,
        hitPulse,
        ts: nowMs,
      });
    } else {
      this.lan.sendPacket({
        t: 'snap',
        snapshot: snap,
        events,
        ts: nowMs,
      });
    }
  }

  private startMatch(playMode: PlayMode): void {
    this.audio.unlock();
    this.playMode = playMode;
    this.view = 'playing';
    this.bot.setDifficulty(this.aiDifficulty);
    this.callouts.clear();
    this.sim.reset({ status: 'serve', aiDifficulty: this.aiDifficulty });
    this.lastHudStatus = 'serve';
    this.renderUi();
  }

  private returnToLobby(): void {
    this.closeLan();
    this.view = 'lobby';
    this.playMode = 'bot';
    this.remoteSnapshot = null;
    this.callouts.clear();
    this.sim.reset({ status: 'attract', aiDifficulty: this.aiDifficulty });
    this.lastHudStatus = 'attract';
    this.renderUi();
  }

  private closeLan(): void {
    this.lan?.dispose();
    this.lan = null;
    this.lanPeerConnected = false;
    this.lanGuestRole = null;
    this.lanChannel = 'none';
    this.lanRttMs = null;
    this.roomCode = '';
    this.lanError = '';
  }

  private async openLanHost(): Promise<void> {
    this.audio.unlock();
    this.closeLan();
    this.view = 'lan-host';
    this.playMode = 'lan-host';
    this.renderUi();

    this.lan = new LanTransport({
      onRoomCreated: (code) => {
        this.roomCode = code;
        void this.renderLanHostPanel();
      },
      onPeerJoined: (role) => {
        this.lanPeerConnected = true;
        this.lanGuestRole = role;
        if (this.view === 'lan-host') {
          void this.renderLanHostPanel();
        }
      },
      onPeerLeft: () => {
        this.lanPeerConnected = false;
        this.lanGuestRole = null;
        if (this.view === 'lan-host') {
          void this.renderLanHostPanel();
        }
      },
      onTransportChange: (ch) => {
        this.lanChannel = ch;
        if (this.view === 'lan-host') {
          void this.renderLanHostPanel();
        }
      },
      onLatency: (ms) => {
        this.lanRttMs = ms;
      },
      onPacket: (pkt: WirePacket) => {
        if (pkt.t === 'in') {
          this.remoteP2Input = pkt.input;
        }
      },
      onError: (reason) => {
        this.lanError = reason;
        if (this.view === 'lan-host') {
          void this.renderLanHostPanel();
        }
      },
    });

    try {
      await this.lan.hostRoom();
    } catch {
      this.lanError = t(this.locale, 'lanDisconnected');
      void this.renderLanHostPanel();
    }
  }

  private startLanJoin(code: string, role: GuestRole): void {
    this.audio.unlock();
    if (role === 'pad') {
      this.enterPhonePad(code);
      return;
    }

    this.closeLan();
    this.roomCode = code;
    this.playMode = 'lan-client';
    this.view = 'lan-join';
    this.lanError = '';
    this.renderUi();

    this.lan = new LanTransport({
      onJoined: () => {
        this.lanPeerConnected = true;
        this.view = 'playing';
        this.lastHudStatus = 'serve';
        this.renderUi();
      },
      onTransportChange: (ch) => {
        this.lanChannel = ch;
      },
      onLatency: (ms) => {
        this.lanRttMs = ms;
      },
      onPacket: (pkt: WirePacket) => {
        if (pkt.t === 'snap') {
          this.remoteSnapshot = pkt.snapshot;
          if (pkt.events.length > 0) {
            this.juice.ingest(pkt.events);
            this.audio.ingestEvents(pkt.events);
          }
        }
      },
      onPeerLeft: () => {
        this.lanPeerConnected = false;
        this.lanError = t(this.locale, 'lanDisconnected');
        this.view = 'lan-join';
        this.renderUi();
      },
      onError: () => {
        this.lanError = t(this.locale, 'lanInvalidCode');
        this.renderUi();
      },
    });

    void this.lan.joinRoom(code, 'screen').catch(() => {
      this.lanError = t(this.locale, 'lanDisconnected');
      this.renderUi();
    });
  }

  private renderUtilityButtons(): string {
    const loc = this.locale;
    const gpuLabel =
      this.renderer?.getBackendLabel() === 'webgpu'
        ? t(loc, 'hudWebGpu')
        : t(loc, 'hudWebGl');
    const audioLabel = this.audio.isMuted() ? t(loc, 'hudAudioOff') : t(loc, 'hudAudioOn');

    return `
      <div class="hud-cluster hud-cluster--right">
        <span class="badge">${gpuLabel}</span>
        <button type="button" class="btn btn--compact" data-act="toggle-locale">${loc === 'uk' ? 'UA / EN' : 'EN / UA'}</button>
        <button type="button" class="btn btn--compact" data-act="toggle-audio">${audioLabel}</button>
        ${
          this.view === 'playing' && this.playMode !== 'lan-client'
            ? `<button type="button" class="btn btn--compact" data-act="pause">${t(loc, 'hudPause')}</button>`
            : ''
        }
      </div>
    `;
  }

  private renderUi(): void {
    if (this.view === 'pad') return;
    if (this.view === 'lobby') {
      this.renderLobby();
    } else if (this.view === 'lan-host') {
      void this.renderLanHostPanel();
    } else if (this.view === 'lan-join') {
      this.renderLanJoinPanel();
    } else if (this.view === 'playing') {
      this.renderPlayingHud();
    }
  }

  private renderLobby(): void {
    const loc = this.locale;
    const difficulties: Array<{ id: AiDifficulty; label: string }> = [
      { id: 'chill', label: t(loc, 'aiChill') },
      { id: 'pro', label: t(loc, 'aiPro') },
      { id: 'acid', label: t(loc, 'aiAcid') },
    ];

    const diffPillsHtml = difficulties
      .map((d) => {
        const activeClass = this.aiDifficulty === d.id ? `diff-pill--active-${d.id}` : '';
        return `<button type="button" class="diff-pill ${activeClass}" data-diff="${d.id}" aria-pressed="${this.aiDifficulty === d.id}">${d.label}</button>`;
      })
      .join('');

    this.uiRoot.innerHTML = `
      <div class="top-bar top-bar--lobby">
        <div class="hud-cluster"></div>
        ${this.renderUtilityButtons()}
      </div>

      <main class="lobby-screen">
        <div class="lobby-shell">
          <header class="hero-header">
            <div class="hero-title-row">
              <h1 class="hero-title">${t(loc, 'appTitle')}</h1>
              <p class="hero-sub">${t(loc, 'appSubtitle')}</p>
            </div>
          </header>

          <section class="rules-strip" aria-label="How to play">
            <article class="halftone-panel rule-card rule-card--cyan">
              <div class="rule-head">
                <span class="rule-step">01</span>
                <span class="rule-title">${t(loc, 'ruleMoveSmash')}</span>
              </div>
              <p class="rule-desc">${t(loc, 'ruleMoveSmashDesc')}</p>
            </article>

            <article class="halftone-panel rule-card rule-card--lime">
              <div class="rule-head">
                <span class="rule-step">02</span>
                <span class="rule-title">${t(loc, 'ruleWave')}</span>
              </div>
              <p class="rule-desc">${t(loc, 'ruleWaveDesc')}</p>
            </article>

            <article class="halftone-panel rule-card rule-card--fuchsia">
              <div class="rule-head">
                <span class="rule-step">03</span>
                <span class="rule-title">${t(loc, 'ruleWin')}</span>
              </div>
              <p class="rule-desc">${t(loc, 'ruleWinDesc')}</p>
            </article>
          </section>

          <section class="halftone-panel launch-deck">
            <div class="difficulty-bar">
              <span class="difficulty-label">${t(loc, 'aiDifficultyLabel')}</span>
              <div class="difficulty-pills" role="group" aria-label="${t(loc, 'aiDifficultyLabel')}">
                ${diffPillsHtml}
              </div>
            </div>

            <div class="action-grid">
              <button type="button" class="btn btn--lime" data-act="play-bot">${t(loc, 'playBot')}</button>
              <button type="button" class="btn btn--cyan" data-act="play-local">${t(loc, 'playLocal')}</button>
              <button type="button" class="btn btn--fuchsia" data-act="lan-host">${t(loc, 'playLanHost')}</button>
              <button type="button" class="btn" data-act="lan-join">${t(loc, 'playLanJoin')}</button>
            </div>
          </section>

          <footer class="halftone-panel controls-strip">
            <span>${t(loc, 'controlsP1')}</span>
            <span>${t(loc, 'controlsP2')}</span>
            <span style="color:var(--toxic-lime);">${t(loc, 'controlsGamepadHint')}</span>
          </footer>
        </div>
      </main>
    `;

    this.bindCommonActions();

    this.uiRoot.querySelectorAll<HTMLButtonElement>('[data-diff]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.diff as AiDifficulty;
        if (next === 'chill' || next === 'pro' || next === 'acid') {
          this.aiDifficulty = next;
          this.bot.setDifficulty(next);
          this.sim.setAiDifficulty(next);
          this.renderLobby();
        }
      });
    });

    this.uiRoot.querySelector('[data-act="play-bot"]')?.addEventListener('click', () => {
      this.startMatch('bot');
    });
    this.uiRoot.querySelector('[data-act="play-local"]')?.addEventListener('click', () => {
      this.startMatch('local');
    });
    this.uiRoot.querySelector('[data-act="lan-host"]')?.addEventListener('click', () => {
      void this.openLanHost();
    });
    this.uiRoot.querySelector('[data-act="lan-join"]')?.addEventListener('click', () => {
      this.view = 'lan-join';
      this.lanError = '';
      this.renderUi();
    });
  }

  private async renderLanHostPanel(): Promise<void> {
    const loc = this.locale;
    const origin = this.lanInfo?.baseOrigin ?? window.location.origin;
    const padUrl = this.roomCode ? `${origin}/?join=${this.roomCode}&role=pad` : origin;
    const screenUrl = this.roomCode ? `${origin}/?join=${this.roomCode}&role=screen` : origin;

    let qrSvg = '';
    if (this.roomCode) {
      try {
        qrSvg = await QRCode.toString(padUrl, {
          type: 'svg',
          margin: 1,
          color: { dark: '#050308', light: '#FFFDF2' },
        });
      } catch {
        qrSvg = '';
      }
    }

    const peerStatus = this.lanPeerConnected
      ? `${t(loc, 'lanPeerConnected')} (${
          this.lanChannel === 'webrtc'
            ? t(loc, 'lanTransportRtc')
            : t(loc, 'lanTransportWs')
        }${this.lanRttMs ? ` · ${this.lanRttMs}ms` : ''})`
      : t(loc, 'lanWaitingPeer');

    this.uiRoot.innerHTML = `
      <div class="top-bar top-bar--lobby">
        <div class="hud-cluster"></div>
        ${this.renderUtilityButtons()}
      </div>

      <main class="lobby-screen">
        <div class="lobby-shell">
          <div class="halftone-panel lan-panel">
            <div class="qr-frame">${qrSvg || '<span style="color:#050308;font-weight:700;">...</span>'}</div>
            <div style="display:flex;flex-direction:column;gap:10px;">
              <div class="hud-metric-label">${t(loc, 'lanRoomCode')}</div>
              <div class="room-code-display">${this.roomCode || '····'}</div>
              <div style="font-size:0.88rem;">${t(loc, 'lanScanQr')}</div>
              <div style="font-size:0.8rem;color:var(--muted-lilac);">${t(loc, 'lanJoinAsScreen')}</div>
              <div class="lan-url-box">${screenUrl}</div>
              <div class="status-line ${this.lanError ? 'status-line--error' : ''}">
                ${this.lanError || peerStatus}
              </div>
              <div class="lan-join-row" style="margin-top:4px;">
                <button type="button" class="btn btn--lime" data-act="lan-launch">${t(loc, 'lanStartMatch')}</button>
                <button type="button" class="btn btn--cyan" data-act="copy-url">${t(loc, 'lanCopyLink')}</button>
                <button type="button" class="btn" data-act="back-lobby">${t(loc, 'lanBack')}</button>
              </div>
            </div>
          </div>
        </div>
      </main>
    `;

    this.bindCommonActions();

    this.uiRoot.querySelector('[data-act="lan-launch"]')?.addEventListener('click', () => {
      this.startMatch('lan-host');
    });
    this.uiRoot.querySelector('[data-act="copy-url"]')?.addEventListener('click', async (e) => {
      try {
        await navigator.clipboard.writeText(screenUrl);
        (e.currentTarget as HTMLButtonElement).textContent = t(this.locale, 'lanCopied');
      } catch {
        // Clipboard unavailable on plain HTTP in some browsers
      }
    });
    this.uiRoot.querySelector('[data-act="back-lobby"]')?.addEventListener('click', () => {
      this.returnToLobby();
    });
  }

  private renderLanJoinPanel(): void {
    const loc = this.locale;
    this.uiRoot.innerHTML = `
      <div class="top-bar top-bar--lobby">
        <div class="hud-cluster"></div>
        ${this.renderUtilityButtons()}
      </div>

      <main class="lobby-screen">
        <div class="lobby-shell" style="max-width:520px;">
          <div class="halftone-panel" style="padding:24px;box-shadow:7px 7px 0 var(--volt-cyan);display:flex;flex-direction:column;gap:14px;">
            <h2 class="modal-title" style="text-align:left;font-size:1.75rem;">${t(loc, 'playLanJoin')}</h2>
            <label for="room-code-input" class="hud-metric-label">${t(loc, 'lanEnterCode')}</label>
            <div class="lan-join-row">
              <input
                id="room-code-input"
                type="text"
                maxlength="4"
                class="code-input"
                value="${this.roomCode}"
                placeholder="A7K2"
                autocomplete="off"
              />
              <button type="button" class="btn btn--lime" data-act="join-screen">${t(loc, 'lanConnect')}</button>
              <button type="button" class="btn btn--fuchsia" data-act="join-pad">${t(loc, 'padTitle')}</button>
            </div>
            ${this.lanError ? `<div class="status-line status-line--error">${this.lanError}</div>` : ''}
            <div>
              <button type="button" class="btn btn--compact" data-act="back-lobby">${t(loc, 'lanBack')}</button>
            </div>
          </div>
        </div>
      </main>
    `;

    this.bindCommonActions();

    const inputEl = this.uiRoot.querySelector('#room-code-input') as HTMLInputElement;
    inputEl?.focus();

    const submitJoin = (role: GuestRole) => {
      const code = normalizeRoomCode(inputEl?.value ?? '');
      if (!code) {
        this.lanError = t(this.locale, 'lanInvalidCode');
        this.renderLanJoinPanel();
        return;
      }
      this.startLanJoin(code, role);
    };

    this.uiRoot.querySelector('[data-act="join-screen"]')?.addEventListener('click', () => {
      submitJoin('screen');
    });
    this.uiRoot.querySelector('[data-act="join-pad"]')?.addEventListener('click', () => {
      submitJoin('pad');
    });
    this.uiRoot.querySelector('[data-act="back-lobby"]')?.addEventListener('click', () => {
      this.returnToLobby();
    });
  }

  private renderPlayingHud(): void {
    const loc = this.locale;
    const snap =
      this.playMode === 'lan-client' && this.remoteSnapshot
        ? this.remoteSnapshot
        : this.sim.getSnapshot();

    const netPill =
      this.playMode === 'lan-host' || this.playMode === 'lan-client'
        ? `<span class="badge badge--lime" data-hud="net">${this.roomCode}</span>`
        : '';

    const tipText =
      this.playMode === 'local'
        ? `${t(loc, 'controlsP1')} · ${t(loc, 'controlsP2')}`
        : t(loc, 'controlsSingle');

    let overlayHtml = '';
    if (snap.status === 'paused') {
      overlayHtml = `
        <div class="center-modal">
          <div class="halftone-panel modal-card">
            <h2 class="modal-title">${t(loc, 'pausedTitle')}</h2>
            <div class="modal-actions">
              <button type="button" class="btn btn--lime" data-act="resume">${t(loc, 'hudResume')}</button>
              <button type="button" class="btn btn--cyan" data-act="restart">${t(loc, 'hudRestart')}</button>
              <button type="button" class="btn" data-act="menu">${t(loc, 'hudMenu')}</button>
            </div>
          </div>
        </div>
      `;
    } else if (snap.status === 'victory') {
      const p1Won = snap.winner === 0;
      const title = p1Won ? t(loc, 'victoryP1') : t(loc, 'victoryP2');
      const titleColor = p1Won ? 'var(--volt-cyan)' : 'var(--acid-fuchsia)';

      overlayHtml = `
        <div class="center-modal">
          <div class="halftone-panel modal-card">
            <h2 class="modal-title" style="color:${titleColor};">${title}</h2>
            <div class="modal-stats">
              <div class="modal-stat-box">
                <span class="hud-metric-label">${t(loc, 'scoreLabel')}</span>
                <span class="modal-stat-val">${snap.score[0]} : ${snap.score[1]}</span>
              </div>
              <div class="modal-stat-box">
                <span class="hud-metric-label">${t(loc, 'maxSpeedLabel')}</span>
                <span class="modal-stat-val" style="color:var(--toxic-lime);">${snap.maxRallySpeed.toFixed(1)}x</span>
              </div>
            </div>
            <div class="modal-actions">
              <button type="button" class="btn btn--lime" data-act="restart">${t(loc, 'playAgain')}</button>
              <button type="button" class="btn btn--fuchsia" data-act="menu">${t(loc, 'backToLobby')}</button>
            </div>
          </div>
        </div>
      `;
    }

    this.uiRoot.innerHTML = `
      <div class="top-bar">
        <div class="hud-cluster">
          <div class="hud-plaque hud-plaque--lime">
            <div>
              <div class="hud-metric-label">${t(loc, 'hudBallSpeed')}</div>
              <div class="hud-metric-val" data-hud="ball-speed">${snap.ball.speedMultiplier.toFixed(1)}x</div>
            </div>
          </div>

          <div class="wave-pill wave-pill--ready" data-hud="wave-pill">
            <span class="wave-pill-label" data-hud="wave-label">${t(loc, 'hudWaveReady')}</span>
            <span class="wave-pill-track">
              <span class="wave-pill-fill" data-hud="wave-fill"></span>
            </span>
          </div>

          ${netPill}
        </div>

        <div class="scoreboard-plaque" aria-label="Scoreboard">
          <div class="scoreboard-side">
            <span class="scoreboard-team scoreboard-team--cyan">${t(loc, 'hudCyan')}</span>
            <span class="scoreboard-num scoreboard-team--cyan" data-hud="s0">${snap.score[0]}</span>
          </div>
          <div class="scoreboard-sep">
            <span class="scoreboard-colon">:</span>
            <span class="scoreboard-meta" data-hud="meta">${t(loc, 'hudFirstTo')} ${snap.targetScore}</span>
          </div>
          <div class="scoreboard-side">
            <span class="scoreboard-num scoreboard-team--fuchsia" data-hud="s1">${snap.score[1]}</span>
            <span class="scoreboard-team scoreboard-team--fuchsia">${t(loc, 'hudFuchsia')}</span>
          </div>
        </div>

        ${this.renderUtilityButtons()}
      </div>

      <div class="bottom-hud">
        <div class="hud-tip">${tipText}</div>
      </div>

      ${overlayHtml}
    `;

    this.hudRefs = {
      score0: this.uiRoot.querySelector('[data-hud="s0"]') as HTMLElement | undefined,
      score1: this.uiRoot.querySelector('[data-hud="s1"]') as HTMLElement | undefined,
      scoreMeta: this.uiRoot.querySelector('[data-hud="meta"]') as HTMLElement | undefined,
      ballSpeed: this.uiRoot.querySelector('[data-hud="ball-speed"]') as HTMLElement | undefined,
      wavePill: this.uiRoot.querySelector('[data-hud="wave-pill"]') as HTMLElement | undefined,
      waveLabel: this.uiRoot.querySelector('[data-hud="wave-label"]') as HTMLElement | undefined,
      waveFill: this.uiRoot.querySelector('[data-hud="wave-fill"]') as HTMLElement | undefined,
      netBadge: this.uiRoot.querySelector('[data-hud="net"]') as HTMLElement | undefined,
    };

    this.bindCommonActions();

    this.uiRoot.querySelector('[data-act="resume"]')?.addEventListener('click', () => {
      this.sim.setPaused(false);
      this.renderUi();
    });
    this.uiRoot.querySelector('[data-act="restart"]')?.addEventListener('click', () => {
      this.startMatch(this.playMode);
    });
    this.uiRoot.querySelector('[data-act="menu"]')?.addEventListener('click', () => {
      this.returnToLobby();
    });

    this.updateLiveHud(snap);
  }

  private updateLiveHud(snap: GameSnapshot): void {
    const r = this.hudRefs;
    const loc = this.locale;

    if (r.score0) r.score0.textContent = String(snap.score[0]);
    if (r.score1) r.score1.textContent = String(snap.score[1]);

    if (r.scoreMeta) {
      if (snap.status === 'serve') {
        r.scoreMeta.textContent = t(loc, 'hudServe');
        r.scoreMeta.classList.add('scoreboard-meta--serve');
      } else {
        r.scoreMeta.textContent = `${t(loc, 'hudFirstTo')} ${snap.targetScore}`;
        r.scoreMeta.classList.remove('scoreboard-meta--serve');
      }
    }

    if (r.ballSpeed) {
      r.ballSpeed.textContent = `${snap.ball.speedMultiplier.toFixed(1)}x`;
      r.ballSpeed.classList.toggle('hud-metric-val--overdrive', snap.ball.overdrive);
    }

    const trackedPlayer = this.playMode === 'lan-client' ? snap.players[1] : snap.players[0];
    const waveRatio =
      trackedPlayer.waveCooldownMax > 0
        ? Math.max(0, Math.min(1, 1 - trackedPlayer.waveCooldown / trackedPlayer.waveCooldownMax))
        : 1;
    const isWaveReady = waveRatio >= 0.99;

    if (r.wavePill) {
      r.wavePill.classList.toggle('wave-pill--ready', isWaveReady);
    }
    if (r.waveLabel) {
      r.waveLabel.textContent = isWaveReady ? t(loc, 'hudWaveReady') : t(loc, 'hudWaveCharging');
    }
    if (r.waveFill) {
      r.waveFill.style.width = `${Math.round(waveRatio * 100)}%`;
    }

    if (r.netBadge) {
      const ch = this.lanChannel === 'webrtc' ? 'P2P' : this.lanChannel === 'ws-relay' ? 'LAN' : 'WAIT';
      r.netBadge.textContent = `${this.roomCode} · ${ch}${this.lanRttMs ? ` ${this.lanRttMs}ms` : ''}`;
    }
  }

  private bindCommonActions(): void {
    this.uiRoot.querySelector('[data-act="toggle-locale"]')?.addEventListener('click', () => {
      this.locale = this.locale === 'uk' ? 'en' : 'uk';
      document.documentElement.lang = this.locale;
      this.renderUi();
    });
    this.uiRoot.querySelector('[data-act="toggle-audio"]')?.addEventListener('click', () => {
      this.audio.unlock();
      this.audio.toggleMute();
      this.renderUi();
    });
    this.uiRoot.querySelector('[data-act="pause"]')?.addEventListener('click', () => {
      if (this.playMode !== 'lan-client') {
        const snap = this.sim.getSnapshot();
        this.sim.setPaused(snap.status !== 'paused');
        this.renderUi();
      }
    });
  }

  dispose(): void {
    cancelAnimationFrame(this.rafId);
    window.removeEventListener('resize', this.onResize);
    window.removeEventListener('keydown', this.onKeyDown);
    this.closeLan();
    this.padView?.dispose();
    this.input.dispose();
    this.audio.dispose();
    this.renderer?.dispose();
    this.sim?.dispose();
  }
}
