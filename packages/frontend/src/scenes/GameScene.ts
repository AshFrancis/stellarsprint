import Phaser from 'phaser';
import {
  GameSimulation,
  Input,
  EMPTY_INPUT,
  hexToBytes,
  fromFixed,
  Constants,
} from '@santa-runner/simulation';
import { startRun, submitRun, getPlayerStats, type ReplayData } from '../api';
import { getConnectedPubkey, onWalletConnectionChange, isWalletConnected } from '../wallet';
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
  private aKey!: Phaser.Input.Keyboard.Key;
  private dKey!: Phaser.Input.Keyboard.Key;
  private sKey!: Phaser.Input.Keyboard.Key;

  // Graphics
  private playerSprite!: Phaser.GameObjects.Sprite;
  private stellarLogoSprite!: Phaser.GameObjects.Image;
  private platformGraphics!: Phaser.GameObjects.Graphics;
  private backgroundGraphics!: Phaser.GameObjects.Graphics;
  private glowGraphics!: Phaser.GameObjects.Graphics; // Glow effect around Santa
  private snowflakes: { x: number; y: number; speed: number; size: number }[] = [];
  private doubleJumpEffectTicks: number = 0; // Timer for double jump visual effect
  private lastJumpsRemaining: number = 2; // Track previous jumps to detect double jump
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
  // Sign tint colors for each hotel (matches hotelNames order)
  private readonly hotelSignColors = [
    0xaa2222, // Kalepail Place - red
    0x228844, // Tupui Tavern - green
    0x4466aa, // Hunters Hideout - blue
    0x8b4513, // Neshos Den - brown (saddle brown)
    0x6644aa, // Silence's Emporium - purple
    0x44aaaa, // Emir Daycare - teal
    0x1a1a1a, // Club Ernesto - black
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
  private isStarting: boolean = false; // Prevent double-starts during async seed fetch
  private deathX: number = 0;
  private deathY: number = 0;
  private deathVelocityX: number = 0;
  private deathVelocityY: number = 0;
  private frozenScrollX: number = 0;
  private personalBestAllTime: number = 0; // Track all-time personal best
  private personalBestThisEpoch: number = 0; // Track this epoch's personal best

  // Replay mode state
  private isReplaying: boolean = false;
  private replayInputs: Input[] = [];
  private replayIndex: number = 0;
  private replayPlayerName: string = '';
  private replayScore: number = 0;
  private replayText: Phaser.GameObjects.Text | null = null;

  // Santa speech bubble for messages
  private speechBubble: Phaser.GameObjects.Container | null = null;
  private speechBubbleTimer: number = 0;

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

    // Load Stellar logo for moon
    this.load.svg('stellar-logo', '/stellar-logo.svg', { width: 48, height: 40 });
  }

  create(): void {
    // Set up input
    this.cursors = this.input.keyboard!.createCursorKeys();
    this.spaceKey = this.input.keyboard!.addKey(Phaser.Input.Keyboard.KeyCodes.SPACE);
    this.wKey = this.input.keyboard!.addKey(Phaser.Input.Keyboard.KeyCodes.W);
    this.aKey = this.input.keyboard!.addKey(Phaser.Input.Keyboard.KeyCodes.A);
    this.dKey = this.input.keyboard!.addKey(Phaser.Input.Keyboard.KeyCodes.D);
    this.sKey = this.input.keyboard!.addKey(Phaser.Input.Keyboard.KeyCodes.S);

    // Create graphics objects (order matters for layering)
    // Background -> Buildings -> Glow -> Player (player in front)
    this.backgroundGraphics = this.add.graphics();
    this.platformGraphics = this.add.graphics();
    this.glowGraphics = this.add.graphics();
    this.glowGraphics.setDepth(99); // Just below player sprite
    this.glowGraphics.setBlendMode(Phaser.BlendModes.ADD); // Additive blending for glow effect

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

    // Stellar logo sprite for moon (will be positioned in drawStellarLogoOnMoon)
    this.stellarLogoSprite = this.add.image(0, 0, 'stellar-logo');
    this.stellarLogoSprite.setAlpha(0.25); // Subtle opacity
    this.stellarLogoSprite.setDepth(1); // Just above background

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

    // Background - darker for more atmospheric feel
    this.cameras.main.setBackgroundColor('#08080f');

    // Detect initial quality level based on device
    this.detectQualityLevel();

    // Start in idle state on tutorial roof
    this.enterIdleState();

    // Fetch player stats to show personal bests
    this.fetchPlayerStats();

    // Listen for wallet connection changes to refresh stats
    onWalletConnectionChange((pubkey) => {
      if (pubkey) {
        this.fetchPlayerStats();
      } else {
        // Wallet disconnected - clear PB display
        this.personalBestAllTime = 0;
        this.personalBestThisEpoch = 0;
        this.updatePBDisplay();
      }
    });

  }

  private async fetchPlayerStats(): Promise<void> {
    const pubkey = getConnectedPubkey();
    if (!pubkey) {
      this.updatePBDisplay();
      return;
    }

    try {
      const stats = await getPlayerStats(pubkey);
      if (stats) {
        this.personalBestAllTime = stats.personalBestAllTime;
        this.personalBestThisEpoch = stats.personalBestThisEpoch;
      }
      this.updatePBDisplay();
    } catch (err) {
      console.error('Failed to fetch player stats:', err);
      this.updatePBDisplay();
    }
  }

  private updatePBDisplay(): void {
    const pbEl = document.getElementById('pb-display');
    if (!pbEl) return;

    if (this.personalBestAllTime > 0 || this.personalBestThisEpoch > 0) {
      pbEl.innerHTML = `<span class="pb-label">PB:</span> <span class="pb-value">${this.personalBestAllTime.toLocaleString()}</span> <span class="pb-label">Epoch:</span> <span class="pb-value">${this.personalBestThisEpoch.toLocaleString()}</span>`;
    } else {
      pbEl.innerHTML = '';
    }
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
    this.isStarting = false;
    this.hasLeftTutorialRoof = false;

    // Play idle animation
    this.playerSprite.play('santa-idle');

    // Start hotel name counter at random position and clear assignments
    this.hotelNameCounter = Math.floor(Math.random() * this.hotelNames.length);
    this.hotelAssignments.clear();

    // Start banner counter at random position and clear assignments
    this.bannerCounter = Math.floor(Math.random() * this.bannerImages.length);
    this.bannerAssignments.clear();

    // Create a local simulation with random seed for idle display only
    // The real seed will be fetched from backend when user starts playing
    const randomSeed = new Uint8Array(16);
    crypto.getRandomValues(randomSeed);
    this.runId = '';
    this.seedHex = '';
    this.simulation = new GameSimulation({
      seed: randomSeed,
      tickRate: Constants.TICK_RATE,
    });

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

  async startGame(): Promise<void> {
    // Prevent double-starts
    if (this.isStarting) return;

    // Check if wallet is connected
    if (!isWalletConnected()) {
      this.showSpeechBubble('Connect your\nwallet first!');
      // Set isStarting briefly to prevent spam calls while key is held
      this.isStarting = true;
      setTimeout(() => {
        this.isStarting = false;
      }, 500);
      return;
    }

    this.isStarting = true;

    const DEV_MODE = false;

    try {
      if (DEV_MODE) {
        // Dev mode: use random local seed
        const randomSeed = new Uint8Array(16);
        crypto.getRandomValues(randomSeed);
        this.runId = 'dev-' + Date.now();
        this.seedHex = Array.from(randomSeed).map(b => b.toString(16).padStart(2, '0')).join('');

        this.simulation = new GameSimulation({
          seed: randomSeed,
          tickRate: Constants.TICK_RATE,
        });
      } else {
        // Fetch seed from backend NOW - this starts the server-side timer
        const pubkey = getConnectedPubkey();
        const { run_id, seed } = await startRun(pubkey || 'test_player', getDiscordName());
        this.runId = run_id;
        this.seedHex = seed;

        // Create new simulation with the real seed
        this.simulation = new GameSimulation({
          seed: hexToBytes(seed),
          tickRate: Constants.TICK_RATE,
        });
      }

      // Reset inputs for fresh run
      this.inputs = [];
      this.accumulator = 0;

      // Exit idle state
      this.isIdle = false;
      this.isRunning = true;
      this.isStarting = false;

      // Start walking animation
      this.playerSprite.play('santa-walk');

      console.log(`Started run ${this.runId}`);
    } catch (err) {
      console.error('Failed to start run:', err);
      // Keep isStarting true for a bit to prevent spam retries on held key
      setTimeout(() => {
        this.isStarting = false;
      }, 1000);
      // Stay in idle state if we can't get a seed
    }
  }

  /**
   * Start replay mode - plays back a recorded run
   */
  startReplay(replayData: ReplayData): void {
    // Reset any existing state
    this.isIdle = false;
    this.isRunning = false;
    this.isDying = false;
    this.isSubmitting = false;
    this.isStarting = false;

    // Set up replay state
    this.isReplaying = true;
    this.replayInputs = replayData.inputs;
    this.replayIndex = 0;
    this.replayPlayerName = replayData.discordName || `${replayData.pubkey.slice(0, 4)}...${replayData.pubkey.slice(-4)}`;
    this.replayScore = replayData.score;

    // Start hotel name counter at random position and clear assignments
    this.hotelNameCounter = Math.floor(Math.random() * this.hotelNames.length);
    this.hotelAssignments.clear();

    // Start banner counter at random position and clear assignments
    this.bannerCounter = Math.floor(Math.random() * this.bannerImages.length);
    this.bannerAssignments.clear();

    // Create simulation with the recorded seed
    this.simulation = new GameSimulation({
      seed: hexToBytes(replayData.seed),
      tickRate: Constants.TICK_RATE,
    });

    this.inputs = [];
    this.accumulator = 0;

    // Position camera based on simulation's initial player position
    const state = this.simulation.getState();
    const playerWorldY = fromFixed(state.player.y);
    this.cameraY = playerWorldY - this.scale.height / 3;
    this.cameraTargetY = this.cameraY;

    // Start walking animation
    this.playerSprite.play('santa-walk');

    // Create replay indicator text
    if (this.replayText) {
      this.replayText.destroy();
    }
    this.replayText = this.add.text(
      this.scale.width / 2,
      70,
      `REPLAY: ${this.replayPlayerName} - Score: ${this.replayScore.toLocaleString()}`,
      {
        fontSize: '24px',
        color: '#ffff00',
        align: 'center',
        fontStyle: 'bold',
        stroke: '#000000',
        strokeThickness: 3,
      }
    );
    this.replayText.setOrigin(0.5, 0);
    this.replayText.setDepth(250);
    this.replayText.setScrollFactor(0);

    console.log(`Started replay for ${this.replayPlayerName}, ${this.replayInputs.length} inputs`);
  }

  /**
   * End replay mode and return to idle state
   */
  private endReplay(): void {
    this.isReplaying = false;
    this.replayInputs = [];
    this.replayIndex = 0;

    if (this.replayText) {
      this.replayText.destroy();
      this.replayText = null;
    }

    // Show replay complete overlay
    const overlay = this.add.rectangle(
      this.scale.width / 2,
      this.scale.height / 2,
      this.scale.width,
      this.scale.height,
      0x000000,
      0.7
    );
    overlay.setDepth(200);

    const message = `Replay Complete!\n\n${this.replayPlayerName}\nScore: ${this.replayScore.toLocaleString()}\n\nPress any key to continue`;
    const text = this.add.text(
      this.scale.width / 2,
      this.scale.height / 2,
      message,
      {
        fontSize: '36px',
        color: '#ffffff',
        align: 'center',
        fontStyle: 'bold',
        stroke: '#000000',
        strokeThickness: 4,
      }
    );
    text.setOrigin(0.5);
    text.setDepth(201);

    // Return to idle on any key press
    const handleKey = () => {
      overlay.destroy();
      text.destroy();
      this.input.keyboard?.off('keydown', handleKey);
      // Set isStarting to prevent the same keypress from starting a game
      this.isStarting = true;
      this.enterIdleState();
      // Allow starting after key is released
      setTimeout(() => {
        this.isStarting = false;
      }, 300);
    };
    this.input.keyboard?.on('keydown', handleKey);
  }

  update(time: number, delta: number): void {
    // Adaptive quality adjustment
    this.adaptiveQualityCheck(delta);

    // Update speech bubble timer
    this.updateSpeechBubble(delta);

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

    // Handle replay mode
    if (this.isReplaying && this.simulation) {
      this.updateReplayMode(delta);
      return;
    }

    if (!this.isRunning || !this.simulation) return;

    // Fixed timestep accumulator
    this.accumulator += delta;

    while (this.accumulator >= this.tickMs) {
      this.accumulator -= this.tickMs;

      // Read input
      const input: Input = {
        left: this.cursors.left?.isDown || this.aKey.isDown,
        right: this.cursors.right?.isDown || this.dKey.isDown,
        jump: this.cursors.up?.isDown || this.spaceKey.isDown || this.wKey.isDown,
        slide: this.cursors.down?.isDown || this.sKey.isDown,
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
    // Check for input to start the game (space, right, up, d, w)
    const startPressed =
      this.spaceKey.isDown ||
      this.cursors.right?.isDown ||
      this.cursors.up?.isDown ||
      this.dKey.isDown ||
      this.wKey.isDown;

    if (startPressed && !this.isStarting) {
      this.startGame();
      return;
    }

    // Render the game world (same as gameplay, but simulation not ticking)
    if (this.simulation) {
      this.render();
    }
  }

  /**
   * Update replay mode - plays back recorded inputs
   */
  private updateReplayMode(delta: number): void {
    // Allow escape to exit replay early
    if (this.input.keyboard?.checkDown(this.input.keyboard.addKey('ESC'), 500)) {
      this.endReplay();
      return;
    }

    // Fixed timestep accumulator
    this.accumulator += delta;

    while (this.accumulator >= this.tickMs) {
      this.accumulator -= this.tickMs;

      // Get the next recorded input or empty if we've run out
      const input: Input = this.replayIndex < this.replayInputs.length
        ? this.replayInputs[this.replayIndex]
        : EMPTY_INPUT;

      this.replayIndex++;

      // Advance simulation with the recorded input
      const alive = this.simulation.tick(input);

      // If we've played all inputs or the player died, end the replay
      if (!alive || this.replayIndex >= this.replayInputs.length) {
        this.endReplay();
        return;
      }
    }

    // Smooth camera Y tracking
    const state = this.simulation.getState();
    const playerWorldY = fromFixed(state.player.y);

    // Target: keep player in upper third of screen
    this.cameraTargetY = playerWorldY - this.scale.height / 3;

    // Smooth interpolation with easing
    const lerpFactor = 1 - Math.pow(0.02, delta / 16.67);
    this.cameraY += (this.cameraTargetY - this.cameraY) * lerpFactor;

    // Update replay progress in the display
    if (this.replayText) {
      const currentScore = this.simulation.getScore();
      this.replayText.setText(`REPLAY: ${this.replayPlayerName} - Score: ${currentScore.toLocaleString()} / ${this.replayScore.toLocaleString()}`);
    }

    // Render current state
    this.render();
  }

  private drawRooftopSign(x: number, y: number, width: number, height: number, bgColor: number, worldX: number = 0): void {
    // Round all positions to prevent subpixel flickering
    x = Math.round(x);
    y = Math.round(y);
    width = Math.round(width);
    height = Math.round(height);
    const poleGap = 70; // Gap between sign and roof (sits on snow)
    const signY = Math.round(y - height - poleGap);

    // Calculate darker/lighter shades from bgColor
    const r = (bgColor >> 16) & 0xff;
    const g = (bgColor >> 8) & 0xff;
    const b = bgColor & 0xff;
    const shadowColor = ((Math.max(0, r - 40) << 16) | (Math.max(0, g - 40) << 8) | Math.max(0, b - 40));
    const highlightColor = ((Math.min(255, r + 30) << 16) | (Math.min(255, g + 30) << 8) | Math.min(255, b + 30));
    const darkShadow = ((Math.max(0, r - 70) << 16) | (Math.max(0, g - 70) << 8) | Math.max(0, b - 70));

    // Sign post (wooden pole with pixel art shading) - extends from sign down into snow
    const poleHeight = height + poleGap; // Sign height + gap, ending in middle of snow layer
    const poleCenterX = Math.round(x + width / 2);
    // Post shadow (left side dark)
    this.platformGraphics.fillStyle(0x2a1a10);
    this.platformGraphics.fillRect(poleCenterX - 10, signY, 4, poleHeight);
    // Post main
    this.platformGraphics.fillStyle(0x4a3728);
    this.platformGraphics.fillRect(poleCenterX - 6, signY, 12, poleHeight);
    // Post highlight (right side)
    this.platformGraphics.fillStyle(0x6a5748);
    this.platformGraphics.fillRect(poleCenterX + 4, signY, 4, poleHeight);

    // Sign board - pixel art frame
    // Outer dark border (shadow)
    this.platformGraphics.fillStyle(0x111111);
    this.platformGraphics.fillRect(x - 2, signY - 2, width + 4, height + 4);

    // Wood sign background - base wood color
    this.platformGraphics.fillStyle(0x5a4030);
    this.platformGraphics.fillRect(x, signY, width, height);

    // Wood grain - horizontal planks with variation
    // Use worldX for stable seed so pattern doesn't change as sign scrolls
    const seed = Math.abs(Math.floor(worldX * 0.1)) % 1000;
    const plankHeight = 12;
    const numPlanks = Math.ceil(height / plankHeight);

    for (let i = 0; i < numPlanks; i++) {
      const plankY = signY + i * plankHeight;
      const plankSeed = (seed + i * 37) % 100;

      // Skip if plank would start past sign bottom
      if (plankY >= signY + height - 4) continue;

      // Calculate actual plank height (clip to sign boundary)
      const actualPlankHeight = Math.min(plankHeight - 1, signY + height - 4 - plankY);
      if (actualPlankHeight <= 0) continue;

      // Vary plank colors slightly
      if (plankSeed < 30) {
        this.platformGraphics.fillStyle(0x4a3525); // Darker plank
      } else if (plankSeed < 60) {
        this.platformGraphics.fillStyle(0x5a4030); // Normal
      } else {
        this.platformGraphics.fillStyle(0x6a4a38); // Lighter plank
      }
      this.platformGraphics.fillRect(x + 2, plankY, width - 4, actualPlankHeight);

      // Wood grain lines within each plank (only if plank is tall enough)
      if (actualPlankHeight > 4) {
        this.platformGraphics.fillStyle(0x3a2818);
        // Grain line 1
        this.platformGraphics.fillRect(x + 6 + (plankSeed % 10), plankY + 3, Math.min(width - 20, 30 + (plankSeed % 20)), 1);
        // Grain line 2 (offset)
        if (plankSeed > 40 && actualPlankHeight > 8) {
          this.platformGraphics.fillRect(x + 20 + (plankSeed % 15), plankY + 7, Math.min(width - 40, 25 + (plankSeed % 15)), 1);
        }

        // Knot holes (occasional)
        if (plankSeed > 85 && actualPlankHeight > 6) {
          const knotX = x + 15 + (plankSeed % (Math.max(1, width - 40)));
          this.platformGraphics.fillStyle(0x2a1a10);
          this.platformGraphics.fillRect(knotX, plankY + 3, 5, 5);
          this.platformGraphics.fillStyle(0x3a2515);
          this.platformGraphics.fillRect(knotX + 1, plankY + 4, 3, 3);
        }
      }

      // Plank gap/shadow line (only if not at bottom edge)
      if (plankY + plankHeight < signY + height - 4) {
        this.platformGraphics.fillStyle(0x2a1a10);
        this.platformGraphics.fillRect(x + 2, plankY + plankHeight - 1, width - 4, 1);
      }
    }


    // Wood frame edges
    // Top edge highlight
    this.platformGraphics.fillStyle(0x7a5a48);
    this.platformGraphics.fillRect(x, signY, width, 2);
    this.platformGraphics.fillRect(x, signY, 2, height);

    // Bottom/right edge shadow
    this.platformGraphics.fillStyle(0x2a1a10);
    this.platformGraphics.fillRect(x, signY + height - 2, width, 2);
    this.platformGraphics.fillRect(x + width - 2, signY, 2, height);

    // Corner nails (pixel art style)
    this.platformGraphics.fillStyle(0x444444);
    this.platformGraphics.fillRect(x + 4, signY + 4, 4, 4);
    this.platformGraphics.fillRect(x + width - 8, signY + 4, 4, 4);
    this.platformGraphics.fillRect(x + 4, signY + height - 8, 4, 4);
    this.platformGraphics.fillRect(x + width - 8, signY + height - 8, 4, 4);
    this.platformGraphics.fillStyle(0x666666);
    this.platformGraphics.fillRect(x + 5, signY + 5, 2, 2);
    this.platformGraphics.fillRect(x + width - 7, signY + 5, 2, 2);
    this.platformGraphics.fillRect(x + 5, signY + height - 7, 2, 2);
    this.platformGraphics.fillRect(x + width - 7, signY + height - 7, 2, 2);

    // Organic snow on top of sign
    this.drawOrganicSnow(x - 5, signY, width + 10, worldX);
  }

  // Draw a wooden sign background with pixel art planks and wear (for hotel/building signs)
  // tintColor is optional - if provided, blends with wood color for colored signs
  private drawWoodenSignBackground(x: number, y: number, width: number, height: number, worldX: number, tintColor?: number): void {
    // Round all positions to prevent subpixel flickering
    x = Math.round(x);
    y = Math.round(y);
    width = Math.round(width);
    height = Math.round(height);

    // Helper to blend wood color with tint
    const blendWithTint = (woodColor: number, tint: number | undefined, amount: number = 0.5): number => {
      if (!tint) return woodColor;
      const wr = (woodColor >> 16) & 0xff;
      const wg = (woodColor >> 8) & 0xff;
      const wb = woodColor & 0xff;
      const tr = (tint >> 16) & 0xff;
      const tg = (tint >> 8) & 0xff;
      const tb = tint & 0xff;
      const r = Math.round(wr * (1 - amount) + tr * amount);
      const g = Math.round(wg * (1 - amount) + tg * amount);
      const b = Math.round(wb * (1 - amount) + tb * amount);
      return (r << 16) | (g << 8) | b;
    };

    // Base wood colors (will be tinted if tintColor provided)
    const baseColor = blendWithTint(0x5a4030, tintColor, 0.4);
    const darkColor = blendWithTint(0x4a3525, tintColor, 0.4);
    const lightColor = blendWithTint(0x6a4a38, tintColor, 0.4);
    const grainColor = blendWithTint(0x3a2818, tintColor, 0.3);
    const shadowColor = blendWithTint(0x2a1a10, tintColor, 0.3);
    const highlightColor = blendWithTint(0x7a5a48, tintColor, 0.3);

    // Outer dark border (shadow)
    this.platformGraphics.fillStyle(0x111111);
    this.platformGraphics.fillRect(x - 2, y - 2, width + 4, height + 4);

    // Wood sign background - base wood color
    this.platformGraphics.fillStyle(baseColor);
    this.platformGraphics.fillRect(x, y, width, height);

    // Wood grain - horizontal planks with variation
    // Use worldX for stable seed so pattern doesn't change as sign scrolls
    const seed = Math.abs(Math.floor(worldX * 0.1)) % 1000;
    const plankHeight = 14;
    const numPlanks = Math.ceil(height / plankHeight);

    for (let i = 0; i < numPlanks; i++) {
      const plankY = y + i * plankHeight;
      const plankSeed = (seed + i * 37) % 100;

      // Skip if plank would start past sign bottom
      if (plankY >= y + height - 4) continue;

      // Calculate actual plank height (clip to sign boundary)
      const actualPlankHeight = Math.min(plankHeight - 1, y + height - 4 - plankY);
      if (actualPlankHeight <= 0) continue;

      // Vary plank colors slightly
      if (plankSeed < 30) {
        this.platformGraphics.fillStyle(darkColor); // Darker plank
      } else if (plankSeed < 60) {
        this.platformGraphics.fillStyle(baseColor); // Normal
      } else {
        this.platformGraphics.fillStyle(lightColor); // Lighter plank
      }
      this.platformGraphics.fillRect(x + 2, plankY, width - 4, actualPlankHeight);

      // Wood grain lines within each plank (only if plank is tall enough)
      if (actualPlankHeight > 4) {
        this.platformGraphics.fillStyle(grainColor);
        // Grain line 1
        const grainLen1 = Math.min(width - 20, 30 + (plankSeed % 20));
        this.platformGraphics.fillRect(x + 6 + (plankSeed % 10), plankY + 3, grainLen1, 1);
        // Grain line 2 (offset)
        if (plankSeed > 40 && actualPlankHeight > 8) {
          const grainLen2 = Math.min(width - 40, 25 + (plankSeed % 15));
          this.platformGraphics.fillRect(x + 20 + (plankSeed % 15), plankY + 7, grainLen2, 1);
        }

        // Knot holes (occasional)
        if (plankSeed > 85 && actualPlankHeight > 6) {
          const knotX = x + 15 + (plankSeed % (Math.max(1, width - 40)));
          this.platformGraphics.fillStyle(shadowColor);
          this.platformGraphics.fillRect(knotX, plankY + 3, 5, 5);
          this.platformGraphics.fillStyle(grainColor);
          this.platformGraphics.fillRect(knotX + 1, plankY + 4, 3, 3);
        }
      }

      // Plank gap/shadow line (only if not at bottom edge)
      if (plankY + plankHeight < y + height - 4) {
        this.platformGraphics.fillStyle(shadowColor);
        this.platformGraphics.fillRect(x + 2, plankY + plankHeight - 1, width - 4, 1);
      }
    }

    // Wood frame edges
    // Top edge highlight
    this.platformGraphics.fillStyle(highlightColor);
    this.platformGraphics.fillRect(x, y, width, 2);
    this.platformGraphics.fillRect(x, y, 2, height);

    // Bottom/right edge shadow
    this.platformGraphics.fillStyle(shadowColor);
    this.platformGraphics.fillRect(x, y + height - 2, width, 2);
    this.platformGraphics.fillRect(x + width - 2, y, 2, height);

    // Corner nails (pixel art style)
    this.platformGraphics.fillStyle(0x444444);
    this.platformGraphics.fillRect(x + 4, y + 4, 4, 4);
    this.platformGraphics.fillRect(x + width - 8, y + 4, 4, 4);
    this.platformGraphics.fillRect(x + 4, y + height - 8, 4, 4);
    this.platformGraphics.fillRect(x + width - 8, y + height - 8, 4, 4);
    this.platformGraphics.fillStyle(0x666666);
    this.platformGraphics.fillRect(x + 5, y + 5, 2, 2);
    this.platformGraphics.fillRect(x + width - 7, y + 5, 2, 2);
    this.platformGraphics.fillRect(x + 5, y + height - 7, 2, 2);
    this.platformGraphics.fillRect(x + width - 7, y + height - 7, 2, 2);
  }

  // Draw tutorial signs on the platform during gameplay (signs are part of the world)
  // Draw a pixel art key/button icon
  private drawKeyIcon(x: number, y: number, width: number, height: number, label: string): void {
    // Round all positions to prevent subpixel flickering
    x = Math.round(x);
    y = Math.round(y);
    width = Math.round(width);
    height = Math.round(height);
    // Key shadow
    this.platformGraphics.fillStyle(0x222222);
    this.platformGraphics.fillRect(x + 2, y + 2, width, height);

    // Key base (dark)
    this.platformGraphics.fillStyle(0x333333);
    this.platformGraphics.fillRect(x, y, width, height);

    // Key face (lighter)
    this.platformGraphics.fillStyle(0x555555);
    this.platformGraphics.fillRect(x + 2, y + 2, width - 4, height - 6);

    // Key highlight (top edge)
    this.platformGraphics.fillStyle(0x777777);
    this.platformGraphics.fillRect(x + 2, y + 2, width - 4, 2);
    this.platformGraphics.fillRect(x + 2, y + 2, 2, height - 8);

    // Key bottom shadow
    this.platformGraphics.fillStyle(0x222222);
    this.platformGraphics.fillRect(x + 2, y + height - 4, width - 4, 2);
  }

  // Draw pixel art up arrow
  private drawUpArrow(x: number, y: number, size: number): void {
    x = Math.round(x);
    y = Math.round(y);
    const cx = Math.round(x + size / 2);
    this.platformGraphics.fillStyle(0xffffff);
    // Arrow point
    this.platformGraphics.fillRect(cx - 2, y + 4, 4, 2);
    this.platformGraphics.fillRect(cx - 4, y + 6, 8, 2);
    this.platformGraphics.fillRect(cx - 6, y + 8, 12, 2);
    // Arrow stem
    this.platformGraphics.fillRect(cx - 3, y + 10, 6, 8);
  }

  // Draw pixel art right arrow
  private drawRightArrow(x: number, y: number, size: number): void {
    x = Math.round(x);
    y = Math.round(y);
    const cy = Math.round(y + size / 2);
    this.platformGraphics.fillStyle(0xffffff);
    // Arrow stem
    this.platformGraphics.fillRect(x + 4, cy - 3, 8, 6);
    // Arrow point
    this.platformGraphics.fillRect(x + 12, cy - 5, 2, 10);
    this.platformGraphics.fillRect(x + 14, cy - 3, 2, 6);
    this.platformGraphics.fillRect(x + 16, cy - 1, 2, 2);
  }

  // Draw pixel art down arrow
  private drawDownArrow(x: number, y: number, size: number): void {
    x = Math.round(x);
    y = Math.round(y);
    const cx = Math.round(x + size / 2);
    this.platformGraphics.fillStyle(0xffffff);
    // Arrow stem
    this.platformGraphics.fillRect(cx - 3, y + 4, 6, 8);
    // Arrow point
    this.platformGraphics.fillRect(cx - 6, y + 12, 12, 2);
    this.platformGraphics.fillRect(cx - 4, y + 14, 8, 2);
    this.platformGraphics.fillRect(cx - 2, y + 16, 4, 2);
  }

  // Draw pixel art left arrow
  private drawLeftArrow(x: number, y: number, size: number): void {
    x = Math.round(x);
    y = Math.round(y);
    const cy = Math.round(y + size / 2);
    this.platformGraphics.fillStyle(0xffffff);
    // Arrow point
    this.platformGraphics.fillRect(x + 4, cy - 1, 2, 2);
    this.platformGraphics.fillRect(x + 6, cy - 3, 2, 6);
    this.platformGraphics.fillRect(x + 8, cy - 5, 2, 10);
    // Arrow stem
    this.platformGraphics.fillRect(x + 10, cy - 3, 8, 6);
  }

  private drawTutorialSignsOnPlatform(platformScreenX: number, roofY: number): void {
    // Sign definitions with custom drawing
    const signs = [
      { offsetX: 480, width: 140, height: 100, type: 'controls' },
      { offsetX: 720, width: 200, height: 75, type: 'double-jump' },
      { offsetX: 1000, width: 280, height: 75, type: 'happy-holidays' },
    ];

    let textIndex = 0;

    for (const sign of signs) {
      const signX = Math.round(platformScreenX + sign.offsetX);

      // Skip if sign is off screen
      if (signX + sign.width < -100 || signX > this.scale.width + 100) {
        continue;
      }

      const roundedRoofY = Math.round(roofY);
      const signY = roundedRoofY - sign.height - 70; // Match poleGap in drawRooftopSign

      // Draw the wooden sign background (use offsetX as stable worldX for consistent wood grain)
      this.drawRooftopSign(signX, roundedRoofY, sign.width, sign.height, 0x5a4030, sign.offsetX);

      // Draw custom content based on sign type
      if (sign.type === 'start') {
        // "SPACE" in rectangle + "or" + "D" in square
        const keysY = signY + 18;
        // SPACE key (wide)
        this.drawKeyIcon(signX + 15, keysY, 70, 24, 'SPACE');
        // "or" text drawn later
        // D key (square)
        this.drawKeyIcon(signX + 115, keysY, 28, 24, 'D');

        // Ensure text objects exist
        while (this.tutorialSignTexts.length <= textIndex + 2) {
          const t = this.add.text(0, 0, '', { fontSize: '12px', color: '#ffffff', fontFamily: '"Press Start 2P", monospace', fontStyle: 'bold', align: 'center' });
          t.setOrigin(0.5, 0.5);
          t.setDepth(50);
          this.tutorialSignTexts.push(t);
        }
        // SPACE label
        this.tutorialSignTexts[textIndex].setText('SPACE');
        this.tutorialSignTexts[textIndex].setStyle({ fontSize: '10px', color: '#ffffff', fontFamily: 'monospace', fontStyle: 'bold' });
        this.tutorialSignTexts[textIndex].setPosition(signX + 50, keysY + 12);
        this.tutorialSignTexts[textIndex].setVisible(true);
        textIndex++;
        // D label
        this.tutorialSignTexts[textIndex].setText('D');
        this.tutorialSignTexts[textIndex].setStyle({ fontSize: '14px', color: '#ffffff', fontFamily: 'monospace', fontStyle: 'bold' });
        this.tutorialSignTexts[textIndex].setPosition(signX + 129, keysY + 12);
        this.tutorialSignTexts[textIndex].setVisible(true);
        textIndex++;
        // START label
        this.tutorialSignTexts[textIndex].setText('START');
        this.tutorialSignTexts[textIndex].setStyle({ fontSize: '16px', color: '#ffdd44', fontFamily: 'monospace', fontStyle: 'bold' });
        this.tutorialSignTexts[textIndex].setPosition(signX + sign.width / 2, signY + sign.height - 18);
        this.tutorialSignTexts[textIndex].setVisible(true);
        textIndex++;

      } else if (sign.type === 'controls') {
        // All 4 arrow keys in a cross pattern with "CONTROLS" label
        const centerX = signX + sign.width / 2;
        const centerY = signY + sign.height / 2 - 8;
        const keySize = 24;
        const gap = 2;

        // Up arrow (top center)
        this.drawKeyIcon(centerX - keySize / 2, centerY - keySize - gap, keySize, keySize, '');
        this.drawUpArrow(centerX - keySize / 2, centerY - keySize - gap, keySize);

        // Left arrow (middle left)
        this.drawKeyIcon(centerX - keySize - gap - keySize / 2, centerY, keySize, keySize, '');
        this.drawLeftArrow(centerX - keySize - gap - keySize / 2, centerY, keySize);

        // Down arrow (middle center)
        this.drawKeyIcon(centerX - keySize / 2, centerY, keySize, keySize, '');
        this.drawDownArrow(centerX - keySize / 2, centerY, keySize);

        // Right arrow (middle right)
        this.drawKeyIcon(centerX + gap + keySize / 2, centerY, keySize, keySize, '');
        this.drawRightArrow(centerX + gap + keySize / 2, centerY, keySize);

        while (this.tutorialSignTexts.length <= textIndex) {
          const t = this.add.text(0, 0, '', { fontSize: '12px', color: '#ffffff', fontFamily: 'monospace', fontStyle: 'bold', align: 'center' });
          t.setOrigin(0.5, 0.5);
          t.setDepth(50);
          this.tutorialSignTexts.push(t);
        }
        // CONTROLS label - white with dark border, pixel art font
        this.tutorialSignTexts[textIndex].setText('CONTROLS');
        this.tutorialSignTexts[textIndex].setStyle({
          fontSize: '12px',
          color: '#ffffff',
          fontFamily: '"Press Start 2P", monospace',
          stroke: '#2a1a10',
          strokeThickness: 3,
        });
        this.tutorialSignTexts[textIndex].setPosition(Math.round(centerX), Math.round(signY + sign.height - 20));
        this.tutorialSignTexts[textIndex].setVisible(true);
        textIndex++;

      } else if (sign.type === 'double-jump') {
        // Simple text for double jump
        while (this.tutorialSignTexts.length <= textIndex + 1) {
          const t = this.add.text(0, 0, '', { fontSize: '12px', color: '#ffffff', fontFamily: 'monospace', fontStyle: 'bold', align: 'center' });
          t.setOrigin(0.5, 0.5);
          t.setDepth(50);
          this.tutorialSignTexts.push(t);
        }
        this.tutorialSignTexts[textIndex].setText('You can\ndouble-jump\ntoo!');
        this.tutorialSignTexts[textIndex].setStyle({
          fontSize: '10px',
          color: '#ffffff',
          fontFamily: '"Press Start 2P", monospace',
          stroke: '#2a1a10',
          strokeThickness: 3,
          align: 'center',
          lineSpacing: 4,
        });
        this.tutorialSignTexts[textIndex].setPosition(Math.round(signX + sign.width / 2), Math.round(signY + sign.height / 2));
        this.tutorialSignTexts[textIndex].setVisible(true);
        textIndex++;

      } else if (sign.type === 'dash') {
        // D key + Right arrow key, "DASH" below
        const keysY = signY + 16;
        // D key
        this.drawKeyIcon(signX + 20, keysY, 28, 24, 'D');
        // Right arrow key
        this.drawKeyIcon(signX + 62, keysY, 28, 24, '');
        this.drawRightArrow(signX + 62, keysY, 28);

        while (this.tutorialSignTexts.length <= textIndex + 2) {
          const t = this.add.text(0, 0, '', { fontSize: '12px', color: '#ffffff', fontFamily: 'monospace', fontStyle: 'bold', align: 'center' });
          t.setOrigin(0.5, 0.5);
          t.setDepth(50);
          this.tutorialSignTexts.push(t);
        }
        // D label
        this.tutorialSignTexts[textIndex].setText('D');
        this.tutorialSignTexts[textIndex].setStyle({ fontSize: '14px', color: '#ffffff', fontFamily: 'monospace', fontStyle: 'bold' });
        this.tutorialSignTexts[textIndex].setPosition(Math.round(signX + 34), Math.round(keysY + 12));
        this.tutorialSignTexts[textIndex].setVisible(true);
        textIndex++;
        // DASH label
        this.tutorialSignTexts[textIndex].setText('DASH');
        this.tutorialSignTexts[textIndex].setStyle({ fontSize: '18px', color: '#ffaa44', fontFamily: 'monospace', fontStyle: 'bold' });
        this.tutorialSignTexts[textIndex].setPosition(Math.round(signX + sign.width / 2), Math.round(signY + sign.height - 18));
        this.tutorialSignTexts[textIndex].setVisible(true);
        textIndex++;

      } else if (sign.type === 'go') {
        // GO! with arrow
        while (this.tutorialSignTexts.length <= textIndex) {
          const t = this.add.text(0, 0, '', { fontSize: '12px', color: '#ffffff', fontFamily: 'monospace', fontStyle: 'bold', align: 'center' });
          t.setOrigin(0.5, 0.5);
          t.setDepth(50);
          this.tutorialSignTexts.push(t);
        }
        this.tutorialSignTexts[textIndex].setText('GO!');
        this.tutorialSignTexts[textIndex].setStyle({ fontSize: '24px', color: '#ffff44', fontFamily: 'monospace', fontStyle: 'bold' });
        this.tutorialSignTexts[textIndex].setPosition(signX + sign.width / 2 - 10, signY + sign.height / 2);
        this.tutorialSignTexts[textIndex].setVisible(true);
        textIndex++;
        // Draw right arrow on sign
        this.drawRightArrow(signX + sign.width - 35, signY + sign.height / 2 - 10, 24);

      } else if (sign.type === 'happy-holidays') {
        // Happy Holidays Stellar Fam! message
        while (this.tutorialSignTexts.length <= textIndex) {
          const t = this.add.text(0, 0, '', { fontSize: '12px', color: '#ffffff', fontFamily: 'monospace', fontStyle: 'bold', align: 'center' });
          t.setOrigin(0.5, 0.5);
          t.setDepth(50);
          this.tutorialSignTexts.push(t);
        }
        this.tutorialSignTexts[textIndex].setText('Happy Holidays\nStellar Fam!');
        this.tutorialSignTexts[textIndex].setStyle({
          fontSize: '12px',
          color: '#ffffff',
          fontFamily: '"Press Start 2P", monospace',
          stroke: '#2a1a10',
          strokeThickness: 3,
          align: 'center',
          lineSpacing: 6,
        });
        this.tutorialSignTexts[textIndex].setPosition(Math.round(signX + sign.width / 2), Math.round(signY + sign.height / 2));
        this.tutorialSignTexts[textIndex].setVisible(true);
        textIndex++;
      }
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

    // Draw retro pixel art background with depth layers
    this.backgroundGraphics.clear();

    // Deep night sky with subtle gradient effect using horizontal bands
    const skyColors = [0x060610, 0x0a0a16, 0x0e0e1a, 0x12121e, 0x161622];
    const bandHeight = this.scale.height / skyColors.length;
    for (let i = 0; i < skyColors.length; i++) {
      this.backgroundGraphics.fillStyle(skyColors[i]);
      this.backgroundGraphics.fillRect(0, i * bandHeight, this.scale.width, bandHeight + 1);
    }

    // Stars - small pixel dots
    this.backgroundGraphics.fillStyle(0xffffff);
    const starPositions = [
      { x: 0.1, y: 0.08 }, { x: 0.25, y: 0.12 }, { x: 0.4, y: 0.05 }, { x: 0.55, y: 0.15 },
      { x: 0.7, y: 0.07 }, { x: 0.85, y: 0.11 }, { x: 0.15, y: 0.22 }, { x: 0.35, y: 0.18 },
      { x: 0.5, y: 0.25 }, { x: 0.65, y: 0.2 }, { x: 0.8, y: 0.16 }, { x: 0.92, y: 0.23 },
    ];
    for (const star of starPositions) {
      const sx = star.x * this.scale.width;
      const sy = star.y * this.scale.height;
      // Pixel-perfect stars (2x2 pixels)
      this.backgroundGraphics.fillRect(sx, sy, 2, 2);
    }
    // Dimmer stars
    this.backgroundGraphics.fillStyle(0x888899);
    const dimStars = [
      { x: 0.05, y: 0.15 }, { x: 0.18, y: 0.06 }, { x: 0.32, y: 0.25 }, { x: 0.48, y: 0.1 },
      { x: 0.62, y: 0.28 }, { x: 0.78, y: 0.04 }, { x: 0.88, y: 0.18 }, { x: 0.95, y: 0.08 },
    ];
    for (const star of dimStars) {
      this.backgroundGraphics.fillRect(star.x * this.scale.width, star.y * this.scale.height, 1, 1);
    }

    // Moon with retro pixel art style
    const moonX = this.scale.width - 70;
    const moonY = 50;
    // Moon glow (outer rings)
    this.backgroundGraphics.fillStyle(0x3a3a50);
    this.backgroundGraphics.fillCircle(moonX, moonY, 45);
    this.backgroundGraphics.fillStyle(0x4a4a60);
    this.backgroundGraphics.fillCircle(moonX, moonY, 38);
    // Moon body
    this.backgroundGraphics.fillStyle(0xe8e8d0);
    this.backgroundGraphics.fillCircle(moonX, moonY, 28);
    // Moon highlight
    this.backgroundGraphics.fillStyle(0xf5f5e8);
    this.backgroundGraphics.fillCircle(moonX - 5, moonY - 5, 20);
    // Subtle Stellar logo on the moon
    this.drawStellarLogoOnMoon(moonX, moonY);

    // FAR background layer - very dark silhouettes (parallax 0.05)
    const farParallaxX = scrollX * 0.05;
    const farSpacing = 400;
    const farNumBuildings = Math.ceil(this.scale.width / farSpacing) + 3;
    this.backgroundGraphics.fillStyle(0x15151f);
    for (let i = 0; i < farNumBuildings; i++) {
      const baseX = i * farSpacing;
      const offsetX = farParallaxX % farSpacing;
      const buildingX = baseX - offsetX;
      const buildingIndex = Math.floor((farParallaxX + baseX) / farSpacing);
      const buildingHeight = 150 + ((buildingIndex * 47) % 200);
      const buildingWidth = 180 + ((buildingIndex * 29) % 120);
      const baseY = this.scale.height * 0.45 + cameraOffsetY * 0.05;
      this.backgroundGraphics.fillRect(buildingX, baseY - buildingHeight, buildingWidth, buildingHeight + 800);
    }

    // MID background layer - darker silhouettes with slight detail (parallax 0.1)
    const midParallaxX = scrollX * 0.1;
    const midSpacing = 300;
    const midNumBuildings = Math.ceil(this.scale.width / midSpacing) + 3;
    for (let i = 0; i < midNumBuildings; i++) {
      const baseX = i * midSpacing;
      const offsetX = midParallaxX % midSpacing;
      const buildingX = baseX - offsetX;
      const buildingIndex = Math.floor((midParallaxX + baseX) / midSpacing);
      const buildingHeight = 180 + ((buildingIndex * 41) % 250);
      const buildingWidth = 140 + ((buildingIndex * 31) % 100);
      const baseY = this.scale.height * 0.5 + cameraOffsetY * 0.1;

      // Building body
      this.backgroundGraphics.fillStyle(0x1f1f2a);
      this.backgroundGraphics.fillRect(buildingX, baseY - buildingHeight, buildingWidth, buildingHeight + 800);

      // Simple window grid (dim orange lights) - extend all the way down
      this.backgroundGraphics.fillStyle(0x4a3520);
      const midMaxRows = Math.ceil((this.scale.height - (baseY - buildingHeight)) / 40);
      for (let wy = 0; wy < midMaxRows; wy++) {
        for (let wx = 0; wx < buildingWidth / 35; wx++) {
          const windowX = buildingX + 15 + wx * 35;
          // Skip windows that extend past building edge
          if (windowX + 12 > buildingX + buildingWidth - 10) continue;
          if ((buildingIndex + wx + wy) % 3 !== 0) { // Some windows dark
            this.backgroundGraphics.fillRect(
              windowX,
              baseY - buildingHeight + 20 + wy * 40,
              12, 16
            );
          }
        }
      }
    }

    // NEAR background layer - more detailed silhouettes (parallax 0.15)
    const nearParallaxX = scrollX * 0.15;
    const nearSpacing = 250;
    const nearNumBuildings = Math.ceil(this.scale.width / nearSpacing) + 3;
    for (let i = 0; i < nearNumBuildings; i++) {
      const baseX = i * nearSpacing;
      const offsetX = nearParallaxX % nearSpacing;
      const buildingX = baseX - offsetX;
      const buildingIndex = Math.floor((nearParallaxX + baseX) / nearSpacing);
      const buildingHeight = 200 + ((buildingIndex * 37) % 280);
      const buildingWidth = 120 + ((buildingIndex * 23) % 80);
      const baseY = this.scale.height * 0.55 + cameraOffsetY * 0.15;

      // Building shadow (left side)
      this.backgroundGraphics.fillStyle(0x1a1a25);
      this.backgroundGraphics.fillRect(buildingX, baseY - buildingHeight, 15, buildingHeight + 800);

      // Building body
      this.backgroundGraphics.fillStyle(0x252530);
      this.backgroundGraphics.fillRect(buildingX + 15, baseY - buildingHeight, buildingWidth - 15, buildingHeight + 800);

      // Window grid (warmer orange) - extend all the way down
      const nearMaxRows = Math.ceil((this.scale.height - (baseY - buildingHeight)) / 35);
      for (let wy = 0; wy < nearMaxRows; wy++) {
        for (let wx = 0; wx < (buildingWidth - 30) / 30; wx++) {
          const windowX = buildingX + 25 + wx * 30;
          // Skip windows that extend past building edge
          if (windowX + 14 > buildingX + buildingWidth - 10) continue;
          const lit = (buildingIndex + wx + wy * 2) % 4 !== 0;
          this.backgroundGraphics.fillStyle(lit ? 0x6b4420 : 0x1a1a25);
          this.backgroundGraphics.fillRect(
            windowX,
            baseY - buildingHeight + 15 + wy * 35,
            14, 20
          );
        }
      }
    }

    // Update and draw snowflakes (pixel-style squares instead of circles)
    // Snow blows left relative to Santa's speed (appears to rush past as he runs)
    // When idle, snow just drifts gently
    const playerVx = this.isIdle ? 0 : fromFixed(state.player.vx);
    const snowHorizontalSpeed = playerVx * 0.60; // Scale down the effect

    for (const flake of this.snowflakes) {
      flake.y += flake.speed;
      // Move snow left based on Santa's horizontal speed, plus gentle drift
      flake.x -= snowHorizontalSpeed + Math.sin(flake.y * 0.01) * 0.3;

      if (flake.y > this.scale.height) {
        flake.y = -5;
        flake.x = Math.random() * this.scale.width;
      }
      if (flake.x < 0) flake.x = this.scale.width;
      if (flake.x > this.scale.width) flake.x = 0;

      // Pixel-style snowflakes (squares)
      // Use same parallax as near background layer (0.15) so snow sits in that depth layer
      const size = Math.ceil(flake.size);
      this.backgroundGraphics.fillStyle(0xffffff);
      this.backgroundGraphics.fillRect(Math.floor(flake.x), Math.floor(flake.y + cameraOffsetY * 0.15), size, size);
    }

    // Player world position
    const playerWorldY = fromFixed(state.player.y);
    const playerHeight = fromFixed(Constants.PLAYER_HEIGHT);
    const playerWidth = fromFixed(Constants.PLAYER_WIDTH);

    // Player screen position - sprite center should be at left edge + half width
    const playerSpriteX = playerScreenX + playerWidth / 2;
    const playerSpriteY = playerWorldY + cameraOffsetY + playerHeight / 2;
    this.playerSprite.setPosition(playerSpriteX, playerSpriteY);

    // Flip Santa to face left briefly when slowdown starts (visual cue)
    const spriteScale = 3;
    const flipDuration = 24; // Only flip for first ~0.2 seconds (24 ticks at 120 tick rate)
    if (state.player.isSlowingDown && state.player.slowdownTicks > 45 - flipDuration) {
      this.playerSprite.setScale(-spriteScale, spriteScale); // Flip horizontally
    } else {
      this.playerSprite.setScale(spriteScale, spriteScale); // Normal facing right
    }

    // Draw warm glow effect around Santa
    this.glowGraphics.clear();
    this.drawSantaGlow(playerSpriteX, playerSpriteY);

    // Draw speed lines when dashing
    if (state.player.isDashing) {
      this.drawSpeedLines(playerSpriteX, playerSpriteY, state.player.dashTicks);
    }

    // Detect double jump (jumpsRemaining went from 1 to 0)
    if (state.player.jumpsRemaining === 0 && this.lastJumpsRemaining === 1) {
      this.doubleJumpEffectTicks = 15; // Show effect for ~0.125 seconds
    }
    this.lastJumpsRemaining = state.player.jumpsRemaining;

    // Draw double jump lines (diagonal down-left)
    if (this.doubleJumpEffectTicks > 0) {
      this.drawDoubleJumpLines(playerSpriteX, playerSpriteY, this.doubleJumpEffectTicks);
      this.doubleJumpEffectTicks--;
    }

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

    // Retro pixel art color palettes - darker, more saturated with highlight/shadow variants
    const colorPalettes = [
      { roof: 0x6b3a3a, body: 0x8b4545, shadow: 0x4a2525, highlight: 0xa55555, brick: 0x732d2d, mortar: 0x3d1c1c }, // Red brick
      { roof: 0x3a4a6b, body: 0x455580, shadow: 0x252d4a, highlight: 0x5565a0, brick: 0x2d3d73, mortar: 0x1c2540 }, // Blue brick
      { roof: 0x4a3a6b, body: 0x554580, shadow: 0x2d254a, highlight: 0x6555a0, brick: 0x3d2d73, mortar: 0x251c40 }, // Purple brick
      { roof: 0x3a5a4a, body: 0x456050, shadow: 0x253a2d, highlight: 0x558065, brick: 0x2d4a3d, mortar: 0x1c3025 }, // Green brick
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
        this.drawTrain(px, py, pw, buildingHeight, trainTextIndex++, worldX);
      } else if (buildingType === 'billboard') {
        // Billboard on thin support - assign sequential banners, remember assignment by platform x
        let bannerIndex = this.bannerAssignments.get(worldX);
        if (bannerIndex === undefined) {
          // New billboard - assign next banner in sequence
          bannerIndex = this.bannerCounter;
          this.bannerAssignments.set(worldX, bannerIndex);
          this.bannerCounter = (this.bannerCounter + 1) % this.bannerImages.length;
        }
        this.drawBillboard(px, py, pw, buildingHeight, colors, bannerIndex, billboardSpriteIndex++, worldX);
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

    // Draw retro pixel art background with depth layers (same as main render)
    this.backgroundGraphics.clear();

    // Deep night sky with subtle gradient effect using horizontal bands
    const skyColors = [0x060610, 0x0a0a16, 0x0e0e1a, 0x12121e, 0x161622];
    const bandHeight = this.scale.height / skyColors.length;
    for (let i = 0; i < skyColors.length; i++) {
      this.backgroundGraphics.fillStyle(skyColors[i]);
      this.backgroundGraphics.fillRect(0, i * bandHeight, this.scale.width, bandHeight + 1);
    }

    // Stars - small pixel dots
    this.backgroundGraphics.fillStyle(0xffffff);
    const starPositions = [
      { x: 0.1, y: 0.08 }, { x: 0.25, y: 0.12 }, { x: 0.4, y: 0.05 }, { x: 0.55, y: 0.15 },
      { x: 0.7, y: 0.07 }, { x: 0.85, y: 0.11 }, { x: 0.15, y: 0.22 }, { x: 0.35, y: 0.18 },
      { x: 0.5, y: 0.25 }, { x: 0.65, y: 0.2 }, { x: 0.8, y: 0.16 }, { x: 0.92, y: 0.23 },
    ];
    for (const star of starPositions) {
      const sx = star.x * this.scale.width;
      const sy = star.y * this.scale.height;
      this.backgroundGraphics.fillRect(sx, sy, 2, 2);
    }
    // Dimmer stars
    this.backgroundGraphics.fillStyle(0x888899);
    const dimStars = [
      { x: 0.05, y: 0.15 }, { x: 0.18, y: 0.06 }, { x: 0.32, y: 0.25 }, { x: 0.48, y: 0.1 },
      { x: 0.62, y: 0.28 }, { x: 0.78, y: 0.04 }, { x: 0.88, y: 0.18 }, { x: 0.95, y: 0.08 },
    ];
    for (const star of dimStars) {
      this.backgroundGraphics.fillRect(star.x * this.scale.width, star.y * this.scale.height, 1, 1);
    }

    // Moon with retro pixel art style
    const moonX = this.scale.width - 70;
    const moonY = 50;
    this.backgroundGraphics.fillStyle(0x3a3a50);
    this.backgroundGraphics.fillCircle(moonX, moonY, 45);
    this.backgroundGraphics.fillStyle(0x4a4a60);
    this.backgroundGraphics.fillCircle(moonX, moonY, 38);
    this.backgroundGraphics.fillStyle(0xe8e8d0);
    this.backgroundGraphics.fillCircle(moonX, moonY, 28);
    this.backgroundGraphics.fillStyle(0xf5f5e8);
    this.backgroundGraphics.fillCircle(moonX - 5, moonY - 5, 20);
    // Subtle Stellar logo on the moon
    this.drawStellarLogoOnMoon(moonX, moonY);
    this.backgroundGraphics.fillStyle(0xc8c8b0);
    this.backgroundGraphics.fillRect(moonX + 5, moonY + 8, 6, 6);
    this.backgroundGraphics.fillRect(moonX - 12, moonY + 3, 4, 4);
    this.backgroundGraphics.fillRect(moonX + 10, moonY - 8, 3, 3);

    // FAR background layer - very dark silhouettes (parallax 0.05)
    const farParallaxX = scrollX * 0.05;
    const farSpacing = 400;
    const farNumBuildings = Math.ceil(this.scale.width / farSpacing) + 3;
    this.backgroundGraphics.fillStyle(0x15151f);
    for (let i = 0; i < farNumBuildings; i++) {
      const baseX = i * farSpacing;
      const offsetX = farParallaxX % farSpacing;
      const buildingX = baseX - offsetX;
      const buildingIndex = Math.floor((farParallaxX + baseX) / farSpacing);
      const buildingHeight = 150 + ((buildingIndex * 47) % 200);
      const buildingWidth = 180 + ((buildingIndex * 29) % 120);
      const baseY = this.scale.height * 0.45 + cameraOffsetY * 0.05;
      this.backgroundGraphics.fillRect(buildingX, baseY - buildingHeight, buildingWidth, buildingHeight + 800);
    }

    // MID background layer - darker silhouettes with slight detail (parallax 0.1)
    const midParallaxX = scrollX * 0.1;
    const midSpacing = 300;
    const midNumBuildings = Math.ceil(this.scale.width / midSpacing) + 3;
    for (let i = 0; i < midNumBuildings; i++) {
      const baseX = i * midSpacing;
      const offsetX = midParallaxX % midSpacing;
      const buildingX = baseX - offsetX;
      const buildingIndex = Math.floor((midParallaxX + baseX) / midSpacing);
      const buildingHeight = 180 + ((buildingIndex * 41) % 250);
      const buildingWidth = 140 + ((buildingIndex * 31) % 100);
      const baseY = this.scale.height * 0.5 + cameraOffsetY * 0.1;

      this.backgroundGraphics.fillStyle(0x1f1f2a);
      this.backgroundGraphics.fillRect(buildingX, baseY - buildingHeight, buildingWidth, buildingHeight + 800);

      this.backgroundGraphics.fillStyle(0x4a3520);
      const midMaxRows = Math.ceil((this.scale.height - (baseY - buildingHeight)) / 40);
      for (let wy = 0; wy < midMaxRows; wy++) {
        for (let wx = 0; wx < buildingWidth / 35; wx++) {
          const windowX = buildingX + 15 + wx * 35;
          // Skip windows that extend past building edge
          if (windowX + 12 > buildingX + buildingWidth - 10) continue;
          if ((buildingIndex + wx + wy) % 3 !== 0) {
            this.backgroundGraphics.fillRect(
              windowX,
              baseY - buildingHeight + 20 + wy * 40,
              12, 16
            );
          }
        }
      }
    }

    // NEAR background layer - more detailed silhouettes (parallax 0.15)
    const nearParallaxX = scrollX * 0.15;
    const nearSpacing = 250;
    const nearNumBuildings = Math.ceil(this.scale.width / nearSpacing) + 3;
    for (let i = 0; i < nearNumBuildings; i++) {
      const baseX = i * nearSpacing;
      const offsetX = nearParallaxX % nearSpacing;
      const buildingX = baseX - offsetX;
      const buildingIndex = Math.floor((nearParallaxX + baseX) / nearSpacing);
      const buildingHeight = 200 + ((buildingIndex * 37) % 280);
      const buildingWidth = 120 + ((buildingIndex * 23) % 80);
      const baseY = this.scale.height * 0.55 + cameraOffsetY * 0.15;

      this.backgroundGraphics.fillStyle(0x1a1a25);
      this.backgroundGraphics.fillRect(buildingX, baseY - buildingHeight, 15, buildingHeight + 800);

      this.backgroundGraphics.fillStyle(0x252530);
      this.backgroundGraphics.fillRect(buildingX + 15, baseY - buildingHeight, buildingWidth - 15, buildingHeight + 800);

      const nearMaxRows = Math.ceil((this.scale.height - (baseY - buildingHeight)) / 35);
      for (let wy = 0; wy < nearMaxRows; wy++) {
        for (let wx = 0; wx < (buildingWidth - 30) / 30; wx++) {
          const windowX = buildingX + 25 + wx * 30;
          // Skip windows that extend past building edge
          if (windowX + 14 > buildingX + buildingWidth - 10) continue;
          const lit = (buildingIndex + wx + wy * 2) % 4 !== 0;
          this.backgroundGraphics.fillStyle(lit ? 0x6b4420 : 0x1a1a25);
          this.backgroundGraphics.fillRect(
            windowX,
            baseY - buildingHeight + 15 + wy * 35,
            14, 20
          );
        }
      }
    }

    // Update and draw snowflakes (pixel-style squares)
    // Use stored death velocity for snow drift during death animation
    const snowHorizontalSpeed = this.deathVelocityX * 0.60;

    for (const flake of this.snowflakes) {
      flake.y += flake.speed;
      // Move snow left based on momentum at death, plus gentle drift
      flake.x -= snowHorizontalSpeed + Math.sin(flake.y * 0.01) * 0.3;
      if (flake.y > this.scale.height) {
        flake.y = -5;
        flake.x = Math.random() * this.scale.width;
      }
      if (flake.x < 0) flake.x = this.scale.width;
      if (flake.x > this.scale.width) flake.x = 0;
      // Use same parallax as near background layer (0.15) so snow sits in that depth layer
      const size = Math.ceil(flake.size);
      this.backgroundGraphics.fillStyle(0xffffff);
      this.backgroundGraphics.fillRect(Math.floor(flake.x), Math.floor(flake.y + cameraOffsetY * 0.15), size, size);
    }

    // Player falling (using death X and Y position)
    const playerHeight = fromFixed(Constants.PLAYER_HEIGHT);
    const playerWidth = fromFixed(Constants.PLAYER_WIDTH);
    const playerDeathScreenX = this.deathX - this.frozenScrollX + playerScreenX - fromFixed(Constants.PLAYER_START_X);
    // Sprite center should be at left edge + half width
    const playerSpriteX = playerDeathScreenX + playerWidth / 2;
    const playerSpriteY = this.deathY + cameraOffsetY + playerHeight / 2;
    this.playerSprite.setPosition(playerSpriteX, playerSpriteY);

    // Draw warm glow effect around Santa (follows during death)
    this.glowGraphics.clear();
    this.drawSantaGlow(playerSpriteX, playerSpriteY);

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

    // Retro pixel art color palettes (same as render())
    const colorPalettes = [
      { roof: 0x6b3a3a, body: 0x8b4545, shadow: 0x4a2525, highlight: 0xa55555, brick: 0x732d2d, mortar: 0x3d1c1c },
      { roof: 0x3a4a6b, body: 0x455580, shadow: 0x252d4a, highlight: 0x5565a0, brick: 0x2d3d73, mortar: 0x1c2540 },
      { roof: 0x4a3a6b, body: 0x554580, shadow: 0x2d254a, highlight: 0x6555a0, brick: 0x3d2d73, mortar: 0x251c40 },
      { roof: 0x3a5a4a, body: 0x456050, shadow: 0x253a2d, highlight: 0x558065, brick: 0x2d4a3d, mortar: 0x1c3025 },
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

      const worldX = fromFixed(platform.x);
      const buildingType = platform.buildingType || 'standard';
      const colorIndex = platform.colorIndex || 0;
      const colors = colorPalettes[colorIndex % colorPalettes.length];

      if (buildingType === 'train') {
        this.drawTrain(px, py, pw, bldgHeight, trainTextIndex++, worldX);
      } else if (buildingType === 'billboard') {
        const bannerIndex = this.bannerAssignments.get(worldX) ?? 0;
        this.drawBillboard(px, py, pw, bldgHeight, colors, bannerIndex, billboardSpriteIndex++, worldX);
      } else if (buildingType === 'billboard-top') {
        // Billboard top walkway - visual is already drawn by the billboard below
      } else if (buildingType === 'clocktower') {
        this.drawClockTower(px, py, pw, bldgHeight, colors, worldX);
      } else if (buildingType === 'townhouse') {
        this.drawTownhouse(px, py, pw, bldgHeight, colors, worldX);
      } else if (buildingType === 'hotel') {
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

    // Check for new personal bests (client-side check, server will verify)
    const isNewEpochBest = finalScore > this.personalBestThisEpoch;
    const isNewAllTimeBest = finalScore > this.personalBestAllTime;
    if (isNewEpochBest) {
      this.personalBestThisEpoch = finalScore;
    }
    if (isNewAllTimeBest) {
      this.personalBestAllTime = finalScore;
    }
    // Update the PB display immediately
    this.updatePBDisplay();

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
    if (isNewEpochBest) {
      message += '\n\n🎄 NEW EPOCH BEST! 🎄';
    }
    message += `\n\nScore: ${finalScore}`;
    message += `\nEpoch Best: ${this.personalBestThisEpoch}`;

    // Show game over text
    const gameOverText = this.add.text(
      this.scale.width / 2,
      this.scale.height / 2,
      message,
      {
        fontSize: '42px',
        color: isNewEpochBest ? '#ffdd00' : '#ffffff',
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
      // Create a separate pulsing "Submitting..." text
      const submittingText = this.add.text(
        this.scale.width / 2,
        this.scale.height / 2 + 100,
        'Submitting...',
        {
          fontSize: '28px',
          color: '#88ff88',
          align: 'center',
          fontStyle: 'bold',
          stroke: '#000000',
          strokeThickness: 3,
        }
      );
      submittingText.setOrigin(0.5);
      submittingText.setDepth(201);
      submittingText.setName('submittingText');

      // Create pulsing animation (fade in/out)
      const pulseAnimation = this.tweens.add({
        targets: submittingText,
        alpha: { from: 1, to: 0.3 },
        duration: 600,
        ease: 'Sine.easeInOut',
        yoyo: true,
        repeat: -1,
      });

      try {
        const pubkey = getConnectedPubkey() || 'test_player';
        const result = await submitRun(this.runId, pubkey, this.inputs, finalScore);

        // Stop pulsing and remove submitting text
        pulseAnimation.stop();
        submittingText.destroy();

        if (result.success) {
          // Check if it was submitted to chain
          if (result.chain_submitted) {
            gameOverText.setText(
              message + '\n\nVerified & On-Chain!'
            );
          } else if (result.skipped) {
            gameOverText.setText(
              message + '\n\nScore recorded'
            );
          } else {
            gameOverText.setText(
              message + '\n\nVerified & Submitted!'
            );
          }
        } else {
          gameOverText.setText(
            message + `\n\nVerification failed: ${result.error}`
          );
        }
      } catch (err) {
        console.error('Submit error:', err);
        pulseAnimation.stop();
        submittingText.destroy();
        gameOverText.setText(
          message + '\n\nSubmit failed'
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

  // Draw warm glow effect around Santa
  private drawSantaGlow(x: number, y: number): void {
    // Subtle layered circular glow with low opacity
    // Using additive blend mode for a warm light effect
    const glowLayers = [
      { radius: 80, color: 0x331a00, alpha: 0.06 }, // Outer warm glow
      { radius: 55, color: 0x4d2600, alpha: 0.08 },
      { radius: 35, color: 0x663300, alpha: 0.1 },
      { radius: 20, color: 0x804000, alpha: 0.12 },
    ];

    for (const layer of glowLayers) {
      this.glowGraphics.fillStyle(layer.color, layer.alpha);
      this.glowGraphics.fillCircle(x, y, layer.radius);
    }
  }

  // Draw speed lines behind Santa when dashing
  private drawSpeedLines(x: number, y: number, dashTicks: number): void {
    // Speed lines appear behind Santa (to the left) and fade based on dash progress
    const maxDash = 15; // DASH_DURATION from constants
    const intensity = dashTicks / maxDash; // 1.0 at start, fading to 0

    // Just 3 subtle horizontal lines
    const lines = [
      { offsetY: -20, length: 40 },
      { offsetY: 5, length: 50 },
      { offsetY: 30, length: 35 },
    ];

    for (const line of lines) {
      const alpha = intensity * 0.4;

      if (alpha > 0.05) {
        // Subtle white speed lines
        this.glowGraphics.fillStyle(0xffffff, alpha);
        const lineX = x - 45 - line.length * intensity;
        const lineY = y + line.offsetY;
        const lineLen = line.length * intensity;
        this.glowGraphics.fillRect(lineX, lineY, lineLen, 2);
      }
    }
  }

  // Draw diagonal lines below-left of Santa when double jumping
  private drawDoubleJumpLines(x: number, y: number, ticks: number): void {
    const maxTicks = 15;
    const intensity = ticks / maxTicks; // 1.0 at start, fading to 0

    // 3 subtle diagonal lines going down-left
    const lines = [
      { offsetX: -15, offsetY: 35, length: 30 },
      { offsetX: -30, offsetY: 45, length: 40 },
      { offsetX: -10, offsetY: 55, length: 25 },
    ];

    for (const line of lines) {
      const alpha = intensity * 0.4;

      if (alpha > 0.05) {
        // Subtle white diagonal lines
        this.glowGraphics.fillStyle(0xffffff, alpha);
        const startX = x + line.offsetX;
        const startY = y + line.offsetY;
        const len = line.length * intensity;

        // Draw diagonal line (down-left direction) using thin rectangles at an angle
        // Approximate with small segments
        for (let i = 0; i < len; i += 3) {
          const segX = startX - i * 0.7; // Move left
          const segY = startY + i * 0.7; // Move down
          this.glowGraphics.fillRect(segX, segY, 3, 2);
        }
      }
    }
  }

  // Building drawing methods
  private drawStandardBuilding(px: number, py: number, pw: number, height: number, colors: { roof: number; body: number; shadow: number; highlight: number; brick: number; mortar: number }, worldX: number = 0): void {
    // Draw brick pattern building body first
    this.drawBrickWall(px, py + 25, pw, Math.min(height, 2000), colors, worldX);

    // Rooftop with pixel art shading
    // Dark edge (top)
    this.platformGraphics.fillStyle(colors.shadow);
    this.platformGraphics.fillRect(px, py, pw, 4);
    // Main roof
    this.platformGraphics.fillStyle(colors.roof);
    this.platformGraphics.fillRect(px, py + 4, pw, 18);
    // Highlight edge (bottom of roof)
    this.platformGraphics.fillStyle(colors.highlight);
    this.platformGraphics.fillRect(px, py + 22, pw, 3);

    // Organic snow on rooftop with hills, drips, and icicles
    this.drawOrganicSnow(px, py, pw, worldX);

    // Windows - start below the roof (py + 25 is where body starts)
    this.drawPixelWindows(px, py + 25, pw, height, colors, worldX);
  }

  // Draw pixel art brick wall pattern
  private drawBrickWall(px: number, py: number, pw: number, height: number, colors: { body: number; shadow: number; highlight: number; brick: number; mortar: number }, worldX: number = 0): void {
    const brickWidth = 24;
    const brickHeight = 12;
    const mortarSize = 2;
    const brickSpan = brickWidth + mortarSize;
    const brickRowSpan = brickHeight + mortarSize;

    // Fill with mortar color first (extends to full height)
    this.platformGraphics.fillStyle(colors.mortar);
    this.platformGraphics.fillRect(px, py, pw, height);

    // Draw brick pattern using world coordinates for consistent appearance
    let row = 0;
    for (let by = py; by < py + height; by += brickRowSpan) {
      // Offset every other row for brick pattern
      const rowOffset = (row % 2) * (brickWidth / 2 + mortarSize / 2);

      // Calculate starting brick position in world space, then draw in screen space
      // This ensures bricks don't shift as player moves
      const worldStartX = Math.floor(worldX / brickSpan) * brickSpan;

      for (let worldBx = worldStartX - brickSpan; worldBx < worldX + pw + brickSpan; worldBx += brickSpan) {
        // Convert world position to screen position
        const screenBx = worldBx - worldX + px + rowOffset;

        // Skip bricks completely outside building bounds
        if (screenBx + brickWidth < px || screenBx > px + pw) continue;

        // Clip brick to building bounds
        const drawX = Math.max(screenBx, px);
        const drawWidth = Math.min(screenBx + brickWidth, px + pw) - drawX;
        if (drawWidth <= 0) continue;

        // Deterministic brick variation based on WORLD X position and ROW number (stable)
        // Using row instead of by (screen Y) prevents flickering when camera moves vertically
        const brickSeed = Math.abs(Math.floor(worldBx * 7 + row * 11)) % 10;

        // Main brick color with slight variation
        if (brickSeed < 2) {
          this.platformGraphics.fillStyle(colors.shadow); // Darker brick
        } else if (brickSeed < 4) {
          this.platformGraphics.fillStyle(colors.highlight); // Lighter brick
        } else {
          this.platformGraphics.fillStyle(colors.brick); // Normal brick
        }
        this.platformGraphics.fillRect(drawX, by, drawWidth, brickHeight);

        // Brick highlight (top-left edge) - pixel art shading
        if (brickSeed >= 2) {
          this.platformGraphics.fillStyle(colors.highlight);
          this.platformGraphics.fillRect(drawX, by, Math.min(drawWidth, 2), brickHeight);
          this.platformGraphics.fillRect(drawX, by, drawWidth, 2);
        }

        // Brick shadow (bottom-right edge)
        this.platformGraphics.fillStyle(colors.shadow);
        const shadowX = Math.min(screenBx + brickWidth - 2, px + pw - 2);
        if (shadowX >= drawX) {
          this.platformGraphics.fillRect(shadowX, by, 2, brickHeight);
        }
        this.platformGraphics.fillRect(drawX, by + brickHeight - 2, drawWidth, 2);
      }

      row++;
    }

    // Left edge shadow (building depth)
    this.platformGraphics.fillStyle(colors.shadow);
    this.platformGraphics.fillRect(px, py, 8, height);

    // Right edge highlight
    this.platformGraphics.fillStyle(colors.highlight);
    this.platformGraphics.fillRect(px + pw - 4, py, 4, height);
  }

  // Draw pixel art style windows
  private drawPixelWindows(px: number, py: number, pw: number, height: number, colors: { body: number; shadow: number; highlight: number; brick: number; mortar: number }, worldX: number = 0): void {
    const windowWidth = 64;
    const windowHeight = 80;
    const windowSpacingX = 95;
    const windowSpacingY = 110;
    const windowMargin = 20;

    const windowsPerRow = Math.floor((pw - windowMargin * 2) / windowSpacingX);
    // No row limit - draw windows all the way down the building
    const windowRows = Math.floor((height - 20) / windowSpacingY);

    if (windowsPerRow <= 0 || windowRows <= 0) return;

    const totalWindowsWidth = windowsPerRow * windowSpacingX - (windowSpacingX - windowWidth);
    const windowStartX = px + (pw - totalWindowsWidth) / 2;

    for (let row = 0; row < windowRows; row++) {
      for (let col = 0; col < windowsPerRow; col++) {
        const wx = windowStartX + col * windowSpacingX;
        const wy = py + 15 + row * windowSpacingY;

        // Skip windows off screen (for performance)
        if (wy > this.scale.height + 100 || wy + windowHeight < -100) continue;

        // Window frame (dark)
        this.platformGraphics.fillStyle(0x1a1a20);
        this.platformGraphics.fillRect(wx - 4, wy - 4, windowWidth + 8, windowHeight + 8);

        // Deterministic window state based on world position
        const seed = Math.abs(Math.floor(worldX + col * 17 + row * 31)) % 120;

        if (seed < 5) {
          // Dark window (~4%)
          this.platformGraphics.fillStyle(0x1a1a25);
          this.platformGraphics.fillRect(wx, wy, windowWidth, windowHeight);
          // Slight reflection
          this.platformGraphics.fillStyle(0x252530);
          this.platformGraphics.fillRect(wx + 3, wy + 3, windowWidth / 3, windowHeight / 3);
        } else if (seed < 10 && this.qualityLevel === 'high') {
          // Christmas tree window (~4%) - only on high quality
          // Warm background with glow
          this.platformGraphics.fillStyle(0x4a3520);
          this.platformGraphics.fillRect(wx - 2, wy - 2, windowWidth + 4, windowHeight + 4);
          this.platformGraphics.fillStyle(0x8b5a30);
          this.platformGraphics.fillRect(wx, wy, windowWidth, windowHeight);
          this.platformGraphics.fillStyle(0xc07840);
          this.platformGraphics.fillRect(wx + 6, wy + 6, windowWidth - 12, windowHeight - 12);

          // Pixel art tree - layered with darker shading
          const treeX = wx + windowWidth / 2;
          const treeBaseY = wy + windowHeight - 16;
          // Tree shadow/dark side (left) - darker
          this.platformGraphics.fillStyle(0x002200);
          this.platformGraphics.fillRect(treeX - 16, treeBaseY - 40, 8, 8);
          this.platformGraphics.fillRect(treeX - 14, treeBaseY - 32, 6, 8);
          this.platformGraphics.fillRect(treeX - 12, treeBaseY - 24, 4, 8);
          this.platformGraphics.fillRect(treeX - 18, treeBaseY - 28, 8, 6);
          this.platformGraphics.fillRect(treeX - 16, treeBaseY - 20, 6, 6);
          this.platformGraphics.fillRect(treeX - 20, treeBaseY - 14, 10, 6);
          this.platformGraphics.fillRect(treeX - 18, treeBaseY - 8, 8, 8);
          // Tree main body (center green) - darker
          this.platformGraphics.fillStyle(0x005500);
          this.platformGraphics.fillRect(treeX - 8, treeBaseY - 44, 8, 6);
          this.platformGraphics.fillRect(treeX - 10, treeBaseY - 38, 12, 6);
          this.platformGraphics.fillRect(treeX - 12, treeBaseY - 32, 16, 6);
          this.platformGraphics.fillRect(treeX - 14, treeBaseY - 26, 20, 6);
          this.platformGraphics.fillRect(treeX - 10, treeBaseY - 20, 16, 6);
          this.platformGraphics.fillRect(treeX - 12, treeBaseY - 14, 20, 6);
          this.platformGraphics.fillRect(treeX - 8, treeBaseY - 8, 16, 8);
          // Tree highlight (right side) - darker
          this.platformGraphics.fillStyle(0x007700);
          this.platformGraphics.fillRect(treeX + 2, treeBaseY - 40, 6, 6);
          this.platformGraphics.fillRect(treeX + 4, treeBaseY - 32, 6, 6);
          this.platformGraphics.fillRect(treeX + 6, treeBaseY - 22, 6, 6);
          this.platformGraphics.fillRect(treeX + 4, treeBaseY - 12, 6, 6);
          // Trunk with shading
          this.platformGraphics.fillStyle(0x4a3010);
          this.platformGraphics.fillRect(treeX - 6, treeBaseY, 4, 10);
          this.platformGraphics.fillStyle(0x654321);
          this.platformGraphics.fillRect(treeX - 2, treeBaseY, 4, 10);
          this.platformGraphics.fillStyle(0x7a5535);
          this.platformGraphics.fillRect(treeX + 2, treeBaseY, 4, 10);
          // Star on top (pixel art)
          this.platformGraphics.fillStyle(0xccaa00);
          this.platformGraphics.fillRect(treeX - 2, treeBaseY - 52, 4, 4);
          this.platformGraphics.fillStyle(0xffdd00);
          this.platformGraphics.fillRect(treeX - 4, treeBaseY - 50, 8, 2);
          this.platformGraphics.fillRect(treeX - 1, treeBaseY - 54, 2, 2);
          this.platformGraphics.fillStyle(0xffffaa);
          this.platformGraphics.fillRect(treeX - 1, treeBaseY - 50, 2, 2);
          // Pixel ornaments (squares)
          this.platformGraphics.fillStyle(0xcc0000);
          this.platformGraphics.fillRect(treeX - 8, treeBaseY - 34, 4, 4);
          this.platformGraphics.fillStyle(0xff2222);
          this.platformGraphics.fillRect(treeX - 7, treeBaseY - 33, 2, 2);
          this.platformGraphics.fillStyle(0x0000cc);
          this.platformGraphics.fillRect(treeX + 4, treeBaseY - 26, 4, 4);
          this.platformGraphics.fillStyle(0x4444ff);
          this.platformGraphics.fillRect(treeX + 5, treeBaseY - 25, 2, 2);
          this.platformGraphics.fillStyle(0xcc00cc);
          this.platformGraphics.fillRect(treeX - 4, treeBaseY - 16, 4, 4);
          this.platformGraphics.fillStyle(0xff44ff);
          this.platformGraphics.fillRect(treeX - 3, treeBaseY - 15, 2, 2);
          // Window cross frame
          this.platformGraphics.fillStyle(0x2a2a30);
          this.platformGraphics.fillRect(wx + windowWidth / 2 - 2, wy, 4, windowHeight);
          this.platformGraphics.fillRect(wx, wy + windowHeight / 2 - 2, windowWidth, 4);
        } else if (seed < 16 && this.qualityLevel === 'high') {
          // Presents window (~5%) - only on high quality
          // Warm background with glow
          this.platformGraphics.fillStyle(0x4a3520);
          this.platformGraphics.fillRect(wx - 2, wy - 2, windowWidth + 4, windowHeight + 4);
          this.platformGraphics.fillStyle(0x8b5a30);
          this.platformGraphics.fillRect(wx, wy, windowWidth, windowHeight);
          this.platformGraphics.fillStyle(0xc07840);
          this.platformGraphics.fillRect(wx + 6, wy + 6, windowWidth - 12, windowHeight - 12);
          this.platformGraphics.fillStyle(0xe0a060);
          this.platformGraphics.fillRect(wx + 6, wy + 6, windowWidth / 3, windowHeight / 3);

          // Small pile of presents in the bottom right corner of the window
          const presentsX = wx + windowWidth - 20;
          const presentsY = wy + windowHeight - 8;

          // Back present (green, taller)
          this.platformGraphics.fillStyle(0x004422);
          this.platformGraphics.fillRect(presentsX - 8, presentsY - 16, 14, 18);
          this.platformGraphics.fillStyle(0x006633);
          this.platformGraphics.fillRect(presentsX - 6, presentsY - 14, 10, 14);
          this.platformGraphics.fillStyle(0x008844);
          this.platformGraphics.fillRect(presentsX - 4, presentsY - 12, 4, 10);
          // Green present ribbon (gold)
          this.platformGraphics.fillStyle(0x997700);
          this.platformGraphics.fillRect(presentsX - 2, presentsY - 16, 2, 18);
          this.platformGraphics.fillStyle(0xccaa00);
          this.platformGraphics.fillRect(presentsX - 1, presentsY - 16, 1, 18);
          // Bow
          this.platformGraphics.fillStyle(0xccaa00);
          this.platformGraphics.fillRect(presentsX - 5, presentsY - 18, 3, 3);
          this.platformGraphics.fillRect(presentsX, presentsY - 18, 3, 3);

          // Front present (red, wider)
          this.platformGraphics.fillStyle(0x661111);
          this.platformGraphics.fillRect(presentsX - 2, presentsY - 6, 18, 12);
          this.platformGraphics.fillStyle(0x882222);
          this.platformGraphics.fillRect(presentsX, presentsY - 4, 14, 8);
          this.platformGraphics.fillStyle(0xaa3333);
          this.platformGraphics.fillRect(presentsX + 2, presentsY - 2, 6, 4);
          // Red present ribbon (white)
          this.platformGraphics.fillStyle(0xcccccc);
          this.platformGraphics.fillRect(presentsX + 6, presentsY - 6, 2, 12);
          this.platformGraphics.fillStyle(0xffffff);
          this.platformGraphics.fillRect(presentsX + 7, presentsY - 6, 1, 12);
          // Bow
          this.platformGraphics.fillStyle(0xffffff);
          this.platformGraphics.fillRect(presentsX + 3, presentsY - 8, 3, 3);
          this.platformGraphics.fillRect(presentsX + 8, presentsY - 8, 3, 3);

          // Small present (blue, on top)
          this.platformGraphics.fillStyle(0x112244);
          this.platformGraphics.fillRect(presentsX + 4, presentsY - 18, 10, 10);
          this.platformGraphics.fillStyle(0x223366);
          this.platformGraphics.fillRect(presentsX + 6, presentsY - 16, 6, 6);
          this.platformGraphics.fillStyle(0x334488);
          this.platformGraphics.fillRect(presentsX + 7, presentsY - 14, 3, 3);
          // Blue present ribbon (yellow)
          this.platformGraphics.fillStyle(0x997700);
          this.platformGraphics.fillRect(presentsX + 8, presentsY - 18, 2, 10);
          this.platformGraphics.fillStyle(0xccaa00);
          this.platformGraphics.fillRect(presentsX + 9, presentsY - 18, 1, 10);

          // Window cross frame
          this.platformGraphics.fillStyle(0x2a2a30);
          this.platformGraphics.fillRect(wx + windowWidth / 2 - 2, wy, 4, windowHeight);
          this.platformGraphics.fillRect(wx, wy + windowHeight / 2 - 2, windowWidth, 4);
        } else if (seed < 20 && this.qualityLevel === 'high') {
          // Snowflake sticker window (~3%) - normal warm window with paper snowflakes stuck on
          // Warm background with glow (same as normal lit window)
          this.platformGraphics.fillStyle(0x4a3520);
          this.platformGraphics.fillRect(wx - 2, wy - 2, windowWidth + 4, windowHeight + 4);
          this.platformGraphics.fillStyle(0x8b5a30);
          this.platformGraphics.fillRect(wx, wy, windowWidth, windowHeight);
          this.platformGraphics.fillStyle(0xc07840);
          this.platformGraphics.fillRect(wx + 6, wy + 6, windowWidth - 12, windowHeight - 12);
          this.platformGraphics.fillStyle(0xe0a060);
          this.platformGraphics.fillRect(wx + 6, wy + 6, windowWidth / 3, windowHeight / 3);

          // Paper snowflake stickers (white, simple pixel designs)
          // Large snowflake in upper left pane
          this.platformGraphics.fillStyle(0xffffff);
          const sf1x = wx + 16;
          const sf1y = wy + 20;
          this.platformGraphics.fillRect(sf1x - 8, sf1y, 16, 2);
          this.platformGraphics.fillRect(sf1x, sf1y - 8, 2, 16);
          this.platformGraphics.fillRect(sf1x - 5, sf1y - 5, 2, 2);
          this.platformGraphics.fillRect(sf1x + 3, sf1y - 5, 2, 2);
          this.platformGraphics.fillRect(sf1x - 5, sf1y + 3, 2, 2);
          this.platformGraphics.fillRect(sf1x + 3, sf1y + 3, 2, 2);

          // Medium snowflake in lower right pane
          const sf2x = wx + windowWidth - 18;
          const sf2y = wy + windowHeight - 22;
          this.platformGraphics.fillRect(sf2x - 6, sf2y, 12, 2);
          this.platformGraphics.fillRect(sf2x, sf2y - 6, 2, 12);
          this.platformGraphics.fillRect(sf2x - 4, sf2y - 4, 2, 2);
          this.platformGraphics.fillRect(sf2x + 2, sf2y + 2, 2, 2);

          // Small snowflake in upper right
          const sf3x = wx + windowWidth - 16;
          const sf3y = wy + 18;
          this.platformGraphics.fillRect(sf3x - 4, sf3y, 8, 2);
          this.platformGraphics.fillRect(sf3x, sf3y - 4, 2, 8);

          // Window cross frame
          this.platformGraphics.fillStyle(0x2a2a30);
          this.platformGraphics.fillRect(wx + windowWidth / 2 - 2, wy, 4, windowHeight);
          this.platformGraphics.fillRect(wx, wy + windowHeight / 2 - 2, windowWidth, 4);
        } else {
          // Lit window with warm glow (~83%)
          // Outer glow
          this.platformGraphics.fillStyle(0x4a3520);
          this.platformGraphics.fillRect(wx - 2, wy - 2, windowWidth + 4, windowHeight + 4);

          // Window interior (warm orange)
          this.platformGraphics.fillStyle(0x8b5a30);
          this.platformGraphics.fillRect(wx, wy, windowWidth, windowHeight);

          // Bright center
          this.platformGraphics.fillStyle(0xc07840);
          this.platformGraphics.fillRect(wx + 6, wy + 6, windowWidth - 12, windowHeight - 12);

          // Highlight corner
          this.platformGraphics.fillStyle(0xe0a060);
          this.platformGraphics.fillRect(wx + 6, wy + 6, windowWidth / 3, windowHeight / 3);

          // Window cross frame
          this.platformGraphics.fillStyle(0x2a2a30);
          this.platformGraphics.fillRect(wx + windowWidth / 2 - 2, wy, 4, windowHeight);
          this.platformGraphics.fillRect(wx, wy + windowHeight / 2 - 2, windowWidth, 4);
        }
      }
    }
  }

  // Position the Stellar logo sprite on the moon
  private drawStellarLogoOnMoon(moonX: number, moonY: number): void {
    // Position the preloaded Stellar logo sprite on the moon
    this.stellarLogoSprite.setPosition(moonX, moonY);
  }

  // Draw organic snow - subtle layer with gentle drips going down
  private drawOrganicSnow(px: number, py: number, pw: number, worldX: number = 0): void {
    // Use worldX for deterministic but varied snow patterns
    const seed = Math.abs(Math.floor(worldX * 0.1)) % 1000;

    // Base snow layer on top - consistent thin layer
    this.platformGraphics.fillStyle(0xffffff);
    this.platformGraphics.fillRect(px, py - 6, pw, 8);

    // Gentle undulating edge that dips DOWN (not up)
    const segmentWidth = 12;
    const numSegments = Math.ceil(pw / segmentWidth);

    for (let i = 0; i < numSegments; i++) {
      const segX = px + i * segmentWidth;
      const segSeed = (seed + i * 17) % 100;

      // Occasional gentle drips going DOWN the building face
      if (segSeed < 25) {
        // Small drip - snow that has slightly melted down
        const dripLength = 4 + (segSeed % 8);
        this.platformGraphics.fillStyle(0xffffff);
        this.platformGraphics.fillRect(segX + 4, py + 2, 4, dripLength);
      } else if (segSeed < 35) {
        // Medium drip
        const dripLength = 8 + (segSeed % 10);
        this.platformGraphics.fillStyle(0xffffff);
        this.platformGraphics.fillRect(segX + 3, py + 2, 5, dripLength);
        // Rounded end
        this.platformGraphics.fillRect(segX + 4, py + 2 + dripLength, 3, 2);
      } else if (segSeed < 40) {
        // Longer drip
        const dripLength = 14 + (segSeed % 12);
        this.platformGraphics.fillStyle(0xffffff);
        this.platformGraphics.fillRect(segX + 3, py + 2, 4, dripLength);
        // Subtle shadow on drip
        this.platformGraphics.fillStyle(0xe8f0f8);
        this.platformGraphics.fillRect(segX + 6, py + 4, 2, dripLength - 4);
        // Rounded end
        this.platformGraphics.fillStyle(0xffffff);
        this.platformGraphics.fillRect(segX + 4, py + 2 + dripLength, 2, 2);
      }
    }

    // Subtle shadow along the bottom edge of the base snow layer
    this.platformGraphics.fillStyle(0xe0e8f0);
    this.platformGraphics.fillRect(px, py + 1, pw, 2);

    // Occasional small icicles (sparse)
    for (let i = 0; i < numSegments; i++) {
      const icicleSeed = (seed + i * 31) % 100;
      if (icicleSeed < 8) {
        const icicleX = px + i * segmentWidth + 5;
        const icicleLen = 6 + (icicleSeed % 8);
        // Icicle
        this.platformGraphics.fillStyle(0xd0e8f8);
        this.platformGraphics.fillRect(icicleX, py + 2, 2, icicleLen);
        this.platformGraphics.fillRect(icicleX, py + 2 + icicleLen, 1, 2);
        // Icicle highlight
        this.platformGraphics.fillStyle(0xe8f4ff);
        this.platformGraphics.fillRect(icicleX, py + 2, 1, icicleLen - 2);
      }
    }
  }

  private drawTownhouse(px: number, py: number, pw: number, height: number, colors: { roof: number; body: number; shadow: number; highlight: number; brick: number; mortar: number }, worldX: number = 0): void {
    // Draw brick pattern building body first
    this.drawBrickWall(px, py + 30, pw, Math.min(height, 2000), colors, worldX);

    // Peaked roof triangle with shading
    this.platformGraphics.fillStyle(colors.shadow);
    this.platformGraphics.fillTriangle(
      px, py + 30,
      px + pw / 2, py - 30,
      px + pw, py + 30
    );
    this.platformGraphics.fillStyle(colors.roof);
    this.platformGraphics.fillTriangle(
      px + 4, py + 28,
      px + pw / 2, py - 26,
      px + pw - 4, py + 28
    );

    // Snow on peaked roof
    this.platformGraphics.fillStyle(0xffffff);
    this.platformGraphics.fillTriangle(
      px + 10, py + 25,
      px + pw / 2, py - 20,
      px + pw - 10, py + 25
    );

    // Flat platform area with shading
    this.platformGraphics.fillStyle(colors.shadow);
    this.platformGraphics.fillRect(px, py, pw, 4);
    this.platformGraphics.fillStyle(colors.roof);
    this.platformGraphics.fillRect(px, py + 4, pw, 23);
    this.platformGraphics.fillStyle(colors.highlight);
    this.platformGraphics.fillRect(px, py + 27, pw, 3);

    // Decorative trim
    this.platformGraphics.fillStyle(0xffffff);
    this.platformGraphics.fillRect(px, py + 28, pw, 4);

    // Windows (smaller, residential style)
    this.drawPixelWindows(px, py + 35, pw, height, colors, worldX);
  }

  private drawClockTower(px: number, py: number, pw: number, height: number, colors: { roof: number; body: number; shadow: number; highlight: number; brick: number; mortar: number }, worldX: number = 0): void {
    // Draw brick pattern building body first
    this.drawBrickWall(px, py + 25, pw, Math.min(height, 2000), colors, worldX);

    // Spire with shading
    const spireWidth = Math.min(40, pw * 0.3);
    const spireX = px + (pw - spireWidth) / 2;
    this.platformGraphics.fillStyle(colors.shadow);
    this.platformGraphics.fillTriangle(
      spireX, py,
      spireX + spireWidth / 2, py - 60,
      spireX + spireWidth, py
    );
    this.platformGraphics.fillStyle(colors.roof);
    this.platformGraphics.fillTriangle(
      spireX + 3, py - 2,
      spireX + spireWidth / 2, py - 56,
      spireX + spireWidth - 3, py - 2
    );

    // Snow on spire
    this.platformGraphics.fillStyle(0xffffff);
    this.platformGraphics.fillCircle(spireX + spireWidth / 2, py - 55, 8);

    // Platform with shading
    this.platformGraphics.fillStyle(colors.shadow);
    this.platformGraphics.fillRect(px, py, pw, 4);
    this.platformGraphics.fillStyle(colors.roof);
    this.platformGraphics.fillRect(px, py + 4, pw, 18);
    this.platformGraphics.fillStyle(colors.highlight);
    this.platformGraphics.fillRect(px, py + 22, pw, 3);

    // Organic snow on platform
    this.drawOrganicSnow(px, py, pw, worldX);

    // Clock face
    const clockSize = Math.min(60, pw * 0.5);
    const clockX = px + (pw - clockSize) / 2;
    const clockY = py + 50;

    this.platformGraphics.fillStyle(0xfffff0);
    this.platformGraphics.fillCircle(clockX + clockSize / 2, clockY + clockSize / 2, clockSize / 2);
    this.platformGraphics.fillStyle(colors.shadow);
    this.platformGraphics.fillCircle(clockX + clockSize / 2, clockY + clockSize / 2, clockSize / 2 - 4);
    this.platformGraphics.fillStyle(0xfffff0);
    this.platformGraphics.fillCircle(clockX + clockSize / 2, clockY + clockSize / 2, clockSize / 2 - 8);

    // Clock hands
    this.platformGraphics.fillStyle(0x333333);
    this.platformGraphics.fillRect(clockX + clockSize / 2 - 2, clockY + clockSize / 2 - 20, 4, 22);
    this.platformGraphics.fillRect(clockX + clockSize / 2, clockY + clockSize / 2 - 2, 15, 4);

    // Windows below clock
    this.drawPixelWindows(px, py + clockSize + 60, pw, height - clockSize - 60, colors, worldX);
  }

  private drawHotel(px: number, py: number, pw: number, height: number, colors: { roof: number; body: number; shadow: number; highlight: number; brick: number; mortar: number }, hotelIndex: number, textIndex: number, worldX: number = 0): void {
    // Draw brick pattern building body first
    this.drawBrickWall(px, py + 25, pw, Math.min(height, 2000), colors, worldX);

    // Rooftop with shading
    this.platformGraphics.fillStyle(colors.shadow);
    this.platformGraphics.fillRect(px, py, pw, 4);
    this.platformGraphics.fillStyle(colors.roof);
    this.platformGraphics.fillRect(px, py + 4, pw, 18);
    this.platformGraphics.fillStyle(colors.highlight);
    this.platformGraphics.fillRect(px, py + 22, pw, 3);

    // Organic snow on rooftop
    this.drawOrganicSnow(px, py, pw, worldX);

    // Wooden sign that covers top row of windows
    const signWidth = Math.min(pw - 20, pw * 0.95);
    const signX = Math.round(px + (pw - signWidth) / 2);
    const signHeight = 80;
    const signY = Math.round(py + 30);

    // Draw wooden sign background with pixel art wear and hotel-specific tint color
    const signTintColor = this.hotelSignColors[hotelIndex % this.hotelSignColors.length];
    this.drawWoodenSignBackground(signX, signY, signWidth, signHeight, worldX + hotelIndex * 100, signTintColor);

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
      color: '#ffeecc',
      stroke: '#2a1a10',
      strokeThickness: 4,
    });
    signText.setPosition(Math.round(signX + signWidth / 2), Math.round(signY + signHeight / 2));
    signText.setOrigin(0.5, 0.5);
    signText.setVisible(true);

    // Windows - start below the sign
    this.drawPixelWindows(px, py + 25 + signHeight + 10, pw, height - signHeight - 10, colors, worldX);
  }

  private drawBillboard(px: number, py: number, pw: number, height: number, colors: { roof: number; body: number; shadow: number; highlight: number; brick: number; mortar: number }, bannerIndex: number, spriteIndex: number, worldX: number = 0): void {
    // Large billboard with 16:9 aspect ratio
    // pw is the platform width which becomes the billboard width
    const billboardWidth = Math.max(pw, 400); // Minimum 400px wide
    const billboardHeight = Math.round(billboardWidth * 9 / 16); // 16:9 aspect ratio
    const billboardX = px + (pw - billboardWidth) / 2; // Center billboard over platform

    // Billboard sits above the bottom platform, with walkable top
    const billboardBottom = py; // Bottom platform is at py
    const billboardTop = py - billboardHeight - 40; // Top of billboard (with gap for top walkway)

    // Support poles - thick industrial style with pixel art shading
    const poleWidth = 40;
    const poleSpacing = billboardWidth * 0.3;

    // Left pole with shading
    const leftPoleX = billboardX + poleSpacing - poleWidth / 2;
    this.platformGraphics.fillStyle(0x444444);
    this.platformGraphics.fillRect(leftPoleX, billboardBottom, poleWidth, height);
    this.platformGraphics.fillStyle(0x666666); // Left highlight
    this.platformGraphics.fillRect(leftPoleX, billboardBottom, 6, height);
    this.platformGraphics.fillStyle(0x333333); // Right shadow
    this.platformGraphics.fillRect(leftPoleX + poleWidth - 6, billboardBottom, 6, height);
    // Rivets on left pole
    this.platformGraphics.fillStyle(0x555555);
    for (let ry = billboardBottom + 40; ry < billboardBottom + height - 40; ry += 80) {
      this.platformGraphics.fillRect(leftPoleX + 8, ry, 6, 6);
      this.platformGraphics.fillRect(leftPoleX + poleWidth - 14, ry, 6, 6);
    }

    // Right pole with shading
    const rightPoleX = billboardX + billboardWidth - poleSpacing - poleWidth / 2;
    this.platformGraphics.fillStyle(0x444444);
    this.platformGraphics.fillRect(rightPoleX, billboardBottom, poleWidth, height);
    this.platformGraphics.fillStyle(0x666666); // Left highlight
    this.platformGraphics.fillRect(rightPoleX, billboardBottom, 6, height);
    this.platformGraphics.fillStyle(0x333333); // Right shadow
    this.platformGraphics.fillRect(rightPoleX + poleWidth - 6, billboardBottom, 6, height);
    // Rivets on right pole
    this.platformGraphics.fillStyle(0x555555);
    for (let ry = billboardBottom + 40; ry < billboardBottom + height - 40; ry += 80) {
      this.platformGraphics.fillRect(rightPoleX + 8, ry, 6, 6);
      this.platformGraphics.fillRect(rightPoleX + poleWidth - 14, ry, 6, 6);
    }

    // Pole cross braces with shading
    this.platformGraphics.fillStyle(0x3a3a3a);
    this.platformGraphics.fillRect(billboardX + poleSpacing, billboardBottom + 80, billboardWidth - poleSpacing * 2, 12);
    this.platformGraphics.fillStyle(0x4a4a4a); // Top highlight
    this.platformGraphics.fillRect(billboardX + poleSpacing, billboardBottom + 80, billboardWidth - poleSpacing * 2, 3);
    this.platformGraphics.fillStyle(0x3a3a3a);
    this.platformGraphics.fillRect(billboardX + poleSpacing, billboardBottom + 200, billboardWidth - poleSpacing * 2, 12);
    this.platformGraphics.fillStyle(0x4a4a4a);
    this.platformGraphics.fillRect(billboardX + poleSpacing, billboardBottom + 200, billboardWidth - poleSpacing * 2, 3);

    // Billboard backing - large dark frame with pixel art detail
    this.platformGraphics.fillStyle(0x0a0a0a);
    this.platformGraphics.fillRect(billboardX - 12, billboardTop + 31, billboardWidth + 24, billboardHeight + 24);

    // Billboard frame - metallic border with shading
    this.platformGraphics.fillStyle(0x444444);
    this.platformGraphics.fillRect(billboardX - 8, billboardTop + 35, billboardWidth + 16, billboardHeight + 16);
    // Frame highlight (top/left)
    this.platformGraphics.fillStyle(0x666666);
    this.platformGraphics.fillRect(billboardX - 8, billboardTop + 35, billboardWidth + 16, 4);
    this.platformGraphics.fillRect(billboardX - 8, billboardTop + 35, 4, billboardHeight + 16);
    // Frame shadow (bottom/right)
    this.platformGraphics.fillStyle(0x2a2a2a);
    this.platformGraphics.fillRect(billboardX - 8, billboardTop + 35 + billboardHeight + 12, billboardWidth + 16, 4);
    this.platformGraphics.fillRect(billboardX + billboardWidth + 4, billboardTop + 35, 4, billboardHeight + 16);

    // Inner frame
    this.platformGraphics.fillStyle(0x555555);
    this.platformGraphics.fillRect(billboardX - 4, billboardTop + 39, billboardWidth + 8, billboardHeight + 8);

    // Billboard face background (in case image doesn't cover)
    this.platformGraphics.fillStyle(0x222222);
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

    // SPOTLIGHTS illuminating the billboard from below
    const numLights = 4;
    const lightSpacing = billboardWidth / (numLights + 1);
    for (let i = 1; i <= numLights; i++) {
      const lightX = billboardX + i * lightSpacing;
      const lightY = billboardTop + 43 + billboardHeight + 15;

      // Light housing (metal box)
      this.platformGraphics.fillStyle(0x333333);
      this.platformGraphics.fillRect(lightX - 10, lightY, 20, 12);
      this.platformGraphics.fillStyle(0x444444); // Housing highlight
      this.platformGraphics.fillRect(lightX - 10, lightY, 20, 3);

      // Light bulb glow (warm yellow)
      this.platformGraphics.fillStyle(0xffdd88);
      this.platformGraphics.fillRect(lightX - 6, lightY - 4, 12, 6);
      // Bright center
      this.platformGraphics.fillStyle(0xffffcc);
      this.platformGraphics.fillRect(lightX - 3, lightY - 3, 6, 4);

      // Light beam (subtle triangle going up)
      this.platformGraphics.fillStyle(0xffeeaa, 0.15);
      // Draw beam as expanding rectangles
      for (let beam = 0; beam < 8; beam++) {
        const beamY = lightY - 10 - beam * 15;
        const beamWidth = 10 + beam * 8;
        this.platformGraphics.fillStyle(0xffeeaa, 0.08 - beam * 0.008);
        this.platformGraphics.fillRect(lightX - beamWidth / 2, beamY, beamWidth, 15);
      }
    }

    // TOP WALKWAY - walkable platform on top of the billboard with pixel art planks
    const topWalkwayY = billboardTop + 30;
    this.platformGraphics.fillStyle(0x4a3321); // Dark wood base
    this.platformGraphics.fillRect(billboardX - 20, topWalkwayY, billboardWidth + 40, 12);
    // Wood plank lines
    for (let plankX = billboardX - 20; plankX < billboardX + billboardWidth + 20; plankX += 30) {
      this.platformGraphics.fillStyle(0x5a4331); // Plank highlight
      this.platformGraphics.fillRect(plankX, topWalkwayY, 28, 3);
      this.platformGraphics.fillStyle(0x3a2311); // Plank shadow/gap
      this.platformGraphics.fillRect(plankX + 28, topWalkwayY, 2, 12);
    }
    // Platform edge highlight
    this.platformGraphics.fillStyle(0x6a5341);
    this.platformGraphics.fillRect(billboardX - 20, topWalkwayY, billboardWidth + 40, 2);

    // Railing on top walkway with pixel art shading
    // Left railing post
    this.platformGraphics.fillStyle(0x666666);
    this.platformGraphics.fillRect(billboardX - 20, topWalkwayY - 25, 6, 25);
    this.platformGraphics.fillStyle(0x888888); // Highlight
    this.platformGraphics.fillRect(billboardX - 20, topWalkwayY - 25, 2, 25);
    // Right railing post
    this.platformGraphics.fillStyle(0x666666);
    this.platformGraphics.fillRect(billboardX + billboardWidth + 14, topWalkwayY - 25, 6, 25);
    this.platformGraphics.fillStyle(0x888888);
    this.platformGraphics.fillRect(billboardX + billboardWidth + 14, topWalkwayY - 25, 2, 25);
    // Top railing bar
    this.platformGraphics.fillStyle(0x666666);
    this.platformGraphics.fillRect(billboardX - 20, topWalkwayY - 25, billboardWidth + 40, 6);
    this.platformGraphics.fillStyle(0x888888);
    this.platformGraphics.fillRect(billboardX - 20, topWalkwayY - 25, billboardWidth + 40, 2);

    // Organic snow on top walkway
    this.drawOrganicSnow(billboardX - 20, topWalkwayY, billboardWidth + 40, worldX);

    // BOTTOM WALKWAY - the original platform surface with pixel art planks
    this.platformGraphics.fillStyle(0x4a3321);
    this.platformGraphics.fillRect(px - 20, py, pw + 40, 15);
    for (let plankX = px - 20; plankX < px + pw + 20; plankX += 30) {
      this.platformGraphics.fillStyle(0x5a4331);
      this.platformGraphics.fillRect(plankX, py, 28, 3);
      this.platformGraphics.fillStyle(0x3a2311);
      this.platformGraphics.fillRect(plankX + 28, py, 2, 15);
    }
    this.platformGraphics.fillStyle(0x6a5341);
    this.platformGraphics.fillRect(px - 20, py, pw + 40, 2);

    // Organic snow on bottom platform
    this.drawOrganicSnow(px - 20, py, pw + 40, worldX + 1000);

    // Safety lights on billboard corners with pixel art glow
    // Top left light
    this.platformGraphics.fillStyle(0x440000);
    this.platformGraphics.fillRect(billboardX - 10, billboardTop + 37, 12, 12);
    this.platformGraphics.fillStyle(0xff4444);
    this.platformGraphics.fillRect(billboardX - 8, billboardTop + 39, 8, 8);
    this.platformGraphics.fillStyle(0xff8888);
    this.platformGraphics.fillRect(billboardX - 6, billboardTop + 41, 4, 4);

    // Top right light
    this.platformGraphics.fillStyle(0x440000);
    this.platformGraphics.fillRect(billboardX + billboardWidth - 2, billboardTop + 37, 12, 12);
    this.platformGraphics.fillStyle(0xff4444);
    this.platformGraphics.fillRect(billboardX + billboardWidth, billboardTop + 39, 8, 8);
    this.platformGraphics.fillStyle(0xff8888);
    this.platformGraphics.fillRect(billboardX + billboardWidth + 2, billboardTop + 41, 4, 4);
  }

  private drawTrain(px: number, py: number, pw: number, height: number, textIndex: number, worldX: number = 0): void {
    const trainHeight = 100; // Much taller train cars
    const trainTop = py;

    // Bridge structure underneath - metal trestle style with pixel art shading
    // Main bridge beam with shading
    this.platformGraphics.fillStyle(0x2a2a2a); // Dark base
    this.platformGraphics.fillRect(px, trainTop + trainHeight, pw, 20);
    this.platformGraphics.fillStyle(0x4a4a4a); // Top highlight
    this.platformGraphics.fillRect(px, trainTop + trainHeight, pw, 4);
    this.platformGraphics.fillStyle(0x1a1a1a); // Bottom shadow
    this.platformGraphics.fillRect(px, trainTop + trainHeight + 16, pw, 4);

    // Diagonal trestle supports with pixel art shading
    const supportSpacing = 120;
    for (let sx = px; sx < px + pw; sx += supportSpacing) {
      // Vertical pillars with shading
      // Left pillar
      this.platformGraphics.fillStyle(0x3a3a3a);
      this.platformGraphics.fillRect(sx, trainTop + trainHeight, 15, height);
      this.platformGraphics.fillStyle(0x5a5a5a); // Left highlight
      this.platformGraphics.fillRect(sx, trainTop + trainHeight, 3, height);
      this.platformGraphics.fillStyle(0x2a2a2a); // Right shadow
      this.platformGraphics.fillRect(sx + 12, trainTop + trainHeight, 3, height);

      // Right pillar
      this.platformGraphics.fillStyle(0x3a3a3a);
      this.platformGraphics.fillRect(sx + supportSpacing - 15, trainTop + trainHeight, 15, height);
      this.platformGraphics.fillStyle(0x5a5a5a); // Left highlight
      this.platformGraphics.fillRect(sx + supportSpacing - 15, trainTop + trainHeight, 3, height);
      this.platformGraphics.fillStyle(0x2a2a2a); // Right shadow
      this.platformGraphics.fillRect(sx + supportSpacing - 3, trainTop + trainHeight, 3, height);

      // Cross braces with shading
      const braceHeight = 200;
      for (let by = trainTop + trainHeight + 20; by < trainTop + trainHeight + height - braceHeight; by += braceHeight + 40) {
        this.platformGraphics.fillStyle(0x3a3a3a);
        this.platformGraphics.fillRect(sx + 5, by, supportSpacing - 10, 8);
        this.platformGraphics.fillStyle(0x4a4a4a); // Top edge highlight
        this.platformGraphics.fillRect(sx + 5, by, supportSpacing - 10, 2);
        this.platformGraphics.fillStyle(0x3a3a3a);
        this.platformGraphics.fillRect(sx + 5, by + braceHeight / 2, supportSpacing - 10, 8);
        this.platformGraphics.fillStyle(0x4a4a4a);
        this.platformGraphics.fillRect(sx + 5, by + braceHeight / 2, supportSpacing - 10, 2);
      }

      // Rivets on pillars
      this.platformGraphics.fillStyle(0x666666);
      for (let ry = trainTop + trainHeight + 30; ry < trainTop + trainHeight + height - 30; ry += 60) {
        this.platformGraphics.fillRect(sx + 5, ry, 4, 4);
        this.platformGraphics.fillRect(sx + supportSpacing - 9, ry, 4, 4);
      }
    }

    // Rails on top of bridge with pixel art detail
    this.platformGraphics.fillStyle(0x444444);
    this.platformGraphics.fillRect(px, trainTop + trainHeight - 10, pw, 10);
    // Rail tracks - metallic
    this.platformGraphics.fillStyle(0x888888);
    this.platformGraphics.fillRect(px, trainTop + trainHeight - 10, pw, 3);
    this.platformGraphics.fillStyle(0x666666);
    this.platformGraphics.fillRect(px, trainTop + trainHeight - 4, pw, 3);
    // Rail ties
    for (let tx = px; tx < px + pw; tx += 30) {
      this.platformGraphics.fillStyle(0x3a2820);
      this.platformGraphics.fillRect(tx, trainTop + trainHeight - 8, 20, 6);
    }

    // Train cars - multiple cars along the length
    const carLength = 200;
    const carGap = 15;
    let carX = px + 20;
    let carIndex = 0;

    while (carX + carLength < px + pw - 20) {
      // Train car body with pixel art shading - roof at trainTop, body below
      // Main body (below the roof)
      this.platformGraphics.fillStyle(0x8b2500);
      this.platformGraphics.fillRect(carX, trainTop + 8, carLength, trainHeight - 18);

      // Left side highlight
      this.platformGraphics.fillStyle(0xab4520);
      this.platformGraphics.fillRect(carX, trainTop + 8, 4, trainHeight - 18);

      // Right side shadow
      this.platformGraphics.fillStyle(0x5b1500);
      this.platformGraphics.fillRect(carX + carLength - 4, trainTop + 8, 4, trainHeight - 18);

      // Bottom edge shadow
      this.platformGraphics.fillStyle(0x4b1000);
      this.platformGraphics.fillRect(carX, trainTop + trainHeight - 14, carLength, 4);

      // Car roof with shading - aligned with collision surface (trainTop)
      this.platformGraphics.fillStyle(0x5a1a00);
      this.platformGraphics.fillRect(carX, trainTop, carLength, 8);
      this.platformGraphics.fillStyle(0x7a3a20); // Roof highlight
      this.platformGraphics.fillRect(carX, trainTop, carLength, 2);
      this.platformGraphics.fillStyle(0x3a0a00); // Roof shadow
      this.platformGraphics.fillRect(carX, trainTop + 6, carLength, 2);

      // Organic snow on car roof - use stable worldX + carIndex for seed
      this.drawOrganicSnow(carX + 5, trainTop, carLength - 10, worldX + carIndex * 1000);

      // Car details - door with pixel art frame (adjusted for roof at trainTop)
      this.platformGraphics.fillStyle(0x4a1000); // Door recess shadow
      this.platformGraphics.fillRect(carX + carLength / 2 - 32, trainTop + 11, 64, 67);
      this.platformGraphics.fillStyle(0x6b1a00); // Door frame
      this.platformGraphics.fillRect(carX + carLength / 2 - 30, trainTop + 13, 60, 65);
      this.platformGraphics.fillStyle(0x5a1000); // Door main
      this.platformGraphics.fillRect(carX + carLength / 2 - 25, trainTop + 18, 50, 55);
      // Door handle
      this.platformGraphics.fillStyle(0x888888);
      this.platformGraphics.fillRect(carX + carLength / 2 + 15, trainTop + 43, 6, 12);

      // Side windows/vents with pixel art detail
      this.platformGraphics.fillStyle(0x222222); // Window recess
      this.platformGraphics.fillRect(carX + 18, trainTop + 21, 39, 29);
      this.platformGraphics.fillRect(carX + carLength - 57, trainTop + 21, 39, 29);
      this.platformGraphics.fillStyle(0x333344); // Window glass
      this.platformGraphics.fillRect(carX + 20, trainTop + 23, 35, 25);
      this.platformGraphics.fillRect(carX + carLength - 55, trainTop + 23, 35, 25);
      // Window highlight
      this.platformGraphics.fillStyle(0x555566);
      this.platformGraphics.fillRect(carX + 20, trainTop + 23, 35, 3);
      this.platformGraphics.fillRect(carX + carLength - 55, trainTop + 23, 35, 3);

      // Horizontal rivet lines on car body
      this.platformGraphics.fillStyle(0x7b3510);
      for (let ry = trainTop + 33; ry < trainTop + trainHeight - 20; ry += 20) {
        this.platformGraphics.fillRect(carX + 8, ry, carLength - 16, 2);
      }

      // Wheel assemblies (bogies) with better shading
      // Front bogie
      this.platformGraphics.fillStyle(0x2a2a2a);
      this.platformGraphics.fillRect(carX + 15, trainTop + trainHeight - 17, 50, 14);
      this.platformGraphics.fillStyle(0x3a3a3a); // Bogie highlight
      this.platformGraphics.fillRect(carX + 15, trainTop + trainHeight - 17, 50, 3);
      // Wheels
      this.platformGraphics.fillStyle(0x111111);
      this.platformGraphics.fillCircle(carX + 30, trainTop + trainHeight - 5, 12);
      this.platformGraphics.fillCircle(carX + 50, trainTop + trainHeight - 5, 12);
      this.platformGraphics.fillStyle(0x333333); // Wheel rim
      this.platformGraphics.fillCircle(carX + 30, trainTop + trainHeight - 5, 9);
      this.platformGraphics.fillCircle(carX + 50, trainTop + trainHeight - 5, 9);
      this.platformGraphics.fillStyle(0x555555); // Wheel hub
      this.platformGraphics.fillCircle(carX + 30, trainTop + trainHeight - 5, 4);
      this.platformGraphics.fillCircle(carX + 50, trainTop + trainHeight - 5, 4);

      // Rear bogie
      this.platformGraphics.fillStyle(0x2a2a2a);
      this.platformGraphics.fillRect(carX + carLength - 65, trainTop + trainHeight - 17, 50, 14);
      this.platformGraphics.fillStyle(0x3a3a3a);
      this.platformGraphics.fillRect(carX + carLength - 65, trainTop + trainHeight - 17, 50, 3);
      this.platformGraphics.fillStyle(0x111111);
      this.platformGraphics.fillCircle(carX + carLength - 50, trainTop + trainHeight - 5, 12);
      this.platformGraphics.fillCircle(carX + carLength - 30, trainTop + trainHeight - 5, 12);
      this.platformGraphics.fillStyle(0x333333);
      this.platformGraphics.fillCircle(carX + carLength - 50, trainTop + trainHeight - 5, 9);
      this.platformGraphics.fillCircle(carX + carLength - 30, trainTop + trainHeight - 5, 9);
      this.platformGraphics.fillStyle(0x555555);
      this.platformGraphics.fillCircle(carX + carLength - 50, trainTop + trainHeight - 5, 4);
      this.platformGraphics.fillCircle(carX + carLength - 30, trainTop + trainHeight - 5, 4);

      carX += carLength + carGap;
      carIndex++;
    }

    // Player walks directly on train car roofs - no extra walkway needed
    // Snow is already drawn on each car roof in the car drawing loop above

    // "Merry Christmas!" banner with pixel art styling (just below roof)
    const bannerWidth = 300;
    const bannerHeight = 60;
    const bannerX = px + pw / 2 - bannerWidth / 2;
    const bannerY = trainTop + 10;

    // Banner outer frame (dark)
    this.platformGraphics.fillStyle(0x003300);
    this.platformGraphics.fillRect(bannerX - 6, bannerY - 6, bannerWidth + 12, bannerHeight + 12);

    // Banner green border with shading
    this.platformGraphics.fillStyle(0x006600);
    this.platformGraphics.fillRect(bannerX - 4, bannerY - 4, bannerWidth + 8, bannerHeight + 8);
    this.platformGraphics.fillStyle(0x008800); // Top/left highlight
    this.platformGraphics.fillRect(bannerX - 4, bannerY - 4, bannerWidth + 8, 2);
    this.platformGraphics.fillRect(bannerX - 4, bannerY - 4, 2, bannerHeight + 8);
    this.platformGraphics.fillStyle(0x004400); // Bottom/right shadow
    this.platformGraphics.fillRect(bannerX - 4, bannerY + bannerHeight + 2, bannerWidth + 8, 2);
    this.platformGraphics.fillRect(bannerX + bannerWidth + 2, bannerY - 4, 2, bannerHeight + 8);

    // Banner red center with shading
    this.platformGraphics.fillStyle(0xcc0000);
    this.platformGraphics.fillRect(bannerX, bannerY, bannerWidth, bannerHeight);
    this.platformGraphics.fillStyle(0xee2222); // Top highlight
    this.platformGraphics.fillRect(bannerX, bannerY, bannerWidth, 3);
    this.platformGraphics.fillStyle(0x990000); // Bottom shadow
    this.platformGraphics.fillRect(bannerX, bannerY + bannerHeight - 3, bannerWidth, 3);

    // Decorative corner ornaments with pixel art
    this.platformGraphics.fillStyle(0xddbb00);
    this.platformGraphics.fillRect(bannerX - 2, bannerY - 2, 10, 10);
    this.platformGraphics.fillRect(bannerX + bannerWidth - 8, bannerY - 2, 10, 10);
    this.platformGraphics.fillRect(bannerX - 2, bannerY + bannerHeight - 8, 10, 10);
    this.platformGraphics.fillRect(bannerX + bannerWidth - 8, bannerY + bannerHeight - 8, 10, 10);
    // Ornament highlights
    this.platformGraphics.fillStyle(0xffee44);
    this.platformGraphics.fillRect(bannerX - 2, bannerY - 2, 10, 2);
    this.platformGraphics.fillRect(bannerX + bannerWidth - 8, bannerY - 2, 10, 2);
    this.platformGraphics.fillRect(bannerX - 2, bannerY + bannerHeight - 8, 10, 2);
    this.platformGraphics.fillRect(bannerX + bannerWidth - 8, bannerY + bannerHeight - 8, 10, 2);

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

        // Skip windows that extend past the building bottom
        if (wy + windowHeight > py + height - 10) {
          continue;
        }

        // Skip windows that extend past the building sides
        if (wx < px + 10 || wx + windowWidth > px + pw - 10) {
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

        // Skip windows that extend past the building bottom
        if (wy + windowHeight > py + height - 10) {
          continue;
        }

        // Skip windows that extend past the building sides
        if (wx < px + 10 || wx + windowWidth > px + pw - 10) {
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

  /**
   * Public method to show a message from Santa (for external callers like main.ts)
   */
  public showMessage(message: string): void {
    this.showSpeechBubble(message);
  }

  /**
   * Show a speech bubble from Santa with a message
   */
  private showSpeechBubble(message: string): void {
    // Don't show if already showing
    if (this.speechBubbleTimer > 0) return;

    // Create speech bubble container if it doesn't exist
    if (!this.speechBubble) {
      this.speechBubble = this.add.container(0, 0);
      this.speechBubble.setDepth(200);

      // Background bubble (drawn with graphics)
      const bg = this.add.graphics();
      this.speechBubble.add(bg);

      // Text
      const text = this.add.text(0, 0, '', {
        fontSize: '14px',
        color: '#000000',
        fontFamily: '"Press Start 2P", monospace',
        align: 'center',
        lineSpacing: 4,
      });
      text.setOrigin(0.5, 0.5);
      this.speechBubble.add(text);
    }

    // Get the components
    const bg = this.speechBubble.getAt(0) as Phaser.GameObjects.Graphics;
    const text = this.speechBubble.getAt(1) as Phaser.GameObjects.Text;

    // Update text
    text.setText(message);

    // Calculate bubble size based on text
    const padding = 16;
    const bubbleWidth = text.width + padding * 2;
    const bubbleHeight = text.height + padding * 2;

    // Draw bubble background
    bg.clear();
    bg.fillStyle(0xffffff);
    bg.fillRoundedRect(-bubbleWidth / 2, -bubbleHeight / 2, bubbleWidth, bubbleHeight, 8);
    bg.lineStyle(3, 0x000000);
    bg.strokeRoundedRect(-bubbleWidth / 2, -bubbleHeight / 2, bubbleWidth, bubbleHeight, 8);

    // Draw tail pointing down to Santa
    bg.fillStyle(0xffffff);
    bg.fillTriangle(
      -10, bubbleHeight / 2 - 2,
      10, bubbleHeight / 2 - 2,
      0, bubbleHeight / 2 + 15
    );
    bg.lineStyle(3, 0x000000);
    bg.lineBetween(-10, bubbleHeight / 2 - 2, 0, bubbleHeight / 2 + 15);
    bg.lineBetween(10, bubbleHeight / 2 - 2, 0, bubbleHeight / 2 + 15);

    // Position above Santa - get Santa's actual screen position
    const santaScreenX = this.playerSprite.x;
    const santaScreenY = this.playerSprite.y;
    // Position bubble above Santa's head
    this.speechBubble.setPosition(santaScreenX, santaScreenY - 90);
    this.speechBubble.setVisible(true);

    // Set timer to hide after 2.5 seconds
    this.speechBubbleTimer = 2500;
  }

  /**
   * Update speech bubble timer (call from update loop)
   */
  private updateSpeechBubble(delta: number): void {
    if (this.speechBubbleTimer > 0) {
      this.speechBubbleTimer -= delta;
      if (this.speechBubbleTimer <= 0) {
        this.speechBubbleTimer = 0;
        if (this.speechBubble) {
          this.speechBubble.setVisible(false);
        }
      }
    }
  }
}
