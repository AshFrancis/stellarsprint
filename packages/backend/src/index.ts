import express from 'express';
import cors from 'cors';
import crypto from 'crypto';
import path from 'path';
import { fileURLToPath } from 'url';
import { bytesToHex, Input } from '@santa-runner/simulation';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
import {
  storeRun,
  getRun,
  markRunSubmitted,
  updateLeader,
  getLeader,
  updatePlayerStats,
  getPlayerStats,
  getPlayerPersonalBest,
  getAllPlayerStats,
  getGlobalStats,
  getLeaderboard,
  getFunMetrics,
  setCurrentRoundId,
  getCurrentRoundId,
  resetForNewRound,
} from './store.js';
import { verifyRun } from './verify.js';
import { config } from './config.js';
import { handleChainSubmission, getRelayer, getPrizePoolBalance } from './relayer.js';

const app = express();
const PORT = config.port;

app.use(cors());
app.use(express.json({ limit: '10mb' })); // Large limit for input arrays

// Serve static frontend files in production
const frontendPath = path.join(__dirname, '../../frontend/dist');
app.use(express.static(frontendPath));

// Rate limiting for run starts (per player)
const runStartRateLimit = new Map<string, number>();
const RATE_LIMIT_WINDOW_MS = 2000; // 2 seconds between run starts per player

// Rate limiting for submissions (per player)
const submitRateLimit = new Map<string, number>();
const SUBMIT_RATE_LIMIT_MS = 1000; // 1 second between submissions per player

// Global rate limiting (all requests)
let globalRequestCount = 0;
let globalWindowStart = Date.now();
const GLOBAL_RATE_LIMIT = 100; // Max 100 requests per second globally
const GLOBAL_WINDOW_MS = 1000;

// Track active runs per player (prevent hoarding run IDs)
const activeRunsPerPlayer = new Map<string, Set<string>>();
const MAX_ACTIVE_RUNS_PER_PLAYER = 3;

// Input size limits
const MAX_INPUT_LENGTH = 50000; // Max ~14 minutes of gameplay at 60 ticks/sec

function checkGlobalRateLimit(): boolean {
  const now = Date.now();
  if (now - globalWindowStart > GLOBAL_WINDOW_MS) {
    globalRequestCount = 0;
    globalWindowStart = now;
  }
  globalRequestCount++;
  return globalRequestCount <= GLOBAL_RATE_LIMIT;
}

function checkRateLimit(pubkey: string): boolean {
  const now = Date.now();
  const lastStart = runStartRateLimit.get(pubkey);

  if (lastStart && now - lastStart < RATE_LIMIT_WINDOW_MS) {
    return false; // Rate limited
  }

  runStartRateLimit.set(pubkey, now);

  // Clean up old entries periodically (every 100 requests)
  if (runStartRateLimit.size > 1000) {
    const cutoff = now - RATE_LIMIT_WINDOW_MS * 10;
    for (const [key, time] of runStartRateLimit) {
      if (time < cutoff) runStartRateLimit.delete(key);
    }
  }

  return true;
}

function checkSubmitRateLimit(pubkey: string): boolean {
  const now = Date.now();
  const lastSubmit = submitRateLimit.get(pubkey);

  if (lastSubmit && now - lastSubmit < SUBMIT_RATE_LIMIT_MS) {
    return false;
  }

  submitRateLimit.set(pubkey, now);

  // Clean up old entries
  if (submitRateLimit.size > 1000) {
    const cutoff = now - SUBMIT_RATE_LIMIT_MS * 10;
    for (const [key, time] of submitRateLimit) {
      if (time < cutoff) submitRateLimit.delete(key);
    }
  }

  return true;
}

function trackActiveRun(pubkey: string, runId: string): boolean {
  let runs = activeRunsPerPlayer.get(pubkey);
  if (!runs) {
    runs = new Set();
    activeRunsPerPlayer.set(pubkey, runs);
  }

  // Check if player has too many active runs
  if (runs.size >= MAX_ACTIVE_RUNS_PER_PLAYER) {
    return false;
  }

  runs.add(runId);
  return true;
}

function releaseActiveRun(pubkey: string, runId: string): void {
  const runs = activeRunsPerPlayer.get(pubkey);
  if (runs) {
    runs.delete(runId);
    if (runs.size === 0) {
      activeRunsPerPlayer.delete(pubkey);
    }
  }
}

/**
 * Start a new run
 * Returns run_id and seed
 */
app.post('/api/run/start', (req, res) => {
  // Global rate limit check first
  if (!checkGlobalRateLimit()) {
    res.status(503).json({ error: 'Server busy. Please try again.' });
    return;
  }

  const { player_pubkey, discord_name } = req.body;

  if (!player_pubkey || typeof player_pubkey !== 'string') {
    res.status(400).json({ error: 'player_pubkey required' });
    return;
  }

  // Validate pubkey format (basic Stellar pubkey check)
  if (player_pubkey.length < 10 || player_pubkey.length > 60) {
    res.status(400).json({ error: 'Invalid player_pubkey format' });
    return;
  }

  if (!discord_name || typeof discord_name !== 'string') {
    res.status(400).json({ error: 'discord_name required' });
    return;
  }

  // Validate discord name length
  if (discord_name.length < 2 || discord_name.length > 50) {
    res.status(400).json({ error: 'Discord name must be 2-50 characters' });
    return;
  }

  // Per-player rate limit check
  if (!checkRateLimit(player_pubkey)) {
    res.status(429).json({ error: 'Too many requests. Please wait before starting another run.' });
    return;
  }

  // Generate run ID and seed
  const run_id = crypto.randomUUID();

  // Check active runs limit
  if (!trackActiveRun(player_pubkey, run_id)) {
    res.status(429).json({ error: 'Too many active runs. Please finish or submit existing runs first.' });
    return;
  }

  const seedBytes = crypto.randomBytes(16);
  const seed = bytesToHex(seedBytes);

  // Store run
  storeRun({
    run_id,
    player_pubkey,
    discord_name,
    seed,
    created_at: Date.now(),
    submitted: false,
  });

  console.log(`[START] Run ${run_id} for player ${player_pubkey.slice(0, 8)}... (${discord_name})`);

  res.json({ run_id, seed });
});

/**
 * Submit a completed run for verification
 */
app.post('/api/run/submit', async (req, res) => {
  const submitTime = Date.now(); // Capture submit time immediately

  // Global rate limit check
  if (!checkGlobalRateLimit()) {
    res.status(503).json({ error: 'Server busy. Please try again.' });
    return;
  }

  const { run_id, player_pubkey, inputs, claimed_score } = req.body as {
    run_id: string;
    player_pubkey: string;
    inputs: Input[];
    claimed_score: number;
  };

  // Validate request
  if (!run_id || !player_pubkey || !inputs || typeof claimed_score !== 'number') {
    res.status(400).json({ error: 'Missing required fields' });
    return;
  }

  // Validate inputs array
  if (!Array.isArray(inputs)) {
    res.status(400).json({ error: 'Invalid inputs format' });
    return;
  }

  // Check input size limit (prevent memory exhaustion)
  if (inputs.length > MAX_INPUT_LENGTH) {
    res.status(400).json({ error: `Input too large (max ${MAX_INPUT_LENGTH} ticks)` });
    return;
  }

  // Per-player submit rate limit
  if (!checkSubmitRateLimit(player_pubkey)) {
    res.status(429).json({ error: 'Too many submissions. Please wait.' });
    return;
  }

  // Get stored run
  const storedRun = getRun(run_id);
  if (!storedRun) {
    res.status(404).json({ error: 'Run not found' });
    return;
  }

  // Check run belongs to player
  if (storedRun.player_pubkey !== player_pubkey) {
    res.status(403).json({ error: 'Run belongs to different player' });
    return;
  }

  // Check not already submitted
  if (storedRun.submitted) {
    res.status(400).json({ error: 'Run already submitted' });
    return;
  }

  // Release active run slot (run is being submitted)
  releaseActiveRun(player_pubkey, run_id);

  // Check if claimed score beats the player's personal best
  // Skip verification and submission if it doesn't
  const currentPersonalBest = getPlayerPersonalBest(player_pubkey);
  if (claimed_score <= currentPersonalBest) {
    console.log(`[SKIP] Run ${run_id}: claimed score ${claimed_score} <= personal best ${currentPersonalBest}`);
    markRunSubmitted(run_id, claimed_score);
    res.json({
      success: true,
      verified_score: claimed_score,
      skipped: true,
      reason: 'Score does not beat personal best',
      personal_best: currentPersonalBest,
    });
    return;
  }

  // Calculate elapsed time server-side (unfakeable by client)
  const serverElapsedMs = submitTime - storedRun.created_at;

  console.log(`[VERIFY] Run ${run_id}: claimed score ${claimed_score} > PB ${currentPersonalBest}, ${inputs.length} ticks, server elapsed ${serverElapsedMs}ms`);

  // Verify by replay (includes timing validation using server-side elapsed time)
  const result = verifyRun(storedRun.seed, inputs, claimed_score, serverElapsedMs);

  if (!result.valid) {
    console.log(`[REJECT] Run ${run_id}: ${result.error}`);
    res.json({
      success: false,
      error: result.error,
    });
    return;
  }

  // Mark as submitted with stats
  markRunSubmitted(run_id, result.replayed_score, result.stats);

  // Update player stats and check for personal best
  let isNewPersonalBest = false;
  let previousBest = 0;
  if (result.stats) {
    const statsResult = updatePlayerStats(
      player_pubkey,
      storedRun.discord_name,
      result.replayed_score,
      result.stats
    );
    isNewPersonalBest = statsResult.isNewPersonalBest;
    previousBest = statsResult.previousBest;
  }

  // Update legacy leaderboard
  const isNewLeader = updateLeader(player_pubkey, result.replayed_score);

  console.log(
    `[ACCEPT] Run ${run_id}: verified score ${result.replayed_score}` +
      `${isNewLeader ? ' (NEW LEADER!)' : ''}` +
      `${isNewPersonalBest ? ` (NEW PB! was ${previousBest})` : ''}`
  );

  // Submit to Soroban contract if enabled and is new personal best
  let chainSubmitted = false;
  let chainTxHash: string | undefined;
  let payoutTriggered = false;

  if (isNewPersonalBest) {
    const chainResult = await handleChainSubmission(player_pubkey, result.replayed_score, isNewPersonalBest);
    chainSubmitted = chainResult.submitted;
    chainTxHash = chainResult.txHash;
    payoutTriggered = chainResult.payoutTriggered || false;

    if (chainSubmitted) {
      console.log(`[CHAIN] Score submitted on-chain: ${chainTxHash}${payoutTriggered ? ' (payout triggered)' : ''}`);
    }
  }

  res.json({
    success: true,
    verified_score: result.replayed_score,
    is_new_leader: isNewLeader,
    is_new_personal_best: isNewPersonalBest,
    previous_best: previousBest,
    stats: result.stats,
    chain_submitted: chainSubmitted,
    chain_tx_hash: chainTxHash,
    payout_triggered: payoutTriggered,
  });
});

/**
 * Get enhanced leaderboard with top 10 players
 */
app.get('/api/leaderboard', async (req, res) => {
  if (!checkGlobalRateLimit()) {
    res.status(503).json({ error: 'Server busy. Please try again.' });
    return;
  }

  const limit = Math.min(parseInt(req.query.limit as string) || 10, 100);
  const entries = getLeaderboard(limit);

  // Get real prize pool from contract if enabled
  const prizePool = await getPrizePoolBalance();

  res.json({
    entries,
    prize_pool: prizePool,
    competition_end: config.competitionEnd,
  });
});

/**
 * Get global stats
 */
app.get('/api/stats/global', (_req, res) => {
  if (!checkGlobalRateLimit()) {
    res.status(503).json({ error: 'Server busy. Please try again.' });
    return;
  }

  const stats = getGlobalStats();
  const funMetrics = getFunMetrics();

  res.json({
    ...stats,
    funMetrics,
  });
});

/**
 * Get player stats by pubkey
 */
app.get('/api/stats/player/:pubkey', (req, res) => {
  if (!checkGlobalRateLimit()) {
    res.status(503).json({ error: 'Server busy. Please try again.' });
    return;
  }

  const { pubkey } = req.params;
  const stats = getPlayerStats(pubkey);

  if (!stats) {
    res.status(404).json({ error: 'Player not found' });
    return;
  }

  res.json(stats);
});

/**
 * Get all players' stats
 */
app.get('/api/stats/players', (_req, res) => {
  const allStats = getAllPlayerStats();
  res.json(allStats);
});

/**
 * Get all rounds info
 */
app.get('/api/rounds', async (_req, res) => {
  if (!checkGlobalRateLimit()) {
    res.status(503).json({ error: 'Server busy. Please try again.' });
    return;
  }

  const relayer = getRelayer();
  if (!relayer) {
    // If relayer not enabled, return just current round
    res.json({
      rounds: [{ id: 1, status: 'active' }],
      currentRound: 1,
    });
    return;
  }

  try {
    const state = await relayer.getState();
    if (!state) {
      res.json({
        rounds: [{ id: 1, status: 'active' }],
        currentRound: 1,
      });
      return;
    }

    // Build list of rounds
    const rounds = [];
    for (let i = 1; i <= state.roundId; i++) {
      if (i === state.roundId) {
        // Current round
        rounds.push({
          id: i,
          endTime: new Date(state.endTime * 1000).toISOString(),
          status: state.finalized ? 'ended' : 'active',
        });
      } else {
        // Historical round - fetch config
        const roundConfig = await relayer.getRoundConfig(i);
        rounds.push({
          id: i,
          endTime: roundConfig ? new Date(roundConfig.endTime * 1000).toISOString() : null,
          status: 'completed',
        });
      }
    }

    res.json({
      rounds,
      currentRound: state.roundId,
    });
  } catch (err) {
    console.error('[API] Error fetching rounds:', err);
    res.status(500).json({ error: 'Failed to fetch rounds' });
  }
});

/**
 * Get leaderboard for a specific round
 */
app.get('/api/rounds/:roundId/leaderboard', async (req, res) => {
  if (!checkGlobalRateLimit()) {
    res.status(503).json({ error: 'Server busy. Please try again.' });
    return;
  }

  const roundId = parseInt(req.params.roundId);
  if (isNaN(roundId) || roundId < 1) {
    res.status(400).json({ error: 'Invalid round ID' });
    return;
  }

  const relayer = getRelayer();
  const currentRound = getCurrentRoundId();

  // If asking for current round, return live leaderboard
  if (roundId === currentRound) {
    const limit = Math.min(parseInt(req.query.limit as string) || 10, 100);
    const entries = getLeaderboard(limit);
    res.json({ entries, roundId });
    return;
  }

  // For historical rounds, fetch from chain
  if (!relayer) {
    res.status(404).json({ error: 'Historical data not available (chain disabled)' });
    return;
  }

  try {
    const history = await relayer.getRoundHistory(roundId);
    if (!history) {
      res.status(404).json({ error: 'Round not found' });
      return;
    }

    // Convert to LeaderboardEntry format
    const entries = history.map((entry, i) => ({
      rank: i + 1,
      pubkey: entry.player,
      discordName: '', // Historical data doesn't have discord names
      score: entry.score,
      totalRuns: 0,
    }));

    res.json({ entries, roundId });
  } catch (err) {
    console.error('[API] Error fetching round history:', err);
    res.status(500).json({ error: 'Failed to fetch round history' });
  }
});

/**
 * Health check
 */
app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok' });
});

// SPA fallback - serve index.html for all non-API routes
app.get('*', (_req, res) => {
  res.sendFile(path.join(frontendPath, 'index.html'));
});

/**
 * Sync round ID from contract on startup and periodically
 * Resets in-memory stats if round has changed
 */
async function syncRoundFromContract(): Promise<void> {
  const relayer = getRelayer();
  if (!relayer) return;

  try {
    const state = await relayer.getState();
    if (!state) return;

    const currentRound = getCurrentRoundId();
    if (state.roundId !== currentRound) {
      console.log(`[SYNC] Round changed from ${currentRound} to ${state.roundId}`);
      setCurrentRoundId(state.roundId);

      // If round increased, reset stats
      if (state.roundId > currentRound) {
        resetForNewRound();
      }
    }
  } catch (err) {
    console.error('[SYNC] Failed to sync round:', err);
  }
}

app.listen(PORT, async () => {
  console.log(`Santa's Stellar Sprint backend running on port ${PORT}`);
  console.log(`Competition ends: ${config.competitionEnd}`);
  console.log(`Prize pool: ${config.prizePool}`);
  console.log(`Chain submission: ${config.soroban.enabled ? 'ENABLED' : 'DISABLED'}`);
  if (config.soroban.enabled) {
    console.log(`Contract ID: ${config.soroban.contractId}`);

    // Sync round on startup
    await syncRoundFromContract();
    console.log(`Current round: ${getCurrentRoundId()}`);

    // Periodically check for round changes (every 5 minutes)
    setInterval(syncRoundFromContract, 5 * 60 * 1000);
  }
});
