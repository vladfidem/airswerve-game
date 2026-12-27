import {
  STARTING_ELO,
  calculateElo,
  generateSecureRoomCode,
  logJson,
  normalizeRoomCode,
  sanitizePlayerId,
  validateMatchResult,
  type EloResult,
  type LeaderboardEntry,
  type LeaderboardResponse,
} from './elo';
import { RoomDO } from './RoomDO';
import { MatchmakerDO } from './MatchmakerDO';

export { RoomDO, MatchmakerDO };

export interface Env {
  DB: D1Database;
  ROOM_DO: DurableObjectNamespace<RoomDO>;
  MATCHMAKER_DO: DurableObjectNamespace<MatchmakerDO>;
  ASSETS?: Fetcher;
}

interface PlayerDbRow {
  id: string;
  nickname: string;
  elo: number;
  wins: number;
  losses: number;
  best_speed: number;
  best_rally: number;
  updated_at: string;
}

interface ExistingMatchRow {
  winner_elo_after: number;
  loser_elo_after: number;
  winner_delta: number;
  loser_delta: number;
}

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

function jsonResponse(body: unknown, status = 200): Response {
  return Response.json(body, {
    status,
    headers: CORS_HEADERS,
  });
}

function mapPlayerRow(row: PlayerDbRow, rank: number): LeaderboardEntry {
  return {
    rank,
    id: row.id,
    nickname: row.nickname,
    elo: row.elo,
    wins: row.wins,
    losses: row.losses,
    bestSpeed: row.best_speed,
    bestRally: row.best_rally,
  };
}

async function handleCreateRoom(env: Env): Promise<Response> {
  for (let attempt = 0; attempt < 8; attempt++) {
    const code = generateSecureRoomCode();
    const stub = env.ROOM_DO.getByName(code);
    const res = await stub.init(code);
    if (res.ok && res.code) {
      logJson('info', 'api.room_created', { code: res.code });
      return jsonResponse({ code: res.code }, 201);
    }
  }
  logJson('error', 'api.room_create_exhausted');
  return jsonResponse({ error: 'Unable to allocate room code' }, 503);
}

async function handleLeaderboard(url: URL, env: Env): Promise<Response> {
  const playerId = sanitizePlayerId(url.searchParams.get('playerId'));

  const topRows = await env.DB.prepare(
    `SELECT id, nickname, elo, wins, losses, best_speed, best_rally, updated_at
     FROM players
     ORDER BY elo DESC, wins DESC, updated_at ASC
     LIMIT 25`,
  ).all<PlayerDbRow>();

  const entries = topRows.results.map((row, idx) => mapPlayerRow(row, idx + 1));
  let self = playerId ? entries.find((e) => e.id === playerId) : undefined;

  if (playerId && !self) {
    const selfRow = await env.DB.prepare(
      `SELECT id, nickname, elo, wins, losses, best_speed, best_rally, updated_at
       FROM players
       WHERE id = ?`,
    )
      .bind(playerId)
      .first<PlayerDbRow>();

    if (selfRow) {
      const rankRow = await env.DB.prepare(
        `SELECT COUNT(*) + 1 AS rank
         FROM players
         WHERE elo > ?
            OR (elo = ? AND wins > ?)
            OR (elo = ? AND wins = ? AND updated_at < ?)`,
      )
        .bind(
          selfRow.elo,
          selfRow.elo,
          selfRow.wins,
          selfRow.elo,
          selfRow.wins,
          selfRow.updated_at,
        )
        .first<{ rank: number }>();

      self = mapPlayerRow(selfRow, rankRow?.rank ?? entries.length + 1);
    }
  }

  const payload: LeaderboardResponse = self ? { entries, self } : { entries };
  return jsonResponse(payload);
}

async function handleMatchResult(request: Request, env: Env): Promise<Response> {
  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ error: 'Invalid JSON body' }, 400);
  }

  const validated = validateMatchResult(rawBody);
  if (!validated.ok) {
    return jsonResponse({ error: validated.error }, 400);
  }
  const data = validated.data;

  // Deduplicate matchId before updating player Elo
  const existing = await env.DB.prepare(
    `SELECT winner_elo_after, loser_elo_after, winner_delta, loser_delta
     FROM matches
     WHERE match_id = ?`,
  )
    .bind(data.matchId)
    .first<ExistingMatchRow>();

  if (existing) {
    const dedupResult: EloResult = {
      winnerElo: existing.winner_elo_after,
      loserElo: existing.loser_elo_after,
      winnerDelta: existing.winner_delta,
      loserDelta: existing.loser_delta,
    };
    return jsonResponse({ ...dedupResult, duplicate: true });
  }

  const playerRows = await env.DB.prepare(
    `SELECT id, elo FROM players WHERE id IN (?, ?)`,
  )
    .bind(data.winner.id, data.loser.id)
    .all<{ id: string; elo: number }>();

  const eloById = new Map(playerRows.results.map((r) => [r.id, r.elo]));
  const winnerCurrentElo = eloById.get(data.winner.id) ?? STARTING_ELO;
  const loserCurrentElo = eloById.get(data.loser.id) ?? STARTING_ELO;
  const eloResult = calculateElo(winnerCurrentElo, loserCurrentElo);
  const nowIso = new Date().toISOString();

  // Record match first with unique primary key to guard against concurrent duplicate writes
  const insertMatch = await env.DB.prepare(
    `INSERT OR IGNORE INTO matches (
      match_id, room_code, winner_id, loser_id,
      winner_score, loser_score,
      winner_elo_after, loser_elo_after,
      winner_delta, loser_delta,
      max_speed, longest_rally, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      data.matchId,
      data.roomCode ?? null,
      data.winner.id,
      data.loser.id,
      data.winnerScore,
      data.loserScore,
      eloResult.winnerElo,
      eloResult.loserElo,
      eloResult.winnerDelta,
      eloResult.loserDelta,
      data.maxSpeed,
      data.longestRally,
      nowIso,
    )
    .run();

  if (!insertMatch.meta.changes) {
    const raceRow = await env.DB.prepare(
      `SELECT winner_elo_after, loser_elo_after, winner_delta, loser_delta
       FROM matches
       WHERE match_id = ?`,
    )
      .bind(data.matchId)
      .first<ExistingMatchRow>();
    if (raceRow) {
      return jsonResponse({
        winnerElo: raceRow.winner_elo_after,
        loserElo: raceRow.loser_elo_after,
        winnerDelta: raceRow.winner_delta,
        loserDelta: raceRow.loser_delta,
        duplicate: true,
      });
    }
  }

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO players (id, nickname, elo, wins, losses, best_speed, best_rally, updated_at)
       VALUES (?, ?, ?, 1, 0, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         nickname = excluded.nickname,
         elo = excluded.elo,
         wins = players.wins + 1,
         best_speed = MAX(players.best_speed, excluded.best_speed),
         best_rally = MAX(players.best_rally, excluded.best_rally),
         updated_at = excluded.updated_at`,
    ).bind(
      data.winner.id,
      data.winner.nickname,
      eloResult.winnerElo,
      data.maxSpeed,
      data.longestRally,
      nowIso,
    ),
    env.DB.prepare(
      `INSERT INTO players (id, nickname, elo, wins, losses, best_speed, best_rally, updated_at)
       VALUES (?, ?, ?, 0, 1, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         nickname = excluded.nickname,
         elo = excluded.elo,
         losses = players.losses + 1,
         best_speed = MAX(players.best_speed, excluded.best_speed),
         best_rally = MAX(players.best_rally, excluded.best_rally),
         updated_at = excluded.updated_at`,
    ).bind(
      data.loser.id,
      data.loser.nickname,
      eloResult.loserElo,
      data.maxSpeed,
      data.longestRally,
      nowIso,
    ),
  ]);

  logJson('info', 'api.match_result_recorded', {
    matchId: data.matchId,
    winnerId: data.winner.id,
    loserId: data.loser.id,
    winnerDelta: eloResult.winnerDelta,
    loserDelta: eloResult.loserDelta,
  });

  return jsonResponse(eloResult);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    try {
      if (request.method === 'OPTIONS' && url.pathname.startsWith('/api/')) {
        return new Response(null, { status: 204, headers: CORS_HEADERS });
      }

      if (url.pathname === '/api/lan-info' && request.method === 'GET') {
        return jsonResponse({
          lanIp: url.hostname,
          port: 443,
          baseOrigin: url.origin,
          mode: 'online',
        });
      }

      if (url.pathname === '/api/rooms' && request.method === 'POST') {
        return await handleCreateRoom(env);
      }

      if (url.pathname === '/api/leaderboard' && request.method === 'GET') {
        return await handleLeaderboard(url, env);
      }

      if (url.pathname === '/api/match-result' && request.method === 'POST') {
        return await handleMatchResult(request, env);
      }

      if (url.pathname.startsWith('/ws/room/')) {
        const rawCode = url.pathname.slice('/ws/room/'.length);
        const code = normalizeRoomCode(rawCode);
        if (!code) {
          return jsonResponse({ error: 'Invalid room code' }, 400);
        }
        const stub = env.ROOM_DO.getByName(code);
        const doUrl = new URL(request.url);
        doUrl.searchParams.set('code', code);
        return await stub.fetch(new Request(doUrl.toString(), request));
      }

      if (url.pathname === '/ws/matchmaking') {
        const stub = env.MATCHMAKER_DO.getByName('global-queue');
        return await stub.fetch(request);
      }

      if (env.ASSETS) {
        return await env.ASSETS.fetch(request);
      }

      return jsonResponse({ error: 'Not found' }, 404);
    } catch (err) {
      logJson('error', 'worker.unhandled_error', {
        method: request.method,
        path: url.pathname,
        error: err instanceof Error ? err.message : String(err),
      });
      return jsonResponse({ error: 'Internal server error' }, 500);
    }
  },
} satisfies ExportedHandler<Env>;
