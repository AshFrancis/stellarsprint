# Performance Audit: Santa Runner

## Overview
The game is experiencing jerkiness, particularly during jumps. This audit identifies all performance bottlenecks and optimization opportunities.

---

## CRITICAL - High Impact Issues

### [x] 1. Full redraw of background + buildings every frame
**Location:** `render()` method (lines 2155-3100+)
**Problem:** `render()` clears `backgroundGraphics` and re-draws sky, stars, mountains, haze, tower, far/mid/near city layers, snow, and all building graphics on every update.
**Impact:** Massive CPU usage every frame
**Fix:** Cache static layers in `RenderTexture` and only redraw when inputs change (resize or parallax phase wrap).
**Status:** ✅ PARTIALLY FIXED - Static sky (gradient, stars, bokeh) cached to RenderTexture, only regenerated on resize

### [x] 2. Buildings drawn with thousands of fillRect calls per frame
**Location:** `drawStandardBuilding()`, `drawHotel()`, `drawBillboard()`, `drawTrain()`
**Problem:** Foreground building rendering is extremely expensive; each platform runs pixel-level window, snow, brick, and decoration drawing on every frame.
**Impact:** Huge CPU spikes when camera shifts
**Fix:** Pre-render building sprites per type/width/palette into textures and reuse as Images; only update their x/y with scroll.
**Status:** ✅ PARTIALLY FIXED - Background layer buildings simplified (single-color fills, no gradients), window flickering removed entirely, viewport culling added for off-screen buildings

### [x] 3. Background layers can be precomputed and scrolled
**Location:** Far/mid/near skyline layers in `render()`
**Problem:** These layers are deterministic from scroll position but redrawn completely each frame.
**Impact:** Redundant computation
**Fix:** Render each layer once to a texture sized to a tile width, then use `tileSprite` with parallax `tilePositionX` instead of re-painting all buildings each frame.
**Status:** ✅ PARTIALLY FIXED - MID and NEAR background layers simplified with viewport culling; full texture caching not yet implemented

### [x] 4. Function definitions inside render() recreated every frame
**Location:** Lines 2270-2321
**Problem:** `drawJaggedMountain()` and `drawMountainLights()` are defined inside `render()` and recreated every frame.
**Impact:** GC pressure, function allocation overhead
**Fix:** Move to class methods.
**Status:** ✅ FIXED - Moved to class methods `seededRandom()`, `drawJaggedMountain()`, `drawMountainLights()`

### [x] 5. Object allocation in tick loop (120x/second)
**Location:** Line 1432
**Problem:**
```typescript
const input: Input = {
  left: ..., right: ..., jump: ..., slide: ...
};
```
Creates a new object every tick.
**Impact:** GC pressure at 120Hz
**Fix:** Reuse a single input object, mutate its properties.
**Status:** ✅ FIXED - Added `currentInput` class property, mutate instead of create

---

## MEDIUM - Moderate Impact Issues

### [x] 6. Static arrays reallocated every frame
**Location:** Inside `render()` method
**Problem:** Arrays like `starPositions`, `dimStars`, `glowStars`, `bokehOrbs`, `skyColors`, `upperGlow`, `glowColors`, `nearHaze` are rebuilt on every call to `render()`.
**Impact:** GC pressure, frame spikes
**Fix:** Move these to class-level constants or build once in `create()`.
**Status:** ✅ FIXED - Moved to private readonly class properties

### [x] 7. Full-screen haze bands drawn multiple times per frame
**Location:** Lines 2246-2253, 2762-2773
**Problem:** Several full-screen rectangles drawn per layer with alpha blending.
**Impact:** Heavy overdraw
**Fix:** Combine into a single `RenderTexture` per layer (or use 1-2 semi-transparent images) and reuse.
**Status:** ✅ FIXED - Reduced from multiple full-screen draws per layer to single band draws at layer horizons

### [x] 8. Snow rendering is manual and per-pixel
**Location:** Lines 2781-2798 (background), lines 3085-3130 (foreground)
**Problem:** Both background and foreground snow loop every frame with per-flake draws using `fillRect`.
**Impact:** CPU overhead for particle-like effects
**Fix:** Use Phaser particle emitters or a single cached sprite sheet with additive blend, and only update emitter positions.
**Status:** ✅ PARTIALLY FIXED - Foreground snow reduced from 3 circle layers to 2; snowflake counts adaptive by quality level (30/60/100)

### [x] 9. updateReplayMode allocates a Key each frame
**Location:** Line 1492
**Problem:**
```typescript
this.input.keyboard?.checkDown(this.input.keyboard.addKey('ESC'), 500)
```
Creates a new key object every update.
**Impact:** Object allocation in hot path
**Fix:** Cache the ESC key in `create()` instead.
**Status:** ✅ FIXED - Added `escKey` class property, cached in create()

### [ ] 10. Multiple Graphics.clear() calls per frame
**Location:** Lines 2168, 2831, 2834, 2869, 3085, 536
**Problem:**
- `backgroundGraphics.clear()`
- `platformGraphics.clear()`
- `glowGraphics.clear()`
- `moonGraphics.clear()`
- `foregroundSnowGraphics.clear()`
- `scoreGraphics.clear()`

All cleared and redrawn every frame.
**Impact:** GPU command overhead
**Fix:** Consolidate graphics layers, cache static content in textures.

### [ ] 11. Nested loops for window drawing
**Location:** Lines 2722-2760, and in building draw methods
**Problem:** Each building has nested row × column loops for windows. Each window has flicker calculations with `Math.sin()`.
**Impact:** O(buildings × rows × columns) per frame
**Fix:** Pre-calculate window patterns, reduce window density on lower quality levels (partially done).

### [x] 12. Window flicker math is heavy
**Location:** Lines 2731-2742
**Problem:** `Math.sin()` called for many windows per frame with color bit manipulation.
**Impact:** CPU-intensive per-window calculations
**Fix:** Precompute flicker phase per window and update at a lower cadence (e.g., every 4-6 frames).
**Status:** ✅ FIXED - Removed window flickering entirely from all building layers (background and foreground)

### [ ] 13. Text visibility toggling loops
**Location:** Lines 2873-2893
**Problem:**
```typescript
for (const text of this.hotelSignTexts) { text.setVisible(false); }
for (const text of this.trainSignTexts) { text.setVisible(false); }
for (const text of this.tutorialSignTexts) { text.setVisible(false); }
```
Loops through ALL text objects every frame.
**Impact:** Unnecessary iteration
**Fix:** Only process visible signs, use object pooling with dirty flags.

### [x] 14. No viewport culling for background layers
**Location:** Far/mid/near background building loops
**Problem:** Background buildings drawn even when completely off-screen.
**Impact:** Wasted draw calls
**Fix:** Add bounds checking before drawing elements.
**Status:** ✅ FIXED - Added viewport culling for mid and near background building layers

---

## LOW - Minor Impact Issues

### [x] 15. Repeated property access for screen dimensions
**Location:** Throughout `render()`
**Problem:** `this.scale.width`, `this.scale.height` accessed hundreds of times per frame.
**Impact:** Property lookup overhead
**Fix:** Cache dimensions at start of render into local variables.
**Status:** ✅ FIXED - Added `screenW` and `screenH` local variables at start of render()

### [ ] 16. Render triggered in multiple states without throttling
**Location:** `update()`, `updateIdleState()`, `updateReplayMode()`, `updateDeathAnimation()`
**Problem:** `render()` is called in idle, replay, death, and normal update. If the scene isn't changing (e.g., idle with no camera movement), full render still happens.
**Impact:** Unnecessary rendering
**Fix:** Throttle rendering to 30fps or only render when scroll/camera actually changes.

### [ ] 17. Vignette texture regeneration on resize
**Location:** `handleResize()`, `createVignetteTexture()`
**Problem:** Full canvas vignette regenerated on every resize.
**Impact:** Resize performance
**Fix:** Debounce resize handling, consider CSS/shader alternative.

### [ ] 18. No asset preloading for music
**Location:** `playMusic()`
**Problem:** Music loaded on-demand when run starts.
**Impact:** Potential stutter at run start
**Fix:** Preload first track during idle state.

### [ ] 19. Color calculations inline
**Location:** Various building draw methods
**Problem:** Color palette objects created inline in render loop.
**Impact:** Minor GC pressure
**Fix:** Define color palettes as class constants.

---

## Quick Wins (Easy to implement) - ✅ ALL COMPLETED

### [x] A. Move inline functions out of render()
Move `drawJaggedMountain` and `drawMountainLights` to class methods.
**Status:** ✅ DONE

### [x] B. Reuse input object
```typescript
// Add as class property
private currentInput: Input = { left: false, right: false, jump: false, slide: false };

// In update(), mutate instead of create:
this.currentInput.left = this.cursors.left?.isDown || this.aKey.isDown;
this.currentInput.right = this.cursors.right?.isDown || this.dKey.isDown;
this.currentInput.jump = this.cursors.up?.isDown || this.spaceKey.isDown || this.wKey.isDown;
this.currentInput.slide = this.cursors.down?.isDown || this.sKey.isDown;
this.inputs.push({...this.currentInput}); // Copy when storing
```
**Status:** ✅ DONE

### [x] C. Cache ESC key in create()
```typescript
private escKey!: Phaser.Input.Keyboard.Key;

// In create():
this.escKey = this.input.keyboard!.addKey(Phaser.Input.Keyboard.KeyCodes.ESC);

// In updateReplayMode():
if (this.escKey.isDown) { ... }
```
**Status:** ✅ DONE

### [x] D. Move static arrays to class level
Move `starPositions`, `dimStars`, `glowStars`, `bokehOrbs`, `skyColors`, etc. to `private readonly` class properties.
**Status:** ✅ DONE

### [x] E. Cache screen dimensions
```typescript
// At start of render():
const w = this.scale.width;
const h = this.scale.height;
// Use w, h throughout instead of this.scale.width/height
```
**Status:** ✅ DONE

---

## Implementation Priority

1. **Quick Wins (A-E)** - Do these first, low effort, immediate benefit
2. **Cache static sky/stars** (#1, #6) - Big win for background rendering
3. **Pre-render buildings to textures** (#2, #3) - Biggest performance gain
4. **Optimize snow with particles** (#8) - Medium effort, good visual + perf
5. **Throttle idle/death rendering** (#16) - Easy win for non-gameplay states
6. **Window flicker optimization** (#12) - Reduce per-frame math
7. **Remaining items** - As needed based on profiling

---

## Notes

- The game already has an adaptive quality system (`qualityLevel`) that reduces some effects
- Some optimizations may require significant refactoring (building texture caching)
- Profile after each major change to verify improvement
- Consider using Chrome DevTools Performance tab to identify specific bottlenecks
