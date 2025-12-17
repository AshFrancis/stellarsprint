import type { Input } from '@santa-runner/simulation';

export interface StartRunResponse {
  run_id: string;
  seed: string; // hex encoded
}

export interface RunStats {
  jumpCount: number;
  dashCount: number;
  doubleJumpCount: number;
  distanceMeters: number;
  died: boolean;
  durationTicks: number;
  isRealRun: boolean;
}

export interface SubmitRunResponse {
  success: boolean;
  verified_score?: number;
  error?: string;
  tx_hash?: string;
  is_new_leader?: boolean;
  is_new_personal_best?: boolean;
  previous_best?: number;
  stats?: RunStats;
  chain_submitted?: boolean;
  skipped?: boolean;
}

export interface LeaderboardEntry {
  rank: number;
  pubkey: string;
  discordName: string;
  score: number;
  totalRuns: number;
}

export interface LeaderboardResponse {
  entries: LeaderboardEntry[];
  prize_pool: string;
  competition_end: string; // ISO 8601 timestamp
}

export interface FunMetrics {
  mostDedicated: { discordName: string; deaths: number } | null;
  marathonRunner: { discordName: string; distanceMeters: number } | null;
}

export interface GlobalStatsResponse {
  totalPlayers: number;
  totalDeaths: number;
  totalDistanceMeters: number;
  totalRuns: number;
  totalRealRuns: number;
  funMetrics: FunMetrics;
}

export interface PlayerStatsResponse {
  pubkey: string;
  discordName: string;
  personalBestAllTime: number;
  personalBestThisEpoch: number;
  totalDeaths: number;
  totalDistanceMeters: number;
  totalJumps: number;
  totalDashes: number;
  totalDoubleJumps: number;
  runCount: number;
  realRunCount: number;
  lastPlayedAt: number;
  createdAt: number;
}

const API_BASE = '/api';

export async function startRun(playerPubkey: string, discordName: string): Promise<StartRunResponse> {
  const res = await fetch(`${API_BASE}/run/start`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ player_pubkey: playerPubkey, discord_name: discordName }),
  });

  if (!res.ok) {
    throw new Error(`Failed to start run: ${res.status}`);
  }

  return res.json();
}

export async function submitRun(
  runId: string,
  playerPubkey: string,
  inputs: Input[],
  claimedScore: number
): Promise<SubmitRunResponse> {
  const res = await fetch(`${API_BASE}/run/submit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      run_id: runId,
      player_pubkey: playerPubkey,
      inputs,
      claimed_score: claimedScore,
    }),
  });

  if (!res.ok) {
    throw new Error(`Failed to submit run: ${res.status}`);
  }

  return res.json();
}

export async function getLeaderboardFull(): Promise<LeaderboardResponse> {
  const res = await fetch(`${API_BASE}/leaderboard`);
  if (!res.ok) throw new Error(`Failed to get leaderboard: ${res.status}`);
  return res.json();
}

export async function getGlobalStats(): Promise<GlobalStatsResponse> {
  const res = await fetch(`${API_BASE}/stats/global`);
  if (!res.ok) throw new Error(`Failed to get global stats: ${res.status}`);
  return res.json();
}

export async function getPlayerStats(pubkey: string): Promise<PlayerStatsResponse | null> {
  const res = await fetch(`${API_BASE}/stats/player/${encodeURIComponent(pubkey)}`);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Failed to get player stats: ${res.status}`);
  return res.json();
}

export async function getAllPlayerStats(): Promise<PlayerStatsResponse[]> {
  const res = await fetch(`${API_BASE}/stats/players`);
  if (!res.ok) throw new Error(`Failed to get all player stats: ${res.status}`);
  return res.json();
}

// Legacy function for backwards compatibility
export async function getLeaderboard(): Promise<{ leader: string; score: number } | null> {
  const res = await fetch(`${API_BASE}/leaderboard`);
  if (!res.ok) return null;
  const data: LeaderboardResponse = await res.json();
  if (data.entries.length === 0) return null;
  return { leader: data.entries[0].pubkey, score: data.entries[0].score };
}

// Round-related types and functions
export interface RoundInfo {
  id: number;
  endTime: string | null;
  status: 'active' | 'ended' | 'completed';
}

export interface RoundsResponse {
  rounds: RoundInfo[];
  currentRound: number;
}

export interface RoundLeaderboardResponse {
  entries: LeaderboardEntry[];
  roundId: number;
}

export async function getRounds(): Promise<RoundsResponse> {
  const res = await fetch(`${API_BASE}/rounds`);
  if (!res.ok) throw new Error(`Failed to get rounds: ${res.status}`);
  return res.json();
}

export async function getRoundLeaderboard(roundId: number): Promise<RoundLeaderboardResponse> {
  const res = await fetch(`${API_BASE}/rounds/${roundId}/leaderboard`);
  if (!res.ok) throw new Error(`Failed to get round leaderboard: ${res.status}`);
  return res.json();
}

// Replay-related types and functions
export interface ReplayInfo {
  runId: string;
  score: number;
  pubkey: string;
  discordName: string;
  timestamp: number;
}

export interface AvailableReplaysResponse {
  allTime: ReplayInfo[];
  thisEpoch: ReplayInfo[];
}

export interface ReplayData {
  runId: string;
  seed: string;
  inputs: Input[];
  score: number;
  pubkey: string;
  discordName: string;
  timestamp: number;
  epochId: number;
}

export async function getAvailableReplays(): Promise<AvailableReplaysResponse> {
  const res = await fetch(`${API_BASE}/replays`);
  if (!res.ok) throw new Error(`Failed to get replays: ${res.status}`);
  return res.json();
}

export async function getReplay(runId: string): Promise<ReplayData> {
  const res = await fetch(`${API_BASE}/replay/${encodeURIComponent(runId)}`);
  if (!res.ok) throw new Error(`Failed to get replay: ${res.status}`);
  return res.json();
}
