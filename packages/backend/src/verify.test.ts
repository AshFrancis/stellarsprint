import { describe, it, expect } from 'vitest';
import { verifyRun } from './verify.js';
import { bytesToHex, EMPTY_INPUT, Input, Constants } from '@santa-runner/simulation';
import crypto from 'crypto';

describe('Timing Validation (Anti-Slowdown)', () => {
  const seedHex = bytesToHex(crypto.randomBytes(16));

  // Helper to generate inputs
  function generateInputs(count: number): Input[] {
    const inputs: Input[] = [];
    for (let i = 0; i < count; i++) {
      inputs.push({ ...EMPTY_INPUT, jump: i % 40 === 0 });
    }
    return inputs;
  }

  it('should accept normal timing (1x speed)', () => {
    const inputs = generateInputs(600); // 10 seconds at 60fps
    const expectedMs = (inputs.length / Constants.TICK_RATE) * 1000; // 10000ms

    // First get the real score
    const initialResult = verifyRun(seedHex, inputs, 0);
    const realScore = initialResult.replayed_score;

    // Now verify with correct score and normal timing
    const result = verifyRun(seedHex, inputs, realScore, expectedMs);

    expect(result.valid).toBe(true);
  });

  it('should accept slightly slow timing (1.5x slower)', () => {
    const inputs = generateInputs(600);
    const expectedMs = (inputs.length / Constants.TICK_RATE) * 1000;
    const actualMs = expectedMs * 1.5; // 50% slower - acceptable

    const initialResult = verifyRun(seedHex, inputs, 0);
    const realScore = initialResult.replayed_score;

    const result = verifyRun(seedHex, inputs, realScore, actualMs);

    expect(result.valid).toBe(true);
  });

  it('should accept up to 3x slower timing (edge of tolerance)', () => {
    const inputs = generateInputs(600);
    const expectedMs = (inputs.length / Constants.TICK_RATE) * 1000;
    const actualMs = expectedMs * 2.9; // Just under 3x - should pass

    const initialResult = verifyRun(seedHex, inputs, 0);
    const realScore = initialResult.replayed_score;

    const result = verifyRun(seedHex, inputs, realScore, actualMs);

    expect(result.valid).toBe(true);
  });

  it('should REJECT slowdown cheat (4x slower)', () => {
    const inputs = generateInputs(600);
    const expectedMs = (inputs.length / Constants.TICK_RATE) * 1000;
    const actualMs = expectedMs * 4; // 4x slower - cheat detected!

    const initialResult = verifyRun(seedHex, inputs, 0);
    const realScore = initialResult.replayed_score;

    const result = verifyRun(seedHex, inputs, realScore, actualMs);

    expect(result.valid).toBe(false);
    expect(result.error).toContain('Slowdown detected');
  });

  it('should REJECT extreme slowdown (10x slower)', () => {
    const inputs = generateInputs(600);
    const expectedMs = (inputs.length / Constants.TICK_RATE) * 1000;
    const actualMs = expectedMs * 10; // 10x slower - definitely cheating

    const initialResult = verifyRun(seedHex, inputs, 0);
    const realScore = initialResult.replayed_score;

    const result = verifyRun(seedHex, inputs, realScore, actualMs);

    expect(result.valid).toBe(false);
    expect(result.error).toContain('Slowdown detected');
  });

  it('should REJECT speedhack (too fast)', () => {
    const inputs = generateInputs(600);
    const expectedMs = (inputs.length / Constants.TICK_RATE) * 1000;
    const actualMs = expectedMs * 0.3; // 70% faster than possible - cheating

    const initialResult = verifyRun(seedHex, inputs, 0);
    const realScore = initialResult.replayed_score;

    const result = verifyRun(seedHex, inputs, realScore, actualMs);

    expect(result.valid).toBe(false);
    expect(result.error).toContain('Speedhack detected');
  });

  it('should accept slightly fast timing (0.6x - minor variance)', () => {
    const inputs = generateInputs(600);
    const expectedMs = (inputs.length / Constants.TICK_RATE) * 1000;
    const actualMs = expectedMs * 0.6; // Slightly fast but within tolerance

    const initialResult = verifyRun(seedHex, inputs, 0);
    const realScore = initialResult.replayed_score;

    const result = verifyRun(seedHex, inputs, realScore, actualMs);

    expect(result.valid).toBe(true);
  });

  it('should still work without elapsed_ms (backwards compatibility)', () => {
    const inputs = generateInputs(300);

    const initialResult = verifyRun(seedHex, inputs, 0);
    const realScore = initialResult.replayed_score;

    // No elapsed_ms parameter
    const result = verifyRun(seedHex, inputs, realScore);

    expect(result.valid).toBe(true);
  });

  it('should still reject score tampering even with valid timing', () => {
    const inputs = generateInputs(300);
    const expectedMs = (inputs.length / Constants.TICK_RATE) * 1000;

    const initialResult = verifyRun(seedHex, inputs, 0);
    const realScore = initialResult.replayed_score;
    const fakeScore = realScore + 1000;

    // Valid timing but fake score
    const result = verifyRun(seedHex, inputs, fakeScore, expectedMs);

    expect(result.valid).toBe(false);
    expect(result.error).toContain('Score mismatch');
  });
});

describe('Verify Run - Score Validation', () => {
  const seedHex = bytesToHex(crypto.randomBytes(16));

  it('should accept valid score', () => {
    const inputs: Input[] = [];
    for (let i = 0; i < 500; i++) {
      inputs.push({ ...EMPTY_INPUT, jump: i % 40 === 0 });
    }

    // First run to get real score
    const initialResult = verifyRun(seedHex, inputs, 0);
    const realScore = initialResult.replayed_score;

    // Verify with correct score
    const result = verifyRun(seedHex, inputs, realScore);

    expect(result.valid).toBe(true);
    expect(result.replayed_score).toBe(realScore);
  });

  it('should reject inflated score', () => {
    const inputs: Input[] = [];
    for (let i = 0; i < 500; i++) {
      inputs.push({ ...EMPTY_INPUT, jump: i % 40 === 0 });
    }

    const initialResult = verifyRun(seedHex, inputs, 0);
    const realScore = initialResult.replayed_score;
    const fakeScore = realScore + 100;

    const result = verifyRun(seedHex, inputs, fakeScore);

    expect(result.valid).toBe(false);
    expect(result.error).toContain('Score mismatch');
  });
});
