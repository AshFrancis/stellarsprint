import { RNG } from './rng.js';
import {
  toFixed,
  fromFixed,
  fixedMul,
  FIXED_ONE,
} from './fixed.js';
import {
  Input,
  EMPTY_INPUT,
  Platform,
  Obstacle,
  Pickup,
  PlayerState,
  GameState,
  RunConfig,
  RunResult,
  ExtendedRunResult,
  BuildingType,
} from './types.js';
import * as C from './constants.js';

/**
 * Core game simulation - deterministic and platform-independent
 */
export class GameSimulation {
  private rng: RNG;
  private state: GameState;

  // Stats counters for tracking player actions
  private jumpCount = 0;
  private doubleJumpCount = 0;
  private dashCount = 0;
  private slowdownCount = 0;

  // Track if player has left the tutorial platform (for scoring)
  private hasLeftTutorialPlatform = false;
  private tutorialPlatformEnd = 0; // Set in constructor

  constructor(config: RunConfig) {
    this.rng = new RNG(config.seed);
    this.state = this.createInitialState();
    this.generateInitialPlatforms();
  }

  private createInitialState(): GameState {
    // Start on ground level (GROUND_Y - PLAYER_HEIGHT so feet are on the platform)
    const startY = C.GROUND_Y - C.PLAYER_HEIGHT;

    return {
      tick: 0,
      player: {
        x: C.PLAYER_START_X,
        y: startY,           // Start on the ground
        vx: C.BASE_SPEED,
        vy: 0,
        isGrounded: true,    // Already grounded on first platform
        isSliding: false,
        slideTicks: 0,
        isDead: false,
        jumpsRemaining: C.MAX_JUMPS,
        isDashing: false,
        dashTicks: 0,
        dashesRemaining: 1,
        isSlowingDown: false,
        slowdownTicks: 0,
        slowdownsRemaining: 1,
        slowdownTargetSpeed: 0,
      },
      platforms: [],
      obstacles: [],
      pickups: [],
      score: 0,
      scrollX: 0,
      nextPlatformId: 0,
      gameSpeed: FIXED_ONE,
    };
  }

  private generateInitialPlatforms(): void {
    // Starting/tutorial platform (extra long to serve as tutorial roof)
    const tutorialWidth = 2500;
    const startPlatform: Platform = {
      x: 0,
      width: toFixed(tutorialWidth),  // Very long tutorial platform
      y: C.GROUND_Y,
      buildingType: 'standard',  // Use standard building for tutorial roof
      colorIndex: 0,
    };
    this.state.platforms.push(startPlatform);
    this.state.nextPlatformId = 1;

    // Track tutorial platform end for scoring
    this.tutorialPlatformEnd = toFixed(tutorialWidth);

    // Generate more platforms ahead
    this.generatePlatformsAhead();
  }

  private pickBuildingType(width: number, y: number): BuildingType {
    // Billboards are now generated as sequences, not single platforms

    // Clock tower for medium-narrow platforms
    if (width < 400 && this.rng.nextInt(0, 6) === 0) {
      return 'clocktower';
    }

    // Other types based on random
    const roll = this.rng.nextInt(0, 10);
    if (roll < 4) return 'hotel';
    return 'standard';
  }

  // Check if we should spawn a train bridge sequence
  private shouldSpawnTrainBridge(): boolean {
    // ~5% chance (rarer), but not too soon after start
    return this.state.nextPlatformId > 5 && this.rng.nextInt(0, 20) === 0;
  }

  // Check if we should spawn a billboard (separate from pickBuildingType for sequence generation)
  private shouldSpawnBillboard(width: number): boolean {
    // Billboards work better on narrower platforms, ~10% chance
    return width < 400 && this.rng.nextInt(0, 10) === 0;
  }

  // Generate a billboard with both top and bottom walkways
  private generateBillboardSequence(startX: number, width: number, bottomY: number): void {
    const colorIndex = this.rng.nextInt(0, 4);

    // Billboard dimensions (must match GameScene.ts drawBillboard)
    const billboardWidth = Math.max(width, 400);
    const billboardHeight = Math.round(billboardWidth * 9 / 16); // 16:9 aspect ratio

    // Top walkway is above the billboard
    const topY = bottomY - billboardHeight - 40;

    // Bottom platform (the main billboard visual)
    this.state.platforms.push({
      x: startX,
      width: toFixed(width),
      y: toFixed(bottomY),
      buildingType: 'billboard',
      colorIndex,
    });
    this.state.nextPlatformId++;

    // Top walkway platform (invisible structure, just for collision)
    // Slightly wider than bottom to match visual
    const topWidth = billboardWidth + 40;
    const topX = startX + toFixed((width - topWidth) / 2);
    this.state.platforms.push({
      x: topX,
      width: toFixed(topWidth),
      y: toFixed(topY),
      buildingType: 'billboard-top',
      colorIndex,
    });
    this.state.nextPlatformId++;
  }

  // Generate a train bridge sequence: left building -> train (underneath) -> right building
  private generateTrainBridgeSequence(startX: number): number {
    // Train is always low on screen (high Y value = lower position)
    const bridgeY = this.rng.nextInt(480, 540);

    // Decide building widths first
    const leftWidth = this.rng.nextInt(300, 450);
    const rightWidth = this.rng.nextInt(300, 450);
    const gapBetweenBuildings = 1200 + this.rng.nextInt(300, 800); // The visible train gap

    // Train spans the entire sequence - from start to end (goes behind both buildings)
    const totalTrainWidth = leftWidth + gapBetweenBuildings + rightWidth;

    // Train first (will be rendered behind buildings)
    this.state.platforms.push({
      x: startX,
      width: toFixed(totalTrainWidth),
      y: toFixed(bridgeY),
      buildingType: 'train',
      colorIndex: 0,
    });
    this.state.nextPlatformId++;

    // Left building (on top of train)
    const leftBuildingType = this.pickBuildingType(leftWidth, bridgeY);
    const leftColorIndex = this.rng.nextInt(0, 4);

    this.state.platforms.push({
      x: startX,
      width: toFixed(leftWidth),
      y: toFixed(bridgeY),
      buildingType: leftBuildingType,
      colorIndex: leftColorIndex,
    });
    this.state.nextPlatformId++;

    // Right building (on top of train)
    const rightBuildingType = this.pickBuildingType(rightWidth, bridgeY);
    const rightColorIndex = this.rng.nextInt(0, 4);

    this.state.platforms.push({
      x: startX + toFixed(leftWidth + gapBetweenBuildings),
      width: toFixed(rightWidth),
      y: toFixed(bridgeY),
      buildingType: rightBuildingType,
      colorIndex: rightColorIndex,
    });
    this.state.nextPlatformId++;

    // Return the end position of this sequence
    return startX + toFixed(totalTrainWidth);
  }

  private generatePlatformsAhead(): void {
    const generateUntil = this.state.scrollX + C.GENERATE_AHEAD;

    // Speed multiplier affects difficulty (1.0 to 2.0 range)
    // difficultyProgress: 0 at speed 1.0, 1 at speed 2.0
    const speedMultiplier = fromFixed(this.state.gameSpeed);
    const difficultyProgress = Math.min(1, Math.max(0, speedMultiplier - 1));

    while (true) {
      const lastPlatform = this.state.platforms[this.state.platforms.length - 1];
      const lastPlatformEnd = lastPlatform.x + lastPlatform.width;

      if (lastPlatformEnd > generateUntil) break;

      // Generate gap - starts small, increases with difficulty
      // Lerp between START and END values based on difficulty progress
      const minGapStart = fromFixed(C.PLATFORM_MIN_GAP_START);
      const maxGapStart = fromFixed(C.PLATFORM_MAX_GAP_START);
      const minGapEnd = fromFixed(C.PLATFORM_MIN_GAP_END);
      const maxGapEnd = fromFixed(C.PLATFORM_MAX_GAP_END);
      const minGap = Math.floor(minGapStart + (minGapEnd - minGapStart) * difficultyProgress);
      const maxGap = Math.floor(maxGapStart + (maxGapEnd - maxGapStart) * difficultyProgress);
      const gap = this.rng.nextInt(minGap, maxGap);

      const nextPlatformX = lastPlatformEnd + toFixed(gap);

      // Check if we should spawn a train bridge sequence
      if (this.shouldSpawnTrainBridge()) {
        this.generateTrainBridgeSequence(nextPlatformX);
        continue; // Skip normal platform generation, sequence was added
      }

      // Generate platform width - starts wide, shrinks with difficulty
      const minWidthStart = fromFixed(C.PLATFORM_MIN_WIDTH_START);
      const maxWidthStart = fromFixed(C.PLATFORM_MAX_WIDTH_START);
      const minWidthEnd = fromFixed(C.PLATFORM_MIN_WIDTH_END);
      const maxWidthEnd = fromFixed(C.PLATFORM_MAX_WIDTH_END);
      const minWidth = Math.floor(minWidthStart + (minWidthEnd - minWidthStart) * difficultyProgress);
      const maxWidth = Math.floor(maxWidthStart + (maxWidthEnd - maxWidthStart) * difficultyProgress);
      const width = this.rng.nextInt(minWidth, maxWidth);

      // Generate y position with high variance for interesting jumps
      const yVarianceRange = fromFixed(C.PLATFORM_Y_VARIANCE) * 1.5;
      const yVariance = this.rng.nextInt(-yVarianceRange, yVarianceRange);
      const baseY = fromFixed(C.GROUND_Y); // ~500
      const newY = Math.max(200, Math.min(baseY + yVariance, 580));

      // Check if we should spawn a billboard sequence (with top and bottom walkways)
      if (this.shouldSpawnBillboard(width)) {
        this.generateBillboardSequence(nextPlatformX, width, newY);
        continue; // Skip normal platform generation, sequence was added
      }

      // Pick building type and color
      const buildingType = this.pickBuildingType(width, newY);
      const colorIndex = this.rng.nextInt(0, 4);

      const newPlatform: Platform = {
        x: nextPlatformX,
        width: toFixed(width),
        y: toFixed(newY),
        buildingType,
        colorIndex,
      };

      this.state.platforms.push(newPlatform);
      this.state.nextPlatformId++;
    }
  }

  private cleanupBehind(): void {
    const cleanupX = this.state.scrollX - C.CLEANUP_BEHIND;

    // Remove platforms that are too far behind
    this.state.platforms = this.state.platforms.filter(
      p => p.x + p.width > cleanupX
    );

    // Remove obstacles that are too far behind
    this.state.obstacles = this.state.obstacles.filter(
      o => o.x > cleanupX
    );

    // Remove collected or behind pickups
    this.state.pickups = this.state.pickups.filter(
      p => !p.collected && p.x > cleanupX
    );
  }

  /**
   * Advance simulation by one tick with given input
   * Returns true if game is still running, false if player died
   */
  // Track if jump/dash/slowdown was pressed last tick (for edge detection)
  private lastJumpPressed: boolean = false;
  private lastDashPressed: boolean = false;
  private lastSlowdownPressed: boolean = false;

  tick(input: Input): boolean {
    if (this.state.player.isDead) return false;

    const player = this.state.player;

    // Increase game speed gradually (caps at 2x for base speed of 6 -> 12)
    this.state.gameSpeed = Math.min(
      toFixed(2),  // Max 2x speed multiplier
      this.state.gameSpeed + C.SPEED_INCREMENT
    );

    // Calculate base horizontal velocity
    let baseVx = fixedMul(C.BASE_SPEED, this.state.gameSpeed);
    if (baseVx > C.MAX_SPEED) baseVx = C.MAX_SPEED;

    // Handle dash (right arrow) - only on button press, 1 dash per landing
    if (player.isDashing) {
      player.dashTicks--;
      if (player.dashTicks <= 0) {
        player.isDashing = false;
      }
    } else if (input.right && !this.lastDashPressed && player.dashesRemaining > 0) {
      player.isDashing = true;
      player.dashTicks = C.DASH_DURATION;
      player.dashesRemaining--;
      this.dashCount++;
    }
    this.lastDashPressed = input.right;

    // Handle slowdown (left arrow) - reduces speed by 1-3 (scaled by current speed), then recovers
    if (input.left && !this.lastSlowdownPressed && player.slowdownsRemaining > 0 && !player.isSlowingDown) {
      player.isSlowingDown = true;
      // Calculate speed reduction: scale from 1 (at speed 6) to 3 (at speed 12)
      // speedRatio = (currentSpeed - 6) / (12 - 6) = (currentSpeed - 6) / 6
      const speedRatio = (baseVx - C.BASE_SPEED) / C.BASE_SPEED; // 0 at speed 6, 1 at speed 12
      const reduction = C.SLOWDOWN_MIN_REDUCTION + fixedMul(C.SLOWDOWN_MAX_REDUCTION - C.SLOWDOWN_MIN_REDUCTION, Math.max(0, Math.min(FIXED_ONE, toFixed(speedRatio))));
      player.slowdownTargetSpeed = baseVx - reduction; // Store the reduced speed
      player.slowdownTicks = C.SLOWDOWN_DURATION; // Set duration counter
      player.slowdownsRemaining--;
      this.slowdownCount++;
    }
    this.lastSlowdownPressed = input.left;

    // Apply speed modifiers
    if (player.isDashing) {
      player.vx = baseVx + C.DASH_SPEED_BOOST;
      // Dashing cancels slowdown
      player.isSlowingDown = false;
      player.slowdownTicks = 0;
    } else if (player.isSlowingDown) {
      if (player.slowdownTicks > 0) {
        // Still in slowdown duration - stay at reduced speed
        player.vx = player.slowdownTargetSpeed;
        player.slowdownTicks--;
      } else {
        // Recovering - accelerate back toward current game speed
        player.vx = player.vx + C.SLOWDOWN_RECOVERY_RATE;
        if (player.vx >= baseVx) {
          player.vx = baseVx;
          player.isSlowingDown = false;
        }
      }
    } else {
      player.vx = baseVx;
    }

    // Handle jump (with double jump) - only on rising edge
    const jumpPressed = input.jump && !this.lastJumpPressed;
    this.lastJumpPressed = input.jump;

    if (jumpPressed && player.jumpsRemaining > 0) {
      // Use different velocity for first vs second jump
      if (player.isGrounded) {
        player.vy = C.JUMP_VELOCITY;
        this.jumpCount++;
      } else {
        player.vy = C.DOUBLE_JUMP_VELOCITY;
        this.jumpCount++;
        this.doubleJumpCount++;
      }
      player.jumpsRemaining--;
      player.isGrounded = false;
    }

    // Apply gravity (fast fall with down arrow when airborne)
    if (!player.isGrounded) {
      if (input.slide) {
        // Fast fall - stronger gravity and higher terminal velocity
        player.vy += C.FAST_FALL_GRAVITY;
        if (player.vy > C.FAST_FALL_MAX_SPEED) {
          player.vy = C.FAST_FALL_MAX_SPEED;
        }
      } else {
        // Normal gravity
        player.vy += C.GRAVITY;
        if (player.vy > C.MAX_FALL_SPEED) {
          player.vy = C.MAX_FALL_SPEED;
        }
      }
    }

    // Store pre-movement position for landing check
    const preMoveBottom = player.y + C.PLAYER_HEIGHT;

    // Move horizontally, checking for wall collision
    const playerBottom = player.y + C.PLAYER_HEIGHT;
    const playerTop = player.y;
    const playerRight = player.x + C.PLAYER_WIDTH;
    const playerLeft = player.x;

    // Check if we're blocked by a wall (feet below rooftop level and touching wall)
    // If blocked, don't move horizontally at all until we're above the building
    // NOTE: Billboard platforms have no walls - only landing surfaces
    let blockedByWall = false;
    let blockingWallTop = 0;

    for (const platform of this.state.platforms) {
      // Billboard platforms don't block horizontally - Santa can pass through
      if (platform.buildingType === 'billboard' || platform.buildingType === 'billboard-top') {
        continue;
      }

      const platLeft = platform.x;
      const platTop = platform.y;

      // Check if we're at a height where we'd hit this building (feet below rooftop)
      if (playerBottom > platTop) {
        // Check if this wall is right in front of us (within 1 pixel)
        if (platLeft > playerRight && platLeft <= playerRight + player.vx + 1) {
          blockedByWall = true;
          blockingWallTop = platTop;
          break;
        }
      }
    }

    // If blocked by wall, don't move horizontally - just stay put
    if (blockedByWall) {
      player.vx = 0;
      // Don't move horizontally at all
    } else {
      // Normal horizontal movement
      player.x += player.vx;
    }

    // Apply vertical movement
    player.y += player.vy;
    player.isGrounded = false;

    // Check for platform collision
    // Only land if we were ABOVE the platform before moving (came from above, not from side)
    const postMoveLeft = player.x;
    const postMoveRight = player.x + C.PLAYER_WIDTH;
    const postMoveBottom = player.y + C.PLAYER_HEIGHT;

    // Find the highest platform we should be standing on
    let landingY: number | null = null;

    for (const platform of this.state.platforms) {
      const platLeft = platform.x;
      const platRight = platform.x + platform.width;
      const platTop = platform.y;

      // Check horizontal overlap - must have some part of player over platform
      const horizOverlap = postMoveRight > platLeft && postMoveLeft < platRight;

      if (horizOverlap) {
        // Our feet are at or below this platform's surface NOW
        // AND we were above it BEFORE moving (so we came from above, not from side)
        if (postMoveBottom >= platTop && preMoveBottom <= platTop) {
          // Take the highest platform (smallest y value) that we're actually over
          if (landingY === null || platTop < landingY) {
            landingY = platTop;
          }
        }
      }
    }

    // Land on platform if we found one and we're falling (or stationary)
    if (landingY !== null && player.vy >= 0) {
      player.y = landingY - C.PLAYER_HEIGHT;
      player.vy = 0;
      player.isGrounded = true;
      player.jumpsRemaining = C.MAX_JUMPS;
      player.dashesRemaining = 1;  // Reset dash on landing
      player.slowdownsRemaining = 1;  // Reset slowdown on landing
    }

    // Update scroll to follow player
    this.state.scrollX = player.x - C.PLAYER_START_X;

    // Check if fallen off bottom (this is the only way to die)
    // Must fall well below the screen before death triggers
    if (player.y > toFixed(C.WORLD_HEIGHT + 500)) {
      player.isDead = true;
      return false;
    }

    // Check if player has left the tutorial platform
    if (!this.hasLeftTutorialPlatform && player.x > this.tutorialPlatformEnd) {
      this.hasLeftTutorialPlatform = true;
    }

    // Score only increases after leaving the tutorial platform
    if (this.hasLeftTutorialPlatform) {
      // Score based on distance traveled past the tutorial platform (10 points per 100 pixels)
      const distancePastTutorial = this.state.scrollX - this.tutorialPlatformEnd + C.PLAYER_START_X;
      this.state.score = Math.max(
        this.state.score,
        Math.max(0, fromFixed(distancePastTutorial) / 10)
      ) | 0;
    }

    // Generate more platforms and cleanup
    this.generatePlatformsAhead();
    this.cleanupBehind();

    this.state.tick++;
    return true;
  }

  /**
   * Get current game state (for rendering)
   */
  getState(): Readonly<GameState> {
    return this.state;
  }

  /**
   * Get current score
   */
  getScore(): number {
    return this.state.score;
  }

  /**
   * Get current tick
   */
  getTick(): number {
    return this.state.tick;
  }

  /**
   * Check if game is over
   */
  isGameOver(): boolean {
    return this.state.player.isDead;
  }

  /**
   * Get stats counters for this run
   */
  getStats(): { jumpCount: number; doubleJumpCount: number; dashCount: number; slowdownCount: number } {
    return {
      jumpCount: this.jumpCount,
      doubleJumpCount: this.doubleJumpCount,
      dashCount: this.dashCount,
      slowdownCount: this.slowdownCount,
    };
  }
}

/**
 * Replay a complete run and return the result
 * This is used by the backend for verification
 */
export function replayRun(config: RunConfig, inputs: Input[]): RunResult {
  const sim = new GameSimulation(config);

  for (let i = 0; i < inputs.length; i++) {
    const input = inputs[i] ?? EMPTY_INPUT;
    const alive = sim.tick(input);
    if (!alive) break;
  }

  // Run any remaining ticks with no input if game is still going
  // (shouldn't happen in normal gameplay)
  let maxExtraTicks = 1000;
  while (!sim.isGameOver() && maxExtraTicks > 0) {
    sim.tick(EMPTY_INPUT);
    maxExtraTicks--;
  }

  const state = sim.getState();
  return {
    finalScore: state.score,
    totalTicks: state.tick,
    deathReason: state.player.isDead ? 'fall' : null,
  };
}

/**
 * Replay a complete run and return extended result with stats
 * This is used by the backend for verification with stats tracking
 */
export function replayRunWithStats(config: RunConfig, inputs: Input[]): ExtendedRunResult {
  const sim = new GameSimulation(config);

  for (let i = 0; i < inputs.length; i++) {
    const input = inputs[i] ?? EMPTY_INPUT;
    const alive = sim.tick(input);
    if (!alive) break;
  }

  // Run any remaining ticks with no input if game is still going
  let maxExtraTicks = 1000;
  while (!sim.isGameOver() && maxExtraTicks > 0) {
    sim.tick(EMPTY_INPUT);
    maxExtraTicks--;
  }

  const state = sim.getState();
  const stats = sim.getStats();

  return {
    finalScore: state.score,
    totalTicks: state.tick,
    deathReason: state.player.isDead ? 'fall' : null,
    stats,
  };
}
