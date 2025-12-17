/**
 * Deterministic PRNG using xorshift128+
 * All operations use 32-bit integers for cross-platform consistency
 */
export class RNG {
  private state0: number;
  private state1: number;

  constructor(seed: Uint8Array) {
    // Initialize state from seed bytes using simple mixing
    // Use first 8 bytes for state, or pad with deterministic values
    const view = new DataView(seed.buffer, seed.byteOffset, seed.byteLength);

    this.state0 = view.getUint32(0, true) >>> 0;
    this.state1 = view.getUint32(4, true) >>> 0;

    // Ensure non-zero state
    if (this.state0 === 0) this.state0 = 0x12345678;
    if (this.state1 === 0) this.state1 = 0x87654321;

    // Warm up the generator
    for (let i = 0; i < 20; i++) {
      this.nextU32();
    }
  }

  /**
   * Returns a random 32-bit unsigned integer
   */
  nextU32(): number {
    let s1 = this.state0;
    const s0 = this.state1;
    this.state0 = s0;
    s1 ^= (s1 << 23) >>> 0;
    s1 ^= s1 >>> 17;
    s1 ^= s0;
    s1 ^= s0 >>> 26;
    this.state1 = s1 >>> 0;
    return (this.state0 + this.state1) >>> 0;
  }

  /**
   * Returns an integer in range [min, max] inclusive
   * Uses rejection sampling to avoid modulo bias
   */
  nextInt(min: number, max: number): number {
    const range = (max - min + 1) >>> 0;
    const limit = (0xFFFFFFFF - (0xFFFFFFFF % range)) >>> 0;

    let value: number;
    do {
      value = this.nextU32();
    } while (value > limit);

    return min + (value % range);
  }

  /**
   * Returns true with probability p (where p is 0-100)
   */
  chance(percent: number): boolean {
    return this.nextInt(0, 99) < percent;
  }
}

/**
 * Parse a hex string into Uint8Array
 */
export function hexToBytes(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(hex.substr(i * 2, 2), 16);
  }
  return bytes;
}

/**
 * Convert Uint8Array to hex string
 */
export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
}
