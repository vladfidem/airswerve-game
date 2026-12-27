export type ThemeId =
  | 'spider-acid'
  | 'cyber-gold'
  | 'ultraviolet'
  | 'toxic-matrix'
  | 'mono-ink';

export interface ProfileProgress {
  matchesPlayed: number;
  wins: number;
  masterWins: number;
  bestBallSpeed: number;
  bestRally: number;
}

export interface ArenaTheme {
  id: ThemeId;
  nameKey:
    | 'themeSpiderAcid'
    | 'themeCyberGold'
    | 'themeUltraviolet'
    | 'themeToxicMatrix'
    | 'themeMonoInk';
  unlockKey:
    | 'themeUnlockDefault'
    | 'themeUnlockPlay1'
    | 'themeUnlockSpeed2x'
    | 'themeUnlockRally8'
    | 'themeUnlockMasterOr5';
  css: {
    velvet: string;
    inkSlab: string;
    p1: string;
    p2: string;
    accent: string;
    cream: string;
  };
  hex: {
    velvet: number;
    p1: number;
    p2: number;
    accent: number;
    cream: number;
    crater: number;
    floorLeftBg: number;
    floorRightBg: number;
    floorLeftDot: number;
    floorRightDot: number;
    floorLeftGrid: number;
    floorRightGrid: number;
  };
}

export const ARENA_THEMES: readonly ArenaTheme[] = [
  {
    id: 'spider-acid',
    nameKey: 'themeSpiderAcid',
    unlockKey: 'themeUnlockDefault',
    css: {
      velvet: '#07050c',
      inkSlab: '#120e1d',
      p1: '#00f0ff',
      p2: '#ff1e8e',
      accent: '#c8ff00',
      cream: '#fffdf2',
    },
    hex: {
      velvet: 0x07050c,
      p1: 0x00f0ff,
      p2: 0xff1e8e,
      accent: 0xc8ff00,
      cream: 0xfffdf2,
      crater: 0x8b3dff,
      floorLeftBg: 0x070a14,
      floorRightBg: 0x110612,
      floorLeftDot: 0x102032,
      floorRightDot: 0x281028,
      floorLeftGrid: 0x14455d,
      floorRightGrid: 0x5b1745,
    },
  },
  {
    id: 'cyber-gold',
    nameKey: 'themeCyberGold',
    unlockKey: 'themeUnlockPlay1',
    css: {
      velvet: '#0c0805',
      inkSlab: '#1b140d',
      p1: '#ffd000',
      p2: '#ff2f63',
      accent: '#00f0c8',
      cream: '#fff8e8',
    },
    hex: {
      velvet: 0x0c0805,
      p1: 0xffd000,
      p2: 0xff2f63,
      accent: 0x00f0c8,
      cream: 0xfff8e8,
      crater: 0xb85c00,
      floorLeftBg: 0x130e05,
      floorRightBg: 0x15070c,
      floorLeftDot: 0x2c220a,
      floorRightDot: 0x31101b,
      floorLeftGrid: 0x5d4a16,
      floorRightGrid: 0x5f1c30,
    },
  },
  {
    id: 'ultraviolet',
    nameKey: 'themeUltraviolet',
    unlockKey: 'themeUnlockSpeed2x',
    css: {
      velvet: '#090414',
      inkSlab: '#170d2c',
      p1: '#b56bff',
      p2: '#ff6e6e',
      accent: '#46ffb8',
      cream: '#f7f1ff',
    },
    hex: {
      velvet: 0x090414,
      p1: 0xb56bff,
      p2: 0xff6e6e,
      accent: 0x46ffb8,
      cream: 0xf7f1ff,
      crater: 0x622dff,
      floorLeftBg: 0x0d071b,
      floorRightBg: 0x15080f,
      floorLeftDot: 0x241443,
      floorRightDot: 0x33161c,
      floorLeftGrid: 0x4a2982,
      floorRightGrid: 0x692b2f,
    },
  },
  {
    id: 'toxic-matrix',
    nameKey: 'themeToxicMatrix',
    unlockKey: 'themeUnlockRally8',
    css: {
      velvet: '#040b08',
      inkSlab: '#0a1812',
      p1: '#18ff92',
      p2: '#ffb000',
      accent: '#7df9ff',
      cream: '#f2fff8',
    },
    hex: {
      velvet: 0x040b08,
      p1: 0x18ff92,
      p2: 0xffb000,
      accent: 0x7df9ff,
      cream: 0xf2fff8,
      crater: 0x008f5a,
      floorLeftBg: 0x04100b,
      floorRightBg: 0x120d04,
      floorLeftDot: 0x0b2a1d,
      floorRightDot: 0x2d2007,
      floorLeftGrid: 0x13593d,
      floorRightGrid: 0x62460c,
    },
  },
  {
    id: 'mono-ink',
    nameKey: 'themeMonoInk',
    unlockKey: 'themeUnlockMasterOr5',
    css: {
      velvet: '#0b0b0c',
      inkSlab: '#19191b',
      p1: '#f5f2e8',
      p2: '#ff3040',
      accent: '#ffe600',
      cream: '#fffdf2',
    },
    hex: {
      velvet: 0x0b0b0c,
      p1: 0xf5f2e8,
      p2: 0xff3040,
      accent: 0xffe600,
      cream: 0xfffdf2,
      crater: 0x55555c,
      floorLeftBg: 0x101012,
      floorRightBg: 0x14080a,
      floorLeftDot: 0x26262a,
      floorRightDot: 0x331217,
      floorLeftGrid: 0x45454b,
      floorRightGrid: 0x631d24,
    },
  },
];

export function getThemeById(id: ThemeId | string): ArenaTheme {
  return ARENA_THEMES.find((t) => t.id === id) ?? ARENA_THEMES[0];
}

export function isThemeUnlocked(id: ThemeId, progress: ProfileProgress): boolean {
  switch (id) {
    case 'spider-acid':
      return true;
    case 'cyber-gold':
      return progress.matchesPlayed >= 1;
    case 'ultraviolet':
      return progress.bestBallSpeed >= 2.0;
    case 'toxic-matrix':
      return progress.bestRally >= 8;
    case 'mono-ink':
      return progress.wins >= 5 || progress.masterWins >= 1;
  }
}

export function getNewlyUnlockedThemes(
  before: ProfileProgress,
  after: ProfileProgress,
): ThemeId[] {
  const unlocked: ThemeId[] = [];
  for (const theme of ARENA_THEMES) {
    if (!isThemeUnlocked(theme.id, before) && isThemeUnlocked(theme.id, after)) {
      unlocked.push(theme.id);
    }
  }
  return unlocked;
}
