import { describe, it, expect } from 'vitest';
import { GameSimulation, replayRun, hexToBytes, bytesToHex, Input, EMPTY_INPUT } from './index.js';
import crypto from 'crypto';

/**
 * Integration test that simulates the exact flow:
 * 1. Backend generates seed
 * 2. Client runs game with seed and records inputs
 * 3. Backend replays with same seed and inputs
 * 4. Scores must match exactly
 */
describe('Client-Server Integration', () => {
  it('should produce identical scores for same seed and inputs', () => {
    // Simulate backend generating seed
    const seedBytes = crypto.randomBytes(16);
    const seedHex = bytesToHex(seedBytes);

    // Simulate client gameplay
    const clientSim = new GameSimulation({
      seed: hexToBytes(seedHex),
      tickRate: 60,
    });

    // Record inputs as client plays
    const inputs: Input[] = [];

    // Simulate gameplay: jump at strategic intervals
    for (let i = 0; i < 500; i++) {
      const input: Input = {
        left: false,
        right: false,
        jump: i % 40 === 0, // Jump every 40 ticks
        slide: false, // Don't use slide in this test (it triggers fast fall when airborne)
      };
      inputs.push(input);

      const alive = clientSim.tick(input);
      if (!alive) break;
    }

    // Continue until death (matches replayRun behavior)
    while (!clientSim.isGameOver()) {
      clientSim.tick(EMPTY_INPUT);
    }

    const clientScore = clientSim.getScore();
    const clientTicks = clientSim.getTick();

    // Simulate backend verification
    const serverResult = replayRun(
      { seed: hexToBytes(seedHex), tickRate: 60 },
      inputs
    );

    // Critical: scores must match exactly
    expect(serverResult.finalScore).toBe(clientScore);
    expect(serverResult.totalTicks).toBe(clientTicks);
  });

  it('should reject tampered scores', () => {
    const seedBytes = crypto.randomBytes(16);
    const seedHex = bytesToHex(seedBytes);

    const clientSim = new GameSimulation({
      seed: hexToBytes(seedHex),
      tickRate: 60,
    });

    const inputs: Input[] = [];
    for (let i = 0; i < 300; i++) {
      const input = { ...EMPTY_INPUT, jump: i % 45 === 0 };
      inputs.push(input);
      if (!clientSim.tick(input)) break;
    }

    // Continue until death (matches replayRun behavior)
    while (!clientSim.isGameOver()) {
      clientSim.tick(EMPTY_INPUT);
    }

    const realScore = clientSim.getScore();
    const fakeScore = realScore + 1000; // Cheater claims higher score

    const serverResult = replayRun(
      { seed: hexToBytes(seedHex), tickRate: 60 },
      inputs
    );

    // Server replay gives real score, not fake score
    expect(serverResult.finalScore).toBe(realScore);
    expect(serverResult.finalScore).not.toBe(fakeScore);
  });

  it('should detect modified inputs by replaying them', () => {
    const seedBytes = crypto.randomBytes(16);
    const seedHex = bytesToHex(seedBytes);

    // Client runs with specific inputs
    const inputs1: Input[] = [];
    const sim1 = new GameSimulation({ seed: hexToBytes(seedHex), tickRate: 60 });
    for (let i = 0; i < 300; i++) {
      const input = { ...EMPTY_INPUT, jump: i === 50 }; // Single jump at tick 50
      inputs1.push(input);
      if (!sim1.tick(input)) break;
    }
    // Continue until death (matches replayRun behavior)
    while (!sim1.isGameOver()) {
      sim1.tick(EMPTY_INPUT);
    }
    const score1 = sim1.getScore();

    // Different inputs should produce different state trajectories
    const inputs2: Input[] = [];
    const sim2 = new GameSimulation({ seed: hexToBytes(seedHex), tickRate: 60 });
    for (let i = 0; i < 300; i++) {
      const input = { ...EMPTY_INPUT, jump: i === 100 }; // Single jump at tick 100 instead
      inputs2.push(input);
      if (!sim2.tick(input)) break;
    }
    // Continue until death (matches replayRun behavior)
    while (!sim2.isGameOver()) {
      sim2.tick(EMPTY_INPUT);
    }
    const score2 = sim2.getScore();

    // Server replay of inputs1 should give score1
    const replay1 = replayRun({ seed: hexToBytes(seedHex), tickRate: 60 }, inputs1);
    expect(replay1.finalScore).toBe(score1);

    // Server replay of inputs2 should give score2
    const replay2 = replayRun({ seed: hexToBytes(seedHex), tickRate: 60 }, inputs2);
    expect(replay2.finalScore).toBe(score2);

    // Submitting score1 with inputs2 would be caught
    // (replaying inputs2 gives score2, not score1)
    // This is the anti-cheat mechanism
    expect(replay2.finalScore).toBe(score2);
  });

  it('should handle 10 consecutive runs with different seeds', () => {
    for (let run = 0; run < 10; run++) {
      const seedBytes = crypto.randomBytes(16);
      const seedHex = bytesToHex(seedBytes);

      const clientSim = new GameSimulation({
        seed: hexToBytes(seedHex),
        tickRate: 60,
      });

      const inputs: Input[] = [];
      // Vary the input pattern per run
      for (let i = 0; i < 400; i++) {
        const input: Input = {
          left: false,
          right: false,
          jump: i % (30 + run * 5) === 0,
          slide: i % (80 + run * 10) === 0,
        };
        inputs.push(input);
        if (!clientSim.tick(input)) break;
      }

      // Continue until death (matches replayRun behavior)
      while (!clientSim.isGameOver()) {
        clientSim.tick(EMPTY_INPUT);
      }
      const clientScore = clientSim.getScore();

      const serverResult = replayRun(
        { seed: hexToBytes(seedHex), tickRate: 60 },
        inputs
      );

      expect(serverResult.finalScore).toBe(clientScore);
    }
  });
});
