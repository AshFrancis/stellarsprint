import { fixedFromDecimal, toFixed } from './fixed.js';

/**
 * Game constants - all in fixed-point where applicable
 * These values define the game physics and must never change mid-competition
 */

// Tick rate (higher = smoother physics and more reliable collision)
export const TICK_RATE = 120;

// World dimensions (in pixels, then converted to fixed)
export const WORLD_WIDTH = 800;
export const WORLD_HEIGHT = 600;
export const GROUND_Y = toFixed(500);  // y position of ground level

// Player dimensions (sprite is 32x32 scaled 3x, but hitbox is narrower to match Santa's body)
export const PLAYER_WIDTH = toFixed(45);  // Santa's body is about 15px wide * 3 scale
export const PLAYER_HEIGHT = toFixed(90); // Slightly shorter to not clip head
export const PLAYER_HEIGHT_SLIDING = toFixed(45);

// Player physics
export const PLAYER_START_X = toFixed(100);
export const PLAYER_START_Y = toFixed(400);
export const BASE_SPEED = fixedFromDecimal(6);           // base horizontal speed
// Speed increment: to go from 1x to 2x (so 6 to 12) over ~39 seconds at 120 ticks/sec
// That's ~4680 ticks, increment = 1.0 / 4680 = 0.000214 per tick
// In fixed point: Math.round(0.000214 * 65536) = 14
export const SPEED_INCREMENT = 14;                       // acceleration per tick (fixed-point)
export const MAX_SPEED = fixedFromDecimal(60);           // max speed (not used for multiplier cap)
export const JUMP_VELOCITY = fixedFromDecimal(-18);      // jump velocity
export const GRAVITY = fixedFromDecimal(0.45);           // gravity per tick
export const MAX_FALL_SPEED = fixedFromDecimal(14);      // terminal velocity
export const SLIDE_DURATION = 25;                        // ticks

// Double jump
export const MAX_JUMPS = 2;                              // can jump twice (ground + air)
export const DOUBLE_JUMP_VELOCITY = fixedFromDecimal(-18); // strong second jump

// Dash (right arrow)
export const DASH_DURATION = 15;                         // ticks (short burst)
export const DASH_COOLDOWN = 60;                         // ticks before can dash again (0.5 sec at 120 ticks)
export const DASH_SPEED_BOOST = fixedFromDecimal(8);     // added to current speed during dash

// Slowdown (left arrow) - reduces speed by 1-3 (scaled), then recovers
export const SLOWDOWN_MIN_REDUCTION = fixedFromDecimal(1);   // speed reduction at base speed (6)
export const SLOWDOWN_MAX_REDUCTION = fixedFromDecimal(3);   // speed reduction at max speed (12)
export const SLOWDOWN_DURATION = 45;                         // ticks to stay at reduced speed (~0.375 sec at 120 ticks)
export const SLOWDOWN_RECOVERY_RATE = fixedFromDecimal(0.025); // how fast speed recovers per tick (more gradual)

// Fast fall (down arrow)
export const FAST_FALL_GRAVITY = fixedFromDecimal(2.0);  // much stronger gravity when holding down
export const FAST_FALL_MAX_SPEED = fixedFromDecimal(30); // higher terminal velocity for fast fall

// Platform generation - initial values (start easy, get harder via simulation.ts)
// At start: wider platforms (400-700), smaller gaps (150-300)
// At max speed: narrower platforms (250-500), larger gaps (300-500)
export const PLATFORM_MIN_WIDTH_START = toFixed(400);    // wider at start
export const PLATFORM_MAX_WIDTH_START = toFixed(700);
export const PLATFORM_MIN_WIDTH_END = toFixed(250);      // narrower at max speed
export const PLATFORM_MAX_WIDTH_END = toFixed(500);
export const PLATFORM_MIN_GAP_START = toFixed(150);      // closer at start
export const PLATFORM_MAX_GAP_START = toFixed(300);
export const PLATFORM_MIN_GAP_END = toFixed(300);        // further apart at max speed
export const PLATFORM_MAX_GAP_END = toFixed(500);
export const PLATFORM_Y_VARIANCE = toFixed(200);         // very high variance between platforms

// Obstacles
export const OBSTACLE_WIDTH = toFixed(24);
export const OBSTACLE_TALL_HEIGHT = toFixed(48);
export const OBSTACLE_LOW_HEIGHT = toFixed(24);
export const OBSTACLE_LOW_Y_OFFSET = toFixed(24);  // low obstacles float above platform

// Pickups
export const PICKUP_SIZE = toFixed(16);
export const PICKUP_SCORE = 10;

// Scoring
export const SCORE_PER_PLATFORM = 1;

// Generation lookahead
export const GENERATE_AHEAD = toFixed(WORLD_WIDTH * 2);  // generate platforms this far ahead
export const CLEANUP_BEHIND = toFixed(WORLD_WIDTH);      // remove platforms this far behind
