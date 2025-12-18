import Phaser from 'phaser';
import { GameScene } from './scenes/GameScene';
import {
  connectWallet,
  getConnectedPubkey,
  isWalletConnected,
  isAutoReconnectInProgress,
  tryAutoReconnect,
  getStoredDiscordName,
  storeDiscordName,
  disconnectWallet,
  NETWORK_NAME,
} from './wallet';
import { initUI, setReplayCallback } from './ui';
import type { ReplayData } from './api';

// Store player info globally
let playerDiscordName = '';

export function getDiscordName(): string {
  return playerDiscordName;
}

// Game instance
let game: Phaser.Game | null = null;

// UI elements
const gameUI = document.getElementById('game-ui') as HTMLDivElement;
const walletBtn = document.getElementById('wallet-btn') as HTMLButtonElement;
const testnetPill = document.getElementById('testnet-pill') as HTMLSpanElement;
const logoutBtn = document.getElementById('logout-btn') as HTMLButtonElement;

// Discord modal elements
const discordModal = document.getElementById('discord-modal') as HTMLDivElement;
const discordModalInput = document.getElementById('discord-modal-input') as HTMLInputElement;
const discordSkipBtn = document.getElementById('discord-skip') as HTMLButtonElement;
const discordSaveBtn = document.getElementById('discord-save') as HTMLButtonElement;

// Format truncated address (4 chars...4 chars)
function formatAddress(pubkey: string): string {
  return `${pubkey.slice(0, 4)}...${pubkey.slice(-4)}`;
}

// Update wallet button UI to show connected state
function showWalletConnected(pubkey: string): void {
  // Show Discord name + address if set, otherwise just address
  const addr = formatAddress(pubkey);
  if (playerDiscordName) {
    walletBtn.textContent = `${playerDiscordName} (${addr})`;
  } else {
    walletBtn.textContent = addr;
  }
  walletBtn.classList.add('connected');
  testnetPill.style.display = 'inline-flex';
  logoutBtn.style.display = 'block';
}

// Update wallet button to show Discord name
function updateWalletButtonWithName(): void {
  const pubkey = getConnectedPubkey();
  if (pubkey) {
    const addr = formatAddress(pubkey);
    if (playerDiscordName) {
      walletBtn.textContent = `${playerDiscordName} (${addr})`;
    } else {
      walletBtn.textContent = addr;
    }
  }
}

// Show Discord modal
function showDiscordModal(): void {
  discordModalInput.value = playerDiscordName || '';
  discordModal.classList.remove('hidden');
  discordModalInput.focus();
}

// Hide Discord modal
function hideDiscordModal(): void {
  discordModal.classList.add('hidden');
}

// Handle Discord modal save
function handleDiscordSave(): void {
  const name = discordModalInput.value.trim();
  if (name.length >= 2) {
    playerDiscordName = name;
    storeDiscordName(name);
    updateWalletButtonWithName();
  }
  hideDiscordModal();
}

// Handle Discord modal skip
function handleDiscordSkip(): void {
  hideDiscordModal();
}

// Set up Discord modal event listeners
discordSaveBtn.addEventListener('click', handleDiscordSave);
discordSkipBtn.addEventListener('click', handleDiscordSkip);

// Allow Enter key to save, and stop propagation to prevent game from capturing WASD
discordModalInput.addEventListener('keydown', (e) => {
  // Stop propagation so Phaser doesn't capture WASD keys
  e.stopPropagation();
  if (e.key === 'Enter') {
    handleDiscordSave();
  } else if (e.key === 'Escape') {
    handleDiscordSkip();
  }
});

// Close modal when clicking outside
discordModal.addEventListener('click', (e) => {
  if (e.target === discordModal) {
    handleDiscordSkip();
  }
});

// Update wallet button UI to show disconnected state
function showWalletDisconnected(): void {
  walletBtn.textContent = 'Connect Wallet';
  walletBtn.classList.remove('connected');
  walletBtn.disabled = false;
  testnetPill.style.display = 'none';
  logoutBtn.style.display = 'none';
}

// Attempt auto-reconnect on page load
async function attemptAutoReconnect(): Promise<void> {
  console.log('[Main] attemptAutoReconnect called');
  try {
    const pubkey = await tryAutoReconnect();
    console.log('[Main] tryAutoReconnect returned:', pubkey);

    if (pubkey) {
      // Successfully reconnected
      console.log('[Main] Auto-reconnect successful, updating UI');

      // Restore Discord name if available (do this before showWalletConnected so it shows the name)
      const storedDiscord = getStoredDiscordName();
      if (storedDiscord) {
        playerDiscordName = storedDiscord;
      }

      showWalletConnected(pubkey);
    } else {
      console.log('[Main] Auto-reconnect returned null, no wallet connected');
    }
  } catch (err) {
    console.log('[Main] Auto-reconnect error:', err);
  }
}

// Handle wallet connection
walletBtn.addEventListener('click', async () => {
  console.log('[Main] Wallet button clicked');
  console.log('[Main] isWalletConnected:', isWalletConnected());
  console.log('[Main] isAutoReconnectInProgress:', isAutoReconnectInProgress());

  // If already connected, open Discord modal to edit name
  if (isWalletConnected()) {
    console.log('[Main] Already connected, opening Discord modal for edit');
    showDiscordModal();
    return;
  }

  // Don't start connection if auto-reconnect is in progress
  if (isAutoReconnectInProgress()) {
    console.log('[Main] Skipping - auto-reconnect in progress');
    return;
  }

  console.log('[Main] Opening wallet modal...');
  walletBtn.disabled = true;
  walletBtn.textContent = 'Connecting...';

  try {
    const pubkey = await connectWallet();
    showWalletConnected(pubkey);

    // Show Discord modal if no name set
    if (!playerDiscordName) {
      const storedDiscord = getStoredDiscordName();
      if (storedDiscord) {
        playerDiscordName = storedDiscord;
        updateWalletButtonWithName();
      } else {
        // Show Discord modal for first-time setup
        showDiscordModal();
      }
    }
  } catch (err) {
    console.error('Wallet connection failed:', err);
    walletBtn.textContent = 'Connect Wallet';
    walletBtn.disabled = false;

    // Check if it's a wrong network error and show Santa message
    const errorMessage = err instanceof Error ? err.message : String(err);
    if (errorMessage.includes('Wrong network') && game) {
      const scene = game.scene.getScene('GameScene') as GameScene;
      if (scene) {
        scene.showMessage('Make sure your\nwallet is set\nto Mainnet!');
      }
    }
  }
});

// Handle logout button click
logoutBtn.addEventListener('click', () => {
  disconnectWallet();
  showWalletDisconnected();
  playerDiscordName = '';
});

// Initialize UI (leaderboard and stats modals)
initUI();

// Attempt auto-reconnect on load
attemptAutoReconnect();

// Create and start the game immediately
function startGame(): void {
  const config: Phaser.Types.Core.GameConfig = {
    type: Phaser.AUTO,
    scale: {
      mode: Phaser.Scale.RESIZE,
      parent: 'game-container',
      width: '100%',
      height: '100%',
    },
    backgroundColor: '#0d0d18',
    scene: [GameScene],
    pixelArt: true,
    roundPixels: true,
  };

  game = new Phaser.Game(config);
  (window as unknown as { game: Phaser.Game }).game = game;

  // Set up replay callback to bridge UI -> GameScene
  setReplayCallback((replayData: ReplayData) => {
    if (game) {
      const scene = game.scene.getScene('GameScene') as GameScene;
      if (scene) {
        scene.startReplay(replayData);
      }
    }
  });
}

// Start the game on page load
startGame();
