/**
 * Fixed-point math utilities
 * Using 16.16 fixed-point format (16 bits integer, 16 bits fraction)
 * This ensures identical results across all platforms
 */

export const FIXED_SHIFT = 16;
export const FIXED_ONE = 1 << FIXED_SHIFT; // 65536
export const FIXED_HALF = FIXED_ONE >> 1;  // 32768

/**
 * Convert integer to fixed-point
 * Uses Math.trunc instead of | 0 to avoid 32-bit overflow
 */
export function toFixed(n: number): number {
  return Math.trunc(n * FIXED_ONE);
}

/**
 * Convert fixed-point to integer (truncates)
 * Uses division instead of bit shift to avoid 32-bit overflow
 */
export function fromFixed(f: number): number {
  return Math.trunc(f / FIXED_ONE);
}

/**
 * Convert fixed-point to integer (rounds)
 * Uses division instead of bit shift to avoid 32-bit overflow
 */
export function fromFixedRound(f: number): number {
  return Math.round(f / FIXED_ONE);
}

/**
 * Multiply two fixed-point numbers
 */
export function fixedMul(a: number, b: number): number {
  // Use BigInt for intermediate calculation to avoid overflow
  const result = (BigInt(a) * BigInt(b)) >> BigInt(FIXED_SHIFT);
  return Number(result);
}

/**
 * Divide two fixed-point numbers
 */
export function fixedDiv(a: number, b: number): number {
  if (b === 0) return 0;
  const result = (BigInt(a) << BigInt(FIXED_SHIFT)) / BigInt(b);
  return Number(result);
}

/**
 * Create fixed-point from decimal (e.g., 1.5 -> fixed)
 * Only use for constants, not runtime values
 */
export function fixedFromDecimal(d: number): number {
  return Math.round(d * FIXED_ONE);
}
