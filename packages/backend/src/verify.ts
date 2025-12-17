import {
  replayRunWithStats,
  hexToBytes,
  Input,
  Constants,
  RunStats as SimRunStats,
} from '@santa-runner/simulation';
import { RunStats, MIN_SCORE_THRESHOLD } from './types/stats.js';

export interface VerifyResult {
  valid: boolean;
  replayed_score: number;
  total_ticks: number;
  error?: string;
  stats?: RunStats;
  deathReason?: 'fall' | 'obstacle' | null;
}

/**
 * Verify a submitted run by replaying it and extracting stats
 * This is the core anti-cheat mechanism
 */
export function verifyRun(
  seedHex: string,
  inputs: Input[],
  claimedScore: number,
  elapsedMs?: number
): VerifyResult {
  try {
    // Validate inputs
    if (!Array.isArray(inputs)) {
      return { valid: false, replayed_score: 0, total_ticks: 0, error: 'Invalid inputs' };
    }

    // Sanity check on input length (max ~30 minutes of gameplay)
    const maxTicks = Constants.TICK_RATE * 60 * 30;
    if (inputs.length > maxTicks) {
      return { valid: false, replayed_score: 0, total_ticks: 0, error: 'Run too long' };
    }

    // Parse seed
    const seed = hexToBytes(seedHex);
    if (seed.length !== 16) {
      return { valid: false, replayed_score: 0, total_ticks: 0, error: 'Invalid seed' };
    }

    // Validate wall-clock time to detect slowdown cheats (pausing game to plan moves)
    // Now that seed is fetched at game start, timing should be accurate
    if (elapsedMs !== undefined && inputs.length > 0) {
      const expectedMs = (inputs.length / Constants.TICK_RATE) * 1000;
      const ratio = elapsedMs / expectedMs;
      console.log(`  [TIMING] Expected: ${expectedMs.toFixed(0)}ms, Actual: ${elapsedMs}ms, Ratio: ${ratio.toFixed(2)}x`);

      // Reject if suspiciously fast (< 50% of expected, potential speedhack)
      const minAllowedMs = expectedMs * 0.5;
      if (elapsedMs < minAllowedMs) {
        return {
          valid: false,
          replayed_score: 0,
          total_ticks: inputs.length,
          error: `Speedhack detected: ${elapsedMs}ms for ${inputs.length} ticks (expected ~${expectedMs.toFixed(0)}ms)`,
        };
      }

      // Reject if too slow (> 5x expected, potential slowdown cheat)
      // Allow generous margin for tab switching, lag spikes, etc.
      const maxAllowedMs = expectedMs * 5;
      if (elapsedMs > maxAllowedMs) {
        return {
          valid: false,
          replayed_score: 0,
          total_ticks: inputs.length,
          error: `Slowdown detected: ${elapsedMs}ms for ${inputs.length} ticks (expected ~${expectedMs.toFixed(0)}ms)`,
        };
      }
    }

    // Replay the run using the exact same simulation logic (with stats)
    const startTime = performance.now();
    const result = replayRunWithStats(
      { seed, tickRate: Constants.TICK_RATE },
      inputs
    );
    const replayElapsed = performance.now() - startTime;
    console.log(`  [REPLAY] ${inputs.length} inputs -> ${result.totalTicks} ticks in ${replayElapsed.toFixed(1)}ms`);
    console.log(`  [STATS] Jumps: ${result.stats.jumpCount}, Double jumps: ${result.stats.doubleJumpCount}, Dashes: ${result.stats.dashCount}`);

    // Check if replayed score matches claimed score
    if (result.finalScore !== claimedScore) {
      return {
        valid: false,
        replayed_score: result.finalScore,
        total_ticks: result.totalTicks,
        error: `Score mismatch: claimed ${claimedScore}, replayed ${result.finalScore}`,
        stats: convertStats(result.finalScore, result.totalTicks, result.stats, result.deathReason),
        deathReason: result.deathReason,
      };
    }

    return {
      valid: true,
      replayed_score: result.finalScore,
      total_ticks: result.totalTicks,
      stats: convertStats(result.finalScore, result.totalTicks, result.stats, result.deathReason),
      deathReason: result.deathReason,
    };
  } catch (err) {
    return {
      valid: false,
      replayed_score: 0,
      total_ticks: 0,
      error: `Replay error: ${err}`,
    };
  }
}

/**
 * Convert simulation stats to backend stats format
 */
function convertStats(
  score: number,
  totalTicks: number,
  simStats: SimRunStats,
  deathReason: 'fall' | 'obstacle' | null
): RunStats {
  return {
    jumpCount: simStats.jumpCount,
    dashCount: simStats.dashCount,
    doubleJumpCount: simStats.doubleJumpCount,
    distanceMeters: score, // score is approximately distance in meters
    died: deathReason !== null,
    durationTicks: totalTicks,
    isRealRun: score >= MIN_SCORE_THRESHOLD,
  };
}
