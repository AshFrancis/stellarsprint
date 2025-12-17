/**
 * Simple in-memory store for runs and stats
 * In production, use Redis or a database
 */

import {
  RunStats,
  PlayerStats,
  GlobalStats,
  LeaderboardEntry,
  FunMetrics,
  MIN_SCORE_THRESHOLD,
} from './types/stats.js';

export interface StoredRun {
  run_id: string;
  player_pubkey: string;
  discord_name: string;
  seed: string; // hex
  created_at: number;
  submitted: boolean;
  verified_score?: number;
  stats?: RunStats;
}

// Runs storage
const runs = new Map<string, StoredRun>();

// Player stats storage
const playerStats = new Map<string, PlayerStats>();

// Global stats
let globalStats: GlobalStats = {
  totalPlayers: 0,
  totalDeaths: 0,
  totalDistanceMeters: 0,
  totalRuns: 0,
  totalRealRuns: 0,
};

// Run management functions
export function storeRun(run: StoredRun): void {
  runs.set(run.run_id, run);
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

// Player stats functions
export function getOrCreatePlayerStats(pubkey: string, discordName: string): PlayerStats {
  let stats = playerStats.get(pubkey);
  if (!stats) {
    stats = {
      pubkey,
      discordName,
      personalBest: 0,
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
  }
  return stats;
}

export function updatePlayerStats(
  pubkey: string,
  discordName: string,
  score: number,
  runStats: RunStats
): { isNewPersonalBest: boolean; previousBest: number } {
  const stats = getOrCreatePlayerStats(pubkey, discordName);
  const previousBest = stats.personalBest;
  const isNewPersonalBest = score > previousBest;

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

  // Update personal best
  if (isNewPersonalBest) {
    stats.personalBest = score;
  }

  return { isNewPersonalBest, previousBest };
}

export function getPlayerStats(pubkey: string): PlayerStats | undefined {
  return playerStats.get(pubkey);
}

export function getPlayerPersonalBest(pubkey: string): number {
  const stats = playerStats.get(pubkey);
  return stats?.personalBest ?? 0;
}

export function getAllPlayerStats(): PlayerStats[] {
  return Array.from(playerStats.values()).sort((a, b) => b.personalBest - a.personalBest);
}

export function getGlobalStats(): GlobalStats {
  return { ...globalStats };
}

export function getLeaderboard(limit: number = 10): LeaderboardEntry[] {
  const players = Array.from(playerStats.values())
    .filter((p) => p.personalBest > 0)
    .sort((a, b) => b.personalBest - a.personalBest)
    .slice(0, limit);

  return players.map((p, i) => ({
    rank: i + 1,
    pubkey: p.pubkey,
    discordName: p.discordName,
    score: p.personalBest,
    totalRuns: p.runCount,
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

// Round tracking
let currentRoundId: number = 1;

/**
 * Set the current round ID (synced from contract)
 */
export function setCurrentRoundId(roundId: number): void {
  if (roundId !== currentRoundId) {
    console.log(`[STORE] Round changed from ${currentRoundId} to ${roundId}`);
    currentRoundId = roundId;
  }
}

/**
 * Get the current round ID
 */
export function getCurrentRoundId(): number {
  return currentRoundId;
}

/**
 * Reset all stats for a new round
 * Called when a new round is detected
 */
export function resetForNewRound(): void {
  console.log('[STORE] Resetting stats for new round');

  // Clear player stats (PBs reset to 0)
  playerStats.clear();

  // Reset global stats
  globalStats = {
    totalPlayers: 0,
    totalDeaths: 0,
    totalDistanceMeters: 0,
    totalRuns: 0,
    totalRealRuns: 0,
  };

  // Clear legacy leader
  leader = null;

  // Clear runs (optional - could keep for debugging)
  runs.clear();

  console.log('[STORE] Stats reset complete');
}
