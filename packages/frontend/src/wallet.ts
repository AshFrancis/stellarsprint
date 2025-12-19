import {
  StellarWalletsKit,
  WalletNetwork,
  allowAllModules,
  FREIGHTER_ID,
} from '@creit.tech/stellar-wallets-kit';
import {
  isConnected as isFreighterConnected,
  getNetwork as getFreighterNetwork,
} from '@stellar/freighter-api';

// Storage keys
const STORAGE_KEYS = {
  WALLET_ID: 'santarunner_wallet_id',
  PUBKEY: 'santarunner_pubkey',
  DISCORD_NAME: 'santarunner_discord_name',
} as const;

// Network configuration - MAINNET for production
export const REQUIRED_NETWORK = WalletNetwork.PUBLIC;
export const NETWORK_NAME = 'Mainnet';
export const REQUIRED_NETWORK_PASSPHRASE = 'Public Global Stellar Network ; September 2015';

let kit: StellarWalletsKit | null = null;
let connectedPubkey: string | null = null;
let selectedWalletId: string | null = null;
let autoReconnectInProgress = false;
let userExplicitlyLoggedOut = false;

// Wallet connection listeners
type WalletConnectionCallback = (pubkey: string | null) => void;
const walletConnectionListeners: WalletConnectionCallback[] = [];

export function onWalletConnectionChange(callback: WalletConnectionCallback): () => void {
  walletConnectionListeners.push(callback);
  // Return unsubscribe function
  return () => {
    const index = walletConnectionListeners.indexOf(callback);
    if (index >= 0) walletConnectionListeners.splice(index, 1);
  };
}

function notifyWalletConnectionListeners(pubkey: string | null): void {
  walletConnectionListeners.forEach(cb => cb(pubkey));
}

export function initWallet(): StellarWalletsKit {
  if (!kit) {
    kit = new StellarWalletsKit({
      network: REQUIRED_NETWORK,
      selectedWalletId: FREIGHTER_ID,
      modules: allowAllModules(),
    });
  }
  return kit;
}

/**
 * Get stored Discord name from localStorage
 */
export function getStoredDiscordName(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEYS.DISCORD_NAME);
  } catch {
    return null;
  }
}

/**
 * Store Discord name in localStorage
 */
export function storeDiscordName(name: string): void {
  try {
    localStorage.setItem(STORAGE_KEYS.DISCORD_NAME, name);
  } catch {
    console.warn('Failed to store Discord name');
  }
}

/**
 * Get stored wallet info from localStorage
 */
function getStoredWalletInfo(): { walletId: string; pubkey: string } | null {
  try {
    const walletId = localStorage.getItem(STORAGE_KEYS.WALLET_ID);
    const pubkey = localStorage.getItem(STORAGE_KEYS.PUBKEY);
    if (walletId && pubkey) {
      return { walletId, pubkey };
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Store wallet info in localStorage
 */
function storeWalletInfo(walletId: string, pubkey: string): void {
  try {
    localStorage.setItem(STORAGE_KEYS.WALLET_ID, walletId);
    localStorage.setItem(STORAGE_KEYS.PUBKEY, pubkey);
  } catch {
    console.warn('Failed to store wallet info');
  }
}

/**
 * Clear stored wallet info
 */
function clearStoredWalletInfo(): void {
  try {
    localStorage.removeItem(STORAGE_KEYS.WALLET_ID);
    localStorage.removeItem(STORAGE_KEYS.PUBKEY);
  } catch {
    console.warn('Failed to clear wallet info');
  }
}

/**
 * Validate that the wallet is connected to the correct network
 * Returns an error message if wrong network, null if correct
 */
export async function validateNetwork(): Promise<string | null> {
  try {
    // Check if Freighter is connected
    const connected = await isFreighterConnected();
    if (!connected) {
      console.log('Freighter not connected, skipping network validation');
      return null;
    }

    // Get current network from Freighter
    const networkResult = await getFreighterNetwork();
    console.log('Freighter network result:', networkResult);

    // The result has a networkPassphrase property
    const currentNetwork = networkResult.networkPassphrase || networkResult;

    // Check if it matches our required network
    if (currentNetwork !== REQUIRED_NETWORK_PASSPHRASE) {
      // Determine what network they're on for a friendly message
      let networkName = 'Unknown';
      if (currentNetwork === 'Public Global Stellar Network ; September 2015') {
        networkName = 'Mainnet';
      } else if (currentNetwork === 'Test SDF Network ; September 2015') {
        networkName = 'Testnet';
      } else if (typeof currentNetwork === 'string' && currentNetwork.includes('Futurenet')) {
        networkName = 'Futurenet';
      }

      console.warn(`Wrong network: ${networkName} (${currentNetwork}), expected ${NETWORK_NAME}`);
      return networkName;
    }

    return null; // Network is correct
  } catch (err) {
    console.warn('Could not validate network:', err);
    // If we can't validate, we should warn the user rather than silently continue
    return null;
  }
}

/**
 * Check if auto-reconnect is currently in progress
 */
export function isAutoReconnectInProgress(): boolean {
  return autoReconnectInProgress;
}

/**
 * Attempt to auto-reconnect to a previously connected wallet
 * Returns the pubkey if successful, null otherwise
 */
export async function tryAutoReconnect(): Promise<string | null> {
  const stored = getStoredWalletInfo();
  console.log('[Wallet] tryAutoReconnect - stored info:', stored);

  if (!stored) {
    console.log('[Wallet] No stored wallet info, skipping auto-reconnect');
    return null;
  }

  autoReconnectInProgress = true;
  console.log('[Wallet] Starting auto-reconnect...');

  try {
    const walletKit = initWallet();

    // Set the previously used wallet
    walletKit.setWallet(stored.walletId);
    selectedWalletId = stored.walletId;
    console.log('[Wallet] Set wallet to:', stored.walletId);

    // Try to get the address - this will fail if wallet is locked or unavailable
    const { address } = await walletKit.getAddress();
    console.log('[Wallet] Got address:', address);

    // Verify it's the same account
    if (address !== stored.pubkey) {
      console.warn('[Wallet] Wallet account changed, clearing stored data');
      clearStoredWalletInfo();
      return null;
    }

    // Validate network AFTER getting address
    const wrongNetwork = await validateNetwork();
    if (wrongNetwork) {
      console.warn(`[Wallet] Wallet on wrong network: ${wrongNetwork}, expected ${NETWORK_NAME}`);
      return null;
    }

    connectedPubkey = address;
    console.log(`[Wallet] Auto-reconnected to wallet: ${address.slice(0, 8)}...`);
    notifyWalletConnectionListeners(address);
    return address;
  } catch (err) {
    console.log('[Wallet] Auto-reconnect failed (wallet may be locked):', err);
    // Don't clear stored data - user might unlock wallet later
    return null;
  } finally {
    autoReconnectInProgress = false;
    console.log('[Wallet] Auto-reconnect finished, in progress:', autoReconnectInProgress);
  }
}

/**
 * Connect wallet with modal selection
 * Validates network and stores credentials
 */
export async function connectWallet(): Promise<string> {
  console.log('[Wallet] connectWallet called, userExplicitlyLoggedOut:', userExplicitlyLoggedOut);
  const walletKit = initWallet();

  // If user explicitly logged out, always show modal so they can pick a different wallet
  // Otherwise, try to connect directly without modal if Freighter is available
  if (!userExplicitlyLoggedOut) {
    try {
      const freighterConnected = await isFreighterConnected();
      console.log('[Wallet] Freighter already connected:', freighterConnected);

      if (freighterConnected) {
        // Freighter is already authorized, connect directly without modal
        walletKit.setWallet(FREIGHTER_ID);
        selectedWalletId = FREIGHTER_ID;

        const { address } = await walletKit.getAddress();
        console.log('[Wallet] Got address directly from Freighter:', address);

        // Validate network
        const wrongNetwork = await validateNetwork();
        if (wrongNetwork) {
          connectedPubkey = null;
          selectedWalletId = null;
          throw new Error(`Wrong network! Please switch to ${NETWORK_NAME} in your wallet settings. You're currently on ${wrongNetwork}.`);
        }

        connectedPubkey = address;
        notifyWalletConnectionListeners(address);
        console.log('[Wallet] Storing wallet info:', selectedWalletId, address);
        storeWalletInfo(selectedWalletId, address);

        return address;
      }
    } catch (err) {
      console.log('[Wallet] Direct Freighter connect failed, falling back to modal:', err);
    }
  } else {
    console.log('[Wallet] User logged out, showing modal for wallet selection');
  }

  // Reset the flag - after showing modal once, we don't need to force it again
  userExplicitlyLoggedOut = false;

  // Fall back to modal for wallet selection
  await walletKit.openModal({
    onWalletSelected: async (option) => {
      console.log('[Wallet] Wallet selected:', option.id);
      walletKit.setWallet(option.id);
      selectedWalletId = option.id;
    },
    onClosed: () => {
      console.log('[Wallet] Modal closed');
    },
  });

  const { address } = await walletKit.getAddress();
  console.log('[Wallet] Got address from modal:', address);

  // If onWalletSelected wasn't called (auto-connect), default to Freighter
  if (!selectedWalletId) {
    console.log('[Wallet] No wallet selected via callback, defaulting to FREIGHTER_ID');
    selectedWalletId = FREIGHTER_ID;
  }

  // Validate network AFTER getting address (wallet is now connected)
  const wrongNetwork = await validateNetwork();
  if (wrongNetwork) {
    // Disconnect and throw error
    connectedPubkey = null;
    selectedWalletId = null;
    throw new Error(`Wrong network! Please switch to ${NETWORK_NAME} in your wallet settings. You're currently on ${wrongNetwork}.`);
  }

  connectedPubkey = address;
  notifyWalletConnectionListeners(address);

  // Store for auto-reconnect
  console.log('[Wallet] Storing wallet info:', selectedWalletId, address);
  storeWalletInfo(selectedWalletId, address);

  return address;
}

/**
 * Reconnect to a specific wallet without showing modal
 * Used for auto-reconnect when we know the wallet ID
 */
export async function reconnectWallet(walletId: string): Promise<string> {
  const walletKit = initWallet();

  walletKit.setWallet(walletId);
  selectedWalletId = walletId;

  const { address } = await walletKit.getAddress();

  // Validate network
  const wrongNetwork = await validateNetwork();
  if (wrongNetwork) {
    connectedPubkey = null;
    selectedWalletId = null;
    throw new Error(`Wrong network! Please switch to ${NETWORK_NAME} in your wallet settings. You're currently on ${wrongNetwork}.`);
  }

  connectedPubkey = address;
  notifyWalletConnectionListeners(address);
  storeWalletInfo(walletId, address);

  return address;
}

export function getConnectedPubkey(): string | null {
  return connectedPubkey;
}

export function isWalletConnected(): boolean {
  return connectedPubkey !== null;
}

export function disconnectWallet(): void {
  connectedPubkey = null;
  selectedWalletId = null;
  userExplicitlyLoggedOut = true;
  clearStoredWalletInfo();
  notifyWalletConnectionListeners(null);
}

/**
 * Clear all stored data (wallet + discord name)
 */
export function clearAllStoredData(): void {
  clearStoredWalletInfo();
  try {
    localStorage.removeItem(STORAGE_KEYS.DISCORD_NAME);
  } catch {
    // Ignore
  }
}

