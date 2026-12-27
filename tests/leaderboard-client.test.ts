import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  fetchLeaderboard,
  submitMatchResult,
  type MatchResultPayload,
} from '../src/net/LeaderboardClient';
import { PlayerProfile, type StorageLike } from '../src/profile/PlayerProfile';

function createMemoryStorage(initial?: Record<string, string>): StorageLike {
  const map = new Map<string, string>(Object.entries(initial ?? {}));
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
  };
}

function stubFetch(fn: (...args: any[]) => Promise<Response>): void {
  globalThis.fetch = vi.fn(fn) as unknown as typeof fetch;
}

describe('LeaderboardClient', () => {
  const origFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = origFetch;
    vi.restoreAllMocks();
  });

  it('fetches leaderboard entries and optional self row with encoded playerId', async () => {
    let requestedUrl = '';
    stubFetch(async (url: string | URL | Request) => {
      requestedUrl = String(url);
      return new Response(
        JSON.stringify({
          entries: [
            {
              rank: 1,
              id: 'p-1',
              nickname: 'Volt',
              elo: 1240,
              wins: 12,
              losses: 3,
              bestSpeed: 2.5,
              bestRally: 14,
            },
          ],
          self: {
            rank: 42,
            id: 'me id',
            nickname: 'Chroma-ME',
            elo: 980,
            wins: 1,
            losses: 2,
            bestSpeed: 1.7,
            bestRally: 6,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const res = await fetchLeaderboard('me id');
    expect(requestedUrl).toBe('/api/leaderboard?playerId=me%20id');
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.data.entries).toHaveLength(1);
      expect(res.data.entries[0]?.elo).toBe(1240);
      expect(res.data.self?.rank).toBe(42);
    }
  });

  it('submits match results and validates Elo response', async () => {
    const payload: MatchResultPayload = {
      matchId: 'match-42',
      roomCode: 'AB2K',
      winner: { id: 'p-1', nickname: 'Volt' },
      loser: { id: 'p-2', nickname: 'Nova' },
      winnerScore: 5,
      loserScore: 3,
      maxSpeed: 2.1,
      longestRally: 11,
    };

    let capturedBody = '';
    stubFetch(async (url: string | URL | Request, init?: RequestInit) => {
      expect(String(url)).toBe('/api/match-result');
      expect(init?.method).toBe('POST');
      capturedBody = String(init?.body ?? '');
      return new Response(
        JSON.stringify({
          winnerElo: 1016,
          loserElo: 984,
          winnerDelta: 16,
          loserDelta: -16,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const res = await submitMatchResult(payload);
    expect(JSON.parse(capturedBody)).toEqual(payload);
    expect(res).toEqual({
      ok: true,
      data: { winnerElo: 1016, loserElo: 984, winnerDelta: 16, loserDelta: -16 },
    });
  });

  it('returns structured errors on HTTP failure, invalid payload, network error, and timeout', async () => {
    stubFetch(async () => new Response('down', { status: 503 }));
    expect(await fetchLeaderboard()).toEqual({ ok: false, error: 'http', status: 503 });

    stubFetch(async () => new Response('<html>SPA</html>', { status: 200 }));
    expect(await fetchLeaderboard()).toEqual({ ok: false, error: 'invalid', status: 200 });

    stubFetch(async () => new Response(JSON.stringify({ wrong: true }), { status: 200 }));
    expect(
      await submitMatchResult({
        matchId: 'm1',
        winner: { id: 'a', nickname: 'A' },
        loser: { id: 'b', nickname: 'B' },
        winnerScore: 5,
        loserScore: 0,
        maxSpeed: 1.5,
        longestRally: 3,
      }),
    ).toEqual({ ok: false, error: 'invalid' });

    stubFetch(async () => {
      throw new TypeError('Failed to fetch');
    });
    expect(await fetchLeaderboard()).toEqual({ ok: false, error: 'network' });

    stubFetch(async (_url: unknown, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
        });
      });
    });
    expect(await fetchLeaderboard(undefined, { timeoutMs: 15 })).toEqual({
      ok: false,
      error: 'timeout',
    });
  });
});

describe('PlayerProfile Elo & display name migration', () => {
  it('defaults elo to 1000 when loading legacy profiles without elo', () => {
    const legacy = JSON.stringify({
      id: 'abcd1234-5678',
      nickname: '',
      matchesPlayed: 3,
      wins: 2,
      losses: 1,
      masterWins: 0,
      bestBallSpeed: 1.8,
      bestRally: 7,
      winStreak: 1,
      bestStreak: 2,
      selectedThemeId: 'spider-acid',
    });
    const storage = createMemoryStorage({ 'chroma-court:profile:v1': legacy });
    const profile = new PlayerProfile(storage);

    expect(profile.getSnapshot().elo).toBe(1000);
    expect(profile.getDisplayName()).toBe('Chroma-ABCD');

    profile.setNickname('  Flash  ');
    expect(profile.getDisplayName()).toBe('Flash');
  });

  it('clamps elo to floor 100 on setElo and load, and persists updates', () => {
    const storage = createMemoryStorage();
    const profile = new PlayerProfile(storage);

    profile.setElo(1234.6);
    expect(profile.getSnapshot().elo).toBe(1235);

    profile.setElo(20);
    expect(profile.getSnapshot().elo).toBe(100);

    const reloaded = new PlayerProfile(storage);
    expect(reloaded.getSnapshot().elo).toBe(100);

    const lowLegacy = createMemoryStorage({
      'chroma-court:profile:v1': JSON.stringify({ id: 'z9', elo: 42 }),
    });
    expect(new PlayerProfile(lowLegacy).getSnapshot().elo).toBe(100);
  });
});
