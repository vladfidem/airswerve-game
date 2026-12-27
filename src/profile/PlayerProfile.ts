import {
  ARENA_THEMES,
  getNewlyUnlockedThemes,
  isThemeUnlocked,
  type ProfileProgress,
  type ThemeId,
} from '../game/themes';

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface PlayerProfileData extends ProfileProgress {
  id: string;
  nickname: string;
  elo: number;
  losses: number;
  winStreak: number;
  bestStreak: number;
  selectedThemeId: ThemeId;
}

export interface MatchOutcome {
  won: boolean;
  vsMasterAi: boolean;
  maxBallSpeed: number;
  longestRally: number;
}

const STORAGE_KEY = 'chroma-court:profile:v1';
const DEFAULT_ELO = 1000;
const MIN_ELO = 100;

function normalizeElo(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return DEFAULT_ELO;
  }
  return Math.max(MIN_ELO, Math.round(raw));
}

function createPlayerId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function getDefaultStorage(): StorageLike | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Ignore storage access errors in private mode
  }
  return null;
}

function createInitialProfile(): PlayerProfileData {
  return {
    id: createPlayerId(),
    nickname: '',
    elo: DEFAULT_ELO,
    matchesPlayed: 0,
    wins: 0,
    losses: 0,
    masterWins: 0,
    bestBallSpeed: 1.0,
    bestRally: 0,
    winStreak: 0,
    bestStreak: 0,
    selectedThemeId: 'spider-acid',
  };
}

export class PlayerProfile {
  private readonly storage: StorageLike | null;
  private data: PlayerProfileData;

  constructor(storage?: StorageLike | null) {
    this.storage = storage === undefined ? getDefaultStorage() : storage;
    this.data = this.load();
  }

  load(): PlayerProfileData {
    const base = createInitialProfile();
    if (!this.storage) {
      return base;
    }
    try {
      const raw = this.storage.getItem(STORAGE_KEY);
      if (!raw) return base;
      const parsed = JSON.parse(raw) as Partial<PlayerProfileData>;
      const validTheme = ARENA_THEMES.some((t) => t.id === parsed.selectedThemeId)
        ? (parsed.selectedThemeId as ThemeId)
        : 'spider-acid';

      const merged: PlayerProfileData = {
        id: typeof parsed.id === 'string' && parsed.id.length > 0 ? parsed.id : base.id,
        nickname: typeof parsed.nickname === 'string' ? parsed.nickname.slice(0, 16) : '',
        elo: normalizeElo(parsed.elo),
        matchesPlayed: Math.max(0, Number(parsed.matchesPlayed) || 0),
        wins: Math.max(0, Number(parsed.wins) || 0),
        losses: Math.max(0, Number(parsed.losses) || 0),
        masterWins: Math.max(0, Number(parsed.masterWins) || 0),
        bestBallSpeed: Math.max(1.0, Number(parsed.bestBallSpeed) || 1.0),
        bestRally: Math.max(0, Number(parsed.bestRally) || 0),
        winStreak: Math.max(0, Number(parsed.winStreak) || 0),
        bestStreak: Math.max(0, Number(parsed.bestStreak) || 0),
        selectedThemeId: validTheme,
      };

      if (!isThemeUnlocked(merged.selectedThemeId, merged)) {
        merged.selectedThemeId = 'spider-acid';
      }
      return merged;
    } catch {
      return base;
    }
  }

  save(): void {
    if (!this.storage) return;
    try {
      this.storage.setItem(STORAGE_KEY, JSON.stringify(this.data));
    } catch {
      // Ignore quota / security errors
    }
  }

  getSnapshot(): PlayerProfileData {
    return { ...this.data };
  }

  getDisplayName(): string {
    const trimmed = this.data.nickname.trim();
    if (trimmed.length > 0) return trimmed;
    return `Chroma-${this.data.id.slice(0, 4).toUpperCase()}`;
  }

  setNickname(rawName: string): void {
    const cleaned = rawName.trim().slice(0, 16);
    this.data.nickname = cleaned;
    this.save();
  }

  setElo(elo: number): void {
    if (!Number.isFinite(elo)) return;
    this.data.elo = Math.max(MIN_ELO, Math.round(elo));
    this.save();
  }

  selectTheme(id: ThemeId): boolean {
    if (!isThemeUnlocked(id, this.data)) {
      return false;
    }
    this.data.selectedThemeId = id;
    this.save();
    return true;
  }

  recordMatchOutcome(outcome: MatchOutcome): { newlyUnlocked: ThemeId[] } {
    const before: ProfileProgress = {
      matchesPlayed: this.data.matchesPlayed,
      wins: this.data.wins,
      masterWins: this.data.masterWins,
      bestBallSpeed: this.data.bestBallSpeed,
      bestRally: this.data.bestRally,
    };

    this.data.matchesPlayed += 1;
    this.data.bestBallSpeed = Math.max(this.data.bestBallSpeed, outcome.maxBallSpeed);
    this.data.bestRally = Math.max(this.data.bestRally, outcome.longestRally);

    if (outcome.won) {
      this.data.wins += 1;
      this.data.winStreak += 1;
      this.data.bestStreak = Math.max(this.data.bestStreak, this.data.winStreak);
      if (outcome.vsMasterAi) {
        this.data.masterWins += 1;
      }
    } else {
      this.data.losses += 1;
      this.data.winStreak = 0;
    }

    const newlyUnlocked = getNewlyUnlockedThemes(before, this.data);
    this.save();
    return { newlyUnlocked };
  }
}
