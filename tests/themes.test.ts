import { describe, expect, it } from 'vitest';
import {
  ARENA_THEMES,
  getNewlyUnlockedThemes,
  getThemeById,
  isThemeUnlocked,
} from '../src/game/themes';
import { PlayerProfile, type StorageLike } from '../src/profile/PlayerProfile';

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
  };
}

describe('ARENA_THEMES & unlock thresholds', () => {
  it('defines 5 distinct themes and falls back cleanly for unknown ids', () => {
    expect(ARENA_THEMES.length).toBe(5);
    expect(getThemeById('cyber-gold').id).toBe('cyber-gold');
    expect(getThemeById('non-existent').id).toBe('spider-acid');
  });

  it('unlocks each theme at its exact progression threshold', () => {
    const empty = {
      matchesPlayed: 0,
      wins: 0,
      masterWins: 0,
      bestBallSpeed: 1.0,
      bestRally: 0,
    };
    expect(isThemeUnlocked('spider-acid', empty)).toBe(true);
    expect(isThemeUnlocked('cyber-gold', empty)).toBe(false);
    expect(isThemeUnlocked('ultraviolet', empty)).toBe(false);
    expect(isThemeUnlocked('toxic-matrix', empty)).toBe(false);
    expect(isThemeUnlocked('mono-ink', empty)).toBe(false);

    const afterOneFast = {
      matchesPlayed: 1,
      wins: 1,
      masterWins: 0,
      bestBallSpeed: 2.2,
      bestRally: 9,
    };
    expect(getNewlyUnlockedThemes(empty, afterOneFast)).toEqual([
      'cyber-gold',
      'ultraviolet',
      'toxic-matrix',
    ]);
    expect(isThemeUnlocked('mono-ink', afterOneFast)).toBe(false);

    expect(
      isThemeUnlocked('mono-ink', { ...afterOneFast, masterWins: 1 }),
    ).toBe(true);
    expect(
      isThemeUnlocked('mono-ink', { ...afterOneFast, wins: 5 }),
    ).toBe(true);
  });
});

describe('PlayerProfile persistence', () => {
  it('persists progress, blocks selecting locked themes, and unlocks on match outcomes', () => {
    const storage = createMemoryStorage();
    const profile = new PlayerProfile(storage);

    expect(profile.selectTheme('cyber-gold')).toBe(false);
    expect(profile.getSnapshot().selectedThemeId).toBe('spider-acid');

    const res = profile.recordMatchOutcome({
      won: true,
      vsMasterAi: true,
      maxBallSpeed: 2.4,
      longestRally: 10,
    });

    expect(res.newlyUnlocked).toContain('cyber-gold');
    expect(res.newlyUnlocked).toContain('ultraviolet');
    expect(res.newlyUnlocked).toContain('toxic-matrix');
    expect(res.newlyUnlocked).toContain('mono-ink');

    expect(profile.selectTheme('mono-ink')).toBe(true);
    profile.setNickname('VoltAce');

    // Reload from same storage to verify persistence
    const reloaded = new PlayerProfile(storage);
    const snap = reloaded.getSnapshot();
    expect(snap.nickname).toBe('VoltAce');
    expect(snap.selectedThemeId).toBe('mono-ink');
    expect(snap.wins).toBe(1);
    expect(snap.masterWins).toBe(1);
    expect(snap.bestBallSpeed).toBe(2.4);
    expect(snap.bestRally).toBe(10);
  });
});
