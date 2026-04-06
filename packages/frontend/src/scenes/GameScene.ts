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
import { getConnectedPubkey, onWalletConnectionChange, isWalletConnected, connectWallet } from '../wallet';
import { getDiscordName } from '../main';

// Generate a persistent guest pubkey for players without a wallet
// Must be 56 chars starting with 'G' to pass backend validation
function getGuestPubkey(): string {
  const key = 'santa-runner-guest-pubkey';
  let pubkey = localStorage.getItem(key);
  if (pubkey && pubkey.length === 56 && pubkey.startsWith('G')) return pubkey;
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  pubkey = 'G';
  for (let i = 1; i < 56; i++) {
    pubkey += chars[Math.floor(Math.random() * chars.length)];
  }
  localStorage.setItem(key, pubkey);
  return pubkey;
}

export class GameScene extends Phaser.Scene {
  private simulation!: GameSimulation;
  private inputs: number[] = [];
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
  private midHazeGraphics!: Phaser.GameObjects.Graphics;  // Haze between mid and near building layers
  private nearHazeGraphics!: Phaser.GameObjects.Graphics;  // Haze between near buildings and foreground
  private trestleGraphics!: Phaser.GameObjects.Graphics;   // Train trestle supports (behind buildings)

  // Cached static sky texture (regenerated on resize only)
  private skyTexture!: Phaser.GameObjects.RenderTexture;
  private glowGraphics!: Phaser.GameObjects.Graphics; // Glow effect around Santa
  private foregroundSnowGraphics!: Phaser.GameObjects.Graphics; // Screen-fixed foreground snow layer
  private foregroundSnowEmitter: Phaser.GameObjects.Particles.ParticleEmitter | null = null;
  private vignetteSprite!: Phaser.GameObjects.Image; // Radial gradient vignette centered on Santa
  private moonGraphics!: Phaser.GameObjects.Graphics; // Moon layer above vignette
  private vignetteCanvas!: HTMLCanvasElement; // Canvas for generating gradient texture
  private snowflakes: { x: number; y: number; speed: number; size: number }[] = [];
  private backgroundSnowEmitter: Phaser.GameObjects.Particles.ParticleEmitter | null = null;
  private foregroundSnow: { x: number; y: number; speed: number; size: number; blur: number }[] = []; // Large blurry snow close to camera
  private goldenTrail: { x: number; y: number; vx: number; vy: number; life: number; size: number }[] = []; // Golden particle trail behind Santa
  private flickerTime: number = 0; // Time for window flickering animation
  private doubleJumpEffectTicks: number = 0; // Timer for double jump visual effect
  private lastJumpsRemaining: number = 2; // Track previous jumps to detect double jump
  private hotelSignTexts: Phaser.GameObjects.Text[] = [];
  private hotelSignTextCache: string[] = [];
  private hotelSignStyleCache: string[] = [];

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
  private lastScoreText: string = '0'; // Avoid repeated text updates
  private scoreEffectsActive: boolean = false;
  private lastScoreValue: number = -1;
  private scoreEl: HTMLElement | null = null;
  private debugEl: HTMLElement | null = null;
  private debugUpdateTimer: number = 0;
  private pbEl: HTMLElement | null = null;
  private lastPBAllTime: number = -1;
  private lastPBEpoch: number = -1;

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
  private readonly bgNeonColors = [0x3a1830, 0x182838, 0x301838, 0x183030, 0x382818, 0x381820];
  private readonly nearNeonColors = [0x5a2850, 0x284058, 0x482858, 0x285048, 0x584028, 0x582830];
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
  private buildingSprites: Map<number, Phaser.GameObjects.Image> = new Map(); // Cached building sprites by worldX
  private billboardFrameSprites: Map<number, Phaser.GameObjects.Image> = new Map();
  private billboardStructureSprites: Map<number, Phaser.GameObjects.Image> = new Map();
  private billboardStructureTextureKeys: Set<string> = new Set();
  private readonly billboardFrameTextureKey = 'billboard-frame';
  private trainSprites: Map<number, Phaser.GameObjects.Image> = new Map();
  private readonly trainTextureKey = 'train-frame';

  // Cached mountain layers (render textures + tiles)
  private far2MountainSprite: Phaser.GameObjects.TileSprite | null = null;
  private farMountainSprite: Phaser.GameObjects.TileSprite | null = null;
  private midMountainSprite: Phaser.GameObjects.TileSprite | null = null;
  private nearMountainSprite: Phaser.GameObjects.TileSprite | null = null;
  private readonly far2Wrap: number = 1200;
  private readonly farWrap: number = 1000;
  private readonly midWrap: number = 900;
  private readonly nearWrap: number = 800;
  private readonly far2Peaks = [
    { x: 0.15, h: 0.5 }, { x: 0.35, h: 0.7 }, { x: 0.55, h: 0.55 }, { x: 0.8, h: 0.65 },
  ];
  private readonly farPeaks = [
    { x: 0.1, h: 0.6 }, { x: 0.3, h: 0.85 }, { x: 0.5, h: 0.65 }, { x: 0.7, h: 0.75 }, { x: 0.9, h: 0.5 },
  ];
  private readonly midPeaks = [
    { x: 0.2, h: 0.75 }, { x: 0.45, h: 0.95 }, { x: 0.65, h: 0.7 }, { x: 0.85, h: 0.8 },
  ];
  private readonly nearPeaks = [
    { x: 0.15, h: 0.7 }, { x: 0.4, h: 1.0 }, { x: 0.6, h: 0.8 }, { x: 0.8, h: 0.85 },
  ];

  // Cached background building layers (render textures + tiles)
  private midBuildingsSprite: Phaser.GameObjects.TileSprite | null = null;
  private nearBuildingsSprite: Phaser.GameObjects.TileSprite | null = null;
  private readonly midSpacing: number = 300;
  private readonly nearSpacing: number = 250;
  private midSpacingCurrent: number = 300;
  private nearSpacingCurrent: number = 250;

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
  private lastReplayScoreDisplayed: number = -1;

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
  private tutorialSignTextCache: string[] = [];
  private tutorialSignStyleCache: string[] = [];

  // Camera smoothing
  private cameraY: number = 0;
  private cameraTargetY: number = 0;
  private frozenCameraY: number = 0;
  private deathEndTimer: Phaser.Time.TimerEvent | null = null;
  private lastRenderScrollX: number = 0;
  private lastRenderCameraY: number = 0;
  private lastRenderTick: number = 0;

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
    // Sky (cached) -> Background -> Buildings -> Vignette -> Glow -> Player (player in front)
    this.createSkyTexture(); // Cached static sky texture (stars, gradient)
    this.createMountainTextures(); // Cached mountain layers
    this.createBackgroundBuildingsTextures(); // Cached background buildings
    this.createBillboardFrameTexture();
    this.createTrainTexture();
    this.backgroundGraphics = this.add.graphics();
    this.backgroundGraphics.setDepth(-30); // Behind mid (-20) and near (-10) building tile sprites
    this.midHazeGraphics = this.add.graphics();
    this.midHazeGraphics.setDepth(-15); // Between mid (-20) and near (-10) building tile sprites
    this.nearHazeGraphics = this.add.graphics();
    this.nearHazeGraphics.setDepth(-5); // Between near (-10) building tiles and foreground
    this.trestleGraphics = this.add.graphics();
    this.trestleGraphics.setDepth(5); // Behind foreground buildings (10) but in front of backgrounds
    this.platformGraphics = this.add.graphics();
    this.platformGraphics.setDepth(10);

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
    if (!this.textures.exists('snow-pixel')) {
      this.textures.generate('snow-pixel', { data: ['1'], pixelWidth: 1, pixelHeight: 1 });
    }
    this.foregroundSnowEmitter = this.add.particles(0, 0, 'snow-pixel', {
      x: { min: 0, max: this.scale.width },
      y: { min: -this.scale.height, max: this.scale.height },
      lifespan: { min: 2000, max: 4000 },
      speedY: { min: 120, max: 260 },
      speedX: { min: -40, max: 40 },
      scale: { min: 1.0, max: 2.2 },
      alpha: { min: 0.2, max: 0.6 },
      quantity: 1,
      frequency: 90,
    });
    this.foregroundSnowEmitter.setDepth(150);
    this.foregroundSnowEmitter.setScrollFactor(0);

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

    if (!this.textures.exists('snow-pixel')) {
      this.textures.generate('snow-pixel', { data: ['1'], pixelWidth: 1, pixelHeight: 1 });
    }
    this.backgroundSnowEmitter = this.add.particles(0, 0, 'snow-pixel', {
      x: { min: 0, max: this.scale.width },
      y: { min: -this.scale.height, max: this.scale.height },
      lifespan: { min: 2000, max: 5000 },
      speedY: { min: 30, max: 90 },
      speedX: { min: -20, max: 20 },
      scale: { min: 0.8, max: 1.6 },
      alpha: { min: 0.4, max: 0.9 },
      quantity: 1,
      frequency: 50,
    });
    this.backgroundSnowEmitter.setDepth(2);
    this.backgroundSnowEmitter.setScrollFactor(0);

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

    // Cache DOM elements for faster updates
    this.scoreEl = document.getElementById('score');
    this.debugEl = document.getElementById('debug-panel');
    this.pbEl = document.getElementById('pb-display');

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

    // Recreate cached sky texture for new size
    this.createSkyTexture();
    this.createMountainTextures();
    this.createBackgroundBuildingsTextures();
    this.createBillboardFrameTexture();
    this.createTrainTexture();
    for (const sprite of this.billboardStructureSprites.values()) {
      sprite.destroy();
    }
    this.billboardStructureSprites.clear();
    for (const key of this.billboardStructureTextureKeys) {
      if (this.textures.exists(key)) {
        this.textures.remove(key);
      }
    }
    this.billboardStructureTextureKeys.clear();

    // Redistribute snowflakes across new width
    this.backgroundGraphics.fillStyle(0xffffff);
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
    if (this.backgroundSnowEmitter) {
      (this.backgroundSnowEmitter as any).setX({ min: 0, max: width });
      (this.backgroundSnowEmitter as any).setY({ min: -height, max: height });
    }
    if (this.foregroundSnowEmitter) {
      (this.foregroundSnowEmitter as any).setX({ min: 0, max: width });
      (this.foregroundSnowEmitter as any).setY({ min: -height, max: height });
    }
  }

  private async fetchPlayerStats(): Promise<void> {
    const pubkey = getConnectedPubkey() || getGuestPubkey();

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
    if (this.personalBestAllTime === this.lastPBAllTime && this.personalBestThisEpoch === this.lastPBEpoch) {
      return;
    }
    this.lastPBAllTime = this.personalBestAllTime;
    this.lastPBEpoch = this.personalBestThisEpoch;

    if (this.pbEl) {
      if (this.personalBestAllTime > 0 || this.personalBestThisEpoch > 0) {
        this.pbEl.innerHTML = `<span class="pb-label">PB:</span> <span class="pb-value">${this.personalBestAllTime.toLocaleString()}</span> <span class="pb-label">Epoch:</span> <span class="pb-value">${this.personalBestThisEpoch.toLocaleString()}</span>`;
      } else {
        this.pbEl.innerHTML = '';
      }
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

    // Update score text only when it changes
    const displayScore = this.displayedScore.toLocaleString();
    if (displayScore !== this.lastScoreText) {
      this.lastScoreText = displayScore;
      this.scoreText.setText(displayScore);
      this.scoreGlow.setText(displayScore);
    }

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

    const effectsActive = this.newPBTimer > 0;
    if (effectsActive || this.scoreEffectsActive) {
      this.scoreGraphics.clear();
    }
    this.scoreEffectsActive = effectsActive;

    // NEW PB celebration effect
    if (this.newPBTimer > 0) {
      // Rainbow cycling for PB celebration
      const now = Date.now();
      const hue = (now / 10) % 360;
      const rainbowColor = Phaser.Display.Color.HSLToColor(hue / 360, 1, 0.5).color;
      this.scoreText.setColor(Phaser.Display.Color.IntegerToColor(rainbowColor).rgba);

      // Draw sparkles around score
      const scoreX = this.scoreText.x - this.scoreText.width / 2;
      const scoreY = this.scoreText.y + 16;
      for (let i = 0; i < 8; i++) {
        const angle = (now / 500 + i * Math.PI / 4) % (Math.PI * 2);
        const radius = 40 + Math.sin(now / 100 + i) * 10;
        const sx = scoreX + Math.cos(angle) * radius;
        const sy = scoreY + Math.sin(angle) * radius * 0.5;
        const sparkleSize = 3 + Math.sin(now / 50 + i * 2) * 2;

        this.scoreGraphics.fillStyle(0xffff00, 0.8);
        this.scoreGraphics.fillCircle(sx, sy, sparkleSize);
        this.scoreGraphics.fillStyle(0xffffff, 0.5);
        this.scoreGraphics.fillCircle(sx, sy, sparkleSize * 0.5);
      }

      // Show "NEW PB!" text
      if (this.newPBTimer > 60) {
        this.pbText.setText('NEW PB!');
        this.pbText.setColor('#ffff00');
        const pbScale = 1 + Math.sin(now / 50) * 0.1;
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
    if (score !== this.lastScoreValue) {
      this.lastScoreValue = score;
      if (this.scoreEl) {
        this.scoreEl.textContent = `Score: ${score}`;
      }
    }
  }

  // Reset score display state (call when starting new run)
  private resetScoreDisplay(): void {
    this.displayedScore = 0;
    this.lastScoreText = '0';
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
    this.scoreEffectsActive = false;
    this.lastScoreValue = -1;
    this.lastPBAllTime = -1;
    this.lastPBEpoch = -1;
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
    if (this.qualityLevel === level) {
      return;
    }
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

    // Adjust foreground snow count based on quality
    const targetForeground = level === 'low' ? 4 : level === 'medium' ? 6 : 8;
    while (this.foregroundSnow.length > targetForeground) {
      this.foregroundSnow.pop();
    }
    while (this.foregroundSnow.length < targetForeground) {
      this.foregroundSnow.push({
        x: Math.random() * this.scale.width,
        y: Math.random() * this.scale.height,
        speed: 3 + Math.random() * 4,
        size: 15 + Math.random() * 25,
        blur: 0.3 + Math.random() * 0.4,
      });
    }

    // Adjust cached background building spacing based on quality
    this.midSpacingCurrent = level === 'low' ? 380 : level === 'medium' ? 330 : this.midSpacing;
    this.nearSpacingCurrent = level === 'low' ? 320 : level === 'medium' ? 280 : this.nearSpacing;

    // Regenerate cached mountains with new quality settings
    if (this.sys && this.sys.game) {
      this.createMountainTextures();
      this.createBackgroundBuildingsTextures();
      for (const sprite of this.buildingSprites.values()) {
        sprite.destroy();
      }
      this.buildingSprites.clear();
    }

    if (this.sys && this.sys.game) {
      this.createBillboardFrameTexture();
      this.createTrainTexture();
      for (const sprite of this.billboardFrameSprites.values()) {
        sprite.destroy();
      }
      this.billboardFrameSprites.clear();
      for (const sprite of this.billboardStructureSprites.values()) {
        sprite.destroy();
      }
      this.billboardStructureSprites.clear();
      for (const key of this.billboardStructureTextureKeys) {
        if (this.textures.exists(key)) {
          this.textures.remove(key);
        }
      }
      this.billboardStructureTextureKeys.clear();
      for (const sprite of this.trainSprites.values()) {
        sprite.destroy();
      }
      this.trainSprites.clear();
    }

    if (this.foregroundSnowEmitter) {
      if (level === 'low') {
        this.foregroundSnowEmitter.setFrequency(160);
        (this.foregroundSnowEmitter as any).setScale({ min: 0.8, max: 1.6 });
      } else if (level === 'medium') {
        this.foregroundSnowEmitter.setFrequency(120);
        (this.foregroundSnowEmitter as any).setScale({ min: 0.9, max: 1.9 });
      } else {
        this.foregroundSnowEmitter.setFrequency(90);
        (this.foregroundSnowEmitter as any).setScale({ min: 1.0, max: 2.2 });
      }
    }

    if (this.backgroundSnowEmitter) {
      if (level === 'low') {
        this.backgroundSnowEmitter.setFrequency(90);
        (this.backgroundSnowEmitter as any).setScale({ min: 0.6, max: 1.0 });
      } else if (level === 'medium') {
        this.backgroundSnowEmitter.setFrequency(70);
        (this.backgroundSnowEmitter as any).setScale({ min: 0.7, max: 1.3 });
      } else {
        this.backgroundSnowEmitter.setFrequency(50);
        (this.backgroundSnowEmitter as any).setScale({ min: 0.8, max: 1.6 });
      }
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
    if (this.deathEndTimer) { this.deathEndTimer.destroy(); this.deathEndTimer = null; }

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

    this.isStarting = true;
    // Pre-warm audio to avoid first-jump hitch
    this.initAudio();
    if (this.audioContext && this.audioContext.state === 'suspended') {
      void this.audioContext.resume();
    }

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
        const pubkey = getConnectedPubkey() || getGuestPubkey();
        const discordName = getDiscordName() || 'Guest';
        const { run_id, seed } = await startRun(pubkey, discordName);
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
    this.lastReplayScoreDisplayed = -1;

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

      // Record input as bitmask (no per-tick object allocation)
      const inputBits =
        (this.currentInput.left ? 1 : 0) |
        (this.currentInput.right ? 2 : 0) |
        (this.currentInput.jump ? 4 : 0) |
        (this.currentInput.slide ? 8 : 0);
      this.inputs.push(inputBits);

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

    // Clamp camera so it never reveals empty space below buildings
    // Buildings extend screenH + 500 below platform.y (~0), so camera can pan down ~400px max
    const maxCameraY = 400;
    if (this.cameraY > maxCameraY) this.cameraY = maxCameraY;

    // Render current state (throttled when movement is tiny)
    const scrollDelta = Math.abs(scrollX - this.lastRenderScrollX);
    const cameraDelta = Math.abs(this.cameraY - this.lastRenderCameraY);
    const now = performance.now();
    const minFrameMs = this.qualityLevel === 'low' ? 50 : this.qualityLevel === 'medium' ? 33 : 16;
    if (scrollDelta > 0.5 || cameraDelta > 0.5 || now - this.lastRenderTick > minFrameMs) {
      this.lastRenderScrollX = scrollX;
      this.lastRenderCameraY = this.cameraY;
      this.lastRenderTick = now;
      this.render();
    }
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
      const scrollX = fromFixed(this.simulation.getState().scrollX);
      const scrollDelta = Math.abs(scrollX - this.lastRenderScrollX);
      const cameraDelta = Math.abs(this.cameraY - this.lastRenderCameraY);
      const now = performance.now();
      const minFrameMs = this.qualityLevel === 'low' ? 70 : this.qualityLevel === 'medium' ? 50 : 33;
      if (scrollDelta > 0.5 || cameraDelta > 0.5 || now - this.lastRenderTick > minFrameMs) {
        this.lastRenderScrollX = scrollX;
        this.lastRenderCameraY = this.cameraY;
        this.lastRenderTick = now;
        this.render();
      }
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

    // Clamp camera so it never reveals empty space below buildings
    const maxCameraY = 400;
    if (this.cameraY > maxCameraY) this.cameraY = maxCameraY;

    // Update replay progress in the display (only when score changes)
    if (this.replayText) {
      const currentScore = this.simulation.getScore();
      if (currentScore !== this.lastReplayScoreDisplayed) {
        this.lastReplayScoreDisplayed = currentScore;
        this.replayText.setText(`REPLAY: ${this.replayPlayerName} - Score: ${currentScore.toLocaleString()} / ${this.replayScore.toLocaleString()}`);
      }
    }

    // Render current state (throttled when movement is tiny)
    const scrollX = fromFixed(state.scrollX);
    const scrollDelta = Math.abs(scrollX - this.lastRenderScrollX);
    const cameraDelta = Math.abs(this.cameraY - this.lastRenderCameraY);
    const now = performance.now();
    const minFrameMs = this.qualityLevel === 'low' ? 50 : this.qualityLevel === 'medium' ? 33 : 16;
    if (scrollDelta > 0.5 || cameraDelta > 0.5 || now - this.lastRenderTick > minFrameMs) {
      this.lastRenderScrollX = scrollX;
      this.lastRenderCameraY = this.cameraY;
      this.lastRenderTick = now;
      this.render();
    }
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
        this.updateCachedText(
          this.tutorialSignTexts[textIndex],
          this.tutorialSignTextCache,
          this.tutorialSignStyleCache,
          textIndex,
          'SPACE',
          '10px|monospace|bold|ffffff',
          { fontSize: '10px', color: '#ffffff', fontFamily: 'monospace', fontStyle: 'bold' }
        );
        this.tutorialSignTexts[textIndex].setPosition(signX + 50, keysY + 12);
        this.tutorialSignTexts[textIndex].setVisible(true);
        textIndex++;
        // D label
        this.updateCachedText(
          this.tutorialSignTexts[textIndex],
          this.tutorialSignTextCache,
          this.tutorialSignStyleCache,
          textIndex,
          'D',
          '14px|monospace|bold|ffffff',
          { fontSize: '14px', color: '#ffffff', fontFamily: 'monospace', fontStyle: 'bold' }
        );
        this.tutorialSignTexts[textIndex].setPosition(signX + 129, keysY + 12);
        this.tutorialSignTexts[textIndex].setVisible(true);
        textIndex++;
        // START label
        this.updateCachedText(
          this.tutorialSignTexts[textIndex],
          this.tutorialSignTextCache,
          this.tutorialSignStyleCache,
          textIndex,
          'START',
          '16px|monospace|bold|ffdd44',
          { fontSize: '16px', color: '#ffdd44', fontFamily: 'monospace', fontStyle: 'bold' }
        );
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
        this.updateCachedText(
          this.tutorialSignTexts[textIndex],
          this.tutorialSignTextCache,
          this.tutorialSignStyleCache,
          textIndex,
          'CONTROLS',
          '12px|Press Start 2P|ffffff|stroke',
          {
            fontSize: '12px',
            color: '#ffffff',
            fontFamily: '"Press Start 2P", monospace',
            stroke: '#2a1a10',
            strokeThickness: 3,
          }
        );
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
        this.updateCachedText(
          this.tutorialSignTexts[textIndex],
          this.tutorialSignTextCache,
          this.tutorialSignStyleCache,
          textIndex,
          'You can\ndouble-jump\ntoo!',
          '10px|Press Start 2P|ffffff|doublejump',
          {
            fontSize: '10px',
            color: '#ffffff',
            fontFamily: '"Press Start 2P", monospace',
            stroke: '#2a1a10',
            strokeThickness: 3,
            align: 'center',
            lineSpacing: 4,
          }
        );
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
        this.updateCachedText(
          this.tutorialSignTexts[textIndex],
          this.tutorialSignTextCache,
          this.tutorialSignStyleCache,
          textIndex,
          'D',
          '14px|monospace|bold|ffffff',
          { fontSize: '14px', color: '#ffffff', fontFamily: 'monospace', fontStyle: 'bold' }
        );
        this.tutorialSignTexts[textIndex].setPosition(Math.round(signX + 34), Math.round(keysY + 12));
        this.tutorialSignTexts[textIndex].setVisible(true);
        textIndex++;
        // DASH label
        this.updateCachedText(
          this.tutorialSignTexts[textIndex],
          this.tutorialSignTextCache,
          this.tutorialSignStyleCache,
          textIndex,
          'DASH',
          '18px|monospace|bold|ffaa44',
          { fontSize: '18px', color: '#ffaa44', fontFamily: 'monospace', fontStyle: 'bold' }
        );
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
        this.updateCachedText(
          this.tutorialSignTexts[textIndex],
          this.tutorialSignTextCache,
          this.tutorialSignStyleCache,
          textIndex,
          'GO!',
          '24px|monospace|bold|ffff44',
          { fontSize: '24px', color: '#ffff44', fontFamily: 'monospace', fontStyle: 'bold' }
        );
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
        this.updateCachedText(
          this.tutorialSignTexts[textIndex],
          this.tutorialSignTextCache,
          this.tutorialSignStyleCache,
          textIndex,
          'Happy Holidays\nStellar Fam!',
          '12px|Press Start 2P|happy',
          {
            fontSize: '12px',
            color: '#ffffff',
            fontFamily: '"Press Start 2P", monospace',
            stroke: '#2a1a10',
            strokeThickness: 3,
            align: 'center',
            lineSpacing: 6,
          }
        );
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

    // Freeze horizontal scroll only — camera Y keeps following
    this.frozenScrollX = fromFixed(this.simulation.getState().scrollX);

    // Start death fall from current position with current velocities
    const state = this.simulation.getState();
    this.deathX = fromFixed(state.player.x);
    this.deathY = fromFixed(state.player.y);
    this.deathVelocityX = fromFixed(state.player.vx) * 0.5;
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

      if (
        nextRight > platLeft &&
        nextX < platLeft &&
        playerBottom > platTop &&
        playerTop < 2000
      ) {
        this.deathX = platLeft - playerWidth;
        this.deathVelocityX = 0;
        blocked = true;
        break;
      }
    }

    if (!blocked) {
      this.deathX += this.deathVelocityX * dt;
      this.deathVelocityX *= 0.995;
    }

    // Camera keeps following Santa during death (same lerp as gameplay)
    this.cameraTargetY = this.deathY - this.scale.height / 3;
    const lerpFactor = 1 - Math.pow(0.02, delta / 16.67);
    this.cameraY += (this.cameraTargetY - this.cameraY) * lerpFactor;
    const maxCameraY = 400;
    if (this.cameraY > maxCameraY) this.cameraY = maxCameraY;

    // Render every frame during death
    this.render();

    // When Santa falls off screen, end the game immediately
    const playerScreenY = this.deathY + (-this.cameraY) + playerHeight / 2;
    if (playerScreenY > this.scale.height + 100) {
      this.isDying = false;
      this.endGame();
    }
  }

  private render(): void {
    const state = this.simulation.getState();
    // Freeze horizontal scroll during death, camera Y always live
    // Round to whole pixels to prevent sub-pixel blurriness on pixel art
    const scrollX = this.isDying ? this.frozenScrollX : fromFixed(state.scrollX);
    const cameraOffsetY = Math.round(-this.cameraY);

    // Cache screen dimensions to avoid repeated property access
    const screenW = this.scale.width;
    const screenH = this.scale.height;

    const isLowQuality = this.qualityLevel === 'low';
    const isMediumQuality = this.qualityLevel === 'medium';

    // Update flicker time for window animations
    this.flickerTime += 0.016; // ~60fps

    // Player appears at 1/3 screen width (rounded to avoid sub-pixel blur)
    const playerScreenX = Math.round(screenW / 3);

    // Clear dynamic background graphics (static sky is cached in skyTexture)
    this.backgroundGraphics.clear();

    // Neon city glow at horizon - stronger gradient for neon ambience (minimal camera movement)
    const horizonY = screenH * 0.45 + cameraOffsetY * 0.008;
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

    // NOTE: Bokeh orbs are now cached in skyTexture

    // Layer 1: Far distant mountains (cached tile sprites)
    // Vertical parallax: negate so backgrounds stay nearly fixed when camera pans
    if (this.far2MountainSprite) {
      this.far2MountainSprite.setPosition(0, Math.round(cameraOffsetY * 0.005));
      this.far2MountainSprite.setSize(screenW, screenH + 100);
      this.far2MountainSprite.tilePositionX = Math.round(scrollX * 0.008);
    }

    // Layer 2: Far mountains (cached tile sprites)
    if (this.farMountainSprite) {
      this.farMountainSprite.setPosition(0, Math.round(cameraOffsetY * 0.008));
      this.farMountainSprite.setSize(screenW, screenH + 100);
      this.farMountainSprite.tilePositionX = Math.round(scrollX * 0.012);
    }

    // Layer 3: Mid mountains (cached tile sprites)
    if (this.midMountainSprite) {
      this.midMountainSprite.setPosition(0, Math.round(cameraOffsetY * 0.012));
      this.midMountainSprite.setSize(screenW, screenH + 100);
      this.midMountainSprite.tilePositionX = Math.round(scrollX * 0.018);
    }

    // Layer 4: Near mountains (cached tile sprites)
    if (this.nearMountainSprite) {
      this.nearMountainSprite.setPosition(0, Math.round(cameraOffsetY * 0.018));
      this.nearMountainSprite.setSize(screenW, screenH + 100);
      this.nearMountainSprite.tilePositionX = Math.round(scrollX * 0.025);
    }

    // Low fog in front of mountains
    const mountainFogY = screenH * 0.44 + cameraOffsetY * 0.035;
    this.backgroundGraphics.fillStyle(0x2a2f4f, 0.2);
    this.backgroundGraphics.fillRect(0, mountainFogY - 30, screenW, 100);

    // Neon radio tower - fixed position with parallax (slow, distant)
    const towerParallax = scrollX * 0.015;
    const towerX = 500 - towerParallax;
    const towerBaseY = screenH * 0.44 + cameraOffsetY * 0.04;
    const towerHeight = screenH * 0.46;
    // Only draw if visible
    if (towerX > -100 && towerX < screenW + 100) {
      this.drawRadioTower(towerX, towerBaseY, towerHeight);
    }

    // FAR background layer - very dark silhouettes (parallax 0.05)
    const farParallaxX = scrollX * 0.05;
    const farSpacing = isLowQuality ? 520 : isMediumQuality ? 450 : 400;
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
      this.backgroundGraphics.fillRect(buildingX, baseY - buildingHeight, buildingWidth, screenH - (baseY - buildingHeight) + 100);
    }
    // Haze in front of far layer (full height, stronger near horizon)
    const farLayerY = screenH * 0.45 + cameraOffsetY * 0.05;
    if (isLowQuality) {
      this.backgroundGraphics.fillStyle(0x4b5cff, 0.03);
      this.backgroundGraphics.fillRect(0, 0, screenW, screenH);
    } else {
      const farHaze = [
        { color: 0x4b5cff, alpha: 0.04 },
        { color: 0x6a3aaa, alpha: 0.03 },
      ];
      for (const haze of farHaze) {
        this.backgroundGraphics.fillStyle(haze.color, haze.alpha);
        this.backgroundGraphics.fillRect(0, 0, screenW, screenH);
      }
    }
    // Slightly stronger band centered on horizon
    this.backgroundGraphics.fillStyle(0x5f7bff, 0.07);
    this.backgroundGraphics.fillRect(0, farLayerY - 80, screenW, 180);

    // MID background layer - cached tile sprite
    if (this.midBuildingsSprite) {
      this.midBuildingsSprite.setPosition(0, Math.round(cameraOffsetY * 0.06));
      this.midBuildingsSprite.setSize(screenW, screenH + 100);
      this.midBuildingsSprite.tilePositionX = Math.round(scrollX * 0.1);
    }
    // Haze in front of mid layer (drawn on midHazeGraphics at depth -15)
    this.midHazeGraphics.clear();
    const midLayerY = screenH * 0.5 + cameraOffsetY * 0.1;
    if (isLowQuality) {
      this.midHazeGraphics.fillStyle(0x5f7bff, 0.04);
      this.midHazeGraphics.fillRect(0, 0, screenW, screenH);
    } else {
      const midHaze = [
        { color: 0x5f7bff, alpha: 0.05 },
        { color: 0x7a4cff, alpha: 0.04 },
      ];
      for (const haze of midHaze) {
        this.midHazeGraphics.fillStyle(haze.color, haze.alpha);
        this.midHazeGraphics.fillRect(0, 0, screenW, screenH);
      }
    }
    this.midHazeGraphics.fillStyle(0x7a4cff, 0.09);
    this.midHazeGraphics.fillRect(0, midLayerY - 90, screenW, 200);

    // NEAR background layer - cached tile sprite
    if (this.nearBuildingsSprite) {
      this.nearBuildingsSprite.setPosition(0, Math.round(cameraOffsetY * 0.1));
      this.nearBuildingsSprite.setSize(screenW, screenH + 100);
      this.nearBuildingsSprite.tilePositionX = Math.round(scrollX * 0.15);
    }
    // Haze in front of near layer (drawn on nearHazeGraphics at depth -5)
    this.nearHazeGraphics.clear();
    const nearLayerY = screenH * 0.55 + cameraOffsetY * 0.15;
    if (isLowQuality) {
      this.nearHazeGraphics.fillStyle(0x77a2ff, 0.05);
      this.nearHazeGraphics.fillRect(0, 0, screenW, screenH);
    } else {
      for (const haze of this.nearHaze) {
        this.nearHazeGraphics.fillStyle(haze.color, haze.alpha);
        this.nearHazeGraphics.fillRect(0, 0, screenW, screenH);
      }
    }
    this.nearHazeGraphics.fillStyle(0x77a2ff, 0.1);
    this.nearHazeGraphics.fillRect(0, nearLayerY - 100, screenW, 230);

    // Update and draw snowflakes (pixel-style squares instead of circles)
    // Snow blows left relative to Santa's speed (appears to rush past as he runs)
    // When idle, snow just drifts gently
    const playerVx = this.isIdle ? 0 : fromFixed(state.player.vx);
    const snowHorizontalSpeed = playerVx * 0.60; // Scale down the effect
    if (this.backgroundSnowEmitter) {
      this.backgroundSnowEmitter.speedX = { min: -snowHorizontalSpeed - 20, max: -snowHorizontalSpeed + 20 };
    } else {
      this.backgroundGraphics.fillStyle(0xffffff);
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
        this.backgroundGraphics.fillRect(Math.floor(flake.x), Math.floor(flake.y + cameraOffsetY * 0.15), size, size);
      }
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
    this.playerSprite.setPosition(Math.round(playerSpriteX), Math.round(playerSpriteY));

    // Flip Santa to face left briefly when slowdown starts (visual cue)
    const spriteScale = 3;
    const flipDuration = 24; // Only flip for first ~0.2 seconds (24 ticks at 120 tick rate)
    if (state.player.isSlowingDown && state.player.slowdownTicks > 45 - flipDuration) {
      this.playerSprite.setScale(-spriteScale, spriteScale); // Flip horizontally
    } else {
      this.playerSprite.setScale(spriteScale, spriteScale); // Normal facing right
    }

    // Clear glow graphics (used for speed lines during dash)
    this.glowGraphics.clear();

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
    this.trestleGraphics.clear();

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

    // Hide cached building sprites first (reuse on visible platforms)
    for (const sprite of this.buildingSprites.values()) {
      sprite.setVisible(false);
    }
    for (const sprite of this.billboardFrameSprites.values()) {
      sprite.setVisible(false);
    }
    for (const sprite of this.billboardStructureSprites.values()) {
      sprite.setVisible(false);
    }
    for (const sprite of this.trainSprites.values()) {
      sprite.setVisible(false);
    }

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

      // Building must always extend past screen bottom regardless of platform Y
      const maxBuildingHeight = Math.max(screenH + 200, screenH - py + 200);

      if (buildingType === 'billboard-top') {
        // Billboard top walkway - visual is already drawn by the billboard below, skip rendering
        // This platform only exists for collision detection
      } else if (isLowQuality) {
        this.drawSimpleBuilding(px, py, pw, maxBuildingHeight, colors);
      } else if (buildingType === 'train') {
        // Train car with Merry Christmas sign (offset down so Santa walks on snow layer)
        this.drawTrain(px, py + 14, pw, maxBuildingHeight, trainTextIndex++, worldX);
      } else if (buildingType === 'billboard') {
        // Billboard on thin support - assign sequential banners, remember assignment by platform x
        let bannerIndex = this.bannerAssignments.get(worldX);
        if (bannerIndex === undefined) {
          // New billboard - assign next banner in sequence
          bannerIndex = this.bannerCounter;
          this.bannerAssignments.set(worldX, bannerIndex);
          this.bannerCounter = (this.bannerCounter + 1) % this.bannerImages.length;
        }
        this.drawBillboard(px, py, pw, maxBuildingHeight, colors, bannerIndex, billboardSpriteIndex++, worldX);
      } else if (buildingType === 'clocktower') {
        const sprite = this.getOrCreateBuildingSprite(worldX, 'clocktower', pw, colors, colorIndex, null);
        sprite.setPosition(px, py);
        sprite.setVisible(true);
      } else if (buildingType === 'hotel') {
        // Hotel with sign - assign sequential names, remember assignment by platform x
        let hotelIndex = this.hotelAssignments.get(worldX);
        if (hotelIndex === undefined) {
          // New hotel - assign next name in sequence
          hotelIndex = this.hotelNameCounter;
          this.hotelAssignments.set(worldX, hotelIndex);
          this.hotelNameCounter = (this.hotelNameCounter + 1) % this.hotelNames.length;
        }
        const sprite = this.getOrCreateBuildingSprite(worldX, 'hotel', pw, colors, colorIndex, hotelIndex);
        sprite.setPosition(px, py);
        sprite.setVisible(true);
        this.drawHotelSignText(px, py, pw, hotelIndex, hotelTextIndex++);
      } else {
        const sprite = this.getOrCreateBuildingSprite(worldX, 'standard', pw, colors, colorIndex, null);
        sprite.setPosition(px, py);
        sprite.setVisible(true);
      }

      // Draw tutorial signs on the first platform (tutorial roof at x=0)
      if (worldX === 0 && pw >= this.tutorialRoofWidth) {
        this.drawTutorialSignsOnPlatform(px, py);
      }
    }

    // Cleanup cached building sprites to avoid unbounded growth
    if (this.buildingSprites.size > 150) {
      for (const [key, sprite] of this.buildingSprites) {
        if (!sprite.visible) {
          sprite.destroy();
          this.buildingSprites.delete(key);
          if (this.buildingSprites.size <= 120) {
            break;
          }
        }
      }
    }

    if (this.billboardFrameSprites.size > 120) {
      for (const [key, sprite] of this.billboardFrameSprites) {
        if (!sprite.visible) {
          sprite.destroy();
          this.billboardFrameSprites.delete(key);
          if (this.billboardFrameSprites.size <= 90) {
            break;
          }
        }
      }
    }

    if (this.trainSprites.size > 120) {
      for (const [key, sprite] of this.trainSprites) {
        if (!sprite.visible) {
          sprite.destroy();
          this.trainSprites.delete(key);
          if (this.trainSprites.size <= 90) {
            break;
          }
        }
      }
    }

    if (this.billboardStructureSprites.size > 120) {
      for (const [key, sprite] of this.billboardStructureSprites) {
        if (!sprite.visible) {
          sprite.destroy();
          this.billboardStructureSprites.delete(key);
          if (this.billboardStructureSprites.size <= 90) {
            break;
          }
        }
      }
    }

    // Spawn golden ray trail behind Santa (only when running/dying, not idle)
    // Store in WORLD coordinates so trail follows Santa's actual path
    const trailWorldX = this.isDying ? this.deathX : fromFixed(state.player.x);
    const trailWorldY = this.isDying ? this.deathY : fromFixed(state.player.y);
    const trailVx = this.isDying ? Math.abs(this.deathVelocityX) : fromFixed(state.player.vx);
    const trailVy = this.isDying ? Math.abs(this.deathVelocityY) : Math.abs(fromFixed(state.player.vy));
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
      // Limit trail length based on quality
      const trailLimit = this.qualityLevel === 'low' ? 30 : this.qualityLevel === 'medium' ? 45 : 60;
      while (this.goldenTrail.length > trailLimit) {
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
        const tStep = this.qualityLevel === 'low' ? 0.5 : (this.qualityLevel === 'medium' ? 0.33 : 0.25);
        for (let i = 0; i < trailPoints.length - 1; i++) {
          const p0 = trailPoints[Math.max(0, i - 1)];
          const p1 = trailPoints[i];
          const p2 = trailPoints[Math.min(trailPoints.length - 1, i + 1)];
          const p3 = trailPoints[Math.min(trailPoints.length - 1, i + 2)];

          // Add interpolated points
          for (let t = 0; t < 1; t += tStep) {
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
    const shadowSourceY = this.isDying ? this.deathY : fromFixed(state.player.y);
    const playerBottom = shadowSourceY + playerHeight;
    const groundY = playerBottom + cameraOffsetY + 10;
    this.drawSantaShadow(playerSpriteX, playerSpriteY, groundY);

    // Draw foreground blurry snow (large, soft particles close to camera for depth)
    // Screen-fixed - doesn't move with camera
    if (this.foregroundSnowEmitter) {
      const speedX = -snowHorizontalSpeed * 1.5;
      this.foregroundSnowEmitter.speedX = { min: speedX - 40, max: speedX + 40 };
    } else {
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
        if (!isLowQuality) {
          // Outer soft glow
          this.foregroundSnowGraphics.fillStyle(0xffffff, flake.blur * 0.3);
          this.foregroundSnowGraphics.fillCircle(cx, cy, size);
        }
        if (!isLowQuality && !isMediumQuality) {
          // Middle layer
          this.foregroundSnowGraphics.fillStyle(0xffffff, flake.blur * 0.5);
          this.foregroundSnowGraphics.fillCircle(cx, cy, size * 0.7);
        }
        // Inner bright core
        this.foregroundSnowGraphics.fillStyle(0xffffff, flake.blur * 0.8);
        this.foregroundSnowGraphics.fillCircle(cx, cy, size * 0.4);
      }
    }

    // Update jazzy score display
    this.updateScoreDisplay(state.score);

    // Update debug panel (throttled)
    if (this.debugEl) {
      this.debugUpdateTimer += 1;
      if (this.debugUpdateTimer % 12 === 0) {
        const vx = fromFixed(state.player.vx).toFixed(1);
        const vy = fromFixed(state.player.vy).toFixed(1);
        const speed = fromFixed(state.gameSpeed).toFixed(2);
        const x = fromFixed(state.player.x).toFixed(0);
        const y = fromFixed(state.player.y).toFixed(0);
        const grounded = state.player.isGrounded ? 'YES' : 'NO';
        const jumps = state.player.jumpsRemaining;
        const camY = this.cameraY;
        const camOff = cameraOffsetY;
        const sprX = this.playerSprite.x;
        const sprY = this.playerSprite.y;
        const subpixel = (sprX % 1 !== 0 || sprY % 1 !== 0 || camOff % 1 !== 0) ? '<span style="color:red">SUBPIXEL</span>' : '<span style="color:#0f0">CLEAN</span>';
        const dpr = window.devicePixelRatio;
        const canvasW = this.sys.game.canvas.width;
        const canvasH = this.sys.game.canvas.height;
        this.debugEl.innerHTML = `
          Speed: ${vx} | Fall: ${vy}<br>
          Multiplier: ${speed}x<br>
          Pos: (${x}, ${y})<br>
          Grounded: ${grounded} | Jumps: ${jumps}<br>
          Sprite: (${sprX.toFixed(1)}, ${sprY.toFixed(1)}) ${subpixel}<br>
          CamY: ${camY.toFixed(2)} | Offset: ${camOff}<br>
          DPR: ${dpr} | Canvas: ${canvasW}x${canvasH}<br>
          Screen: ${screenW}x${screenH}
        `;
      }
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

    // Use an HTML overlay so it's completely independent of game camera/coordinates
    const overlayDiv = document.createElement('div');
    overlayDiv.id = 'game-over-overlay';
    overlayDiv.style.cssText = 'position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(0,0,0,0.7);z-index:200;display:flex;flex-direction:column;align-items:center;justify-content:center;';

    const finalScore = this.simulation.getScore();
    console.log(`Game over! Score: ${finalScore}, Ticks: ${this.inputs.length}`);

    const isNewEpochBest = finalScore > this.personalBestThisEpoch;
    const isNewAllTimeBest = finalScore > this.personalBestAllTime;
    if (isNewEpochBest) this.personalBestThisEpoch = finalScore;
    if (isNewAllTimeBest) this.personalBestAllTime = finalScore;
    this.updatePBDisplay();

    let html = `<div style="text-align:center;color:#fff;font-family:'Press Start 2P',monospace;text-shadow:0 2px 8px rgba(0,0,0,0.8);">`;
    html += `<div style="font-size:36px;margin-bottom:20px;">${isNewEpochBest ? '🎄 NEW EPOCH BEST! 🎄' : 'Game Over!'}</div>`;
    html += `<div style="font-size:24px;margin-bottom:8px;">Score: ${finalScore}</div>`;
    html += `<div style="font-size:16px;color:#aaa;">Epoch Best: ${this.personalBestThisEpoch}</div>`;
    html += `<div id="game-over-status" style="font-size:18px;color:#88ff88;margin-top:20px;">Submitting...</div>`;
    html += `</div>`;
    overlayDiv.innerHTML = html;
    document.body.appendChild(overlayDiv);

    const statusEl = document.getElementById('game-over-status')!;

    const DEV_MODE = false;

    const isRealRun = finalScore >= 12;
    const walletConnected = !!getConnectedPubkey();

    if (!DEV_MODE) {
      try {
        const pubkey = getConnectedPubkey() || getGuestPubkey();
        const result = await submitRun(this.runId, pubkey, this.decodeInputs(), finalScore);

        if (result.success) {
          if (result.chain_submitted) {
            statusEl.textContent = 'Verified & On-Chain!';
          } else if (result.skipped) {
            statusEl.textContent = 'Score recorded';
          } else {
            statusEl.textContent = 'Verified & Submitted!';
          }
        } else {
          statusEl.textContent = `Verification failed: ${result.error}`;
          statusEl.style.color = '#ff8888';
        }
      } catch (err) {
        console.error('Submit error:', err);
        statusEl.textContent = 'Submit failed';
        statusEl.style.color = '#ff8888';
      }
    } else {
      statusEl.textContent = 'Dev mode';
    }

    // If playing as guest with a real score, prompt to connect wallet
    let walletPromptEl: HTMLDivElement | null = null;
    if (!walletConnected && isRealRun) {
      walletPromptEl = document.createElement('div');
      walletPromptEl.style.cssText = [
        'margin-top:20px',
        'padding:12px 20px',
        'background:rgba(196,30,58,0.85)',
        'border:2px solid #ffcc00',
        'border-radius:8px',
        'cursor:pointer',
        'font-size:13px',
        'line-height:1.5',
        'transition:background 0.2s',
      ].join(';');
      walletPromptEl.innerHTML = '🔗 Connect Freighter wallet to save scores to the leaderboard';
      walletPromptEl.addEventListener('mouseenter', () => { walletPromptEl!.style.background = 'rgba(196,30,58,1)'; });
      walletPromptEl.addEventListener('mouseleave', () => { walletPromptEl!.style.background = 'rgba(196,30,58,0.85)'; });
      walletPromptEl.addEventListener('click', async () => {
        walletPromptEl!.textContent = 'Connecting...';
        walletPromptEl!.style.cursor = 'default';
        try {
          await connectWallet();
          walletPromptEl!.textContent = '✓ Wallet connected! Your scores will be tracked from now on.';
          walletPromptEl!.style.background = 'rgba(34,139,34,0.9)';
          walletPromptEl!.style.borderColor = '#88ff88';
          this.fetchPlayerStats();
        } catch {
          walletPromptEl!.innerHTML = '🔗 Connect Freighter wallet to save scores to the leaderboard';
          walletPromptEl!.style.cursor = 'pointer';
        }
      });
      overlayDiv.querySelector('div')!.appendChild(walletPromptEl);
    }

    // Return to idle state after delay (longer if showing wallet prompt)
    const dismissDelay = (!walletConnected && isRealRun) ? 6000 : 2000;
    this.time.delayedCall(dismissDelay, () => {
      overlayDiv.remove();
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
    const ctx = this.vignetteCanvas.getContext('2d', { willReadFrequently: true })!;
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

    // Update sprite to use new texture (prevents glTexture null error on resize)
    if (this.vignetteSprite) {
      this.vignetteSprite.setTexture('vignette');
    }
  }

  // Position the vignette overlay centered on Santa
  private updateVignettePosition(santaX: number, santaY: number): void {
    this.vignetteSprite.setPosition(santaX, santaY);
  }

  private updateCachedText(
    textObj: Phaser.GameObjects.Text,
    cacheText: string[],
    cacheStyle: string[],
    index: number,
    text: string,
    styleKey: string,
    style: Phaser.Types.GameObjects.Text.TextStyle
  ): void {
    if (cacheText[index] !== text) {
      cacheText[index] = text;
      textObj.setText(text);
    }
    if (cacheStyle[index] !== styleKey) {
      cacheStyle[index] = styleKey;
      textObj.setStyle(style);
    }
  }

  private decodeInputs(): Input[] {
    return this.inputs.map((bits) => ({
      left: (bits & 1) !== 0,
      right: (bits & 2) !== 0,
      jump: (bits & 4) !== 0,
      slide: (bits & 8) !== 0,
    }));
  }

  // Create/update the cached static sky texture (only regenerated on resize)
  private createSkyTexture(): void {
    const w = this.scale.width;
    const h = this.scale.height;

    // Keep reference to old texture for cleanup after new one is ready
    const oldTexture = this.skyTexture;

    // Create new RenderTexture at screen size
    this.skyTexture = this.add.renderTexture(0, 0, w, h);
    this.skyTexture.setOrigin(0, 0);
    this.skyTexture.setDepth(-100); // Behind everything

    // Now safe to destroy old texture
    if (oldTexture) {
      oldTexture.destroy();
    }

    // Use a temporary graphics object to draw sky elements
    const g = this.make.graphics({ x: 0, y: 0 }, false);

    // Deep night sky with gradient bands
    const bandHeight = h / this.skyColors.length;
    for (let i = 0; i < this.skyColors.length; i++) {
      g.fillStyle(this.skyColors[i]);
      g.fillRect(0, i * bandHeight, w, bandHeight + 1);
    }

    // Subtle upper-sky glow bands (aurora-ish haze)
    for (const band of this.upperGlow) {
      g.fillStyle(band.color, band.alpha);
      g.fillRect(0, h * band.y, w, h * 0.12);
    }

    // Stars - small pixel dots
    g.fillStyle(0xffffff);
    for (const star of this.starPositions) {
      g.fillRect(star.x * w, star.y * h, 2, 2);
    }
    // Dimmer stars
    g.fillStyle(0x888899);
    for (const star of this.dimStars) {
      g.fillRect(star.x * w, star.y * h, 1, 1);
    }

    // Larger glow stars for depth
    for (const star of this.glowStars) {
      const sx = star.x * w;
      const sy = star.y * h;
      g.fillStyle(0x8aa5ff, 0.15);
      g.fillCircle(sx, sy, star.r + 6);
      g.fillStyle(0xcfd8ff, 0.35);
      g.fillCircle(sx, sy, star.r);
    }

    // Soft bokeh orbs around skyline
    for (const orb of this.bokehOrbs) {
      g.fillStyle(orb.color, orb.a);
      g.fillCircle(w * orb.x, h * orb.y, orb.r);
      g.fillStyle(orb.color, orb.a * 0.6);
      g.fillCircle(w * orb.x, h * orb.y, orb.r + 10);
    }

    // Draw the graphics to the render texture
    this.skyTexture.draw(g);
    g.destroy();
  }

  // Create/update cached mountain textures (only regenerated on resize)
  private createMountainTextures(): void {
    const w = this.scale.width;
    const h = this.scale.height;
    const isLowQuality = this.qualityLevel === 'low';
    const isMediumQuality = this.qualityLevel === 'medium';

    const buildLayer = (
      key: string,
      wrap: number,
      baseY: number,
      peaks: { x: number; h: number }[],
      color: number,
      jaggedSize: number,
      seed: number,
      lightCount: number,
      lightAlpha: number
    ): void => {
      if (this.textures.exists(key)) {
        this.textures.remove(key);
      }
      const g = this.make.graphics({ x: 0, y: 0 }, false);
      this.drawJaggedMountain(0, baseY, peaks, color, wrap + 200, jaggedSize, seed, g);
      this.drawMountainLights(0, baseY, peaks, wrap + 200, lightCount, seed, lightAlpha, g);
      g.generateTexture(key, wrap + 200, h + 100);
      g.destroy();
    };

    const far2BaseY = h * 0.38;
    const farBaseY = h * 0.4;
    const midBaseY = h * 0.42;
    const nearBaseY = h * 0.44;
    const far2Lights = isLowQuality ? 0 : (isMediumQuality ? 4 : 8);
    const farLights = isLowQuality ? 0 : (isMediumQuality ? 6 : 12);
    const midLights = isLowQuality ? 0 : (isMediumQuality ? 10 : 18);
    const nearLights = isLowQuality ? 0 : (isMediumQuality ? 14 : 25);
    const midJagged = isLowQuality ? 7 : 5;
    const nearJagged = isLowQuality ? 8 : 6;
    buildLayer('mountain-far2', this.far2Wrap, far2BaseY, this.far2Peaks, 0x101218, 3, 111, far2Lights, 0.3);
    buildLayer('mountain-far', this.farWrap, farBaseY, this.farPeaks, 0x141620, 4, 222, farLights, 0.4);
    buildLayer('mountain-mid', this.midWrap, midBaseY, this.midPeaks, 0x181a28, midJagged, 333, midLights, 0.5);
    buildLayer('mountain-near', this.nearWrap, nearBaseY, this.nearPeaks, 0x1c1e30, nearJagged, 444, nearLights, 0.6);

    if (!this.far2MountainSprite) {
      this.far2MountainSprite = this.add.tileSprite(0, 0, w, h, 'mountain-far2');
      this.far2MountainSprite.setOrigin(0, 0);
      this.far2MountainSprite.setDepth(-50);
    } else {
      this.far2MountainSprite.setTexture('mountain-far2');
      this.far2MountainSprite.setSize(w, h);
    }

    if (!this.farMountainSprite) {
      this.farMountainSprite = this.add.tileSprite(0, 0, w, h, 'mountain-far');
      this.farMountainSprite.setOrigin(0, 0);
      this.farMountainSprite.setDepth(-49);
    } else {
      this.farMountainSprite.setTexture('mountain-far');
      this.farMountainSprite.setSize(w, h);
    }

    if (!this.midMountainSprite) {
      this.midMountainSprite = this.add.tileSprite(0, 0, w, h, 'mountain-mid');
      this.midMountainSprite.setOrigin(0, 0);
      this.midMountainSprite.setDepth(-48);
    } else {
      this.midMountainSprite.setTexture('mountain-mid');
      this.midMountainSprite.setSize(w, h);
    }

    if (!this.nearMountainSprite) {
      this.nearMountainSprite = this.add.tileSprite(0, 0, w, h, 'mountain-near');
      this.nearMountainSprite.setOrigin(0, 0);
      this.nearMountainSprite.setDepth(-47);
    } else {
      this.nearMountainSprite.setTexture('mountain-near');
      this.nearMountainSprite.setSize(w, h);
    }
  }

  private createBackgroundBuildingsTextures(): void {
    const w = this.scale.width;
    const h = this.scale.height;
    const extraH = 100; // Extra height to account for camera panning down during falls
    const texH = h + extraH;
    const isLowQuality = this.qualityLevel === 'low';
    const isMediumQuality = this.qualityLevel === 'medium';

    const buildLayer = (
      key: string,
      spacing: number,
      baseY: number,
      bodyColor: number,
      snowColor: number,
      windowColors: number[],
      windowSize: { w: number; h: number },
      windowStep: { x: number; y: number },
      windowInset: { x: number; y: number }
    ): void => {
      if (this.textures.exists(key)) {
        this.textures.remove(key);
      }
      const layerWidth = spacing * 6;
      const g = this.make.graphics({ x: 0, y: 0 }, false);
      for (let i = 0; i < 6; i++) {
        const baseX = i * spacing;
        const buildingIndex = i;
        const buildingHeight = 180 + ((buildingIndex * 41) % 250);
        const buildingWidth = 140 + ((buildingIndex * 31) % 100);
        const roofY = baseY - buildingHeight;
        g.fillStyle(bodyColor);
        g.fillRect(baseX, roofY, buildingWidth, texH - roofY);
        g.fillStyle(snowColor);
        g.fillRect(baseX, roofY - 10, buildingWidth, 10);

        if (!isLowQuality) {
          const windowStartY = roofY + windowInset.y;
          const maxRows = Math.ceil(texH / windowStep.y) + 2;
          const rowStep = isMediumQuality ? 2 : 1;
          const colStep = isMediumQuality ? 2 : 1;
          for (let wy = 0; wy < maxRows; wy += rowStep) {
            const windowY = windowStartY + wy * windowStep.y;
            if (windowY > texH + 50) break;
            for (let wx = 0; wx < buildingWidth / windowStep.x; wx += colStep) {
              const windowX = baseX + windowInset.x + wx * windowStep.x;
              if (windowX + windowSize.w > baseX + buildingWidth - 10) continue;
              const colorIdx = (buildingIndex + wx * 3 + wy * 7) % windowColors.length;
              g.fillStyle(windowColors[colorIdx]);
              g.fillRect(windowX, windowY, windowSize.w, windowSize.h);
            }
          }
        }
      }
      g.generateTexture(key, layerWidth, texH);
      g.destroy();
    };

    const midBaseY = h * 0.5;
    const nearBaseY = h * 0.55;
    const midSpacing = this.midSpacingCurrent;
    const nearSpacing = this.nearSpacingCurrent;
    buildLayer(
      'bg-buildings-mid',
      midSpacing,
      midBaseY,
      0x12121a,
      0xf0f0f8,
      this.bgNeonColors,
      { w: 12, h: 16 },
      { x: 35, y: 40 },
      { x: 10, y: 20 }
    );
    buildLayer(
      'bg-buildings-near',
      nearSpacing,
      nearBaseY,
      0x161620,
      0xf8f8ff,
      this.nearNeonColors,
      { w: 14, h: 20 },
      { x: 30, y: 35 },
      { x: 15, y: 15 }
    );

    if (!this.midBuildingsSprite) {
      this.midBuildingsSprite = this.add.tileSprite(0, 0, w, h, 'bg-buildings-mid');
      this.midBuildingsSprite.setOrigin(0, 0);
      this.midBuildingsSprite.setDepth(-20);
    } else {
      this.midBuildingsSprite.setTexture('bg-buildings-mid');
      this.midBuildingsSprite.setSize(w, h);
    }

    if (!this.nearBuildingsSprite) {
      this.nearBuildingsSprite = this.add.tileSprite(0, 0, w, h, 'bg-buildings-near');
      this.nearBuildingsSprite.setOrigin(0, 0);
      this.nearBuildingsSprite.setDepth(-10);
    } else {
      this.nearBuildingsSprite.setTexture('bg-buildings-near');
      this.nearBuildingsSprite.setSize(w, h);
    }
  }

  private createBillboardFrameTexture(): void {
    if (this.textures.exists(this.billboardFrameTextureKey)) {
      return;
    }
    const g = this.make.graphics({ x: 0, y: 0 }, false);
    const billboardWidth = 480;
    const billboardHeight = Math.round(billboardWidth * 9 / 16);
    const billboardTop = 0;
    const billboardX = 20;

    // Billboard backing + frame (no banner image)
    g.fillStyle(0x0a0a0a);
    g.fillRect(billboardX - 12, billboardTop + 31, billboardWidth + 24, billboardHeight + 24);
    g.fillStyle(0x444444);
    g.fillRect(billboardX - 8, billboardTop + 35, billboardWidth + 16, billboardHeight + 16);
    g.fillStyle(0x666666);
    g.fillRect(billboardX - 8, billboardTop + 35, billboardWidth + 16, 4);
    g.fillRect(billboardX - 8, billboardTop + 35, 4, billboardHeight + 16);
    g.fillStyle(0x2a2a2a);
    g.fillRect(billboardX - 8, billboardTop + 35 + billboardHeight + 12, billboardWidth + 16, 4);
    g.fillRect(billboardX + billboardWidth + 4, billboardTop + 35, 4, billboardHeight + 16);
    g.fillStyle(0x555555);
    g.fillRect(billboardX - 4, billboardTop + 39, billboardWidth + 8, billboardHeight + 8);
    g.fillStyle(0x222222);
    g.fillRect(billboardX, billboardTop + 43, billboardWidth, billboardHeight);

    g.generateTexture(this.billboardFrameTextureKey, billboardWidth + 40, billboardHeight + 80);
    g.destroy();
  }

  private getBillboardStructureTextureKey(billboardWidth: number, height: number): string {
    const widthKey = Math.round(billboardWidth);
    const heightKey = Math.round(height);
    return `billboard-structure-${widthKey}-${heightKey}-${this.qualityLevel}`;
  }

  private createBillboardStructureTexture(billboardWidth: number, height: number, textureKey: string): void {
    if (this.textures.exists(textureKey)) {
      return;
    }

    const g = this.make.graphics({ x: 0, y: 0 }, false);
    const isLowQuality = this.qualityLevel === 'low';
    const isMediumQuality = this.qualityLevel === 'medium';

    const billboardHeight = Math.round(billboardWidth * 9 / 16);
    const billboardTop = 0;
    const billboardBottom = billboardHeight + 40;
    const billboardX = 20;
    const structureWidth = billboardWidth + 40;
    const structureHeight = Math.round(billboardBottom + height + 40);

    const poleWidth = 40;
    const poleSpacing = billboardWidth * 0.3;
    const leftPoleX = billboardX + poleSpacing - poleWidth / 2;
    const rightPoleX = billboardX + billboardWidth - poleSpacing - poleWidth / 2;

    // Support poles
    g.fillStyle(0x444444);
    g.fillRect(leftPoleX, billboardBottom, poleWidth, height);
    g.fillStyle(0x666666);
    g.fillRect(leftPoleX, billboardBottom, 6, height);
    g.fillStyle(0x333333);
    g.fillRect(leftPoleX + poleWidth - 6, billboardBottom, 6, height);
    g.fillStyle(0x444444);
    g.fillRect(rightPoleX, billboardBottom, poleWidth, height);
    g.fillStyle(0x666666);
    g.fillRect(rightPoleX, billboardBottom, 6, height);
    g.fillStyle(0x333333);
    g.fillRect(rightPoleX + poleWidth - 6, billboardBottom, 6, height);

    if (!isLowQuality) {
      const rivetStep = isMediumQuality ? 120 : 80;
      g.fillStyle(0x555555);
      for (let ry = billboardBottom + 40; ry < billboardBottom + height - 40; ry += rivetStep) {
        g.fillRect(leftPoleX + 8, ry, 6, 6);
        g.fillRect(leftPoleX + poleWidth - 14, ry, 6, 6);
        g.fillRect(rightPoleX + 8, ry, 6, 6);
        g.fillRect(rightPoleX + poleWidth - 14, ry, 6, 6);
      }
    }

    // Cross braces
    if (!isLowQuality) {
      g.fillStyle(0x3a3a3a);
      g.fillRect(billboardX + poleSpacing, billboardBottom + 80, billboardWidth - poleSpacing * 2, 12);
      g.fillStyle(0x4a4a4a);
      g.fillRect(billboardX + poleSpacing, billboardBottom + 80, billboardWidth - poleSpacing * 2, 3);
      if (!isMediumQuality) {
        g.fillStyle(0x3a3a3a);
        g.fillRect(billboardX + poleSpacing, billboardBottom + 200, billboardWidth - poleSpacing * 2, 12);
        g.fillStyle(0x4a4a4a);
        g.fillRect(billboardX + poleSpacing, billboardBottom + 200, billboardWidth - poleSpacing * 2, 3);
      }
    }

    // Spotlights
    const numLights = isLowQuality ? 2 : (isMediumQuality ? 3 : 4);
    const lightSpacing = billboardWidth / (numLights + 1);
    const beamSteps = isLowQuality ? 4 : (isMediumQuality ? 6 : 8);
    for (let i = 1; i <= numLights; i++) {
      const lightX = billboardX + i * lightSpacing;
      const lightY = billboardTop + 43 + billboardHeight + 15;
      g.fillStyle(0x333333);
      g.fillRect(lightX - 10, lightY, 20, 12);
      g.fillStyle(0x444444);
      g.fillRect(lightX - 10, lightY, 20, 3);
      g.fillStyle(0xffdd88);
      g.fillRect(lightX - 6, lightY - 4, 12, 6);
      g.fillStyle(0xffffcc);
      g.fillRect(lightX - 3, lightY - 3, 6, 4);

      for (let beam = 0; beam < beamSteps; beam++) {
        const beamY = lightY - 10 - beam * 15;
        const beamWidth = 10 + beam * 8;
        g.fillStyle(0xffeeaa, 0.08 - beam * 0.008);
        g.fillRect(lightX - beamWidth / 2, beamY, beamWidth, 15);
      }
    }

    // Top walkway
    const topWalkwayY = billboardTop + 30;
    g.fillStyle(0x4a3321);
    g.fillRect(billboardX - 20, topWalkwayY, billboardWidth + 40, 12);
    if (!isLowQuality) {
      const plankStep = isMediumQuality ? 45 : 30;
      for (let plankX = billboardX - 20; plankX < billboardX + billboardWidth + 20; plankX += plankStep) {
        g.fillStyle(0x5a4331);
        g.fillRect(plankX, topWalkwayY, 28, 3);
        g.fillStyle(0x3a2311);
        g.fillRect(plankX + 28, topWalkwayY, 2, 12);
      }
    }
    g.fillStyle(0x6a5341);
    g.fillRect(billboardX - 20, topWalkwayY, billboardWidth + 40, 2);

    if (!isLowQuality) {
      g.fillStyle(0x666666);
      g.fillRect(billboardX - 20, topWalkwayY - 25, 6, 25);
      g.fillStyle(0x888888);
      g.fillRect(billboardX - 20, topWalkwayY - 25, 2, 25);
      g.fillStyle(0x666666);
      g.fillRect(billboardX + billboardWidth + 14, topWalkwayY - 25, 6, 25);
      g.fillStyle(0x888888);
      g.fillRect(billboardX + billboardWidth + 14, topWalkwayY - 25, 2, 25);
      g.fillStyle(0x666666);
      g.fillRect(billboardX - 20, topWalkwayY - 25, billboardWidth + 40, 6);
      g.fillStyle(0x888888);
      g.fillRect(billboardX - 20, topWalkwayY - 25, billboardWidth + 40, 2);
    }

    // Bottom walkway
    g.fillStyle(0x4a3321);
    g.fillRect(billboardX - 20, billboardBottom, billboardWidth + 40, 15);
    if (!isLowQuality) {
      const plankStep = isMediumQuality ? 45 : 30;
      for (let plankX = billboardX - 20; plankX < billboardX + billboardWidth + 20; plankX += plankStep) {
        g.fillStyle(0x5a4331);
        g.fillRect(plankX, billboardBottom, 28, 3);
        g.fillStyle(0x3a2311);
        g.fillRect(plankX + 28, billboardBottom, 2, 15);
      }
    }
    g.fillStyle(0x6a5341);
    g.fillRect(billboardX - 20, billboardBottom, billboardWidth + 40, 2);

    if (!isLowQuality) {
      g.fillStyle(0x440000);
      g.fillRect(billboardX - 10, billboardTop + 37, 12, 12);
      g.fillStyle(0xff4444);
      g.fillRect(billboardX - 8, billboardTop + 39, 8, 8);
      g.fillStyle(0xff8888);
      g.fillRect(billboardX - 6, billboardTop + 41, 4, 4);

      g.fillStyle(0x440000);
      g.fillRect(billboardX + billboardWidth - 2, billboardTop + 37, 12, 12);
      g.fillStyle(0xff4444);
      g.fillRect(billboardX + billboardWidth, billboardTop + 39, 8, 8);
      g.fillStyle(0xff8888);
      g.fillRect(billboardX + billboardWidth + 2, billboardTop + 41, 4, 4);
    }

    g.generateTexture(textureKey, structureWidth, structureHeight);
    g.destroy();
    this.billboardStructureTextureKeys.add(textureKey);
  }

  private createTrainTexture(): void {
    if (this.textures.exists(this.trainTextureKey)) {
      return;
    }
    const g = this.make.graphics({ x: 0, y: 0 }, false);
    const carHeight = 100;
    const carLength = 220;
    const trainTop = 0;

    // Train car body (cached, mid-detail)
    g.fillStyle(0x8b2500);
    g.fillRect(0, trainTop + 8, carLength, carHeight - 18);
    g.fillStyle(0xab4520);
    g.fillRect(0, trainTop + 8, 4, carHeight - 18);
    g.fillStyle(0x5b1500);
    g.fillRect(carLength - 4, trainTop + 8, 4, carHeight - 18);
    g.fillStyle(0x4b1000);
    g.fillRect(0, trainTop + carHeight - 14, carLength, 4);

    // Roof
    g.fillStyle(0x5a1a00);
    g.fillRect(0, trainTop, carLength, 8);
    g.fillStyle(0x7a3a20);
    g.fillRect(0, trainTop, carLength, 2);
    g.fillStyle(0x3a0a00);
    g.fillRect(0, trainTop + 6, carLength, 2);

    // Windows (simplified)
    g.fillStyle(0x222222);
    g.fillRect(18, trainTop + 21, 39, 29);
    g.fillRect(carLength - 57, trainTop + 21, 39, 29);
    g.fillStyle(0x333344);
    g.fillRect(20, trainTop + 23, 35, 25);
    g.fillRect(carLength - 55, trainTop + 23, 35, 25);
    g.fillStyle(0x555566);
    g.fillRect(20, trainTop + 23, 35, 3);
    g.fillRect(carLength - 55, trainTop + 23, 35, 3);

    // Door hint
    g.fillStyle(0x4a1000);
    g.fillRect(carLength / 2 - 32, trainTop + 11, 64, 67);
    g.fillStyle(0x6b1a00);
    g.fillRect(carLength / 2 - 30, trainTop + 13, 60, 65);
    g.fillStyle(0x5a1000);
    g.fillRect(carLength / 2 - 25, trainTop + 18, 50, 55);
    g.fillStyle(0x888888);
    g.fillRect(carLength / 2 + 15, trainTop + 43, 6, 12);

    // Wheels (simplified)
    g.fillStyle(0x2a2a2a);
    g.fillRect(15, trainTop + carHeight - 17, 50, 14);
    g.fillRect(carLength - 65, trainTop + carHeight - 17, 50, 14);
    g.fillStyle(0x111111);
    g.fillCircle(30, trainTop + carHeight - 5, 12);
    g.fillCircle(50, trainTop + carHeight - 5, 12);
    g.fillCircle(carLength - 50, trainTop + carHeight - 5, 12);
    g.fillCircle(carLength - 30, trainTop + carHeight - 5, 12);
    g.fillStyle(0x333333);
    g.fillCircle(30, trainTop + carHeight - 5, 9);
    g.fillCircle(50, trainTop + carHeight - 5, 9);
    g.fillCircle(carLength - 50, trainTop + carHeight - 5, 9);
    g.fillCircle(carLength - 30, trainTop + carHeight - 5, 9);

    g.generateTexture(this.trainTextureKey, carLength, carHeight);
    g.destroy();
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
    seed: number,
    graphics?: Phaser.GameObjects.Graphics
  ): void {
    const target = graphics ?? this.backgroundGraphics;
    target.fillStyle(color);
    target.beginPath();
    target.moveTo(originX - 50, baseY);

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

      target.lineTo(originX + x, finalY);

      if (this.seededRandom(seed, pointIndex + 500) > 0.3) {
        const spikeH = jaggedSize * (0.5 + this.seededRandom(seed, pointIndex + 2000) * 0.8);
        target.lineTo(originX + x + jaggedSize * 0.3, finalY - spikeH);
        target.lineTo(originX + x + jaggedSize * 0.6, finalY + jaggedSize * 0.2);
      }

      pointIndex++;
    }

    target.lineTo(originX + width + 50, baseY);
    target.closePath();
    target.fillPath();
  }

  // Draw lights scattered on a mountain
  private drawMountainLights(
    originX: number,
    baseY: number,
    peaks: { x: number; h: number }[],
    width: number,
    lightCount: number,
    seed: number,
    alpha: number,
    graphics?: Phaser.GameObjects.Graphics
  ): void {
    const target = graphics ?? this.backgroundGraphics;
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
        target.fillStyle(lightColor, alpha * 0.3);
        target.fillRect(lx - 2, ly - 2, 5, 5);
        target.fillStyle(lightColor, alpha);
        target.fillRect(lx, ly, 2, 2);
      }
    }
  }

  // Draw neon radio tower at given X position
  private drawRadioTower(towerX: number, towerBaseY: number, towerHeight: number): void {
    const towerTopY = towerBaseY - towerHeight;
    const screenH = this.scale.height;
    const shaftBottom = screenH + 100; // Extend well past screen bottom
    const shaftHeight = shaftBottom - (towerTopY + 20);

    // Main shaft (rect + inner neon)
    this.backgroundGraphics.fillStyle(0x222436);
    this.backgroundGraphics.fillRect(towerX - 7, towerTopY + 20, 14, shaftHeight);
    this.backgroundGraphics.fillStyle(0xff6bb5, 0.85);
    this.backgroundGraphics.fillRect(towerX - 3, towerTopY + 30, 6, shaftBottom - (towerTopY + 30));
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

  private drawSimpleBuilding(px: number, py: number, pw: number, height: number, colors: { roof: number; body: number; shadow: number; highlight: number }): void {
    const roofHeight = 20;
    const screenH = this.scale.height;
    const wallTop = Math.max(py + roofHeight, -100);
    const wallBottom = Math.min(py + height, screenH + 100);
    if (wallBottom <= wallTop) return;

    this.platformGraphics.fillStyle(colors.body);
    this.platformGraphics.fillRect(px, wallTop, pw, wallBottom - wallTop);
    this.platformGraphics.fillStyle(colors.roof);
    this.platformGraphics.fillRect(px, py, pw, roofHeight);
    this.platformGraphics.fillStyle(colors.shadow);
    this.platformGraphics.fillRect(px, wallTop, 6, wallBottom - wallTop);
    this.platformGraphics.fillStyle(colors.highlight);
    this.platformGraphics.fillRect(px + pw - 3, wallTop, 3, wallBottom - wallTop);
  }

  private getBuildingTextureKey(type: string, width: number, colorIndex: number, seed: number, extra: string = ''): string {
    return `bldg-${type}-${width}-${colorIndex}-${seed}-${this.qualityLevel}${extra ? `-${extra}` : ''}`;
  }

  private getOrCreateBuildingSprite(
    worldX: number,
    buildingType: 'standard' | 'hotel' | 'clocktower',
    width: number,
    colors: { roof: number; body: number; shadow: number; highlight: number; brick: number; mortar: number; edge?: number },
    colorIndex: number,
    hotelIndex: number | null
  ): Phaser.GameObjects.Image {
    const cached = this.buildingSprites.get(worldX);
    if (cached) {
      return cached;
    }

    const seed = Math.floor(worldX / 500) * 500;
    const extra = buildingType === 'hotel' && hotelIndex !== null ? `hotel${hotelIndex}` : '';
    const key = this.getBuildingTextureKey(buildingType, Math.floor(width), colorIndex, seed, extra);

    if (!this.textures.exists(key)) {
      const textureWidth = Math.max(1, Math.floor(width));
      const textureHeight = Math.min(1400, this.scale.height + 400);
      const g = this.make.graphics({ x: 0, y: 0 }, false);
      const topY = 0;
      const maxHeight = textureHeight + 200;
      const previous = this.platformGraphics;
      this.platformGraphics = g;
      if (buildingType === 'clocktower') {
        this.drawClockTower(0, topY, textureWidth, maxHeight, colors, seed);
      } else if (buildingType === 'hotel') {
        const hotelIndexSafe = hotelIndex ?? 0;
        this.drawHotelBase(0, topY, textureWidth, maxHeight, colors, hotelIndexSafe, seed);
      } else {
        this.drawStandardBuilding(0, topY, textureWidth, maxHeight, colors, seed);
      }
      this.platformGraphics = previous;
      g.generateTexture(key, textureWidth, textureHeight);
      g.destroy();
    }

    const sprite = this.add.image(0, 0, key);
    sprite.setOrigin(0, 0);
    sprite.setDepth(9);
    this.buildingSprites.set(worldX, sprite);
    return sprite;
  }

  // Draw icicles hanging from a ledge
  private drawIcicles(px: number, py: number, pw: number, worldX: number = 0): void {
    if (this.qualityLevel === 'low') {
      return;
    }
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
    if (this.qualityLevel === 'low') {
      const screenH = this.scale.height;
      const wallTop = Math.max(py, -100);
      const wallBottom = Math.min(py + height, screenH + 100);
      if (wallBottom > wallTop) {
        this.platformGraphics.fillStyle(colors.body);
        this.platformGraphics.fillRect(px, wallTop, pw, wallBottom - wallTop);
        this.platformGraphics.fillStyle(colors.shadow);
        this.platformGraphics.fillRect(px, wallTop, 8, wallBottom - wallTop);
        this.platformGraphics.fillStyle(colors.highlight);
        this.platformGraphics.fillRect(px + pw - 4, wallTop, 4, wallBottom - wallTop);
      }
      return;
    }

    const isMediumQuality = this.qualityLevel === 'medium';
    const brickWidth = isMediumQuality ? 32 : 24;
    const brickHeight = isMediumQuality ? 16 : 12;
    const mortarSize = isMediumQuality ? 3 : 2;
    const brickSpan = brickWidth + mortarSize;
    const brickRowSpan = brickHeight + mortarSize;
    const screenH = this.scale.height;

    // Fill with mortar color first (only visible portion)
    const mortarTop = Math.max(py, -100);
    const mortarBottom = Math.min(py + height, screenH + 100);
    if (mortarBottom > mortarTop) {
      this.platformGraphics.fillStyle(colors.mortar);
      this.platformGraphics.fillRect(px, mortarTop, pw, mortarBottom - mortarTop);
    }

    // Calculate visible row range to avoid looping through off-screen rows
    const startRow = Math.max(0, Math.floor((-100 - py) / brickRowSpan));
    const endRow = Math.min(
      Math.ceil(height / brickRowSpan),
      Math.ceil((screenH + 100 - py) / brickRowSpan)
    );

    // Draw brick pattern using world coordinates for consistent appearance
    for (let row = startRow; row < endRow; row++) {
      const by = py + row * brickRowSpan;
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
    }

    // Left edge shadow (building depth) - only visible portion
    if (mortarBottom > mortarTop) {
      this.platformGraphics.fillStyle(colors.shadow);
      this.platformGraphics.fillRect(px, mortarTop, 8, mortarBottom - mortarTop);

      // Right edge highlight
      this.platformGraphics.fillStyle(colors.highlight);
      this.platformGraphics.fillRect(px + pw - 4, mortarTop, 4, mortarBottom - mortarTop);
    }
  }

  // Draw pixel art style windows
  private drawPixelWindows(px: number, py: number, pw: number, height: number, colors: { body: number; shadow: number; highlight: number; brick: number; mortar: number }, worldX: number = 0): void {
    if (this.qualityLevel !== 'high') {
      const lowQuality = this.qualityLevel === 'low';
      const windowWidth = lowQuality ? 48 : 56;
      const windowHeight = lowQuality ? 64 : 72;
      const windowSpacingX = lowQuality ? 140 : 110;
      const windowSpacingY = lowQuality ? 140 : 110;
      const windowMargin = 20;
      const screenH = this.scale.height;

      const windowsPerRow = Math.floor((pw - windowMargin * 2) / windowSpacingX);
      if (windowsPerRow <= 0) return;

      const totalWindowsWidth = windowsPerRow * windowSpacingX - (windowSpacingX - windowWidth);
      const windowStartX = px + (pw - totalWindowsWidth) / 2;
      const firstWindowY = py + 15;
      const startRow = Math.max(0, Math.floor((-100 - firstWindowY) / windowSpacingY));
      const endRow = Math.min(
        Math.floor((height - 20) / windowSpacingY),
        Math.ceil((screenH + 100 - firstWindowY) / windowSpacingY)
      );

      for (let row = startRow; row < endRow; row++) {
        for (let col = 0; col < windowsPerRow; col++) {
          const wx = windowStartX + col * windowSpacingX;
          const wy = firstWindowY + row * windowSpacingY;
          this.platformGraphics.fillStyle(0x1a1a20);
          this.platformGraphics.fillRect(wx - 3, wy - 3, windowWidth + 6, windowHeight + 6);

          const seed = Math.abs(Math.floor(worldX + col * 17 + row * 31)) % 10;
          if (seed < 3) {
            this.platformGraphics.fillStyle(0x1a1a25);
          } else {
            this.platformGraphics.fillStyle(0x8b5a30);
          }
          this.platformGraphics.fillRect(wx, wy, windowWidth, windowHeight);
        }
      }
      return;
    }

    const windowWidth = 64;
    const windowHeight = 80;
    const windowSpacingX = 95;
    const windowSpacingY = 110;
    const windowMargin = 20;
    const screenH = this.scale.height;

    const windowsPerRow = Math.floor((pw - windowMargin * 2) / windowSpacingX);
    if (windowsPerRow <= 0) return;

    const totalWindowsWidth = windowsPerRow * windowSpacingX - (windowSpacingX - windowWidth);
    const windowStartX = px + (pw - totalWindowsWidth) / 2;

    // Calculate visible row range to avoid looping through off-screen rows
    const firstWindowY = py + 15;
    const startRow = Math.max(0, Math.floor((-100 - firstWindowY) / windowSpacingY));
    const endRow = Math.min(
      Math.floor((height - 20) / windowSpacingY),
      Math.ceil((screenH + 100 - firstWindowY) / windowSpacingY)
    );

    for (let row = startRow; row < endRow; row++) {
      for (let col = 0; col < windowsPerRow; col++) {
        const wx = windowStartX + col * windowSpacingX;
        const wy = firstWindowY + row * windowSpacingY;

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

          // Outer glow (bleeding light effect)
          this.platformGraphics.fillStyle(neonColor.outer);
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
            this.platformGraphics.fillStyle(color);
            this.platformGraphics.fillRect(wx, wy + band * bandHeight, windowWidth, bandHeight + 1);
          }

          // Bright hot spot in upper portion
          this.platformGraphics.fillStyle(neonColor.highlight);
          this.platformGraphics.fillRect(wx + 4, wy + 4, windowWidth - 8, windowHeight / 4);

          // Extra bright highlight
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
  private drawOrganicSnow(px: number, py: number, pw: number, worldX: number = 0, target?: Phaser.GameObjects.Graphics): void {
    const g = target ?? this.platformGraphics;
    if (this.qualityLevel === 'low') {
      // Simple snow cap for low quality
      g.fillStyle(0xffffff);
      g.fillRect(px, py - 6, pw, 8);
      g.fillStyle(0xe0e8f0);
      g.fillRect(px, py + 1, pw, 2);
      return;
    }

    // Use worldX for deterministic but varied snow patterns
    const seed = Math.abs(Math.floor(worldX * 0.1)) % 1000;

    // Base snow layer on top - consistent thin layer
    g.fillStyle(0xffffff);
    g.fillRect(px, py - 6, pw, 8);

    // Gentle undulating edge that dips DOWN (not up)
    const segmentWidth = this.qualityLevel === 'medium' ? 18 : 12;
    const numSegments = Math.ceil(pw / segmentWidth);

    for (let i = 0; i < numSegments; i++) {
      const segX = px + i * segmentWidth;
      const segSeed = (seed + i * 17) % 100;

      // Occasional gentle drips going DOWN the building face
      if (segSeed < 25) {
        // Small drip - snow that has slightly melted down
        const dripLength = 4 + (segSeed % 8);
        g.fillStyle(0xffffff);
        g.fillRect(segX + 4, py + 2, 4, dripLength);
      } else if (segSeed < 35) {
        // Medium drip
        const dripLength = 8 + (segSeed % 10);
        g.fillStyle(0xffffff);
        g.fillRect(segX + 3, py + 2, 5, dripLength);
        // Rounded end
        g.fillRect(segX + 4, py + 2 + dripLength, 3, 2);
      } else if (segSeed < 40) {
        // Longer drip
        const dripLength = 14 + (segSeed % 12);
        g.fillStyle(0xffffff);
        g.fillRect(segX + 3, py + 2, 4, dripLength);
        // Subtle shadow on drip
        g.fillStyle(0xe8f0f8);
        g.fillRect(segX + 6, py + 4, 2, dripLength - 4);
        // Rounded end
        g.fillStyle(0xffffff);
        g.fillRect(segX + 4, py + 2 + dripLength, 2, 2);
      }
    }

    // Subtle shadow along the bottom edge of the base snow layer
    g.fillStyle(0xe0e8f0);
    g.fillRect(px, py + 1, pw, 2);

    // Occasional small icicles (sparse)
    if (this.qualityLevel === 'high') {
      for (let i = 0; i < numSegments; i++) {
        const icicleSeed = (seed + i * 31) % 100;
        if (icicleSeed < 8) {
          const icicleX = px + i * segmentWidth + 5;
          const icicleLen = 6 + (icicleSeed % 8);
          // Icicle
          g.fillStyle(0xd0e8f8);
          g.fillRect(icicleX, py + 2, 2, icicleLen);
          g.fillRect(icicleX, py + 2 + icicleLen, 1, 2);
          // Icicle highlight
          g.fillStyle(0xe8f4ff);
          g.fillRect(icicleX, py + 2, 1, icicleLen - 2);
        }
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

  private drawHotelBase(px: number, py: number, pw: number, height: number, colors: { roof: number; body: number; shadow: number; highlight: number; brick: number; mortar: number }, hotelIndex: number, worldX: number = 0): void {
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

    // Windows - start below the sign (centered in front face)
    this.drawPixelWindows(frontStartX, py + roofHeight + signHeight + 10, frontWidth, height - signHeight - 10, colors, worldX);
  }

  private drawHotelSignText(px: number, py: number, pw: number, hotelIndex: number, textIndex: number): void {
    const sideWidth = 45;
    const frontStartX = px + sideWidth;
    const frontWidth = pw - sideWidth;
    const roofHeight = 44;
    const signWidth = Math.min(frontWidth - 20, frontWidth * 0.95);
    const signX = Math.round(frontStartX + (frontWidth - signWidth) / 2);
    const signHeight = 80;
    const signY = Math.round(py + roofHeight + 5);

    const hotelName = this.hotelNames[hotelIndex % this.hotelNames.length];
    const fontStyle = this.hotelFonts[hotelIndex % this.hotelFonts.length];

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
    const style = {
      fontFamily: fontStyle.family,
      fontStyle: fontStyle.style,
      fontSize: '32px',
      color: '#ffeecc',
      stroke: '#2a1a10',
      strokeThickness: 4,
    };
    const styleKey = `${fontStyle.family}|${fontStyle.style}`;
    this.updateCachedText(signText, this.hotelSignTextCache, this.hotelSignStyleCache, textIndex, hotelName, styleKey, style);
    signText.setPosition(Math.round(signX + signWidth / 2), Math.round(signY + signHeight / 2));
    signText.setOrigin(0.5, 0.5);
    signText.setVisible(true);
  }

  private drawHotel(px: number, py: number, pw: number, height: number, colors: { roof: number; body: number; shadow: number; highlight: number; brick: number; mortar: number }, hotelIndex: number, textIndex: number, worldX: number = 0): void {
    this.drawHotelBase(px, py, pw, height, colors, hotelIndex, worldX);
    this.drawHotelSignText(px, py, pw, hotelIndex, textIndex);
  }

  private drawBillboard(px: number, py: number, pw: number, height: number, colors: { roof: number; body: number; shadow: number; highlight: number; brick: number; mortar: number }, bannerIndex: number, spriteIndex: number, worldX: number = 0): void {
    // Large billboard with 16:9 aspect ratio
    // pw is the platform width which becomes the billboard width
    const billboardWidth = Math.max(pw, 400); // Minimum 400px wide
    const billboardHeight = Math.round(billboardWidth * 9 / 16); // 16:9 aspect ratio
    const billboardX = px + (pw - billboardWidth) / 2; // Center billboard over platform
    const isLowQuality = this.qualityLevel === 'low';
    const isMediumQuality = this.qualityLevel === 'medium';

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
    if (!isLowQuality) {
      const rivetStep = isMediumQuality ? 120 : 80;
      for (let ry = billboardBottom + 40; ry < billboardBottom + height - 40; ry += rivetStep) {
        this.platformGraphics.fillRect(leftPoleX + 8, ry, 6, 6);
        this.platformGraphics.fillRect(leftPoleX + poleWidth - 14, ry, 6, 6);
      }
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
    if (!isLowQuality) {
      const rivetStep = isMediumQuality ? 120 : 80;
      for (let ry = billboardBottom + 40; ry < billboardBottom + height - 40; ry += rivetStep) {
        this.platformGraphics.fillRect(rightPoleX + 8, ry, 6, 6);
        this.platformGraphics.fillRect(rightPoleX + poleWidth - 14, ry, 6, 6);
      }
    }

    // Pole cross braces with shading
    if (!isLowQuality) {
      this.platformGraphics.fillStyle(0x3a3a3a);
      this.platformGraphics.fillRect(billboardX + poleSpacing, billboardBottom + 80, billboardWidth - poleSpacing * 2, 12);
      this.platformGraphics.fillStyle(0x4a4a4a); // Top highlight
      this.platformGraphics.fillRect(billboardX + poleSpacing, billboardBottom + 80, billboardWidth - poleSpacing * 2, 3);
      if (!isMediumQuality) {
        this.platformGraphics.fillStyle(0x3a3a3a);
        this.platformGraphics.fillRect(billboardX + poleSpacing, billboardBottom + 200, billboardWidth - poleSpacing * 2, 12);
        this.platformGraphics.fillStyle(0x4a4a4a);
        this.platformGraphics.fillRect(billboardX + poleSpacing, billboardBottom + 200, billboardWidth - poleSpacing * 2, 3);
      }
    }

    // Billboard backing/frame (cached sprite)
    let frameSprite = this.billboardFrameSprites.get(worldX);
    if (!frameSprite) {
      frameSprite = this.add.image(0, 0, this.billboardFrameTextureKey);
      frameSprite.setOrigin(0, 0);
      frameSprite.setDepth(12);
      this.billboardFrameSprites.set(worldX, frameSprite);
    }
    frameSprite.setVisible(true);
    frameSprite.setScale(billboardWidth / 480, billboardWidth / 480);
    frameSprite.setPosition(billboardX - 20, billboardTop + 10);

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
    const numLights = this.qualityLevel === 'low' ? 2 : (this.qualityLevel === 'medium' ? 3 : 4);
    const lightSpacing = billboardWidth / (numLights + 1);
    const beamSteps = this.qualityLevel === 'low' ? 4 : (this.qualityLevel === 'medium' ? 6 : 8);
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
      for (let beam = 0; beam < beamSteps; beam++) {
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
    if (!isLowQuality) {
      const plankStep = isMediumQuality ? 45 : 30;
      for (let plankX = billboardX - 20; plankX < billboardX + billboardWidth + 20; plankX += plankStep) {
        this.platformGraphics.fillStyle(0x5a4331); // Plank highlight
        this.platformGraphics.fillRect(plankX, topWalkwayY, 28, 3);
        this.platformGraphics.fillStyle(0x3a2311); // Plank shadow/gap
        this.platformGraphics.fillRect(plankX + 28, topWalkwayY, 2, 12);
      }
    }
    // Platform edge highlight
    this.platformGraphics.fillStyle(0x6a5341);
    this.platformGraphics.fillRect(billboardX - 20, topWalkwayY, billboardWidth + 40, 2);

    // Railing on top walkway with pixel art shading
    if (!isLowQuality) {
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
    }

    // Organic snow on top walkway
    this.drawOrganicSnow(billboardX - 20, topWalkwayY, billboardWidth + 40, worldX);

    // BOTTOM WALKWAY - the original platform surface with pixel art planks
    this.platformGraphics.fillStyle(0x4a3321);
    this.platformGraphics.fillRect(px - 20, py, pw + 40, 15);
    if (!isLowQuality) {
      const plankStep = isMediumQuality ? 45 : 30;
      for (let plankX = px - 20; plankX < px + pw + 20; plankX += plankStep) {
        this.platformGraphics.fillStyle(0x5a4331);
        this.platformGraphics.fillRect(plankX, py, 28, 3);
        this.platformGraphics.fillStyle(0x3a2311);
        this.platformGraphics.fillRect(plankX + 28, py, 2, 15);
      }
    }
    this.platformGraphics.fillStyle(0x6a5341);
    this.platformGraphics.fillRect(px - 20, py, pw + 40, 2);

    // Organic snow on bottom platform
    this.drawOrganicSnow(px - 20, py, pw + 40, worldX + 1000);

    // Safety lights on billboard corners with pixel art glow
    if (!isLowQuality) {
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
  }

  private drawTrain(px: number, py: number, pw: number, height: number, textIndex: number, worldX: number = 0): void {
    const trainHeight = 100; // Much taller train cars
    const snowDepth = 4; // Snow thickness on roof (matches drawOrganicSnow visual)
    const trainTop = py + snowDepth; // Train body starts below the snow
    const isLowQuality = this.qualityLevel === 'low';
    const isMediumQuality = this.qualityLevel === 'medium';

    // Bridge structure underneath - drawn on trestleGraphics (depth 5, behind buildings at depth 10)
    // Main bridge beam with shading
    this.trestleGraphics.fillStyle(0x2a2a2a); // Dark base
    this.trestleGraphics.fillRect(px, trainTop + trainHeight, pw, 20);
    this.trestleGraphics.fillStyle(0x4a4a4a); // Top highlight
    this.trestleGraphics.fillRect(px, trainTop + trainHeight, pw, 4);
    this.trestleGraphics.fillStyle(0x1a1a1a); // Bottom shadow
    this.trestleGraphics.fillRect(px, trainTop + trainHeight + 16, pw, 4);

    // Diagonal trestle supports with pixel art shading
    const supportSpacing = isLowQuality ? 180 : (isMediumQuality ? 150 : 120);
    const rightEdge = px + pw;
    for (let sx = px; sx < rightEdge; sx += supportSpacing) {
      // Vertical pillars with shading
      // Left pillar (always draw if sx is in bounds)
      if (sx + 15 <= rightEdge) {
        this.trestleGraphics.fillStyle(0x3a3a3a);
        this.trestleGraphics.fillRect(sx, trainTop + trainHeight, 15, height);
        this.trestleGraphics.fillStyle(0x5a5a5a); // Left highlight
        this.trestleGraphics.fillRect(sx, trainTop + trainHeight, 3, height);
        this.trestleGraphics.fillStyle(0x2a2a2a); // Right shadow
        this.trestleGraphics.fillRect(sx + 12, trainTop + trainHeight, 3, height);
      }

      // Right pillar (only if it fits within bounds)
      if (sx + supportSpacing <= rightEdge) {
        this.trestleGraphics.fillStyle(0x3a3a3a);
        this.trestleGraphics.fillRect(sx + supportSpacing - 15, trainTop + trainHeight, 15, height);
        this.trestleGraphics.fillStyle(0x5a5a5a); // Left highlight
        this.trestleGraphics.fillRect(sx + supportSpacing - 15, trainTop + trainHeight, 3, height);
        this.trestleGraphics.fillStyle(0x2a2a2a); // Right shadow
        this.trestleGraphics.fillRect(sx + supportSpacing - 3, trainTop + trainHeight, 3, height);

        // Cross braces with shading (only between pillar pairs)
        if (!isLowQuality) {
          const braceHeight = 200;
          const braceStep = isMediumQuality ? braceHeight + 80 : braceHeight + 40;
          for (let by = trainTop + trainHeight + 20; by < trainTop + trainHeight + height - braceHeight; by += braceStep) {
            this.trestleGraphics.fillStyle(0x3a3a3a);
            this.trestleGraphics.fillRect(sx + 5, by, supportSpacing - 10, 8);
            this.trestleGraphics.fillStyle(0x4a4a4a); // Top edge highlight
            this.trestleGraphics.fillRect(sx + 5, by, supportSpacing - 10, 2);
            if (!isMediumQuality) {
              this.trestleGraphics.fillStyle(0x3a3a3a);
              this.trestleGraphics.fillRect(sx + 5, by + braceHeight / 2, supportSpacing - 10, 8);
              this.trestleGraphics.fillStyle(0x4a4a4a);
              this.trestleGraphics.fillRect(sx + 5, by + braceHeight / 2, supportSpacing - 10, 2);
            }
          }
        }

        // Rivets on pillars
        if (!isLowQuality) {
          this.trestleGraphics.fillStyle(0x666666);
          const rivetStep = isMediumQuality ? 90 : 60;
          for (let ry = trainTop + trainHeight + 30; ry < trainTop + trainHeight + height - 30; ry += rivetStep) {
            this.trestleGraphics.fillRect(sx + 5, ry, 4, 4);
            this.trestleGraphics.fillRect(sx + supportSpacing - 9, ry, 4, 4);
          }
        }
      }
    }

    // Rails on top of bridge with pixel art detail (behind buildings)
    this.trestleGraphics.fillStyle(0x444444);
    this.trestleGraphics.fillRect(px, trainTop + trainHeight - 10, pw, 10);
    // Rail tracks - metallic
    this.trestleGraphics.fillStyle(0x888888);
    this.trestleGraphics.fillRect(px, trainTop + trainHeight - 10, pw, 3);
    this.trestleGraphics.fillStyle(0x666666);
    this.trestleGraphics.fillRect(px, trainTop + trainHeight - 4, pw, 3);
    // Rail ties
    const tieSpacing = isLowQuality ? 60 : (isMediumQuality ? 45 : 30);
    for (let tx = px; tx < px + pw; tx += tieSpacing) {
      this.trestleGraphics.fillStyle(0x3a2820);
      this.trestleGraphics.fillRect(tx, trainTop + trainHeight - 8, 20, 6);
    }

    // Train cars - multiple cars along the length
    const carLength = 220;
    const carGap = 15;
    let carX = px + 20;
    let carIndex = 0;

    if (isLowQuality) {
      this.trestleGraphics.fillStyle(0xf8f8ff);
      this.trestleGraphics.fillRect(px + 20, py, pw - 40, 3);
    }

    while (carX + carLength < px + pw - 20) {
      const carKey = Math.floor(worldX + carIndex * 1000);
      let carSprite = this.trainSprites.get(carKey);
      if (!carSprite) {
        carSprite = this.add.image(0, 0, this.trainTextureKey);
        carSprite.setOrigin(0, 0);
        carSprite.setDepth(5); // Same depth as trestle, behind buildings
        this.trainSprites.set(carKey, carSprite);
      }
      carSprite.setPosition(carX, trainTop);
      carSprite.setVisible(true);

      // Organic snow on car roof - use stable worldX + carIndex for seed
      if (!isLowQuality) {
        this.drawOrganicSnow(carX + 5, py, carLength - 10, worldX + carIndex * 1000, this.trestleGraphics);
      }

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

    if (isLowQuality) {
      // Simplified banner
      this.platformGraphics.fillStyle(0x006600);
      this.platformGraphics.fillRect(bannerX - 2, bannerY - 2, bannerWidth + 4, bannerHeight + 4);
      this.platformGraphics.fillStyle(0xcc0000);
      this.platformGraphics.fillRect(bannerX, bannerY, bannerWidth, bannerHeight);
    } else {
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

      if (!isMediumQuality) {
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
      }
    }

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
