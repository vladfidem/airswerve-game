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
import { AirswerveRenderer } from '../render/AirswerveRenderer';
import { JuiceState } from '../render/JuiceState';
import { ComicCalloutLayer } from '../render/ComicCalloutLayer';
import { SynthwaveAudio } from '../audio/SynthwaveAudio';
import { LocalInputManager } from '../input/LocalInputManager';
import { PointerInput } from '../input/PointerInput';
import { detectDeviceProfile, type DeviceProfile } from '../input/deviceProfile';
import { resolveCourtOrientation, type CourtOrientation } from '../input/orientationMath';
import {
  LanTransport,
  fetchLanInfo,
  type LanInfo,
  type TransportChannel,
} from '../net/LanTransport';
import {
  normalizeRoomCode,
  type GuestRole,
  type PeerPlayerInfo,
  type WirePacket,
} from '../net/SignalingProtocol';
import {
  MatchmakingClient,
  type MatchmakingOpponent,
} from '../net/MatchmakingClient';
import {
  fetchLeaderboard,
  submitMatchResult,
  type LeaderboardResponse,
} from '../net/LeaderboardClient';
import {
  ARENA_THEMES,
  getThemeById,
  isThemeUnlocked,
  type ArenaTheme,
  type ThemeId,
} from '../game/themes';
import { PlayerProfile } from '../profile/PlayerProfile';
import { detectDefaultLocale, t, type Locale } from '../i18n/messages';
import { PhoneGamepadView } from './PhoneGamepadView';

type UiView = 'lobby' | 'matchmaking' | 'lan-host' | 'lan-join' | 'playing' | 'pad';
type ActiveModal = 'none' | 'how-to-play' | 'settings' | 'themes' | 'leaderboard';

interface MatchOfferState {
  matchId: string;
  opponent: MatchmakingOpponent;
  expiresAtMs: number;
  expiresInSec: number;
  accepted: boolean;
}

interface EloDisplayState {
  matchId: string;
  newElo: number;
  delta: number;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatElapsed(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function formatEloDelta(delta: number): string {
  return delta >= 0 ? `+${delta}` : `${delta}`;
}

export class AppController {
  private readonly stageEl: HTMLElement;
  private readonly calloutEl: HTMLElement;
  private readonly uiRoot: HTMLElement;

  private sim!: GameSimulation;
  private renderer: AirswerveRenderer | null = null;
  private callouts!: ComicCalloutLayer;
  private readonly juice = new JuiceState();
  private readonly audio = new SynthwaveAudio();
  private readonly input = new LocalInputManager();
  private readonly profile = new PlayerProfile();
  private pointer: PointerInput | null = null;
  private readonly bot = new BotController(1, 'pro');

  private locale: Locale = detectDefaultLocale();
  private aiDifficulty: AiDifficulty = 'pro';
  private playMode: PlayMode = 'bot';
  private view: UiView = 'lobby';
  private activeModal: ActiveModal = 'none';
  private lastHelpDevice: DeviceProfile = 'desktop';
  private localMenuOpen = false;
  private modalReturnToPause = false;
  private editingLobbyName = false;
  private lbNameSaved = false;

  // Leaderboard modal state
  private lbLoading = false;
  private lbError = false;
  private lbData: LeaderboardResponse | null = null;
  private lbFetchSeq = 0;

  // Rematch & unlock progression state
  private localRematchReady = false;
  private remoteRematchReady = false;
  private recordedVictory = false;
  private newlyUnlockedThemes: ThemeId[] = [];

  // On-screen mobile thumb button states
  private touchSmash = false;
  private touchWave = false;

  // Matchmaking state
  private mm: MatchmakingClient | null = null;
  private mmWaitingCount = 1;
  private mmStartedAtMs = 0;
  private mmWarmupActive = false;
  private mmConnecting = false;
  private mmOffline = false;
  private mmNotice = '';
  private mmOffer: MatchOfferState | null = null;
  private mmTickTimer: number | null = null;

  // Online room / Elo state
  private lan: LanTransport | null = null;
  private lanInfo: LanInfo | null = null;
  private roomCode = '';
  private lanQrRole: GuestRole = 'screen';
  private lanPeerConnected = false;
  private lanGuestRole: GuestRole | null = null;
  private lanChannel: TransportChannel = 'none';
  private lanRttMs: number | null = null;
  private lanError = '';
  private autoStartOnPeerJoin = false;
  private currentMatchId: string | null = null;
  private matchToken: string | null = null;
  private matchRound = 1;
  private remoteOpponent: PeerPlayerInfo | null = null;
  private readonly submittedMatchIds = new Set<string>();
  private eloSyncing = false;
  private lastEloResult: EloDisplayState | null = null;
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
    touchSmashBtn?: HTMLElement;
    touchSmashSub?: HTMLElement;
    touchWaveBtn?: HTMLElement;
    touchWaveFill?: HTMLElement;
    touchWaveSub?: HTMLElement;
  } = {};

  private readonly onResize = () => {
    this.renderer?.resize();
    if (this.activeModal === 'how-to-play') {
      const next = detectDeviceProfile();
      if (next !== this.lastHelpDevice) {
        this.renderUi();
      }
    }
  };

  private readonly onKeyDown = (e: KeyboardEvent) => {
    if (e.code === 'Escape') {
      if (this.mmOffer) {
        return;
      }
      if (this.editingLobbyName) {
        this.editingLobbyName = false;
        this.renderUi();
        return;
      }
      if (this.activeModal !== 'none') {
        this.activeModal = 'none';
        if (this.modalReturnToPause) {
          this.modalReturnToPause = false;
        }
        this.renderUi();
        return;
      }
      if (this.view === 'playing') {
        this.togglePauseMenu();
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
      this.renderer = await AirswerveRenderer.create(this.stageEl);
      this.renderer.setLocalSide(0);
      this.renderer.resize();
      this.applyActiveTheme();
      this.pointer = new PointerInput(this.stageEl, (cx, cy) =>
        this.renderer ? this.renderer.unprojectToCourt(cx, cy) : null,
      );
    } catch {
      this.renderer = null;
      this.applyThemeCss(getThemeById(this.profile.getSnapshot().selectedThemeId));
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

    // Direct 2nd-device join via URL (?join=XXXX&role=screen)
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

  private getLocalPeerInfo(): PeerPlayerInfo {
    const snap = this.profile.getSnapshot();
    return {
      id: snap.id,
      nickname: this.profile.getDisplayName(),
      elo: snap.elo,
    };
  }

  private getActiveMatchResultId(): string | null {
    const base = this.currentMatchId ?? this.matchToken;
    if (!base) return null;
    return this.matchRound > 1 ? `${base}-r${this.matchRound}` : base;
  }

  private isRankedOnlineMatch(): boolean {
    if (this.playMode !== 'lan-host' && this.playMode !== 'lan-client') return false;
    if (this.lanGuestRole === 'pad') return false;
    const localId = this.profile.getSnapshot().id;
    return Boolean(localId && this.remoteOpponent?.id && this.getActiveMatchResultId());
  }

  private getCurrentOrientation(): CourtOrientation {
    if (this.renderer) {
      return this.renderer.getOrientation();
    }
    const localSide = this.playMode === 'lan-client' ? 1 : 0;
    return resolveCourtOrientation(window.innerWidth, window.innerHeight, localSide);
  }

  private getSideLabels(): [string, string] {
    const loc = this.locale;
    if (this.playMode === 'bot') {
      return [t(loc, 'hudYou'), t(loc, 'hudBot')];
    }
    if (this.playMode === 'lan-host') {
      return [
        this.profile.getDisplayName(),
        this.remoteOpponent?.nickname ?? t(loc, 'hudFuchsia'),
      ];
    }
    if (this.playMode === 'lan-client') {
      return [
        this.remoteOpponent?.nickname ?? t(loc, 'hudCyan'),
        this.profile.getDisplayName(),
      ];
    }
    return [t(loc, 'hudCyan'), t(loc, 'hudFuchsia')];
  }

  private getVictoryTitle(winner: GameSnapshot['winner']): string {
    const loc = this.locale;
    if (winner === null) {
      return t(loc, 'victoryDraw');
    }
    if (this.playMode === 'bot') {
      return winner === 0 ? t(loc, 'victoryYou') : t(loc, 'victoryBot');
    }
    if (this.playMode === 'lan-host' || this.playMode === 'lan-client') {
      const [leftName, rightName] = this.getSideLabels();
      const winnerName = winner === 0 ? leftName : rightName;
      return t(loc, 'victoryNamed').replace('{name}', winnerName);
    }
    return winner === 0 ? t(loc, 'victoryP1') : t(loc, 'victoryP2');
  }

  private togglePauseMenu(): void {
    if (this.playMode === 'lan-client') {
      this.localMenuOpen = !this.localMenuOpen;
      this.renderUi();
      return;
    }
    const snap = this.sim.getSnapshot();
    if (snap.status === 'playing' || snap.status === 'serve' || snap.status === 'paused') {
      this.sim.setPaused(snap.status !== 'paused');
      this.pointer?.resetTriggers();
      this.touchSmash = false;
      this.touchWave = false;
      this.renderUi();
    }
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

  private readLocalSinglePlayerInput(snapshot: GameSnapshot, localSide: 0 | 1): PlayerInput {
    const orientation = this.getCurrentOrientation();
    const kbHasMove = this.input.hasMovementInput(true);
    if (kbHasMove) {
      this.pointer?.clearMouseFollow();
    }

    const kb = this.input.readPlayer1(true, orientation);
    const playerPos = snapshot.players[localSide];
    const ptr =
      this.pointer && !this.localMenuOpen && !this.mmOffer && snapshot.status !== 'paused'
        ? this.pointer.readPointer({ x: playerPos.x, y: playerPos.y }, orientation)
        : { hasTarget: false, moveX: 0, moveY: 0, smash: false, wave: false };

    const usePointerMove = !kbHasMove && ptr.hasTarget;
    return {
      moveX: usePointerMove ? ptr.moveX : kb.moveX,
      moveY: usePointerMove ? ptr.moveY : kb.moveY,
      smash: kb.smash || ptr.smash || this.touchSmash,
      wave: kb.wave || ptr.wave || this.touchWave,
    };
  }

  private readonly frameLoop = (nowMs: number) => {
    const dt = Math.min(0.05, Math.max(0.001, (nowMs - this.lastFrameMs) / 1000));
    this.lastFrameMs = nowMs;

    const { simFrozen } = this.juice.advance(dt);
    let snapshot: GameSnapshot;

    if (this.playMode === 'lan-client' && this.view === 'playing') {
      snapshot = this.remoteSnapshot ?? this.sim.getSnapshot();
      this.netSendAccum += dt;
      if (this.netSendAccum >= 1 / 60) {
        this.netSendAccum = 0;
        const p2Inp =
          this.localMenuOpen || this.mmOffer
            ? ZERO_INPUT
            : this.readLocalSinglePlayerInput(snapshot, 1);
        this.lan?.sendPacket({
          t: 'in',
          input: p2Inp,
          seq: this.netSeq++,
          ts: nowMs,
        });
      }
    } else {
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
          const filtered =
            this.view === 'playing'
              ? collectedEvents
              : collectedEvents.filter((e) => e.type !== 'callout');
          if (filtered.length > 0) {
            this.juice.ingest(filtered);
            this.audio.ingestEvents(filtered);
          }
          this.broadcastHostPackets(collectedEvents, nowMs);
        }
      }

      snapshot = this.sim.getSnapshot();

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
      if (this.view === 'playing') {
        this.callouts.sync(this.juice.callouts, this.renderer, this.locale);
      } else {
        this.callouts.clear();
      }
    }

    if (this.view === 'playing') {
      this.updateLiveHud(snapshot);
      if (snapshot.status !== this.lastHudStatus) {
        const prev = this.lastHudStatus;
        this.lastHudStatus = snapshot.status;
        if (snapshot.status === 'victory') {
          this.handleVictoryReached(snapshot);
          this.renderUi();
        } else if (snapshot.status === 'paused') {
          this.renderUi();
        } else if (prev === 'victory' && snapshot.status === 'serve') {
          this.localRematchReady = false;
          this.remoteRematchReady = false;
          this.recordedVictory = false;
          this.newlyUnlockedThemes = [];
          this.lastEloResult = null;
          this.eloSyncing = false;
          if (this.playMode === 'lan-client') {
            this.matchRound += 1;
          }
          this.renderUi();
        }
      }
    }

    this.rafId = requestAnimationFrame(this.frameLoop);
  };

  private resolveInputs(): [PlayerInput, PlayerInput] {
    if (this.view !== 'playing' || this.activeModal !== 'none' || this.mmOffer) {
      return [ZERO_INPUT, ZERO_INPUT];
    }
    const snap = this.sim.getSnapshot();
    if (this.playMode === 'local') {
      return [this.input.readPlayer1(false, 'horizontal'), this.input.readPlayer2()];
    }
    if (this.playMode === 'bot') {
      return [this.readLocalSinglePlayerInput(snap, 0), this.bot.computeInput(snap)];
    }
    if (this.playMode === 'lan-host') {
      const p2 = this.lanPeerConnected ? this.remoteP2Input : this.bot.computeInput(snap);
      return [this.readLocalSinglePlayerInput(snap, 0), p2];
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

  private applyThemeCss(theme: ArenaTheme): void {
    const root = document.documentElement.style;
    root.setProperty('--void-velvet', theme.css.velvet);
    root.setProperty('--ink-slab', theme.css.inkSlab);
    root.setProperty('--volt-cyan', theme.css.p1);
    root.setProperty('--acid-fuchsia', theme.css.p2);
    root.setProperty('--toxic-lime', theme.css.accent);
    root.setProperty('--paper-cream', theme.css.cream);
  }

  private applyActiveTheme(): void {
    const theme = getThemeById(this.profile.getSnapshot().selectedThemeId);
    this.applyThemeCss(theme);
    this.renderer?.setTheme(theme);
  }

  private handleVictoryReached(snap: GameSnapshot): void {
    if (this.recordedVictory) return;
    this.recordedVictory = true;
    const localSide = this.playMode === 'lan-client' ? 1 : 0;
    const won = snap.winner === localSide;
    const vsMasterAi = this.playMode === 'bot' && this.aiDifficulty === 'acid';
    const { newlyUnlocked } = this.profile.recordMatchOutcome({
      won,
      vsMasterAi,
      maxBallSpeed: snap.stats.maxBallSpeed,
      longestRally: snap.stats.longestRally,
    });
    this.newlyUnlockedThemes = newlyUnlocked;

    if (this.isRankedOnlineMatch()) {
      if (this.playMode === 'lan-host') {
        void this.submitHostMatchResult(snap);
      } else if (this.playMode === 'lan-client') {
        this.eloSyncing = true;
      }
    }
  }

  private async submitHostMatchResult(snap: GameSnapshot): Promise<void> {
    const matchId = this.getActiveMatchResultId();
    const opp = this.remoteOpponent;
    if (!matchId || !opp?.id || this.submittedMatchIds.has(matchId)) return;

    const hostSnap = this.profile.getSnapshot();
    const hostInfo = { id: hostSnap.id, nickname: this.profile.getDisplayName() };
    const guestInfo = { id: opp.id, nickname: opp.nickname };
    const hostWon = snap.winner === 0;
    const winner = hostWon ? hostInfo : guestInfo;
    const loser = hostWon ? guestInfo : hostInfo;
    const winnerScore = hostWon ? snap.score[0] : snap.score[1];
    const loserScore = hostWon ? snap.score[1] : snap.score[0];

    this.submittedMatchIds.add(matchId);
    this.eloSyncing = true;
    this.renderUi();

    const res = await submitMatchResult({
      matchId,
      roomCode: this.roomCode || undefined,
      winner,
      loser,
      winnerScore,
      loserScore,
      maxSpeed: snap.stats.maxBallSpeed,
      longestRally: snap.stats.longestRally,
    });

    this.eloSyncing = false;
    if (!res.ok) {
      if (this.view === 'playing') {
        this.renderUi();
      }
      return;
    }

    const newHostElo = hostWon ? res.data.winnerElo : res.data.loserElo;
    const hostDelta = hostWon ? res.data.winnerDelta : res.data.loserDelta;
    this.profile.setElo(newHostElo);
    this.lastEloResult = {
      matchId,
      newElo: newHostElo,
      delta: hostDelta,
    };

    this.lan?.sendPacket({
      t: 'elo-update',
      matchId,
      winnerElo: res.data.winnerElo,
      loserElo: res.data.loserElo,
      winnerDelta: res.data.winnerDelta,
      loserDelta: res.data.loserDelta,
      winnerId: winner.id,
      loserId: loser.id,
    });

    if (this.view === 'playing') {
      this.renderUi();
    }
  }

  private startMatch(
    playMode: PlayMode,
    options?: { preserveMatchmaking?: boolean; isRematch?: boolean },
  ): void {
    this.audio.unlock();
    if (!options?.preserveMatchmaking && (this.mm || this.mmWarmupActive)) {
      this.closeMatchmaking();
    }
    this.playMode = playMode;
    this.view = 'playing';
    this.activeModal = 'none';
    this.localMenuOpen = false;
    this.modalReturnToPause = false;
    this.localRematchReady = false;
    this.remoteRematchReady = false;
    this.recordedVictory = false;
    this.newlyUnlockedThemes = [];
    this.lastEloResult = null;
    this.eloSyncing = false;
    if (options?.isRematch && playMode === 'lan-host') {
      this.matchRound += 1;
    }
    this.touchSmash = false;
    this.touchWave = false;
    this.pointer?.resetTriggers();
    this.pointer?.clearMouseFollow();
    this.renderer?.setLocalSide(playMode === 'lan-client' ? 1 : 0);
    this.bot.setDifficulty(this.aiDifficulty);
    this.juice.reset();
    this.callouts.clear();
    this.sim.reset({ status: 'serve', aiDifficulty: this.aiDifficulty });
    this.lastHudStatus = 'serve';
    this.renderUi();
  }

  private returnToLobby(): void {
    this.closeMatchmaking();
    this.closeLan();
    this.view = 'lobby';
    this.activeModal = 'none';
    this.editingLobbyName = false;
    this.localMenuOpen = false;
    this.modalReturnToPause = false;
    this.playMode = 'bot';
    this.remoteSnapshot = null;
    this.lastEloResult = null;
    this.eloSyncing = false;
    this.touchSmash = false;
    this.touchWave = false;
    this.pointer?.resetTriggers();
    this.renderer?.setLocalSide(0);
    this.juice.reset();
    this.callouts.clear();
    this.sim.reset({ status: 'attract', aiDifficulty: this.aiDifficulty });
    this.lastHudStatus = 'attract';
    this.renderUi();
  }

  // ---- Quick Matchmaking ----

  private ensureMmTickTimer(): void {
    if (this.mmTickTimer !== null) return;
    this.mmTickTimer = window.setInterval(() => {
      if (!this.mm && !this.mmOffer) {
        this.stopMmTickTimer();
        return;
      }
      this.updateMatchmakingTimersDom();
    }, 250);
  }

  private stopMmTickTimer(): void {
    if (this.mmTickTimer !== null) {
      clearInterval(this.mmTickTimer);
      this.mmTickTimer = null;
    }
  }

  private updateMatchmakingTimersDom(): void {
    const elapsedText = formatElapsed(Date.now() - this.mmStartedAtMs);
    const elapsedEl = this.uiRoot.querySelector('[data-mm-elapsed]');
    if (elapsedEl) elapsedEl.textContent = elapsedText;

    const pillTimeEl = this.uiRoot.querySelector('[data-mm-pill-time]');
    if (pillTimeEl) pillTimeEl.textContent = elapsedText;

    if (this.mmOffer) {
      const remainingMs = Math.max(0, this.mmOffer.expiresAtMs - Date.now());
      const remainingSec = Math.ceil(remainingMs / 1000);
      const pct =
        this.mmOffer.expiresInSec > 0
          ? Math.max(0, Math.min(100, (remainingMs / (this.mmOffer.expiresInSec * 1000)) * 100))
          : 0;
      const cdEl = this.uiRoot.querySelector('[data-mm-countdown]');
      if (cdEl) cdEl.textContent = `${remainingSec}${t(this.locale, 'mmExpiresIn')}`;
      const fillEl = this.uiRoot.querySelector('[data-mm-countdown-fill]') as HTMLElement | null;
      if (fillEl) fillEl.style.width = `${pct.toFixed(1)}%`;
    }
  }

  private closeMatchmaking(): void {
    this.stopMmTickTimer();
    if (this.mm) {
      try {
        this.mm.leaveQueue();
      } catch {
        // Ignore if socket already closed
      }
      this.mm.dispose();
      this.mm = null;
    }
    this.mmWarmupActive = false;
    this.mmConnecting = false;
    this.mmOffline = false;
    this.mmOffer = null;
    this.mmNotice = '';
  }

  private async openQuickMatch(): Promise<void> {
    this.audio.unlock();
    this.closeLan();
    this.closeMatchmaking();

    this.view = 'matchmaking';
    this.activeModal = 'none';
    this.mmStartedAtMs = Date.now();
    this.mmWaitingCount = 1;
    this.mmNotice = '';
    this.mmOffline = false;
    this.mmConnecting = false;
    this.mmWarmupActive = false;
    this.mmOffer = null;
    this.ensureMmTickTimer();

    const snap = this.profile.getSnapshot();
    const client = new MatchmakingClient({
      onQueueStatus: (waitingCount) => {
        this.mmWaitingCount = Math.max(1, waitingCount);
        const countEl = this.uiRoot.querySelector('[data-mm-waiting]');
        if (countEl) {
          countEl.textContent = String(this.mmWaitingCount);
        } else if (this.view === 'matchmaking') {
          this.renderUi();
        }
      },
      onMatchFound: (msg) => {
        if (this.mmWarmupActive && this.view === 'playing') {
          this.sim.setPaused(true);
          this.pointer?.resetTriggers();
          this.touchSmash = false;
          this.touchWave = false;
        }
        this.mmNotice = '';
        this.mmOffer = {
          matchId: msg.matchId,
          opponent: msg.opponent,
          expiresInSec: Math.max(1, msg.expiresInSec),
          expiresAtMs: Date.now() + Math.max(1, msg.expiresInSec) * 1000,
          accepted: false,
        };
        this.audio.unlock();
        this.ensureMmTickTimer();
        this.renderUi();
      },
      onMatchAccepted: () => {
        if (this.mmOffer) {
          this.renderUi();
        }
      },
      onMatchReady: (msg) => {
        this.handleMatchReady(msg);
      },
      onMatchCancelled: (msg) => {
        const wasWarmup = this.mmWarmupActive;
        this.mmOffer = null;
        if (msg.reason === 'declined') {
          this.mmNotice = t(this.locale, 'mmCancelledDeclined');
        } else if (msg.reason === 'timeout') {
          this.mmNotice = t(this.locale, 'mmCancelledTimeout');
        } else {
          this.mmNotice = t(this.locale, 'mmCancelledOpponentLeft');
        }

        if (msg.requeued) {
          if (wasWarmup && this.view === 'playing') {
            this.sim.setPaused(false);
          }
          this.renderUi();
        } else {
          this.closeMatchmaking();
          if (wasWarmup && this.view === 'playing') {
            this.sim.setPaused(false);
            this.renderUi();
          } else {
            this.view = 'matchmaking';
            this.renderUi();
          }
        }
      },
      onError: () => {
        this.mmOffline = true;
        this.mmNotice = t(this.locale, 'mmOffline');
        if (this.view === 'matchmaking') {
          this.renderUi();
        }
      },
      onClose: () => {
        if (!this.mmConnecting && this.view === 'matchmaking' && !this.mmOffline) {
          this.mmOffline = true;
          this.mmNotice = t(this.locale, 'mmOffline');
          this.renderUi();
        }
      },
    });
    this.mm = client;
    this.renderUi();

    try {
      await client.joinQueue({
        playerId: snap.id,
        nickname: this.profile.getDisplayName(),
        elo: snap.elo,
      });
      if (
        this.mm === client &&
        this.view === 'matchmaking' &&
        !this.mmOffline &&
        !this.uiRoot.querySelector('[data-act="mm-warmup"]')
      ) {
        this.renderUi();
      }
    } catch {
      if (this.mm === client) {
        this.mmOffline = true;
        this.mmNotice = t(this.locale, 'mmOffline');
        this.renderUi();
      }
    }
  }

  private handleMatchReady(msg: {
    matchId: string;
    roomCode: string;
    role: 'host' | 'guest';
    opponent: MatchmakingOpponent;
  }): void {
    this.mmOffer = null;
    this.mmWarmupActive = false;
    this.mmConnecting = true;
    this.mmNotice = '';
    this.stopMmTickTimer();

    if (this.mm) {
      this.mm.dispose();
      this.mm = null;
    }

    this.currentMatchId = msg.matchId;
    this.matchRound = 1;
    this.matchToken = null;
    this.remoteOpponent = {
      nickname: msg.opponent.nickname,
      elo: msg.opponent.elo,
    };
    this.lastEloResult = null;
    this.eloSyncing = false;
    this.view = 'matchmaking';
    this.renderUi();

    if (msg.role === 'host') {
      void this.startMatchedHost(msg.roomCode);
    } else {
      this.startLanJoin(msg.roomCode, 'screen', { preserveMatchMeta: true });
    }
  }

  private async startMatchedHost(roomCode: string): Promise<void> {
    this.closeLan();
    this.playMode = 'lan-host';
    this.roomCode = roomCode;
    this.lanQrRole = 'screen';
    this.autoStartOnPeerJoin = true;
    this.lan = this.createHostTransport();

    try {
      await this.lan.hostRoom(roomCode, this.getLocalPeerInfo());
    } catch {
      this.autoStartOnPeerJoin = false;
      this.mmConnecting = false;
      this.mmOffline = true;
      this.mmNotice = t(this.locale, 'lanDisconnected');
      this.renderUi();
    }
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
    this.autoStartOnPeerJoin = false;
    this.currentMatchId = null;
    this.matchToken = null;
    this.matchRound = 1;
    this.remoteOpponent = null;
    this.lastEloResult = null;
    this.eloSyncing = false;
  }

  private createHostTransport(): LanTransport {
    return new LanTransport({
      onRoomCreated: (code) => {
        this.roomCode = code;
        if (this.view === 'lan-host') {
          void this.renderLanHostPanel();
        }
      },
      onPeerJoined: (role, matchToken, opponent) => {
        this.lanPeerConnected = true;
        this.lanGuestRole = role;
        if (matchToken) {
          this.matchToken = matchToken;
        }
        if (opponent) {
          this.remoteOpponent = opponent;
        }
        if (this.autoStartOnPeerJoin && role === 'screen') {
          this.autoStartOnPeerJoin = false;
          this.mmConnecting = false;
          this.startMatch('lan-host');
          return;
        }
        if (this.view === 'lan-host') {
          void this.renderLanHostPanel();
        }
      },
      onPeerLeft: () => {
        this.lanPeerConnected = false;
        this.lanGuestRole = null;
        if (this.view === 'lan-host') {
          void this.renderLanHostPanel();
        } else if (this.view === 'playing' && this.playMode === 'lan-host') {
          this.renderUi();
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
        } else if (pkt.t === 'rematch-vote') {
          this.remoteRematchReady = pkt.ready;
          if (this.localRematchReady && this.remoteRematchReady) {
            this.startMatch('lan-host', { isRematch: true });
          } else if (this.view === 'playing') {
            this.renderUi();
          }
        }
      },
      onError: (reason) => {
        this.lanError = reason;
        if (this.view === 'lan-host') {
          void this.renderLanHostPanel();
        }
      },
    });
  }

  private async openLanHost(): Promise<void> {
    this.audio.unlock();
    this.closeMatchmaking();
    this.closeLan();
    this.view = 'lan-host';
    this.activeModal = 'none';
    this.playMode = 'lan-host';
    this.lanQrRole = 'screen';
    this.renderUi();

    this.lan = this.createHostTransport();

    try {
      await this.lan.hostRoom(undefined, this.getLocalPeerInfo());
    } catch {
      this.lanError = t(this.locale, 'lanDisconnected');
      void this.renderLanHostPanel();
    }
  }

  private startLanJoin(
    code: string,
    role: GuestRole,
    options?: { preserveMatchMeta?: boolean },
  ): void {
    this.audio.unlock();
    if (role === 'pad') {
      this.enterPhonePad(code);
      return;
    }

    const savedMatchId = options?.preserveMatchMeta ? this.currentMatchId : null;
    const savedOpponent = options?.preserveMatchMeta ? this.remoteOpponent : null;
    this.closeLan();
    this.currentMatchId = savedMatchId;
    this.remoteOpponent = savedOpponent;
    this.roomCode = code;
    this.playMode = 'lan-client';
    this.view = options?.preserveMatchMeta ? 'matchmaking' : 'lan-join';
    this.activeModal = 'none';
    this.lanError = '';
    this.renderer?.setLocalSide(1);
    this.renderUi();

    this.lan = new LanTransport({
      onJoined: (_joinedCode, _joinedRole, matchToken, opponent) => {
        this.lanPeerConnected = true;
        this.mmConnecting = false;
        if (matchToken) {
          this.matchToken = matchToken;
        }
        if (opponent) {
          this.remoteOpponent = opponent;
        }
        this.view = 'playing';
        this.localMenuOpen = false;
        this.localRematchReady = false;
        this.remoteRematchReady = false;
        this.recordedVictory = false;
        this.newlyUnlockedThemes = [];
        this.lastEloResult = null;
        this.eloSyncing = false;
        this.lastHudStatus = 'serve';
        this.juice.reset();
        this.callouts.clear();
        this.renderer?.setLocalSide(1);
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
        } else if (pkt.t === 'rematch-vote') {
          this.remoteRematchReady = pkt.ready;
          if (this.view === 'playing') {
            this.renderUi();
          }
        } else if (pkt.t === 'elo-update') {
          const localId = this.profile.getSnapshot().id;
          const isWinner = pkt.winnerId
            ? pkt.winnerId === localId
            : (this.remoteSnapshot?.winner ?? null) === 1;
          const newElo = isWinner ? pkt.winnerElo : pkt.loserElo;
          const delta = isWinner ? pkt.winnerDelta : pkt.loserDelta;
          this.profile.setElo(newElo);
          this.eloSyncing = false;
          this.lastEloResult = {
            matchId: pkt.matchId,
            newElo,
            delta,
          };
          if (this.view === 'playing') {
            this.renderUi();
          }
        }
      },
      onPeerLeft: () => {
        this.lanPeerConnected = false;
        this.mmConnecting = false;
        this.lanError = t(this.locale, 'lanDisconnected');
        this.view = 'lan-join';
        this.renderUi();
      },
      onError: () => {
        this.mmConnecting = false;
        this.lanError = t(this.locale, 'lanInvalidCode');
        this.view = 'lan-join';
        this.renderUi();
      },
    });

    void this.lan.joinRoom(code, 'screen', this.getLocalPeerInfo()).catch(() => {
      this.mmConnecting = false;
      this.lanError = t(this.locale, 'lanDisconnected');
      this.view = 'lan-join';
      this.renderUi();
    });
  }

  // ---- Leaderboard ----

  private async openLeaderboard(): Promise<void> {
    this.activeModal = 'leaderboard';
    this.lbNameSaved = false;
    this.renderUi();
    await this.loadLeaderboard();
  }

  private async loadLeaderboard(): Promise<void> {
    const seq = ++this.lbFetchSeq;
    this.lbLoading = true;
    this.lbError = false;
    if (this.activeModal === 'leaderboard') {
      this.renderUi();
    }

    const res = await fetchLeaderboard(this.profile.getSnapshot().id);
    if (seq !== this.lbFetchSeq) return;

    this.lbLoading = false;
    if (res.ok) {
      this.lbData = res.data;
      this.lbError = false;
    } else {
      this.lbError = true;
    }
    if (this.activeModal === 'leaderboard') {
      this.renderUi();
    }
  }

  // ---- Rendering ----

  private renderMatchOfferHtml(): string {
    if (!this.mmOffer) return '';
    const loc = this.locale;
    const offer = this.mmOffer;
    const remainingMs = Math.max(0, offer.expiresAtMs - Date.now());
    const remainingSec = Math.ceil(remainingMs / 1000);
    const pct = Math.max(0, Math.min(100, (remainingMs / (offer.expiresInSec * 1000)) * 100));

    return `
      <div class="center-modal">
        <div class="halftone-panel modal-card match-found-card" role="dialog" aria-modal="true" aria-label="${t(loc, 'mmFoundTitle')}">
          <h2 class="modal-title" style="color:var(--toxic-lime);">${t(loc, 'mmFoundTitle')}</h2>

          <div class="match-opponent-box">
            <span class="hud-metric-label">${t(loc, 'mmOpponentLabel')}</span>
            <div class="match-opponent-name">${escapeHtml(offer.opponent.nickname)}</div>
            <span class="player-badge-elo">${t(loc, 'profileEloLabel')} ${offer.opponent.elo}</span>
          </div>

          <div class="match-countdown-wrap">
            <div class="match-countdown-num" data-mm-countdown>${remainingSec}${t(loc, 'mmExpiresIn')}</div>
            <div class="match-countdown-bar">
              <span class="match-countdown-fill" data-mm-countdown-fill style="width:${pct.toFixed(1)}%;"></span>
            </div>
          </div>

          ${
            offer.accepted
              ? `<div class="rematch-banner rematch-banner--ready">${t(loc, 'mmAcceptedWaiting')}</div>`
              : ''
          }

          <div class="modal-actions">
            <button type="button" class="btn btn--lime" data-act="mm-accept" ${offer.accepted ? 'disabled' : ''}>${t(loc, 'mmAcceptBtn')}</button>
            <button type="button" class="btn btn--fuchsia" data-act="mm-decline">${t(loc, 'mmDeclineBtn')}</button>
          </div>
        </div>
      </div>
    `;
  }

  private renderWarmupPillHtml(): string {
    if (!this.mmWarmupActive || !this.mm || this.mmOffer) return '';
    const loc = this.locale;
    return `
      <div class="mm-hud-pill" data-hud="mm-pill">
        <span class="mm-hud-dot"></span>
        <span class="mm-hud-text">${t(loc, 'mmWarmupPill')} · <span data-mm-pill-time>${formatElapsed(Date.now() - this.mmStartedAtMs)}</span></span>
        <button type="button" class="mm-hud-cancel" data-act="mm-cancel">${t(loc, 'mmCancelBtn')}</button>
      </div>
    `;
  }

  private renderModalHtml(): string {
    const loc = this.locale;

    if (this.activeModal === 'leaderboard') {
      const snap = this.profile.getSnapshot();
      const displayName = this.profile.getDisplayName();
      let bodyHtml = '';

      if (this.lbLoading) {
        bodyHtml = `<div class="lb-state-box">${t(loc, 'lbLoading')}</div>`;
      } else if (this.lbError) {
        bodyHtml = `
          <div class="lb-state-box">
            <span>${t(loc, 'lbOffline')}</span>
            <button type="button" class="btn btn--cyan btn--compact" data-act="lb-retry">${t(loc, 'lbRetry')}</button>
          </div>
        `;
      } else if (!this.lbData || this.lbData.entries.length === 0) {
        bodyHtml = `<div class="lb-state-box">${t(loc, 'lbEmpty')}</div>`;
      } else {
        const selfInTop = this.lbData.entries.some((e) => e.id === snap.id);
        const rowsHtml = this.lbData.entries
          .map((e) => {
            const isSelf = e.id === snap.id;
            const rankClass =
              e.rank === 1
                ? 'lb-row--top1'
                : e.rank === 2
                  ? 'lb-row--top2'
                  : e.rank === 3
                    ? 'lb-row--top3'
                    : '';
            const classes = [rankClass, isSelf ? 'lb-row--self' : ''].filter(Boolean).join(' ');
            return `
              <tr class="${classes}">
                <td>#${e.rank}</td>
                <td class="lb-name-cell">${escapeHtml(e.nickname)}${isSelf ? `<span class="lb-you-tag">${t(loc, 'lbYouBadge')}</span>` : ''}</td>
                <td class="lb-col-num lb-elo-val">${e.elo}</td>
                <td class="lb-col-num">${e.wins}/${e.losses}</td>
                <td class="lb-col-num lb-col-hide-sm">${e.bestSpeed.toFixed(1)}x / ${e.bestRally}</td>
              </tr>
            `;
          })
          .join('');

        const selfFooter =
          !selfInTop && this.lbData.self
            ? `
              <div class="lb-self-footer">
                <span><strong>${t(loc, 'lbYourRank')}:</strong> #${this.lbData.self.rank} · ${escapeHtml(this.lbData.self.nickname)}</span>
                <span class="lb-elo-val">${this.lbData.self.elo} ${t(loc, 'profileEloLabel')} · ${this.lbData.self.wins}/${this.lbData.self.losses}</span>
              </div>
            `
            : !selfInTop
              ? `
              <div class="lb-self-footer">
                <span><strong>${t(loc, 'lbYourRank')}:</strong> ${t(loc, 'lbUnranked')}</span>
                <span class="lb-elo-val">${snap.elo} ${t(loc, 'profileEloLabel')}</span>
              </div>
            `
              : '';

        bodyHtml = `
          <div class="lb-table-wrap">
            <table class="lb-table">
              <thead>
                <tr>
                  <th>${t(loc, 'lbColRank')}</th>
                  <th>${t(loc, 'lbColPlayer')}</th>
                  <th class="lb-col-num">${t(loc, 'lbColElo')}</th>
                  <th class="lb-col-num">${t(loc, 'lbColWL')}</th>
                  <th class="lb-col-num lb-col-hide-sm">${t(loc, 'lbColBest')}</th>
                </tr>
              </thead>
              <tbody>${rowsHtml}</tbody>
            </table>
          </div>
          ${selfFooter}
        `;
      }

      return `
        <div class="center-modal" data-modal-backdrop>
          <div class="halftone-panel modal-card lb-modal-card" role="dialog" aria-modal="true" aria-label="${t(loc, 'lbTitle')}">
            <div class="lb-header">
              <h2 class="modal-title" style="color:var(--toxic-lime);text-align:left;font-size:1.55rem;">${t(loc, 'lbTitle')}</h2>
              <span class="lb-subtitle">${t(loc, 'lbSubtitle')}</span>
            </div>

            <form class="lb-editor" data-lb-name-form>
              <label for="lb-nickname-input" class="hud-metric-label">${t(loc, 'lbNicknameLabel')}</label>
              <input
                id="lb-nickname-input"
                type="text"
                maxlength="16"
                class="inline-name-input"
                value="${escapeHtml(displayName)}"
                placeholder="${t(loc, 'profileNamePlaceholder')}"
              />
              <button type="submit" class="btn btn--lime btn--compact">
                ${this.lbNameSaved ? t(loc, 'profileNameSaved') : t(loc, 'profileSaveName')}
              </button>
            </form>

            ${bodyHtml}

            <div class="modal-actions">
              <button type="button" class="btn btn--cyan" data-act="close-modal">${t(loc, 'closeBtn')}</button>
            </div>
          </div>
        </div>
      `;
    }

    if (this.activeModal === 'how-to-play') {
      const device = detectDeviceProfile();
      this.lastHelpDevice = device;
      const controlsHtml =
        device === 'touch'
          ? `
              <p>${t(loc, 'controlsTouchTip')}</p>
              <p style="color:var(--toxic-lime);">${t(loc, 'controlsGamepadHint')}</p>
            `
          : `
              <p>${t(loc, 'controlsMouseTip')}</p>
              <p>${t(loc, 'controlsP1')}</p>
              <p>${t(loc, 'controlsP2')}</p>
              <p style="color:var(--toxic-lime);">${t(loc, 'controlsGamepadHint')}</p>
            `;

      return `
        <div class="center-modal" data-modal-backdrop>
          <div class="halftone-panel modal-card modal-card--wide" role="dialog" aria-modal="true" aria-label="${t(loc, 'howToPlayTitle')}">
            <h2 class="modal-title" style="color:var(--volt-cyan);">${t(loc, 'howToPlayTitle')}</h2>

            <div class="modal-rules-list">
              <div class="modal-rule-row modal-rule-row--cyan">
                <span class="rule-step">01</span>
                <div>
                  <div class="rule-title">${t(loc, 'ruleMoveSmash')}</div>
                  <p class="rule-desc">${t(loc, 'ruleMoveSmashDesc')}</p>
                </div>
              </div>
              <div class="modal-rule-row modal-rule-row--lime">
                <span class="rule-step">02</span>
                <div>
                  <div class="rule-title">${t(loc, 'ruleWave')}</div>
                  <p class="rule-desc">${t(loc, 'ruleWaveDesc')}</p>
                </div>
              </div>
              <div class="modal-rule-row modal-rule-row--fuchsia">
                <span class="rule-step">03</span>
                <div>
                  <div class="rule-title">${t(loc, 'ruleWin')}</div>
                  <p class="rule-desc">${t(loc, 'ruleWinDesc')}</p>
                </div>
              </div>
            </div>

            <div class="modal-controls-box">
              <div class="hud-metric-label">${t(loc, 'controlsTitle')}</div>
              ${controlsHtml}
            </div>

            <div class="modal-actions">
              <button type="button" class="btn btn--lime" data-act="close-modal">${t(loc, 'closeBtn')}</button>
            </div>
          </div>
        </div>
      `;
    }

    if (this.activeModal === 'themes') {
      const snap = this.profile.getSnapshot();
      const cardsHtml = ARENA_THEMES.map((theme) => {
        const unlocked = isThemeUnlocked(theme.id, snap);
        const equipped = snap.selectedThemeId === theme.id;
        const classes = [
          'theme-card',
          equipped ? 'theme-card--active' : '',
          !unlocked ? 'theme-card--locked' : '',
        ]
          .filter(Boolean)
          .join(' ');
        const statusText = equipped
          ? t(loc, 'themeEquipped')
          : unlocked
            ? ''
            : `${t(loc, 'themeLocked')} · ${t(loc, theme.unlockKey)}`;
        return `
          <button type="button" class="${classes}" data-theme-id="${theme.id}" ${!unlocked ? 'disabled' : ''}>
            <div class="theme-swatches">
              <span class="theme-dot" style="background:${theme.css.p1};"></span>
              <span class="theme-dot" style="background:${theme.css.p2};"></span>
              <span class="theme-dot" style="background:${theme.css.accent};"></span>
            </div>
            <div class="theme-name">${t(loc, theme.nameKey)}</div>
            <div class="theme-meta">${statusText || t(loc, theme.unlockKey)}</div>
          </button>
        `;
      }).join('');

      return `
        <div class="center-modal" data-modal-backdrop>
          <div class="halftone-panel modal-card modal-card--wide" role="dialog" aria-modal="true" aria-label="${t(loc, 'themesTitle')}">
            <h2 class="modal-title" style="color:var(--acid-fuchsia);">${t(loc, 'themesTitle')}</h2>
            <div class="themes-grid">${cardsHtml}</div>
            <div class="modal-actions">
              <button type="button" class="btn btn--cyan" data-act="close-modal">${t(loc, 'closeBtn')}</button>
            </div>
          </div>
        </div>
      `;
    }

    if (this.activeModal === 'settings') {
      const soundOn = !this.audio.isMuted();
      return `
        <div class="center-modal" data-modal-backdrop>
          <div class="halftone-panel modal-card" role="dialog" aria-modal="true" aria-label="${t(loc, 'settingsTitle')}">
            <h2 class="modal-title" style="color:var(--toxic-lime);">${t(loc, 'settingsTitle')}</h2>

            <div class="settings-rows">
              <div class="settings-row">
                <span class="settings-label">${t(loc, 'languageLabel')}</span>
                <div class="difficulty-pills">
                  <button type="button" class="diff-pill ${loc === 'uk' ? 'diff-pill--active-pro' : ''}" data-act="set-lang-uk">${t(loc, 'languageUk')}</button>
                  <button type="button" class="diff-pill ${loc === 'en' ? 'diff-pill--active-chill' : ''}" data-act="set-lang-en">${t(loc, 'languageEn')}</button>
                </div>
              </div>

              <div class="settings-row">
                <span class="settings-label">${t(loc, 'soundLabel')}</span>
                <button type="button" class="btn btn--compact ${soundOn ? 'btn--lime' : ''}" data-act="toggle-audio">
                  ${soundOn ? t(loc, 'hudAudioOn') : t(loc, 'hudAudioOff')}
                </button>
              </div>
            </div>

            <div class="modal-actions">
              <button type="button" class="btn btn--cyan" data-act="close-modal">${t(loc, 'closeBtn')}</button>
            </div>
          </div>
        </div>
      `;
    }

    return '';
  }

  private renderUi(): void {
    if (this.view === 'pad') return;
    if (this.view === 'lobby') {
      this.renderLobby();
    } else if (this.view === 'matchmaking') {
      this.renderMatchmakingView();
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
    const snap = this.profile.getSnapshot();
    const displayName = this.profile.getDisplayName();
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

    const playerBadgeHtml = this.editingLobbyName
      ? `
        <form class="player-badge player-badge-form" data-lobby-name-form>
          <input
            type="text"
            maxlength="16"
            class="inline-name-input"
            data-lobby-name-input
            value="${escapeHtml(displayName)}"
            placeholder="${t(loc, 'profileNamePlaceholder')}"
            aria-label="${t(loc, 'lbNicknameLabel')}"
          />
          <button type="submit" class="btn btn--lime btn--compact">${t(loc, 'profileSaveName')}</button>
        </form>
      `
      : `
        <div class="player-badge">
          <span class="player-badge-name">${escapeHtml(displayName)}</span>
          <span class="player-badge-elo">${t(loc, 'profileEloLabel')} ${snap.elo}</span>
          <button type="button" class="player-badge-edit" data-act="edit-name">${t(loc, 'profileEditName')}</button>
        </div>
      `;

    this.uiRoot.innerHTML = `
      <main class="lobby-screen">
        <div class="lobby-shell">
          <header class="hero-header">
            <h1 class="hero-title">${t(loc, 'appTitle')}</h1>
            <div class="player-badge-row">${playerBadgeHtml}</div>
          </header>

          <section class="halftone-panel launch-deck">
            <div class="difficulty-bar">
              <span class="difficulty-label">${t(loc, 'aiDifficultyLabel')}</span>
              <div class="difficulty-pills" role="group" aria-label="${t(loc, 'aiDifficultyLabel')}">
                ${diffPillsHtml}
              </div>
            </div>

            <div class="action-grid">
              <button type="button" class="btn btn--lime btn--hero-match" data-act="quick-match">⚡ ${t(loc, 'playQuickMatch')}</button>
              <button type="button" class="btn btn--cyan" data-act="play-bot">${t(loc, 'playBot')}</button>
              <button type="button" class="btn btn--fuchsia" data-act="lan-host">${t(loc, 'playLanHost')}</button>
              <button type="button" class="btn" data-act="lan-join">${t(loc, 'playLanJoin')}</button>
              <button type="button" class="btn" data-act="play-local">${t(loc, 'playLocal')}</button>
            </div>
          </section>

          <div class="lobby-utility-row">
            <button type="button" class="btn btn--compact" data-act="open-leaderboard">🏆 ${t(loc, 'lbBtn')}</button>
            <button type="button" class="btn btn--compact" data-act="open-themes">🎨 ${t(loc, 'themesBtn')}</button>
            <button type="button" class="btn btn--compact" data-act="open-help">? ${t(loc, 'howToPlayBtn')}</button>
            <button type="button" class="btn btn--compact" data-act="open-settings">⚙ ${t(loc, 'settingsBtn')}</button>
          </div>
        </div>
      </main>
      ${this.renderModalHtml()}
    `;

    this.bindModalActions();

    const nameInput = this.uiRoot.querySelector('[data-lobby-name-input]') as HTMLInputElement | null;
    if (nameInput) {
      nameInput.focus();
      nameInput.select();
    }

    this.uiRoot.querySelector('[data-act="edit-name"]')?.addEventListener('click', () => {
      this.editingLobbyName = true;
      this.renderLobby();
    });

    this.uiRoot.querySelector('[data-lobby-name-form]')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const val = (this.uiRoot.querySelector('[data-lobby-name-input]') as HTMLInputElement | null)?.value ?? '';
      this.profile.setNickname(val);
      this.editingLobbyName = false;
      this.renderLobby();
    });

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

    this.uiRoot.querySelector('[data-act="quick-match"]')?.addEventListener('click', () => {
      void this.openQuickMatch();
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
    this.uiRoot.querySelector('[data-act="open-leaderboard"]')?.addEventListener('click', () => {
      void this.openLeaderboard();
    });
    this.uiRoot.querySelector('[data-act="open-themes"]')?.addEventListener('click', () => {
      this.activeModal = 'themes';
      this.renderUi();
    });
    this.uiRoot.querySelector('[data-act="open-help"]')?.addEventListener('click', () => {
      this.activeModal = 'how-to-play';
      this.renderUi();
    });
    this.uiRoot.querySelector('[data-act="open-settings"]')?.addEventListener('click', () => {
      this.activeModal = 'settings';
      this.renderUi();
    });
  }

  private renderMatchmakingView(): void {
    const loc = this.locale;
    const statusLabel = this.mmConnecting
      ? t(loc, 'mmConnectingRoom')
      : this.mmOffline
        ? t(loc, 'mmOffline')
        : t(loc, 'mmSearching');
    const elapsedText = formatElapsed(Date.now() - this.mmStartedAtMs);
    const showWarmup = !this.mmConnecting && !this.mmOffline && Boolean(this.mm);

    this.uiRoot.innerHTML = `
      <main class="lobby-screen">
        <div class="lobby-shell" style="max-width:480px;">
          <section class="halftone-panel mm-card">
            <h2 class="modal-title" style="color:var(--toxic-lime);">${t(loc, 'mmTitle')}</h2>

            <div class="mm-radar" aria-hidden="true">
              <span class="mm-radar-ring"></span>
              <span class="mm-radar-ring mm-radar-ring--delay"></span>
              <span class="mm-radar-core"></span>
            </div>

            <div class="status-line ${this.mmOffline ? 'status-line--error' : ''}">${escapeHtml(statusLabel)}</div>

            ${
              !this.mmConnecting
                ? `
              <div class="mm-stats-row">
                <div class="modal-stat-box">
                  <span class="hud-metric-label">${t(loc, 'mmElapsed')}</span>
                  <span class="modal-stat-val" data-mm-elapsed>${elapsedText}</span>
                </div>
                <div class="modal-stat-box">
                  <span class="hud-metric-label">${t(loc, 'mmWaitingCount')}</span>
                  <span class="modal-stat-val" style="color:var(--volt-cyan);" data-mm-waiting>${this.mmWaitingCount}</span>
                </div>
              </div>
            `
                : ''
            }

            ${
              this.mmNotice
                ? `<div class="mm-notice ${this.mmOffline ? '' : 'mm-notice--info'}">${escapeHtml(this.mmNotice)}</div>`
                : ''
            }

            <div class="mm-actions">
              ${
                showWarmup
                  ? `<button type="button" class="btn btn--cyan" data-act="mm-warmup">${t(loc, 'mmWarmupBtn')}</button>`
                  : ''
              }
              <button type="button" class="btn btn--fuchsia" data-act="mm-cancel">${t(loc, 'mmCancelBtn')}</button>
            </div>
          </section>
        </div>
      </main>
      ${this.renderMatchOfferHtml()}
    `;

    this.bindMatchOfferActions();

    this.uiRoot.querySelector('[data-act="mm-warmup"]')?.addEventListener('click', () => {
      if (!this.mm || this.mmConnecting || this.mmOffline) return;
      this.mmWarmupActive = true;
      this.startMatch('bot', { preserveMatchmaking: true });
    });

    this.uiRoot.querySelector('[data-act="mm-cancel"]')?.addEventListener('click', () => {
      this.returnToLobby();
    });
  }

  private async renderLanHostPanel(): Promise<void> {
    const loc = this.locale;
    const origin = this.lanInfo?.baseOrigin ?? window.location.origin;
    const qrUrl = this.roomCode ? `${origin}/?join=${this.roomCode}&role=${this.lanQrRole}` : origin;
    const hintText =
      this.lanQrRole === 'screen' ? t(loc, 'lanScanScreenHint') : t(loc, 'lanScanQr');

    let qrSvg = '';
    if (this.roomCode) {
      try {
        qrSvg = await QRCode.toString(qrUrl, {
          type: 'svg',
          margin: 1,
          color: { dark: '#050308', light: '#FFFDF2' },
        });
      } catch {
        qrSvg = '';
      }
    }

    // Avoid overwriting if user navigated away during async QR generation
    if (this.view !== 'lan-host') return;

    const peerStatus = this.lanPeerConnected
      ? `${t(loc, 'lanPeerConnected')} (${
          this.lanChannel === 'webrtc'
            ? t(loc, 'lanTransportRtc')
            : t(loc, 'lanTransportWs')
        }${this.lanRttMs ? ` · ${this.lanRttMs}ms` : ''})`
      : t(loc, 'lanWaitingPeer');

    const rivalStripHtml =
      this.lanPeerConnected && this.remoteOpponent
        ? `<div class="online-rival-strip">
             <span>${escapeHtml(this.remoteOpponent.nickname)}</span>
             <span class="player-badge-elo">${t(loc, 'profileEloLabel')} ${this.remoteOpponent.elo}</span>
           </div>`
        : '';

    this.uiRoot.innerHTML = `
      <main class="lobby-screen">
        <div class="lobby-shell">
          <div class="halftone-panel lan-panel">
            <div class="lan-qr-col">
              <div class="qr-tabs" role="tablist">
                <button type="button" class="diff-pill ${this.lanQrRole === 'screen' ? 'diff-pill--active-chill' : ''}" data-qr-role="screen" role="tab" aria-selected="${this.lanQrRole === 'screen'}">${t(loc, 'lanQrScreenTab')}</button>
                <button type="button" class="diff-pill ${this.lanQrRole === 'pad' ? 'diff-pill--active-acid' : ''}" data-qr-role="pad" role="tab" aria-selected="${this.lanQrRole === 'pad'}">${t(loc, 'lanQrPadTab')}</button>
              </div>
              <div class="qr-frame">${qrSvg || '<span style="color:#050308;font-weight:700;">...</span>'}</div>
            </div>

            <div class="lan-info-col">
              <div class="hud-metric-label">${t(loc, 'lanRoomTitle')} · ${t(loc, 'lanRoomCode')}</div>
              <div class="room-code-display">${escapeHtml(this.roomCode || '····')}</div>
              <div class="lan-hint-text">${hintText}</div>
              <div class="lan-url-box">${escapeHtml(qrUrl)}</div>
              ${rivalStripHtml}
              <div class="status-line ${this.lanError ? 'status-line--error' : ''}">
                ${escapeHtml(this.lanError || peerStatus)}
              </div>
              <div class="lan-join-row">
                <button type="button" class="btn btn--lime" data-act="lan-launch">${t(loc, 'lanStartMatch')}</button>
                <button type="button" class="btn btn--cyan" data-act="copy-url">${t(loc, 'lanCopyLink')}</button>
                <button type="button" class="btn" data-act="back-lobby">${t(loc, 'lanBack')}</button>
              </div>
            </div>
          </div>
        </div>
      </main>
      ${this.renderModalHtml()}
    `;

    this.bindModalActions();

    this.uiRoot.querySelectorAll<HTMLButtonElement>('[data-qr-role]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.lanQrRole = btn.dataset.qrRole === 'pad' ? 'pad' : 'screen';
        void this.renderLanHostPanel();
      });
    });

    this.uiRoot.querySelector('[data-act="lan-launch"]')?.addEventListener('click', () => {
      this.startMatch('lan-host');
    });
    this.uiRoot.querySelector('[data-act="copy-url"]')?.addEventListener('click', async (e) => {
      try {
        await navigator.clipboard.writeText(qrUrl);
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
      <main class="lobby-screen">
        <div class="lobby-shell" style="max-width:480px;">
          <div class="halftone-panel lan-join-card">
            <h2 class="modal-title" style="text-align:left;font-size:1.6rem;">${t(loc, 'playLanJoin')}</h2>
            <label for="room-code-input" class="hud-metric-label">${t(loc, 'lanEnterCode')}</label>
            <input
              id="room-code-input"
              type="text"
              maxlength="4"
              class="code-input"
              value="${escapeHtml(this.roomCode)}"
              placeholder="A7K2"
              autocomplete="off"
            />
            <div class="lan-join-row">
              <button type="button" class="btn btn--lime" data-act="join-screen">${t(loc, 'lanJoinRoleScreen')}</button>
              <button type="button" class="btn btn--fuchsia" data-act="join-pad">${t(loc, 'lanJoinRolePad')}</button>
              <button type="button" class="btn btn--compact" data-act="back-lobby">${t(loc, 'lanBack')}</button>
            </div>
            ${this.lanError ? `<div class="status-line status-line--error">${escapeHtml(this.lanError)}</div>` : ''}
          </div>
        </div>
      </main>
    `;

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

    const isPaused = snap.status === 'paused' || this.localMenuOpen;
    const soundOn = !this.audio.isMuted();

    const netPill =
      this.playMode === 'lan-host' || this.playMode === 'lan-client'
        ? `<span class="badge badge--lime" data-hud="net">${escapeHtml(this.roomCode)}</span>`
        : '';

    let overlayHtml = '';
    if (this.mmOffer) {
      overlayHtml = this.renderMatchOfferHtml();
    } else if (this.activeModal !== 'none') {
      overlayHtml = this.renderModalHtml();
    } else if (isPaused) {
      overlayHtml = `
        <div class="center-modal">
          <div class="halftone-panel modal-card" role="dialog" aria-modal="true" aria-label="${t(loc, 'pausedTitle')}">
            <h2 class="modal-title">${t(loc, 'pausedTitle')}</h2>
            <div class="modal-actions">
              <button type="button" class="btn btn--lime" data-act="resume">${t(loc, 'hudResume')}</button>
              ${
                this.playMode !== 'lan-client'
                  ? `<button type="button" class="btn btn--cyan" data-act="restart">${t(loc, 'hudRestart')}</button>`
                  : ''
              }
              <button type="button" class="btn" data-act="menu">${t(loc, 'hudMenu')}</button>
            </div>
            <div class="pause-inline-settings">
              <button type="button" class="btn btn--compact ${soundOn ? 'btn--lime' : ''}" data-act="toggle-audio">
                ${t(loc, 'soundLabel')}: ${soundOn ? t(loc, 'hudAudioOn') : t(loc, 'hudAudioOff')}
              </button>
              <button type="button" class="btn btn--compact" data-act="toggle-locale">
                ${loc === 'uk' ? 'Українська' : 'English'}
              </button>
              <button type="button" class="btn btn--compact" data-act="open-help">
                ? ${t(loc, 'howToPlayBtn')}
              </button>
            </div>
          </div>
        </div>
      `;
    } else if (snap.status === 'victory') {
      const p1Won = snap.winner === 0;
      const title = this.getVictoryTitle(snap.winner);
      const titleColor = p1Won ? 'var(--volt-cyan)' : 'var(--acid-fuchsia)';
      const isOnline =
        (this.playMode === 'lan-host' || this.playMode === 'lan-client') && this.lanPeerConnected;
      const localSide = this.playMode === 'lan-client' ? 1 : 0;
      const unlockNames = this.newlyUnlockedThemes
        .map((id) => t(loc, getThemeById(id).nameKey))
        .join(', ');

      const rematchBannerHtml =
        isOnline && this.localRematchReady && !this.remoteRematchReady
          ? `<div class="rematch-banner">${t(loc, 'rematchWaiting')}</div>`
          : isOnline && this.remoteRematchReady && !this.localRematchReady
            ? `<div class="rematch-banner rematch-banner--ready">${t(loc, 'rematchRivalReady')}</div>`
            : '';

      const unlockHtml =
        this.newlyUnlockedThemes.length > 0
          ? `<div class="unlock-banner">★ ${t(loc, 'themeUnlockedBanner')}: ${escapeHtml(unlockNames)}</div>`
          : '';

      const eloHtml = this.lastEloResult
        ? `
          <div class="elo-result-banner">
            <span class="hud-metric-label">${t(loc, 'eloRankedTag')} · ${t(loc, 'eloDeltaLabel')}</span>
            <span class="${this.lastEloResult.delta >= 0 ? 'elo-delta-gain' : 'elo-delta-loss'}">${formatEloDelta(this.lastEloResult.delta)}</span>
            <span>→ ${this.lastEloResult.newElo}</span>
          </div>
        `
        : this.eloSyncing
          ? `<div class="elo-result-banner"><span class="hud-metric-label">${t(loc, 'eloSyncing')}</span></div>`
          : '';

      overlayHtml = `
        <div class="center-modal">
          <div class="halftone-panel modal-card">
            <h2 class="modal-title" style="color:${titleColor};">${title}</h2>
            ${eloHtml}
            ${unlockHtml}
            <div class="modal-stats">
              <div class="modal-stat-box">
                <span class="hud-metric-label">${t(loc, 'scoreLabel')}</span>
                <span class="modal-stat-val">${snap.score[0]} : ${snap.score[1]}</span>
              </div>
              <div class="modal-stat-box">
                <span class="hud-metric-label">${t(loc, 'maxSpeedLabel')}</span>
                <span class="modal-stat-val" style="color:var(--toxic-lime);">${snap.stats.maxBallSpeed.toFixed(1)}x</span>
              </div>
              <div class="modal-stat-box">
                <span class="hud-metric-label">${t(loc, 'statPerfects')}</span>
                <span class="modal-stat-val" style="color:var(--volt-cyan);">${snap.stats.perfects[localSide]}</span>
              </div>
              <div class="modal-stat-box">
                <span class="hud-metric-label">${t(loc, 'statLongestRally')}</span>
                <span class="modal-stat-val" style="color:var(--acid-fuchsia);">${snap.stats.longestRally}</span>
              </div>
            </div>
            ${rematchBannerHtml}
            <div class="modal-actions">
              <button type="button" class="btn btn--lime" data-act="restart" ${isOnline && this.localRematchReady ? 'disabled' : ''}>${t(loc, 'playAgain')}</button>
              <button type="button" class="btn btn--fuchsia" data-act="menu">${t(loc, 'backToLobby')}</button>
            </div>
          </div>
        </div>
      `;
    }

    const [leftLabel, rightLabel] = this.getSideLabels();
    const showTouchPads = this.playMode !== 'local' && !isPaused && snap.status !== 'victory';

    this.uiRoot.innerHTML = `
      <div class="top-bar top-bar--playing">
        <div class="hud-cluster">
          <div class="hud-plaque hud-plaque--lime">
            <span class="hud-metric-label">${t(loc, 'hudBallSpeed')}</span>
            <span class="hud-metric-val" data-hud="ball-speed">${snap.ball.speedMultiplier.toFixed(1)}x</span>
          </div>

          <div class="wave-pill wave-pill--ready" data-hud="wave-pill">
            <span class="wave-pill-label" data-hud="wave-label">${t(loc, 'hudWaveReady')}</span>
            <span class="wave-pill-track">
              <span class="wave-pill-fill" data-hud="wave-fill"></span>
            </span>
          </div>

          ${netPill}
        </div>

        <div class="scoreboard-plaque" aria-label="${t(loc, 'ariaScoreboard')}">
          <div class="scoreboard-side">
            <span class="scoreboard-team scoreboard-team--cyan">${escapeHtml(leftLabel)}</span>
            <span class="scoreboard-num scoreboard-team--cyan" data-hud="s0">${snap.score[0]}</span>
          </div>
          <div class="scoreboard-sep">
            <span class="scoreboard-colon">:</span>
            <span class="scoreboard-meta" data-hud="meta">${t(loc, 'hudFirstTo')} ${snap.targetScore}</span>
          </div>
          <div class="scoreboard-side">
            <span class="scoreboard-num scoreboard-team--fuchsia" data-hud="s1">${snap.score[1]}</span>
            <span class="scoreboard-team scoreboard-team--fuchsia">${escapeHtml(rightLabel)}</span>
          </div>
        </div>

        <div class="hud-cluster hud-cluster--right">
          <button type="button" class="btn btn--compact btn--pause" data-act="pause" aria-label="${t(loc, 'hudPause')}">❚❚</button>
        </div>
      </div>

      ${this.renderWarmupPillHtml()}

      ${
        showTouchPads
          ? `
        <div class="touch-controls">
          <button type="button" class="touch-btn touch-btn--wave" data-touch="wave">
            <span class="touch-btn-fill" data-touch-wave-fill></span>
            <span class="touch-btn-main">${t(loc, 'padWave')}</span>
            <span class="touch-btn-sub" data-touch-wave-sub>${t(loc, 'padWaveReady')}</span>
          </button>
          <button type="button" class="touch-btn touch-btn--smash" data-touch="smash">
            <span class="touch-btn-main">${t(loc, 'padSmash')}</span>
            <span class="touch-btn-sub" data-touch-smash-sub></span>
          </button>
        </div>
      `
          : ''
      }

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
      touchSmashBtn: this.uiRoot.querySelector('[data-touch="smash"]') as HTMLElement | undefined,
      touchSmashSub: this.uiRoot.querySelector('[data-touch-smash-sub]') as HTMLElement | undefined,
      touchWaveBtn: this.uiRoot.querySelector('[data-touch="wave"]') as HTMLElement | undefined,
      touchWaveFill: this.uiRoot.querySelector('[data-touch-wave-fill]') as HTMLElement | undefined,
      touchWaveSub: this.uiRoot.querySelector('[data-touch-wave-sub]') as HTMLElement | undefined,
    };

    this.bindTouchButtons();
    this.bindModalActions();
    this.bindMatchOfferActions();

    this.uiRoot.querySelector('[data-act="mm-cancel"]')?.addEventListener('click', () => {
      this.closeMatchmaking();
      this.renderUi();
    });

    this.uiRoot.querySelector('[data-act="pause"]')?.addEventListener('click', () => {
      this.togglePauseMenu();
    });
    this.uiRoot.querySelector('[data-act="resume"]')?.addEventListener('click', () => {
      if (this.playMode === 'lan-client') {
        this.localMenuOpen = false;
      } else {
        this.sim.setPaused(false);
      }
      this.renderUi();
    });
    this.uiRoot.querySelector('[data-act="restart"]')?.addEventListener('click', () => {
      const isOnlineVictory =
        (this.playMode === 'lan-host' || this.playMode === 'lan-client') &&
        this.lanPeerConnected &&
        this.lastHudStatus === 'victory';

      if (isOnlineVictory) {
        this.localRematchReady = true;
        this.lan?.sendPacket({ t: 'rematch-vote', ready: true });
        if (this.playMode === 'lan-host' && this.remoteRematchReady) {
          this.startMatch('lan-host', { isRematch: true });
        } else {
          this.renderUi();
        }
        return;
      }

      this.startMatch(this.playMode, {
        preserveMatchmaking: this.mmWarmupActive && Boolean(this.mm),
      });
    });
    this.uiRoot.querySelector('[data-act="menu"]')?.addEventListener('click', () => {
      this.returnToLobby();
    });
    this.uiRoot.querySelector('[data-act="open-themes"]')?.addEventListener('click', () => {
      this.activeModal = 'themes';
      this.renderUi();
    });
    this.uiRoot.querySelector('[data-act="open-help"]')?.addEventListener('click', () => {
      this.modalReturnToPause = true;
      this.activeModal = 'how-to-play';
      this.renderUi();
    });

    this.updateLiveHud(snap);
  }

  private bindMatchOfferActions(): void {
    this.uiRoot.querySelector('[data-act="mm-accept"]')?.addEventListener('click', () => {
      if (!this.mmOffer || !this.mm || this.mmOffer.accepted) return;
      this.mmOffer.accepted = true;
      this.mm.acceptMatch(this.mmOffer.matchId);
      this.renderUi();
    });

    this.uiRoot.querySelector('[data-act="mm-decline"]')?.addEventListener('click', () => {
      if (!this.mmOffer) return;
      const matchId = this.mmOffer.matchId;
      const wasWarmup = this.mmWarmupActive;
      try {
        this.mm?.declineMatch(matchId);
      } catch {
        // Ignore send errors
      }
      this.closeMatchmaking();
      if (wasWarmup && this.view === 'playing') {
        this.sim.setPaused(false);
        this.renderUi();
      } else {
        this.view = 'lobby';
        this.renderUi();
      }
    });
  }

  private bindTouchButtons(): void {
    const bind = (selector: string, kind: 'smash' | 'wave') => {
      const btn = this.uiRoot.querySelector(selector) as HTMLElement | null;
      if (!btn) return;
      const down = (e: PointerEvent) => {
        e.preventDefault();
        e.stopPropagation();
        this.audio.unlock();
        btn.setPointerCapture(e.pointerId);
        btn.classList.add('touch-btn--active');
        if (kind === 'smash') this.touchSmash = true;
        else this.touchWave = true;
      };
      const up = (e: PointerEvent) => {
        e.stopPropagation();
        btn.classList.remove('touch-btn--active');
        if (kind === 'smash') this.touchSmash = false;
        else this.touchWave = false;
      };
      btn.addEventListener('pointerdown', down);
      btn.addEventListener('pointerup', up);
      btn.addEventListener('pointercancel', up);
    };
    bind('[data-touch="smash"]', 'smash');
    bind('[data-touch="wave"]', 'wave');
  }

  private bindModalActions(): void {
    this.uiRoot.querySelector('[data-act="close-modal"]')?.addEventListener('click', () => {
      this.activeModal = 'none';
      this.modalReturnToPause = false;
      this.lbNameSaved = false;
      this.renderUi();
    });
    this.uiRoot.querySelector('[data-modal-backdrop]')?.addEventListener('click', (e) => {
      if (e.target === e.currentTarget) {
        this.activeModal = 'none';
        this.modalReturnToPause = false;
        this.lbNameSaved = false;
        this.renderUi();
      }
    });
    this.uiRoot.querySelector('[data-act="lb-retry"]')?.addEventListener('click', () => {
      void this.loadLeaderboard();
    });
    this.uiRoot.querySelector('[data-lb-name-form]')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const input = this.uiRoot.querySelector('#lb-nickname-input') as HTMLInputElement | null;
      this.profile.setNickname(input?.value ?? '');
      this.lbNameSaved = true;
      this.renderUi();
    });
    this.uiRoot.querySelector('[data-act="set-lang-uk"]')?.addEventListener('click', () => {
      this.locale = 'uk';
      document.documentElement.lang = 'uk';
      this.renderUi();
    });
    this.uiRoot.querySelector('[data-act="set-lang-en"]')?.addEventListener('click', () => {
      this.locale = 'en';
      document.documentElement.lang = 'en';
      this.renderUi();
    });
    this.uiRoot.querySelector('[data-act="toggle-locale"]')?.addEventListener('click', () => {
      this.locale = this.locale === 'uk' ? 'en' : 'uk';
      document.documentElement.lang = this.locale;
      this.renderUi();
    });
    this.uiRoot.querySelectorAll<HTMLButtonElement>('[data-theme-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.themeId as ThemeId;
        if (this.profile.selectTheme(id)) {
          this.applyActiveTheme();
          this.renderUi();
        }
      });
    });
    this.uiRoot.querySelector('[data-act="toggle-audio"]')?.addEventListener('click', () => {
      this.audio.unlock();
      this.audio.toggleMute();
      this.renderUi();
    });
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
    const pct = Math.round(waveRatio * 100);
    const isWaveReady = waveRatio >= 0.99;

    if (r.wavePill) {
      r.wavePill.classList.toggle('wave-pill--ready', isWaveReady);
    }
    if (r.waveLabel) {
      r.waveLabel.textContent = isWaveReady ? t(loc, 'hudWaveReady') : t(loc, 'hudWaveCharging');
    }
    if (r.waveFill) {
      r.waveFill.style.width = `${pct}%`;
    }

    if (r.touchSmashBtn) {
      r.touchSmashBtn.classList.toggle('touch-btn--in-zone', trackedPlayer.ballInStrikeZone);
    }
    if (r.touchSmashSub) {
      r.touchSmashSub.textContent = trackedPlayer.ballInStrikeZone ? t(loc, 'padInZone') : '';
    }
    if (r.touchWaveBtn) {
      r.touchWaveBtn.classList.toggle('touch-btn--wave-ready', isWaveReady);
    }
    if (r.touchWaveFill) {
      r.touchWaveFill.style.width = `${pct}%`;
    }
    if (r.touchWaveSub) {
      r.touchWaveSub.textContent = isWaveReady ? t(loc, 'padWaveReady') : `${pct}%`;
    }

    if (r.netBadge) {
      const ch = this.lanChannel === 'webrtc' ? 'P2P' : this.lanChannel === 'ws-relay' ? 'WS' : 'WAIT';
      r.netBadge.textContent = `${this.roomCode} · ${ch}${this.lanRttMs ? ` ${this.lanRttMs}ms` : ''}`;
    }
  }

  dispose(): void {
    cancelAnimationFrame(this.rafId);
    window.removeEventListener('resize', this.onResize);
    window.removeEventListener('keydown', this.onKeyDown);
    this.closeMatchmaking();
    this.closeLan();
    this.padView?.dispose();
    this.pointer?.dispose();
    this.input.dispose();
    this.audio.dispose();
    this.renderer?.dispose();
    this.sim?.dispose();
  }
}
