import Phaser from 'phaser';
import { GameScene } from './scenes/GameScene';
import {
  connectWallet,
  getConnectedPubkey,
  isWalletConnected,
  tryAutoReconnect,
  getStoredDiscordName,
  storeDiscordName,
  NETWORK_NAME,
} from './wallet';
import { initUI } from './ui';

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
const walletStatus = document.getElementById('wallet-status') as HTMLDivElement;

// Update wallet button UI to show connected state
function showWalletConnected(pubkey: string): void {
  walletBtn.textContent = `${pubkey.slice(0, 6)}...${pubkey.slice(-4)}`;
  walletBtn.classList.add('connected');
  walletStatus.textContent = `Connected (${NETWORK_NAME})`;
  walletStatus.style.color = '#4a4';
}

// Attempt auto-reconnect on page load
async function attemptAutoReconnect(): Promise<void> {
  try {
    const pubkey = await tryAutoReconnect();

    if (pubkey) {
      // Successfully reconnected
      showWalletConnected(pubkey);

      // Restore Discord name if available
      const storedDiscord = getStoredDiscordName();
      if (storedDiscord) {
        playerDiscordName = storedDiscord;
      }
    }
  } catch (err) {
    console.log('Auto-reconnect error:', err);
  }
}

// Handle wallet connection
walletBtn.addEventListener('click', async () => {
  if (isWalletConnected()) {
    // Already connected - could show address or disconnect option
    return;
  }

  walletBtn.disabled = true;
  walletBtn.textContent = 'Connecting...';
  walletStatus.textContent = '';

  try {
    const pubkey = await connectWallet();
    showWalletConnected(pubkey);

    // Prompt for Discord name if not set
    if (!playerDiscordName) {
      const storedDiscord = getStoredDiscordName();
      if (storedDiscord) {
        playerDiscordName = storedDiscord;
      } else {
        // Could show a modal/prompt for Discord name
        const name = prompt('Enter your Discord username (optional):');
        if (name && name.trim().length >= 2) {
          playerDiscordName = name.trim();
          storeDiscordName(playerDiscordName);
        }
      }
    }
  } catch (err) {
    console.error('Wallet connection failed:', err);
    walletBtn.textContent = 'Connect Wallet';
    walletBtn.disabled = false;

    // Show error message
    const errorMsg = err instanceof Error ? err.message : 'Connection failed';
    walletStatus.textContent = errorMsg;
    walletStatus.style.color = '#a44';
  }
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
    backgroundColor: '#1a1a2e',
    scene: [GameScene],
    pixelArt: true,
    roundPixels: true,
  };

  game = new Phaser.Game(config);
  (window as unknown as { game: Phaser.Game }).game = game;
}

// Start the game on page load
startGame();
