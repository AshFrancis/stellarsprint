/**
 * Stats collected during a single run
 */
export interface RunStats {
  jumpCount: number;
  dashCount: number;
  doubleJumpCount: number;
  distanceMeters: number;
  died: boolean;
  durationTicks: number;
  isRealRun: boolean; // score >= MIN_SCORE_THRESHOLD
}

/**
 * Aggregated stats for a single player
 */
export interface PlayerStats {
  pubkey: string;
  discordName: string;
  personalBestAllTime: number; // Highest score ever
  personalBestThisEpoch: number; // Highest score this epoch
  totalDeaths: number; // only from real runs
  totalDistanceMeters: number; // only from real runs
  totalJumps: number;
  totalDashes: number;
  totalDoubleJumps: number;
  runCount: number;
  realRunCount: number; // runs with score >= MIN_SCORE_THRESHOLD
  lastPlayedAt: number;
  createdAt: number;
}

/**
 * Global aggregated stats
 */
export interface GlobalStats {
  totalPlayers: number;
  totalDeaths: number;
  totalDistanceMeters: number;
  totalRuns: number;
  totalRealRuns: number;
}

/**
 * Leaderboard entry for API responses (best per player)
 */
export interface LeaderboardEntry {
  rank: number;
  pubkey: string;
  discordName: string;
  score: number;
  totalRuns: number;
}

/**
 * Top run entry for API responses (individual runs, can have multiple per player)
 */
export interface TopRunEntry {
  rank: number;
  pubkey: string;
  discordName: string;
  score: number;
  runId: string;
  timestamp: number;
}

/**
 * Fun metrics derived from stats
 */
export interface FunMetrics {
  mostDedicated: { discordName: string; deaths: number } | null;
  marathonRunner: { discordName: string; distanceMeters: number } | null;
}

// Minimum score threshold for "real" runs (excludes instant deaths)
export const MIN_SCORE_THRESHOLD = 12;
