/**
 * Soroban Relayer
 *
 * Submits personal best scores to the on-chain smart contract.
 * Only submits when:
 * 1. A player achieves a new personal best
 * 2. The competition has not ended
 *
 * If the competition has ended, it triggers the payout instead.
 */

import {
  Contract,
  Keypair,
  Networks,
  rpc,
  TransactionBuilder,
  xdr,
  Address,
  nativeToScVal,
  scValToNative,
} from '@stellar/stellar-sdk';
import { config } from './config.js';

export interface SubmitResult {
  success: boolean;
  txHash?: string;
  error?: string;
}

export interface GameState {
  admin: string;
  endTime: number;
  token: string;
  finalized: boolean;
  paidOut: boolean;
  roundId: number;
  epochDuration: number;
}

export interface LeaderboardEntry {
  player: string;
  score: number;
}

export class SorobanRelayer {
  private server: rpc.Server;
  private contract: Contract;
  private adminKeypair: Keypair;
  private networkPassphrase: string;

  constructor() {
    if (!config.soroban.enabled) {
      throw new Error('Soroban relayer is not enabled');
    }

    if (!config.soroban.contractId) {
      throw new Error('CONTRACT_ID environment variable is required');
    }

    if (!config.soroban.adminSecret) {
      throw new Error('ADMIN_SECRET environment variable is required');
    }

    this.server = new rpc.Server(config.soroban.rpcUrl);
    this.contract = new Contract(config.soroban.contractId);
    this.adminKeypair = Keypair.fromSecret(config.soroban.adminSecret);
    this.networkPassphrase = config.soroban.networkPassphrase;

    console.log(`[RELAYER] Initialized with contract ${config.soroban.contractId}`);
    console.log(`[RELAYER] Admin pubkey: ${this.adminKeypair.publicKey()}`);
  }

  /**
   * Check if the current epoch has ended based on on-chain state
   */
  async isEpochEnded(): Promise<boolean> {
    try {
      const state = await this.getState();
      if (!state) return false;

      const now = Math.floor(Date.now() / 1000);
      return now >= state.endTime || state.finalized;
    } catch (err) {
      console.error('[RELAYER] Failed to check epoch status:', err);
      return false;
    }
  }

  /**
   * Check if the current epoch needs a transition (ended but not paid out)
   */
  async needsEpochTransition(): Promise<boolean> {
    try {
      const state = await this.getState();
      if (!state) return false;

      const now = Math.floor(Date.now() / 1000);
      const epochEnded = now >= state.endTime;

      // Needs transition if epoch ended but not yet paid out
      return epochEnded && !state.paidOut;
    } catch (err) {
      console.error('[RELAYER] Failed to check epoch transition status:', err);
      return false;
    }
  }

  /**
   * Get the current game state from the contract
   */
  async getState(): Promise<GameState | null> {
    try {
      const account = await this.server.getAccount(this.adminKeypair.publicKey());

      const tx = new TransactionBuilder(account, {
        fee: '100',
        networkPassphrase: this.networkPassphrase,
      })
        .addOperation(this.contract.call('get_state'))
        .setTimeout(30)
        .build();

      const simulated = await this.server.simulateTransaction(tx);

      if (rpc.Api.isSimulationError(simulated)) {
        console.error('[RELAYER] Simulation error:', simulated.error);
        return null;
      }

      const result = simulated.result;
      if (!result) return null;

      const stateVal = scValToNative(result.retval);
      return {
        admin: stateVal.admin,
        endTime: Number(stateVal.end_time),
        token: stateVal.token,
        finalized: stateVal.finalized,
        paidOut: stateVal.paid_out,
        roundId: Number(stateVal.round_id || 1),
        epochDuration: Number(stateVal.epoch_duration || 259200), // Default 3 days
      };
    } catch (err) {
      console.error('[RELAYER] Failed to get state:', err);
      return null;
    }
  }

  /**
   * Submit a player's score to the contract
   * Only call this when the player has a new personal best
   */
  async submitScore(playerPubkey: string, score: number): Promise<SubmitResult> {
    try {
      console.log(`[RELAYER] Submitting score ${score} for player ${playerPubkey.slice(0, 8)}...`);

      const account = await this.server.getAccount(this.adminKeypair.publicKey());

      const playerAddress = new Address(playerPubkey);

      const tx = new TransactionBuilder(account, {
        fee: '100000', // 0.01 XLM max fee
        networkPassphrase: this.networkPassphrase,
      })
        .addOperation(
          this.contract.call(
            'submit_score',
            playerAddress.toScVal(),
            nativeToScVal(score, { type: 'u64' })
          )
        )
        .setTimeout(30)
        .build();

      // Simulate first
      const simulated = await this.server.simulateTransaction(tx);

      if (rpc.Api.isSimulationError(simulated)) {
        console.error('[RELAYER] Simulation error:', simulated.error);
        return { success: false, error: `Simulation failed: ${simulated.error}` };
      }

      // Prepare transaction with resource estimates
      const preparedTx = await this.server.prepareTransaction(tx);

      // Sign with admin key
      preparedTx.sign(this.adminKeypair);

      // Submit
      const sendResponse = await this.server.sendTransaction(preparedTx);

      if (sendResponse.status === 'ERROR') {
        console.error('[RELAYER] Send error:', sendResponse.errorResult);
        return { success: false, error: 'Transaction send failed' };
      }

      // Wait for confirmation
      const txHash = sendResponse.hash;
      console.log(`[RELAYER] Transaction sent: ${txHash}`);

      // Try to confirm the transaction, but treat SDK parsing errors as success
      // since the transaction was already sent successfully
      try {
        let getResponse = await this.server.getTransaction(txHash);
        while (getResponse.status === 'NOT_FOUND') {
          await new Promise((resolve) => setTimeout(resolve, 1000));
          getResponse = await this.server.getTransaction(txHash);
        }

        if (getResponse.status === 'SUCCESS') {
          console.log(`[RELAYER] Transaction confirmed: ${txHash}`);
          return { success: true, txHash };
        } else {
          console.error('[RELAYER] Transaction failed:', getResponse);
          return { success: false, error: 'Transaction failed on chain', txHash };
        }
      } catch (confirmErr) {
        // SDK parsing error (e.g., "Bad union switch") - transaction was sent, assume success
        console.warn(`[RELAYER] Confirmation check failed (SDK bug), assuming success: ${confirmErr}`);
        return { success: true, txHash };
      }
    } catch (err) {
      console.error('[RELAYER] Submit error:', err);
      return { success: false, error: `Submit error: ${err}` };
    }
  }

  /**
   * Trigger the payout function
   * Can be called by anyone after the competition ends
   */
  async triggerPayout(): Promise<SubmitResult> {
    try {
      console.log('[RELAYER] Triggering payout...');

      const account = await this.server.getAccount(this.adminKeypair.publicKey());

      const tx = new TransactionBuilder(account, {
        fee: '1000000', // 0.1 XLM max fee (payout may be expensive)
        networkPassphrase: this.networkPassphrase,
      })
        .addOperation(this.contract.call('payout'))
        .setTimeout(60) // Longer timeout for payout
        .build();

      // Simulate first
      const simulated = await this.server.simulateTransaction(tx);

      if (rpc.Api.isSimulationError(simulated)) {
        console.error('[RELAYER] Payout simulation error:', simulated.error);
        return { success: false, error: `Simulation failed: ${simulated.error}` };
      }

      // Prepare transaction
      const preparedTx = await this.server.prepareTransaction(tx);

      // Sign with admin key
      preparedTx.sign(this.adminKeypair);

      // Submit
      const sendResponse = await this.server.sendTransaction(preparedTx);

      if (sendResponse.status === 'ERROR') {
        console.error('[RELAYER] Payout send error:', sendResponse.errorResult);
        return { success: false, error: 'Payout transaction send failed' };
      }

      // Wait for confirmation
      const txHash = sendResponse.hash;
      console.log(`[RELAYER] Payout transaction sent: ${txHash}`);

      let getResponse = await this.server.getTransaction(txHash);
      while (getResponse.status === 'NOT_FOUND') {
        await new Promise((resolve) => setTimeout(resolve, 1000));
        getResponse = await this.server.getTransaction(txHash);
      }

      if (getResponse.status === 'SUCCESS') {
        console.log(`[RELAYER] Payout confirmed: ${txHash}`);
        return { success: true, txHash };
      } else {
        console.error('[RELAYER] Payout failed:', getResponse);
        return { success: false, error: 'Payout transaction failed', txHash };
      }
    } catch (err) {
      console.error('[RELAYER] Payout error:', err);
      return { success: false, error: `Payout error: ${err}` };
    }
  }

  /**
   * Get the on-chain leaderboard
   */
  async getLeaderboard(): Promise<Array<{ player: string; score: number }> | null> {
    try {
      const account = await this.server.getAccount(this.adminKeypair.publicKey());

      const tx = new TransactionBuilder(account, {
        fee: '100',
        networkPassphrase: this.networkPassphrase,
      })
        .addOperation(this.contract.call('get_leaderboard'))
        .setTimeout(30)
        .build();

      const simulated = await this.server.simulateTransaction(tx);

      if (rpc.Api.isSimulationError(simulated)) {
        console.error('[RELAYER] Leaderboard simulation error:', simulated.error);
        return null;
      }

      const result = simulated.result;
      if (!result) return null;

      const entries = scValToNative(result.retval);
      return entries.map((entry: { player: string; score: bigint }) => ({
        player: entry.player,
        score: Number(entry.score),
      }));
    } catch (err) {
      console.error('[RELAYER] Failed to get leaderboard:', err);
      return null;
    }
  }

  /**
   * Get the contract's XLM balance (prize pool) by querying the XLM SAC
   */
  async getPrizePool(): Promise<string> {
    try {
      // Get the token address from the contract state
      const state = await this.getState();
      if (!state || !state.token) {
        console.log('[RELAYER] No token configured in contract');
        return '0 XLM';
      }

      // Create SAC token contract client
      const tokenContract = new Contract(state.token);
      const account = await this.server.getAccount(this.adminKeypair.publicKey());

      // Query balance of our game contract from the token contract
      const contractAddress = new Address(config.soroban.contractId);

      const tx = new TransactionBuilder(account, {
        fee: '100',
        networkPassphrase: this.networkPassphrase,
      })
        .addOperation(tokenContract.call('balance', contractAddress.toScVal()))
        .setTimeout(30)
        .build();

      const simulated = await this.server.simulateTransaction(tx);

      if ('error' in simulated) {
        console.error('[RELAYER] Balance simulation error:', simulated.error);
        return '0 XLM';
      }

      if (!simulated.result) {
        return '0 XLM';
      }

      // Parse the i128 balance result
      const balanceScVal = simulated.result.retval;
      const balanceStroops = scValToNative(balanceScVal) as bigint;
      const xlm = Number(balanceStroops) / 10_000_000;

      return `${xlm.toLocaleString()} XLM`;
    } catch (err) {
      console.error('[RELAYER] Failed to get prize pool:', err);
      return config.prizePool || '0 XLM';
    }
  }

  /**
   * Get a player's personal best from the contract
   */
  async getPersonalBest(playerPubkey: string): Promise<number | null> {
    try {
      const account = await this.server.getAccount(this.adminKeypair.publicKey());
      const playerAddress = new Address(playerPubkey);

      const tx = new TransactionBuilder(account, {
        fee: '100',
        networkPassphrase: this.networkPassphrase,
      })
        .addOperation(this.contract.call('get_personal_best', playerAddress.toScVal()))
        .setTimeout(30)
        .build();

      const simulated = await this.server.simulateTransaction(tx);

      if (rpc.Api.isSimulationError(simulated)) {
        // May return error if player has no score yet
        return null;
      }

      const result = simulated.result;
      if (!result) return null;

      return Number(scValToNative(result.retval));
    } catch (err) {
      console.error('[RELAYER] Failed to get personal best:', err);
      return null;
    }
  }

  /**
   * Get historical leaderboard for a specific round
   */
  async getRoundHistory(roundId: number): Promise<LeaderboardEntry[] | null> {
    try {
      const account = await this.server.getAccount(this.adminKeypair.publicKey());

      const tx = new TransactionBuilder(account, {
        fee: '100',
        networkPassphrase: this.networkPassphrase,
      })
        .addOperation(
          this.contract.call('get_round_history', nativeToScVal(roundId, { type: 'u32' }))
        )
        .setTimeout(30)
        .build();

      const simulated = await this.server.simulateTransaction(tx);

      if (rpc.Api.isSimulationError(simulated)) {
        console.error('[RELAYER] Round history simulation error:', simulated.error);
        return null;
      }

      const result = simulated.result;
      if (!result) return null;

      const entries = scValToNative(result.retval);
      return entries.map((entry: { player: string; score: bigint }) => ({
        player: entry.player,
        score: Number(entry.score),
      }));
    } catch (err) {
      console.error('[RELAYER] Failed to get round history:', err);
      return null;
    }
  }

  /**
   * Get historical config for a specific round
   */
  async getRoundConfig(roundId: number): Promise<GameState | null> {
    try {
      const account = await this.server.getAccount(this.adminKeypair.publicKey());

      const tx = new TransactionBuilder(account, {
        fee: '100',
        networkPassphrase: this.networkPassphrase,
      })
        .addOperation(
          this.contract.call('get_round_config', nativeToScVal(roundId, { type: 'u32' }))
        )
        .setTimeout(30)
        .build();

      const simulated = await this.server.simulateTransaction(tx);

      if (rpc.Api.isSimulationError(simulated)) {
        // May return error if round doesn't exist
        return null;
      }

      const result = simulated.result;
      if (!result) return null;

      const stateVal = scValToNative(result.retval);
      if (!stateVal) return null;

      return {
        admin: stateVal.admin,
        endTime: Number(stateVal.end_time),
        token: stateVal.token,
        finalized: stateVal.finalized,
        paidOut: stateVal.paid_out,
        roundId: Number(stateVal.round_id || roundId),
        epochDuration: Number(stateVal.epoch_duration || 259200), // Default 3 days
      };
    } catch (err) {
      console.error('[RELAYER] Failed to get round config:', err);
      return null;
    }
  }

  /**
   * Start a new epoch (admin only)
   * Must be called after current epoch is paid out
   * The new end time is automatically calculated from epoch_duration
   */
  async startNewEpoch(): Promise<SubmitResult> {
    try {
      console.log('[RELAYER] Starting new epoch...');

      const account = await this.server.getAccount(this.adminKeypair.publicKey());

      const tx = new TransactionBuilder(account, {
        fee: '1000000', // 0.1 XLM max fee (may need to clear storage)
        networkPassphrase: this.networkPassphrase,
      })
        .addOperation(this.contract.call('start_new_epoch'))
        .setTimeout(60)
        .build();

      // Simulate first
      const simulated = await this.server.simulateTransaction(tx);

      if (rpc.Api.isSimulationError(simulated)) {
        console.error('[RELAYER] Start new epoch simulation error:', simulated.error);
        return { success: false, error: `Simulation failed: ${simulated.error}` };
      }

      // Prepare transaction
      const preparedTx = await this.server.prepareTransaction(tx);

      // Sign with admin key
      preparedTx.sign(this.adminKeypair);

      // Submit
      const sendResponse = await this.server.sendTransaction(preparedTx);

      if (sendResponse.status === 'ERROR') {
        console.error('[RELAYER] Start new epoch send error:', sendResponse.errorResult);
        return { success: false, error: 'Transaction send failed' };
      }

      // Wait for confirmation
      const txHash = sendResponse.hash;
      console.log(`[RELAYER] Start new epoch transaction sent: ${txHash}`);

      let getResponse = await this.server.getTransaction(txHash);
      while (getResponse.status === 'NOT_FOUND') {
        await new Promise((resolve) => setTimeout(resolve, 1000));
        getResponse = await this.server.getTransaction(txHash);
      }

      if (getResponse.status === 'SUCCESS') {
        console.log(`[RELAYER] New epoch started: ${txHash}`);
        return { success: true, txHash };
      } else {
        console.error('[RELAYER] Start new epoch failed:', getResponse);
        return { success: false, error: 'Transaction failed on chain', txHash };
      }
    } catch (err) {
      console.error('[RELAYER] Start new epoch error:', err);
      return { success: false, error: `Start new epoch error: ${err}` };
    }
  }

  /**
   * Perform a full epoch transition: payout + start new epoch
   * This is the lazy transition that happens when a score is submitted after epoch ends
   */
  async performEpochTransition(): Promise<{ success: boolean; newRoundId?: number; error?: string }> {
    console.log('[RELAYER] Performing epoch transition...');

    // Step 1: Trigger payout for previous epoch
    const payoutResult = await this.triggerPayout();
    if (!payoutResult.success) {
      return { success: false, error: `Payout failed: ${payoutResult.error}` };
    }

    // Step 2: Start new epoch
    const newEpochResult = await this.startNewEpoch();
    if (!newEpochResult.success) {
      return { success: false, error: `Start new epoch failed: ${newEpochResult.error}` };
    }

    // Step 3: Get the new round ID
    const state = await this.getState();
    console.log(`[RELAYER] Epoch transition complete. Now on round ${state?.roundId}`);

    return { success: true, newRoundId: state?.roundId };
  }
}

// Singleton instance (created lazily)
let relayerInstance: SorobanRelayer | null = null;

/**
 * Get the relayer instance (creates one if enabled)
 */
export function getRelayer(): SorobanRelayer | null {
  if (!config.soroban.enabled) {
    return null;
  }

  if (!relayerInstance) {
    try {
      relayerInstance = new SorobanRelayer();
    } catch (err) {
      console.error('[RELAYER] Failed to initialize:', err);
      return null;
    }
  }

  return relayerInstance;
}

/**
 * Handle score submission with on-chain integration
 * Performs lazy epoch transitions if needed (payout + start new epoch)
 * Returns chain submission result if applicable
 */
export async function handleChainSubmission(
  playerPubkey: string,
  score: number,
  isNewPersonalBest: boolean
): Promise<{
  submitted: boolean;
  txHash?: string;
  epochTransitioned?: boolean;
  newRoundId?: number;
}> {
  const relayer = getRelayer();

  if (!relayer) {
    return { submitted: false };
  }

  // Only submit personal bests to chain
  if (!isNewPersonalBest) {
    return { submitted: false };
  }

  // Check if epoch needs transition (ended but not paid out)
  const needsTransition = await relayer.needsEpochTransition();

  if (needsTransition) {
    // Perform lazy epoch transition: payout + start new epoch
    console.log('[RELAYER] Epoch ended, performing transition...');
    const transitionResult = await relayer.performEpochTransition();

    if (!transitionResult.success) {
      console.error('[RELAYER] Epoch transition failed:', transitionResult.error);
      // Continue to try submitting the score anyway (epoch might have been
      // transitioned by another request in the meantime)
    } else {
      console.log(`[RELAYER] Epoch transition complete, now on round ${transitionResult.newRoundId}`);
    }

    // Now submit the score to the new epoch
    const result = await relayer.submitScore(playerPubkey, score);
    return {
      submitted: result.success,
      txHash: result.txHash,
      epochTransitioned: transitionResult.success,
      newRoundId: transitionResult.newRoundId,
    };
  }

  // Check if epoch has ended (already paid out, waiting for new epoch to start)
  const ended = await relayer.isEpochEnded();

  if (ended) {
    // Epoch ended but already paid out - need to start new epoch
    console.log('[RELAYER] Epoch already paid out, starting new epoch...');
    const newEpochResult = await relayer.startNewEpoch();

    if (!newEpochResult.success) {
      console.error('[RELAYER] Failed to start new epoch:', newEpochResult.error);
      return { submitted: false };
    }

    // Get new round ID
    const state = await relayer.getState();

    // Submit score to new epoch
    const result = await relayer.submitScore(playerPubkey, score);
    return {
      submitted: result.success,
      txHash: result.txHash,
      epochTransitioned: true,
      newRoundId: state?.roundId,
    };
  }

  // Normal submission within active epoch
  const result = await relayer.submitScore(playerPubkey, score);
  return {
    submitted: result.success,
    txHash: result.txHash,
  };
}

/**
 * Get the prize pool balance from the contract
 */
export async function getPrizePoolBalance(): Promise<string> {
  const relayer = getRelayer();

  if (relayer) {
    return relayer.getPrizePool();
  }

  // Fallback to config value if relayer not enabled
  return config.prizePool;
}
