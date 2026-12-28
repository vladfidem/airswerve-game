export const STARTING_ELO = 1000;
export const ELO_FLOOR = 100;
export const ELO_K_FACTOR = 32;
export const WINNING_SCORE = 5;

export const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export interface EloResult {
  winnerElo: number;
  loserElo: number;
  winnerDelta: number;
  loserDelta: number;
}

export interface PeerPlayerInfo {
  id?: string;
  nickname: string;
  elo: number;
}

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

export interface MatchResultInput {
  matchId: string;
  roomCode?: string;
  winner: { id: string; nickname: string };
  loser: { id: string; nickname: string };
  winnerScore: number;
  loserScore: number;
  maxSpeed: number;
  longestRally: number;
}

/**
 * Clamp an Elo rating to the valid floor as an integer.
 */
export function clampElo(elo: number): number {
  if (!Number.isFinite(elo)) return STARTING_ELO;
  return Math.max(ELO_FLOOR, Math.round(elo));
}

/**
 * Compute updated Elo ratings using the standard logistic formula (K=32, floor=100).
 */
export function calculateElo(
  winnerElo: number,
  loserElo: number,
  kFactor = ELO_K_FACTOR,
): EloResult {
  const safeWinner = clampElo(winnerElo);
  const safeLoser = clampElo(loserElo);

  const expectedWinner = 1 / (1 + 10 ** ((safeLoser - safeWinner) / 400));
  const expectedLoser = 1 - expectedWinner;

  const rawWinnerDelta = Math.round(kFactor * (1 - expectedWinner));
  const rawLoserDelta = Math.round(kFactor * (0 - expectedLoser));

  const newWinnerElo = Math.max(ELO_FLOOR, safeWinner + rawWinnerDelta);
  const newLoserElo = Math.max(ELO_FLOOR, safeLoser + rawLoserDelta);

  return {
    winnerElo: newWinnerElo,
    loserElo: newLoserElo,
    winnerDelta: newWinnerElo - safeWinner,
    loserDelta: newLoserElo - safeLoser,
  };
}

/**
 * Generate a 4-character room code using cryptographically secure randomness.
 * ROOM_CODE_ALPHABET has length 32, which evenly divides 256 (no modulo bias).
 */
export function generateSecureRoomCode(): string {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  let code = '';
  for (let i = 0; i < 4; i++) {
    code += ROOM_CODE_ALPHABET[bytes[i] % ROOM_CODE_ALPHABET.length];
  }
  return code;
}

/**
 * Normalize and validate a 4-character room code.
 */
export function normalizeRoomCode(raw: string): string | null {
  const cleaned = raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (cleaned.length !== 4) return null;
  return cleaned;
}

export function sanitizeNickname(raw: unknown, fallbackId: string): string {
  if (typeof raw === 'string') {
    const cleaned = raw.replace(/\s+/g, ' ').trim().slice(0, 24);
    if (cleaned.length > 0) return cleaned;
  }
  return `Swerve-${fallbackId.slice(0, 4).toUpperCase() || 'PLAY'}`;
}

export function sanitizePlayerId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim();
  if (cleaned.length === 0 || cleaned.length > 128) return null;
  return cleaned;
}

export function sanitizePeerPlayer(raw: unknown): PeerPlayerInfo | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const id = sanitizePlayerId(obj.id) ?? undefined;
  const nickname = sanitizeNickname(obj.nickname, id ?? 'PEER');
  const elo = typeof obj.elo === 'number' ? clampElo(obj.elo) : STARTING_ELO;
  return id ? { id, nickname, elo } : { nickname, elo };
}

/**
 * Validate and normalize a POST /api/match-result request body.
 */
export function validateMatchResult(
  input: unknown,
): { ok: true; data: MatchResultInput } | { ok: false; error: string } {
  if (!input || typeof input !== 'object') {
    return { ok: false, error: 'Request body must be a JSON object.' };
  }

  const body = input as Record<string, unknown>;
  const matchId = sanitizePlayerId(body.matchId);
  if (!matchId) {
    return { ok: false, error: 'matchId must be a non-empty string (max 128 chars).' };
  }

  const winnerRaw = body.winner;
  const loserRaw = body.loser;
  if (!winnerRaw || typeof winnerRaw !== 'object' || !loserRaw || typeof loserRaw !== 'object') {
    return { ok: false, error: 'winner and loser objects are required.' };
  }

  const winnerId = sanitizePlayerId((winnerRaw as Record<string, unknown>).id);
  const loserId = sanitizePlayerId((loserRaw as Record<string, unknown>).id);
  if (!winnerId || !loserId) {
    return { ok: false, error: 'winner.id and loser.id must be non-empty strings.' };
  }
  if (winnerId === loserId) {
    return { ok: false, error: 'winner.id and loser.id must be different players.' };
  }

  if (body.winnerScore !== WINNING_SCORE) {
    return { ok: false, error: `winnerScore must equal ${WINNING_SCORE}.` };
  }

  if (
    typeof body.loserScore !== 'number' ||
    !Number.isInteger(body.loserScore) ||
    body.loserScore < 0 ||
    body.loserScore >= WINNING_SCORE
  ) {
    return { ok: false, error: `loserScore must be an integer between 0 and ${WINNING_SCORE - 1}.` };
  }

  const maxSpeed =
    typeof body.maxSpeed === 'number' && Number.isFinite(body.maxSpeed) && body.maxSpeed >= 0
      ? Math.min(body.maxSpeed, 1000)
      : 0;

  const longestRally =
    typeof body.longestRally === 'number' &&
    Number.isInteger(body.longestRally) &&
    body.longestRally >= 0
      ? Math.min(body.longestRally, 10000)
      : 0;

  const roomCode =
    typeof body.roomCode === 'string' ? normalizeRoomCode(body.roomCode) ?? undefined : undefined;

  return {
    ok: true,
    data: {
      matchId,
      roomCode,
      winner: {
        id: winnerId,
        nickname: sanitizeNickname((winnerRaw as Record<string, unknown>).nickname, winnerId),
      },
      loser: {
        id: loserId,
        nickname: sanitizeNickname((loserRaw as Record<string, unknown>).nickname, loserId),
      },
      winnerScore: body.winnerScore,
      loserScore: body.loserScore,
      maxSpeed,
      longestRally,
    },
  };
}

export function logJson(
  level: 'info' | 'error',
  event: string,
  fields: Record<string, unknown> = {},
): void {
  const payload = JSON.stringify({
    level,
    event,
    ts: new Date().toISOString(),
    ...fields,
  });
  if (level === 'error') {
    console.error(payload);
  } else {
    console.log(payload);
  }
}
