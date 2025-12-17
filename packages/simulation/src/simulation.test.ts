import { describe, it, expect } from 'vitest';
import { GameSimulation, replayRun, hexToBytes, Input, EMPTY_INPUT } from './index.js';

describe('GameSimulation', () => {
  const testSeed = hexToBytes('deadbeefcafebabe1234567890abcdef');

  it('should produce deterministic results with same seed', () => {
    const config = { seed: testSeed, tickRate: 60 };

    // Create two simulations with same seed
    const sim1 = new GameSimulation(config);
    const sim2 = new GameSimulation(config);

    // Run both for 100 ticks with no input
    for (let i = 0; i < 100; i++) {
      sim1.tick(EMPTY_INPUT);
      sim2.tick(EMPTY_INPUT);
    }

    // States should be identical
    const state1 = sim1.getState();
    const state2 = sim2.getState();

    expect(state1.tick).toBe(state2.tick);
    expect(state1.score).toBe(state2.score);
    expect(state1.player.x).toBe(state2.player.x);
    expect(state1.player.y).toBe(state2.player.y);
    expect(state1.platforms.length).toBe(state2.platforms.length);
  });

  it('should produce different results with different seeds', () => {
    const seed1 = hexToBytes('aaaaaaaaaaaaaaaa1111111111111111');
    const seed2 = hexToBytes('bbbbbbbbbbbbbbbb2222222222222222');

    const sim1 = new GameSimulation({ seed: seed1, tickRate: 60 });
    const sim2 = new GameSimulation({ seed: seed2, tickRate: 60 });

    // Run both for 600 ticks (long enough to generate random platforms past tutorial)
    for (let i = 0; i < 600; i++) {
      sim1.tick(EMPTY_INPUT);
      sim2.tick(EMPTY_INPUT);
    }

    // Platform positions should differ
    const state1 = sim1.getState();
    const state2 = sim2.getState();

    // At least one platform (after the tutorial platform) should be different
    const platformsDiffer = state1.platforms.slice(1).some((p, i) => {
      const p2 = state2.platforms[i + 1];
      return p2 && (p.x !== p2.x || p.width !== p2.width || p.y !== p2.y);
    });

    expect(platformsDiffer).toBe(true);
  });

  it('should handle jump input correctly', () => {
    const config = { seed: testSeed, tickRate: 60 };
    const sim = new GameSimulation(config);

    // Get initial y
    const initialY = sim.getState().player.y;

    // Press jump
    sim.tick({ left: false, right: false, jump: true, slide: false });

    // Player should have upward velocity
    expect(sim.getState().player.vy).toBeLessThan(0);

    // Run a few more ticks
    for (let i = 0; i < 5; i++) {
      sim.tick(EMPTY_INPUT);
    }

    // Player should be higher than start (lower y value)
    expect(sim.getState().player.y).toBeLessThan(initialY);
  });
});

describe('replayRun', () => {
  const testSeed = hexToBytes('deadbeefcafebabe1234567890abcdef');

  it('should produce identical results to live simulation', () => {
    const config = { seed: testSeed, tickRate: 60 };

    // Generate some inputs
    const inputs: Input[] = [];
    for (let i = 0; i < 200; i++) {
      inputs.push({
        left: false,
        right: false,
        jump: i % 50 === 0, // Jump every 50 ticks
        slide: false,
      });
    }

    // Run live simulation - continue until death (same as replay)
    const liveSim = new GameSimulation(config);
    for (const input of inputs) {
      if (!liveSim.tick(input)) break;
    }
    // Continue with empty inputs until death (matches replayRun behavior)
    while (!liveSim.isGameOver()) {
      liveSim.tick(EMPTY_INPUT);
    }
    const liveScore = liveSim.getScore();
    const liveTick = liveSim.getTick();

    // Run replay
    const result = replayRun(config, inputs);

    // Results should match
    expect(result.finalScore).toBe(liveScore);
    expect(result.totalTicks).toBe(liveTick);
  });

  it('should be deterministic across multiple replays', () => {
    const config = { seed: testSeed, tickRate: 60 };
    const inputs: Input[] = Array(300).fill(EMPTY_INPUT);
    inputs[30] = { ...EMPTY_INPUT, jump: true };
    inputs[80] = { ...EMPTY_INPUT, jump: true };
    inputs[130] = { ...EMPTY_INPUT, slide: true };

    // Run replay 5 times
    const results = [];
    for (let i = 0; i < 5; i++) {
      results.push(replayRun(config, inputs));
    }

    // All results should be identical
    for (let i = 1; i < results.length; i++) {
      expect(results[i].finalScore).toBe(results[0].finalScore);
      expect(results[i].totalTicks).toBe(results[0].totalTicks);
    }
  });
});

describe('determinism stress test', () => {
  it('should produce identical results over 10000 ticks', () => {
    const seed = hexToBytes('0123456789abcdef0123456789abcdef');
    const config = { seed, tickRate: 60 };

    // Generate random-ish but deterministic inputs
    const inputs: Input[] = [];
    for (let i = 0; i < 10000; i++) {
      inputs.push({
        left: false,
        right: false,
        jump: i % 47 === 0 || i % 73 === 0,
        slide: i % 89 === 0,
      });
    }

    // Run replay twice
    const result1 = replayRun(config, inputs);
    const result2 = replayRun(config, inputs);

    expect(result1.finalScore).toBe(result2.finalScore);
    expect(result1.totalTicks).toBe(result2.totalTicks);
    expect(result1.deathReason).toBe(result2.deathReason);
  });
});
