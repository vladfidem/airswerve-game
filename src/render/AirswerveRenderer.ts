import * as THREE from 'three/webgpu';
import {
  float,
  fract,
  length,
  mix,
  pass,
  positionLocal,
  screenUV,
  sin,
  smoothstep,
  uniform,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import {
  ARENA_CONFIG,
  type AccentColor,
  type GameSnapshot,
  type GravityWaveState,
  type GravityWellState,
  type PlayerId,
  type Vec2,
} from '../game/types';
import { sampleGravityField } from '../game/physics/GravityField';
import { getThemeById, type ArenaTheme } from '../game/themes';
import { resolveCourtOrientation, type CourtOrientation } from '../input/orientationMath';
import type { BurstRequest, JuiceState } from './JuiceState';
import type { ScreenProjector } from './ComicCalloutLayer';

const MAX_PARTICLES = 3600;
const GRID_SEG_X = 68;
const GRID_SEG_Y = 42;
const WAVE_ARC_SEGMENTS = 36;
const MAX_TRAJ_POINTS = 24;
const MAX_BALL_TRAIL_POINTS = 14;

interface Particle {
  active: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  life: number;
  size: number;
  r: number;
  g: number;
  b: number;
}

interface WaveRingVisual {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
}

interface WellVortexVisual {
  group: THREE.Group;
  outerMat: THREE.MeshBasicMaterial;
  innerRing: THREE.Mesh;
  innerMat: THREE.MeshBasicMaterial;
  coreMat: THREE.MeshBasicMaterial;
}

export class AirswerveRenderer implements ScreenProjector {
  private readonly container: HTMLElement;
  private readonly renderer: THREE.WebGPURenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private postProcessing: THREE.PostProcessing | null = null;
  private usePostProcessing = false;

  // Active dynamic theme palette
  private activeTheme: ArenaTheme = getThemeById('spider-acid');

  // TSL uniforms for Spider-Verse post-FX & halftone deformable court floor
  private readonly uAberration = uniform(0.0018);
  private readonly uTime = uniform(0);
  private readonly uBaseLeft = uniform(new THREE.Color(0x070a14));
  private readonly uBaseRight = uniform(new THREE.Color(0x110612));
  private readonly uDotLeft = uniform(new THREE.Color(0x102032));
  private readonly uDotRight = uniform(new THREE.Color(0x281028));
  private readonly uGridLeft = uniform(new THREE.Color(0x14455d));
  private readonly uGridRight = uniform(new THREE.Color(0x5b1745));
  private readonly uP1 = uniform(new THREE.Color(0x00f0ff));
  private readonly uP2 = uniform(new THREE.Color(0xff1e8e));
  private readonly uAccent = uniform(new THREE.Color(0xc8ff00));
  private readonly uCrater = uniform(new THREE.Color(0x8b3dff));

  // Deformable 68×42 Gravity Court floor
  private floorMesh!: THREE.Mesh;
  private floorGeo!: THREE.PlaneGeometry;
  private floorBasePos!: Float32Array;
  private floorColors!: Float32Array;

  // Court perimeter, Center Net & Goal Baselines
  private leftGoalMat!: THREE.MeshBasicMaterial;
  private rightGoalMat!: THREE.MeshBasicMaterial;
  private leftGateMat!: THREE.MeshBasicMaterial;
  private rightGateMat!: THREE.MeshBasicMaterial;
  private centerNetMat!: THREE.MeshBasicMaterial;
  private leftHalfLineMat!: THREE.MeshBasicMaterial;
  private rightHalfLineMat!: THREE.MeshBasicMaterial;
  private wallMat!: THREE.MeshBasicMaterial;
  private rimLightLeft!: THREE.DirectionalLight;
  private rimLightRight!: THREE.DirectionalLight;

  // Players + Strike Rings + Wave Cooldown Arc Rings
  private playerGroups: [THREE.Group, THREE.Group];
  private playerSphereMats: [THREE.MeshStandardMaterial, THREE.MeshStandardMaterial];
  private playerInkRings: [THREE.Mesh, THREE.Mesh];
  private playerDashAuras: [THREE.Mesh, THREE.Mesh];
  private playerLights: [THREE.PointLight, THREE.PointLight];
  private playerFloorHUDs: [THREE.Group, THREE.Group];
  private playerStrikeRings: [THREE.Mesh, THREE.Mesh];
  private playerStrikeHalos: [THREE.Mesh, THREE.Mesh];
  private playerWaveArcs: [THREE.Mesh, THREE.Mesh];

  // Glowing Tennis Plasma Ball + Overdrive Aura + Motion Trail
  private ballGroup!: THREE.Group;
  private ballCore!: THREE.Mesh;
  private ballCoreMat!: THREE.MeshStandardMaterial;
  private ballGyroRing!: THREE.Mesh;
  private ballOverdriveAura!: THREE.Group;
  private ballLight!: THREE.PointLight;
  private ballTrailMesh!: THREE.Mesh;
  private ballTrailGeo!: THREE.BufferGeometry;
  private ballTrailHistory: { x: number; y: number }[] = [];

  // Curved Holographic Trajectory Ribbon
  private trajRibbonMesh!: THREE.Mesh;
  private trajRibbonGeo!: THREE.BufferGeometry;
  private trajCenterLine!: THREE.Line;
  private trajCenterGeo!: THREE.BufferGeometry;
  private trajCenterMat!: THREE.LineBasicMaterial;

  // 3D Serve Direction Arrow & Charge Ring
  private serveGroup!: THREE.Group;
  private servePulseChevron!: THREE.Mesh;
  private serveChargeRing!: THREE.Mesh;
  private serveShaftMat!: THREE.MeshBasicMaterial;
  private serveHeadMat!: THREE.MeshBasicMaterial;

  // Pooled Gravity Wave & Well visual rings (slim, low-glare so ball & strike ring dominate)
  private waveVisuals = new Map<number, WaveRingVisual>();
  private wellVisuals = new Map<number, WellVortexVisual>();
  private readonly sharedWaveRingGeo = new THREE.RingGeometry(0.96, 1.0, 56);

  // Cross-orientation camera & raycasting for mouse/touch court input
  private localSide: PlayerId = 0;
  private orientation: CourtOrientation = 'horizontal';
  private baseCameraDist = 26.0;
  private readonly raycaster = new THREE.Raycaster();
  private readonly courtPlane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
  private readonly pointerNdc = new THREE.Vector2();
  private readonly rayHit = new THREE.Vector3();

  // 3,600 GPU Instanced Particles
  private particleMesh!: THREE.InstancedMesh;
  private particles: Particle[] = [];
  private particleCursor = 0;
  private readonly dummyObj = new THREE.Object3D();
  private readonly tempColor = new THREE.Color();
  private readonly tempVec3 = new THREE.Vector3();

  private backendLabel: 'webgpu' | 'webgl2' = 'webgpu';
  private width = 1280;
  private height = 720;
  private disposed = false;

  private constructor(container: HTMLElement, renderer: THREE.WebGPURenderer) {
    this.container = container;
    this.renderer = renderer;
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(this.activeTheme.hex.velvet);

    this.width = Math.max(1, container.clientWidth);
    this.height = Math.max(1, container.clientHeight);

    this.camera = new THREE.PerspectiveCamera(44, this.width / this.height, 0.5, 120);
    this.camera.position.set(0, -5.8, 26.2);
    this.camera.lookAt(0, 0, 0);

    this.playerGroups = [new THREE.Group(), new THREE.Group()];
    this.playerSphereMats = [
      new THREE.MeshStandardMaterial({ color: this.activeTheme.hex.p1 }),
      new THREE.MeshStandardMaterial({ color: this.activeTheme.hex.p2 }),
    ];
    this.playerInkRings = [new THREE.Mesh(), new THREE.Mesh()];
    this.playerDashAuras = [new THREE.Mesh(), new THREE.Mesh()];
    this.playerLights = [
      new THREE.PointLight(this.activeTheme.hex.p1, 22, 18, 1.4),
      new THREE.PointLight(this.activeTheme.hex.p2, 22, 18, 1.4),
    ];
    this.playerFloorHUDs = [new THREE.Group(), new THREE.Group()];
    this.playerStrikeRings = [new THREE.Mesh(), new THREE.Mesh()];
    this.playerStrikeHalos = [new THREE.Mesh(), new THREE.Mesh()];
    this.playerWaveArcs = [new THREE.Mesh(), new THREE.Mesh()];

    this.buildLighting();
    this.buildDeformableCourtFloor();
    this.buildCourtPerimeter();
    this.buildPlayers();
    this.buildTrajectoryRibbon();
    this.buildServeArrow();
    this.buildBall();
    this.buildParticleSystem();
    this.setupPostProcessing();
  }

  static async create(container: HTMLElement): Promise<AirswerveRenderer> {
    const createWithOptions = async (forceWebGL: boolean): Promise<THREE.WebGPURenderer> => {
      const r = new THREE.WebGPURenderer({
        antialias: true,
        powerPreference: 'high-performance',
        forceWebGL,
      });
      r.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      r.setSize(Math.max(1, container.clientWidth), Math.max(1, container.clientHeight));
      await r.init();
      return r;
    };

    let renderer: THREE.WebGPURenderer;
    try {
      renderer = await createWithOptions(false);
    } catch {
      renderer = await createWithOptions(true);
    }

    const instance = new AirswerveRenderer(container, renderer);
    const backend = (renderer as unknown as { backend?: { isWebGPUBackend?: boolean } }).backend;
    instance.backendLabel = backend?.isWebGPUBackend ? 'webgpu' : 'webgl2';

    renderer.onDeviceLost = () => {
      instance.usePostProcessing = false;
    };

    renderer.domElement.className = 'arena-canvas';
    container.appendChild(renderer.domElement);
    return instance;
  }

  getBackendLabel(): 'webgpu' | 'webgl2' {
    return this.backendLabel;
  }

  private accentToHex(accent: AccentColor): number {
    if (accent === 'cyan') return this.activeTheme.hex.p1;
    if (accent === 'fuchsia') return this.activeTheme.hex.p2;
    if (accent === 'lime') return this.activeTheme.hex.accent;
    return this.activeTheme.hex.cream;
  }

  setTheme(theme: ArenaTheme): void {
    this.activeTheme = theme;
    const h = theme.hex;

    this.scene.background = new THREE.Color(h.velvet);
    this.uBaseLeft.value.setHex(h.floorLeftBg);
    this.uBaseRight.value.setHex(h.floorRightBg);
    this.uDotLeft.value.setHex(h.floorLeftDot);
    this.uDotRight.value.setHex(h.floorRightDot);
    this.uGridLeft.value.setHex(h.floorLeftGrid);
    this.uGridRight.value.setHex(h.floorRightGrid);
    this.uP1.value.setHex(h.p1);
    this.uP2.value.setHex(h.p2);
    this.uAccent.value.setHex(h.accent);
    this.uCrater.value.setHex(h.crater);

    this.rimLightLeft.color.setHex(h.p1);
    this.rimLightRight.color.setHex(h.p2);
    this.wallMat.color.setHex(h.cream);
    this.leftGoalMat.color.setHex(h.p1);
    this.rightGoalMat.color.setHex(h.p2);
    this.leftGateMat.color.setHex(h.p1);
    this.rightGateMat.color.setHex(h.p2);
    this.leftHalfLineMat.color.setHex(h.p1);
    this.rightHalfLineMat.color.setHex(h.p2);
    this.centerNetMat.color.setHex(h.cream);

    this.playerSphereMats[0].color.setHex(h.p1);
    this.playerSphereMats[1].color.setHex(h.p2);
    this.playerLights[0].color.setHex(h.p1);
    this.playerLights[1].color.setHex(h.p2);
    (this.playerDashAuras[0].material as THREE.MeshBasicMaterial).color.setHex(h.accent);
    (this.playerDashAuras[1].material as THREE.MeshBasicMaterial).color.setHex(h.accent);
    (this.playerStrikeHalos[0].material as THREE.MeshBasicMaterial).color.setHex(h.accent);
    (this.playerStrikeHalos[1].material as THREE.MeshBasicMaterial).color.setHex(h.accent);

    this.serveShaftMat.color.setHex(h.accent);
    this.serveHeadMat.color.setHex(h.cream);
    (this.servePulseChevron.material as THREE.MeshBasicMaterial).color.setHex(h.accent);
    (this.serveChargeRing.material as THREE.MeshBasicMaterial).color.setHex(h.accent);
    this.trajCenterMat.color.setHex(h.cream);

    this.ballCoreMat.color.setHex(h.cream);
    this.ballCoreMat.emissive.setHex(h.accent);
    this.ballLight.color.setHex(h.accent);
    (this.ballOverdriveAura.children[0] as THREE.Mesh).material &&
      ((this.ballOverdriveAura.children[0] as THREE.Mesh).material as THREE.MeshBasicMaterial).color.setHex(h.accent);

    // Refresh base vertex colors for wireframe floor
    const posAttr = this.floorGeo.attributes.position as THREE.BufferAttribute;
    const colAttr = this.floorGeo.attributes.color as THREE.BufferAttribute;
    for (let i = 0; i < posAttr.count; i++) {
      this.setBaseFloorVertexColor(i * 3, this.floorBasePos[i * 3]);
    }
    colAttr.needsUpdate = true;
  }

  private buildLighting(): void {
    const ambient = new THREE.AmbientLight(0x3a2d62, 1.45);
    this.scene.add(ambient);

    const key = new THREE.DirectionalLight(this.activeTheme.hex.cream, 1.2);
    key.position.set(6, -10, 22);
    this.scene.add(key);

    this.rimLightLeft = new THREE.DirectionalLight(this.activeTheme.hex.p1, 0.7);
    this.rimLightLeft.position.set(-16, 10, 10);
    this.scene.add(this.rimLightLeft);

    this.rimLightRight = new THREE.DirectionalLight(this.activeTheme.hex.p2, 0.7);
    this.rimLightRight.position.set(16, 10, 10);
    this.scene.add(this.rimLightRight);
  }

  private buildDeformableCourtFloor(): void {
    const w = ARENA_CONFIG.halfWidth * 2 + 4;
    const h = ARENA_CONFIG.halfHeight * 2 + 4;
    this.floorGeo = new THREE.PlaneGeometry(w, h, GRID_SEG_X, GRID_SEG_Y);

    const posAttr = this.floorGeo.attributes.position as THREE.BufferAttribute;
    this.floorBasePos = new Float32Array(posAttr.array);

    const vertCount = posAttr.count;
    this.floorColors = new Float32Array(vertCount * 3);
    for (let i = 0; i < vertCount; i++) {
      const bx = this.floorBasePos[i * 3];
      this.setBaseFloorVertexColor(i * 3, bx);
    }
    this.floorGeo.setAttribute('color', new THREE.BufferAttribute(this.floorColors, 3));

    // TSL halftone + split-court neon grid node material that glows along Z crests & craters
    const floorMat = new THREE.MeshBasicNodeMaterial();
    const p = positionLocal.xy;
    const sideMix = smoothstep(float(-0.55), float(0.55), p.x);

    const gridCell = fract(p.mul(0.5));
    const gx = smoothstep(float(0.045), float(0.0), gridCell.x).add(
      smoothstep(float(0.955), float(1.0), gridCell.x),
    );
    const gy = smoothstep(float(0.045), float(0.0), gridCell.y).add(
      smoothstep(float(0.955), float(1.0), gridCell.y),
    );
    const gridLine = gx.add(gy).clamp(0, 1);

    // Subtle Spider-Verse Ben-Day halftone dot field across the velvet court
    const dotCell = fract(p.mul(1.8)).sub(vec2(0.5, 0.5));
    const dotMask = smoothstep(float(0.24), float(0.14), length(dotCell));

    const crestMask = smoothstep(float(0.04), float(0.95), positionLocal.z);
    const craterMask = smoothstep(float(0.04), float(0.95), positionLocal.z.mul(float(-1.0)));

    const baseBg = mix(this.uBaseLeft, this.uBaseRight, sideMix);
    const dotTone = mix(this.uDotLeft, this.uDotRight, sideMix);
    const gridTone = mix(this.uGridLeft, this.uGridRight, sideMix);
    const shimmer = sin(this.uTime.mul(2.8).add(p.x.mul(0.22))).mul(0.2).add(0.2);
    const crestTone = mix(this.uP1, this.uP2, sideMix).mix(this.uAccent, shimmer);
    const craterTone = mix(this.uCrater, this.uAccent, craterMask.mul(0.8));

    const col0 = mix(baseBg, dotTone, dotMask.mul(0.5));
    const col1 = mix(col0, gridTone, gridLine.mul(0.75));
    const col2 = mix(
      col1,
      crestTone,
      crestMask.mul(0.42).add(gridLine.mul(crestMask).mul(0.25)).clamp(0, 1),
    );
    const finalCol = mix(
      col2,
      craterTone,
      craterMask.mul(0.48).add(gridLine.mul(craterMask).mul(0.25)).clamp(0, 1),
    );

    floorMat.colorNode = finalCol;

    this.floorMesh = new THREE.Mesh(this.floorGeo, floorMat);
    this.floorMesh.position.z = -0.75;
    this.scene.add(this.floorMesh);

    // Crisp wireframe overlay that physically bends with the GravityField (kept subtle for legibility)
    const wireMat = new THREE.MeshBasicMaterial({
      vertexColors: true,
      wireframe: true,
      transparent: true,
      opacity: 0.24,
    });
    const wireMesh = new THREE.Mesh(this.floorGeo, wireMat);
    wireMesh.position.z = -0.72;
    this.scene.add(wireMesh);
  }

  private setBaseFloorVertexColor(ix: number, bx: number): void {
    const colHex = bx < 0 ? this.activeTheme.hex.floorLeftGrid : this.activeTheme.hex.floorRightGrid;
    this.tempColor.setHex(colHex);
    this.floorColors[ix] = this.tempColor.r;
    this.floorColors[ix + 1] = this.tempColor.g;
    this.floorColors[ix + 2] = this.tempColor.b;
  }

  private buildCourtPerimeter(): void {
    const hw = ARENA_CONFIG.halfWidth;
    const hh = ARENA_CONFIG.halfHeight;
    const barThick = 0.26;

    // 1. High-restitution Top & Bottom Cream Walls
    this.wallMat = new THREE.MeshBasicMaterial({ color: this.activeTheme.hex.cream });
    const topBar = new THREE.Mesh(new THREE.BoxGeometry(hw * 2 + 0.55, barThick, 0.56), this.wallMat);
    topBar.position.set(0, hh + barThick * 0.5, 0);
    this.scene.add(topBar);

    const botBar = new THREE.Mesh(new THREE.BoxGeometry(hw * 2 + 0.55, barThick, 0.56), this.wallMat);
    botBar.position.set(0, -hh - barThick * 0.5, 0);
    this.scene.add(botBar);

    // 2. Pulsing Goal Baselines (x = ±16) + Inner Light Gates
    this.leftGoalMat = new THREE.MeshBasicMaterial({ color: this.activeTheme.hex.p1 });
    const leftBar = new THREE.Mesh(
      new THREE.BoxGeometry(barThick * 1.45, hh * 2 + 0.55, 0.68),
      this.leftGoalMat,
    );
    leftBar.position.set(-hw - barThick * 0.5, 0, 0);
    this.scene.add(leftBar);

    this.leftGateMat = new THREE.MeshBasicMaterial({
      color: this.activeTheme.hex.p1,
      transparent: true,
      opacity: 0.14,
      side: THREE.DoubleSide,
    });
    const leftGate = new THREE.Mesh(new THREE.PlaneGeometry(1.15, hh * 2), this.leftGateMat);
    leftGate.position.set(-hw + 0.55, 0, -0.64);
    this.scene.add(leftGate);

    this.rightGoalMat = new THREE.MeshBasicMaterial({ color: this.activeTheme.hex.p2 });
    const rightBar = new THREE.Mesh(
      new THREE.BoxGeometry(barThick * 1.45, hh * 2 + 0.55, 0.68),
      this.rightGoalMat,
    );
    rightBar.position.set(hw + barThick * 0.5, 0, 0);
    this.scene.add(rightBar);

    this.rightGateMat = new THREE.MeshBasicMaterial({
      color: this.activeTheme.hex.p2,
      transparent: true,
      opacity: 0.14,
      side: THREE.DoubleSide,
    });
    const rightGate = new THREE.Mesh(new THREE.PlaneGeometry(1.15, hh * 2), this.rightGateMat);
    rightGate.position.set(hw - 0.55, 0, -0.64);
    this.scene.add(rightGate);

    // 3. Crisp Center Net Laser Wall at x = 0
    this.centerNetMat = new THREE.MeshBasicMaterial({
      color: this.activeTheme.hex.cream,
      transparent: true,
      opacity: 0.18,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const netWall = new THREE.Mesh(new THREE.PlaneGeometry(1.35, hh * 2), this.centerNetMat);
    netWall.rotation.y = Math.PI * 0.5;
    netWall.position.set(0, 0, 0.04);
    this.scene.add(netWall);

    const netTopLaser = new THREE.Mesh(
      new THREE.BoxGeometry(0.11, hh * 2 + 0.2, 0.11),
      this.wallMat,
    );
    netTopLaser.position.set(0, 0, 0.72);
    this.scene.add(netTopLaser);

    const netFloorLine = new THREE.Mesh(
      new THREE.PlaneGeometry(0.16, hh * 2),
      new THREE.MeshBasicMaterial({
        color: this.activeTheme.hex.cream,
        transparent: true,
        opacity: 0.65,
      }),
    );
    netFloorLine.position.set(0, 0, -0.66);
    this.scene.add(netFloorLine);

    const postGeo = new THREE.CylinderGeometry(0.24, 0.28, 1.55, 12);
    for (const signY of [-1, 1]) {
      const post = new THREE.Mesh(postGeo, this.wallMat);
      post.rotation.x = Math.PI * 0.5;
      post.position.set(0, signY * (hh + barThick * 0.5), 0.15);
      this.scene.add(post);
    }

    // 4. Tinted P1 Left Half / P2 Right Half Court Markings
    this.leftHalfLineMat = this.addHalfCourtLines(-1, this.activeTheme.hex.p1, hw, hh);
    this.rightHalfLineMat = this.addHalfCourtLines(1, this.activeTheme.hex.p2, hw, hh);

    // Subtle Center Serve Circle
    const centerCircle = new THREE.Mesh(
      new THREE.RingGeometry(2.22, 2.34, 48),
      new THREE.MeshBasicMaterial({
        color: this.activeTheme.hex.cream,
        transparent: true,
        opacity: 0.34,
        side: THREE.DoubleSide,
      }),
    );
    centerCircle.position.set(0, 0, -0.65);
    this.scene.add(centerCircle);
  }

  private addHalfCourtLines(
    sideSign: -1 | 1,
    hex: number,
    hw: number,
    hh: number,
  ): THREE.MeshBasicMaterial {
    const lineMat = new THREE.MeshBasicMaterial({
      color: hex,
      transparent: true,
      opacity: 0.42,
      side: THREE.DoubleSide,
    });
    const z = -0.65;

    // Service vertical line at x = ±8
    const serviceLine = new THREE.Mesh(new THREE.PlaneGeometry(0.1, hh * 2 - 0.8), lineMat);
    serviceLine.position.set(sideSign * (hw * 0.5), 0, z);
    this.scene.add(serviceLine);

    // Inner horizontal sideline accents on each half
    const halfLen = hw - 0.6;
    for (const ySign of [-1, 1]) {
      const sideLine = new THREE.Mesh(new THREE.PlaneGeometry(halfLen, 0.1), lineMat);
      sideLine.position.set(sideSign * (hw * 0.5 + 0.1), ySign * (hh - 0.55), z);
      this.scene.add(sideLine);
    }

    // Center service horizontal hash line
    const midHash = new THREE.Mesh(new THREE.PlaneGeometry(hw * 0.5 - 0.4, 0.08), lineMat);
    midHash.position.set(sideSign * (hw * 0.25 + 0.1), 0, z);
    this.scene.add(midHash);
    return lineMat;
  }

  private buildPlayers(): void {
    const colors = [this.activeTheme.hex.p1, this.activeTheme.hex.p2] as const;

    for (let i = 0; i < 2; i++) {
      const accentHex = colors[i];

      // 1. Player avatar sphere + ink outline + dive-dash aura
      const group = new THREE.Group();
      const sphereGeo = new THREE.SphereGeometry(ARENA_CONFIG.playerRadius, 28, 28);
      const sphereMat = new THREE.MeshStandardMaterial({
        color: accentHex,
        emissive: accentHex,
        emissiveIntensity: 1.4,
        roughness: 0.18,
        metalness: 0.25,
      });
      const sphere = new THREE.Mesh(sphereGeo, sphereMat);
      group.add(sphere);

      const inkRingGeo = new THREE.TorusGeometry(ARENA_CONFIG.playerRadius * 1.26, 0.085, 10, 32);
      const inkRingMat = new THREE.MeshBasicMaterial({ color: this.activeTheme.hex.cream });
      const inkRing = new THREE.Mesh(inkRingGeo, inkRingMat);
      group.add(inkRing);

      const dashAuraGeo = new THREE.TorusGeometry(ARENA_CONFIG.playerRadius * 1.65, 0.11, 8, 6);
      const dashAuraMat = new THREE.MeshBasicMaterial({
        color: this.activeTheme.hex.accent,
        transparent: true,
        opacity: 0,
      });
      const dashAura = new THREE.Mesh(dashAuraGeo, dashAuraMat);
      group.add(dashAura);

      const light = this.playerLights[i];
      light.position.set(0, 0, 2.2);
      group.add(light);

      // 2. Floor-mounted Strike Ring + Wave Cooldown Arc Ring (exact physics world scale)
      const floorHud = new THREE.Group();

      // Unit-radius strike ring scaled dynamically to player.strikeRadius
      const strikeRingGeo = new THREE.RingGeometry(0.955, 1.0, 56);
      const strikeRingMat = new THREE.MeshBasicMaterial({
        color: accentHex,
        transparent: true,
        opacity: 0.34,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const strikeRing = new THREE.Mesh(strikeRingGeo, strikeRingMat);
      floorHud.add(strikeRing);

      const strikeHaloGeo = new THREE.RingGeometry(1.0, 1.11, 56);
      const strikeHaloMat = new THREE.MeshBasicMaterial({
        color: this.activeTheme.hex.accent,
        transparent: true,
        opacity: 0,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const strikeHalo = new THREE.Mesh(strikeHaloGeo, strikeHaloMat);
      floorHud.add(strikeHalo);

      // Wave cooldown track ring beneath player
      const arcInner = ARENA_CONFIG.playerRadius * 1.38;
      const arcOuter = ARENA_CONFIG.playerRadius * 1.62;
      const trackRing = new THREE.Mesh(
        new THREE.RingGeometry(arcInner, arcOuter, WAVE_ARC_SEGMENTS),
        new THREE.MeshBasicMaterial({
          color: 0x1e1834,
          transparent: true,
          opacity: 0.55,
          side: THREE.DoubleSide,
          depthWrite: false,
        }),
      );
      trackRing.position.z = 0.02;
      floorHud.add(trackRing);

      // Wave cooldown fill arc (uses setDrawRange for O(1) zero-alloc updates)
      const waveArcGeo = new THREE.RingGeometry(arcInner, arcOuter + 0.03, WAVE_ARC_SEGMENTS);
      const waveArcMat = new THREE.MeshBasicMaterial({
        color: this.activeTheme.hex.accent,
        transparent: true,
        opacity: 0.92,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const waveArc = new THREE.Mesh(waveArcGeo, waveArcMat);
      waveArc.rotation.z = Math.PI * 0.5;
      waveArc.position.z = 0.04;
      floorHud.add(waveArc);

      this.playerGroups[i] = group;
      this.playerSphereMats[i] = sphereMat;
      this.playerInkRings[i] = inkRing;
      this.playerDashAuras[i] = dashAura;
      this.playerFloorHUDs[i] = floorHud;
      this.playerStrikeRings[i] = strikeRing;
      this.playerStrikeHalos[i] = strikeHalo;
      this.playerWaveArcs[i] = waveArc;

      this.scene.add(group, floorHud);
    }
  }

  private buildTrajectoryRibbon(): void {
    // Dynamic triangle-strip ribbon (2 vertices per point)
    this.trajRibbonGeo = new THREE.BufferGeometry();
    const positions = new Float32Array(MAX_TRAJ_POINTS * 2 * 3);
    const colors = new Float32Array(MAX_TRAJ_POINTS * 2 * 3);
    const indices: number[] = [];
    for (let i = 0; i < MAX_TRAJ_POINTS - 1; i++) {
      const a = i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      indices.push(a, b, c, b, d, c);
    }
    this.trajRibbonGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    this.trajRibbonGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    this.trajRibbonGeo.setIndex(indices);
    this.trajRibbonGeo.setDrawRange(0, 0);

    const ribbonMat = new THREE.MeshBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.52,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.trajRibbonMesh = new THREE.Mesh(this.trajRibbonGeo, ribbonMat);
    this.trajRibbonMesh.frustumCulled = false;
    this.trajRibbonMesh.visible = false;
    this.scene.add(this.trajRibbonMesh);

    // Crisp bright holographic centerline
    this.trajCenterGeo = new THREE.BufferGeometry();
    this.trajCenterGeo.setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array(MAX_TRAJ_POINTS * 3), 3),
    );
    this.trajCenterGeo.setDrawRange(0, 0);
    this.trajCenterMat = new THREE.LineBasicMaterial({
      color: this.activeTheme.hex.cream,
      transparent: true,
      opacity: 0.9,
    });
    this.trajCenterLine = new THREE.Line(this.trajCenterGeo, this.trajCenterMat);
    this.trajCenterLine.frustumCulled = false;
    this.trajCenterLine.visible = false;
    this.scene.add(this.trajCenterLine);
  }

  private buildServeArrow(): void {
    this.serveGroup = new THREE.Group();

    this.serveShaftMat = new THREE.MeshBasicMaterial({
      color: this.activeTheme.hex.accent,
      transparent: true,
      opacity: 0.92,
    });
    const shaft = new THREE.Mesh(new THREE.BoxGeometry(2.5, 0.24, 0.16), this.serveShaftMat);
    shaft.position.set(1.75, 0, 0);
    this.serveGroup.add(shaft);

    this.serveHeadMat = new THREE.MeshBasicMaterial({ color: this.activeTheme.hex.cream });
    const head = new THREE.Mesh(new THREE.ConeGeometry(0.62, 1.15, 4), this.serveHeadMat);
    head.rotation.z = -Math.PI * 0.5;
    head.position.set(3.45, 0, 0);
    this.serveGroup.add(head);

    // Sliding Acid Lime outer chevron pulse
    const pulseGeo = new THREE.ConeGeometry(0.74, 0.85, 4);
    const pulseMat = new THREE.MeshBasicMaterial({
      color: this.activeTheme.hex.accent,
      transparent: true,
      opacity: 0.65,
      wireframe: true,
    });
    this.servePulseChevron = new THREE.Mesh(pulseGeo, pulseMat);
    this.servePulseChevron.rotation.z = -Math.PI * 0.5;
    this.serveGroup.add(this.servePulseChevron);

    // Center court shrinking charge ring
    const chargeRingGeo = new THREE.RingGeometry(0.92, 1.06, 40);
    const chargeRingMat = new THREE.MeshBasicMaterial({
      color: this.activeTheme.hex.accent,
      transparent: true,
      opacity: 0.78,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.serveChargeRing = new THREE.Mesh(chargeRingGeo, chargeRingMat);
    this.serveChargeRing.position.z = -0.3;
    this.serveGroup.add(this.serveChargeRing);

    this.serveGroup.position.set(0, 0, 0.42);
    this.serveGroup.visible = false;
    this.scene.add(this.serveGroup);
  }

  private buildBall(): void {
    this.ballGroup = new THREE.Group();

    const coreGeo = new THREE.IcosahedronGeometry(ARENA_CONFIG.ballRadius, 3);
    this.ballCoreMat = new THREE.MeshStandardMaterial({
      color: this.activeTheme.hex.cream,
      emissive: this.activeTheme.hex.accent,
      emissiveIntensity: 1.85,
      roughness: 0.1,
      metalness: 0.25,
    });
    this.ballCore = new THREE.Mesh(coreGeo, this.ballCoreMat);
    this.ballGroup.add(this.ballCore);

    const gyroGeo = new THREE.TorusGeometry(ARENA_CONFIG.ballRadius * 1.48, 0.075, 8, 24);
    const gyroMat = new THREE.MeshBasicMaterial({ color: this.activeTheme.hex.cream });
    this.ballGyroRing = new THREE.Mesh(gyroGeo, gyroMat);
    this.ballGroup.add(this.ballGyroRing);

    // Overdrive spiked hexagonal aura
    this.ballOverdriveAura = new THREE.Group();
    const auraOuter = new THREE.Mesh(
      new THREE.TorusGeometry(ARENA_CONFIG.ballRadius * 2.05, 0.1, 8, 6),
      new THREE.MeshBasicMaterial({
        color: this.activeTheme.hex.accent,
        transparent: true,
        opacity: 0.9,
      }),
    );
    const auraInner = new THREE.Mesh(
      new THREE.TorusGeometry(ARENA_CONFIG.ballRadius * 1.72, 0.06, 8, 6),
      new THREE.MeshBasicMaterial({
        color: this.activeTheme.hex.cream,
        transparent: true,
        opacity: 0.8,
      }),
    );
    auraInner.rotation.z = Math.PI / 6;
    this.ballOverdriveAura.add(auraOuter, auraInner);
    this.ballOverdriveAura.visible = false;
    this.ballGroup.add(this.ballOverdriveAura);

    this.ballLight = new THREE.PointLight(this.activeTheme.hex.accent, 26, 20, 1.3);
    this.ballLight.position.set(0, 0, 2);
    this.ballGroup.add(this.ballLight);

    this.scene.add(this.ballGroup);

    // Tapered Plasma Comet Trail behind the ball
    this.ballTrailGeo = new THREE.BufferGeometry();
    const tPos = new Float32Array(MAX_BALL_TRAIL_POINTS * 2 * 3);
    const tCol = new Float32Array(MAX_BALL_TRAIL_POINTS * 2 * 3);
    const tIdx: number[] = [];
    for (let i = 0; i < MAX_BALL_TRAIL_POINTS - 1; i++) {
      const a = i * 2;
      tIdx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    this.ballTrailGeo.setAttribute('position', new THREE.BufferAttribute(tPos, 3));
    this.ballTrailGeo.setAttribute('color', new THREE.BufferAttribute(tCol, 3));
    this.ballTrailGeo.setIndex(tIdx);
    this.ballTrailGeo.setDrawRange(0, 0);

    this.ballTrailMesh = new THREE.Mesh(
      this.ballTrailGeo,
      new THREE.MeshBasicMaterial({
        vertexColors: true,
        transparent: true,
        opacity: 0.65,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    );
    this.ballTrailMesh.frustumCulled = false;
    this.ballTrailMesh.visible = false;
    this.scene.add(this.ballTrailMesh);
  }

  private buildParticleSystem(): void {
    const geo = new THREE.OctahedronGeometry(0.16, 0);
    const mat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    this.particleMesh = new THREE.InstancedMesh(geo, mat, MAX_PARTICLES);
    this.particleMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);

    for (let i = 0; i < MAX_PARTICLES; i++) {
      this.particles.push({
        active: false,
        x: 0,
        y: 0,
        z: -50,
        vx: 0,
        vy: 0,
        vz: 0,
        age: 0,
        life: 0.5,
        size: 0,
        r: 1,
        g: 1,
        b: 1,
      });
      this.dummyObj.position.set(0, 0, -50);
      this.dummyObj.scale.setScalar(0.001);
      this.dummyObj.updateMatrix();
      this.particleMesh.setMatrixAt(i, this.dummyObj.matrix);
      this.particleMesh.setColorAt(i, this.tempColor.setHex(this.activeTheme.hex.p1));
    }
    this.particleMesh.instanceMatrix.needsUpdate = true;
    if (this.particleMesh.instanceColor) {
      this.particleMesh.instanceColor.needsUpdate = true;
    }
    this.scene.add(this.particleMesh);
  }

  private setupPostProcessing(): void {
    try {
      const pp = new THREE.PostProcessing(this.renderer);
      const scenePass = pass(this.scene, this.camera);
      const baseTex = scenePass.getTextureNode();

      // Radial Chromatic Aberration (Spider-Verse RGB split along screen edges)
      const centered = screenUV.sub(vec2(0.5, 0.5));
      const distEdge = length(centered);
      const shift = centered.mul(this.uAberration).mul(distEdge.mul(2.4));

      const rSample = baseTex.sample(screenUV.add(shift)).r;
      const gSample = baseTex.sample(screenUV).g;
      const bSample = baseTex.sample(screenUV.sub(shift)).b;
      const rgbSplit = vec3(rSample, gSample, bSample);

      // Subtle Spider-Verse Ben-Day halftone vignette near screen corners
      const dotGrid = fract(screenUV.mul(vec2(140.0, 82.0))).sub(vec2(0.5, 0.5));
      const edgeMask = smoothstep(float(0.46), float(0.86), distEdge);
      const halftoneDots = smoothstep(float(0.36), float(0.18), length(dotGrid));
      const finalRgb = rgbSplit.mul(float(1.0).sub(edgeMask.mul(halftoneDots).mul(0.28)));

      pp.outputNode = vec4(finalRgb, float(1.0));
      this.postProcessing = pp;
      this.usePostProcessing = true;
    } catch {
      this.postProcessing = null;
      this.usePostProcessing = false;
    }
  }

  spawnBurst(req: BurstRequest): void {
    this.tempColor.setHex(this.accentToHex(req.color));

    for (let i = 0; i < req.count; i++) {
      const p = this.particles[this.particleCursor];
      this.particleCursor = (this.particleCursor + 1) % MAX_PARTICLES;

      const angle = Math.random() * Math.PI * 2;
      const spd = (0.35 + Math.random() * 0.85) * req.speed;
      p.active = true;
      p.x = req.x + (Math.random() - 0.5) * 0.4;
      p.y = req.y + (Math.random() - 0.5) * 0.4;
      p.z = 0.2 + Math.random() * 0.5;
      p.vx = Math.cos(angle) * spd;
      p.vy = Math.sin(angle) * spd;
      p.vz = 2.5 + Math.random() * 6.5;
      p.age = 0;
      p.life = 0.28 + Math.random() * 0.44;
      p.size = 0.65 + Math.random() * 1.15;
      p.r = this.tempColor.r;
      p.g = this.tempColor.g;
      p.b = this.tempColor.b;
    }
  }

  setLocalSide(side: PlayerId): void {
    if (this.localSide === side) return;
    this.localSide = side;
    this.resize();
  }

  getOrientation(): CourtOrientation {
    return this.orientation;
  }

  unprojectToCourt(clientX: number, clientY: number): Vec2 | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    this.pointerNdc.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(this.pointerNdc, this.camera);
    const hit = this.raycaster.ray.intersectPlane(this.courtPlane, this.rayHit);
    if (!hit) return null;
    return { x: hit.x, y: hit.y };
  }

  resize(): void {
    if (this.disposed) return;
    this.width = Math.max(1, this.container.clientWidth);
    this.height = Math.max(1, this.container.clientHeight);
    this.orientation = resolveCourtOrientation(this.width, this.height, this.localSide);
    const aspect = this.width / this.height;
    this.camera.aspect = aspect;

    // Exact perspective framing for 32×19 horizontal OR 19×32 vertical portrait court
    const vFovRad = (this.camera.fov * Math.PI) / 180;
    const tanHalfV = Math.tan(vFovRad * 0.5);
    const tanHalfH = tanHalfV * aspect;

    const courtSpanX = this.orientation === 'horizontal' ? ARENA_CONFIG.halfWidth * 2 + 2.6 : ARENA_CONFIG.halfHeight * 2 + 2.2;
    const courtSpanY = this.orientation === 'horizontal' ? ARENA_CONFIG.halfHeight * 2 + 3.6 : ARENA_CONFIG.halfWidth * 2 + 8.5;

    const distForV = (courtSpanY * 0.5) / Math.max(0.1, tanHalfV);
    const distForH = (courtSpanX * 0.5) / Math.max(0.1, tanHalfH);
    this.baseCameraDist = Math.max(25.5, distForV, distForH);

    this.applyCameraPose(0, 0, 0, 0);
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(this.width, this.height);
  }

  private applyCameraPose(trackX: number, trackY: number, shakeX: number, shakeY: number): void {
    if (this.orientation === 'vertical-p1') {
      // Cyan (-X) at bottom, Fuchsia (+X) at top
      this.camera.up.set(1, 0, 0);
      this.camera.position.set(
        -4.4 + trackX + shakeX,
        trackY + shakeY,
        this.baseCameraDist,
      );
      this.camera.lookAt(trackX * 0.25, trackY * 0.25, 0);
    } else if (this.orientation === 'vertical-p2') {
      // Fuchsia (+X) at bottom, Cyan (-X) at top
      this.camera.up.set(-1, 0, 0);
      this.camera.position.set(
        4.4 + trackX + shakeX,
        trackY + shakeY,
        this.baseCameraDist,
      );
      this.camera.lookAt(trackX * 0.25, trackY * 0.25, 0);
    } else {
      // Classic horizontal court: Cyan (-X) left, Fuchsia (+X) right
      this.camera.up.set(0, 1, 0);
      this.camera.position.set(
        trackX + shakeX,
        -5.4 + trackY + shakeY,
        this.baseCameraDist,
      );
      this.camera.lookAt(trackX * 0.35, trackY * 0.35, 0);
    }
  }

  project(worldX: number, worldY: number): { x: number; y: number; visible: boolean } {
    this.tempVec3.set(worldX, worldY, 0.8).project(this.camera);
    const x = (this.tempVec3.x * 0.5 + 0.5) * this.width;
    const y = (-this.tempVec3.y * 0.5 + 0.5) * this.height;
    return { x, y, visible: this.tempVec3.z < 1 };
  }

  render(snapshot: GameSnapshot, juice: JuiceState, dt: number): void {
    if (this.disposed) return;

    this.uTime.value = snapshot.time;
    this.uAberration.value = 0.0014 + juice.aberration * 0.013;

    // Gentle camera parallax tracking toward ball + directional impact shake
    const camTrackX = snapshot.ball.active ? snapshot.ball.x * 0.045 : 0;
    const camTrackY = snapshot.ball.active ? snapshot.ball.y * 0.04 : 0;
    this.applyCameraPose(camTrackX, camTrackY, juice.shakeOffsetX, juice.shakeOffsetY);

    // 1. Deform 68×42 Gravity Court grid directly from live GravityField waves & wells
    this.updateFloorDeformation(snapshot);
    this.syncWaveRings(snapshot.waves);
    this.syncWellVortices(snapshot.wells, snapshot.time);

    // 2. Players + Ground Strike Rings + Wave Cooldown Arc Rings
    this.updatePlayers(snapshot);

    // 3. Pulsing Goal Baselines & Center Net energy
    this.updateCourtGates(snapshot);

    // 4. Curved Holographic Trajectory Ribbon & Serve Direction Arrow
    this.updateTrajectoryRibbon(snapshot);
    this.updateServeArrow(snapshot);

    // 5. Glowing Tennis Plasma Ball + Overdrive Aura + Comet Trail
    this.updateBall(snapshot, dt);

    // 6. Drain queued bursts & simulate 3,600 GPU Instanced particles
    const bursts = juice.drainBursts();
    for (const b of bursts) {
      this.spawnBurst(b);
    }
    this.updateParticles(dt);

    // 7. Render frame via WebGPU PostProcessing (or direct fallback)
    if (this.usePostProcessing && this.postProcessing) {
      try {
        this.postProcessing.render();
      } catch {
        this.usePostProcessing = false;
        this.renderer.render(this.scene, this.camera);
      }
    } else {
      this.renderer.render(this.scene, this.camera);
    }
  }

  private updateFloorDeformation(snapshot: GameSnapshot): void {
    const posAttr = this.floorGeo.attributes.position as THREE.BufferAttribute;
    const colAttr = this.floorGeo.attributes.color as THREE.BufferAttribute;
    const arr = posAttr.array as Float32Array;
    const cols = colAttr.array as Float32Array;
    const waves = snapshot.waves;
    const wells = snapshot.wells;
    const hasField = waves.length > 0 || wells.length > 0;

    for (let i = 0; i < posAttr.count; i++) {
      const ix = i * 3;
      const bx = this.floorBasePos[ix];
      const by = this.floorBasePos[ix + 1];

      if (hasField) {
        const sample = sampleGravityField(bx, by, waves, wells);
        arr[ix + 2] = sample.heightZ * 0.78;

        if (sample.energy > 0.025) {
          const e = Math.min(0.85, sample.energy * 0.55);
          if (sample.heightZ >= -0.02) {
            // Subtle wave crest glow: Cyan left / Fuchsia right + soft Lime peak
            const left = bx < 0 ? 1 : 0;
            const r = left ? 0.08 + e * 0.42 : 0.3 + e * 0.52;
            const g = left ? 0.26 + e * 0.58 : 0.08 + e * 0.28;
            const b = left ? 0.36 + e * 0.48 : 0.24 + e * 0.44;
            cols[ix] = Math.min(1, r);
            cols[ix + 1] = Math.min(1, g);
            cols[ix + 2] = Math.min(1, b);
          } else {
            // Calm gravity well crater glow: deep Violet-Lime vortex
            cols[ix] = Math.min(1, 0.32 + e * 0.35);
            cols[ix + 1] = Math.min(1, 0.14 + e * 0.62);
            cols[ix + 2] = Math.min(1, 0.5 - Math.min(0.3, e * 0.2));
          }
        } else {
          this.setBaseFloorVertexColor(ix, bx);
        }
      } else {
        arr[ix + 2] *= 0.82;
        this.setBaseFloorVertexColor(ix, bx);
      }
    }

    posAttr.needsUpdate = true;
    colAttr.needsUpdate = true;
  }

  private syncWaveRings(waves: readonly GravityWaveState[]): void {
    const alive = new Set<number>();

    for (const w of waves) {
      alive.add(w.id);
      let vis = this.waveVisuals.get(w.id);
      if (!vis) {
        const mat = new THREE.MeshBasicMaterial({
          color: this.accentToHex(w.color),
          transparent: true,
          opacity: 0.36,
          side: THREE.DoubleSide,
          depthWrite: false,
        });
        const mesh = new THREE.Mesh(this.sharedWaveRingGeo, mat);
        vis = { mesh, mat };
        this.waveVisuals.set(w.id, vis);
        this.scene.add(mesh);
      }

      const life = Math.max(0, 1 - w.age / Math.max(0.001, w.duration));
      vis.mesh.position.set(w.x, w.y, -0.5);
      const r = Math.max(0.35, w.radius);
      vis.mesh.scale.set(r, r, 1);
      vis.mat.opacity = Math.min(0.38, life * 0.36 * Math.min(1.2, w.strength));
    }

    for (const [id, vis] of this.waveVisuals) {
      if (!alive.has(id)) {
        this.scene.remove(vis.mesh);
        vis.mat.dispose();
        this.waveVisuals.delete(id);
      }
    }
  }

  private syncWellVortices(wells: readonly GravityWellState[], time: number): void {
    const alive = new Set<number>();

    for (const well of wells) {
      alive.add(well.id);
      let vis = this.wellVisuals.get(well.id);
      if (!vis) {
        const group = new THREE.Group();
        const hex = this.accentToHex(well.color);

        const coreMat = new THREE.MeshBasicMaterial({
          color: 0x05020d,
          transparent: true,
          opacity: 0.45,
          side: THREE.DoubleSide,
          depthWrite: false,
        });
        const core = new THREE.Mesh(new THREE.CircleGeometry(well.radius * 0.34, 24), coreMat);

        const outerMat = new THREE.MeshBasicMaterial({
          color: hex,
          transparent: true,
          opacity: 0.42,
          side: THREE.DoubleSide,
          depthWrite: false,
        });
        const outerRing = new THREE.Mesh(
          new THREE.RingGeometry(well.radius * 0.42, well.radius * 0.48, 32),
          outerMat,
        );

        const innerMat = new THREE.MeshBasicMaterial({
          color: this.activeTheme.hex.accent,
          transparent: true,
          opacity: 0.38,
          side: THREE.DoubleSide,
          depthWrite: false,
        });
        const innerRing = new THREE.Mesh(
          new THREE.RingGeometry(well.radius * 0.2, well.radius * 0.25, 6),
          innerMat,
        );
        innerRing.position.z = 0.03;

        group.add(core, outerRing, innerRing);
        vis = { group, outerMat, innerRing, innerMat, coreMat };
        this.wellVisuals.set(well.id, vis);
        this.scene.add(group);
      }

      const life = Math.max(0, 1 - well.age / Math.max(0.001, well.duration));
      const fadeIn = Math.min(1, well.age / 0.08);
      const alpha = life * fadeIn;
      const pulse = 1 + Math.sin(time * 10 + well.id) * 0.04;

      vis.group.position.set(well.x, well.y, -0.58 - well.depth * 0.18 * alpha);
      vis.group.scale.setScalar(pulse * (0.78 + 0.22 * fadeIn));
      vis.innerRing.rotation.z = -time * 3.2 * (well.owner === 1 ? -1 : 1);
      vis.outerMat.opacity = 0.42 * alpha;
      vis.innerMat.opacity = 0.38 * alpha;
      vis.coreMat.opacity = 0.45 * alpha;
    }

    for (const [id, vis] of this.wellVisuals) {
      if (!alive.has(id)) {
        this.scene.remove(vis.group);
        vis.outerMat.dispose();
        vis.innerMat.dispose();
        vis.coreMat.dispose();
        this.wellVisuals.delete(id);
      }
    }
  }

  private updatePlayers(snapshot: GameSnapshot): void {
    const accents = [this.activeTheme.hex.p1, this.activeTheme.hex.p2] as const;

    for (let i = 0; i < 2; i++) {
      const p = snapshot.players[i];
      const accentHex = accents[i];
      const g = this.playerGroups[i];
      const dashScale = p.dashActiveTime > 0 ? 1.24 : 1.0;

      g.position.set(p.x, p.y, 0.25);
      g.scale.setScalar(dashScale);

      // Hit flash illuminates avatar white-lime briefly on impact
      const sphereMat = this.playerSphereMats[i];
      if (p.hitFlash > 0.08) {
        sphereMat.emissive.setHex(this.activeTheme.hex.cream);
        sphereMat.emissiveIntensity = 1.6 + p.hitFlash * 2.2;
      } else {
        sphereMat.emissive.setHex(accentHex);
        sphereMat.emissiveIntensity = 1.4;
      }

      this.playerInkRings[i].rotation.z = snapshot.time * (i === 0 ? 3.2 : -3.2);
      this.playerInkRings[i].rotation.x = Math.sin(snapshot.time * 2.1 + i) * 0.38;

      const dashAuraMat = this.playerDashAuras[i].material as THREE.MeshBasicMaterial;
      dashAuraMat.opacity = p.dashActiveTime > 0 ? 0.82 : 0;
      this.playerDashAuras[i].rotation.z = -snapshot.time * 8;

      // Ground Strike Ring & Wave Cooldown Arc Ring synced to player floor coordinates
      const floorHud = this.playerFloorHUDs[i];
      floorHud.position.set(p.x, p.y, -0.6);

      const strikeRing = this.playerStrikeRings[i];
      const strikeRingMat = strikeRing.material as THREE.MeshBasicMaterial;
      const strikeHalo = this.playerStrikeHalos[i];
      const strikeHaloMat = strikeHalo.material as THREE.MeshBasicMaterial;

      if (p.ballInStrikeZone) {
        const pulse = 1 + Math.sin(snapshot.time * 28) * 0.045;
        strikeRing.scale.setScalar(p.strikeRadius * pulse);
        strikeRingMat.color.setHex(this.activeTheme.hex.accent);
        strikeRingMat.opacity = 0.96;

        strikeHalo.scale.setScalar(p.strikeRadius * (1.01 + Math.sin(snapshot.time * 28) * 0.06));
        strikeHaloMat.opacity = 0.42;
      } else {
        strikeRing.scale.setScalar(p.strikeRadius);
        strikeRingMat.color.setHex(accentHex);
        strikeRingMat.opacity = 0.34;
        strikeHaloMat.opacity = 0;
      }

      // Wave Cooldown Arc Ring (O(1) drawRange update, hidden when 0 to avoid WebGPU 0-index draw warning)
      const waveMax = Math.max(0.001, p.waveCooldownMax);
      const readyFrac = Math.max(0, Math.min(1, 1 - p.waveCooldown / waveMax));
      const activeSegs = Math.round(readyFrac * WAVE_ARC_SEGMENTS);
      const waveArc = this.playerWaveArcs[i];
      waveArc.visible = activeSegs > 0;
      if (activeSegs > 0) {
        waveArc.geometry.setDrawRange(0, activeSegs * 6);
      }

      const waveArcMat = waveArc.material as THREE.MeshBasicMaterial;
      if (readyFrac >= 0.999) {
        waveArcMat.color.setHex(this.activeTheme.hex.accent);
        waveArcMat.opacity = 0.78 + Math.sin(snapshot.time * 9) * 0.2;
      } else {
        waveArcMat.color.setHex(accentHex);
        waveArcMat.opacity = 0.7;
      }

      // Movement / dash spark trail
      if (Math.hypot(p.vx, p.vy) > 9.5 && Math.random() < 0.48) {
        this.spawnBurst({
          x: p.x,
          y: p.y,
          count: p.dashActiveTime > 0 ? 4 : 2,
          color: p.dashActiveTime > 0 ? 'lime' : i === 0 ? 'cyan' : 'fuchsia',
          speed: 4.2,
        });
      }
    }
  }

  private updateCourtGates(snapshot: GameSnapshot): void {
    const hw = ARENA_CONFIG.halfWidth;
    const basePulse = 0.8 + Math.sin(snapshot.time * 7.5) * 0.2;

    const leftProx = snapshot.ball.active
      ? Math.max(0, Math.min(1, 1 - Math.abs(snapshot.ball.x + hw) / 6.5))
      : 0;
    const rightProx = snapshot.ball.active
      ? Math.max(0, Math.min(1, 1 - Math.abs(snapshot.ball.x - hw) / 6.5))
      : 0;

    this.leftGoalMat.color
      .setHex(leftProx > 0.6 ? this.activeTheme.hex.cream : this.activeTheme.hex.p1)
      .multiplyScalar(basePulse + leftProx * 0.55);
    this.leftGateMat.opacity = 0.1 + leftProx * 0.36;

    this.rightGoalMat.color
      .setHex(rightProx > 0.6 ? this.activeTheme.hex.cream : this.activeTheme.hex.p2)
      .multiplyScalar(basePulse + rightProx * 0.55);
    this.rightGateMat.opacity = 0.1 + rightProx * 0.36;

    // Center net laser subtly shimmers when waves cross x = 0
    this.centerNetMat.opacity = 0.14 + Math.sin(snapshot.time * 5.2) * 0.04;
  }

  private updateTrajectoryRibbon(snapshot: GameSnapshot): void {
    const ball = snapshot.ball;
    const preview = ball.trajectoryPreview;
    if (!ball.active || snapshot.status === 'serve' || preview.length < 2) {
      this.trajRibbonMesh.visible = false;
      this.trajCenterLine.visible = false;
      return;
    }

    const totalPts = Math.min(MAX_TRAJ_POINTS, preview.length + 1);
    const posAttr = this.trajRibbonGeo.attributes.position as THREE.BufferAttribute;
    const colAttr = this.trajRibbonGeo.attributes.color as THREE.BufferAttribute;
    const linePos = this.trajCenterGeo.attributes.position as THREE.BufferAttribute;

    const baseHex = ball.overdrive
      ? this.activeTheme.hex.accent
      : ball.lastHitBy === 0
        ? this.activeTheme.hex.p1
        : ball.lastHitBy === 1
          ? this.activeTheme.hex.p2
          : this.activeTheme.hex.cream;
    this.tempColor.setHex(baseHex);
    this.trajCenterMat.color.setHex(ball.overdrive ? this.activeTheme.hex.accent : this.activeTheme.hex.cream);

    const getPt = (idx: number): { x: number; y: number } =>
      idx === 0 ? { x: ball.x, y: ball.y } : preview[idx - 1];

    for (let i = 0; i < totalPts; i++) {
      const cur = getPt(i);
      const prev = getPt(Math.max(0, i - 1));
      const next = getPt(Math.min(totalPts - 1, i + 1));

      let tx = next.x - prev.x;
      let ty = next.y - prev.y;
      const len = Math.hypot(tx, ty);
      if (len > 1e-4) {
        tx /= len;
        ty /= len;
      } else {
        tx = 1;
        ty = 0;
      }
      const nx = -ty;
      const ny = tx;

      const frac = i / Math.max(1, totalPts - 1);
      const fade = Math.pow(1 - frac, 0.85);
      const halfW = (ball.overdrive ? 0.3 : 0.22) * (1 - frac * 0.82);

      const vi = i * 2;
      posAttr.setXYZ(vi, cur.x + nx * halfW, cur.y + ny * halfW, 0.14);
      posAttr.setXYZ(vi + 1, cur.x - nx * halfW, cur.y - ny * halfW, 0.14);

      const r = this.tempColor.r * fade;
      const g = this.tempColor.g * fade;
      const b = this.tempColor.b * fade;
      colAttr.setXYZ(vi, r, g, b);
      colAttr.setXYZ(vi + 1, r, g, b);

      linePos.setXYZ(i, cur.x, cur.y, 0.18);
    }

    posAttr.needsUpdate = true;
    colAttr.needsUpdate = true;
    linePos.needsUpdate = true;

    this.trajRibbonGeo.setDrawRange(0, (totalPts - 1) * 6);
    this.trajCenterGeo.setDrawRange(0, totalPts);
    this.trajRibbonMesh.visible = true;
    this.trajCenterLine.visible = true;
  }

  private updateServeArrow(snapshot: GameSnapshot): void {
    if (snapshot.status !== 'serve') {
      this.serveGroup.visible = false;
      return;
    }

    this.serveGroup.visible = true;
    const angle = Math.atan2(snapshot.serveDirection.y, snapshot.serveDirection.x);
    this.serveGroup.rotation.z = angle;

    const targetSideHex = snapshot.serveDirection.x >= 0 ? this.activeTheme.hex.p2 : this.activeTheme.hex.p1;
    this.serveShaftMat.color.setHex(this.activeTheme.hex.accent);
    this.serveHeadMat.color.setHex(targetSideHex);

    const pulseT = (snapshot.time * 3.2) % 1;
    this.servePulseChevron.position.set(1.6 + pulseT * 2.6, 0, 0.04);
    const pulseMat = this.servePulseChevron.material as THREE.MeshBasicMaterial;
    pulseMat.opacity = (1 - pulseT) * 0.85;

    const chargeFrac = Math.max(
      0.08,
      Math.min(1, snapshot.serveCountdown / Math.max(0.01, ARENA_CONFIG.serveDuration)),
    );
    this.serveChargeRing.scale.setScalar(0.85 + chargeFrac * 2.1);
  }

  private updateBall(snapshot: GameSnapshot, dt: number): void {
    const ball = snapshot.ball;
    const visible = ball.active || snapshot.status === 'serve';
    this.ballGroup.visible = visible;

    if (!visible) {
      this.ballTrailHistory.length = 0;
      this.ballTrailMesh.visible = false;
      return;
    }

    this.ballGroup.position.set(ball.x, ball.y, 0.36);
    const speedFactor = Math.max(1, ball.speedMultiplier);
    const scale = 1 + (speedFactor - 1) * 0.12;
    this.ballGroup.scale.setScalar(scale);

    this.ballCore.rotation.x += dt * (4.5 + speedFactor * 3.2);
    this.ballCore.rotation.y += dt * (5.2 + speedFactor * 3.2);
    this.ballGyroRing.rotation.z -= dt * (6.5 + speedFactor * 4.5);

    const isOverdrive = ball.overdrive || speedFactor >= 2.0;
    this.ballOverdriveAura.visible = isOverdrive;
    if (isOverdrive) {
      this.ballOverdriveAura.rotation.z += dt * 9.5;
      this.ballCoreMat.color.setHex(this.activeTheme.hex.cream);
      this.ballCoreMat.emissive.setHex(this.activeTheme.hex.accent);
      this.ballCoreMat.emissiveIntensity = 2.7;
      this.ballLight.color.setHex(this.activeTheme.hex.accent);
      this.ballLight.intensity = 34;
    } else {
      const tint =
        ball.lastHitBy === 0 ? this.activeTheme.hex.p1 : ball.lastHitBy === 1 ? this.activeTheme.hex.p2 : this.activeTheme.hex.accent;
      this.ballCoreMat.color.setHex(this.activeTheme.hex.cream);
      this.ballCoreMat.emissive.setHex(tint);
      this.ballCoreMat.emissiveIntensity = 1.85;
      this.ballLight.color.setHex(tint);
      this.ballLight.intensity = 24;
    }

    // Comet trail ribbon
    if (snapshot.status === 'serve') {
      this.ballTrailHistory.length = 0;
      this.ballTrailMesh.visible = false;
    } else {
      const head = this.ballTrailHistory[0];
      if (head && Math.hypot(ball.x - head.x, ball.y - head.y) > 6) {
        this.ballTrailHistory.length = 0;
      }
      this.ballTrailHistory.unshift({ x: ball.x, y: ball.y });
      if (this.ballTrailHistory.length > MAX_BALL_TRAIL_POINTS) {
        this.ballTrailHistory.pop();
      }
      this.updateBallTrailMesh(isOverdrive, ball.lastHitBy);
    }

    // Dynamic plasma trail particles
    if (snapshot.status !== 'serve' && Math.random() < (isOverdrive ? 0.95 : 0.45)) {
      this.spawnBurst({
        x: ball.x,
        y: ball.y,
        count: isOverdrive ? 4 : 2,
        color: isOverdrive
          ? 'lime'
          : ball.lastHitBy === 0
            ? 'cyan'
            : ball.lastHitBy === 1
              ? 'fuchsia'
              : 'white',
        speed: 4.5 + speedFactor * 2.2,
      });
    }
  }

  private updateBallTrailMesh(isOverdrive: boolean, lastHitBy: 0 | 1 | null): void {
    const count = this.ballTrailHistory.length;
    if (count < 2) {
      this.ballTrailMesh.visible = false;
      return;
    }

    const posAttr = this.ballTrailGeo.attributes.position as THREE.BufferAttribute;
    const colAttr = this.ballTrailGeo.attributes.color as THREE.BufferAttribute;
    const trailHex = isOverdrive
      ? this.activeTheme.hex.accent
      : lastHitBy === 0
        ? this.activeTheme.hex.p1
        : lastHitBy === 1
          ? this.activeTheme.hex.p2
          : this.activeTheme.hex.cream;
    this.tempColor.setHex(trailHex);

    for (let i = 0; i < count; i++) {
      const cur = this.ballTrailHistory[i];
      const prev = this.ballTrailHistory[Math.max(0, i - 1)];
      const next = this.ballTrailHistory[Math.min(count - 1, i + 1)];

      let tx = next.x - prev.x;
      let ty = next.y - prev.y;
      const len = Math.hypot(tx, ty);
      if (len > 1e-4) {
        tx /= len;
        ty /= len;
      } else {
        tx = 1;
        ty = 0;
      }
      const nx = -ty;
      const ny = tx;

      const frac = i / Math.max(1, count - 1);
      const fade = Math.pow(1 - frac, 1.35);
      const halfW = ARENA_CONFIG.ballRadius * (isOverdrive ? 0.92 : 0.68) * (1 - frac);

      const vi = i * 2;
      posAttr.setXYZ(vi, cur.x + nx * halfW, cur.y + ny * halfW, 0.28);
      posAttr.setXYZ(vi + 1, cur.x - nx * halfW, cur.y - ny * halfW, 0.28);

      colAttr.setXYZ(vi, this.tempColor.r * fade, this.tempColor.g * fade, this.tempColor.b * fade);
      colAttr.setXYZ(
        vi + 1,
        this.tempColor.r * fade,
        this.tempColor.g * fade,
        this.tempColor.b * fade,
      );
    }

    posAttr.needsUpdate = true;
    colAttr.needsUpdate = true;
    this.ballTrailGeo.setDrawRange(0, (count - 1) * 6);
    this.ballTrailMesh.visible = true;
  }

  private updateParticles(dt: number): void {
    let anyActive = false;
    for (let i = 0; i < MAX_PARTICLES; i++) {
      const p = this.particles[i];
      if (!p.active) continue;
      anyActive = true;

      p.age += dt;
      if (p.age >= p.life) {
        p.active = false;
        this.dummyObj.position.set(0, 0, -50);
        this.dummyObj.scale.setScalar(0.001);
        this.dummyObj.updateMatrix();
        this.particleMesh.setMatrixAt(i, this.dummyObj.matrix);
        continue;
      }

      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      p.vx *= 0.94;
      p.vy *= 0.94;
      p.vz -= 15 * dt;

      const s = p.size * (1 - p.age / p.life);
      this.dummyObj.position.set(p.x, p.y, Math.max(-0.5, p.z));
      this.dummyObj.rotation.set(p.age * 8, p.age * 6, 0);
      this.dummyObj.scale.setScalar(Math.max(0.001, s));
      this.dummyObj.updateMatrix();
      this.particleMesh.setMatrixAt(i, this.dummyObj.matrix);
      this.particleMesh.setColorAt(i, this.tempColor.setRGB(p.r, p.g, p.b));
    }

    if (anyActive) {
      this.particleMesh.instanceMatrix.needsUpdate = true;
      if (this.particleMesh.instanceColor) {
        this.particleMesh.instanceColor.needsUpdate = true;
      }
    }
  }

  dispose(): void {
    this.disposed = true;
    for (const vis of this.waveVisuals.values()) {
      vis.mat.dispose();
    }
    this.waveVisuals.clear();
    for (const vis of this.wellVisuals.values()) {
      vis.outerMat.dispose();
      vis.innerMat.dispose();
      vis.coreMat.dispose();
    }
    this.wellVisuals.clear();
    this.sharedWaveRingGeo.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
