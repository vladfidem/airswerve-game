-- CHROMA COURT v3.0.0 D1 schema

CREATE TABLE IF NOT EXISTS players (
  id TEXT PRIMARY KEY,
  nickname TEXT NOT NULL,
  elo INTEGER NOT NULL DEFAULT 1000,
  wins INTEGER NOT NULL DEFAULT 0,
  losses INTEGER NOT NULL DEFAULT 0,
  best_speed REAL NOT NULL DEFAULT 0,
  best_rally INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_players_leaderboard
  ON players (elo DESC, wins DESC, updated_at ASC);

CREATE TABLE IF NOT EXISTS matches (
  match_id TEXT PRIMARY KEY,
  room_code TEXT,
  winner_id TEXT NOT NULL,
  loser_id TEXT NOT NULL,
  winner_score INTEGER NOT NULL,
  loser_score INTEGER NOT NULL,
  winner_elo_after INTEGER NOT NULL,
  loser_elo_after INTEGER NOT NULL,
  winner_delta INTEGER NOT NULL,
  loser_delta INTEGER NOT NULL,
  max_speed REAL NOT NULL DEFAULT 0,
  longest_rally INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_matches_created_at
  ON matches (created_at DESC);
