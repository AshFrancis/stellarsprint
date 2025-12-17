import Phaser from 'phaser';
import {
  GameSimulation,
  Input,
  EMPTY_INPUT,
  hexToBytes,
  fromFixed,
  Constants,
} from '@santa-runner/simulation';
import { startRun, submitRun } from '../api';
import { getConnectedPubkey } from '../wallet';
import { getDiscordName } from '../main';

export class GameScene extends Phaser.Scene {
  private simulation!: GameSimulation;
  private inputs: Input[] = [];
  private runId: string = '';
  private seedHex: string = '';

  // Input state
  private cursors!: Phaser.Types.Input.Keyboard.CursorKeys;
  private spaceKey!: Phaser.Input.Keyboard.Key;
  private wKey!: Phaser.Input.Keyboard.Key;
  private dKey!: Phaser.Input.Keyboard.Key;
  private slideKey!: Phaser.Input.Keyboard.Key;

  // Graphics
  private playerSprite!: Phaser.GameObjects.Sprite;
  private platformGraphics!: Phaser.GameObjects.Graphics;
  private backgroundGraphics!: Phaser.GameObjects.Graphics;
  private snowflakes: { x: number; y: number; speed: number; size: number }[] = [];
  private hotelSignTexts: Phaser.GameObjects.Text[] = [];

  // Hotel sign names and fonts
  private readonly hotelNames = [
    'Kalepail Place',
    'Tupui Tavern',
    'Hunters Hideout',
    'Neshos Den',
    'Silence\'s Emporium',
    'Emir Daycare',
    'Club Ernesto',
  ];
  private readonly hotelFonts = [
    { family: 'Georgia, serif', style: 'italic' },
    { family: 'Impact, sans-serif', style: 'normal' },
    { family: 'Courier New, monospace', style: 'bold' },
    { family: 'Arial Black, sans-serif', style: 'normal' },
    { family: 'Times New Roman, serif', style: 'bold italic' },
    { family: 'Verdana, sans-serif', style: 'normal' },
    { family: 'Arial, sans-serif', style: 'bold' },
  ];
  private readonly hotelAwningColors = [
    { frame: 0x6b0000, face: 0xcc2222, stripe: 0x991111 }, // Classic red
    { frame: 0x004400, face: 0x228822, stripe: 0x115511 }, // Forest green
    { frame: 0x000066, face: 0x2244aa, stripe: 0x113388 }, // Royal blue
    { frame: 0x553300, face: 0x996633, stripe: 0x774422 }, // Brown/tan
    { frame: 0x440044, face: 0x882288, stripe: 0x661166 }, // Purple
    { frame: 0x004444, face: 0x228888, stripe: 0x116666 }, // Teal
    { frame: 0x000000, face: 0x1a1a1a, stripe: 0x0d0d0d }, // Black (Club Ernesto)
  ];
  private hotelNameCounter: number = 0; // Cycles through hotel names sequentially
  private hotelAssignments: Map<number, number> = new Map(); // Maps platform x to hotel index
  private trainSignTexts: Phaser.GameObjects.Text[] = []; // Text objects for train signs

  // Billboard banners
  private readonly bannerImages = [
    'beans',
    'blend',
    'defindex',
    'lobstr',
    'lumenloop',
    'scf',
    'stellar',
  ];
  private bannerCounter: number = 0; // Cycles through banners sequentially
  private bannerAssignments: Map<number, number> = new Map(); // Maps platform x to banner index
  private billboardSprites: Phaser.GameObjects.Image[] = []; // Pooled billboard sprites

  // Game state
  private isRunning: boolean = false;
  private isSubmitting: boolean = false;
  private isDying: boolean = false;
  private isIdle: boolean = true; // Start in idle state on tutorial roof
  private deathX: number = 0;
  private deathY: number = 0;
  private deathVelocityX: number = 0;
  private deathVelocityY: number = 0;
  private frozenScrollX: number = 0;
  private personalBest: number = 0; // Track personal best score

  // Tutorial roof (matches simulation's starting platform position)
  private tutorialRoofWidth: number = 2500; // Long tutorial roof
  private tutorialRoofY: number = 500; // Y position of tutorial roof (matches GROUND_Y in simulation)
  private idleX: number = 150; // Where Santa idles on tutorial roof
  private hasLeftTutorialRoof: boolean = false; // Track if scoring should begin

  // Tutorial sign texts pool (reusable like hotel signs)
  private tutorialSignTexts: Phaser.GameObjects.Text[] = [];

  // Camera smoothing
  private cameraY: number = 0;
  private cameraTargetY: number = 0;
  private frozenCameraY: number = 0;

  // Accumulator for fixed timestep
  private accumulator: number = 0;
  private readonly tickMs: number = 1000 / Constants.TICK_RATE;

  // Performance settings (auto-detected)
  private qualityLevel: 'low' | 'medium' | 'high' = 'high';
  private snowflakeCount: number = 100;
  private frameTimeHistory: number[] = [];
  private lastFrameTime: number = 0;

  constructor() {
    super({ key: 'GameScene' });
  }

  preload(): void {
    // Load Santa walking sprite sheet (10 frames, 32x32 each) - 320px wide / 32px = 10 frames
    this.load.spritesheet('santa', '/WalkingSackSanta-Sheet.png', {
      frameWidth: 32,
      frameHeight: 32,
    });

    // Load Santa idle sprite sheet (8 frames, 32x32 each) - 256px wide / 32px = 8 frames
    this.load.spritesheet('santa-idle', '/IdleSackSanta-Sheet.png', {
      frameWidth: 32,
      frameHeight: 32,
    });

    // Load billboard banner images
    for (const banner of this.bannerImages) {
      const ext = (banner === 'defindex' || banner === 'lumenloop' || banner === 'scf') ? 'jpg' : 'png';
      this.load.image(`banner-${banner}`, `/banners/${banner}.${ext}`);
    }
  }

  create(): void {
    // Set up input
    this.cursors = this.input.keyboard!.createCursorKeys();
    this.spaceKey = this.input.keyboard!.addKey(Phaser.Input.Keyboard.KeyCodes.SPACE);
    this.wKey = this.input.keyboard!.addKey(Phaser.Input.Keyboard.KeyCodes.W);
    this.dKey = this.input.keyboard!.addKey(Phaser.Input.Keyboard.KeyCodes.D);
    this.slideKey = this.input.keyboard!.addKey(Phaser.Input.Keyboard.KeyCodes.SHIFT);

    // Create graphics objects (order matters for layering)
    // Background -> Buildings -> Player (player in front)
    this.backgroundGraphics = this.add.graphics();
    this.platformGraphics = this.add.graphics();

    // Create Santa walking animation (10 frames, 32x32 each)
    this.anims.create({
      key: 'santa-walk',
      frames: this.anims.generateFrameNumbers('santa', { start: 0, end: 9 }),
      frameRate: 12,
      repeat: -1, // Loop forever
    });

    // Create Santa idle animation (8 frames, 32x32 each)
    this.anims.create({
      key: 'santa-idle',
      frames: this.anims.generateFrameNumbers('santa-idle', { start: 0, end: 7 }),
      frameRate: 8,
      repeat: -1, // Loop forever
    });

    // Player sprite - scale up 50% from original 32x32 = 48x48 display size
    // Hitbox will be updated in constants to match
    const scale = 3; // 32 * 3 = 96px (nice round scaling for pixel art)

    this.playerSprite = this.add.sprite(100, 300, 'santa-idle', 0);
    this.playerSprite.setScale(scale);
    this.playerSprite.setDepth(100); // Render above buildings
    // Disable texture smoothing for crisp pixel art
    this.playerSprite.texture.setFilter(Phaser.Textures.FilterMode.NEAREST);
    this.playerSprite.play('santa-idle'); // Start with idle animation

    // Initialize snowflakes (count will be adjusted by detectQualityLevel)
    this.snowflakes = [];
    for (let i = 0; i < this.snowflakeCount; i++) {
      this.snowflakes.push({
        x: Math.random() * this.scale.width,
        y: Math.random() * this.scale.height,
        speed: 0.5 + Math.random() * 1.5,
        size: 1 + Math.random() * 3,
      });
    }

    // Background
    this.cameras.main.setBackgroundColor('#1a1a2e');

    // Detect initial quality level based on device
    this.detectQualityLevel();

    // Start in idle state on tutorial roof
    this.enterIdleState();
  }

  private detectQualityLevel(): void {
    // Check for low-end device indicators
    const isMobile = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent);
    const hardwareConcurrency = navigator.hardwareConcurrency || 2;
    const deviceMemory = (navigator as { deviceMemory?: number }).deviceMemory || 4;

    if (isMobile || hardwareConcurrency <= 2 || deviceMemory <= 2) {
      this.setQualityLevel('low');
    } else if (hardwareConcurrency <= 4 || deviceMemory <= 4) {
      this.setQualityLevel('medium');
    } else {
      this.setQualityLevel('high');
    }

    console.log(`Quality level: ${this.qualityLevel} (cores: ${hardwareConcurrency}, memory: ${deviceMemory}GB)`);
  }

  private setQualityLevel(level: 'low' | 'medium' | 'high'): void {
    this.qualityLevel = level;

    // Adjust snowflake count based on quality
    switch (level) {
      case 'low':
        this.snowflakeCount = 30;
        break;
      case 'medium':
        this.snowflakeCount = 60;
        break;
      case 'high':
        this.snowflakeCount = 100;
        break;
    }

    // Adjust existing snowflakes array
    while (this.snowflakes.length > this.snowflakeCount) {
      this.snowflakes.pop();
    }
    while (this.snowflakes.length < this.snowflakeCount) {
      this.snowflakes.push({
        x: Math.random() * this.scale.width,
        y: Math.random() * this.scale.height,
        speed: 0.5 + Math.random() * 1.5,
        size: 1 + Math.random() * 3,
      });
    }
  }

  private adaptiveQualityCheck(delta: number): void {
    // Track frame times and adjust quality if needed
    this.frameTimeHistory.push(delta);
    if (this.frameTimeHistory.length > 60) {
      this.frameTimeHistory.shift();
    }

    // Only check every 2 seconds
    const now = performance.now();
    if (now - this.lastFrameTime < 2000) return;
    this.lastFrameTime = now;

    // Calculate average frame time
    const avgFrameTime = this.frameTimeHistory.reduce((a, b) => a + b, 0) / this.frameTimeHistory.length;
    const avgFPS = 1000 / avgFrameTime;

    // Downgrade quality if FPS is too low
    if (avgFPS < 25 && this.qualityLevel !== 'low') {
      console.log(`Low FPS detected (${avgFPS.toFixed(1)}), reducing quality`);
      this.setQualityLevel(this.qualityLevel === 'high' ? 'medium' : 'low');
    }
  }

  private async enterIdleState(): Promise<void> {
    this.isIdle = true;
    this.isRunning = false;
    this.isDying = false;
    this.hasLeftTutorialRoof = false;

    // Play idle animation
    this.playerSprite.play('santa-idle');

    // Start hotel name counter at random position and clear assignments
    this.hotelNameCounter = Math.floor(Math.random() * this.hotelNames.length);
    this.hotelAssignments.clear();

    // Start banner counter at random position and clear assignments
    this.bannerCounter = Math.floor(Math.random() * this.bannerImages.length);
    this.bannerAssignments.clear();

    // Pre-fetch the seed and create simulation so the world is ready
    const DEV_MODE = false;

    if (DEV_MODE) {
      const randomSeed = new Uint8Array(16);
      crypto.getRandomValues(randomSeed);
      this.runId = 'dev-' + Date.now();
      this.seedHex = Array.from(randomSeed).map(b => b.toString(16).padStart(2, '0')).join('');

      this.simulation = new GameSimulation({
        seed: randomSeed,
        tickRate: Constants.TICK_RATE,
      });
    } else {
      // Fetch seed from backend
      const pubkey = getConnectedPubkey();
      try {
        const { run_id, seed } = await startRun(pubkey || 'test_player', getDiscordName());
        this.runId = run_id;
        this.seedHex = seed;

        this.simulation = new GameSimulation({
          seed: hexToBytes(seed),
          tickRate: Constants.TICK_RATE,
        });
      } catch (err) {
        console.error('Failed to pre-fetch seed:', err);
        // Create a placeholder simulation with random seed for display
        const randomSeed = new Uint8Array(16);
        crypto.getRandomValues(randomSeed);
        this.runId = '';
        this.seedHex = '';
        this.simulation = new GameSimulation({
          seed: randomSeed,
          tickRate: Constants.TICK_RATE,
        });
      }
    }

    this.inputs = [];
    this.accumulator = 0;

    // Position camera based on simulation's initial player position
    const state = this.simulation.getState();
    const playerWorldY = fromFixed(state.player.y);
    this.cameraY = playerWorldY - this.scale.height / 3;
    this.cameraTargetY = this.cameraY;

    // Render the game world (same as gameplay, just idle)
    this.render();
  }

  startGame(): void {
    // Simulation already created in enterIdleState
    if (!this.simulation) {
      console.error('No simulation ready');
      return;
    }

    // Exit idle state
    this.isIdle = false;
    this.isRunning = true;

    // Start walking animation
    this.playerSprite.play('santa-walk');

    console.log(`Started run ${this.runId}`);
  }

  update(time: number, delta: number): void {
    // Adaptive quality adjustment
    this.adaptiveQualityCheck(delta);

    // Handle idle state - check for input to start the game
    if (this.isIdle) {
      this.updateIdleState(delta);
      return;
    }

    // Handle death animation
    if (this.isDying) {
      this.updateDeathAnimation(delta);
      return;
    }

    if (!this.isRunning || !this.simulation) return;

    // Fixed timestep accumulator
    this.accumulator += delta;

    while (this.accumulator >= this.tickMs) {
      this.accumulator -= this.tickMs;

      // Read input
      const input: Input = {
        left: this.cursors.left?.isDown ?? false,
        right: this.cursors.right?.isDown || this.dKey.isDown,
        jump: this.cursors.up?.isDown || this.spaceKey.isDown || this.wKey.isDown,
        slide: this.cursors.down?.isDown || this.slideKey.isDown,
      };

      // Record input
      this.inputs.push(input);

      // Advance simulation
      const alive = this.simulation.tick(input);

      if (!alive) {
        this.startDeathAnimation();
        return;
      }
    }

    // Smooth camera Y tracking
    const state = this.simulation.getState();
    const playerWorldY = fromFixed(state.player.y);

    // Target: keep player in upper third of screen (move Santa up)
    this.cameraTargetY = playerWorldY - this.scale.height / 3;

    // Smooth interpolation with easing (lerp factor based on delta time)
    // Lower value = slower, smoother follow
    const lerpFactor = 1 - Math.pow(0.02, delta / 16.67); // ~0.02 per frame at 60fps (slower)
    this.cameraY += (this.cameraTargetY - this.cameraY) * lerpFactor;

    // Render current state
    this.render();
  }

  private updateIdleState(delta: number): void {
    // Check for input to start the game
    const startPressed = this.spaceKey.isDown || this.cursors.right?.isDown || this.dKey.isDown;

    if (startPressed && this.simulation) {
      this.startGame();
      return;
    }

    // Render the game world (same as gameplay, but simulation not ticking)
    if (this.simulation) {
      this.render();
    }
  }

  private drawRooftopSign(x: number, y: number, width: number, height: number, bgColor: number): void {
    // Sign post (wooden pole)
    this.platformGraphics.fillStyle(0x4a3728);
    this.platformGraphics.fillRect(x + width / 2 - 8, y - height - 10, 16, height + 15);

    // Sign board background
    this.platformGraphics.fillStyle(bgColor);
    this.platformGraphics.fillRect(x, y - height - 10, width, height);

    // Sign board border (darker)
    this.platformGraphics.lineStyle(4, 0x222222);
    this.platformGraphics.strokeRect(x, y - height - 10, width, height);

    // Snow on top of sign
    this.platformGraphics.fillStyle(0xffffff);
    this.platformGraphics.fillRect(x - 5, y - height - 18, width + 10, 10);
    // Snow bumps
    for (let sx = 0; sx < width; sx += 20) {
      this.platformGraphics.fillCircle(x + sx + 10, y - height - 15, 8);
    }
  }

  // Draw tutorial signs on the platform during gameplay (signs are part of the world)
  private drawTutorialSignsOnPlatform(platformScreenX: number, roofY: number): void {
    // Tutorial sign definitions: [offsetX, width, height, bgColor, text, fontSize, textColor]
    const signs: { offsetX: number; width: number; height: number; bgColor: number; text: string; fontSize: string; textColor: string }[] = [
      { offsetX: 200, width: 200, height: 90, bgColor: 0xcc3333, text: 'PRESS\nSPACE or D\nTO START!', fontSize: '18px', textColor: '#ffffff' },
      { offsetX: 500, width: 160, height: 80, bgColor: 0x2266aa, text: 'W / UP / SPACE\n= JUMP', fontSize: '16px', textColor: '#ffffff' },
      { offsetX: 750, width: 180, height: 80, bgColor: 0x22aa66, text: 'JUMP AGAIN\nIN MID-AIR!', fontSize: '16px', textColor: '#ffffff' },
      { offsetX: 1020, width: 160, height: 80, bgColor: 0xaa6622, text: 'D / RIGHT\n= DASH', fontSize: '16px', textColor: '#ffffff' },
      { offsetX: 1280, width: 120, height: 70, bgColor: 0xcc3333, text: 'GO! →', fontSize: '24px', textColor: '#ffff00' },
    ];

    for (let i = 0; i < signs.length; i++) {
      const sign = signs[i];
      const signX = platformScreenX + sign.offsetX;

      // Skip if sign is off screen
      if (signX + sign.width < -100 || signX > this.scale.width + 100) {
        continue;
      }

      // Draw the sign graphics
      this.drawRooftopSign(signX, roofY, sign.width, sign.height, sign.bgColor);

      // Get or create text object from pool
      if (this.tutorialSignTexts.length <= i) {
        const text = this.add.text(0, 0, sign.text, {
          fontSize: sign.fontSize,
          color: sign.textColor,
          fontFamily: 'Arial, sans-serif',
          fontStyle: 'bold',
          align: 'center',
        });
        text.setOrigin(0.5, 0.5);
        text.setDepth(100);
        this.tutorialSignTexts.push(text);
      }

      // Position and show the text
      const text = this.tutorialSignTexts[i];
      text.setText(sign.text);
      text.setStyle({
        fontSize: sign.fontSize,
        color: sign.textColor,
        fontFamily: 'Arial, sans-serif',
        fontStyle: 'bold',
        align: 'center',
      });
      text.setPosition(signX + sign.width / 2, roofY - sign.height / 2 - 10);
      text.setVisible(true);
    }
  }

  private startDeathAnimation(): void {
    this.isRunning = false;
    this.isDying = true;

    // Stop walking animation
    this.playerSprite.stop();

    // Freeze camera and scroll position
    this.frozenCameraY = this.cameraY;
    this.frozenScrollX = fromFixed(this.simulation.getState().scrollX);

    // Start death fall from current position with current velocities
    const state = this.simulation.getState();
    this.deathX = fromFixed(state.player.x);
    this.deathY = fromFixed(state.player.y);
    this.deathVelocityX = fromFixed(state.player.vx) * 0.5; // Keep some horizontal momentum
    this.deathVelocityY = fromFixed(state.player.vy);
  }

  private updateDeathAnimation(delta: number): void {
    if (!this.isDying) return;

    const dt = delta / 16.67;

    // Apply gravity to death fall
    this.deathVelocityY += 1.5;
    this.deathY += this.deathVelocityY * dt;

    // Check for wall collision BEFORE moving horizontally
    const state = this.simulation.getState();
    const playerWidth = fromFixed(Constants.PLAYER_WIDTH);
    const playerHeight = fromFixed(Constants.PLAYER_HEIGHT);
    const nextX = this.deathX + this.deathVelocityX * dt;
    const nextRight = nextX + playerWidth;
    const playerBottom = this.deathY + playerHeight;
    let blocked = false;

    for (const platform of state.platforms) {
      const platLeft = fromFixed(platform.x);
      const platTop = fromFixed(platform.y);
      const playerTop = this.deathY;

      // Would we hit this wall?
      if (
        nextRight > platLeft &&
        nextX < platLeft &&
        playerBottom > platTop && // Player's feet are below rooftop
        playerTop < 2000 // Player's head is above building bottom
      ) {
        // Stop at the wall
        this.deathX = platLeft - playerWidth;
        this.deathVelocityX = 0;
        blocked = true;
        break;
      }
    }

    // Only move if not blocked
    if (!blocked) {
      this.deathX += this.deathVelocityX * dt;
      // Gradually slow down horizontal velocity
      this.deathVelocityX *= 0.995;
    }

    // Render with frozen camera
    this.renderDeath();

    // Check if Santa has fallen off screen
    const playerScreenY = this.deathY + (-this.frozenCameraY) + fromFixed(Constants.PLAYER_HEIGHT) / 2;
    if (playerScreenY > this.scale.height + 200) {
      this.isDying = false;
      this.endGame();
    }
  }

  private render(): void {
    const state = this.simulation.getState();
    const scrollX = fromFixed(state.scrollX);

    // Player appears at 1/3 screen width
    const playerScreenX = this.scale.width / 3;

    // Use smoothed camera Y
    const cameraOffsetY = -this.cameraY;

    // Draw background (sky, moon, distant buildings)
    this.backgroundGraphics.clear();

    // Dark night sky gradient (just solid for now)
    this.backgroundGraphics.fillStyle(0x1a1a2e);
    this.backgroundGraphics.fillRect(0, 0, this.scale.width, this.scale.height);

    // Moon
    this.backgroundGraphics.fillStyle(0xf5f5dc);
    this.backgroundGraphics.fillCircle(this.scale.width - 100, 80, 30);
    // Moon crescent shadow
    this.backgroundGraphics.fillStyle(0x1a1a2e);
    this.backgroundGraphics.fillCircle(this.scale.width - 90, 75, 25);

    // Distant city skyline (parallax - moves slower, smooth scrolling)
    const parallaxX = scrollX * 0.15;
    const buildingSpacing = 250; // Wider spacing
    const numBuildings = Math.ceil(this.scale.width / buildingSpacing) + 2;

    this.backgroundGraphics.fillStyle(0x2d3748);
    for (let i = 0; i < numBuildings; i++) {
      // Calculate building position with smooth parallax offset
      const baseX = i * buildingSpacing;
      const offsetX = parallaxX % buildingSpacing;
      const buildingX = baseX - offsetX;

      // Use deterministic heights based on position in the infinite scroll
      const buildingIndex = Math.floor((parallaxX + baseX) / buildingSpacing);
      const buildingHeight = 100 + ((buildingIndex * 37) % 180);
      const buildingWidth = 120 + ((buildingIndex * 23) % 80); // Much wider buildings

      this.backgroundGraphics.fillRect(
        buildingX,
        this.scale.height / 2 + 100 + cameraOffsetY * 0.2 - buildingHeight,
        buildingWidth,
        buildingHeight + 1200
      );
    }

    // Update and draw snowflakes
    this.backgroundGraphics.fillStyle(0xffffff);
    for (const flake of this.snowflakes) {
      flake.y += flake.speed;
      flake.x += Math.sin(flake.y * 0.01) * 0.5; // Gentle sway

      // Wrap around
      if (flake.y > this.scale.height) {
        flake.y = -5;
        flake.x = Math.random() * this.scale.width;
      }
      if (flake.x < 0) flake.x = this.scale.width;
      if (flake.x > this.scale.width) flake.x = 0;

      this.backgroundGraphics.fillCircle(flake.x, flake.y, flake.size);
    }

    // Player world position
    const playerWorldY = fromFixed(state.player.y);
    const playerHeight = fromFixed(Constants.PLAYER_HEIGHT);
    const playerWidth = fromFixed(Constants.PLAYER_WIDTH);

    // Player screen position - sprite center should be at left edge + half width
    this.playerSprite.setPosition(
      playerScreenX + playerWidth / 2,
      playerWorldY + cameraOffsetY + playerHeight / 2
    );

    // Draw buildings (platforms that extend far below screen)
    this.platformGraphics.clear();
    const buildingHeight = 3000; // Buildings extend very far below screen

    // Hide all hotel sign texts first, then show ones we need
    for (const text of this.hotelSignTexts) {
      text.setVisible(false);
    }
    let hotelTextIndex = 0;

    // Hide all train sign texts first
    for (const text of this.trainSignTexts) {
      text.setVisible(false);
    }
    let trainTextIndex = 0;

    // Hide all billboard sprites first
    for (const sprite of this.billboardSprites) {
      sprite.setVisible(false);
    }
    let billboardSpriteIndex = 0;

    // Hide all tutorial sign texts first
    for (const text of this.tutorialSignTexts) {
      text.setVisible(false);
    }
    let tutorialSignIndex = 0;

    // Color palettes for different building types
    const colorPalettes = [
      { roof: 0x20b2aa, body: 0x008b8b, accent: 0x006666 }, // Teal
      { roof: 0xcd5c5c, body: 0x8b3a3a, accent: 0x5c2a2a }, // Red brick
      { roof: 0x9370db, body: 0x6a5acd, accent: 0x483d8b }, // Purple
      { roof: 0xdaa520, body: 0xb8860b, accent: 0x8b6914 }, // Gold
    ];

    for (const platform of state.platforms) {
      const px = fromFixed(platform.x) - scrollX + playerScreenX - fromFixed(Constants.PLAYER_START_X);
      const py = fromFixed(platform.y) + cameraOffsetY;
      const pw = fromFixed(platform.width);

      // Skip platforms that are completely off screen (with margin for billboards)
      const margin = 500; // Extra margin for tall structures like billboards
      if (px + pw < -margin || px > this.scale.width + margin) {
        continue;
      }

      const worldX = fromFixed(platform.x); // World position for consistent window appearance
      const buildingType = platform.buildingType || 'standard';
      const colorIndex = platform.colorIndex || 0;
      const colors = colorPalettes[colorIndex % colorPalettes.length];

      if (buildingType === 'train') {
        // Train car with Merry Christmas sign
        this.drawTrain(px, py, pw, buildingHeight, trainTextIndex++);
      } else if (buildingType === 'billboard') {
        // Billboard on thin support - assign sequential banners, remember assignment by platform x
        let bannerIndex = this.bannerAssignments.get(worldX);
        if (bannerIndex === undefined) {
          // New billboard - assign next banner in sequence
          bannerIndex = this.bannerCounter;
          this.bannerAssignments.set(worldX, bannerIndex);
          this.bannerCounter = (this.bannerCounter + 1) % this.bannerImages.length;
        }
        this.drawBillboard(px, py, pw, buildingHeight, colors, bannerIndex, billboardSpriteIndex++);
      } else if (buildingType === 'billboard-top') {
        // Billboard top walkway - visual is already drawn by the billboard below, skip rendering
        // This platform only exists for collision detection
      } else if (buildingType === 'clocktower') {
        // Clock tower with spire
        this.drawClockTower(px, py, pw, buildingHeight, colors, worldX);
      } else if (buildingType === 'townhouse') {
        // Townhouse with peaked roof
        this.drawTownhouse(px, py, pw, buildingHeight, colors, worldX);
      } else if (buildingType === 'hotel') {
        // Hotel with sign - assign sequential names, remember assignment by platform x
        let hotelIndex = this.hotelAssignments.get(worldX);
        if (hotelIndex === undefined) {
          // New hotel - assign next name in sequence
          hotelIndex = this.hotelNameCounter;
          this.hotelAssignments.set(worldX, hotelIndex);
          this.hotelNameCounter = (this.hotelNameCounter + 1) % this.hotelNames.length;
        }
        this.drawHotel(px, py, pw, buildingHeight, colors, hotelIndex, hotelTextIndex++, worldX);
      } else {
        // Standard building
        this.drawStandardBuilding(px, py, pw, buildingHeight, colors, worldX);
      }

      // Draw tutorial signs on the first platform (tutorial roof at x=0)
      if (worldX === 0 && pw >= this.tutorialRoofWidth) {
        this.drawTutorialSignsOnPlatform(px, py);
      }
    }

    // Update score display
    const scoreEl = document.getElementById('score');
    if (scoreEl) {
      scoreEl.textContent = `Score: ${state.score}`;
    }

    // Update debug panel
    const debugEl = document.getElementById('debug-panel');
    if (debugEl) {
      const vx = fromFixed(state.player.vx).toFixed(1);
      const vy = fromFixed(state.player.vy).toFixed(1);
      const speed = fromFixed(state.gameSpeed).toFixed(2);
      const x = fromFixed(state.player.x).toFixed(0);
      const y = fromFixed(state.player.y).toFixed(0);
      const grounded = state.player.isGrounded ? 'YES' : 'NO';
      const jumps = state.player.jumpsRemaining;
      debugEl.innerHTML = `
        Speed: ${vx} | Fall: ${vy}<br>
        Multiplier: ${speed}x<br>
        Pos: (${x}, ${y})<br>
        Grounded: ${grounded} | Jumps: ${jumps}
      `;
    }
  }

  private renderDeath(): void {
    const state = this.simulation.getState();
    const scrollX = this.frozenScrollX;

    // Player appears at 1/3 screen width
    const playerScreenX = this.scale.width / 3;

    // Use frozen camera Y
    const cameraOffsetY = -this.frozenCameraY;

    // Draw background (sky, moon, distant buildings)
    this.backgroundGraphics.clear();

    // Dark night sky
    this.backgroundGraphics.fillStyle(0x1a1a2e);
    this.backgroundGraphics.fillRect(0, 0, this.scale.width, this.scale.height);

    // Moon
    this.backgroundGraphics.fillStyle(0xf5f5dc);
    this.backgroundGraphics.fillCircle(this.scale.width - 100, 80, 30);
    this.backgroundGraphics.fillStyle(0x1a1a2e);
    this.backgroundGraphics.fillCircle(this.scale.width - 90, 75, 25);

    // Distant city skyline (frozen)
    const parallaxX = scrollX * 0.15;
    const buildingSpacing = 250;
    const numBuildings = Math.ceil(this.scale.width / buildingSpacing) + 2;

    this.backgroundGraphics.fillStyle(0x2d3748);
    for (let i = 0; i < numBuildings; i++) {
      const baseX = i * buildingSpacing;
      const offsetX = parallaxX % buildingSpacing;
      const buildingX = baseX - offsetX;
      const buildingIndex = Math.floor((parallaxX + baseX) / buildingSpacing);
      const buildingHeight = 100 + ((buildingIndex * 37) % 180);
      const buildingWidth = 120 + ((buildingIndex * 23) % 80);

      this.backgroundGraphics.fillRect(
        buildingX,
        this.scale.height / 2 + 100 + cameraOffsetY * 0.2 - buildingHeight,
        buildingWidth,
        buildingHeight + 1200
      );
    }

    // Draw snowflakes (still animate)
    this.backgroundGraphics.fillStyle(0xffffff);
    for (const flake of this.snowflakes) {
      flake.y += flake.speed;
      flake.x += Math.sin(flake.y * 0.01) * 0.5;
      if (flake.y > this.scale.height) {
        flake.y = -5;
        flake.x = Math.random() * this.scale.width;
      }
      this.backgroundGraphics.fillCircle(flake.x, flake.y, flake.size);
    }

    // Player falling (using death X and Y position)
    const playerHeight = fromFixed(Constants.PLAYER_HEIGHT);
    const playerWidth = fromFixed(Constants.PLAYER_WIDTH);
    const playerDeathScreenX = this.deathX - this.frozenScrollX + playerScreenX - fromFixed(Constants.PLAYER_START_X);
    // Sprite center should be at left edge + half width
    this.playerSprite.setPosition(
      playerDeathScreenX + playerWidth / 2,
      this.deathY + cameraOffsetY + playerHeight / 2
    );

    // Draw buildings (frozen) - reuse the same rendering logic
    this.platformGraphics.clear();
    const bldgHeight = 3000;

    // Hide all hotel sign texts first, then show ones we need
    for (const text of this.hotelSignTexts) {
      text.setVisible(false);
    }
    let hotelTextIndex = 0;

    // Hide all train sign texts first
    for (const text of this.trainSignTexts) {
      text.setVisible(false);
    }
    let trainTextIndex = 0;

    // Hide all billboard sprites first
    for (const sprite of this.billboardSprites) {
      sprite.setVisible(false);
    }
    let billboardSpriteIndex = 0;

    const colorPalettes = [
      { roof: 0x20b2aa, body: 0x008b8b, accent: 0x006666 },
      { roof: 0xcd5c5c, body: 0x8b3a3a, accent: 0x5c2a2a },
      { roof: 0x9370db, body: 0x6a5acd, accent: 0x483d8b },
      { roof: 0xdaa520, body: 0xb8860b, accent: 0x8b6914 },
    ];

    for (const platform of state.platforms) {
      const px = fromFixed(platform.x) - scrollX + playerScreenX - fromFixed(Constants.PLAYER_START_X);
      const py = fromFixed(platform.y) + cameraOffsetY;
      const pw = fromFixed(platform.width);

      // Skip platforms that are completely off screen
      const margin = 500;
      if (px + pw < -margin || px > this.scale.width + margin) {
        continue;
      }

      const worldX = fromFixed(platform.x); // World position for consistent window appearance
      const buildingType = platform.buildingType || 'standard';
      const colorIndex = platform.colorIndex || 0;
      const colors = colorPalettes[colorIndex % colorPalettes.length];

      if (buildingType === 'train') {
        this.drawTrain(px, py, pw, bldgHeight, trainTextIndex++);
      } else if (buildingType === 'billboard') {
        // Use already-assigned banner index from map
        const bannerIndex = this.bannerAssignments.get(worldX) ?? 0;
        this.drawBillboard(px, py, pw, bldgHeight, colors, bannerIndex, billboardSpriteIndex++);
      } else if (buildingType === 'billboard-top') {
        // Billboard top walkway - visual is already drawn by the billboard below, skip rendering
      } else if (buildingType === 'clocktower') {
        this.drawClockTower(px, py, pw, bldgHeight, colors, worldX);
      } else if (buildingType === 'townhouse') {
        this.drawTownhouse(px, py, pw, bldgHeight, colors, worldX);
      } else if (buildingType === 'hotel') {
        // Use already-assigned hotel index from map
        const hotelIndex = this.hotelAssignments.get(worldX) ?? 0;
        this.drawHotel(px, py, pw, bldgHeight, colors, hotelIndex, hotelTextIndex++, worldX);
      } else {
        this.drawStandardBuilding(px, py, pw, bldgHeight, colors, worldX);
      }
    }
  }

  private async endGame(): Promise<void> {
    this.isRunning = false;
    this.isSubmitting = true;

    const finalScore = this.simulation.getScore();
    console.log(`Game over! Score: ${finalScore}, Ticks: ${this.inputs.length}`);

    // Check for new personal best
    const isNewBest = finalScore > this.personalBest;
    if (isNewBest) {
      this.personalBest = finalScore;
    }

    // DEV MODE flag (must match startGame)
    const DEV_MODE = false;

    // Create dark transparent background overlay
    const overlay = this.add.rectangle(
      this.scale.width / 2,
      this.scale.height / 2,
      this.scale.width,
      this.scale.height,
      0x000000,
      0.7
    );
    overlay.setDepth(200);
    overlay.setName('gameOverOverlay');

    // Build game over message
    let message = 'Game Over!';
    if (isNewBest) {
      message += '\n\n🎄 NEW PERSONAL BEST! 🎄';
    }
    message += `\n\nScore: ${finalScore}`;
    message += `\nYour Record: ${this.personalBest}`;

    // Show game over text
    const gameOverText = this.add.text(
      this.scale.width / 2,
      this.scale.height / 2,
      message,
      {
        fontSize: '42px',
        color: isNewBest ? '#ffdd00' : '#ffffff',
        align: 'center',
        fontStyle: 'bold',
        stroke: '#000000',
        strokeThickness: 4,
      }
    );
    gameOverText.setOrigin(0.5);
    gameOverText.setDepth(201);
    gameOverText.setName('gameOverText');

    if (!DEV_MODE) {
      try {
        const pubkey = getConnectedPubkey() || 'test_player';
        const result = await submitRun(this.runId, pubkey, this.inputs, finalScore);

        if (result.success) {
          gameOverText.setText(
            message + '\nVerified & Submitted!'
          );
        } else {
          gameOverText.setText(
            message + `\nVerification failed: ${result.error}`
          );
        }
      } catch (err) {
        console.error('Submit error:', err);
        gameOverText.setText(
          message + '\nSubmit failed'
        );
      }
    }

    // Return to idle state after delay
    this.time.delayedCall(2000, () => {
      overlay.destroy();
      gameOverText.destroy();
      this.isSubmitting = false;
      this.enterIdleState();
    });
  }

  // Building drawing methods
  private drawStandardBuilding(px: number, py: number, pw: number, height: number, colors: { roof: number; body: number; accent: number }, worldX: number = 0): void {
    // Rooftop
    this.platformGraphics.fillStyle(colors.roof);
    this.platformGraphics.fillRect(px, py, pw, 25);

    // Snow on rooftop
    this.platformGraphics.fillStyle(0xffffff);
    for (let sx = 0; sx < pw; sx += 12) {
      this.platformGraphics.fillCircle(px + sx + 6, py, 8);
    }
    this.platformGraphics.fillRect(px, py - 4, pw, 8);

    // Building body
    this.platformGraphics.fillStyle(colors.body);
    this.platformGraphics.fillRect(px, py + 25, pw, height);

    // Windows - start below the roof (py + 25 is where body starts)
    this.drawWindows(px, py + 25, pw, height, colors.accent, worldX);
  }

  private drawTownhouse(px: number, py: number, pw: number, height: number, colors: { roof: number; body: number; accent: number }, worldX: number = 0): void {
    // Peaked roof triangle
    this.platformGraphics.fillStyle(colors.roof);
    this.platformGraphics.fillTriangle(
      px, py + 30,
      px + pw / 2, py - 30,
      px + pw, py + 30
    );

    // Snow on peaked roof
    this.platformGraphics.fillStyle(0xffffff);
    this.platformGraphics.fillTriangle(
      px + 10, py + 25,
      px + pw / 2, py - 20,
      px + pw - 10, py + 25
    );

    // Flat platform area
    this.platformGraphics.fillStyle(colors.roof);
    this.platformGraphics.fillRect(px, py, pw, 30);

    // Building body
    this.platformGraphics.fillStyle(colors.body);
    this.platformGraphics.fillRect(px, py + 30, pw, height);

    // Decorative trim
    this.platformGraphics.fillStyle(0xffffff);
    this.platformGraphics.fillRect(px, py + 28, pw, 4);

    // Windows (smaller, residential style)
    this.drawResidentialWindows(px, py + 30, pw, height, colors.accent, worldX);
  }

  private drawClockTower(px: number, py: number, pw: number, height: number, colors: { roof: number; body: number; accent: number }, worldX: number = 0): void {
    // Spire
    const spireWidth = Math.min(40, pw * 0.3);
    const spireX = px + (pw - spireWidth) / 2;
    this.platformGraphics.fillStyle(colors.roof);
    this.platformGraphics.fillTriangle(
      spireX, py,
      spireX + spireWidth / 2, py - 60,
      spireX + spireWidth, py
    );

    // Snow on spire
    this.platformGraphics.fillStyle(0xffffff);
    this.platformGraphics.fillCircle(spireX + spireWidth / 2, py - 55, 8);

    // Platform
    this.platformGraphics.fillStyle(colors.roof);
    this.platformGraphics.fillRect(px, py, pw, 25);

    // Snow
    this.platformGraphics.fillStyle(0xffffff);
    this.platformGraphics.fillRect(px, py - 4, pw, 8);

    // Building body
    this.platformGraphics.fillStyle(colors.body);
    this.platformGraphics.fillRect(px, py + 25, pw, height);

    // Clock face
    const clockSize = Math.min(60, pw * 0.5);
    const clockX = px + (pw - clockSize) / 2;
    const clockY = py + 50;

    this.platformGraphics.fillStyle(0xfffff0);
    this.platformGraphics.fillCircle(clockX + clockSize / 2, clockY + clockSize / 2, clockSize / 2);
    this.platformGraphics.fillStyle(colors.accent);
    this.platformGraphics.fillCircle(clockX + clockSize / 2, clockY + clockSize / 2, clockSize / 2 - 4);
    this.platformGraphics.fillStyle(0xfffff0);
    this.platformGraphics.fillCircle(clockX + clockSize / 2, clockY + clockSize / 2, clockSize / 2 - 8);

    // Clock hands
    this.platformGraphics.fillStyle(0x333333);
    this.platformGraphics.fillRect(clockX + clockSize / 2 - 2, clockY + clockSize / 2 - 20, 4, 22);
    this.platformGraphics.fillRect(clockX + clockSize / 2, clockY + clockSize / 2 - 2, 15, 4);

    // Windows below clock
    this.drawWindows(px, py + clockSize + 60, pw, height - clockSize - 60, colors.accent, worldX);
  }

  private drawHotel(px: number, py: number, pw: number, height: number, colors: { roof: number; body: number; accent: number }, hotelIndex: number, textIndex: number, worldX: number = 0): void {
    // Rooftop
    this.platformGraphics.fillStyle(colors.roof);
    this.platformGraphics.fillRect(px, py, pw, 25);

    // Snow on rooftop
    this.platformGraphics.fillStyle(0xffffff);
    for (let sx = 0; sx < pw; sx += 12) {
      this.platformGraphics.fillCircle(px + sx + 6, py, 8);
    }
    this.platformGraphics.fillRect(px, py - 4, pw, 8);

    // Building body
    this.platformGraphics.fillStyle(colors.body);
    this.platformGraphics.fillRect(px, py + 25, pw, height);

    // Large awning-style sign that covers top row of windows
    const awningWidth = Math.min(pw - 20, pw * 0.95);
    const awningX = px + (pw - awningWidth) / 2;
    const awningHeight = 80;
    const awningY = py + 30;

    // Get awning colors based on hotel index
    const awningColors = this.hotelAwningColors[hotelIndex % this.hotelAwningColors.length];

    // Awning frame
    this.platformGraphics.fillStyle(awningColors.frame);
    this.platformGraphics.fillRect(awningX, awningY, awningWidth, awningHeight);

    // Awning face
    this.platformGraphics.fillStyle(awningColors.face);
    this.platformGraphics.fillRect(awningX + 4, awningY + 4, awningWidth - 8, awningHeight - 8);

    // Awning stripes
    this.platformGraphics.fillStyle(awningColors.stripe);
    for (let stripe = 0; stripe < 3; stripe++) {
      this.platformGraphics.fillRect(awningX + 4, awningY + 4 + stripe * 25, awningWidth - 8, 3);
    }

    // Hotel sign text
    const hotelName = this.hotelNames[hotelIndex % this.hotelNames.length];
    const fontStyle = this.hotelFonts[hotelIndex % this.hotelFonts.length];

    // Get or create text object
    while (this.hotelSignTexts.length <= textIndex) {
      const newText = this.add.text(0, 0, '', {
        fontSize: '32px',
        color: '#ffffff',
        align: 'center',
      });
      newText.setDepth(10); // Above buildings
      this.hotelSignTexts.push(newText);
    }

    const signText = this.hotelSignTexts[textIndex];
    signText.setText(hotelName);
    signText.setStyle({
      fontFamily: fontStyle.family,
      fontStyle: fontStyle.style,
      fontSize: '32px',
      color: '#ffffff',
      stroke: '#000000',
      strokeThickness: 3,
    });
    signText.setPosition(awningX + awningWidth / 2, awningY + awningHeight / 2);
    signText.setOrigin(0.5, 0.5);
    signText.setVisible(true);

    // Windows - start below the awning
    this.drawWindows(px, py + 25 + awningHeight + 10, pw, height - awningHeight - 10, colors.accent, worldX);
  }

  private drawBillboard(px: number, py: number, pw: number, height: number, colors: { roof: number; body: number; accent: number }, bannerIndex: number, spriteIndex: number): void {
    // Large billboard with 16:9 aspect ratio
    // pw is the platform width which becomes the billboard width
    const billboardWidth = Math.max(pw, 400); // Minimum 400px wide
    const billboardHeight = Math.round(billboardWidth * 9 / 16); // 16:9 aspect ratio
    const billboardX = px + (pw - billboardWidth) / 2; // Center billboard over platform

    // Billboard sits above the bottom platform, with walkable top
    const billboardBottom = py; // Bottom platform is at py
    const billboardTop = py - billboardHeight - 40; // Top of billboard (with gap for top walkway)

    // Support poles - thick industrial style
    const poleWidth = 40;
    const poleSpacing = billboardWidth * 0.3;
    this.platformGraphics.fillStyle(0x555555);
    // Left pole
    this.platformGraphics.fillRect(billboardX + poleSpacing - poleWidth / 2, billboardBottom, poleWidth, height);
    // Right pole
    this.platformGraphics.fillRect(billboardX + billboardWidth - poleSpacing - poleWidth / 2, billboardBottom, poleWidth, height);

    // Pole cross braces
    this.platformGraphics.fillStyle(0x444444);
    this.platformGraphics.fillRect(billboardX + poleSpacing, billboardBottom + 80, billboardWidth - poleSpacing * 2, 10);
    this.platformGraphics.fillRect(billboardX + poleSpacing, billboardBottom + 200, billboardWidth - poleSpacing * 2, 10);

    // Billboard backing - large dark frame
    this.platformGraphics.fillStyle(0x1a1a1a);
    this.platformGraphics.fillRect(billboardX - 8, billboardTop + 35, billboardWidth + 16, billboardHeight + 16);

    // Billboard frame - metallic border
    this.platformGraphics.fillStyle(0x555555);
    this.platformGraphics.fillRect(billboardX - 4, billboardTop + 39, billboardWidth + 8, billboardHeight + 8);

    // Billboard face background (in case image doesn't cover)
    this.platformGraphics.fillStyle(0x333333);
    this.platformGraphics.fillRect(billboardX, billboardTop + 43, billboardWidth, billboardHeight);

    // Get or create billboard sprite for the banner image
    const bannerName = this.bannerImages[bannerIndex % this.bannerImages.length];
    const textureKey = `banner-${bannerName}`;

    while (this.billboardSprites.length <= spriteIndex) {
      const newSprite = this.add.image(0, 0, textureKey);
      newSprite.setDepth(15); // Above buildings but below player
      this.billboardSprites.push(newSprite);
    }

    const sprite = this.billboardSprites[spriteIndex];
    sprite.setTexture(textureKey);
    sprite.setVisible(true);

    // Scale the banner to fill the billboard face area (cover, not contain)
    const faceWidth = billboardWidth - 8;
    const faceHeight = billboardHeight - 8;
    const scaleX = faceWidth / sprite.width;
    const scaleY = faceHeight / sprite.height;
    const bannerScale = Math.max(scaleX, scaleY); // Use max to cover the area

    sprite.setScale(bannerScale);
    sprite.setPosition(
      billboardX + billboardWidth / 2,
      billboardTop + 43 + billboardHeight / 2
    );

    // TOP WALKWAY - walkable platform on top of the billboard
    const topWalkwayY = billboardTop + 30;
    this.platformGraphics.fillStyle(0x654321); // Wood/metal walkway
    this.platformGraphics.fillRect(billboardX - 20, topWalkwayY, billboardWidth + 40, 12);

    // Railing on top walkway
    this.platformGraphics.fillStyle(0x777777);
    this.platformGraphics.fillRect(billboardX - 20, topWalkwayY - 25, 4, 25);
    this.platformGraphics.fillRect(billboardX + billboardWidth + 16, topWalkwayY - 25, 4, 25);
    this.platformGraphics.fillRect(billboardX - 20, topWalkwayY - 25, billboardWidth + 40, 4);

    // Snow on top walkway
    this.platformGraphics.fillStyle(0xffffff);
    for (let sx = 0; sx < billboardWidth + 40; sx += 15) {
      this.platformGraphics.fillCircle(billboardX - 20 + sx + 7, topWalkwayY - 2, 7);
    }
    this.platformGraphics.fillRect(billboardX - 20, topWalkwayY - 5, billboardWidth + 40, 7);

    // BOTTOM WALKWAY - the original platform surface
    this.platformGraphics.fillStyle(0x654321);
    this.platformGraphics.fillRect(px - 20, py, pw + 40, 15);

    // Snow on bottom platform
    this.platformGraphics.fillStyle(0xffffff);
    for (let sx = 0; sx < pw + 40; sx += 12) {
      this.platformGraphics.fillCircle(px - 20 + sx + 6, py, 8);
    }
    this.platformGraphics.fillRect(px - 20, py - 4, pw + 40, 8);

    // Safety lights on billboard corners (blinking effect based on position)
    this.platformGraphics.fillStyle(0xff3333);
    this.platformGraphics.fillCircle(billboardX - 4, billboardTop + 43, 6);
    this.platformGraphics.fillCircle(billboardX + billboardWidth + 4, billboardTop + 43, 6);
  }

  private drawTrain(px: number, py: number, pw: number, height: number, textIndex: number): void {
    const trainHeight = 100; // Much taller train cars
    const trainTop = py;

    // Bridge structure underneath - metal trestle style
    this.platformGraphics.fillStyle(0x3a3a3a);

    // Main bridge beam
    this.platformGraphics.fillRect(px, trainTop + trainHeight, pw, 20);

    // Diagonal trestle supports
    const supportSpacing = 120;
    for (let sx = px; sx < px + pw; sx += supportSpacing) {
      // Vertical pillars
      this.platformGraphics.fillStyle(0x4a4a4a);
      this.platformGraphics.fillRect(sx, trainTop + trainHeight, 15, height);
      this.platformGraphics.fillRect(sx + supportSpacing - 15, trainTop + trainHeight, 15, height);

      // Cross braces (X pattern)
      this.platformGraphics.fillStyle(0x3a3a3a);
      // Draw diagonal lines as thin rectangles
      const braceHeight = 200;
      for (let by = trainTop + trainHeight + 20; by < trainTop + trainHeight + height - braceHeight; by += braceHeight + 40) {
        // Left-to-right diagonal
        this.platformGraphics.fillRect(sx + 5, by, supportSpacing - 10, 8);
        this.platformGraphics.fillRect(sx + 5, by + braceHeight / 2, supportSpacing - 10, 8);
      }
    }

    // Rails on top of bridge
    this.platformGraphics.fillStyle(0x555555);
    this.platformGraphics.fillRect(px, trainTop + trainHeight - 8, pw, 8);
    // Rail tracks
    this.platformGraphics.fillStyle(0x777777);
    this.platformGraphics.fillRect(px, trainTop + trainHeight - 10, pw, 4);
    this.platformGraphics.fillRect(px, trainTop + trainHeight - 4, pw, 4);

    // Train cars - multiple cars along the length
    const carLength = 200;
    const carGap = 15;
    let carX = px + 20;

    while (carX + carLength < px + pw - 20) {
      // Train car body - red/maroon freight car
      this.platformGraphics.fillStyle(0x8b2500);
      this.platformGraphics.fillRect(carX, trainTop, carLength, trainHeight - 10);

      // Car roof
      this.platformGraphics.fillStyle(0x5a1a00);
      this.platformGraphics.fillRect(carX, trainTop, carLength, 20);

      // Snow on car roof
      this.platformGraphics.fillStyle(0xffffff);
      this.platformGraphics.fillRect(carX + 5, trainTop - 5, carLength - 10, 10);

      // Car details - door
      this.platformGraphics.fillStyle(0x6b1a00);
      this.platformGraphics.fillRect(carX + carLength / 2 - 30, trainTop + 25, 60, 65);
      this.platformGraphics.fillStyle(0x4a1000);
      this.platformGraphics.fillRect(carX + carLength / 2 - 25, trainTop + 30, 50, 55);

      // Side windows/vents
      this.platformGraphics.fillStyle(0x333333);
      this.platformGraphics.fillRect(carX + 20, trainTop + 35, 35, 25);
      this.platformGraphics.fillRect(carX + carLength - 55, trainTop + 35, 35, 25);

      // Wheel assemblies (bogies)
      this.platformGraphics.fillStyle(0x222222);
      // Front bogie
      this.platformGraphics.fillRect(carX + 15, trainTop + trainHeight - 15, 50, 12);
      this.platformGraphics.fillStyle(0x111111);
      this.platformGraphics.fillCircle(carX + 30, trainTop + trainHeight - 5, 12);
      this.platformGraphics.fillCircle(carX + 50, trainTop + trainHeight - 5, 12);
      // Rear bogie
      this.platformGraphics.fillStyle(0x222222);
      this.platformGraphics.fillRect(carX + carLength - 65, trainTop + trainHeight - 15, 50, 12);
      this.platformGraphics.fillStyle(0x111111);
      this.platformGraphics.fillCircle(carX + carLength - 50, trainTop + trainHeight - 5, 12);
      this.platformGraphics.fillCircle(carX + carLength - 30, trainTop + trainHeight - 5, 12);

      // Wheel highlights
      this.platformGraphics.fillStyle(0x444444);
      this.platformGraphics.fillCircle(carX + 30, trainTop + trainHeight - 5, 5);
      this.platformGraphics.fillCircle(carX + 50, trainTop + trainHeight - 5, 5);
      this.platformGraphics.fillCircle(carX + carLength - 50, trainTop + trainHeight - 5, 5);
      this.platformGraphics.fillCircle(carX + carLength - 30, trainTop + trainHeight - 5, 5);

      carX += carLength + carGap;
    }

    // Platform surface (running surface on top of train)
    this.platformGraphics.fillStyle(0x654321);
    this.platformGraphics.fillRect(px, trainTop, pw, 8);

    // Snow on top
    this.platformGraphics.fillStyle(0xffffff);
    for (let sx = px; sx < px + pw; sx += 15) {
      this.platformGraphics.fillCircle(sx + 7, trainTop - 2, 6);
    }
    this.platformGraphics.fillRect(px, trainTop - 4, pw, 6);

    // "Merry Christmas!" banner in the middle of the train
    const bannerWidth = 300;
    const bannerHeight = 60;
    const bannerX = px + pw / 2 - bannerWidth / 2;
    const bannerY = trainTop + 20;

    // Banner background - festive red with green border
    this.platformGraphics.fillStyle(0x006600);
    this.platformGraphics.fillRect(bannerX - 5, bannerY - 5, bannerWidth + 10, bannerHeight + 10);
    this.platformGraphics.fillStyle(0xcc0000);
    this.platformGraphics.fillRect(bannerX, bannerY, bannerWidth, bannerHeight);

    // Decorative corners
    this.platformGraphics.fillStyle(0xffdd00);
    this.platformGraphics.fillCircle(bannerX, bannerY, 8);
    this.platformGraphics.fillCircle(bannerX + bannerWidth, bannerY, 8);
    this.platformGraphics.fillCircle(bannerX, bannerY + bannerHeight, 8);
    this.platformGraphics.fillCircle(bannerX + bannerWidth, bannerY + bannerHeight, 8);

    // Get or create text object for this train
    while (this.trainSignTexts.length <= textIndex) {
      const newText = this.add.text(0, 0, 'Merry Christmas!', {
        fontSize: '28px',
        fontFamily: 'Georgia, serif',
        fontStyle: 'bold italic',
        color: '#ffffff',
        stroke: '#004400',
        strokeThickness: 3,
      });
      newText.setDepth(10);
      this.trainSignTexts.push(newText);
    }

    const signText = this.trainSignTexts[textIndex];
    signText.setPosition(bannerX + bannerWidth / 2, bannerY + bannerHeight / 2);
    signText.setOrigin(0.5, 0.5);
    signText.setVisible(true);
  }

  private drawWindows(px: number, py: number, pw: number, height: number, accentColor: number, worldX: number = 0): void {
    const windowWidth = 70;
    const windowHeight = 90;
    const windowSpacingX = 100;
    const windowSpacingY = 120;
    const windowMargin = 30;

    const windowsPerRow = Math.floor((pw - windowMargin * 2) / windowSpacingX);
    // Limit window rows on low quality - only render visible rows
    const maxRows = this.qualityLevel === 'low' ? 4 : (this.qualityLevel === 'medium' ? 8 : Math.floor(height / windowSpacingY));
    const windowRows = Math.min(Math.floor(height / windowSpacingY), maxRows);

    if (windowsPerRow <= 0) return;

    const totalWindowsWidth = windowsPerRow * windowSpacingX - (windowSpacingX - windowWidth);
    const windowStartX = px + (pw - totalWindowsWidth) / 2;

    for (let row = 0; row < windowRows; row++) {
      for (let col = 0; col < windowsPerRow; col++) {
        const wx = windowStartX + col * windowSpacingX;
        const wy = py + 10 + row * windowSpacingY;

        // Skip windows that are off screen vertically
        if (wy > this.scale.height + 100 || wy + windowHeight < -100) {
          continue;
        }

        // On low quality, skip decorative window details
        if (this.qualityLevel === 'low') {
          // Simple lit window
          this.platformGraphics.fillStyle(0xffa500);
          this.platformGraphics.fillRect(wx, wy, windowWidth, windowHeight);
          // Simple frame
          this.platformGraphics.fillStyle(accentColor);
          this.platformGraphics.fillRect(wx + windowWidth / 2 - 2, wy, 4, windowHeight);
          continue;
        }

        // Deterministic "random" based on world position (not screen position) for consistent appearance
        // ~1 in 12 windows (~8%) are special, rest are normal lit
        const seed = Math.abs(Math.floor(worldX + col * 17 + row * 31)) % 120;

        if (seed < 2) {
          // Dark/off window (~2%)
          this.platformGraphics.fillStyle(0x222233);
          this.platformGraphics.fillRect(wx, wy, windowWidth, windowHeight);
          this.platformGraphics.fillStyle(0x333344);
          this.platformGraphics.fillRect(wx + 2, wy + 2, windowWidth / 2 - 2, windowHeight / 2 - 2);
        } else if (seed < 5 && this.qualityLevel === 'high') {
          // Christmas tree window (~2.5%) - only on high quality
          this.platformGraphics.fillStyle(0xffa500);
          this.platformGraphics.fillRect(wx, wy, windowWidth, windowHeight);
          // Tree
          this.platformGraphics.fillStyle(0x006600);
          this.platformGraphics.fillTriangle(
            wx + windowWidth / 2, wy + 15,
            wx + 12, wy + windowHeight - 20,
            wx + windowWidth - 12, wy + windowHeight - 20
          );
          // Tree trunk
          this.platformGraphics.fillStyle(0x654321);
          this.platformGraphics.fillRect(wx + windowWidth / 2 - 5, wy + windowHeight - 20, 10, 12);
          // Star on top
          this.platformGraphics.fillStyle(0xffff00);
          this.platformGraphics.fillCircle(wx + windowWidth / 2, wy + 18, 5);
          // Ornaments
          this.platformGraphics.fillStyle(0xff0000);
          this.platformGraphics.fillCircle(wx + windowWidth / 2 - 12, wy + 45, 4);
          this.platformGraphics.fillStyle(0x0000ff);
          this.platformGraphics.fillCircle(wx + windowWidth / 2 + 10, wy + 55, 4);
          this.platformGraphics.fillStyle(0xff00ff);
          this.platformGraphics.fillCircle(wx + windowWidth / 2 - 5, wy + 65, 4);
        } else if (seed < 8 && this.qualityLevel === 'high') {
          // Christmas lights window (~2.5%) - only on high quality
          this.platformGraphics.fillStyle(0xffa500);
          this.platformGraphics.fillRect(wx, wy, windowWidth, windowHeight);
          this.platformGraphics.fillStyle(0xffcc00);
          this.platformGraphics.fillRect(wx + 2, wy + 2, windowWidth / 2 - 2, windowHeight / 2 - 2);
          // String of lights across top
          this.platformGraphics.fillStyle(0x333333);
          this.platformGraphics.fillRect(wx + 5, wy + 10, windowWidth - 10, 2);
          // Colorful bulbs
          const colors = [0xff0000, 0x00ff00, 0x0000ff, 0xffff00, 0xff00ff];
          for (let i = 0; i < 5; i++) {
            this.platformGraphics.fillStyle(colors[i]);
            this.platformGraphics.fillCircle(wx + 12 + i * 12, wy + 12, 4);
          }
          // Lights around window frame
          for (let i = 0; i < 6; i++) {
            this.platformGraphics.fillStyle(colors[i % 5]);
            this.platformGraphics.fillCircle(wx + 5, wy + 20 + i * 12, 3);
            this.platformGraphics.fillCircle(wx + windowWidth - 5, wy + 20 + i * 12, 3);
          }
        } else if (seed < 10 && this.qualityLevel === 'high') {
          // Snowflake window (~2%) - only on high quality
          this.platformGraphics.fillStyle(0x3366aa);
          this.platformGraphics.fillRect(wx, wy, windowWidth, windowHeight);
          this.platformGraphics.fillStyle(0x4477bb);
          this.platformGraphics.fillRect(wx + 2, wy + 2, windowWidth / 2 - 2, windowHeight / 2 - 2);
          // Snowflakes
          this.platformGraphics.fillStyle(0xffffff);
          // Center snowflake
          const cx = wx + windowWidth / 2;
          const cy = wy + windowHeight / 2;
          this.platformGraphics.fillRect(cx - 12, cy - 1, 24, 2);
          this.platformGraphics.fillRect(cx - 1, cy - 12, 2, 24);
          this.platformGraphics.fillRect(cx - 8, cy - 8, 2, 2);
          this.platformGraphics.fillRect(cx + 6, cy - 8, 2, 2);
          this.platformGraphics.fillRect(cx - 8, cy + 6, 2, 2);
          this.platformGraphics.fillRect(cx + 6, cy + 6, 2, 2);
          // Small snowflakes
          this.platformGraphics.fillCircle(wx + 15, wy + 20, 3);
          this.platformGraphics.fillCircle(wx + windowWidth - 15, wy + 25, 2);
          this.platformGraphics.fillCircle(wx + 20, wy + windowHeight - 20, 2);
        } else {
          // Normal lit window (~92%)
          this.platformGraphics.fillStyle(0xffa500);
          this.platformGraphics.fillRect(wx, wy, windowWidth, windowHeight);
          this.platformGraphics.fillStyle(0xffcc00);
          this.platformGraphics.fillRect(wx + 2, wy + 2, windowWidth / 2 - 2, windowHeight / 2 - 2);
        }

        // Window frame/cross (for all windows)
        this.platformGraphics.fillStyle(accentColor);
        this.platformGraphics.fillRect(wx + windowWidth / 2 - 2, wy, 4, windowHeight);
        this.platformGraphics.fillRect(wx, wy + windowHeight / 2 - 2, windowWidth, 4);
      }
    }
  }

  private drawResidentialWindows(px: number, py: number, pw: number, height: number, accentColor: number, worldX: number = 0): void {
    const windowWidth = 50;
    const windowHeight = 70;
    const windowSpacingX = 75;
    const windowSpacingY = 100;
    const windowMargin = 25;

    const windowsPerRow = Math.floor((pw - windowMargin * 2) / windowSpacingX);
    // Limit window rows on low quality
    const maxRows = this.qualityLevel === 'low' ? 4 : (this.qualityLevel === 'medium' ? 8 : Math.floor(height / windowSpacingY));
    const windowRows = Math.min(Math.floor(height / windowSpacingY), maxRows);

    if (windowsPerRow <= 0) return;

    const totalWindowsWidth = windowsPerRow * windowSpacingX - (windowSpacingX - windowWidth);
    const windowStartX = px + (pw - totalWindowsWidth) / 2;

    for (let row = 0; row < windowRows; row++) {
      for (let col = 0; col < windowsPerRow; col++) {
        const wx = windowStartX + col * windowSpacingX;
        const wy = py + 15 + row * windowSpacingY;

        // Skip windows that are off screen vertically
        if (wy > this.scale.height + 100 || wy + windowHeight < -100) {
          continue;
        }

        // On low quality, simple windows only
        if (this.qualityLevel === 'low') {
          this.platformGraphics.fillStyle(0xffdd77);
          this.platformGraphics.fillRect(wx, wy, windowWidth, windowHeight);
          this.platformGraphics.fillStyle(accentColor);
          this.platformGraphics.fillRect(wx + windowWidth / 2 - 1, wy, 2, windowHeight);
          continue;
        }

        // Deterministic "random" based on world position (not screen position) for consistent appearance
        // ~1 in 12 windows (~8%) are special, rest are normal lit
        const seed = Math.abs(Math.floor(worldX + col * 13 + row * 29)) % 120;

        if (seed < 3) {
          // Dark window (~2.5%)
          this.platformGraphics.fillStyle(0x222233);
          this.platformGraphics.fillRect(wx, wy, windowWidth, windowHeight);
        } else if (seed < 6 && this.qualityLevel === 'high') {
          // Christmas tree (~2.5%) - only on high quality
          this.platformGraphics.fillStyle(0xffdd77);
          this.platformGraphics.fillRect(wx, wy, windowWidth, windowHeight);
          // Small tree
          this.platformGraphics.fillStyle(0x006600);
          this.platformGraphics.fillTriangle(
            wx + windowWidth / 2, wy + 12,
            wx + 8, wy + windowHeight - 15,
            wx + windowWidth - 8, wy + windowHeight - 15
          );
          this.platformGraphics.fillStyle(0xffff00);
          this.platformGraphics.fillCircle(wx + windowWidth / 2, wy + 14, 4);
        } else if (seed < 10 && this.qualityLevel === 'high') {
          // Lights (~3%) - only on high quality
          this.platformGraphics.fillStyle(0xffdd77);
          this.platformGraphics.fillRect(wx, wy, windowWidth, windowHeight);
          const colors = [0xff0000, 0x00ff00, 0xffff00, 0x0000ff];
          for (let i = 0; i < 4; i++) {
            this.platformGraphics.fillStyle(colors[i]);
            this.platformGraphics.fillCircle(wx + 10 + i * 10, wy + 8, 3);
          }
        } else {
          // Normal warm window (~92%)
          this.platformGraphics.fillStyle(0xffdd77);
          this.platformGraphics.fillRect(wx, wy, windowWidth, windowHeight);
          this.platformGraphics.fillStyle(0xffeeaa);
          this.platformGraphics.fillRect(wx + 2, wy + 2, windowWidth - 4, windowHeight / 3);
        }

        // Window frame
        this.platformGraphics.fillStyle(accentColor);
        this.platformGraphics.fillRect(wx + windowWidth / 2 - 1, wy, 2, windowHeight);
      }
    }
  }
}
