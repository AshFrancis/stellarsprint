/**
 * Input state for a single tick
 */
export interface Input {
  left: boolean;
  right: boolean;
  jump: boolean;
  slide: boolean;
}

/**
 * Empty input (no keys pressed)
 */
export const EMPTY_INPUT: Input = {
  left: false,
  right: false,
  jump: false,
  slide: false,
};

/**
 * Building types for visual variation
 */
export type BuildingType = 'standard' | 'townhouse' | 'clocktower' | 'hotel' | 'billboard' | 'billboard-top' | 'train';

/**
 * Platform/rooftop in the game world
 * All positions in fixed-point
 */
export interface Platform {
  x: number;           // left edge x position (fixed)
  width: number;       // width (fixed)
  y: number;           // top surface y position (fixed)
  buildingType: BuildingType;  // visual style of building
  colorIndex: number;  // color variation (0-3)
}

/**
 * Obstacle on a platform
 */
export interface Obstacle {
  x: number;           // x position (fixed)
  type: 'tall' | 'low'; // tall = jump over, low = slide under
}

/**
 * Pickup item
 */
export interface Pickup {
  x: number;      // x position (fixed)
  y: number;      // y position (fixed)
  collected: boolean;
}

/**
 * Player state
 */
export interface PlayerState {
  x: number;           // position (fixed)
  y: number;           // position (fixed)
  vx: number;          // velocity (fixed)
  vy: number;          // velocity (fixed)
  isGrounded: boolean;
  isSliding: boolean;
  slideTicks: number;  // remaining slide duration
  isDead: boolean;
  jumpsRemaining: number;  // for double jump (2 = can jump twice, 1 = one jump left, 0 = no jumps)
  isDashing: boolean;
  dashTicks: number;       // remaining dash duration
  dashesRemaining: number; // number of dashes left (resets on landing)
  isSlowingDown: boolean;
  slowdownTicks: number;   // remaining slowdown duration
  slowdownsRemaining: number; // number of slowdowns left (resets on landing)
  slowdownTargetSpeed: number; // speed to recover to after slowdown (fixed)
}

/**
 * Complete game state at any tick
 */
export interface GameState {
  tick: number;
  player: PlayerState;
  platforms: Platform[];
  obstacles: Obstacle[];
  pickups: Pickup[];
  score: number;
  scrollX: number;      // camera scroll position (fixed)
  nextPlatformId: number;
  gameSpeed: number;    // current speed multiplier (fixed)
}

/**
 * Configuration for a game run
 */
export interface RunConfig {
  seed: Uint8Array;
  tickRate: number;
}

/**
 * Result of simulating a complete run
 */
export interface RunResult {
  finalScore: number;
  totalTicks: number;
  deathReason: 'fall' | 'obstacle' | null;
}

/**
 * Stats collected during a run
 */
export interface RunStats {
  jumpCount: number;
  doubleJumpCount: number;
  dashCount: number;
  slowdownCount: number;
}

/**
 * Extended result including stats (for backend verification)
 */
export interface ExtendedRunResult extends RunResult {
  stats: RunStats;
}
