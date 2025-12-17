import {
  getLeaderboardFull,
  getGlobalStats,
  getPlayerStats,
  getAllPlayerStats,
  getRounds,
  getRoundLeaderboard,
  getAvailableReplays,
  getReplay,
  type RoundInfo,
  type LeaderboardEntry,
  type ReplayInfo,
  type ReplayData,
} from './api';
import { getConnectedPubkey } from './wallet';

// Callback for starting replays (set by main.ts)
let onStartReplay: ((replayData: ReplayData) => void) | null = null;

export function setReplayCallback(callback: (replayData: ReplayData) => void): void {
  onStartReplay = callback;
}

// Modal elements
let leaderboardModal: HTMLElement | null = null;
let statsModal: HTMLElement | null = null;
let countdownInterval: number | null = null;

// Round state
let currentRoundId = 1;
let allRounds: RoundInfo[] = [];
let selectedRoundId = 1;

export function initUI(): void {
  leaderboardModal = document.getElementById('leaderboard-modal');
  statsModal = document.getElementById('stats-modal');

  // Button event listeners - main game UI buttons
  document.getElementById('leaderboard-btn')?.addEventListener('click', showLeaderboard);
  document.getElementById('stats-btn')?.addEventListener('click', showStats);
  document.getElementById('leaderboard-close')?.addEventListener('click', hideLeaderboard);
  document.getElementById('stats-close')?.addEventListener('click', hideStats);

  // Also hook up the overlay buttons (if they exist for backward compatibility)
  document.getElementById('leaderboard-btn-overlay')?.addEventListener('click', showLeaderboard);
  document.getElementById('stats-btn-overlay')?.addEventListener('click', showStats);

  // Close on background click
  leaderboardModal?.addEventListener('click', (e) => {
    if (e.target === leaderboardModal) hideLeaderboard();
  });
  statsModal?.addEventListener('click', (e) => {
    if (e.target === statsModal) hideStats();
  });

  // Close on Escape key
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      hideLeaderboard();
      hideStats();
    }
  });
}

export async function showLeaderboard(): Promise<void> {
  if (!leaderboardModal) return;
  leaderboardModal.classList.remove('hidden');

  try {
    // Fetch rounds info
    const roundsData = await getRounds();
    allRounds = roundsData.rounds;
    currentRoundId = roundsData.currentRound;
    selectedRoundId = currentRoundId;

    // Render round selector
    renderRoundSelector();

    // Fetch and display current round data
    const data = await getLeaderboardFull();

    // Update prize pool
    const prizePoolEl = document.getElementById('prize-pool');
    if (prizePoolEl) prizePoolEl.textContent = data.prize_pool;

    // Start countdown timer
    startCountdown(data.competition_end);

    // Render entries
    renderLeaderboardEntries(data.entries);

    // Fetch and display top runs with replays
    await loadTopRuns();
  } catch (err) {
    console.error('Failed to load leaderboard:', err);
    const entriesContainer = document.getElementById('leaderboard-entries');
    if (entriesContainer) {
      entriesContainer.innerHTML = '<div class="leaderboard-entry">Failed to load leaderboard</div>';
    }
  }
}

function renderRoundSelector(): void {
  const selectorContainer = document.getElementById('round-selector-container');
  if (!selectorContainer) return;

  // Only show if there's more than one round
  if (allRounds.length <= 1) {
    selectorContainer.style.display = 'none';
    return;
  }

  selectorContainer.style.display = 'block';
  selectorContainer.innerHTML = `
    <select id="round-selector">
      ${allRounds
        .map(
          (r) =>
            `<option value="${r.id}" ${r.id === selectedRoundId ? 'selected' : ''}>
              Round ${r.id}${r.id === currentRoundId ? ' (Current)' : ''}
            </option>`
        )
        .join('')}
    </select>
  `;

  // Add change listener
  const selector = document.getElementById('round-selector') as HTMLSelectElement;
  selector?.addEventListener('change', async (e) => {
    const newRoundId = parseInt((e.target as HTMLSelectElement).value);
    if (newRoundId !== selectedRoundId) {
      selectedRoundId = newRoundId;
      await loadRoundLeaderboard(newRoundId);
    }
  });
}

async function loadRoundLeaderboard(roundId: number): Promise<void> {
  const entriesContainer = document.getElementById('leaderboard-entries');
  if (!entriesContainer) return;

  entriesContainer.innerHTML = '<div class="leaderboard-entry">Loading...</div>';

  try {
    if (roundId === currentRoundId) {
      // Current round - use the full leaderboard endpoint
      const data = await getLeaderboardFull();
      renderLeaderboardEntries(data.entries);
    } else {
      // Historical round
      const data = await getRoundLeaderboard(roundId);
      renderLeaderboardEntries(data.entries);
    }
  } catch (err) {
    console.error('Failed to load round leaderboard:', err);
    entriesContainer.innerHTML = '<div class="leaderboard-entry">Failed to load leaderboard</div>';
  }
}

function renderLeaderboardEntries(entries: LeaderboardEntry[]): void {
  const entriesContainer = document.getElementById('leaderboard-entries');
  if (!entriesContainer) return;
  entriesContainer.innerHTML = '';

  if (entries.length === 0) {
    entriesContainer.innerHTML = '<div class="leaderboard-entry">No scores yet. Be the first!</div>';
    return;
  }

  const currentPubkey = getConnectedPubkey();

  entries.forEach((entry, index) => {
    const rank = index + 1;
    const isLeader = rank === 1;
    const isCurrentPlayer = entry.pubkey === currentPubkey;

    // Format display name with truncated address
    const truncatedAddr = `${entry.pubkey.slice(0, 4)}...${entry.pubkey.slice(-4)}`;
    const displayName = entry.discordName
      ? `${entry.discordName} (${truncatedAddr})`
      : truncatedAddr;

    const entryEl = document.createElement('div');
    entryEl.className = `leaderboard-entry${isLeader ? ' leader' : ''}`;
    if (isCurrentPlayer) entryEl.style.background = 'rgba(74, 170, 74, 0.2)';

    entryEl.innerHTML = `
      <span class="rank-col">
        <span class="rank-badge${rank <= 3 ? ` rank-${rank}` : ''}">${rank}</span>
      </span>
      <span class="name-col">${escapeHtml(displayName)}${isCurrentPlayer ? ' (you)' : ''}</span>
      <span class="score-col">${entry.score.toLocaleString()}</span>
    `;

    entriesContainer.appendChild(entryEl);
  });
}

async function loadTopRuns(): Promise<void> {
  const topRunsSection = document.getElementById('top-runs-section');
  const topRunsEntries = document.getElementById('top-runs-entries');
  if (!topRunsEntries || !topRunsSection) return;

  try {
    const replays = await getAvailableReplays();
    const allRuns = [...replays.thisEpoch];

    // Remove duplicates (same run might be in both lists)
    const seenRunIds = new Set<string>();
    const uniqueRuns = allRuns.filter(run => {
      if (seenRunIds.has(run.runId)) return false;
      seenRunIds.add(run.runId);
      return true;
    });

    // Sort by score descending
    uniqueRuns.sort((a, b) => b.score - a.score);

    if (uniqueRuns.length === 0) {
      topRunsSection.style.display = 'none';
      return;
    }

    topRunsSection.style.display = 'block';
    topRunsEntries.innerHTML = '';

    uniqueRuns.slice(0, 10).forEach((run, index) => {
      const rank = index + 1;
      const truncatedAddr = `${run.pubkey.slice(0, 4)}...${run.pubkey.slice(-4)}`;
      const displayName = run.discordName
        ? `${run.discordName} (${truncatedAddr})`
        : truncatedAddr;

      const entryEl = document.createElement('div');
      entryEl.className = `leaderboard-entry${rank === 1 ? ' leader' : ''}`;

      entryEl.innerHTML = `
        <span class="rank-col">
          <span class="rank-badge${rank <= 3 ? ` rank-${rank}` : ''}">${rank}</span>
        </span>
        <span class="name-col">${escapeHtml(displayName)}</span>
        <span class="score-col">${run.score.toLocaleString()}</span>
        <span class="watch-btn-col">
          <button class="watch-btn" data-run-id="${run.runId}">Watch</button>
        </span>
      `;

      // Add click handler for watch button
      const watchBtn = entryEl.querySelector('.watch-btn') as HTMLButtonElement;
      watchBtn?.addEventListener('click', () => handleWatchReplay(run.runId, watchBtn));

      topRunsEntries.appendChild(entryEl);
    });
  } catch (err) {
    console.error('Failed to load top runs:', err);
    topRunsSection.style.display = 'none';
  }
}

async function handleWatchReplay(runId: string, button: HTMLButtonElement): Promise<void> {
  if (!onStartReplay) {
    console.error('Replay callback not set');
    return;
  }

  // Disable button and show loading
  button.disabled = true;
  button.textContent = '...';

  try {
    const replayData = await getReplay(runId);

    // Hide the leaderboard modal
    hideLeaderboard();

    // Start the replay
    onStartReplay(replayData);
  } catch (err) {
    console.error('Failed to load replay:', err);
    button.disabled = false;
    button.textContent = 'Watch';
  }
}

export function hideLeaderboard(): void {
  if (leaderboardModal) leaderboardModal.classList.add('hidden');
  if (countdownInterval) {
    clearInterval(countdownInterval);
    countdownInterval = null;
  }
}

export async function showStats(): Promise<void> {
  if (!statsModal) return;
  statsModal.classList.remove('hidden');

  try {
    const globalStats = await getGlobalStats();

    // Update global stats
    const totalPlayersEl = document.getElementById('stat-total-players');
    const totalDistanceEl = document.getElementById('stat-total-distance');
    const totalDeathsEl = document.getElementById('stat-total-deaths');

    if (totalPlayersEl) totalPlayersEl.textContent = globalStats.totalPlayers.toLocaleString();
    if (totalDistanceEl) totalDistanceEl.textContent = formatDistance(globalStats.totalDistanceMeters);
    if (totalDeathsEl) totalDeathsEl.textContent = globalStats.totalDeaths.toLocaleString();

    // Update fun metrics
    const mostDedicatedEl = document.getElementById('stat-most-dedicated');
    const marathonRunnerEl = document.getElementById('stat-marathon-runner');

    if (mostDedicatedEl) {
      mostDedicatedEl.textContent = globalStats.funMetrics.mostDedicated
        ? `${globalStats.funMetrics.mostDedicated.discordName} (${globalStats.funMetrics.mostDedicated.deaths} deaths)`
        : 'No data yet';
    }

    if (marathonRunnerEl) {
      marathonRunnerEl.textContent = globalStats.funMetrics.marathonRunner
        ? `${globalStats.funMetrics.marathonRunner.discordName} (${formatDistance(globalStats.funMetrics.marathonRunner.distanceMeters)})`
        : 'No data yet';
    }

    // Load player stats if logged in
    const pubkey = getConnectedPubkey();
    const playerSection = document.getElementById('player-stats-section');

    if (pubkey && playerSection) {
      const playerStats = await getPlayerStats(pubkey);
      if (playerStats) {
        playerSection.style.display = 'block';
        const pbEl = document.getElementById('stat-personal-best');
        const runsEl = document.getElementById('stat-your-runs');
        const distEl = document.getElementById('stat-your-distance');
        const jumpsEl = document.getElementById('stat-your-jumps');
        const dashesEl = document.getElementById('stat-your-dashes');
        const deathsEl = document.getElementById('stat-your-deaths');

        if (pbEl) pbEl.textContent = playerStats.personalBestThisEpoch.toLocaleString();
        if (runsEl) runsEl.textContent = playerStats.runCount.toLocaleString();
        if (distEl) distEl.textContent = formatDistance(playerStats.totalDistanceMeters);
        if (jumpsEl) jumpsEl.textContent = playerStats.totalJumps.toLocaleString();
        if (dashesEl) dashesEl.textContent = playerStats.totalDashes.toLocaleString();
        if (deathsEl) deathsEl.textContent = playerStats.totalDeaths.toLocaleString();
      } else {
        playerSection.style.display = 'none';
      }
    } else if (playerSection) {
      playerSection.style.display = 'none';
    }

    // Load all players table
    await loadAllPlayersTable(pubkey);
  } catch (err) {
    console.error('Failed to load stats:', err);
  }
}

async function loadAllPlayersTable(currentPubkey: string | null): Promise<void> {
  const tbody = document.getElementById('all-players-tbody');
  if (!tbody) return;

  try {
    const allPlayers = await getAllPlayerStats();

    if (allPlayers.length === 0) {
      tbody.innerHTML = '<tr><td colspan="7">No players yet</td></tr>';
      return;
    }

    tbody.innerHTML = allPlayers
      .map((player) => {
        const isCurrentPlayer = player.pubkey === currentPubkey;
        const truncatedAddr = `${player.pubkey.slice(0, 4)}...${player.pubkey.slice(-4)}`;
        const displayName = player.discordName
          ? `${escapeHtml(player.discordName)} (${truncatedAddr})`
          : truncatedAddr;

        return `
          <tr class="${isCurrentPlayer ? 'current-player' : ''}">
            <td class="player-name" title="${player.pubkey}">${displayName}</td>
            <td class="num-col best-col">${player.personalBestThisEpoch.toLocaleString()}</td>
            <td class="num-col">${player.runCount.toLocaleString()}</td>
            <td class="num-col">${formatDistance(player.totalDistanceMeters)}</td>
            <td class="num-col">${player.totalJumps.toLocaleString()}</td>
            <td class="num-col">${player.totalDashes.toLocaleString()}</td>
            <td class="num-col">${player.totalDeaths.toLocaleString()}</td>
          </tr>
        `;
      })
      .join('');
  } catch (err) {
    console.error('Failed to load all players:', err);
    tbody.innerHTML = '<tr><td colspan="7">Failed to load players</td></tr>';
  }
}

export function hideStats(): void {
  if (statsModal) statsModal.classList.add('hidden');
}

// Countdown timer for competition end
function startCountdown(endTime: string): void {
  const endDate = new Date(endTime).getTime();
  const timerEl = document.getElementById('countdown-timer');
  if (!timerEl) return;

  function updateCountdown(): void {
    if (!timerEl) return;
    const now = Date.now();
    const diff = endDate - now;

    if (diff <= 0) {
      timerEl.textContent = 'Competition ended!';
      timerEl.style.color = '#a44';
      if (countdownInterval) clearInterval(countdownInterval);
      return;
    }

    const days = Math.floor(diff / (1000 * 60 * 60 * 24));
    const hours = Math.floor((diff % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60));
    const minutes = Math.floor((diff % (1000 * 60 * 60)) / (1000 * 60));
    const seconds = Math.floor((diff % (1000 * 60)) / 1000);

    if (days > 0) {
      timerEl.textContent = `${days}d ${hours}h ${minutes}m`;
    } else if (hours > 0) {
      timerEl.textContent = `${hours}h ${minutes}m ${seconds}s`;
    } else {
      timerEl.textContent = `${minutes}m ${seconds}s`;
    }
  }

  updateCountdown();
  countdownInterval = window.setInterval(updateCountdown, 1000);
}

// Helper functions
function formatDistance(meters: number): string {
  if (meters >= 1000000) {
    return `${(meters / 1000000).toFixed(1)}M m`;
  }
  if (meters >= 1000) {
    return `${(meters / 1000).toFixed(1)}K m`;
  }
  return `${meters.toLocaleString()} m`;
}

function escapeHtml(text: string): string {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}
