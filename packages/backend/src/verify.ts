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

    // Validate wall-clock time against slowdown cheats
    // Expected time = ticks / tick_rate * 1000 (in ms)
    // Allow some tolerance for frame drops, tab switching, etc.
    if (elapsedMs !== undefined && inputs.length > 0) {
      const expectedMs = (inputs.length / Constants.TICK_RATE) * 1000;
      // Allow up to 3x slower than expected (generous for lag, tab switching)
      // But reject anything slower (likely slowdown cheat)
      const maxAllowedMs = expectedMs * 3;
      // Also reject if suspiciously fast (< 50% of expected, potential speedhack or replay attack)
      const minAllowedMs = expectedMs * 0.5;

      console.log(`  [TIMING] Expected: ${expectedMs.toFixed(0)}ms, Actual: ${elapsedMs}ms, Ratio: ${(elapsedMs / expectedMs).toFixed(2)}x`);

      if (elapsedMs > maxAllowedMs) {
        return {
          valid: false,
          replayed_score: 0,
          total_ticks: inputs.length,
          error: `Slowdown detected: ${elapsedMs}ms for ${inputs.length} ticks (expected ~${expectedMs.toFixed(0)}ms)`,
        };
      }

      if (elapsedMs < minAllowedMs) {
        return {
          valid: false,
          replayed_score: 0,
          total_ticks: inputs.length,
          error: `Speedhack detected: ${elapsedMs}ms for ${inputs.length} ticks (expected ~${expectedMs.toFixed(0)}ms)`,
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
