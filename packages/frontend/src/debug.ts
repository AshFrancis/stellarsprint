/**
 * Debug page for testing contract admin functions
 * Uses Freighter API directly for better compatibility
 */

import {
  isConnected,
  requestAccess,
  signTransaction,
  getAddress,
} from '@stellar/freighter-api';

// Contract addresses
const CONTRACT_ID = 'CBQTSZ4BFC5ZOZTD2MYCLCIQSYC6HZH5ABGDEVCD3Z7UDWGMALL2YVKO';
const PANIC_ADMIN = 'GDVJMSZXF4JFNTIDOK4QILBOZ4CDYBXOMF7DVRGGNKBSVND365HAFFIP';
const SOROBAN_RPC_URL = 'https://mainnet.sorobanrpc.com';
const NETWORK_PASSPHRASE = 'Public Global Stellar Network ; September 2015';

// DOM elements
const connectBtn = document.getElementById('connect-btn') as HTMLButtonElement;
const panicBtn = document.getElementById('panic-btn') as HTMLButtonElement;
const refreshStateBtn = document.getElementById('refresh-state-btn') as HTMLButtonElement;
const walletAddressEl = document.getElementById('wallet-address') as HTMLElement;
const prizePoolEl = document.getElementById('prize-pool') as HTMLElement;
const statusEl = document.getElementById('status') as HTMLElement;

// State
let connectedAddress: string | null = null;

function log(message: string, type: 'info' | 'success' | 'error' | 'pending' = 'info') {
  const timestamp = new Date().toLocaleTimeString();
  const prefix = {
    info: '[INFO]',
    success: '[SUCCESS]',
    error: '[ERROR]',
    pending: '[PENDING]',
  }[type];

  statusEl.textContent = `${timestamp} ${prefix} ${message}\n\n${statusEl.textContent}`;
  statusEl.className = type;
  console.log(`${prefix} ${message}`);
}

async function connectWallet() {
  try {
    log('Connecting to Freighter...', 'pending');

    const connected = await isConnected();
    if (!connected) {
      log('Freighter not detected. Please install the Freighter extension.', 'error');
      return;
    }

    const accessResult = await requestAccess();
    if (accessResult.error) {
      log(`Access denied: ${accessResult.error}`, 'error');
      return;
    }

    const addressResult = await getAddress();
    if (addressResult.error) {
      log(`Failed to get address: ${addressResult.error}`, 'error');
      return;
    }

    connectedAddress = addressResult.address;
    walletAddressEl.textContent = connectedAddress;

    if (connectedAddress === PANIC_ADMIN) {
      log(`Connected as PANIC ADMIN: ${connectedAddress}`, 'success');
    } else {
      log(`Connected: ${connectedAddress}\nNote: This is NOT the panic admin address.`, 'info');
    }

    connectBtn.textContent = 'Connected';
    connectBtn.disabled = true;

    // Refresh state after connecting
    await refreshState();
  } catch (err) {
    log(`Connection failed: ${err}`, 'error');
  }
}

async function refreshState() {
  try {
    log('Fetching contract state from backend...', 'pending');

    const response = await fetch('https://api.santasprint.ashfrancis.com/api/leaderboard');
    if (!response.ok) {
      throw new Error(`API error: ${response.status}`);
    }

    const data = await response.json();
    prizePoolEl.textContent = data.prize_pool || 'Unknown';

    log(`Prize pool: ${data.prize_pool}`, 'success');
  } catch (err) {
    log(`Failed to fetch state: ${err}`, 'error');
    prizePoolEl.textContent = 'Error';
  }
}

async function executePanicWithdraw() {
  if (!connectedAddress) {
    log('Please connect wallet first', 'error');
    return;
  }

  if (connectedAddress !== PANIC_ADMIN) {
    log(`Warning: Your address (${connectedAddress}) is not the panic admin.\nThe transaction will likely fail.`, 'error');
    // Continue anyway to let them try
  }

  try {
    log('Building panic_withdraw transaction via RPC...', 'pending');

    // Step 1: Get account sequence number
    const accountResponse = await fetch(`${SOROBAN_RPC_URL}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'getAccount',
        params: { account: connectedAddress },
      }),
    });
    const accountData = await accountResponse.json();

    if (accountData.error) {
      log(`Failed to get account: ${JSON.stringify(accountData.error)}`, 'error');
      return;
    }

    const sequence = accountData.result.sequence;
    log(`Account sequence: ${sequence}`, 'info');

    // Step 2: Build the invoke contract operation manually
    // Using the Stellar SDK for transaction building
    const { Contract, TransactionBuilder, SorobanRpc, Networks } = await import('@stellar/stellar-sdk');

    const server = new SorobanRpc.Server(SOROBAN_RPC_URL);
    const account = await server.getAccount(connectedAddress);
    const contract = new Contract(CONTRACT_ID);

    // Build transaction
    const tx = new TransactionBuilder(account, {
      fee: '10000000', // 1 XLM
      networkPassphrase: NETWORK_PASSPHRASE,
    })
      .addOperation(contract.call('panic_withdraw'))
      .setTimeout(300)
      .build();

    log('Simulating transaction...', 'pending');

    // Simulate
    const simulated = await server.simulateTransaction(tx);

    if (SorobanRpc.Api.isSimulationError(simulated)) {
      log(`Simulation error: ${simulated.error}`, 'error');
      return;
    }

    if (!SorobanRpc.Api.isSimulationSuccess(simulated)) {
      log(`Simulation failed: ${JSON.stringify(simulated)}`, 'error');
      return;
    }

    // Assemble the prepared transaction
    const preparedTx = SorobanRpc.assembleTransaction(tx, simulated).build();
    const xdrString = preparedTx.toXDR();

    log('Transaction prepared. Requesting signature from Freighter...', 'pending');

    // Sign with Freighter directly
    const signResult = await signTransaction(xdrString, {
      networkPassphrase: NETWORK_PASSPHRASE,
    });

    if (signResult.error) {
      log(`Signing failed: ${signResult.error}`, 'error');
      return;
    }

    log('Transaction signed. Submitting to network...', 'pending');

    // Submit the signed transaction
    const signedTx = TransactionBuilder.fromXDR(signResult.signedTxXdr, NETWORK_PASSPHRASE);
    const sendResponse = await server.sendTransaction(signedTx);

    if (sendResponse.status === 'PENDING') {
      log(`Transaction submitted! Hash: ${sendResponse.hash}\nWaiting for confirmation...`, 'pending');

      // Poll for result
      let getResponse = await server.getTransaction(sendResponse.hash);
      let attempts = 0;
      while (getResponse.status === 'NOT_FOUND' && attempts < 30) {
        await new Promise(resolve => setTimeout(resolve, 1000));
        getResponse = await server.getTransaction(sendResponse.hash);
        attempts++;
      }

      if (getResponse.status === 'SUCCESS') {
        log(`Transaction successful!\nHash: ${sendResponse.hash}\n\nFunds have been withdrawn to the panic admin.`, 'success');
        await refreshState();
      } else {
        log(`Transaction failed: ${getResponse.status}\n${JSON.stringify(getResponse)}`, 'error');
      }
    } else if (sendResponse.status === 'ERROR') {
      log(`Transaction submission error: ${JSON.stringify(sendResponse)}`, 'error');
    } else {
      log(`Transaction status: ${sendResponse.status}`, 'info');
    }
  } catch (err) {
    log(`panic_withdraw failed: ${err}`, 'error');
  }
}

// Event listeners
connectBtn.addEventListener('click', connectWallet);
panicBtn.addEventListener('click', executePanicWithdraw);
refreshStateBtn.addEventListener('click', refreshState);

// Initial state fetch
refreshState();
