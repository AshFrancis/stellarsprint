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
  getPlayerPersonalBestThisEpoch,
  getPlayerPersonalBestAllTime,
  getAllPlayerStats,
  getGlobalStats,
  getLeaderboard,
  getTopRunsThisEpoch,
  getTopRunsAllTime,
  getFunMetrics,
  setCurrentRoundId,
  getCurrentRoundId,
  resetForNewRound,
  storeReplayIfTopRun,
  getReplay,
  getAvailableReplays,
  decompressInputs,
  loadFromDatabase,
  resetPlayerScore,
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
const activeRunLastActivity = new Map<string, number>(); // runId -> last activity timestamp
const MAX_ACTIVE_RUNS_PER_PLAYER = 3;
const ACTIVE_RUN_TIMEOUT_MS = 20 * 1000; // 20 seconds - runs without keep-alive are auto-cleaned

// IP-based rate limiting for run starts
const ipRateLimit = new Map<string, number>();
const IP_RATE_LIMIT_WINDOW_MS = 2000; // 2 seconds between run starts per IP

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

function getClientIP(req: express.Request): string {
  // Check x-forwarded-for header (for proxies like fly.io)
  const forwarded = req.headers['x-forwarded-for'];
  if (forwarded) {
    const ips = typeof forwarded === 'string' ? forwarded : forwarded[0];
    return ips.split(',')[0].trim();
  }
  return req.ip || req.socket.remoteAddress || 'unknown';
}

function checkIPRateLimit(ip: string): boolean {
  const now = Date.now();
  const lastStart = ipRateLimit.get(ip);

  if (lastStart && now - lastStart < IP_RATE_LIMIT_WINDOW_MS) {
    return false; // Rate limited
  }

  ipRateLimit.set(ip, now);

  // Clean up old entries periodically
  if (ipRateLimit.size > 1000) {
    const cutoff = now - IP_RATE_LIMIT_WINDOW_MS * 10;
    for (const [key, time] of ipRateLimit) {
      if (time < cutoff) ipRateLimit.delete(key);
    }
  }

  return true;
}

function cleanupStaleRuns(pubkey: string): number {
  const now = Date.now();
  const runs = activeRunsPerPlayer.get(pubkey);
  if (!runs) return 0;

  let cleaned = 0;
  for (const runId of runs) {
    const lastActivity = activeRunLastActivity.get(runId);
    if (lastActivity && now - lastActivity > ACTIVE_RUN_TIMEOUT_MS) {
      runs.delete(runId);
      activeRunLastActivity.delete(runId);
      cleaned++;
    }
  }

  if (runs.size === 0) {
    activeRunsPerPlayer.delete(pubkey);
  }

  return cleaned;
}

function trackActiveRun(pubkey: string, runId: string): boolean {
  // First, clean up any stale runs for this player
  const cleaned = cleanupStaleRuns(pubkey);
  if (cleaned > 0) {
    console.log(`[CLEANUP] Removed ${cleaned} stale runs for player ${pubkey.slice(0, 8)}...`);
  }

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
  activeRunLastActivity.set(runId, Date.now());
  return true;
}

function updateRunActivity(runId: string): boolean {
  if (activeRunLastActivity.has(runId)) {
    activeRunLastActivity.set(runId, Date.now());
    return true;
  }
  return false;
}

function isRunActive(runId: string): boolean {
  const lastActivity = activeRunLastActivity.get(runId);
  if (!lastActivity) return false;
  return Date.now() - lastActivity <= ACTIVE_RUN_TIMEOUT_MS;
}

function releaseActiveRun(pubkey: string, runId: string): void {
  const runs = activeRunsPerPlayer.get(pubkey);
  if (runs) {
    runs.delete(runId);
    activeRunLastActivity.delete(runId);
    if (runs.size === 0) {
      activeRunsPerPlayer.delete(pubkey);
    }
  }
}

/**
 * Cancel/release all active runs for a player
 * DEVELOPMENT ONLY - disabled in production to prevent abuse
 */
app.post('/api/run/cancel', (req, res) => {
  // Only allow on localhost (development) - prevent abuse in production
  const isLocalhost = config.port === 3001 || process.env.NODE_ENV === 'development';
  if (!isLocalhost) {
    res.status(403).json({ error: 'Not available in production' });
    return;
  }

  if (!checkGlobalRateLimit()) {
    res.status(503).json({ error: 'Server busy' });
    return;
  }

  const { player_pubkey } = req.body;

  if (!player_pubkey || typeof player_pubkey !== 'string') {
    res.status(400).json({ error: 'player_pubkey required' });
    return;
  }

  const runs = activeRunsPerPlayer.get(player_pubkey);
  const count = runs ? runs.size : 0;

  if (runs) {
    for (const runId of runs) {
      activeRunLastActivity.delete(runId);
    }
    activeRunsPerPlayer.delete(player_pubkey);
  }

  console.log(`[CANCEL] Released ${count} active runs for player ${player_pubkey.slice(0, 8)}...`);
  res.json({ released: count });
});

/**
 * Keep-alive endpoint for active runs
 * Frontend should call this every 10 seconds during gameplay
 */
app.post('/api/run/keepalive', (req, res) => {
  if (!checkGlobalRateLimit()) {
    res.status(503).json({ error: 'Server busy' });
    return;
  }

  const { run_id } = req.body;

  if (!run_id || typeof run_id !== 'string') {
    res.status(400).json({ error: 'run_id required' });
    return;
  }

  if (updateRunActivity(run_id)) {
    res.json({ active: true });
  } else {
    res.status(410).json({ error: 'Run expired or not found', active: false });
  }
});

/**
 * Start a new run
 * Rate limited by IP to prevent abuse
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
  if (player_pubkey.length !== 56 || !player_pubkey.startsWith('G')) {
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

  // IP-based rate limit check
  const clientIP = getClientIP(req);
  if (!checkIPRateLimit(clientIP)) {
    res.status(429).json({ error: 'Too many requests. Please wait before starting another run.' });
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

  // Check if claimed score beats the player's best this epoch
  // Skip verification and submission if it doesn't (they can't improve their standing)
  const currentEpochBest = getPlayerPersonalBestThisEpoch(player_pubkey);
  const currentAllTimeBest = getPlayerPersonalBestAllTime(player_pubkey);
  if (claimed_score <= currentEpochBest) {
    console.log(`[SKIP] Run ${run_id}: claimed score ${claimed_score} <= epoch best ${currentEpochBest}`);
    markRunSubmitted(run_id, claimed_score);
    res.json({
      success: true,
      verified_score: claimed_score,
      skipped: true,
      reason: 'Score does not beat epoch best',
      epoch_best: currentEpochBest,
      all_time_best: currentAllTimeBest,
    });
    return;
  }

  // Calculate elapsed time server-side (unfakeable by client)
  const serverElapsedMs = submitTime - storedRun.created_at;

  console.log(`[VERIFY] Run ${run_id}: claimed score ${claimed_score} > epoch best ${currentEpochBest}, ${inputs.length} ticks, server elapsed ${serverElapsedMs}ms`);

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

  // Update player stats and check for personal bests (epoch and all-time)
  let isNewEpochBest = false;
  let isNewAllTimeBest = false;
  let previousEpochBest = 0;
  let previousAllTimeBest = 0;
  if (result.stats) {
    const statsResult = updatePlayerStats(
      player_pubkey,
      storedRun.discord_name,
      result.replayed_score,
      result.stats,
      run_id
    );
    isNewEpochBest = statsResult.isNewEpochBest;
    isNewAllTimeBest = statsResult.isNewAllTimeBest;
    previousEpochBest = statsResult.previousEpochBest;
    previousAllTimeBest = statsResult.previousAllTimeBest;
  }

  // Update legacy leaderboard
  const isNewLeader = updateLeader(player_pubkey, result.replayed_score);

  // Store replay if this run qualifies for top 10
  storeReplayIfTopRun(
    run_id,
    storedRun.seed,
    inputs,
    result.replayed_score,
    player_pubkey,
    storedRun.discord_name
  );

  console.log(
    `[ACCEPT] Run ${run_id}: verified score ${result.replayed_score}` +
      `${isNewLeader ? ' (NEW LEADER!)' : ''}` +
      `${isNewEpochBest ? ` (NEW EPOCH BEST! was ${previousEpochBest})` : ''}` +
      `${isNewAllTimeBest ? ` (NEW ALL-TIME BEST! was ${previousAllTimeBest})` : ''}`
  );

  // Submit to Soroban contract if enabled and is new epoch best
  // We submit on epoch best (not all-time) because each epoch has its own prize
  let chainSubmitted = false;
  let chainTxHash: string | undefined;
  let epochTransitioned = false;
  let newRoundId: number | undefined;

  if (isNewEpochBest) {
    const chainResult = await handleChainSubmission(player_pubkey, result.replayed_score, isNewEpochBest);
    chainSubmitted = chainResult.submitted;
    chainTxHash = chainResult.txHash;
    epochTransitioned = chainResult.epochTransitioned || false;
    newRoundId = chainResult.newRoundId;

    if (chainSubmitted) {
      console.log(`[CHAIN] Score submitted on-chain: ${chainTxHash}${epochTransitioned ? ` (epoch transitioned to ${newRoundId})` : ''}`);
    }

    // If epoch transitioned, reset local stats and update round ID
    if (epochTransitioned && newRoundId) {
      console.log(`[EPOCH] New epoch ${newRoundId} started, resetting local stats`);
      setCurrentRoundId(newRoundId);
      resetForNewRound();
    }
  }

  res.json({
    success: true,
    verified_score: result.replayed_score,
    is_new_leader: isNewLeader,
    is_new_epoch_best: isNewEpochBest,
    is_new_all_time_best: isNewAllTimeBest,
    previous_epoch_best: previousEpochBest,
    previous_all_time_best: previousAllTimeBest,
    stats: result.stats,
    chain_submitted: chainSubmitted,
    chain_tx_hash: chainTxHash,
    epoch_transitioned: epochTransitioned,
    new_round_id: newRoundId,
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

  // Get real prize pool and epoch info from contract if enabled
  const prizePool = await getPrizePoolBalance();
  const relayer = getRelayer();
  let epochEndTime = config.competitionEnd;
  let roundId = getCurrentRoundId();

  if (relayer) {
    const state = await relayer.getState();
    if (state) {
      epochEndTime = new Date(state.endTime * 1000).toISOString();
      roundId = state.roundId;
    }
  }

  res.json({
    entries,
    prize_pool: prizePool,
    competition_end: epochEndTime,
    round_id: roundId,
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

  // Return default stats for new players instead of 404
  if (!stats) {
    res.json({
      pubkey,
      discordName: '',
      personalBestAllTime: 0,
      personalBestThisEpoch: 0,
      totalDeaths: 0,
      totalDistanceMeters: 0,
      totalJumps: 0,
      totalDashes: 0,
      totalDoubleJumps: 0,
      runCount: 0,
      realRunCount: 0,
      lastPlayedAt: null,
      createdAt: null,
    });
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
 * Get top runs this epoch (can have multiple per player)
 */
app.get('/api/top-runs/epoch', (_req, res) => {
  if (!checkGlobalRateLimit()) {
    res.status(503).json({ error: 'Server busy. Please try again.' });
    return;
  }

  const limit = Math.min(parseInt(_req.query.limit as string) || 10, 100);
  const entries = getTopRunsThisEpoch(limit);
  res.json({
    entries,
    round_id: getCurrentRoundId(),
  });
});

/**
 * Get top runs all time (can have multiple per player)
 */
app.get('/api/top-runs/all-time', (_req, res) => {
  if (!checkGlobalRateLimit()) {
    res.status(503).json({ error: 'Server busy. Please try again.' });
    return;
  }

  const limit = Math.min(parseInt(_req.query.limit as string) || 10, 100);
  const entries = getTopRunsAllTime(limit);
  res.json({ entries });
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
 * Get available replays (top runs with replay data)
 */
app.get('/api/replays', (_req, res) => {
  if (!checkGlobalRateLimit()) {
    res.status(503).json({ error: 'Server busy. Please try again.' });
    return;
  }

  const available = getAvailableReplays();
  res.json(available);
});

/**
 * Get replay data for a specific run
 */
app.get('/api/replay/:runId', (req, res) => {
  if (!checkGlobalRateLimit()) {
    res.status(503).json({ error: 'Server busy. Please try again.' });
    return;
  }

  const { runId } = req.params;
  const replay = getReplay(runId);

  if (!replay) {
    res.status(404).json({ error: 'Replay not found' });
    return;
  }

  // Decompress inputs for the client
  // Calculate input count from compressed data (each byte = 2 inputs)
  const compressedBytes = Buffer.from(replay.inputs, 'base64');
  const inputCount = compressedBytes.length * 2;
  const inputs = decompressInputs(replay.inputs, inputCount);

  res.json({
    runId: replay.runId,
    seed: replay.seed,
    inputs,
    score: replay.score,
    pubkey: replay.pubkey,
    discordName: replay.discordName,
    timestamp: replay.timestamp,
    epochId: replay.epochId,
  });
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

/**
 * Admin endpoint to reset a player's score
 */
app.post('/api/admin/reset-score', (req, res) => {
  const { pubkey, admin_secret, new_score } = req.body;

  // Verify admin secret
  if (admin_secret !== config.soroban.adminSecret) {
    res.status(403).json({ error: 'Unauthorized' });
    return;
  }

  if (!pubkey) {
    res.status(400).json({ error: 'pubkey required' });
    return;
  }

  const stats = getPlayerStats(pubkey);
  if (!stats) {
    res.status(404).json({ error: 'Player not found' });
    return;
  }

  const score = new_score ?? 0;

  // Reset the player's score
  const success = resetPlayerScore(pubkey, score);
  if (!success) {
    res.status(500).json({ error: 'Failed to reset score' });
    return;
  }

  console.log(`[ADMIN] Reset score for ${pubkey} (${stats.discordName}) to ${score}`);

  res.json({
    success: true,
    pubkey,
    discordName: stats.discordName,
    new_score: score,
  });
});

app.listen(PORT, async () => {
  console.log(`Santa's Stellar Sprint backend running on port ${PORT}`);

  // Load persisted data from SQLite
  loadFromDatabase();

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
