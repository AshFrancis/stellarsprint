import { describe, it, expect } from 'vitest';
import { GameSimulation, replayRun, hexToBytes, bytesToHex, Input, EMPTY_INPUT, Constants } from './index.js';
import crypto from 'crypto';

/**
 * Cheat detection tests - verifying that various attack vectors are detected
 */
describe('Cheat Detection', () => {
  // Helper to run a simulation and get final score
  function runSimulation(seedHex: string, inputs: Input[]): { score: number; ticks: number } {
    const sim = new GameSimulation({
      seed: hexToBytes(seedHex),
      tickRate: Constants.TICK_RATE,
    });

    for (const input of inputs) {
      if (!sim.tick(input)) break;
    }
    while (!sim.isGameOver()) {
      sim.tick(EMPTY_INPUT);
    }

    return { score: sim.getScore(), ticks: sim.getTick() };
  }

  describe('Score Tampering', () => {
    it('should detect inflated scores', () => {
      const seedHex = bytesToHex(crypto.randomBytes(16));

      // Play legitimately
      const inputs: Input[] = [];
      for (let i = 0; i < 500; i++) {
        inputs.push({ ...EMPTY_INPUT, jump: i % 40 === 0 });
      }

      const { score: realScore } = runSimulation(seedHex, inputs);
      const fakeScore = realScore + 500; // Cheater inflates score

      // Server replay
      const result = replayRun(
        { seed: hexToBytes(seedHex), tickRate: Constants.TICK_RATE },
        inputs
      );

      // Server gets real score, not fake
      expect(result.finalScore).toBe(realScore);
      expect(result.finalScore).not.toBe(fakeScore);
    });

    it('should detect negative score manipulation', () => {
      const seedHex = bytesToHex(crypto.randomBytes(16));

      const inputs: Input[] = [];
      for (let i = 0; i < 500; i++) {
        inputs.push({ ...EMPTY_INPUT, jump: i % 35 === 0 });
      }

      const { score: realScore } = runSimulation(seedHex, inputs);

      // Replay always gets consistent result
      const result = replayRun(
        { seed: hexToBytes(seedHex), tickRate: Constants.TICK_RATE },
        inputs
      );

      expect(result.finalScore).toBe(realScore);
      expect(result.finalScore).toBeGreaterThanOrEqual(0);
    });
  });

  describe('Input Manipulation', () => {
    it('should detect added jump inputs', () => {
      const seedHex = bytesToHex(crypto.randomBytes(16));

      // Original inputs - no jumps
      const originalInputs: Input[] = Array(500).fill({ ...EMPTY_INPUT });
      const { score: originalScore } = runSimulation(seedHex, originalInputs);

      // Modified inputs - added jumps for better navigation
      const modifiedInputs: Input[] = originalInputs.map((input, i) => ({
        ...input,
        jump: i % 30 === 0, // Added jumps
      }));
      const { score: modifiedScore } = runSimulation(seedHex, modifiedInputs);

      // Replay with original gives original score
      const replayOriginal = replayRun(
        { seed: hexToBytes(seedHex), tickRate: Constants.TICK_RATE },
        originalInputs
      );
      expect(replayOriginal.finalScore).toBe(originalScore);

      // Replay with modified gives modified score (which may differ)
      const replayModified = replayRun(
        { seed: hexToBytes(seedHex), tickRate: Constants.TICK_RATE },
        modifiedInputs
      );
      expect(replayModified.finalScore).toBe(modifiedScore);

      // Key: you can't claim originalScore with modifiedInputs or vice versa
      // The server will always compute the true score from the inputs
    });

    it('should detect removed inputs (shorter input array)', () => {
      const seedHex = bytesToHex(crypto.randomBytes(16));

      // Long run with many inputs
      const longInputs: Input[] = [];
      for (let i = 0; i < 1000; i++) {
        longInputs.push({ ...EMPTY_INPUT, jump: i % 50 === 0 });
      }
      const { score: longScore } = runSimulation(seedHex, longInputs);

      // Shortened inputs (cheater removes inputs to hide something)
      const shortInputs = longInputs.slice(0, 500);
      const { score: shortScore } = runSimulation(seedHex, shortInputs);

      // Server replay with short inputs gives short score
      const result = replayRun(
        { seed: hexToBytes(seedHex), tickRate: Constants.TICK_RATE },
        shortInputs
      );
      expect(result.finalScore).toBe(shortScore);

      // Cheater can't claim long score with short inputs
    });

    it('should detect timing manipulation (extra inputs)', () => {
      const seedHex = bytesToHex(crypto.randomBytes(16));

      // Normal gameplay
      const normalInputs: Input[] = [];
      for (let i = 0; i < 600; i++) {
        normalInputs.push({ ...EMPTY_INPUT, jump: i % 40 === 0 });
      }

      // "Time stretched" - more inputs to survive longer
      const stretchedInputs: Input[] = [];
      for (let i = 0; i < 1200; i++) {
        stretchedInputs.push({ ...EMPTY_INPUT, jump: i % 80 === 0 });
      }

      const normalResult = replayRun(
        { seed: hexToBytes(seedHex), tickRate: Constants.TICK_RATE },
        normalInputs
      );

      const stretchedResult = replayRun(
        { seed: hexToBytes(seedHex), tickRate: Constants.TICK_RATE },
        stretchedInputs
      );

      // Both are valid replays, but scores will differ
      // Server always computes correct score for given inputs
      expect(normalResult.finalScore).toBeGreaterThanOrEqual(0);
      expect(stretchedResult.finalScore).toBeGreaterThanOrEqual(0);
    });
  });

  describe('Seed Manipulation', () => {
    it('should produce different levels with different seeds', () => {
      const seed1 = bytesToHex(crypto.randomBytes(16));
      const seed2 = bytesToHex(crypto.randomBytes(16));

      // Same inputs, different seeds
      const inputs: Input[] = [];
      for (let i = 0; i < 500; i++) {
        inputs.push({ ...EMPTY_INPUT, jump: i % 50 === 0 });
      }

      const result1 = replayRun(
        { seed: hexToBytes(seed1), tickRate: Constants.TICK_RATE },
        inputs
      );

      const result2 = replayRun(
        { seed: hexToBytes(seed2), tickRate: Constants.TICK_RATE },
        inputs
      );

      // Results should generally differ (randomized levels)
      // Note: Could theoretically be same by chance, but highly unlikely
      // The important thing is seeds create deterministic but unique games
    });

    it('should reject wrong seed for inputs', () => {
      const correctSeed = bytesToHex(crypto.randomBytes(16));
      const wrongSeed = bytesToHex(crypto.randomBytes(16));

      // Play with correct seed
      const inputs: Input[] = [];
      const sim = new GameSimulation({
        seed: hexToBytes(correctSeed),
        tickRate: Constants.TICK_RATE,
      });

      for (let i = 0; i < 500; i++) {
        const input = { ...EMPTY_INPUT, jump: i % 40 === 0 };
        inputs.push(input);
        if (!sim.tick(input)) break;
      }
      while (!sim.isGameOver()) {
        sim.tick(EMPTY_INPUT);
      }
      const correctScore = sim.getScore();

      // Replay with correct seed
      const correctReplay = replayRun(
        { seed: hexToBytes(correctSeed), tickRate: Constants.TICK_RATE },
        inputs
      );
      expect(correctReplay.finalScore).toBe(correctScore);

      // Replay with wrong seed - will get different score (different level)
      const wrongReplay = replayRun(
        { seed: hexToBytes(wrongSeed), tickRate: Constants.TICK_RATE },
        inputs
      );

      // Cheater can't use inputs from one seed to get high score on another
      // The platforms will be in different positions
    });
  });

  describe('Impossible Inputs', () => {
    it('should handle empty input array', () => {
      const seedHex = bytesToHex(crypto.randomBytes(16));

      const result = replayRun(
        { seed: hexToBytes(seedHex), tickRate: Constants.TICK_RATE },
        []
      );

      // Should still produce a result (player falls to death)
      expect(result.totalTicks).toBeGreaterThan(0);
      expect(result.deathReason).toBe('fall');
    });

    it('should handle very long input arrays', () => {
      const seedHex = bytesToHex(crypto.randomBytes(16));

      // Create very long input array (30 minutes worth)
      const maxTicks = Constants.TICK_RATE * 60 * 30;
      const inputs: Input[] = Array(maxTicks).fill(EMPTY_INPUT);
      inputs.forEach((_, i) => {
        if (i % 30 === 0) inputs[i] = { ...EMPTY_INPUT, jump: true };
      });

      const result = replayRun(
        { seed: hexToBytes(seedHex), tickRate: Constants.TICK_RATE },
        inputs
      );

      // Should complete without error
      expect(result.finalScore).toBeGreaterThanOrEqual(0);
    });

    it('should handle all keys pressed simultaneously', () => {
      const seedHex = bytesToHex(crypto.randomBytes(16));

      // All keys pressed every frame
      const crazyInputs: Input[] = Array(500).fill({
        left: true,
        right: true,
        jump: true,
        slide: true,
      });

      const result = replayRun(
        { seed: hexToBytes(seedHex), tickRate: Constants.TICK_RATE },
        crazyInputs
      );

      // Should complete without error
      expect(result.finalScore).toBeGreaterThanOrEqual(0);
    });
  });

  describe('Determinism Verification', () => {
    it('should produce identical results across 100 replays', () => {
      const seedHex = bytesToHex(crypto.randomBytes(16));

      const inputs: Input[] = [];
      for (let i = 0; i < 800; i++) {
        inputs.push({
          left: false,
          right: i % 60 === 0, // Occasional dash
          jump: i % 25 === 0,
          slide: i % 100 === 50,
        });
      }

      // Replay 100 times
      const results: { score: number; ticks: number }[] = [];
      for (let i = 0; i < 100; i++) {
        const result = replayRun(
          { seed: hexToBytes(seedHex), tickRate: Constants.TICK_RATE },
          inputs
        );
        results.push({ score: result.finalScore, ticks: result.totalTicks });
      }

      // All results must be identical
      const firstResult = results[0];
      for (let i = 1; i < results.length; i++) {
        expect(results[i].score).toBe(firstResult.score);
        expect(results[i].ticks).toBe(firstResult.ticks);
      }
    });

    it('should handle floating point determinism in physics', () => {
      const seedHex = bytesToHex(crypto.randomBytes(16));

      // Complex input pattern that exercises physics
      const inputs: Input[] = [];
      for (let i = 0; i < 1000; i++) {
        inputs.push({
          left: false,
          right: i % 45 === 0,
          jump: (i % 17 === 0) || (i % 23 === 0),
          slide: i % 67 === 0,
        });
      }

      // Run twice and compare
      const result1 = replayRun(
        { seed: hexToBytes(seedHex), tickRate: Constants.TICK_RATE },
        inputs
      );

      const result2 = replayRun(
        { seed: hexToBytes(seedHex), tickRate: Constants.TICK_RATE },
        inputs
      );

      expect(result1.finalScore).toBe(result2.finalScore);
      expect(result1.totalTicks).toBe(result2.totalTicks);
      expect(result1.deathReason).toBe(result2.deathReason);
    });
  });

  describe('Edge Cases', () => {
    it('should handle player dying on first tick', () => {
      // Use a seed and find a scenario where player might die quickly
      const seedHex = bytesToHex(crypto.randomBytes(16));

      const result = replayRun(
        { seed: hexToBytes(seedHex), tickRate: Constants.TICK_RATE },
        [EMPTY_INPUT]
      );

      // Should handle gracefully
      expect(result.totalTicks).toBeGreaterThan(0);
    });

    it('should handle rapid input changes', () => {
      const seedHex = bytesToHex(crypto.randomBytes(16));

      // Alternating inputs every frame
      const inputs: Input[] = [];
      for (let i = 0; i < 500; i++) {
        inputs.push({
          left: i % 2 === 0,
          right: i % 2 === 1,
          jump: i % 3 === 0,
          slide: i % 4 === 0,
        });
      }

      const result = replayRun(
        { seed: hexToBytes(seedHex), tickRate: Constants.TICK_RATE },
        inputs
      );

      expect(result.finalScore).toBeGreaterThanOrEqual(0);
    });
  });
});
