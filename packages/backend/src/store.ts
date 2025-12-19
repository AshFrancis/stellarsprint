/**
 * Store for runs and stats with SQLite persistence
 * Uses write-through caching: in-memory for fast reads, SQLite for persistence
 */

import {
  RunStats,
  PlayerStats,
  GlobalStats,
  LeaderboardEntry,
  TopRunEntry,
  FunMetrics,
  MIN_SCORE_THRESHOLD,
} from './types/stats.js';
import { db, statements } from './db.js';

export interface StoredRun {
  run_id: string;
  player_pubkey: string;
  discord_name: string;
  seed: string; // hex
  created_at: number;
  submitted: boolean;
  verified_score?: number;
  stats?: RunStats;
  epoch_id?: number; // Track which epoch this run was in
}

// Runs storage (in-memory only - not persisted, cleared on restart)
const runs = new Map<string, StoredRun>();

// Player stats storage (persistent across epochs for all-time stats)
const playerStats = new Map<string, PlayerStats>();

// Top runs storage - sorted arrays, max 10 entries each
interface TopRun {
  runId: string;
  pubkey: string;
  discordName: string;
  score: number;
  timestamp: number;
  epochId: number;
}

// Replay storage - only for top runs (to limit storage)
interface StoredReplay {
  runId: string;
  seed: string;
  inputs: string; // compressed inputs (base64)
  score: number;
  pubkey: string;
  discordName: string;
  timestamp: number;
  epochId: number;
}

// Store replays by runId - only top runs have replays
const replays = new Map<string, StoredReplay>();
const MAX_REPLAYS = 20; // Keep replays for top 10 all-time + top 10 this epoch

let topRunsAllTime: TopRun[] = [];
let topRunsThisEpoch: TopRun[] = [];
const MAX_TOP_RUNS = 10;

// Global stats
let globalStats: GlobalStats = {
  totalPlayers: 0,
  totalDeaths: 0,
  totalDistanceMeters: 0,
  totalRuns: 0,
  totalRealRuns: 0,
};

// Round tracking
let currentRoundId: number = 1;

// ==================== DATABASE SYNC FUNCTIONS ====================

/**
 * Load all data from SQLite database into memory caches on startup
 */
export function loadFromDatabase(): void {
  console.log('[STORE] Loading data from SQLite database...');

  // Load global stats
  const globalRow = statements.getGlobalStats.get() as {
    total_players: number;
    total_deaths: number;
    total_distance_meters: number;
    total_runs: number;
    total_real_runs: number;
  } | undefined;

  if (globalRow) {
    globalStats = {
      totalPlayers: globalRow.total_players,
      totalDeaths: globalRow.total_deaths,
      totalDistanceMeters: globalRow.total_distance_meters,
      totalRuns: globalRow.total_runs,
      totalRealRuns: globalRow.total_real_runs,
    };
    console.log(`[STORE] Loaded global stats: ${globalStats.totalPlayers} players, ${globalStats.totalRuns} runs`);
  }

  // Load current round ID from metadata
  const roundRow = statements.getMetadata.get('currentRoundId') as { value: string } | undefined;
  if (roundRow) {
    currentRoundId = parseInt(roundRow.value, 10);
    console.log(`[STORE] Loaded current round ID: ${currentRoundId}`);
  }

  // Load all player stats
  const playerRows = statements.getAllPlayerStats.all() as Array<{
    pubkey: string;
    discord_name: string;
    personal_best_all_time: number;
    personal_best_this_epoch: number;
    total_deaths: number;
    total_distance_meters: number;
    total_jumps: number;
    total_dashes: number;
    total_double_jumps: number;
    run_count: number;
    real_run_count: number;
    last_played_at: number;
    created_at: number;
  }>;

  for (const row of playerRows) {
    playerStats.set(row.pubkey, {
      pubkey: row.pubkey,
      discordName: row.discord_name,
      personalBestAllTime: row.personal_best_all_time,
      personalBestThisEpoch: row.personal_best_this_epoch,
      totalDeaths: row.total_deaths,
      totalDistanceMeters: row.total_distance_meters,
      totalJumps: row.total_jumps,
      totalDashes: row.total_dashes,
      totalDoubleJumps: row.total_double_jumps,
      runCount: row.run_count,
      realRunCount: row.real_run_count,
      lastPlayedAt: row.last_played_at,
      createdAt: row.created_at,
    });
  }
  console.log(`[STORE] Loaded ${playerStats.size} player stats`);

  // Load top runs (all-time)
  const allTimeRows = statements.getTopRunsByList.all('all_time', MAX_TOP_RUNS) as Array<{
    run_id: string;
    pubkey: string;
    discord_name: string;
    score: number;
    timestamp: number;
    epoch_id: number;
  }>;

  topRunsAllTime = allTimeRows.map((row) => ({
    runId: row.run_id,
    pubkey: row.pubkey,
    discordName: row.discord_name,
    score: row.score,
    timestamp: row.timestamp,
    epochId: row.epoch_id,
  }));
  console.log(`[STORE] Loaded ${topRunsAllTime.length} all-time top runs`);

  // Load top runs (this epoch)
  const epochRows = statements.getTopRunsByList.all('this_epoch', MAX_TOP_RUNS) as Array<{
    run_id: string;
    pubkey: string;
    discord_name: string;
    score: number;
    timestamp: number;
    epoch_id: number;
  }>;

  topRunsThisEpoch = epochRows.map((row) => ({
    runId: row.run_id,
    pubkey: row.pubkey,
    discordName: row.discord_name,
    score: row.score,
    timestamp: row.timestamp,
    epochId: row.epoch_id,
  }));
  console.log(`[STORE] Loaded ${topRunsThisEpoch.length} this-epoch top runs`);

  // Load replays
  const replayRows = db.prepare(`SELECT * FROM replays`).all() as Array<{
    run_id: string;
    seed: string;
    inputs: string;
    score: number;
    pubkey: string;
    discord_name: string;
    timestamp: number;
    epoch_id: number;
  }>;

  for (const row of replayRows) {
    replays.set(row.run_id, {
      runId: row.run_id,
      seed: row.seed,
      inputs: row.inputs,
      score: row.score,
      pubkey: row.pubkey,
      discordName: row.discord_name,
      timestamp: row.timestamp,
      epochId: row.epoch_id,
    });
  }
  console.log(`[STORE] Loaded ${replays.size} replays`);

  console.log('[STORE] Database load complete');
}

/**
 * Save player stats to database
 */
function savePlayerStatsToDb(stats: PlayerStats): void {
  statements.upsertPlayerStats.run({
    pubkey: stats.pubkey,
    discord_name: stats.discordName,
    personal_best_all_time: stats.personalBestAllTime,
    personal_best_this_epoch: stats.personalBestThisEpoch,
    total_deaths: stats.totalDeaths,
    total_distance_meters: stats.totalDistanceMeters,
    total_jumps: stats.totalJumps,
    total_dashes: stats.totalDashes,
    total_double_jumps: stats.totalDoubleJumps,
    run_count: stats.runCount,
    real_run_count: stats.realRunCount,
    last_played_at: stats.lastPlayedAt,
    created_at: stats.createdAt,
  });
}

/**
 * Save global stats to database
 */
function saveGlobalStatsToDb(): void {
  statements.updateGlobalStats.run({
    total_players: globalStats.totalPlayers,
    total_deaths: globalStats.totalDeaths,
    total_distance_meters: globalStats.totalDistanceMeters,
    total_runs: globalStats.totalRuns,
    total_real_runs: globalStats.totalRealRuns,
  });
}

/**
 * Save a top run to database
 */
function saveTopRunToDb(run: TopRun, listType: 'all_time' | 'this_epoch'): void {
  statements.upsertTopRun.run({
    run_id: run.runId,
    pubkey: run.pubkey,
    discord_name: run.discordName,
    score: run.score,
    timestamp: run.timestamp,
    epoch_id: run.epochId,
    list_type: listType,
  });
}

/**
 * Save a replay to database
 */
function saveReplayToDb(replay: StoredReplay): void {
  statements.upsertReplay.run({
    run_id: replay.runId,
    seed: replay.seed,
    inputs: replay.inputs,
    score: replay.score,
    pubkey: replay.pubkey,
    discord_name: replay.discordName,
    timestamp: replay.timestamp,
    epoch_id: replay.epochId,
  });
}

// ==================== RUN MANAGEMENT ====================

// Run management functions
export function storeRun(run: StoredRun): void {
  run.epoch_id = currentRoundId;
  runs.set(run.run_id, run);
  // Note: Runs are not persisted to DB (they're transient session data)
}

export function getRun(runId: string): StoredRun | undefined {
  return runs.get(runId);
}

export function markRunSubmitted(runId: string, score: number, stats?: RunStats): void {
  const run = runs.get(runId);
  if (run) {
    run.submitted = true;
    run.verified_score = score;
    run.stats = stats;
  }
}

// ==================== PLAYER STATS ====================

export function getOrCreatePlayerStats(pubkey: string, discordName: string): PlayerStats {
  let stats = playerStats.get(pubkey);
  if (!stats) {
    stats = {
      pubkey,
      discordName,
      personalBestAllTime: 0,
      personalBestThisEpoch: 0,
      totalDeaths: 0,
      totalDistanceMeters: 0,
      totalJumps: 0,
      totalDashes: 0,
      totalDoubleJumps: 0,
      runCount: 0,
      realRunCount: 0,
      lastPlayedAt: Date.now(),
      createdAt: Date.now(),
    };
    playerStats.set(pubkey, stats);
    globalStats.totalPlayers++;

    // Persist new player
    savePlayerStatsToDb(stats);
    saveGlobalStatsToDb();
  }
  return stats;
}

/**
 * Update player stats after a verified run
 * Returns info about personal bests
 */
export function updatePlayerStats(
  pubkey: string,
  discordName: string,
  score: number,
  runStats: RunStats,
  runId: string
): {
  isNewEpochBest: boolean;
  isNewAllTimeBest: boolean;
  previousEpochBest: number;
  previousAllTimeBest: number;
} {
  const stats = getOrCreatePlayerStats(pubkey, discordName);
  const previousEpochBest = stats.personalBestThisEpoch;
  const previousAllTimeBest = stats.personalBestAllTime;
  const isNewEpochBest = score > previousEpochBest;
  const isNewAllTimeBest = score > previousAllTimeBest;

  // Update discord name (in case it changed)
  stats.discordName = discordName;

  // Always update these counters
  stats.totalJumps += runStats.jumpCount;
  stats.totalDashes += runStats.dashCount;
  stats.totalDoubleJumps += runStats.doubleJumpCount;
  stats.runCount++;
  stats.lastPlayedAt = Date.now();
  globalStats.totalRuns++;

  // Only count "real" runs (score >= threshold) for deaths and distance
  if (runStats.isRealRun) {
    stats.realRunCount++;
    globalStats.totalRealRuns++;

    if (runStats.died) {
      stats.totalDeaths++;
      globalStats.totalDeaths++;
    }

    stats.totalDistanceMeters += runStats.distanceMeters;
    globalStats.totalDistanceMeters += runStats.distanceMeters;
  }

  // Update personal bests
  if (isNewEpochBest) {
    stats.personalBestThisEpoch = score;
  }
  if (isNewAllTimeBest) {
    stats.personalBestAllTime = score;
  }

  // Update top runs lists
  const topRun: TopRun = {
    runId,
    pubkey,
    discordName,
    score,
    timestamp: Date.now(),
    epochId: currentRoundId,
  };

  // Add to all-time top runs if it qualifies
  const addedToAllTime = addToTopRuns(topRunsAllTime, topRun);
  if (addedToAllTime) {
    saveTopRunToDb(topRun, 'all_time');
  }

  // Add to this epoch top runs if it qualifies
  const addedToEpoch = addToTopRuns(topRunsThisEpoch, topRun);
  if (addedToEpoch) {
    saveTopRunToDb(topRun, 'this_epoch');
  }

  // Persist changes
  savePlayerStatsToDb(stats);
  saveGlobalStatsToDb();

  return { isNewEpochBest, isNewAllTimeBest, previousEpochBest, previousAllTimeBest };
}

/**
 * Add a run to a sorted top runs list, keeping max 10
 * Returns true if the run was added
 */
function addToTopRuns(list: TopRun[], run: TopRun): boolean {
  // Find insertion point (list is sorted descending by score)
  let insertIndex = list.findIndex((r) => run.score > r.score);
  if (insertIndex === -1) {
    insertIndex = list.length;
  }

  // Only insert if within top 10
  if (insertIndex < MAX_TOP_RUNS) {
    list.splice(insertIndex, 0, run);
    // Trim to max size
    if (list.length > MAX_TOP_RUNS) {
      list.pop();
    }
    return true;
  }
  return false;
}

export function getPlayerStats(pubkey: string): PlayerStats | undefined {
  return playerStats.get(pubkey);
}

export function getPlayerPersonalBestThisEpoch(pubkey: string): number {
  const stats = playerStats.get(pubkey);
  return stats?.personalBestThisEpoch ?? 0;
}

export function getPlayerPersonalBestAllTime(pubkey: string): number {
  const stats = playerStats.get(pubkey);
  return stats?.personalBestAllTime ?? 0;
}

export function resetPlayerScore(pubkey: string, newScore: number = 0): boolean {
  const stats = playerStats.get(pubkey);
  if (!stats) return false;

  stats.personalBestThisEpoch = newScore;
  stats.personalBestAllTime = newScore;

  // Persist to database
  statements.upsertPlayerStats.run({
    pubkey: stats.pubkey,
    discord_name: stats.discordName,
    personal_best_all_time: stats.personalBestAllTime,
    personal_best_this_epoch: stats.personalBestThisEpoch,
    total_deaths: stats.totalDeaths,
    total_distance_meters: stats.totalDistanceMeters,
    total_jumps: stats.totalJumps,
    total_dashes: stats.totalDashes,
    total_double_jumps: stats.totalDoubleJumps,
    run_count: stats.runCount,
    real_run_count: stats.realRunCount,
    last_played_at: stats.lastPlayedAt,
    created_at: stats.createdAt,
  });

  return true;
}

export function getAllPlayerStats(): PlayerStats[] {
  return Array.from(playerStats.values()).sort(
    (a, b) => b.personalBestThisEpoch - a.personalBestThisEpoch
  );
}

export function getGlobalStats(): GlobalStats {
  return { ...globalStats };
}

/**
 * Get leaderboard by best score this epoch (one entry per player)
 */
export function getLeaderboard(limit: number = 10): LeaderboardEntry[] {
  const players = Array.from(playerStats.values())
    .filter((p) => p.personalBestThisEpoch > 0)
    .sort((a, b) => b.personalBestThisEpoch - a.personalBestThisEpoch)
    .slice(0, limit);

  return players.map((p, i) => ({
    rank: i + 1,
    pubkey: p.pubkey,
    discordName: p.discordName,
    score: p.personalBestThisEpoch,
    totalRuns: p.runCount,
  }));
}

/**
 * Get top runs this epoch (can have multiple per player)
 */
export function getTopRunsThisEpoch(limit: number = 10): TopRunEntry[] {
  return topRunsThisEpoch.slice(0, limit).map((r, i) => ({
    rank: i + 1,
    pubkey: r.pubkey,
    discordName: r.discordName,
    score: r.score,
    runId: r.runId,
    timestamp: r.timestamp,
  }));
}

/**
 * Get top runs all time (can have multiple per player)
 */
export function getTopRunsAllTime(limit: number = 10): TopRunEntry[] {
  return topRunsAllTime.slice(0, limit).map((r, i) => ({
    rank: i + 1,
    pubkey: r.pubkey,
    discordName: r.discordName,
    score: r.score,
    runId: r.runId,
    timestamp: r.timestamp,
  }));
}

export function getFunMetrics(): FunMetrics {
  const players = Array.from(playerStats.values());

  // Most dedicated: most deaths (from real runs)
  const mostDedicated = players
    .filter((p) => p.totalDeaths > 0)
    .sort((a, b) => b.totalDeaths - a.totalDeaths)[0];

  // Marathon runner: most total distance (from real runs)
  const marathonRunner = players
    .filter((p) => p.totalDistanceMeters > 0)
    .sort((a, b) => b.totalDistanceMeters - a.totalDistanceMeters)[0];

  return {
    mostDedicated: mostDedicated
      ? { discordName: mostDedicated.discordName, deaths: mostDedicated.totalDeaths }
      : null,
    marathonRunner: marathonRunner
      ? {
          discordName: marathonRunner.discordName,
          distanceMeters: marathonRunner.totalDistanceMeters,
        }
      : null,
  };
}

// Legacy leaderboard (backwards compatible - returns single leader)
let leader: { pubkey: string; score: number } | null = null;

export function updateLeader(pubkey: string, score: number): boolean {
  if (!leader || score > leader.score) {
    leader = { pubkey, score };
    return true;
  }
  return false;
}

export function getLeader(): { pubkey: string; score: number } | null {
  return leader;
}

/**
 * Set the current round ID (synced from contract)
 */
export function setCurrentRoundId(roundId: number): void {
  if (roundId !== currentRoundId) {
    console.log(`[STORE] Round changed from ${currentRoundId} to ${roundId}`);
    currentRoundId = roundId;
    // Persist to database
    statements.setMetadata.run('currentRoundId', roundId.toString());
  }
}

/**
 * Get the current round ID
 */
export function getCurrentRoundId(): number {
  return currentRoundId;
}

/**
 * Reset epoch-specific data for a new epoch
 * Preserves all-time stats and top runs
 */
export function resetForNewEpoch(): void {
  console.log('[STORE] Resetting epoch-specific data for new epoch');

  // Reset epoch-specific personal bests (but keep all-time PBs)
  for (const stats of playerStats.values()) {
    stats.personalBestThisEpoch = 0;
    savePlayerStatsToDb(stats);
  }

  // Clear this epoch's top runs
  topRunsThisEpoch = [];
  statements.clearEpochTopRuns.run();

  // Clear legacy leader (epoch-specific)
  leader = null;

  // Clear runs (optional - keep for debugging)
  runs.clear();

  console.log('[STORE] Epoch reset complete. All-time stats preserved.');
}

/**
 * Legacy function name for backwards compatibility
 */
export function resetForNewRound(): void {
  resetForNewEpoch();
}

// ==================== REPLAY SYSTEM ====================

interface InputData {
  left: boolean;
  right: boolean;
  jump: boolean;
  slide: boolean;
}

/**
 * Compress inputs array to base64 string
 * Each input uses 4 bits (left, right, jump, slide)
 * Two inputs per byte
 */
export function compressInputs(inputs: InputData[]): string {
  const bytes: number[] = [];
  for (let i = 0; i < inputs.length; i += 2) {
    const inp1 = inputs[i];
    const inp2 = inputs[i + 1] || { left: false, right: false, jump: false, slide: false };

    const nibble1 = (inp1.left ? 1 : 0) | (inp1.right ? 2 : 0) | (inp1.jump ? 4 : 0) | (inp1.slide ? 8 : 0);
    const nibble2 = (inp2.left ? 1 : 0) | (inp2.right ? 2 : 0) | (inp2.jump ? 4 : 0) | (inp2.slide ? 8 : 0);

    bytes.push((nibble1 << 4) | nibble2);
  }
  return Buffer.from(bytes).toString('base64');
}

/**
 * Decompress base64 string back to inputs array
 */
export function decompressInputs(compressed: string, length: number): InputData[] {
  const bytes = Buffer.from(compressed, 'base64');
  const inputs: InputData[] = [];

  for (let i = 0; i < bytes.length && inputs.length < length; i++) {
    const byte = bytes[i];
    const nibble1 = (byte >> 4) & 0xF;
    const nibble2 = byte & 0xF;

    inputs.push({
      left: (nibble1 & 1) !== 0,
      right: (nibble1 & 2) !== 0,
      jump: (nibble1 & 4) !== 0,
      slide: (nibble1 & 8) !== 0,
    });

    if (inputs.length < length) {
      inputs.push({
        left: (nibble2 & 1) !== 0,
        right: (nibble2 & 2) !== 0,
        jump: (nibble2 & 4) !== 0,
        slide: (nibble2 & 8) !== 0,
      });
    }
  }

  return inputs;
}

/**
 * Store replay for a run if it qualifies for top runs
 */
export function storeReplayIfTopRun(
  runId: string,
  seed: string,
  inputs: InputData[],
  score: number,
  pubkey: string,
  discordName: string
): boolean {
  // Check if this run is in top 10 all-time or top 10 this epoch
  const isTopAllTime = topRunsAllTime.some(r => r.runId === runId);
  const isTopEpoch = topRunsThisEpoch.some(r => r.runId === runId);

  if (!isTopAllTime && !isTopEpoch) {
    return false;
  }

  // Compress and store the replay
  const replay: StoredReplay = {
    runId,
    seed,
    inputs: compressInputs(inputs),
    score,
    pubkey,
    discordName,
    timestamp: Date.now(),
    epochId: currentRoundId,
  };

  replays.set(runId, replay);
  saveReplayToDb(replay);
  console.log(`[STORE] Stored replay for run ${runId} (score: ${score})`);

  // Clean up old replays that are no longer in top runs
  cleanupReplays();

  return true;
}

/**
 * Remove replays that are no longer in top runs
 */
function cleanupReplays(): void {
  const topRunIds = new Set([
    ...topRunsAllTime.map(r => r.runId),
    ...topRunsThisEpoch.map(r => r.runId),
  ]);

  for (const runId of replays.keys()) {
    if (!topRunIds.has(runId)) {
      replays.delete(runId);
      statements.deleteReplay.run(runId);
      console.log(`[STORE] Cleaned up replay for run ${runId}`);
    }
  }
}

/**
 * Get replay data for a specific run
 */
export function getReplay(runId: string): StoredReplay | undefined {
  return replays.get(runId);
}

/**
 * Get list of available replays (top runs with replay data)
 */
export function getAvailableReplays(): {
  allTime: Array<{runId: string; score: number; pubkey: string; discordName: string; timestamp: number}>;
  thisEpoch: Array<{runId: string; score: number; pubkey: string; discordName: string; timestamp: number}>;
} {
  const allTime = topRunsAllTime
    .filter(r => replays.has(r.runId))
    .map(r => ({
      runId: r.runId,
      score: r.score,
      pubkey: r.pubkey,
      discordName: r.discordName,
      timestamp: r.timestamp,
    }));

  const thisEpoch = topRunsThisEpoch
    .filter(r => replays.has(r.runId))
    .map(r => ({
      runId: r.runId,
      score: r.score,
      pubkey: r.pubkey,
      discordName: r.discordName,
      timestamp: r.timestamp,
    }));

  return { allTime, thisEpoch };
}
