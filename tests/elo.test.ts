import { describe, expect, it } from 'vitest';
import {
  ELO_FLOOR,
  ROOM_CODE_ALPHABET,
  STARTING_ELO,
  calculateElo,
  generateSecureRoomCode,
  normalizeRoomCode,
  validateMatchResult,
} from '../worker/elo';

describe('worker/elo', () => {
  it('awards +16 / -16 for equal ratings at K=32', () => {
    const result = calculateElo(STARTING_ELO, STARTING_ELO);
    expect(result).toEqual({
      winnerElo: 1016,
      loserElo: 984,
      winnerDelta: 16,
      loserDelta: -16,
    });
  });

  it('awards more points for an upset victory', () => {
    const result = calculateElo(900, 1200);
    expect(result.winnerDelta).toBeGreaterThan(16);
    expect(result.loserDelta).toBeLessThan(-16);
    expect(result.winnerElo).toBe(900 + result.winnerDelta);
    expect(result.loserElo).toBe(1200 + result.loserDelta);
  });

  it('awards fewer points when a favorite beats a lower-rated player', () => {
    const result = calculateElo(1300, 1000);
    expect(result.winnerDelta).toBeGreaterThan(0);
    expect(result.winnerDelta).toBeLessThan(16);
    expect(result.loserDelta).toBeLessThan(0);
    expect(result.loserDelta).toBeGreaterThan(-16);
  });

  it('clamps loser Elo at floor 100', () => {
    const result = calculateElo(150, ELO_FLOOR);
    expect(result.loserElo).toBe(ELO_FLOOR);
    expect(result.loserDelta).toBe(0);

    const nearFloor = calculateElo(105, 105);
    expect(nearFloor.loserElo).toBe(ELO_FLOOR);
    expect(nearFloor.loserDelta).toBe(-5);
  });

  it('generates 4-char secure room codes strictly from the allowed alphabet', () => {
    for (let i = 0; i < 50; i++) {
      const code = generateSecureRoomCode();
      expect(code).toHaveLength(4);
      for (const ch of code) {
        expect(ROOM_CODE_ALPHABET).toContain(ch);
      }
      expect(normalizeRoomCode(` ${code.toLowerCase()} `)).toBe(code);
    }
  });

  it('validates match results strictly', () => {
    const valid = validateMatchResult({
      matchId: 'match-1',
      roomCode: 'ab34',
      winner: { id: 'p1', nickname: '  Neo   Volt ' },
      loser: { id: 'p2', nickname: '' },
      winnerScore: 5,
      loserScore: 3,
      maxSpeed: 28.5,
      longestRally: 14,
    });
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect(valid.data.roomCode).toBe('AB34');
      expect(valid.data.winner.nickname).toBe('Neo Volt');
      expect(valid.data.loser.nickname).toBe('Swerve-P2');
    }

    // Wrong winner score
    expect(
      validateMatchResult({
        matchId: 'm2',
        winner: { id: 'p1', nickname: 'A' },
        loser: { id: 'p2', nickname: 'B' },
        winnerScore: 4,
        loserScore: 2,
      }).ok,
    ).toBe(false);

    // Invalid loser score
    expect(
      validateMatchResult({
        matchId: 'm3',
        winner: { id: 'p1', nickname: 'A' },
        loser: { id: 'p2', nickname: 'B' },
        winnerScore: 5,
        loserScore: 5,
      }).ok,
    ).toBe(false);

    // Self-match rejected
    expect(
      validateMatchResult({
        matchId: 'm4',
        winner: { id: 'p1', nickname: 'A' },
        loser: { id: 'p1', nickname: 'A' },
        winnerScore: 5,
        loserScore: 0,
      }).ok,
    ).toBe(false);
  });
});
