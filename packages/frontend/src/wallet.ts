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

// Network configuration - change to MAINNET for production
export const REQUIRED_NETWORK = WalletNetwork.TESTNET;
export const NETWORK_NAME = 'Testnet'; // For display purposes
export const REQUIRED_NETWORK_PASSPHRASE = 'Test SDF Network ; September 2015';

// For mainnet, use:
// export const REQUIRED_NETWORK = WalletNetwork.PUBLIC;
// export const NETWORK_NAME = 'Mainnet';
// export const REQUIRED_NETWORK_PASSPHRASE = 'Public Global Stellar Network ; September 2015';

let kit: StellarWalletsKit | null = null;
let connectedPubkey: string | null = null;
let selectedWalletId: string | null = null;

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
 * Attempt to auto-reconnect to a previously connected wallet
 * Returns the pubkey if successful, null otherwise
 */
export async function tryAutoReconnect(): Promise<string | null> {
  const stored = getStoredWalletInfo();
  if (!stored) {
    return null;
  }

  try {
    // First check if Freighter is available and on correct network
    const connected = await isFreighterConnected();
    if (!connected) {
      console.log('Freighter not connected, cannot auto-reconnect');
      return null;
    }

    // Validate network BEFORE trying to reconnect
    const wrongNetwork = await validateNetwork();
    if (wrongNetwork) {
      console.warn(`Wallet on wrong network: ${wrongNetwork}, expected ${NETWORK_NAME}`);
      // Don't clear stored data, just don't auto-connect
      return null;
    }

    const walletKit = initWallet();

    // Set the previously used wallet
    walletKit.setWallet(stored.walletId);
    selectedWalletId = stored.walletId;

    // Try to get the address - this will fail if wallet is locked or unavailable
    const { address } = await walletKit.getAddress();

    // Verify it's the same account
    if (address !== stored.pubkey) {
      console.warn('Wallet account changed, clearing stored data');
      clearStoredWalletInfo();
      return null;
    }

    connectedPubkey = address;
    console.log(`Auto-reconnected to wallet: ${address.slice(0, 8)}...`);
    return address;
  } catch (err) {
    console.log('Auto-reconnect failed (wallet may be locked):', err);
    // Don't clear stored data - user might unlock wallet later
    return null;
  }
}

/**
 * Connect wallet with modal selection
 * Validates network and stores credentials
 */
export async function connectWallet(): Promise<string> {
  const walletKit = initWallet();

  await walletKit.openModal({
    onWalletSelected: async (option) => {
      walletKit.setWallet(option.id);
      selectedWalletId = option.id;
    },
  });

  const { address } = await walletKit.getAddress();

  // Validate network AFTER getting address (wallet is now connected)
  const wrongNetwork = await validateNetwork();
  if (wrongNetwork) {
    // Disconnect and throw error
    connectedPubkey = null;
    selectedWalletId = null;
    throw new Error(`Wrong network! Please switch to ${NETWORK_NAME} in your wallet settings. You're currently on ${wrongNetwork}.`);
  }

  connectedPubkey = address;

  // Store for auto-reconnect
  if (selectedWalletId) {
    storeWalletInfo(selectedWalletId, address);
  }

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
  clearStoredWalletInfo();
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
