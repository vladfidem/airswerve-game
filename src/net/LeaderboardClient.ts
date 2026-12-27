export interface LeaderboardEntry {
  rank: number;
  id: string;
  nickname: string;
  elo: number;
  wins: number;
  losses: number;
  bestSpeed: number;
  bestRally: number;
}

export interface LeaderboardResponse {
  entries: LeaderboardEntry[];
  self?: LeaderboardEntry;
}

export interface MatchResultPayload {
  matchId: string;
  roomCode?: string;
  winner: { id: string; nickname: string };
  loser: { id: string; nickname: string };
  winnerScore: number;
  loserScore: number;
  maxSpeed: number;
  longestRally: number;
}

export interface MatchResultResponse {
  winnerElo: number;
  loserElo: number;
  winnerDelta: number;
  loserDelta: number;
}

export type ApiErrorCode = 'timeout' | 'network' | 'http' | 'invalid';

export type ApiResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: ApiErrorCode; status?: number };

export interface RequestOptions {
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 5000;

function isLeaderboardEntry(value: unknown): value is LeaderboardEntry {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.rank === 'number' &&
    Number.isFinite(v.rank) &&
    typeof v.id === 'string' &&
    typeof v.nickname === 'string' &&
    typeof v.elo === 'number' &&
    Number.isFinite(v.elo) &&
    typeof v.wins === 'number' &&
    Number.isFinite(v.wins) &&
    typeof v.losses === 'number' &&
    Number.isFinite(v.losses) &&
    typeof v.bestSpeed === 'number' &&
    Number.isFinite(v.bestSpeed) &&
    typeof v.bestRally === 'number' &&
    Number.isFinite(v.bestRally)
  );
}

function isMatchResultResponse(value: unknown): value is MatchResultResponse {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.winnerElo === 'number' &&
    Number.isFinite(v.winnerElo) &&
    typeof v.loserElo === 'number' &&
    Number.isFinite(v.loserElo) &&
    typeof v.winnerDelta === 'number' &&
    Number.isFinite(v.winnerDelta) &&
    typeof v.loserDelta === 'number' &&
    Number.isFinite(v.loserDelta)
  );
}

async function fetchJsonWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<ApiResult<unknown>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    if (!res.ok) {
      return { ok: false, error: 'http', status: res.status };
    }
    try {
      const data = await res.json();
      return { ok: true, data };
    } catch {
      return { ok: false, error: 'invalid', status: res.status };
    }
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      return { ok: false, error: 'timeout' };
    }
    return { ok: false, error: 'network' };
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchLeaderboard(
  playerId?: string,
  options?: RequestOptions,
): Promise<ApiResult<LeaderboardResponse>> {
  const query = playerId ? `?playerId=${encodeURIComponent(playerId)}` : '';
  const res = await fetchJsonWithTimeout(
    `/api/leaderboard${query}`,
    { method: 'GET', headers: { Accept: 'application/json' } },
    options?.timeoutMs ?? DEFAULT_TIMEOUT_MS,
  );
  if (!res.ok) return res;

  if (!res.data || typeof res.data !== 'object') {
    return { ok: false, error: 'invalid' };
  }
  const raw = res.data as { entries?: unknown; self?: unknown };
  if (!Array.isArray(raw.entries) || !raw.entries.every(isLeaderboardEntry)) {
    return { ok: false, error: 'invalid' };
  }
  if (raw.self !== undefined && !isLeaderboardEntry(raw.self)) {
    return { ok: false, error: 'invalid' };
  }
  return {
    ok: true,
    data: {
      entries: raw.entries,
      ...(raw.self ? { self: raw.self } : {}),
    },
  };
}

export async function submitMatchResult(
  payload: MatchResultPayload,
  options?: RequestOptions,
): Promise<ApiResult<MatchResultResponse>> {
  const res = await fetchJsonWithTimeout(
    '/api/match-result',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(payload),
    },
    options?.timeoutMs ?? DEFAULT_TIMEOUT_MS,
  );
  if (!res.ok) return res;

  if (!isMatchResultResponse(res.data)) {
    return { ok: false, error: 'invalid' };
  }
  return { ok: true, data: res.data };
}
