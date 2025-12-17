/**
 * SQLite database setup and schema for persistent storage
 */

import Database, { type Database as DatabaseType, type Statement } from 'better-sqlite3';
import path from 'path';
import fs from 'fs';

// Database path - configurable via env var
const DB_PATH = process.env.DB_PATH || './data/santa-runner.db';

// Ensure directory exists
const dir = path.dirname(DB_PATH);
if (!fs.existsSync(dir)) {
  fs.mkdirSync(dir, { recursive: true });
  console.log(`[DB] Created database directory: ${dir}`);
}

// Create database connection
export const db: DatabaseType = new Database(DB_PATH);
console.log(`[DB] Connected to SQLite database at: ${DB_PATH}`);

// Enable WAL mode for better concurrent performance
db.pragma('journal_mode = WAL');

// Initialize schema
const schema = `
-- Player stats table
CREATE TABLE IF NOT EXISTS player_stats (
  pubkey TEXT PRIMARY KEY,
  discord_name TEXT NOT NULL,
  personal_best_all_time INTEGER DEFAULT 0,
  personal_best_this_epoch INTEGER DEFAULT 0,
  total_deaths INTEGER DEFAULT 0,
  total_distance_meters INTEGER DEFAULT 0,
  total_jumps INTEGER DEFAULT 0,
  total_dashes INTEGER DEFAULT 0,
  total_double_jumps INTEGER DEFAULT 0,
  run_count INTEGER DEFAULT 0,
  real_run_count INTEGER DEFAULT 0,
  last_played_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

-- Top runs table (for both all-time and this-epoch leaderboards)
CREATE TABLE IF NOT EXISTS top_runs (
  run_id TEXT PRIMARY KEY,
  pubkey TEXT NOT NULL,
  discord_name TEXT NOT NULL,
  score INTEGER NOT NULL,
  timestamp INTEGER NOT NULL,
  epoch_id INTEGER NOT NULL,
  list_type TEXT NOT NULL CHECK (list_type IN ('all_time', 'this_epoch'))
);

-- Replays table (compressed input data for top runs)
CREATE TABLE IF NOT EXISTS replays (
  run_id TEXT PRIMARY KEY,
  seed TEXT NOT NULL,
  inputs TEXT NOT NULL,
  score INTEGER NOT NULL,
  pubkey TEXT NOT NULL,
  discord_name TEXT NOT NULL,
  timestamp INTEGER NOT NULL,
  epoch_id INTEGER NOT NULL
);

-- Global stats (single row)
CREATE TABLE IF NOT EXISTS global_stats (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  total_players INTEGER DEFAULT 0,
  total_deaths INTEGER DEFAULT 0,
  total_distance_meters INTEGER DEFAULT 0,
  total_runs INTEGER DEFAULT 0,
  total_real_runs INTEGER DEFAULT 0
);

-- Metadata (key-value store for app state)
CREATE TABLE IF NOT EXISTS metadata (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Indexes for common queries
CREATE INDEX IF NOT EXISTS idx_player_stats_epoch_best ON player_stats(personal_best_this_epoch DESC);
CREATE INDEX IF NOT EXISTS idx_top_runs_score ON top_runs(score DESC);
CREATE INDEX IF NOT EXISTS idx_top_runs_list ON top_runs(list_type, score DESC);
`;

db.exec(schema);
console.log('[DB] Schema initialized');

// Initialize global_stats row if not exists
db.exec(`INSERT OR IGNORE INTO global_stats (id, total_players, total_deaths, total_distance_meters, total_runs, total_real_runs) VALUES (1, 0, 0, 0, 0, 0)`);

// Prepared statements for common operations
export const statements: Record<string, Statement> = {
  // Player stats
  getPlayerStats: db.prepare(`
    SELECT * FROM player_stats WHERE pubkey = ?
  `),

  upsertPlayerStats: db.prepare(`
    INSERT INTO player_stats (
      pubkey, discord_name, personal_best_all_time, personal_best_this_epoch,
      total_deaths, total_distance_meters, total_jumps, total_dashes, total_double_jumps,
      run_count, real_run_count, last_played_at, created_at
    ) VALUES (
      @pubkey, @discord_name, @personal_best_all_time, @personal_best_this_epoch,
      @total_deaths, @total_distance_meters, @total_jumps, @total_dashes, @total_double_jumps,
      @run_count, @real_run_count, @last_played_at, @created_at
    ) ON CONFLICT(pubkey) DO UPDATE SET
      discord_name = @discord_name,
      personal_best_all_time = @personal_best_all_time,
      personal_best_this_epoch = @personal_best_this_epoch,
      total_deaths = @total_deaths,
      total_distance_meters = @total_distance_meters,
      total_jumps = @total_jumps,
      total_dashes = @total_dashes,
      total_double_jumps = @total_double_jumps,
      run_count = @run_count,
      real_run_count = @real_run_count,
      last_played_at = @last_played_at
  `),

  getAllPlayerStats: db.prepare(`
    SELECT * FROM player_stats ORDER BY personal_best_this_epoch DESC
  `),

  resetEpochBests: db.prepare(`
    UPDATE player_stats SET personal_best_this_epoch = 0
  `),

  // Top runs
  getTopRunsByList: db.prepare(`
    SELECT * FROM top_runs WHERE list_type = ? ORDER BY score DESC LIMIT ?
  `),

  upsertTopRun: db.prepare(`
    INSERT OR REPLACE INTO top_runs (run_id, pubkey, discord_name, score, timestamp, epoch_id, list_type)
    VALUES (@run_id, @pubkey, @discord_name, @score, @timestamp, @epoch_id, @list_type)
  `),

  deleteTopRun: db.prepare(`
    DELETE FROM top_runs WHERE run_id = ? AND list_type = ?
  `),

  clearEpochTopRuns: db.prepare(`
    DELETE FROM top_runs WHERE list_type = 'this_epoch'
  `),

  // Replays
  getReplay: db.prepare(`
    SELECT * FROM replays WHERE run_id = ?
  `),

  upsertReplay: db.prepare(`
    INSERT OR REPLACE INTO replays (run_id, seed, inputs, score, pubkey, discord_name, timestamp, epoch_id)
    VALUES (@run_id, @seed, @inputs, @score, @pubkey, @discord_name, @timestamp, @epoch_id)
  `),

  deleteReplay: db.prepare(`
    DELETE FROM replays WHERE run_id = ?
  `),

  getAllReplays: db.prepare(`
    SELECT run_id FROM replays
  `),

  // Global stats
  getGlobalStats: db.prepare(`
    SELECT * FROM global_stats WHERE id = 1
  `),

  updateGlobalStats: db.prepare(`
    UPDATE global_stats SET
      total_players = @total_players,
      total_deaths = @total_deaths,
      total_distance_meters = @total_distance_meters,
      total_runs = @total_runs,
      total_real_runs = @total_real_runs
    WHERE id = 1
  `),

  // Metadata
  getMetadata: db.prepare(`
    SELECT value FROM metadata WHERE key = ?
  `),

  setMetadata: db.prepare(`
    INSERT OR REPLACE INTO metadata (key, value) VALUES (?, ?)
  `),
};

// Close database on process exit
process.on('exit', () => {
  db.close();
  console.log('[DB] Database connection closed');
});

process.on('SIGINT', () => {
  db.close();
  console.log('[DB] Database connection closed (SIGINT)');
  process.exit(0);
});

process.on('SIGTERM', () => {
  db.close();
  console.log('[DB] Database connection closed (SIGTERM)');
  process.exit(0);
});
