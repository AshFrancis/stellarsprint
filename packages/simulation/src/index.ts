// Core simulation
export { GameSimulation, replayRun, replayRunWithStats } from './simulation.js';

// Types
export type {
  Input,
  Platform,
  Obstacle,
  Pickup,
  PlayerState,
  GameState,
  RunConfig,
  RunResult,
  RunStats,
  ExtendedRunResult,
} from './types.js';
export { EMPTY_INPUT } from './types.js';

// RNG utilities
export { RNG, hexToBytes, bytesToHex } from './rng.js';

// Fixed-point math
export {
  FIXED_SHIFT,
  FIXED_ONE,
  toFixed,
  fromFixed,
  fromFixedRound,
  fixedMul,
  fixedDiv,
  fixedFromDecimal,
} from './fixed.js';

// Game constants
export * as Constants from './constants.js';
