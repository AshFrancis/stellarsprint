import Phaser from 'phaser';
import {
  GameSimulation,
  Input,
  EMPTY_INPUT,
  hexToBytes,
  fromFixed,
  Constants,
} from '@santa-runner/simulation';
import { startRun, submitRun, getPlayerStats, keepAlive, type ReplayData } from '../api';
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
  private escKey!: Phaser.Input.Keyboard.Key;

  // Graphics
  private playerSprite!: Phaser.GameObjects.Sprite;
  private stellarLogoSprite!: Phaser.GameObjects.Image;
  private platformGraphics!: Phaser.GameObjects.Graphics;
  private backgroundGraphics!: Phaser.GameObjects.Graphics;
  private glowGraphics!: Phaser.GameObjects.Graphics; // Glow effect around Santa
  private foregroundSnowGraphics!: Phaser.GameObjects.Graphics; // Screen-fixed foreground snow layer
  private vignetteSprite!: Phaser.GameObjects.Image; // Radial gradient vignette centered on Santa
  private moonGraphics!: Phaser.GameObjects.Graphics; // Moon layer above vignette
  private vignetteCanvas!: HTMLCanvasElement; // Canvas for generating gradient texture
  private snowflakes: { x: number; y: number; speed: number; size: number }[] = [];
  private foregroundSnow: { x: number; y: number; speed: number; size: number; blur: number }[] = []; // Large blurry snow close to camera
  private goldenTrail: { x: number; y: number; vx: number; vy: number; life: number; size: number }[] = []; // Golden particle trail behind Santa
  private flickerTime: number = 0; // Time for window flickering animation
  private doubleJumpEffectTicks: number = 0; // Timer for double jump visual effect
  private lastJumpsRemaining: number = 2; // Track previous jumps to detect double jump
  private hotelSignTexts: Phaser.GameObjects.Text[] = [];

  // Jazzy score display
  private scoreText!: Phaser.GameObjects.Text;
  private scoreGlow!: Phaser.GameObjects.Text; // Glow layer behind score
  private pbText!: Phaser.GameObjects.Text; // Personal best display
  private scoreGraphics!: Phaser.GameObjects.Graphics; // For score effects
  private lastScoreThreshold: number = 0; // Track last crossed threshold for effects
  private scorePopScale: number = 1; // Scale for score "pop" animation
  private scorePulseTimer: number = 0; // Timer for pulsing effects
  private newPBTimer: number = 0; // Timer for "NEW PB!" celebration
  private newPBPlayedThisRun: boolean = false; // Only play PB effect once per run
  private displayedScore: number = 0; // For smooth score counting animation

  // 8-bit sound effects (Web Audio API)
  private audioContext: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private soundVolume: number = 0.6; // Default 60% volume
  private soundMuted: boolean = false;
  private lastLandTime: number = 0; // Prevent land sound spam
  private wasGrounded: boolean = true; // Track grounded state for landing detection
  private wasDashing: boolean = false; // Track dash state for sound

  // Reusable input object to avoid allocation every tick
  private currentInput: Input = { left: false, right: false, jump: false, slide: false };

  // Music playback
  private musicAudio: HTMLAudioElement | null = null;
  private musicGain: GainNode | null = null;
  private readonly musicTracks = [
    'Christmas Midnight.mp3',
    'Santas On The Run!.mp3',
    'Santas Mission.mp3',
    'Rooftop Parkour.mp3',
    'Rooftop Jingle.mp3',
    'Holiday Sprint 2.mp3',
    'Holiday Sprint 1.mp3',
    'Jingle Bell Run!.mp3',
    'Jolly Run.mp3',
    'Santas Stellar Sprint.mp3',
    'Synthwave Stellar Sprint (XMAS).mp3',
    'Sleigh Ride.mp3',
    'Noel Runner.mp3',
  ];

  // Static render data - moved to class level to avoid per-frame allocation
  private readonly skyColors = [0x04040f, 0x060616, 0x0a0f2b, 0x0d1a3a, 0x12234c, 0x0f1a38, 0x0a0f24];
  private readonly upperGlow = [
    { color: 0x2b2a5a, alpha: 0.12, y: 0.12 },
    { color: 0x304d7a, alpha: 0.08, y: 0.2 },
    { color: 0x402b72, alpha: 0.06, y: 0.28 },
  ];
  private readonly starPositions = [
    { x: 0.1, y: 0.08 }, { x: 0.25, y: 0.12 }, { x: 0.4, y: 0.05 }, { x: 0.55, y: 0.15 },
    { x: 0.7, y: 0.07 }, { x: 0.85, y: 0.11 }, { x: 0.15, y: 0.22 }, { x: 0.35, y: 0.18 },
    { x: 0.5, y: 0.25 }, { x: 0.65, y: 0.2 }, { x: 0.8, y: 0.16 }, { x: 0.92, y: 0.23 },
  ];
  private readonly dimStars = [
    { x: 0.05, y: 0.15 }, { x: 0.18, y: 0.06 }, { x: 0.32, y: 0.25 }, { x: 0.48, y: 0.1 },
    { x: 0.62, y: 0.28 }, { x: 0.78, y: 0.04 }, { x: 0.88, y: 0.18 }, { x: 0.95, y: 0.08 },
  ];
  private readonly glowStars = [
    { x: 0.18, y: 0.32, r: 6 },
    { x: 0.62, y: 0.18, r: 5 },
    { x: 0.78, y: 0.3, r: 7 },
  ];
  private readonly horizonGlowColors = [
    { color: 0x2a1a5a, alpha: 0.7 },
    { color: 0x3a2a8a, alpha: 0.5 },
    { color: 0x4a3ac6, alpha: 0.35 },
    { color: 0x6a3aaa, alpha: 0.22 },
    { color: 0x2a1a4a, alpha: 0.14 },
  ];
  private readonly bokehOrbs = [
    { x: 0.12, y: 0.48, r: 18, color: 0x6aa6ff, a: 0.14 },
    { x: 0.22, y: 0.52, r: 12, color: 0xff66bb, a: 0.12 },
    { x: 0.78, y: 0.46, r: 20, color: 0x7ad0ff, a: 0.12 },
  ];
  private readonly nearHaze = [
    { color: 0x77a2ff, alpha: 0.06 },
    { color: 0xff66bb, alpha: 0.05 },
  ];
  private readonly buildingColorPalettes = [
    { roof: 0x2a3555, body: 0x1a2540, shadow: 0x101828, highlight: 0x3a4a70, brick: 0x1e2d4a, mortar: 0x0a1220, edge: 0x151d30 },
    { roof: 0x3a2855, body: 0x281a40, shadow: 0x180f28, highlight: 0x4a3570, brick: 0x2d1e4a, mortar: 0x120a20, edge: 0x1d1530 },
    { roof: 0x2a4555, body: 0x1a3040, shadow: 0x101f28, highlight: 0x3a5a70, brick: 0x1e3a4a, mortar: 0x0a1520, edge: 0x152530 },
    { roof: 0x3a3055, body: 0x282040, shadow: 0x181428, highlight: 0x4a4070, brick: 0x2d264a, mortar: 0x120e20, edge: 0x1d1a30 },
  ];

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

  // Neon window light colors for atmospheric effect (vibrant cyberpunk-style)
  private readonly neonWindowColors = [
    { outer: 0x4a2040, inner: 0x8b3070, bright: 0xcc50a0, highlight: 0xff80c0 }, // Pink/Magenta
    { outer: 0x203050, inner: 0x3060a0, bright: 0x50a0e0, highlight: 0x80d0ff }, // Cyan/Blue
    { outer: 0x402050, inner: 0x7030a0, bright: 0xa050e0, highlight: 0xd080ff }, // Purple
    { outer: 0x204040, inner: 0x308080, bright: 0x50c0c0, highlight: 0x80ffff }, // Teal
    { outer: 0x4a3520, inner: 0x8b5a30, bright: 0xc07840, highlight: 0xe0a060 }, // Warm Orange (original)
    { outer: 0x503020, inner: 0xa05030, bright: 0xe07040, highlight: 0xff9060 }, // Warm Red-Orange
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
  private keepAliveIntervalId: ReturnType<typeof setInterval> | null = null; // Keep-alive interval for active runs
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
    this.escKey = this.input.keyboard!.addKey(Phaser.Input.Keyboard.KeyCodes.ESC);

    // Create graphics objects (order matters for layering)
    // Background -> Buildings -> Vignette -> Glow -> Player (player in front)
    this.backgroundGraphics = this.add.graphics();
    this.platformGraphics = this.add.graphics();

    // Create canvas for radial gradient vignette
    this.vignetteCanvas = document.createElement('canvas');
    const vignetteSize = Math.max(this.scale.width, this.scale.height) * 2;
    this.vignetteCanvas.width = vignetteSize;
    this.vignetteCanvas.height = vignetteSize;
    this.createVignetteTexture();

    // Create sprite from the vignette texture
    this.vignetteSprite = this.add.image(0, 0, 'vignette');
    this.vignetteSprite.setDepth(98);
    this.vignetteSprite.setBlendMode(Phaser.BlendModes.MULTIPLY);

    // Moon graphics layer - above vignette for brightness
    this.moonGraphics = this.add.graphics();
    this.moonGraphics.setDepth(99);

    this.glowGraphics = this.add.graphics();
    this.glowGraphics.setDepth(99); // Just below player sprite
    this.glowGraphics.setBlendMode(Phaser.BlendModes.ADD); // Additive blending for glow effect

    // Foreground snow layer - highest depth, screen-fixed coordinates
    this.foregroundSnowGraphics = this.add.graphics();
    this.foregroundSnowGraphics.setDepth(150); // Above everything including player

    // Jazzy score display - Phaser text above everything
    this.scoreGraphics = this.add.graphics();
    this.scoreGraphics.setDepth(200);

    // Score glow (blur effect behind score)
    this.scoreGlow = this.add.text(this.scale.width - 20, 20, '0', {
      fontFamily: '"Press Start 2P", monospace',
      fontSize: '32px',
      color: '#ffcc00',
      stroke: '#ff8800',
      strokeThickness: 12,
    });
    this.scoreGlow.setOrigin(1, 0);
    this.scoreGlow.setDepth(199);
    this.scoreGlow.setAlpha(0.4);

    // Main score text
    this.scoreText = this.add.text(this.scale.width - 20, 20, '0', {
      fontFamily: '"Press Start 2P", monospace',
      fontSize: '32px',
      color: '#ffffff',
      stroke: '#000000',
      strokeThickness: 4,
    });
    this.scoreText.setOrigin(1, 0);
    this.scoreText.setDepth(200);

    // Personal best text (smaller, below score)
    this.pbText = this.add.text(this.scale.width - 20, 75, '', {
      fontFamily: '"Press Start 2P", monospace',
      fontSize: '12px',
      color: '#aaaaaa',
      padding: { top: 4 },
    });
    this.pbText.setOrigin(1, 0);
    this.pbText.setDepth(200);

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
    this.stellarLogoSprite.setAlpha(0); // Hidden - moon removed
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

    // Initialize foreground blurry snow (fewer, larger, faster)
    this.foregroundSnow = [];
    for (let i = 0; i < 8; i++) {
      this.foregroundSnow.push({
        x: Math.random() * this.scale.width,
        y: Math.random() * this.scale.height,
        speed: 3 + Math.random() * 4,
        size: 15 + Math.random() * 25,
        blur: 0.3 + Math.random() * 0.4, // Alpha for blur effect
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

    // Handle window resize - reposition UI elements
    this.scale.on('resize', this.handleResize, this);

    // Create volume control UI
    this.createVolumeControl();
  }

  private handleResize(gameSize: Phaser.Structs.Size): void {
    const width = gameSize.width;
    const height = gameSize.height;

    // Reposition score text elements to top-right
    if (this.scoreText) {
      this.scoreText.setPosition(width - 20, 20);
    }
    if (this.scoreGlow) {
      this.scoreGlow.setPosition(width - 20, 20);
    }
    if (this.pbText) {
      this.pbText.setPosition(width - 20, 75);
    }

    // Recreate vignette texture for new size
    if (this.vignetteCanvas) {
      const vignetteSize = Math.max(width, height) * 2;
      this.vignetteCanvas.width = vignetteSize;
      this.vignetteCanvas.height = vignetteSize;
      this.createVignetteTexture();
    }

    // Redistribute snowflakes across new width
    for (const flake of this.snowflakes) {
      if (flake.x > width) {
        flake.x = Math.random() * width;
      }
    }
    for (const flake of this.foregroundSnow) {
      if (flake.x > width) {
        flake.x = Math.random() * width;
      }
    }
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

    // Also update Phaser PB text
    if (this.pbText) {
      if (this.personalBestAllTime > 0 || this.personalBestThisEpoch > 0) {
        this.pbText.setText(`PB: ${this.personalBestAllTime.toLocaleString()}`);
      } else {
        this.pbText.setText('');
      }
    }
  }

  // Get score color based on threshold
  private getScoreColor(score: number): { main: string; glow: string; stroke: string } {
    if (score >= 5000) return { main: '#ff00ff', glow: '#ff00aa', stroke: '#aa00aa' }; // Magenta
    if (score >= 4000) return { main: '#00ffff', glow: '#00aaff', stroke: '#0088aa' }; // Cyan
    if (score >= 3000) return { main: '#ff8800', glow: '#ff6600', stroke: '#aa4400' }; // Orange
    if (score >= 2000) return { main: '#ffff00', glow: '#ffcc00', stroke: '#aa8800' }; // Yellow
    if (score >= 1000) return { main: '#00ff88', glow: '#00cc66', stroke: '#008844' }; // Green
    return { main: '#ffffff', glow: '#ffcc00', stroke: '#000000' }; // White (default)
  }

  // Get threshold for score (every 1000)
  private getScoreThreshold(score: number): number {
    return Math.floor(score / 1000) * 1000;
  }

  private updateScoreDisplay(score: number): void {
    // Smooth score counting animation
    const scoreDiff = score - this.displayedScore;
    if (scoreDiff > 0) {
      // Count up smoothly
      this.displayedScore += Math.max(1, Math.ceil(scoreDiff * 0.3));
      if (this.displayedScore > score) this.displayedScore = score;
    }

    // Check for new threshold crossing
    const currentThreshold = this.getScoreThreshold(score);
    if (currentThreshold > this.lastScoreThreshold && currentThreshold > 0) {
      this.lastScoreThreshold = currentThreshold;
      this.scorePopScale = 1.5; // Trigger pop effect
      this.scorePulseTimer = 30; // Flash for 30 frames
      this.playSound('milestone');
    }

    // Check for new personal best (live check during gameplay) - only play once per run
    const isNewPB = score > this.personalBestAllTime && this.personalBestAllTime > 0;
    const isNewEpochBest = score > this.personalBestThisEpoch && this.personalBestThisEpoch > 0;
    if ((isNewPB || isNewEpochBest) && !this.newPBPlayedThisRun && score > 0) {
      this.newPBTimer = 120; // Celebrate for 120 frames
      this.newPBPlayedThisRun = true; // Only play once per run
      this.playSound('newPB');
    }

    // Animate pop scale back to normal
    if (this.scorePopScale > 1) {
      this.scorePopScale = Math.max(1, this.scorePopScale - 0.03);
    }

    // Decrement timers
    if (this.scorePulseTimer > 0) this.scorePulseTimer--;
    if (this.newPBTimer > 0) this.newPBTimer--;

    // Get colors based on score
    const colors = this.getScoreColor(score);

    // Update score text
    const displayScore = this.displayedScore.toLocaleString();
    this.scoreText.setText(displayScore);
    this.scoreGlow.setText(displayScore);

    // Apply colors
    this.scoreText.setColor(colors.main);
    this.scoreText.setStroke(colors.stroke, 4);
    this.scoreGlow.setColor(colors.glow);
    this.scoreGlow.setStroke(colors.glow, 12);

    // Apply scale animation
    this.scoreText.setScale(this.scorePopScale);
    this.scoreGlow.setScale(this.scorePopScale);

    // Pulse effect when crossing threshold
    if (this.scorePulseTimer > 0) {
      const pulse = Math.sin(this.scorePulseTimer * 0.5) * 0.3 + 0.7;
      this.scoreGlow.setAlpha(pulse);
    } else {
      this.scoreGlow.setAlpha(0.4);
    }

    // Clear score graphics for effects
    this.scoreGraphics.clear();

    // NEW PB celebration effect
    if (this.newPBTimer > 0) {
      // Rainbow cycling for PB celebration
      const hue = (Date.now() / 10) % 360;
      const rainbowColor = Phaser.Display.Color.HSLToColor(hue / 360, 1, 0.5).color;
      this.scoreText.setColor(Phaser.Display.Color.IntegerToColor(rainbowColor).rgba);

      // Draw sparkles around score
      const scoreX = this.scoreText.x - this.scoreText.width / 2;
      const scoreY = this.scoreText.y + 16;
      for (let i = 0; i < 8; i++) {
        const angle = (Date.now() / 500 + i * Math.PI / 4) % (Math.PI * 2);
        const radius = 40 + Math.sin(Date.now() / 100 + i) * 10;
        const sx = scoreX + Math.cos(angle) * radius;
        const sy = scoreY + Math.sin(angle) * radius * 0.5;
        const sparkleSize = 3 + Math.sin(Date.now() / 50 + i * 2) * 2;

        this.scoreGraphics.fillStyle(0xffff00, 0.8);
        this.scoreGraphics.fillCircle(sx, sy, sparkleSize);
        this.scoreGraphics.fillStyle(0xffffff, 0.5);
        this.scoreGraphics.fillCircle(sx, sy, sparkleSize * 0.5);
      }

      // Show "NEW PB!" text
      if (this.newPBTimer > 60) {
        this.pbText.setText('NEW PB!');
        this.pbText.setColor('#ffff00');
        const pbScale = 1 + Math.sin(Date.now() / 50) * 0.1;
        this.pbText.setScale(pbScale);
      } else {
        // Fade back to normal PB display
        this.pbText.setScale(1);
        this.pbText.setColor('#aaaaaa');
        if (this.personalBestAllTime > 0) {
          this.pbText.setText(`PB: ${this.personalBestAllTime.toLocaleString()}`);
        }
      }
    } else {
      this.pbText.setScale(1);
    }

    // Also update the HTML score display for consistency
    const scoreEl = document.getElementById('score');
    if (scoreEl) {
      scoreEl.textContent = `Score: ${score}`;
    }
  }

  // Reset score display state (call when starting new run)
  private resetScoreDisplay(): void {
    this.displayedScore = 0;
    this.lastScoreThreshold = 0;
    this.scorePopScale = 1;
    this.scorePulseTimer = 0;
    this.newPBTimer = 0;
    this.newPBPlayedThisRun = false;
    if (this.scoreText) {
      this.scoreText.setText('0');
      this.scoreText.setColor('#ffffff');
      this.scoreText.setScale(1);
    }
    if (this.scoreGlow) {
      this.scoreGlow.setText('0');
      this.scoreGlow.setAlpha(0.4);
      this.scoreGlow.setScale(1);
    }
    if (this.scoreGraphics) {
      this.scoreGraphics.clear();
    }
  }

  // Initialize audio context (must be called after user interaction)
  private initAudio(): void {
    if (!this.audioContext) {
      this.audioContext = new (window.AudioContext || (window as typeof window & { webkitAudioContext: typeof AudioContext }).webkitAudioContext)();
      this.masterGain = this.audioContext.createGain();
      this.masterGain.connect(this.audioContext.destination);
      this.masterGain.gain.value = this.soundMuted ? 0 : this.soundVolume;
    }
  }

  // Set volume (0-1)
  private setVolume(volume: number): void {
    this.soundVolume = Math.max(0, Math.min(1, volume));
    if (this.masterGain && !this.soundMuted) {
      this.masterGain.gain.value = this.soundVolume;
    }
    // Update music volume
    if (this.musicAudio && !this.soundMuted) {
      this.musicAudio.volume = this.soundVolume * 0.15;
    }
    // Update slider display
    const fill = document.getElementById('volume-fill');
    if (fill) fill.style.height = `${this.soundVolume * 100}%`;
    this.updateVolumeIcon();
  }

  // Toggle mute
  private toggleMute(): void {
    this.soundMuted = !this.soundMuted;
    if (this.masterGain) {
      this.masterGain.gain.value = this.soundMuted ? 0 : this.soundVolume;
    }
    // Update music volume
    if (this.musicAudio) {
      this.musicAudio.volume = this.soundMuted ? 0 : this.soundVolume * 0.15;
    }
    this.updateVolumeIcon();
  }

  // Update volume icon based on state
  private updateVolumeIcon(): void {
    const btn = document.getElementById('volume-btn');
    if (btn) {
      btn.classList.remove('muted', 'low');
      if (this.soundMuted || this.soundVolume === 0) {
        btn.classList.add('muted');
      } else if (this.soundVolume < 0.5) {
        btn.classList.add('low');
      }
    }
  }

  // Play random music track with fade in
  private playMusic(): void {
    // Stop any existing music
    this.stopMusic();

    // Pick random track
    const trackIndex = Math.floor(Math.random() * this.musicTracks.length);
    const track = this.musicTracks[trackIndex];
    this.musicAudio = new Audio(`/music/${track}`);

    // Start at 0 volume for fade in
    const targetVolume = this.soundMuted ? 0 : this.soundVolume * 0.15;
    this.musicAudio.volume = 0;

    // When track ends, play another random track (if still running)
    this.musicAudio.addEventListener('ended', () => {
      if (this.isRunning && !this.isDying) {
        this.playMusic(); // Play next random track
      }
    });

    // Handle errors - try to recover by playing another track
    this.musicAudio.addEventListener('error', (e) => {
      console.warn('Music playback error:', e);
      if (this.isRunning && !this.isDying) {
        setTimeout(() => this.playMusic(), 500); // Retry with another track
      }
    });

    this.musicAudio.play().catch(err => {
      console.log('Music autoplay blocked:', err);
    });

    // Fade in over 1 second
    const audio = this.musicAudio;
    const startTime = Date.now();
    const fadeIn = () => {
      if (!this.musicAudio || this.musicAudio !== audio) return;
      const elapsed = Date.now() - startTime;
      const progress = Math.min(1, elapsed / 1000);
      audio.volume = targetVolume * progress;
      if (progress < 1) {
        requestAnimationFrame(fadeIn);
      }
    };
    requestAnimationFrame(fadeIn);

    // Update track info display
    const trackInfo = document.getElementById('track-info');
    const trackNumber = document.getElementById('track-number');
    const trackName = document.getElementById('track-name');
    if (trackInfo && trackNumber && trackName) {
      trackInfo.classList.add('visible');
      trackNumber.textContent = `TRACK ${trackIndex + 1}/${this.musicTracks.length}`;
      // Remove .mp3 extension for display
      trackName.textContent = track.replace('.mp3', '');
    }
  }

  // Stop music immediately
  private stopMusic(): void {
    if (this.musicAudio) {
      this.musicAudio.pause();
      this.musicAudio = null;
    }
    // Hide track info
    const trackInfo = document.getElementById('track-info');
    if (trackInfo) trackInfo.classList.remove('visible');
  }

  // Fade out music over duration (ms)
  private fadeOutMusic(duration: number = 1500): void {
    if (!this.musicAudio) return;

    const audio = this.musicAudio;
    const startVolume = audio.volume;
    const startTime = Date.now();

    const fade = () => {
      const elapsed = Date.now() - startTime;
      const progress = Math.min(1, elapsed / duration);
      audio.volume = startVolume * (1 - progress);

      if (progress < 1) {
        requestAnimationFrame(fade);
      } else {
        audio.pause();
        this.musicAudio = null;
        // Hide track info
        const trackInfo = document.getElementById('track-info');
        if (trackInfo) trackInfo.classList.remove('visible');
      }
    };

    requestAnimationFrame(fade);
  }

  // Create volume control UI
  private createVolumeControl(): void {
    // Check if already exists
    if (document.getElementById('volume-control')) return;

    const container = document.createElement('div');
    container.id = 'volume-control';
    container.innerHTML = `
      <div id="audio-row">
        <div id="track-info">
          <span id="track-number"></span>
          <span id="track-name"></span>
        </div>
        <button id="volume-btn" title="Toggle mute">
          <svg id="volume-icon" width="24" height="24" viewBox="0 0 16 16" style="image-rendering: pixelated;">
            <rect x="1" y="5" width="3" height="6" fill="currentColor"/>
            <polygon points="4,5 8,2 8,14 4,11" fill="currentColor"/>
            <rect x="10" y="4" width="2" height="2" fill="currentColor" class="wave1"/>
            <rect x="10" y="7" width="2" height="2" fill="currentColor" class="wave1"/>
            <rect x="10" y="10" width="2" height="2" fill="currentColor" class="wave1"/>
            <rect x="13" y="3" width="2" height="2" fill="currentColor" class="wave2"/>
            <rect x="13" y="7" width="2" height="2" fill="currentColor" class="wave2"/>
            <rect x="13" y="11" width="2" height="2" fill="currentColor" class="wave2"/>
          </svg>
        </button>
      </div>
      <div id="volume-slider-container">
        <div id="volume-track">
          <div id="volume-fill" style="height: 60%"></div>
        </div>
      </div>
    `;
    document.body.appendChild(container);

    // Add styles
    const style = document.createElement('style');
    style.textContent = `
      #volume-control {
        position: fixed;
        top: 12px;
        right: 240px;
        z-index: 201;
        display: flex;
        flex-direction: column;
        align-items: flex-end;
      }
      #audio-row {
        display: flex;
        align-items: center;
        gap: 12px;
      }
      #volume-btn {
        width: 36px;
        height: 36px;
        border: 2px solid rgba(255, 204, 0, 0.5);
        background: rgba(0, 0, 0, 0.6);
        border-radius: 4px;
        cursor: pointer;
        display: flex;
        align-items: center;
        justify-content: center;
        transition: all 0.15s;
        color: #fff;
        flex-shrink: 0;
      }
      #volume-btn:hover {
        background: rgba(0, 0, 0, 0.8);
        border-color: #ffcc00;
        color: #ffcc00;
      }
      #volume-btn.muted .wave1,
      #volume-btn.muted .wave2 {
        display: none;
      }
      #volume-btn.low .wave2 {
        display: none;
      }
      #track-info {
        display: none;
        flex-direction: column;
        align-items: flex-end;
        text-align: right;
        font-family: "Press Start 2P", monospace;
        text-shadow: 0 0 8px rgba(255, 204, 0, 0.6), 0 0 16px rgba(255, 136, 0, 0.4);
      }
      #track-info.visible {
        display: flex;
      }
      #track-number {
        font-size: 8px;
        color: #ffcc00;
        opacity: 0.8;
      }
      #track-name {
        font-size: 10px;
        color: #fff;
        max-width: 180px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      #volume-slider-container {
        position: absolute;
        top: 42px;
        right: 0;
        width: 30px;
        height: 80px;
        background: rgba(0, 0, 0, 0.8);
        border: 2px solid rgba(255, 204, 0, 0.5);
        border-radius: 4px;
        padding: 8px 6px;
        opacity: 0;
        pointer-events: none;
        transition: opacity 0.2s;
      }
      #volume-control:hover #volume-slider-container {
        opacity: 1;
        pointer-events: auto;
      }
      #volume-track {
        width: 100%;
        height: 100%;
        background: rgba(255, 255, 255, 0.2);
        border-radius: 2px;
        position: relative;
        cursor: pointer;
      }
      #volume-fill {
        position: absolute;
        bottom: 0;
        left: 0;
        width: 100%;
        background: linear-gradient(to top, #ffcc00, #ff8800);
        border-radius: 2px;
        transition: height 0.1s;
      }
    `;
    document.head.appendChild(style);

    // Event listeners
    const btn = document.getElementById('volume-btn');
    const track = document.getElementById('volume-track');

    btn?.addEventListener('click', () => this.toggleMute());

    // Drag to adjust volume
    let isDragging = false;
    const updateVolumeFromEvent = (e: MouseEvent) => {
      if (!track) return;
      const rect = track.getBoundingClientRect();
      const y = Math.max(0, Math.min(rect.height, rect.bottom - e.clientY));
      const volume = y / rect.height;
      this.soundMuted = false;
      this.setVolume(volume);
    };

    track?.addEventListener('mousedown', (e) => {
      isDragging = true;
      updateVolumeFromEvent(e);
    });

    document.addEventListener('mousemove', (e) => {
      if (isDragging) updateVolumeFromEvent(e);
    });

    document.addEventListener('mouseup', () => {
      isDragging = false;
    });
  }

  // Play an 8-bit style sound using Web Audio API
  private playSound(type: 'jump' | 'doubleJump' | 'dash' | 'land' | 'death' | 'milestone' | 'newPB'): void {
    if (this.soundMuted) return;
    this.initAudio();
    if (!this.audioContext || !this.masterGain) return;

    const ctx = this.audioContext;
    const now = ctx.currentTime;

    // Create oscillator and gain nodes
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(this.masterGain);

    switch (type) {
      case 'jump':
        // Quick upward pitch sweep
        osc.type = 'square';
        osc.frequency.setValueAtTime(200, now);
        osc.frequency.exponentialRampToValueAtTime(600, now + 0.1);
        gain.gain.setValueAtTime(0.05, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.1);
        osc.start(now);
        osc.stop(now + 0.1);
        break;

      case 'doubleJump':
        // Higher pitched jump with wobble
        osc.type = 'square';
        osc.frequency.setValueAtTime(400, now);
        osc.frequency.exponentialRampToValueAtTime(900, now + 0.08);
        osc.frequency.exponentialRampToValueAtTime(700, now + 0.12);
        gain.gain.setValueAtTime(0.04, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.12);
        osc.start(now);
        osc.stop(now + 0.12);
        break;

      case 'dash':
        // Whoosh sound - noise-like with pitch drop
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(300, now);
        osc.frequency.exponentialRampToValueAtTime(100, now + 0.15);
        gain.gain.setValueAtTime(0.03, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.15);
        osc.start(now);
        osc.stop(now + 0.15);
        break;

      case 'land':
        // Soft thud
        osc.type = 'sine';
        osc.frequency.setValueAtTime(150, now);
        osc.frequency.exponentialRampToValueAtTime(60, now + 0.08);
        gain.gain.setValueAtTime(0.06, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.08);
        osc.start(now);
        osc.stop(now + 0.08);
        break;

      case 'death':
        // Sad descending tone
        osc.type = 'square';
        osc.frequency.setValueAtTime(400, now);
        osc.frequency.exponentialRampToValueAtTime(100, now + 0.4);
        gain.gain.setValueAtTime(0.05, now);
        gain.gain.linearRampToValueAtTime(0.03, now + 0.2);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.4);
        osc.start(now);
        osc.stop(now + 0.4);
        break;

      case 'milestone':
        // Cheerful ding - two quick notes
        osc.type = 'square';
        osc.frequency.setValueAtTime(523, now); // C5
        osc.frequency.setValueAtTime(659, now + 0.08); // E5
        osc.frequency.setValueAtTime(784, now + 0.16); // G5
        gain.gain.setValueAtTime(0.03, now);
        gain.gain.setValueAtTime(0.03, now + 0.08);
        gain.gain.setValueAtTime(0.03, now + 0.16);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.3);
        osc.start(now);
        osc.stop(now + 0.3);
        break;

      case 'newPB':
        // Triumphant fanfare - ascending arpeggio
        osc.type = 'square';
        osc.frequency.setValueAtTime(523, now);      // C5
        osc.frequency.setValueAtTime(659, now + 0.1); // E5
        osc.frequency.setValueAtTime(784, now + 0.2); // G5
        osc.frequency.setValueAtTime(1047, now + 0.3); // C6
        gain.gain.setValueAtTime(0.04, now);
        gain.gain.setValueAtTime(0.04, now + 0.1);
        gain.gain.setValueAtTime(0.04, now + 0.2);
        gain.gain.setValueAtTime(0.05, now + 0.3);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.5);
        osc.start(now);
        osc.stop(now + 0.5);
        break;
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

    // Reset score display
    this.resetScoreDisplay();

    // Clear golden trail particles
    this.goldenTrail = [];

    // Stop keep-alive if active
    this.stopKeepAlive();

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

      // Reset score display for new run
      this.resetScoreDisplay();

      // Exit idle state
      this.isIdle = false;
      this.isRunning = true;
      this.isStarting = false;

      // Start walking animation
      this.playerSprite.play('santa-walk');

      // Start keep-alive interval (every 10 seconds)
      this.startKeepAlive();

      // Start music
      this.playMusic();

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
   * Start the keep-alive interval for an active run
   */
  private startKeepAlive(): void {
    this.stopKeepAlive(); // Clear any existing interval

    if (!this.runId || this.runId.startsWith('dev-')) {
      return; // Don't send keep-alive for dev runs
    }

    this.keepAliveIntervalId = setInterval(async () => {
      if (!this.runId || !this.isRunning) {
        this.stopKeepAlive();
        return;
      }

      const isActive = await keepAlive(this.runId);
      if (!isActive) {
        console.warn('[KeepAlive] Run expired, resetting to idle');
        this.handleRunExpired();
      }
    }, 10000); // Every 10 seconds
  }

  /**
   * Stop the keep-alive interval
   */
  private stopKeepAlive(): void {
    if (this.keepAliveIntervalId !== null) {
      clearInterval(this.keepAliveIntervalId);
      this.keepAliveIntervalId = null;
    }
  }

  /**
   * Handle when a run expires (e.g., user tabbed out for too long)
   */
  private handleRunExpired(): void {
    this.stopKeepAlive();
    this.enterIdleState();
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

      // Read input (reuse object to avoid allocation)
      this.currentInput.left = this.cursors.left?.isDown || this.aKey.isDown;
      this.currentInput.right = this.cursors.right?.isDown || this.dKey.isDown;
      this.currentInput.jump = this.cursors.up?.isDown || this.spaceKey.isDown || this.wKey.isDown;
      this.currentInput.slide = this.cursors.down?.isDown || this.sKey.isDown;

      // Record input (copy to avoid mutation issues)
      this.inputs.push({ ...this.currentInput });

      // Advance simulation
      const alive = this.simulation.tick(this.currentInput);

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
    if (this.escKey.isDown) {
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

    // Stop keep-alive since run is ending
    this.stopKeepAlive();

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

    // Continue spawning trail during death (while still moving)
    if (Math.abs(this.deathVelocityX) > 2 || Math.abs(this.deathVelocityY) > 2) {
      this.goldenTrail.push({
        x: this.deathX + 14,
        y: this.deathY + 10,
        vx: 0,
        vy: 0,
        life: 1.0,
        size: 0,
      });
      // Keep max 60 points
      while (this.goldenTrail.length > 60) {
        this.goldenTrail.shift();
      }
    }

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

    // Render with frozen camera (render() now handles isDying state)
    this.render();

    // Check if Santa has fallen off screen
    const playerScreenY = this.deathY + (-this.frozenCameraY) + fromFixed(Constants.PLAYER_HEIGHT) / 2;
    if (playerScreenY > this.scale.height + 200) {
      this.isDying = false;
      this.endGame();
    }
  }

  private render(): void {
    const state = this.simulation.getState();
    // Use frozen values when dying, live values otherwise
    const scrollX = this.isDying ? this.frozenScrollX : fromFixed(state.scrollX);
    const cameraOffsetY = this.isDying ? -this.frozenCameraY : -this.cameraY;

    // Cache screen dimensions to avoid repeated property access
    const screenW = this.scale.width;
    const screenH = this.scale.height;

    // Update flicker time for window animations
    this.flickerTime += 0.016; // ~60fps

    // Player appears at 1/3 screen width
    const playerScreenX = screenW / 3;

    // Draw retro pixel art background with depth layers
    this.backgroundGraphics.clear();

    // Deep night sky with richer blue/purple gradient bands
    const bandHeight = screenH / this.skyColors.length;
    for (let i = 0; i < this.skyColors.length; i++) {
      this.backgroundGraphics.fillStyle(this.skyColors[i]);
      this.backgroundGraphics.fillRect(0, i * bandHeight, screenW, bandHeight + 1);
    }

    // Subtle upper-sky glow bands (aurora-ish haze)
    for (const band of this.upperGlow) {
      this.backgroundGraphics.fillStyle(band.color, band.alpha);
      this.backgroundGraphics.fillRect(0, screenH * band.y, screenW, screenH * 0.12);
    }

    // Stars - small pixel dots
    this.backgroundGraphics.fillStyle(0xffffff);
    for (const star of this.starPositions) {
      this.backgroundGraphics.fillRect(star.x * screenW, star.y * screenH, 2, 2);
    }
    // Dimmer stars
    this.backgroundGraphics.fillStyle(0x888899);
    for (const star of this.dimStars) {
      this.backgroundGraphics.fillRect(star.x * screenW, star.y * screenH, 1, 1);
    }

    // Larger glow stars for depth
    for (const star of this.glowStars) {
      const sx = star.x * screenW;
      const sy = star.y * screenH;
      this.backgroundGraphics.fillStyle(0x8aa5ff, 0.15);
      this.backgroundGraphics.fillCircle(sx, sy, star.r + 6);
      this.backgroundGraphics.fillStyle(0xcfd8ff, 0.35);
      this.backgroundGraphics.fillCircle(sx, sy, star.r);
    }

    // Neon city glow at horizon - stronger gradient for neon ambience
    const horizonY = screenH * 0.45 + cameraOffsetY * 0.05;
    const glowHeight = 260;
    for (let i = 0; i < this.horizonGlowColors.length; i++) {
      const bandY = horizonY - glowHeight + (i * glowHeight / this.horizonGlowColors.length);
      const bandH = glowHeight / this.horizonGlowColors.length + 1;
      this.backgroundGraphics.fillStyle(this.horizonGlowColors[i].color, this.horizonGlowColors[i].alpha);
      this.backgroundGraphics.fillRect(0, bandY, screenW, bandH);
    }

    // Blue haze band to soften horizon
    this.backgroundGraphics.fillStyle(0x4f6bff, 0.12);
    this.backgroundGraphics.fillRect(0, horizonY - 60, screenW, 160);
    this.backgroundGraphics.fillStyle(0x7a4cff, 0.08);
    this.backgroundGraphics.fillRect(0, horizonY - 20, screenW, 120);

    // Distant city mist to make skyline glow
    this.backgroundGraphics.fillStyle(0x8bb0ff, 0.08);
    this.backgroundGraphics.fillRect(0, horizonY + 10, screenW, 180);

    // Soft bokeh orbs around skyline
    for (const orb of this.bokehOrbs) {
      this.backgroundGraphics.fillStyle(orb.color, orb.a);
      this.backgroundGraphics.fillCircle(screenW * orb.x, screenH * orb.y, orb.r);
      this.backgroundGraphics.fillStyle(orb.color, orb.a * 0.6);
      this.backgroundGraphics.fillCircle(screenW * orb.x, screenH * orb.y, orb.r + 10);
    }

    // Layer 1: Far distant mountains (smallest, darkest)
    const far2Parallax = scrollX * 0.008;
    const far2BaseY = screenH * 0.38 + cameraOffsetY * 0.01;
    const far2X = -(far2Parallax % 1200);
    const far2Peaks = [
      { x: 0.15, h: 0.5 }, { x: 0.35, h: 0.7 }, { x: 0.55, h: 0.55 }, { x: 0.8, h: 0.65 },
    ];
    this.drawJaggedMountain(far2X, far2BaseY, far2Peaks, 0x101218, screenW + 300, 3, 111);
    this.drawMountainLights(far2X, far2BaseY, far2Peaks, screenW + 300, 8, 111, 0.3);

    // Layer 2: Far mountains
    const farParallax = scrollX * 0.012;
    const farBaseY = screenH * 0.4 + cameraOffsetY * 0.015;
    const farX = -(farParallax % 1000);
    const farPeaks = [
      { x: 0.1, h: 0.6 }, { x: 0.3, h: 0.85 }, { x: 0.5, h: 0.65 }, { x: 0.7, h: 0.75 }, { x: 0.9, h: 0.5 },
    ];
    this.drawJaggedMountain(farX, farBaseY, farPeaks, 0x141620, screenW + 250, 4, 222);
    this.drawMountainLights(farX, farBaseY, farPeaks, screenW + 250, 12, 222, 0.4);

    // Layer 3: Mid mountains (larger, more detail)
    const midParallax = scrollX * 0.018;
    const midBaseY = screenH * 0.42 + cameraOffsetY * 0.025;
    const midX = -(midParallax % 900);
    const midPeaks = [
      { x: 0.2, h: 0.75 }, { x: 0.45, h: 0.95 }, { x: 0.65, h: 0.7 }, { x: 0.85, h: 0.8 },
    ];
    this.drawJaggedMountain(midX, midBaseY, midPeaks, 0x181a28, screenW + 200, 5, 333);
    this.drawMountainLights(midX, midBaseY, midPeaks, screenW + 200, 18, 333, 0.5);

    // Layer 4: Near mountains (closest, most detail)
    const nearParallax = scrollX * 0.025;
    const nearBaseY = screenH * 0.44 + cameraOffsetY * 0.035;
    const nearX = -(nearParallax % 800);
    const nearPeaks = [
      { x: 0.15, h: 0.7 }, { x: 0.4, h: 1.0 }, { x: 0.6, h: 0.8 }, { x: 0.8, h: 0.85 },
    ];
    this.drawJaggedMountain(nearX, nearBaseY, nearPeaks, 0x1c1e30, screenW + 150, 6, 444);
    this.drawMountainLights(nearX, nearBaseY, nearPeaks, screenW + 150, 25, 444, 0.6);

    // Low fog in front of mountains
    this.backgroundGraphics.fillStyle(0x2a2f4f, 0.2);
    this.backgroundGraphics.fillRect(0, nearBaseY - 30, screenW, 100)

    // Neon radio tower (ovals, triangles, spheres, rectangles)
    const towerParallax = scrollX * 0.03;
    const towerX = screenW * 0.14 - (towerParallax % 600);
    const towerBaseY = screenH * 0.44 + cameraOffsetY * 0.04;
    const towerHeight = screenH * 0.46;
    const towerTopY = towerBaseY - towerHeight;

    // Main shaft (rect + inner neon)
    this.backgroundGraphics.fillStyle(0x222436);
    this.backgroundGraphics.fillRect(towerX - 7, towerTopY + 20, 14, towerHeight - 10);
    this.backgroundGraphics.fillStyle(0xff6bb5, 0.85);
    this.backgroundGraphics.fillRect(towerX - 3, towerTopY + 30, 6, towerHeight - 30);
    this.backgroundGraphics.fillStyle(0x66ccff, 0.7);
    this.backgroundGraphics.fillRect(towerX - 2, towerTopY + 40, 4, towerHeight * 0.6);

    // Wide deck (oval)
    const deckY = towerTopY + towerHeight * 0.45;
    const deckW = 64;
    const deckH = 22;
    this.backgroundGraphics.fillStyle(0x2b2d40);
    this.backgroundGraphics.fillEllipse(towerX, deckY, deckW, deckH);
    this.backgroundGraphics.fillStyle(0x1f2132);
    this.backgroundGraphics.fillEllipse(towerX, deckY + 3, deckW - 10, deckH - 8);
    this.backgroundGraphics.fillStyle(0x66ccff, 0.85);
    this.backgroundGraphics.fillRect(towerX - 24, deckY - 2, 48, 4);

    // Lower ring (oval)
    const lowerRingY = deckY + 18;
    this.backgroundGraphics.fillStyle(0x2a2c3d);
    this.backgroundGraphics.fillEllipse(towerX, lowerRingY, 52, 16);
    this.backgroundGraphics.fillStyle(0x66ccff, 0.7);
    this.backgroundGraphics.fillRect(towerX - 18, lowerRingY - 2, 36, 4);

    // Upper small cap (oval dome)
    const capY = deckY - 16;
    this.backgroundGraphics.fillStyle(0x2b2d40);
    this.backgroundGraphics.fillEllipse(towerX, capY, 38, 14);
    this.backgroundGraphics.fillStyle(0x66ccff, 0.7);
    this.backgroundGraphics.fillRect(towerX - 12, capY - 1, 24, 3);

    // Spire (stacked triangles) + top sphere
    const spireBaseY = capY - 8;
    this.backgroundGraphics.fillStyle(0x2b2d40);
    this.backgroundGraphics.beginPath();
    this.backgroundGraphics.moveTo(towerX - 6, spireBaseY);
    this.backgroundGraphics.lineTo(towerX + 6, spireBaseY);
    this.backgroundGraphics.lineTo(towerX + 3, spireBaseY - 16);
    this.backgroundGraphics.lineTo(towerX - 3, spireBaseY - 16);
    this.backgroundGraphics.closePath();
    this.backgroundGraphics.fillPath();

    const spireMidY = spireBaseY - 18;
    this.backgroundGraphics.fillStyle(0x2b2d40);
    this.backgroundGraphics.beginPath();
    this.backgroundGraphics.moveTo(towerX - 5, spireMidY);
    this.backgroundGraphics.lineTo(towerX + 5, spireMidY);
    this.backgroundGraphics.lineTo(towerX + 2, spireMidY - 12);
    this.backgroundGraphics.lineTo(towerX - 2, spireMidY - 12);
    this.backgroundGraphics.closePath();
    this.backgroundGraphics.fillPath();

    // Spire glow nodes
    this.backgroundGraphics.fillStyle(0xff7ab5, 0.75);
    this.backgroundGraphics.fillCircle(towerX, spireBaseY - 6, 3);
    this.backgroundGraphics.fillStyle(0xff7ab5, 0.6);
    this.backgroundGraphics.fillCircle(towerX, spireMidY - 6, 2);

    // Top sphere with beacon glow
    const topSphereY = spireMidY - 12;
    this.backgroundGraphics.fillStyle(0xff7ab5, 0.9);
    this.backgroundGraphics.fillCircle(towerX, topSphereY, 4);
    const beaconBlink = Math.sin(this.flickerTime * 3) > 0;
    if (beaconBlink) {
      this.backgroundGraphics.fillStyle(0xff9ccd, 0.35);
      this.backgroundGraphics.fillCircle(towerX, topSphereY, 10);
      this.backgroundGraphics.fillStyle(0xffb5dd, 0.2);
      this.backgroundGraphics.fillCircle(towerX, topSphereY, 16);
    }

    // Glow column behind tower (cap at beacon height)
    const glowTopY = topSphereY - 2;
    const towerGlowHeight = towerBaseY - glowTopY + 40;
    this.backgroundGraphics.fillStyle(0x5aa6ff, 0.16);
    this.backgroundGraphics.fillRect(towerX - 26, glowTopY, 52, towerGlowHeight);
    this.backgroundGraphics.fillStyle(0xff5ab0, 0.12);
    this.backgroundGraphics.fillRect(towerX - 14, glowTopY + 8, 28, towerGlowHeight - 20);

    // FAR background layer - very dark silhouettes (parallax 0.05)
    const farParallaxX = scrollX * 0.05;
    const farSpacing = 400;
    const farNumBuildings = Math.ceil(screenW / farSpacing) + 3;
    this.backgroundGraphics.fillStyle(0x0c0c14); // Darker for more contrast
    for (let i = 0; i < farNumBuildings; i++) {
      const baseX = i * farSpacing;
      const offsetX = farParallaxX % farSpacing;
      const buildingX = baseX - offsetX;
      const buildingIndex = Math.floor((farParallaxX + baseX) / farSpacing);
      const buildingHeight = 150 + ((buildingIndex * 47) % 200);
      const buildingWidth = 180 + ((buildingIndex * 29) % 120);
      const baseY = screenH * 0.45 + cameraOffsetY * 0.05;
      this.backgroundGraphics.fillRect(buildingX, baseY - buildingHeight, buildingWidth, buildingHeight + 800);
    }
    // Haze in front of far layer (full height, stronger near horizon)
    const farLayerY = screenH * 0.45 + cameraOffsetY * 0.05;
    const farHaze = [
      { color: 0x4b5cff, alpha: 0.04 },
      { color: 0x6a3aaa, alpha: 0.03 },
    ];
    for (const haze of farHaze) {
      this.backgroundGraphics.fillStyle(haze.color, haze.alpha);
      this.backgroundGraphics.fillRect(0, 0, screenW, screenH);
    }
    // Slightly stronger band centered on horizon
    this.backgroundGraphics.fillStyle(0x5f7bff, 0.07);
    this.backgroundGraphics.fillRect(0, farLayerY - 80, screenW, 180);

    // MID background layer - darker silhouettes with neon window lights (parallax 0.1)
    const midParallaxX = scrollX * 0.1;
    const midSpacing = 300;
    const midNumBuildings = Math.ceil(screenW / midSpacing) + 3;
    // Background neon colors (dimmer versions for distance)
    const bgNeonColors = [0x3a1830, 0x182838, 0x301838, 0x183030, 0x382818, 0x381820];
    for (let i = 0; i < midNumBuildings; i++) {
      const baseX = i * midSpacing;
      const offsetX = midParallaxX % midSpacing;
      const buildingX = baseX - offsetX;
      const buildingIndex = Math.floor((midParallaxX + baseX) / midSpacing);
      const buildingHeight = 180 + ((buildingIndex * 41) % 250);
      const buildingWidth = 140 + ((buildingIndex * 31) % 100);
      const baseY = screenH * 0.5 + cameraOffsetY * 0.1;
      const roofY = baseY - buildingHeight;

      // 3D dimensions (same structure as foreground)
      const midSideWidth = 18;
      const midTopDepth = 10; // How far the left edge extends UP
      const midSnowDepth = 10;
      const midTrailingInset = 25;
      const frontStartX = buildingX + midSideWidth;
      const sideTopY = roofY - midTopDepth; // Left edge is HIGHER than right

      // Building body
      this.backgroundGraphics.fillStyle(0x12121a);
      this.backgroundGraphics.fillRect(frontStartX, roofY, buildingWidth - midSideWidth, buildingHeight + 800);

      // Side panel with gradient - diagonal from (buildingX, sideTopY) to (frontStartX, roofY)
      for (let g = 0; g < 4; g++) {
        const t = g / 4;
        const tNext = (g + 1) / 4;
        const brightness = 0.25 + t * 0.5;
        const r = Math.floor(0x18 * brightness);
        const gb = Math.floor(0x20 * brightness);
        this.backgroundGraphics.fillStyle((r << 16) | (r << 8) | gb);
        const x1 = buildingX + midSideWidth * t;
        const x2 = buildingX + midSideWidth * tNext;
        // Diagonal top: goes from sideTopY (at left) DOWN to roofY (at right)
        const topY1 = sideTopY + midTopDepth * t;
        const topY2 = sideTopY + midTopDepth * tNext;
        this.backgroundGraphics.beginPath();
        this.backgroundGraphics.moveTo(x1, topY1);
        this.backgroundGraphics.lineTo(x2, topY2);
        this.backgroundGraphics.lineTo(x2, baseY + 800);
        this.backgroundGraphics.lineTo(x1, baseY + 800);
        this.backgroundGraphics.closePath();
        this.backgroundGraphics.fillPath();
      }

      // Snow on leading edge - triangle from main roof corner down to diagonal edge
      this.backgroundGraphics.fillStyle(0xf0f0f8);
      this.backgroundGraphics.beginPath();
      this.backgroundGraphics.moveTo(frontStartX, roofY - midSnowDepth);   // Top-right (meets main roof snow)
      this.backgroundGraphics.lineTo(frontStartX, roofY);                  // Bottom-right (roof level)
      this.backgroundGraphics.lineTo(buildingX, sideTopY);                 // Bottom-left (at diagonal edge corner)
      this.backgroundGraphics.closePath();
      this.backgroundGraphics.fillPath();

      // Snow on main rooftop
      this.backgroundGraphics.fillStyle(0xf0f0f8);
      this.backgroundGraphics.fillRect(frontStartX, roofY - midSnowDepth, buildingWidth - midSideWidth - midTrailingInset, midSnowDepth);
      // Trailing edge snow (angled inward at top)
      this.backgroundGraphics.beginPath();
      this.backgroundGraphics.moveTo(buildingX + buildingWidth - midTrailingInset, roofY - midSnowDepth);
      this.backgroundGraphics.lineTo(buildingX + buildingWidth, roofY);
      this.backgroundGraphics.lineTo(buildingX + buildingWidth - midTrailingInset, roofY);
      this.backgroundGraphics.closePath();
      this.backgroundGraphics.fillPath();

      // Window grid with varied neon colors and flickering
      const midMaxRows = Math.ceil((screenH - (baseY - buildingHeight)) / 40);
      for (let wy = 0; wy < midMaxRows; wy++) {
        for (let wx = 0; wx < buildingWidth / 35; wx++) {
          const windowX = buildingX + 15 + wx * 35;
          if (windowX + 12 > buildingX + buildingWidth - 10) continue;
          if ((buildingIndex + wx + wy) % 3 !== 0) {
            // Pick neon color with flicker effect (1 in 4 windows flicker)
            const colorIdx = (buildingIndex + wx * 3 + wy * 7) % bgNeonColors.length;
            let color = bgNeonColors[colorIdx];
            const flickerSeed = (buildingIndex * 17 + wx * 31 + wy * 47) % 100;
            if (flickerSeed % 4 === 0) {
              // Smooth flicker - brighter range for dim background windows
              const phase = flickerSeed * 0.5;
              const flicker = 0.4 + 0.6 * Math.sin(this.flickerTime * 0.4 + phase);
              // Boost the color brightness when flickering up
              const boost = 1.0 + flicker * 0.5;
              const r = Math.min(255, Math.floor(((color >> 16) & 0xff) * boost));
              const g = Math.min(255, Math.floor(((color >> 8) & 0xff) * boost));
              const b = Math.min(255, Math.floor((color & 0xff) * boost));
              color = (r << 16) | (g << 8) | b;
            }
            // Window glow bloom
            this.backgroundGraphics.fillStyle(color, 0.18);
            this.backgroundGraphics.fillRect(
              windowX - 2,
              baseY - buildingHeight + 18 + wy * 40,
              16, 20
            );
            this.backgroundGraphics.fillStyle(color);
            this.backgroundGraphics.fillRect(
              windowX,
              baseY - buildingHeight + 20 + wy * 40,
              12, 16
            );
          }
        }
      }
    }
    // Haze in front of mid layer (full height, stronger near horizon)
    const midLayerY = screenH * 0.5 + cameraOffsetY * 0.1;
    const midHaze = [
      { color: 0x5f7bff, alpha: 0.05 },
      { color: 0x7a4cff, alpha: 0.04 },
    ];
    for (const haze of midHaze) {
      this.backgroundGraphics.fillStyle(haze.color, haze.alpha);
      this.backgroundGraphics.fillRect(0, 0, screenW, screenH);
    }
    this.backgroundGraphics.fillStyle(0x7a4cff, 0.09);
    this.backgroundGraphics.fillRect(0, midLayerY - 90, screenW, 200);

    // NEAR background layer - more detailed silhouettes with brighter neon (parallax 0.15)
    const nearParallaxX = scrollX * 0.15;
    const nearSpacing = 250;
    const nearNumBuildings = Math.ceil(screenW / nearSpacing) + 3;
    // Brighter neon colors for near layer
    const nearNeonColors = [0x5a2850, 0x284058, 0x482858, 0x285048, 0x584028, 0x582830];
    for (let i = 0; i < nearNumBuildings; i++) {
      const baseX = i * nearSpacing;
      const offsetX = nearParallaxX % nearSpacing;
      const buildingX = baseX - offsetX;
      const buildingIndex = Math.floor((nearParallaxX + baseX) / nearSpacing);
      const buildingHeight = 200 + ((buildingIndex * 37) % 280);
      const buildingWidth = 120 + ((buildingIndex * 23) % 80);
      const baseY = screenH * 0.55 + cameraOffsetY * 0.15;
      const nearRoofY = baseY - buildingHeight;

      // 3D dimensions (same structure as foreground)
      const nearSideWidth = 22;
      const nearTopDepth = 12; // How far the left edge extends UP
      const nearSnowDepth = 12;
      const nearTrailingInset = 30;
      const nearFrontStartX = buildingX + nearSideWidth;
      const nearSideTopY = nearRoofY - nearTopDepth; // Left edge is HIGHER than right

      // Building body
      this.backgroundGraphics.fillStyle(0x161620);
      this.backgroundGraphics.fillRect(nearFrontStartX, nearRoofY, buildingWidth - nearSideWidth, buildingHeight + 800);

      // Side panel with gradient - diagonal from (buildingX, nearSideTopY) to (nearFrontStartX, nearRoofY)
      for (let g = 0; g < 4; g++) {
        const t = g / 4;
        const tNext = (g + 1) / 4;
        const brightness = 0.25 + t * 0.5;
        const r = Math.floor(0x1c * brightness);
        const gb = Math.floor(0x24 * brightness);
        this.backgroundGraphics.fillStyle((r << 16) | (r << 8) | gb);
        const x1 = buildingX + nearSideWidth * t;
        const x2 = buildingX + nearSideWidth * tNext;
        // Diagonal top: goes from nearSideTopY (at left) DOWN to nearRoofY (at right)
        const topY1 = nearSideTopY + nearTopDepth * t;
        const topY2 = nearSideTopY + nearTopDepth * tNext;
        this.backgroundGraphics.beginPath();
        this.backgroundGraphics.moveTo(x1, topY1);
        this.backgroundGraphics.lineTo(x2, topY2);
        this.backgroundGraphics.lineTo(x2, baseY + 800);
        this.backgroundGraphics.lineTo(x1, baseY + 800);
        this.backgroundGraphics.closePath();
        this.backgroundGraphics.fillPath();
      }

      // Snow on leading edge - triangle from main roof corner down to diagonal edge
      this.backgroundGraphics.fillStyle(0xf8f8ff);
      this.backgroundGraphics.beginPath();
      this.backgroundGraphics.moveTo(nearFrontStartX, nearRoofY - nearSnowDepth); // Top-right (meets main roof snow)
      this.backgroundGraphics.lineTo(nearFrontStartX, nearRoofY);                  // Bottom-right (roof level)
      this.backgroundGraphics.lineTo(buildingX, nearSideTopY);                     // Bottom-left (at diagonal edge corner)
      this.backgroundGraphics.closePath();
      this.backgroundGraphics.fillPath();

      // Snow on main rooftop
      this.backgroundGraphics.fillStyle(0xf8f8ff);
      this.backgroundGraphics.fillRect(nearFrontStartX, nearRoofY - nearSnowDepth, buildingWidth - nearSideWidth - nearTrailingInset, nearSnowDepth);
      // Trailing edge snow (angled inward at top)
      this.backgroundGraphics.beginPath();
      this.backgroundGraphics.moveTo(buildingX + buildingWidth - nearTrailingInset, nearRoofY - nearSnowDepth);
      this.backgroundGraphics.lineTo(buildingX + buildingWidth, nearRoofY);
      this.backgroundGraphics.lineTo(buildingX + buildingWidth - nearTrailingInset, nearRoofY);
      this.backgroundGraphics.closePath();
      this.backgroundGraphics.fillPath();

      // Window grid with varied neon colors and flickering
      const nearMaxRows = Math.ceil((screenH - (baseY - buildingHeight)) / 35);
      for (let wy = 0; wy < nearMaxRows; wy++) {
        for (let wx = 0; wx < (buildingWidth - 30) / 30; wx++) {
          const windowX = buildingX + 25 + wx * 30;
          if (windowX + 14 > buildingX + buildingWidth - 10) continue;
          const lit = (buildingIndex + wx + wy * 2) % 4 !== 0;
          if (lit) {
            // Pick neon color with flicker effect (1 in 4 windows flicker)
            const colorIdx = (buildingIndex + wx * 5 + wy * 11) % nearNeonColors.length;
            let color = nearNeonColors[colorIdx];
            const flickerSeed = (buildingIndex * 23 + wx * 41 + wy * 59) % 100;
            if (flickerSeed % 4 === 0) {
              // Smooth flicker - brighter range for dim background windows
              const phase = flickerSeed * 0.5;
              const flicker = 0.4 + 0.6 * Math.sin(this.flickerTime * 0.4 + phase);
              // Boost the color brightness when flickering up
              const boost = 1.0 + flicker * 0.5;
              const r = Math.min(255, Math.floor(((color >> 16) & 0xff) * boost));
              const g = Math.min(255, Math.floor(((color >> 8) & 0xff) * boost));
              const b = Math.min(255, Math.floor((color & 0xff) * boost));
              color = (r << 16) | (g << 8) | b;
            }
            // Window glow bloom
            this.backgroundGraphics.fillStyle(color, 0.25);
            this.backgroundGraphics.fillRect(
              windowX - 3,
              baseY - buildingHeight + 12 + wy * 35,
              20, 24
            );
            this.backgroundGraphics.fillStyle(color);
          } else {
            this.backgroundGraphics.fillStyle(0x0a0a12);
          }
          this.backgroundGraphics.fillRect(
            windowX,
            baseY - buildingHeight + 15 + wy * 35,
            14, 20
          );
        }
      }
    }
    // Haze in front of near layer (separates from foreground)
    const nearLayerY = screenH * 0.55 + cameraOffsetY * 0.15;
    for (const haze of this.nearHaze) {
      this.backgroundGraphics.fillStyle(haze.color, haze.alpha);
      this.backgroundGraphics.fillRect(0, 0, screenW, screenH);
    }
    this.backgroundGraphics.fillStyle(0x77a2ff, 0.1);
    this.backgroundGraphics.fillRect(0, nearLayerY - 100, screenW, 230);

    // Update and draw snowflakes (pixel-style squares instead of circles)
    // Snow blows left relative to Santa's speed (appears to rush past as he runs)
    // When idle, snow just drifts gently
    const playerVx = this.isIdle ? 0 : fromFixed(state.player.vx);
    const snowHorizontalSpeed = playerVx * 0.60; // Scale down the effect

    for (const flake of this.snowflakes) {
      flake.y += flake.speed;
      // Move snow left based on Santa's horizontal speed, plus gentle drift
      flake.x -= snowHorizontalSpeed + Math.sin(flake.y * 0.01) * 0.3;

      if (flake.y > screenH) {
        flake.y = -5;
        flake.x = Math.random() * screenW;
      }
      if (flake.x < 0) flake.x = screenW;
      if (flake.x > screenW) flake.x = 0;

      // Pixel-style snowflakes (squares)
      // Use same parallax as near background layer (0.15) so snow sits in that depth layer
      const size = Math.ceil(flake.size);
      this.backgroundGraphics.fillStyle(0xffffff);
      this.backgroundGraphics.fillRect(Math.floor(flake.x), Math.floor(flake.y + cameraOffsetY * 0.15), size, size);
    }

    // Player position calculation
    const playerHeight = fromFixed(Constants.PLAYER_HEIGHT);
    const playerWidth = fromFixed(Constants.PLAYER_WIDTH);
    const santaYOffset = 11; // Move Santa down slightly for visual alignment with rooftops

    let playerSpriteX: number;
    let playerSpriteY: number;

    if (this.isDying) {
      // Death animation - use falling death position
      const playerDeathScreenX = this.deathX - this.frozenScrollX + playerScreenX - fromFixed(Constants.PLAYER_START_X);
      playerSpriteX = playerDeathScreenX + playerWidth / 2;
      playerSpriteY = this.deathY + cameraOffsetY + playerHeight / 2 + santaYOffset;
    } else {
      // Normal gameplay - use simulation position
      const playerWorldY = fromFixed(state.player.y);
      playerSpriteX = playerScreenX + playerWidth / 2;
      playerSpriteY = playerWorldY + cameraOffsetY + playerHeight / 2 + santaYOffset;
    }
    this.playerSprite.setPosition(playerSpriteX, playerSpriteY);

    // Flip Santa to face left briefly when slowdown starts (visual cue)
    const spriteScale = 3;
    const flipDuration = 24; // Only flip for first ~0.2 seconds (24 ticks at 120 tick rate)
    if (state.player.isSlowingDown && state.player.slowdownTicks > 45 - flipDuration) {
      this.playerSprite.setScale(-spriteScale, spriteScale); // Flip horizontally
    } else {
      this.playerSprite.setScale(spriteScale, spriteScale); // Normal facing right
    }

    // Clear glow graphics (no longer drawing Santa glow)
    this.glowGraphics.clear();

    // Clear moon graphics (no longer drawing moon)
    this.moonGraphics.clear();

    // Position vignette overlay centered on Santa
    this.updateVignettePosition(playerSpriteX, playerSpriteY);

    // Draw speed lines when dashing
    if (state.player.isDashing) {
      this.drawSpeedLines(playerSpriteX, playerSpriteY, state.player.dashTicks);
      // Play dash sound when dash starts
      if (!this.wasDashing) {
        this.playSound('dash');
      }
    }
    this.wasDashing = state.player.isDashing;

    // Detect jumps and play sounds
    if (state.player.jumpsRemaining < this.lastJumpsRemaining) {
      if (state.player.jumpsRemaining === 1 && this.lastJumpsRemaining === 2) {
        // First jump
        this.playSound('jump');
      } else if (state.player.jumpsRemaining === 0 && this.lastJumpsRemaining === 1) {
        // Double jump
        this.playSound('doubleJump');
        this.doubleJumpEffectTicks = 15; // Show effect for ~0.125 seconds
      }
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

    for (const platform of state.platforms) {
      const px = fromFixed(platform.x) - scrollX + playerScreenX - fromFixed(Constants.PLAYER_START_X);
      const py = fromFixed(platform.y) + cameraOffsetY;
      const pw = fromFixed(platform.width);

      // Skip platforms that are completely off screen (with margin for billboards)
      const margin = 500; // Extra margin for tall structures like billboards
      if (px + pw < -margin || px > screenW + margin) {
        continue;
      }

      const worldX = fromFixed(platform.x); // World position for consistent window appearance
      const buildingType = platform.buildingType || 'standard';
      const colorIndex = platform.colorIndex || 0;
      const colors = this.buildingColorPalettes[colorIndex % this.buildingColorPalettes.length];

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

    // Spawn golden ray trail behind Santa (only when running, not idle)
    // Store in WORLD coordinates so trail follows Santa's actual path
    const trailVx = fromFixed(state.player.vx);
    const trailVy = Math.abs(fromFixed(state.player.vy));
    const trailWorldX = fromFixed(state.player.x);
    const trailWorldY = fromFixed(state.player.y);
    // Show trail when moving horizontally OR falling/jumping (not just idle)
    if (!this.isIdle && (trailVx > 2 || trailVy > 2)) {
      // Add point every frame for smooth trail (spawn 14px inside Santa)
      this.goldenTrail.push({
        x: trailWorldX + 14,
        y: trailWorldY + 10,
        vx: 0,
        vy: 0,
        life: 1.0,
        size: 0,
      });
      // Limit trail length
      while (this.goldenTrail.length > 60) {
        this.goldenTrail.shift();
      }
    }

    // Update trail points
    for (let i = this.goldenTrail.length - 1; i >= 0; i--) {
      this.goldenTrail[i].life -= 0.018;
      if (this.goldenTrail[i].life <= 0) {
        this.goldenTrail.splice(i, 1);
      }
    }

    // Draw golden ray as smooth curve
    if (this.goldenTrail.length >= 4) {
      // Store both world and screen coords for stable particle positioning
      const trailPoints: { wx: number; wy: number; sx: number; sy: number; life: number }[] = [];
      for (const p of this.goldenTrail) {
        const screenX = p.x - scrollX + playerScreenX - fromFixed(Constants.PLAYER_START_X);
        const screenY = p.y + cameraOffsetY + playerHeight / 2 + 11;
        trailPoints.push({ wx: p.x, wy: p.y, sx: screenX, sy: screenY, life: p.life });
      }

      // Draw smooth curve using Catmull-Rom interpolation
      if (trailPoints.length >= 4) {
        const smoothPoints: { wx: number; wy: number; sx: number; sy: number; life: number }[] = [];

        // Interpolate between points for smoothness
        for (let i = 0; i < trailPoints.length - 1; i++) {
          const p0 = trailPoints[Math.max(0, i - 1)];
          const p1 = trailPoints[i];
          const p2 = trailPoints[Math.min(trailPoints.length - 1, i + 1)];
          const p3 = trailPoints[Math.min(trailPoints.length - 1, i + 2)];

          // Add interpolated points
          for (let t = 0; t < 1; t += 0.25) {
            const t2 = t * t;
            const t3 = t2 * t;
            const wx = 0.5 * ((2 * p1.wx) + (-p0.wx + p2.wx) * t + (2 * p0.wx - 5 * p1.wx + 4 * p2.wx - p3.wx) * t2 + (-p0.wx + 3 * p1.wx - 3 * p2.wx + p3.wx) * t3);
            const wy = 0.5 * ((2 * p1.wy) + (-p0.wy + p2.wy) * t + (2 * p0.wy - 5 * p1.wy + 4 * p2.wy - p3.wy) * t2 + (-p0.wy + 3 * p1.wy - 3 * p2.wy + p3.wy) * t3);
            const sx = 0.5 * ((2 * p1.sx) + (-p0.sx + p2.sx) * t + (2 * p0.sx - 5 * p1.sx + 4 * p2.sx - p3.sx) * t2 + (-p0.sx + 3 * p1.sx - 3 * p2.sx + p3.sx) * t3);
            const sy = 0.5 * ((2 * p1.sy) + (-p0.sy + p2.sy) * t + (2 * p0.sy - 5 * p1.sy + 4 * p2.sy - p3.sy) * t2 + (-p0.sy + 3 * p1.sy - 3 * p2.sy + p3.sy) * t3);
            const life = p1.life + (p2.life - p1.life) * t;
            smoothPoints.push({ wx, wy, sx, sy, life });
          }
        }

        // Draw the smoothed ray
        for (let i = 0; i < smoothPoints.length - 1; i++) {
          const p1 = smoothPoints[i];
          const p2 = smoothPoints[i + 1];

          // Skip if off screen
          if (p1.sx < -50 && p2.sx < -50) continue;
          if (p1.sx > screenW + 50 && p2.sx > screenW + 50) continue;

          const progress = i / smoothPoints.length;
          const alpha = Math.min(p1.life, p2.life) * 0.5;
          const thickness = 3 + progress * 10;

          // Outer glow - orange
          this.platformGraphics.lineStyle(thickness + 8, 0xff6600, alpha * 0.15);
          this.platformGraphics.lineBetween(p1.sx, p1.sy, p2.sx, p2.sy);
          // Mid layer - bright orange
          this.platformGraphics.lineStyle(thickness + 3, 0xff8833, alpha * 0.35);
          this.platformGraphics.lineBetween(p1.sx, p1.sy, p2.sx, p2.sy);
          // Bright center - golden yellow
          this.platformGraphics.lineStyle(thickness, 0xffcc55, alpha * 0.6);
          this.platformGraphics.lineBetween(p1.sx, p1.sy, p2.sx, p2.sy);

          // Gentle spaced-out particles - use WORLD coords for stable seed
          const seed = Math.floor(p1.wx * 0.05 + p1.wy * 0.03);
          if (i % 10 === (seed % 10) && alpha > 0.15) {
            const particleSize = 2 + progress * 3;
            // Pseudo-random vertical offset - use coarse grid for stability
            const gridX = Math.floor(p1.wx / 20);
            const gridY = Math.floor(p1.wy / 20);
            const hash = ((gridX * 73856093) ^ (gridY * 19349663)) >>> 0;
            const yOffset = ((hash % 50) - 25);
            // Particles drift left as they age (older = further left)
            const age = 1.0 - progress; // 0 at head, 1 at tail
            const leftDrift = age * 25;
            const px = p1.sx - leftDrift;
            const py = p1.sy + yOffset;
            // Outer glow
            this.platformGraphics.fillStyle(0xff6600, alpha * 0.3);
            this.platformGraphics.fillCircle(px, py, particleSize + 4);
            // Core
            this.platformGraphics.fillStyle(0xffaa44, alpha * 0.5);
            this.platformGraphics.fillCircle(px, py, particleSize + 1);
            // Bright center
            this.platformGraphics.fillStyle(0xffffcc, alpha * 0.7);
            this.platformGraphics.fillCircle(px, py, particleSize * 0.5);
          }
        }
        this.platformGraphics.lineStyle(0, 0);
      }
    }

    // Draw Santa's shadow on the ground
    // Find the ground Y (use player's grounded state to determine shadow position)
    const playerBottom = fromFixed(state.player.y) + playerHeight;
    const groundY = playerBottom + cameraOffsetY + 10; // Where Santa's feet would touch ground (offset for visual alignment)
    this.drawSantaShadow(playerSpriteX, playerSpriteY, groundY);

    // Draw foreground blurry snow (large, soft particles close to camera for depth)
    // Screen-fixed - doesn't move with camera
    this.foregroundSnowGraphics.clear();
    for (const flake of this.foregroundSnow) {
      flake.y += flake.speed;
      flake.x -= snowHorizontalSpeed * 1.5 + Math.sin(flake.y * 0.005) * 0.5;

      if (flake.y > screenH + 50) {
        flake.y = -flake.size;
        flake.x = Math.random() * screenW;
      }
      if (flake.x < -flake.size) flake.x = screenW + flake.size;
      if (flake.x > screenW + flake.size) flake.x = -flake.size;

      // Pure screen coordinates - no camera offset
      const cx = Math.floor(flake.x);
      const cy = Math.floor(flake.y);
      const size = flake.size;
      // Outer soft glow
      this.foregroundSnowGraphics.fillStyle(0xffffff, flake.blur * 0.3);
      this.foregroundSnowGraphics.fillCircle(cx, cy, size);
      // Middle layer
      this.foregroundSnowGraphics.fillStyle(0xffffff, flake.blur * 0.5);
      this.foregroundSnowGraphics.fillCircle(cx, cy, size * 0.7);
      // Inner bright core
      this.foregroundSnowGraphics.fillStyle(0xffffff, flake.blur * 0.8);
      this.foregroundSnowGraphics.fillCircle(cx, cy, size * 0.4);
    }

    // Update jazzy score display
    this.updateScoreDisplay(state.score);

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

  // NOTE: renderDeath() was removed - render() now handles both normal and death states
  // by checking this.isDying and using frozenScrollX/frozenCameraY when true


  private async endGame(): Promise<void> {
    this.isRunning = false;
    this.isSubmitting = true;

    // Play death sound and fade out music
    this.playSound('death');
    this.fadeOutMusic(1500);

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

  // Draw warm glow effect around Santa - prominent spotlight effect
  private drawSantaGlow(x: number, y: number): void {
    // Large atmospheric spotlight around Santa with layered radial glow
    // Using additive blend mode for a warm, vibrant light effect
    const glowLayers = [
      { radius: 200, color: 0x1a0800, alpha: 0.15 }, // Very outer ambient
      { radius: 160, color: 0x2a1000, alpha: 0.18 }, // Outer warm glow
      { radius: 120, color: 0x3d1800, alpha: 0.22 },
      { radius: 90, color: 0x552200, alpha: 0.25 },
      { radius: 65, color: 0x663300, alpha: 0.28 },
      { radius: 45, color: 0x884400, alpha: 0.30 },
      { radius: 30, color: 0xaa5500, alpha: 0.32 }, // Bright inner core
      { radius: 18, color: 0xcc6600, alpha: 0.35 }, // Hot center
    ];

    for (const layer of glowLayers) {
      this.glowGraphics.fillStyle(layer.color, layer.alpha);
      this.glowGraphics.fillCircle(x, y, layer.radius);
    }

    // Add a subtle white/yellow core highlight right on Santa
    this.glowGraphics.fillStyle(0xffaa44, 0.08);
    this.glowGraphics.fillCircle(x, y, 50);
    this.glowGraphics.fillStyle(0xffcc66, 0.05);
    this.glowGraphics.fillCircle(x, y, 35);
  }

  // Linear interpolation between two colors
  private lerpColor(color1: number, color2: number, t: number): number {
    const r1 = (color1 >> 16) & 0xff;
    const g1 = (color1 >> 8) & 0xff;
    const b1 = color1 & 0xff;
    const r2 = (color2 >> 16) & 0xff;
    const g2 = (color2 >> 8) & 0xff;
    const b2 = color2 & 0xff;

    const r = Math.round(r1 + (r2 - r1) * t);
    const g = Math.round(g1 + (g2 - g1) * t);
    const b = Math.round(b1 + (b2 - b1) * t);

    return (r << 16) | (g << 8) | b;
  }

  // Draw shadow under Santa (drawn on platformGraphics, not glow)
  private drawSantaShadow(x: number, y: number, groundY: number): void {
    // Calculate shadow position - below Santa's feet
    const shadowY = groundY + 5; // Slightly below ground level
    const shadowWidth = 70;
    const shadowHeight = 18;

    // Distance from ground affects shadow size and opacity
    const distanceFromGround = Math.max(0, groundY - y);
    const shadowScale = Math.max(0.5, 1 - distanceFromGround / 200);
    const shadowAlpha = Math.max(0.1, 0.5 - distanceFromGround / 300);

    // Draw layered ellipse shadow for smooth gradient effect
    const layers = 5;
    for (let i = layers; i >= 1; i--) {
      const layerScale = shadowScale * (i / layers);
      const layerAlpha = shadowAlpha * (1 - (i - 1) / layers) * 0.6;
      const w = shadowWidth * layerScale;
      const h = shadowHeight * layerScale;

      this.platformGraphics.fillStyle(0x000000, layerAlpha);
      this.platformGraphics.fillEllipse(x, shadowY, w, h);
    }
  }

  // Create the radial gradient vignette texture
  private createVignetteTexture(): void {
    const ctx = this.vignetteCanvas.getContext('2d')!;
    const size = this.vignetteCanvas.width;
    const centerX = size / 2;
    const centerY = size / 2;

    // Create radial gradient from center (transparent) to edge (dark)
    const gradient = ctx.createRadialGradient(
      centerX, centerY, 50,   // Smaller inner circle for harsher effect
      centerX, centerY, size / 2  // Outer circle (edge of canvas)
    );

    // Harsher gradient - darkness starts earlier and gets darker
    gradient.addColorStop(0, 'rgba(255, 255, 255, 1)');     // Center: full white
    gradient.addColorStop(0.15, 'rgba(220, 215, 225, 1)');  // Darkening starts earlier
    gradient.addColorStop(0.3, 'rgba(140, 130, 150, 1)');   // Medium-dark
    gradient.addColorStop(0.5, 'rgba(70, 60, 80, 1)');      // Dark
    gradient.addColorStop(0.7, 'rgba(30, 25, 40, 1)');      // Very dark
    gradient.addColorStop(1, 'rgba(10, 8, 15, 1)');         // Nearly black at edges

    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, size, size);

    // Add texture to Phaser
    if (this.textures.exists('vignette')) {
      this.textures.remove('vignette');
    }
    this.textures.addCanvas('vignette', this.vignetteCanvas);
  }

  // Position the vignette overlay centered on Santa
  private updateVignettePosition(santaX: number, santaY: number): void {
    this.vignetteSprite.setPosition(santaX, santaY);
  }

  // Seeded random for deterministic pseudo-random values
  private seededRandom(seed: number, i: number, multiplier: number = 127.1): number {
    const x = Math.sin(seed + i * multiplier) * 43758.5453;
    return x - Math.floor(x);
  }

  // Draw a jagged mountain range with tree-like silhouette
  private drawJaggedMountain(
    originX: number,
    baseY: number,
    peaks: { x: number; h: number }[],
    color: number,
    width: number,
    jaggedSize: number,
    seed: number
  ): void {
    this.backgroundGraphics.fillStyle(color);
    this.backgroundGraphics.beginPath();
    this.backgroundGraphics.moveTo(originX - 50, baseY);

    let pointIndex = 0;
    for (let x = 0; x <= width; x += jaggedSize * 0.6) {
      let h = 0;
      for (let p = 0; p < peaks.length; p++) {
        const peakX = peaks[p].x * width;
        const peakH = peaks[p].h;
        const dist = Math.abs(x - peakX);
        const influence = Math.max(0, 1 - dist / (width * 0.35));
        h = Math.max(h, peakH * influence * influence);
      }

      const jag = this.seededRandom(seed, pointIndex) * jaggedSize;
      const jagDir = this.seededRandom(seed, pointIndex + 1000) > 0.5 ? 1 : -1;
      const finalY = baseY - h * baseY * 0.5 - jag * jagDir * 0.5;

      this.backgroundGraphics.lineTo(originX + x, finalY);

      if (this.seededRandom(seed, pointIndex + 500) > 0.3) {
        const spikeH = jaggedSize * (0.5 + this.seededRandom(seed, pointIndex + 2000) * 0.8);
        this.backgroundGraphics.lineTo(originX + x + jaggedSize * 0.3, finalY - spikeH);
        this.backgroundGraphics.lineTo(originX + x + jaggedSize * 0.6, finalY + jaggedSize * 0.2);
      }

      pointIndex++;
    }

    this.backgroundGraphics.lineTo(originX + width + 50, baseY);
    this.backgroundGraphics.closePath();
    this.backgroundGraphics.fillPath();
  }

  // Draw lights scattered on a mountain
  private drawMountainLights(
    originX: number,
    baseY: number,
    peaks: { x: number; h: number }[],
    width: number,
    lightCount: number,
    seed: number,
    alpha: number
  ): void {
    for (let i = 0; i < lightCount; i++) {
      const lx = originX + this.seededRandom(seed, i, 73.7) * width;
      const relX = (lx - originX) / width;

      let h = 0;
      for (let p = 0; p < peaks.length; p++) {
        const peakX = peaks[p].x;
        const peakH = peaks[p].h;
        const dist = Math.abs(relX - peakX);
        const influence = Math.max(0, 1 - dist / 0.35);
        h = Math.max(h, peakH * influence * influence);
      }

      const lightH = this.seededRandom(seed, i + 100, 73.7) * h * 0.85;
      const ly = baseY - lightH * baseY * 0.5;

      if (ly < baseY - 10) {
        const lightColor = this.seededRandom(seed, i + 200, 73.7) > 0.6 ? 0xffaa44 : 0xffdd88;
        this.backgroundGraphics.fillStyle(lightColor, alpha * 0.3);
        this.backgroundGraphics.fillRect(lx - 2, ly - 2, 5, 5);
        this.backgroundGraphics.fillStyle(lightColor, alpha);
        this.backgroundGraphics.fillRect(lx, ly, 2, 2);
      }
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
  private drawStandardBuilding(px: number, py: number, pw: number, height: number, colors: { roof: number; body: number; shadow: number; highlight: number; brick: number; mortar: number; edge?: number }, worldX: number = 0): void {
    const snowDepth = 20;       // Snow layer Santa runs on (visible from front)
    const ledgeHeight = 4;      // Concrete ledge visible below snow
    const frontFaceHeight = 20; // Front face with panels
    const totalRoofHeight = snowDepth + ledgeHeight + frontFaceHeight;
    const sideWidth = 45;       // Width of 3D side panel

    // Draw brick pattern building body first (starts below the rooftop structure)
    this.drawBrickWall(px + sideWidth, py + totalRoofHeight, pw - sideWidth, Math.min(height, 2000), colors, worldX);

    // === 3D SIDE PANEL (left side of building for depth) ===
    this.draw3DSidePanel(px, py + totalRoofHeight, sideWidth, Math.min(height, 2000), colors, worldX);

    // Offset to not cover side panel
    const frontStartX = px + sideWidth;
    const frontWidth = pw - sideWidth;

    // === SNOW LAYER (snow covering the entire front roof) ===
    // Snow covers from py down to py + totalRoofHeight (over ledge and front face)
    const snowTotalHeight = totalRoofHeight;

    // Fill the gap above the side wall's diagonal top edge with snow (with gradient)
    // The side wall top goes from (px, py + totalRoofHeight - topDepth) to (frontStartX, py + totalRoofHeight)
    const topDepth = 42; // Must match draw3DSidePanel
    const sideWallTopY = py + totalRoofHeight - topDepth; // Where side wall top-left is (py + 2)

    // Helper to get left edge x at a given y (follows the diagonal bottom edge)
    const getLeadingLeftX = (atY: number) => {
      if (atY <= sideWallTopY) return px; // Above diagonal start, full width
      // Diagonal from (px, sideWallTopY) to (frontStartX, py + totalRoofHeight)
      const t = (atY - sideWallTopY) / (py + totalRoofHeight - sideWallTopY);
      return px + t * sideWidth;
    };

    // Draw gradient bands for the leading edge snow
    const leadingBands = 10;
    const leadingBandHeight = totalRoofHeight / leadingBands;
    for (let i = 0; i < leadingBands; i++) {
      const t = i / (leadingBands - 1);
      // Same gradient as front snow: white to slightly blue-grey
      const r = Math.floor(255 - t * 40);
      const g = Math.floor(255 - t * 30);
      const b = Math.floor(255 - t * 15);
      this.platformGraphics.fillStyle((r << 16) | (g << 8) | b);

      const bandY = py + i * leadingBandHeight;
      const bandYBottom = bandY + leadingBandHeight + 1;

      // Get left edge positions (follow diagonal where needed)
      const leftXTop = getLeadingLeftX(bandY);
      const leftXBottom = getLeadingLeftX(bandYBottom);

      this.platformGraphics.beginPath();
      this.platformGraphics.moveTo(leftXTop, bandY);
      this.platformGraphics.lineTo(frontStartX, bandY);
      this.platformGraphics.lineTo(frontStartX, bandYBottom);
      this.platformGraphics.lineTo(leftXBottom, bandYBottom);
      this.platformGraphics.closePath();
      this.platformGraphics.fillPath();
    }

    // Trailing edge parameters
    const trailingEdgeInset = 60;

    // Helper to get right edge x at a given y position (interpolates from inset at top to full width at bottom)
    const getRightEdgeX = (atY: number) => {
      const t = (atY - py) / totalRoofHeight; // 0 at top, 1 at bottom
      return px + pw - trailingEdgeInset * (1 - t);
    };

    // Main snow surface (top) - bright white trapezoid
    this.platformGraphics.fillStyle(0xffffff);
    this.platformGraphics.beginPath();
    this.platformGraphics.moveTo(frontStartX, py);
    this.platformGraphics.lineTo(getRightEdgeX(py), py);
    this.platformGraphics.lineTo(getRightEdgeX(py + 6), py + 6);
    this.platformGraphics.lineTo(frontStartX, py + 6);
    this.platformGraphics.closePath();
    this.platformGraphics.fillPath();

    // Snow front face with gradient - trapezoid bands
    const snowBands = 10;
    const bandHeight = (snowTotalHeight - 6) / snowBands;
    for (let i = 0; i < snowBands; i++) {
      const t = i / (snowBands - 1);
      // Gradient from bright white to slightly blue-grey
      const r = Math.floor(255 - t * 40);
      const g = Math.floor(255 - t * 30);
      const b = Math.floor(255 - t * 15);
      this.platformGraphics.fillStyle((r << 16) | (g << 8) | b);

      const bandY = py + 6 + i * bandHeight;
      const bandYBottom = bandY + bandHeight + 1;

      this.platformGraphics.beginPath();
      this.platformGraphics.moveTo(frontStartX, bandY);
      this.platformGraphics.lineTo(getRightEdgeX(bandY), bandY);
      this.platformGraphics.lineTo(getRightEdgeX(bandYBottom), bandYBottom);
      this.platformGraphics.lineTo(frontStartX, bandYBottom);
      this.platformGraphics.closePath();
      this.platformGraphics.fillPath();
    }

    // Windows - start below the rooftop structure (centered in front face, not full building width)
    this.drawPixelWindows(frontStartX, py + totalRoofHeight, frontWidth, height, colors, worldX);

    // Draw icicles hanging from the bottom of the snow (in front of windows)
    this.drawIcicles(frontStartX, py + totalRoofHeight, frontWidth, worldX);
  }

  // Draw icicles hanging from a ledge
  private drawIcicles(px: number, py: number, pw: number, worldX: number = 0): void {
    const seed = Math.abs(Math.floor(worldX * 0.1)) % 1000;
    const icicleSpacing = 18;
    const numIcicles = Math.floor(pw / icicleSpacing);

    for (let i = 0; i < numIcicles; i++) {
      const icicleSeed = (seed + i * 37) % 100;
      const icicleX = px + 8 + i * icicleSpacing + (icicleSeed % 8) - 4;

      if (icicleX < px || icicleX > px + pw - 4) continue;

      // Vary icicle length
      let icicleLength: number;
      if (icicleSeed < 20) {
        icicleLength = 8 + (icicleSeed % 6); // Short
      } else if (icicleSeed < 60) {
        icicleLength = 14 + (icicleSeed % 10); // Medium
      } else if (icicleSeed < 85) {
        icicleLength = 24 + (icicleSeed % 12); // Long
      } else {
        continue; // Gap (no icicle)
      }

      // Draw tapered icicle
      const icicleWidth = 4;
      // Main body (white/light blue)
      this.platformGraphics.fillStyle(0xe8f4ff);
      this.platformGraphics.fillRect(icicleX, py, icicleWidth, icicleLength - 4);
      // Tapered tip
      this.platformGraphics.fillRect(icicleX + 1, py + icicleLength - 4, icicleWidth - 2, 3);
      this.platformGraphics.fillRect(icicleX + 1, py + icicleLength - 1, 1, 2);
      // Highlight on left
      this.platformGraphics.fillStyle(0xffffff);
      this.platformGraphics.fillRect(icicleX, py, 1, icicleLength - 2);
      // Shadow on right
      this.platformGraphics.fillStyle(0xc0d8e8);
      this.platformGraphics.fillRect(icicleX + icicleWidth - 1, py + 2, 1, icicleLength - 6);
    }
  }

  // Draw a single icicle at a specific position
  private drawSingleIcicle(x: number, y: number, length: number): void {
    const icicleWidth = 4;
    // Main body
    this.platformGraphics.fillStyle(0xe8f4ff);
    this.platformGraphics.fillRect(x, y, icicleWidth, length - 4);
    // Tapered tip
    this.platformGraphics.fillRect(x + 1, y + length - 4, icicleWidth - 2, 3);
    this.platformGraphics.fillRect(x + 1, y + length - 1, 1, 2);
    // Highlight
    this.platformGraphics.fillStyle(0xffffff);
    this.platformGraphics.fillRect(x, y, 1, length - 2);
    // Shadow
    this.platformGraphics.fillStyle(0xc0d8e8);
    this.platformGraphics.fillRect(x + icicleWidth - 1, y + 2, 1, length - 6);
  }

  // Draw 3D side panel on left side of building for depth illusion
  private draw3DSidePanel(px: number, py: number, sideWidth: number, height: number, colors: { body: number; shadow: number; highlight: number; brick: number; mortar: number; edge?: number }, worldX: number = 0): void {
    // Roof structure dimensions (must match drawStandardBuilding)
    const snowDepth = 20;
    const ledgeHeight = 4;
    const frontFaceHeight = 20;
    const totalRoofHeight = snowDepth + ledgeHeight + frontFaceHeight;

    const topDepth = 42;

    // === MAIN SIDE WALL (below snow, with vertical left edge) ===
    // Draw base wall first so the snow cap can sit cleanly on top.
    this.platformGraphics.fillStyle(0x0c1420);
    this.platformGraphics.beginPath();
    this.platformGraphics.moveTo(px, py - topDepth); // top-left (snow point)
    this.platformGraphics.lineTo(px, py + height); // straight DOWN (vertical left edge)
    this.platformGraphics.lineTo(px + sideWidth, py + height); // across bottom
    this.platformGraphics.lineTo(px + sideWidth, py); // up right side to meet roof top
    this.platformGraphics.closePath();
    this.platformGraphics.fillPath();

    // Add gradient bands for depth (left to right)
    const gradientSteps = 8;
    for (let i = 0; i < gradientSteps; i++) {
      const t = i / gradientSteps;
      const tNext = (i + 1) / gradientSteps;

      const brightness = 0.2 + t * 0.6;
      const r = Math.floor(0x10 * brightness);
      const g = Math.floor(0x1a * brightness);
      const b = Math.floor(0x28 * brightness);
      this.platformGraphics.fillStyle((r << 16) | (g << 8) | b);

      const x1 = px + sideWidth * t;
      const x2 = px + sideWidth * tNext;

      // Top edge: diagonal from (px, py - topDepth) to (px + sideWidth, py)
      const topY1 = py - topDepth + topDepth * t;
      const topY2 = py - topDepth + topDepth * tNext;

      this.platformGraphics.beginPath();
      this.platformGraphics.moveTo(x1, topY1);
      this.platformGraphics.lineTo(x2, topY2);
      this.platformGraphics.lineTo(x2, py + height);
      this.platformGraphics.lineTo(x1, py + height);
      this.platformGraphics.closePath();
      this.platformGraphics.fillPath();
    }

    // Dark left edge (vertical)
    this.platformGraphics.fillStyle(0x040810);
    this.platformGraphics.fillRect(px, py - topDepth, 3, height + topDepth);

    // Vertical edge highlight where side meets front (run full height for a clean leading edge)
    this.platformGraphics.fillStyle(0x2a3848);
    this.platformGraphics.fillRect(px + sideWidth - 2, py, 2, height);

    // Draw side windows (2 columns, thin for perspective)
    const windowWidth = 7;
    const windowHeight = 90;
    const windowSpacingY = 110; // Match front windows
    const windowSpacingX = 14; // Gap between the 2 windows
    const windowMarginX = 12; // Push windows right (closer to camera)
    const windowMarginY = -40; // Move windows up closer to roof
    const perspectiveSkew = 8; // How much the left edge shifts up
    const perspectiveYOffset = 12; // Far window is higher up the wall (perspective)
    const dimFactor = 0.7; // Slightly dimmer than front (perspective)

    let windowY = py + totalRoofHeight + windowMarginY;
    let row = 0;

    while (windowY + windowHeight < py + height - 20) {
      // Draw 2 windows per row
      for (let col = 0; col < 2; col++) {
        const windowX = px + windowMarginX + col * windowSpacingX;
        // Far window (col 0) is higher up the wall for perspective
        const windowYOffset = col === 0 ? -perspectiveYOffset : 0;
        const adjustedWindowY = windowY + windowYOffset;

        // Pick a neon color based on position (match front window color selection)
        const colorIndex = Math.abs(Math.floor(worldX * 0.3 + col * 13 + row * 7)) % this.neonWindowColors.length;
        const neonColor = this.neonWindowColors[colorIndex];

        // Trapezoid window for perspective effect
        // Left edge shifts up (receding into background)
        const leftTop = adjustedWindowY - perspectiveSkew;
        const leftBottom = adjustedWindowY + windowHeight - perspectiveSkew;
        const rightTop = adjustedWindowY;
        const rightBottom = adjustedWindowY + windowHeight;

        // Outer glow (bleeding light effect) - trapezoid
        this.platformGraphics.fillStyle(this.darkenColor(neonColor.outer, dimFactor));
        this.platformGraphics.beginPath();
        this.platformGraphics.moveTo(windowX - 2, leftTop - 2);
        this.platformGraphics.lineTo(windowX + windowWidth + 2, rightTop - 2);
        this.platformGraphics.lineTo(windowX + windowWidth + 2, rightBottom + 2);
        this.platformGraphics.lineTo(windowX - 2, leftBottom + 2);
        this.platformGraphics.closePath();
        this.platformGraphics.fillPath();

        // Window frame (dark) - trapezoid
        this.platformGraphics.fillStyle(0x0a0a12);
        this.platformGraphics.beginPath();
        this.platformGraphics.moveTo(windowX - 1, leftTop - 1);
        this.platformGraphics.lineTo(windowX + windowWidth + 1, rightTop - 1);
        this.platformGraphics.lineTo(windowX + windowWidth + 1, rightBottom + 1);
        this.platformGraphics.lineTo(windowX - 1, leftBottom + 1);
        this.platformGraphics.closePath();
        this.platformGraphics.fillPath();

        // Window interior with gradient bands (trapezoid shaped)
        // Gradient from highlight (top) to inner (bottom) - match front windows
        const bands = 8;
        for (let b = 0; b < bands; b++) {
          const t = b / (bands - 1);
          const bandColor = this.lerpColor(
            this.darkenColor(neonColor.highlight, dimFactor),
            this.darkenColor(neonColor.inner, dimFactor),
            t
          );
          this.platformGraphics.fillStyle(bandColor);

          // Calculate trapezoid band positions
          const bandTopLeft = leftTop + (leftBottom - leftTop) * (b / bands);
          const bandBottomLeft = leftTop + (leftBottom - leftTop) * ((b + 1) / bands);
          const bandTopRight = rightTop + (rightBottom - rightTop) * (b / bands);
          const bandBottomRight = rightTop + (rightBottom - rightTop) * ((b + 1) / bands);

          this.platformGraphics.beginPath();
          this.platformGraphics.moveTo(windowX, bandTopLeft);
          this.platformGraphics.lineTo(windowX + windowWidth, bandTopRight);
          this.platformGraphics.lineTo(windowX + windowWidth, bandBottomRight + 1);
          this.platformGraphics.lineTo(windowX, bandBottomLeft + 1);
          this.platformGraphics.closePath();
          this.platformGraphics.fillPath();
        }

        // Bright hot spot in upper portion (trapezoid)
        const hotspotHeight = windowHeight / 4;
        const hotspotLeftTop = leftTop + 2;
        const hotspotLeftBottom = leftTop + hotspotHeight * (1 - perspectiveSkew / windowHeight);
        const hotspotRightTop = rightTop + 2;
        const hotspotRightBottom = rightTop + hotspotHeight;
        this.platformGraphics.fillStyle(this.darkenColor(neonColor.highlight, dimFactor));
        this.platformGraphics.beginPath();
        this.platformGraphics.moveTo(windowX + 1, hotspotLeftTop);
        this.platformGraphics.lineTo(windowX + windowWidth - 1, hotspotRightTop);
        this.platformGraphics.lineTo(windowX + windowWidth - 1, hotspotRightBottom);
        this.platformGraphics.lineTo(windowX + 1, hotspotLeftBottom);
        this.platformGraphics.closePath();
        this.platformGraphics.fillPath();
      }

      windowY += windowSpacingY;
      row++;
    }

    // Left edge darkest shadow
    this.platformGraphics.fillStyle(0x040810);
    const shadowStartY = py + totalRoofHeight;
    if (shadowStartY < py + height) {
      this.platformGraphics.fillRect(px, shadowStartY, 3, py + height - shadowStartY);
    }
  }

  // Helper to darken a color by a factor (0-1)
  private darkenColor(color: number, factor: number): number {
    const r = Math.floor(((color >> 16) & 0xff) * factor);
    const g = Math.floor(((color >> 8) & 0xff) * factor);
    const b = Math.floor((color & 0xff) * factor);
    return (r << 16) | (g << 8) | b;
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
          // Lit window with neon gradient (~83%) - pick color based on position
          const colorIndex = Math.abs(Math.floor(worldX * 0.3 + col * 13 + row * 7)) % this.neonWindowColors.length;
          const neonColor = this.neonWindowColors[colorIndex];

          // Gentle smooth flicker on 1 in 4 windows
          const flickerSeed = Math.abs(Math.floor(worldX * 0.5 + col * 29 + row * 53)) % 100;
          const shouldFlicker = flickerSeed % 4 === 0;
          const flicker = shouldFlicker ? 0.65 + 0.35 * Math.sin(this.flickerTime * 0.3 + flickerSeed * 0.5) : 1.0;
          const applyFlicker = (color: number) => {
            if (!shouldFlicker) return color;
            const r = Math.floor(((color >> 16) & 0xff) * flicker);
            const g = Math.floor(((color >> 8) & 0xff) * flicker);
            const b = Math.floor((color & 0xff) * flicker);
            return (r << 16) | (g << 8) | b;
          };

          // Outer glow (bleeding light effect)
          this.platformGraphics.fillStyle(applyFlicker(neonColor.outer));
          this.platformGraphics.fillRect(wx - 5, wy - 5, windowWidth + 10, windowHeight + 10);

          // Window frame
          this.platformGraphics.fillStyle(0x0a0a12);
          this.platformGraphics.fillRect(wx - 2, wy - 2, windowWidth + 4, windowHeight + 4);

          // Draw vertical gradient bands for smooth color transition
          const gradientBands = 8;
          const bandHeight = windowHeight / gradientBands;
          for (let band = 0; band < gradientBands; band++) {
            const progress = band / (gradientBands - 1);
            // Interpolate colors from highlight (top) to inner (bottom)
            const color = this.lerpColor(neonColor.highlight, neonColor.inner, progress);
            this.platformGraphics.fillStyle(applyFlicker(color));
            this.platformGraphics.fillRect(wx, wy + band * bandHeight, windowWidth, bandHeight + 1);
          }

          // Bright hot spot in upper portion
          this.platformGraphics.fillStyle(applyFlicker(neonColor.highlight));
          this.platformGraphics.fillRect(wx + 4, wy + 4, windowWidth - 8, windowHeight / 4);

          // Extra bright highlight (white stays white, less affected by flicker)
          this.platformGraphics.fillStyle(0xffffff, 0.15);
          this.platformGraphics.fillRect(wx + 6, wy + 6, windowWidth / 3, windowHeight / 5);

          // Window cross frame (dark)
          this.platformGraphics.fillStyle(0x0a0a15);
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

  private drawClockTower(px: number, py: number, pw: number, height: number, colors: { roof: number; body: number; shadow: number; highlight: number; brick: number; mortar: number }, worldX: number = 0): void {
    const sideWidth = 45;
    const frontStartX = px + sideWidth;
    const frontWidth = pw - sideWidth;
    const roofHeight = 44; // Match standard building thickness

    // === 3D SIDE PANEL ===
    this.draw3DSidePanel(px, py + roofHeight, sideWidth, Math.min(height, 2000), colors, worldX);

    // Draw brick pattern building body (front face only)
    this.drawBrickWall(frontStartX, py + roofHeight, frontWidth, Math.min(height, 2000), colors, worldX);

    // Trailing edge parameters
    const trailingEdgeInset = 60;

    // Helper to get right edge x at a given y position (interpolates from inset at top to full width at bottom)
    const getRightEdgeX = (atY: number) => {
      const t = (atY - py) / roofHeight; // 0 at top, 1 at bottom
      return px + pw - trailingEdgeInset * (1 - t);
    };

    // Snow platform with trailing edge - gradient bands
    const snowBands = 5;
    const snowBandHeight = roofHeight / snowBands;
    for (let i = 0; i < snowBands; i++) {
      const t = i / (snowBands - 1);
      const r = Math.floor(255 - t * 40);
      const g = Math.floor(255 - t * 30);
      const b = Math.floor(255 - t * 15);
      this.platformGraphics.fillStyle((r << 16) | (g << 8) | b);

      const bandY = py + i * snowBandHeight;
      const bandYBottom = bandY + snowBandHeight + 1;

      this.platformGraphics.beginPath();
      this.platformGraphics.moveTo(frontStartX, bandY);
      this.platformGraphics.lineTo(getRightEdgeX(bandY), bandY);
      this.platformGraphics.lineTo(getRightEdgeX(bandYBottom), bandYBottom);
      this.platformGraphics.lineTo(frontStartX, bandYBottom);
      this.platformGraphics.closePath();
      this.platformGraphics.fillPath();
    }

    // Snow on leading edge - gradient bands matching standard building approach
    const topDepth = 42; // Must match draw3DSidePanel
    const sideWallTopY = py + roofHeight - topDepth;

    // Helper to get left edge x at a given y (follows the diagonal bottom edge)
    const getLeadingLeftX = (atY: number) => {
      if (atY <= sideWallTopY) return px; // Above diagonal start, full width
      // Diagonal from (px, sideWallTopY) to (frontStartX, py + roofHeight)
      const t = (atY - sideWallTopY) / (py + roofHeight - sideWallTopY);
      return px + t * sideWidth;
    };

    // Draw gradient bands for the leading edge snow
    const edgeBands = 5;
    const edgeBandHeight = roofHeight / edgeBands;
    for (let i = 0; i < edgeBands; i++) {
      const t = i / (edgeBands - 1);
      const r = Math.floor(255 - t * 40);
      const g = Math.floor(255 - t * 30);
      const b = Math.floor(255 - t * 15);
      this.platformGraphics.fillStyle((r << 16) | (g << 8) | b);

      const bandY = py + i * edgeBandHeight;
      const bandYBottom = bandY + edgeBandHeight + 1;

      // Get left edge positions (follow diagonal where needed)
      const leftXTop = getLeadingLeftX(bandY);
      const leftXBottom = getLeadingLeftX(bandYBottom);

      this.platformGraphics.beginPath();
      this.platformGraphics.moveTo(leftXTop, bandY);
      this.platformGraphics.lineTo(frontStartX, bandY);
      this.platformGraphics.lineTo(frontStartX, bandYBottom);
      this.platformGraphics.lineTo(leftXBottom, bandYBottom);
      this.platformGraphics.closePath();
      this.platformGraphics.fillPath();
    }

    // Draw icicles
    this.drawIcicles(frontStartX, py + roofHeight, frontWidth, worldX);

    // Clock face (centered on front face) - large clock taking up ~4 window rows
    const clockSize = Math.min(200, frontWidth * 0.85);
    const clockCenterX = frontStartX + frontWidth / 2;
    const clockCenterY = py + roofHeight + clockSize / 2 + 20;
    const clockRadius = clockSize / 2;

    // Outer rim (dark)
    this.platformGraphics.fillStyle(0x2a2a2a);
    this.platformGraphics.fillCircle(clockCenterX, clockCenterY, clockRadius);

    // Clock face (cream/ivory)
    this.platformGraphics.fillStyle(0xfffff0);
    this.platformGraphics.fillCircle(clockCenterX, clockCenterY, clockRadius - 8);

    // Inner shadow ring
    this.platformGraphics.fillStyle(colors.shadow);
    this.platformGraphics.fillCircle(clockCenterX, clockCenterY, clockRadius - 12);

    // Inner clock face
    this.platformGraphics.fillStyle(0xfffff0);
    this.platformGraphics.fillCircle(clockCenterX, clockCenterY, clockRadius - 18);

    // Hour markers
    for (let i = 0; i < 12; i++) {
      const angle = (i * 30 - 90) * Math.PI / 180;
      const markerLength = i % 3 === 0 ? 15 : 8; // Longer markers at 12, 3, 6, 9
      const markerWidth = i % 3 === 0 ? 4 : 2;
      const outerR = clockRadius - 22;
      const innerR = outerR - markerLength;

      const x1 = clockCenterX + Math.cos(angle) * innerR;
      const y1 = clockCenterY + Math.sin(angle) * innerR;
      const x2 = clockCenterX + Math.cos(angle) * outerR;
      const y2 = clockCenterY + Math.sin(angle) * outerR;

      this.platformGraphics.lineStyle(markerWidth, 0x333333);
      this.platformGraphics.beginPath();
      this.platformGraphics.moveTo(x1, y1);
      this.platformGraphics.lineTo(x2, y2);
      this.platformGraphics.strokePath();
    }

    // Clock hands for 1:00 AM
    // Minute hand pointing to 12 (straight up)
    const minuteAngle = -90 * Math.PI / 180;
    const minuteLength = clockRadius - 35;
    this.platformGraphics.lineStyle(4, 0x333333);
    this.platformGraphics.beginPath();
    this.platformGraphics.moveTo(clockCenterX, clockCenterY);
    this.platformGraphics.lineTo(
      clockCenterX + Math.cos(minuteAngle) * minuteLength,
      clockCenterY + Math.sin(minuteAngle) * minuteLength
    );
    this.platformGraphics.strokePath();

    // Hour hand pointing to 1 (30 degrees from 12)
    const hourAngle = (-90 + 30) * Math.PI / 180;
    const hourLength = clockRadius - 55;
    this.platformGraphics.lineStyle(6, 0x333333);
    this.platformGraphics.beginPath();
    this.platformGraphics.moveTo(clockCenterX, clockCenterY);
    this.platformGraphics.lineTo(
      clockCenterX + Math.cos(hourAngle) * hourLength,
      clockCenterY + Math.sin(hourAngle) * hourLength
    );
    this.platformGraphics.strokePath();

    // Center cap
    this.platformGraphics.fillStyle(0x333333);
    this.platformGraphics.fillCircle(clockCenterX, clockCenterY, 8);

    // Reset line style
    this.platformGraphics.lineStyle(0, 0);

    // Windows below clock (centered in front face)
    const clockBottom = clockCenterY + clockRadius + 20;
    this.drawPixelWindows(frontStartX, clockBottom, frontWidth, height - (clockBottom - py - roofHeight), colors, worldX);
  }

  private drawHotel(px: number, py: number, pw: number, height: number, colors: { roof: number; body: number; shadow: number; highlight: number; brick: number; mortar: number }, hotelIndex: number, textIndex: number, worldX: number = 0): void {
    const sideWidth = 45;
    const frontStartX = px + sideWidth;
    const frontWidth = pw - sideWidth;
    const roofHeight = 44; // Match standard building thickness

    // === 3D SIDE PANEL ===
    this.draw3DSidePanel(px, py + roofHeight, sideWidth, Math.min(height, 2000), colors, worldX);

    // Draw brick pattern building body (front face only)
    this.drawBrickWall(frontStartX, py + roofHeight, frontWidth, Math.min(height, 2000), colors, worldX);

    // Trailing edge parameters
    const trailingEdgeInset = 60;

    // Helper to get right edge x at a given y position (interpolates from inset at top to full width at bottom)
    const getRightEdgeX = (atY: number) => {
      const t = (atY - py) / roofHeight; // 0 at top, 1 at bottom
      return px + pw - trailingEdgeInset * (1 - t);
    };

    // Snow platform with trailing edge - gradient bands
    const snowBands = 5;
    const bandHeight = roofHeight / snowBands;
    for (let i = 0; i < snowBands; i++) {
      const t = i / (snowBands - 1);
      const r = Math.floor(255 - t * 40);
      const g = Math.floor(255 - t * 30);
      const b = Math.floor(255 - t * 15);
      this.platformGraphics.fillStyle((r << 16) | (g << 8) | b);

      const bandY = py + i * bandHeight;
      const bandYBottom = bandY + bandHeight + 1;

      this.platformGraphics.beginPath();
      this.platformGraphics.moveTo(frontStartX, bandY);
      this.platformGraphics.lineTo(getRightEdgeX(bandY), bandY);
      this.platformGraphics.lineTo(getRightEdgeX(bandYBottom), bandYBottom);
      this.platformGraphics.lineTo(frontStartX, bandYBottom);
      this.platformGraphics.closePath();
      this.platformGraphics.fillPath();
    }

    // Snow on leading edge - gradient bands matching standard building approach
    const topDepth = 42; // Must match draw3DSidePanel
    const sideWallTopY = py + roofHeight - topDepth;

    // Helper to get left edge x at a given y (follows the diagonal bottom edge)
    const getLeadingLeftX = (atY: number) => {
      if (atY <= sideWallTopY) return px; // Above diagonal start, full width
      // Diagonal from (px, sideWallTopY) to (frontStartX, py + roofHeight)
      const t = (atY - sideWallTopY) / (py + roofHeight - sideWallTopY);
      return px + t * sideWidth;
    };

    // Draw gradient bands for the leading edge snow
    const edgeBands = 5;
    const edgeBandHeight = roofHeight / edgeBands;
    for (let i = 0; i < edgeBands; i++) {
      const t = i / (edgeBands - 1);
      const r = Math.floor(255 - t * 40);
      const g = Math.floor(255 - t * 30);
      const b = Math.floor(255 - t * 15);
      this.platformGraphics.fillStyle((r << 16) | (g << 8) | b);

      const bandY = py + i * edgeBandHeight;
      const bandYBottom = bandY + edgeBandHeight + 1;

      // Get left edge positions (follow diagonal where needed)
      const leftXTop = getLeadingLeftX(bandY);
      const leftXBottom = getLeadingLeftX(bandYBottom);

      this.platformGraphics.beginPath();
      this.platformGraphics.moveTo(leftXTop, bandY);
      this.platformGraphics.lineTo(frontStartX, bandY);
      this.platformGraphics.lineTo(frontStartX, bandYBottom);
      this.platformGraphics.lineTo(leftXBottom, bandYBottom);
      this.platformGraphics.closePath();
      this.platformGraphics.fillPath();
    }

    // Wooden sign that covers top row of windows (centered on front face)
    const signWidth = Math.min(frontWidth - 20, frontWidth * 0.95);
    const signX = Math.round(frontStartX + (frontWidth - signWidth) / 2);
    const signHeight = 80;
    const signY = Math.round(py + roofHeight + 5); // Position below roof

    // Draw wooden sign background with pixel art wear and hotel-specific tint color
    const signTintColor = this.hotelSignColors[hotelIndex % this.hotelSignColors.length];
    this.drawWoodenSignBackground(signX, signY, signWidth, signHeight, worldX + hotelIndex * 100, signTintColor);

    // Draw icicles from roof edge (drawn after sign so they appear in front)
    this.drawIcicles(frontStartX, py + roofHeight, frontWidth, worldX);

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

    // Windows - start below the sign (centered in front face)
    this.drawPixelWindows(frontStartX, py + roofHeight + signHeight + 10, frontWidth, height - signHeight - 10, colors, worldX);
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
    const snowDepth = 20; // Snow thickness on roof
    const trainTop = py + snowDepth; // Train body starts below the snow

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
      // Snow sits at py (collision level), train body is below at trainTop
      this.drawOrganicSnow(carX + 5, py, carLength - 10, worldX + carIndex * 1000);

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
