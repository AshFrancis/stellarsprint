/**
 * Backend configuration loaded from environment variables
 */
import 'dotenv/config';

export interface Config {
  // Server
  port: number;

  // Competition
  prizePool: string;
  competitionEnd: string;

  // Soroban (optional - for on-chain submission)
  soroban: {
    enabled: boolean;
    rpcUrl: string;
    networkPassphrase: string;
    contractId: string;
    adminSecret: string;
  };
}

export function loadConfig(): Config {
  const port = parseInt(process.env.PORT || '3001', 10);

  // Detect if running on localhost (disable chain submission for local development)
  const isLocalhost = port === 3001 || process.env.NODE_ENV === 'development';
  const chainEnabled = process.env.ENABLE_CHAIN_SUBMISSION === 'true' && !isLocalhost;

  return {
    port,

    prizePool: process.env.PRIZE_POOL || '1000 XLM',
    competitionEnd: process.env.COMPETITION_END || '2025-01-01T00:00:00Z',

    soroban: {
      enabled: chainEnabled,
      rpcUrl: process.env.SOROBAN_RPC_URL || 'https://rpc.lightsail.network',
      networkPassphrase: process.env.STELLAR_NETWORK || 'Public Global Stellar Network ; September 2015',
      contractId: process.env.CONTRACT_ID || '',
      adminSecret: process.env.ADMIN_SECRET || '',
    },
  };
}

export const config = loadConfig();
