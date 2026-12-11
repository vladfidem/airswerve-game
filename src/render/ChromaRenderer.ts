import * as THREE from 'three/webgpu';
import {
  color as tslColor,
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
import { ARENA_CONFIG, type EnemyState, type GameSnapshot } from '../game/types';
import type { BurstRequest, JuiceState } from './JuiceState';
import type { ScreenProjector } from './ComicCalloutLayer';

const COLOR_VELVET = 0x07050c;
const COLOR_CYAN = 0x00f0ff;
const COLOR_FUCHSIA = 0xff1e8e;
const COLOR_LIME = 0xc8ff00;
const COLOR_WHITE = 0xfffdf2;

const MAX_PARTICLES = 3600;
const TETHER_SEGMENTS = 36;
const GRID_SEG_X = 64;
const GRID_SEG_Y = 38;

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

interface EnemyVisual {
  group: THREE.Group;
  core: THREE.Mesh;
  coreMat: THREE.MeshStandardMaterial;
  shield: THREE.Mesh;
  kind: EnemyState['kind'];
}

export class ChromaRenderer implements ScreenProjector {
  private readonly container: HTMLElement;
  private readonly renderer: THREE.WebGPURenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private postProcessing: THREE.PostProcessing | null = null;
  private usePostProcessing = false;

  // TSL uniforms for Spider-Verse post-FX & halftone floor
  private readonly uAberration = uniform(0.0018);
  private readonly uTime = uniform(0);

  // Deformable arena grid mesh
  private floorMesh!: THREE.Mesh;
  private floorGeo!: THREE.PlaneGeometry;
  private floorBasePos!: Float32Array;
  private floorColors!: Float32Array;

  // Players & lights
  private playerGroups: [THREE.Group, THREE.Group];
  private playerRings: [THREE.Mesh, THREE.Mesh];
  private playerBoostAuras: [THREE.Mesh, THREE.Mesh];
  private playerLights: [THREE.PointLight, THREE.PointLight];

  // Elastic Chroma Tether (main plasma tube + 2 braided lightning arcs)
  private tetherMainLine!: THREE.Line;
  private tetherArcA!: THREE.Line;
  private tetherArcB!: THREE.Line;
  private tetherMainMat!: THREE.LineBasicMaterial;
  private tetherArcMat!: THREE.LineBasicMaterial;
  private tetherCoreRibbon!: THREE.Mesh;
  private tetherRibbonGeo!: THREE.PlaneGeometry;
  private tetherRibbonMat!: THREE.MeshBasicMaterial;

  // Versus unstable orb & goals
  private orbGroup!: THREE.Group;
  private orbCore!: THREE.Mesh;
  private orbCoreMat!: THREE.MeshStandardMaterial;
  private orbRing!: THREE.Mesh;
  private orbLight!: THREE.PointLight;
  private leftGoalMat!: THREE.MeshBasicMaterial;
  private rightGoalMat!: THREE.MeshBasicMaterial;

  // Dynamic enemy & chasm pools
  private enemyVisuals = new Map<number, EnemyVisual>();
  private chasmVisuals = new Map<number, THREE.Group>();

  // GPU Instanced particle pool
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
    this.scene.background = new THREE.Color(COLOR_VELVET);

    this.width = Math.max(1, container.clientWidth);
    this.height = Math.max(1, container.clientHeight);

    this.camera = new THREE.PerspectiveCamera(44, this.width / this.height, 0.5, 120);
    this.camera.position.set(0, -5.6, 25.5);
    this.camera.lookAt(0, 0, 0);

    this.playerGroups = [new THREE.Group(), new THREE.Group()];
    this.playerRings = [new THREE.Mesh(), new THREE.Mesh()];
    this.playerBoostAuras = [new THREE.Mesh(), new THREE.Mesh()];
    this.playerLights = [
      new THREE.PointLight(COLOR_CYAN, 22, 18, 1.4),
      new THREE.PointLight(COLOR_FUCHSIA, 22, 18, 1.4),
    ];

    this.buildLighting();
    this.buildDeformableArenaFloor();
    this.buildArenaPerimeter();
    this.buildPlayers();
    this.buildTether();
    this.buildOrb();
    this.buildParticleSystem();
    this.setupPostProcessing();
  }

  static async create(container: HTMLElement): Promise<ChromaRenderer> {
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

    const instance = new ChromaRenderer(container, renderer);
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

  private buildLighting(): void {
    const ambient = new THREE.AmbientLight(0x3a2d62, 1.4);
    this.scene.add(ambient);

    const key = new THREE.DirectionalLight(0xfff5ff, 1.15);
    key.position.set(6, -10, 22);
    this.scene.add(key);

    const rim = new THREE.DirectionalLight(COLOR_CYAN, 0.75);
    rim.position.set(-14, 12, 10);
    this.scene.add(rim);
  }

  private buildDeformableArenaFloor(): void {
    const w = ARENA_CONFIG.halfWidth * 2 + 4;
    const h = ARENA_CONFIG.halfHeight * 2 + 4;
    this.floorGeo = new THREE.PlaneGeometry(w, h, GRID_SEG_X, GRID_SEG_Y);

    const posAttr = this.floorGeo.attributes.position as THREE.BufferAttribute;
    this.floorBasePos = new Float32Array(posAttr.array);

    const vertCount = posAttr.count;
    this.floorColors = new Float32Array(vertCount * 3);
    for (let i = 0; i < vertCount; i++) {
      this.floorColors[i * 3] = 0.08;
      this.floorColors[i * 3 + 1] = 0.06;
      this.floorColors[i * 3 + 2] = 0.16;
    }
    this.floorGeo.setAttribute('color', new THREE.BufferAttribute(this.floorColors, 3));

    // TSL halftone + neon grid node material on deep velvet black
    const floorMat = new THREE.MeshBasicNodeMaterial();
    const p = positionLocal.xy;
    const gridCell = fract(p.mul(0.5));
    const gx = smoothstep(float(0.04), float(0.0), gridCell.x).add(
      smoothstep(float(0.96), float(1.0), gridCell.x),
    );
    const gy = smoothstep(float(0.04), float(0.0), gridCell.y).add(
      smoothstep(float(0.96), float(1.0), gridCell.y),
    );
    const gridLine = gx.add(gy).clamp(0, 1);

    // Comic Ben-Day halftone dots subtle pattern across the velvet floor
    const dotCell = fract(p.mul(1.8)).sub(vec2(0.5, 0.5));
    const dotMask = smoothstep(float(0.24), float(0.14), length(dotCell));
    const waveGlow = positionLocal.z.abs().mul(0.95).clamp(0, 1);

    const baseBg = tslColor(0x090612);
    const dotTone = tslColor(0x161028);
    const gridTone = tslColor(0x281e48);
    const shockTone = tslColor(COLOR_CYAN).mix(tslColor(COLOR_FUCHSIA), sin(this.uTime.mul(2.0).add(p.x.mul(0.2))).mul(0.5).add(0.5));

    const col0 = mix(baseBg, dotTone, dotMask.mul(0.55));
    const col1 = mix(col0, gridTone, gridLine.mul(0.75));
    const finalCol = mix(col1, shockTone, waveGlow.mul(0.85).add(gridLine.mul(waveGlow)));

    floorMat.colorNode = finalCol;

    this.floorMesh = new THREE.Mesh(this.floorGeo, floorMat);
    this.floorMesh.position.z = -0.75;
    this.scene.add(this.floorMesh);

    // Crisp wireframe overlay that physically bends with the gravity waves!
    const wireMat = new THREE.MeshBasicMaterial({
      vertexColors: true,
      wireframe: true,
      transparent: true,
      opacity: 0.32,
    });
    const wireMesh = new THREE.Mesh(this.floorGeo, wireMat);
    wireMesh.position.z = -0.72;
    this.scene.add(wireMesh);
  }

  private buildArenaPerimeter(): void {
    const hw = ARENA_CONFIG.halfWidth;
    const hh = ARENA_CONFIG.halfHeight;
    const barThick = 0.24;

    const topMat = new THREE.MeshBasicMaterial({ color: COLOR_WHITE });
    const topBar = new THREE.Mesh(new THREE.BoxGeometry(hw * 2 + 0.5, barThick, 0.55), topMat);
    topBar.position.set(0, hh + barThick * 0.5, 0);
    this.scene.add(topBar);

    const botBar = new THREE.Mesh(new THREE.BoxGeometry(hw * 2 + 0.5, barThick, 0.55), topMat);
    botBar.position.set(0, -hh - barThick * 0.5, 0);
    this.scene.add(botBar);

    this.leftGoalMat = new THREE.MeshBasicMaterial({ color: COLOR_CYAN });
    const leftBar = new THREE.Mesh(new THREE.BoxGeometry(barThick * 1.4, hh * 2 + 0.5, 0.65), this.leftGoalMat);
    leftBar.position.set(-hw - barThick * 0.5, 0, 0);
    this.scene.add(leftBar);

    this.rightGoalMat = new THREE.MeshBasicMaterial({ color: COLOR_FUCHSIA });
    const rightBar = new THREE.Mesh(new THREE.BoxGeometry(barThick * 1.4, hh * 2 + 0.5, 0.65), this.rightGoalMat);
    rightBar.position.set(hw + barThick * 0.5, 0, 0);
    this.scene.add(rightBar);

    // Center court dashed divider accent
    const centerLineGeo = new THREE.PlaneGeometry(0.12, hh * 2);
    const centerLineMat = new THREE.MeshBasicMaterial({
      color: 0x3b2c68,
      transparent: true,
      opacity: 0.45,
    });
    const centerLine = new THREE.Mesh(centerLineGeo, centerLineMat);
    centerLine.position.set(0, 0, -0.68);
    this.scene.add(centerLine);
  }

  private buildPlayers(): void {
    const colors = [COLOR_CYAN, COLOR_FUCHSIA] as const;

    for (let i = 0; i < 2; i++) {
      const group = new THREE.Group();
      const sphereGeo = new THREE.SphereGeometry(ARENA_CONFIG.playerRadius, 28, 28);
      const sphereMat = new THREE.MeshStandardMaterial({
        color: colors[i],
        emissive: colors[i],
        emissiveIntensity: 1.35,
        roughness: 0.18,
        metalness: 0.25,
      });
      const sphere = new THREE.Mesh(sphereGeo, sphereMat);
      group.add(sphere);

      // High-contrast Spider-Verse ink rim outline ring
      const ringGeo = new THREE.TorusGeometry(ARENA_CONFIG.playerRadius * 1.28, 0.085, 10, 32);
      const ringMat = new THREE.MeshBasicMaterial({ color: COLOR_WHITE });
      const ring = new THREE.Mesh(ringGeo, ringMat);
      group.add(ring);

      // Slingshot / Overdrive lime aura shell
      const auraGeo = new THREE.TorusGeometry(ARENA_CONFIG.playerRadius * 1.68, 0.11, 8, 6);
      const auraMat = new THREE.MeshBasicMaterial({
        color: COLOR_LIME,
        transparent: true,
        opacity: 0,
      });
      const aura = new THREE.Mesh(auraGeo, auraMat);
      group.add(aura);

      const light = this.playerLights[i];
      light.position.set(0, 0, 2.2);
      group.add(light);

      this.playerGroups[i] = group;
      this.playerRings[i] = ring;
      this.playerBoostAuras[i] = aura;
      this.scene.add(group);
    }
  }

  private buildTether(): void {
    const makeLine = (mat: THREE.LineBasicMaterial): THREE.Line => {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute(
        'position',
        new THREE.BufferAttribute(new Float32Array((TETHER_SEGMENTS + 1) * 3), 3),
      );
      return new THREE.Line(geo, mat);
    };

    this.tetherMainMat = new THREE.LineBasicMaterial({ color: COLOR_WHITE });
    this.tetherArcMat = new THREE.LineBasicMaterial({ color: COLOR_LIME });
    this.tetherMainLine = makeLine(this.tetherMainMat);
    this.tetherArcA = makeLine(this.tetherArcMat);
    this.tetherArcB = makeLine(new THREE.LineBasicMaterial({ color: COLOR_CYAN }));

    this.scene.add(this.tetherMainLine, this.tetherArcA, this.tetherArcB);

    // Volumetric glowing plasma ribbon between P1 & P2
    this.tetherRibbonGeo = new THREE.PlaneGeometry(1, 0.24, TETHER_SEGMENTS, 1);
    this.tetherRibbonMat = new THREE.MeshBasicMaterial({
      color: COLOR_CYAN,
      transparent: true,
      opacity: 0.78,
      side: THREE.DoubleSide,
    });
    this.tetherCoreRibbon = new THREE.Mesh(this.tetherRibbonGeo, this.tetherRibbonMat);
    this.scene.add(this.tetherCoreRibbon);
  }

  private buildOrb(): void {
    this.orbGroup = new THREE.Group();
    const coreGeo = new THREE.IcosahedronGeometry(0.62, 2);
    this.orbCoreMat = new THREE.MeshStandardMaterial({
      color: COLOR_LIME,
      emissive: COLOR_LIME,
      emissiveIntensity: 1.8,
      roughness: 0.1,
      metalness: 0.3,
    });
    this.orbCore = new THREE.Mesh(coreGeo, this.orbCoreMat);
    this.orbGroup.add(this.orbCore);

    const ringGeo = new THREE.TorusGeometry(0.95, 0.08, 8, 6);
    const ringMat = new THREE.MeshBasicMaterial({ color: COLOR_WHITE });
    this.orbRing = new THREE.Mesh(ringGeo, ringMat);
    this.orbGroup.add(this.orbRing);

    this.orbLight = new THREE.PointLight(COLOR_LIME, 26, 20, 1.3);
    this.orbLight.position.set(0, 0, 2);
    this.orbGroup.add(this.orbLight);

    this.orbGroup.visible = false;
    this.scene.add(this.orbGroup);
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
      this.particleMesh.setColorAt(i, this.tempColor.setHex(COLOR_CYAN));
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

      // Subtle Spider-Verse Ben-Day halftone vignette near corners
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
    const hex =
      req.color === 'cyan'
        ? COLOR_CYAN
        : req.color === 'fuchsia'
          ? COLOR_FUCHSIA
          : req.color === 'lime'
            ? COLOR_LIME
            : COLOR_WHITE;
    this.tempColor.setHex(hex);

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

  resize(): void {
    if (this.disposed) return;
    this.width = Math.max(1, this.container.clientWidth);
    this.height = Math.max(1, this.container.clientHeight);
    this.camera.aspect = this.width / this.height;
    // Dynamically pull back camera on narrower/portrait viewports so the full arena stays visible
    const aspectFit = Math.max(1, 1.55 / Math.max(0.6, this.camera.aspect));
    this.camera.position.z = 25.2 * aspectFit;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(this.width, this.height);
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
    this.uAberration.value = 0.0018 + juice.aberration * 0.017;

    // Camera shake & subtle parallax tracking
    const midX = snapshot.tether.midpointX * 0.07;
    const midY = snapshot.tether.midpointY * 0.06;
    this.camera.position.x = midX + juice.shakeOffsetX;
    this.camera.position.y = -5.6 + midY + juice.shakeOffsetY;
    this.camera.lookAt(midX * 0.4, midY * 0.4, 0);

    // 1. Deform arena grid floor under active gravity waves
    this.updateFloorDeformation(juice);

    // 2. Players
    for (let i = 0; i < 2; i++) {
      const p = snapshot.players[i];
      const g = this.playerGroups[i];
      const sinkZ = p.overChasm ? -p.fallingTime * 2.2 : 0;
      const boostScale = p.dashActiveTime > 0 ? 1.24 : p.slingshotBoostTime > 0 ? 1.32 : 1.0;

      g.position.set(p.x, p.y, 0.25 + sinkZ);
      g.scale.setScalar(boostScale);

      this.playerRings[i].rotation.z = snapshot.time * (i === 0 ? 3.2 : -3.2);
      this.playerRings[i].rotation.x = Math.sin(snapshot.time * 2 + i) * 0.4;

      const auraMat = this.playerBoostAuras[i].material as THREE.MeshBasicMaterial;
      auraMat.opacity = p.slingshotBoostTime > 0 ? 0.9 : p.dashActiveTime > 0 ? 0.45 : 0;
      this.playerBoostAuras[i].rotation.z = -snapshot.time * 7;

      // Subtle movement trail sparks
      if (Math.hypot(p.vx, p.vy) > 9 && Math.random() < 0.55) {
        this.spawnBurst({
          x: p.x,
          y: p.y,
          count: p.slingshotBoostTime > 0 ? 4 : 2,
          color: p.slingshotBoostTime > 0 ? 'lime' : i === 0 ? 'cyan' : 'fuchsia',
          speed: 4.5,
        });
      }
    }

    // 3. Elastic Chroma Tether Beam
    this.updateTetherVisual(snapshot);

    // 4. Co-op Enemies & Chasms
    this.syncEnemies(snapshot.enemies);
    this.syncChasms(snapshot.chasms, snapshot.time);

    // 5. Versus Unstable Orb & pulsing goal bars
    if (snapshot.mode === 'versus' && snapshot.orb.active) {
      this.orbGroup.visible = true;
      this.orbGroup.position.set(snapshot.orb.x, snapshot.orb.y, 0.35);
      const scale = 1 + (snapshot.orb.speedMultiplier - 1) * 0.14;
      this.orbGroup.scale.setScalar(scale);
      this.orbCore.rotation.x += dt * (4 + snapshot.orb.speedMultiplier * 3);
      this.orbCore.rotation.y += dt * (5 + snapshot.orb.speedMultiplier * 3);
      this.orbRing.rotation.z -= dt * (6 + snapshot.orb.speedMultiplier * 4);

      const orbHex = snapshot.orb.overdrive ? COLOR_WHITE : COLOR_LIME;
      this.orbCoreMat.color.setHex(orbHex);
      this.orbCoreMat.emissive.setHex(snapshot.orb.overdrive ? COLOR_LIME : COLOR_CYAN);
      this.orbCoreMat.emissiveIntensity = snapshot.orb.overdrive ? 2.6 : 1.7;

      if (Math.random() < (snapshot.orb.overdrive ? 0.95 : 0.5)) {
        this.spawnBurst({
          x: snapshot.orb.x,
          y: snapshot.orb.y,
          count: snapshot.orb.overdrive ? 5 : 2,
          color: snapshot.orb.overdrive ? 'lime' : 'white',
          speed: 5 + snapshot.orb.speedMultiplier * 2,
        });
      }
    } else {
      this.orbGroup.visible = false;
    }

    // Goal pulse in Versus mode
    const goalPulse = snapshot.mode === 'versus' ? 0.75 + Math.sin(snapshot.time * 8) * 0.25 : 0.85;
    this.leftGoalMat.color.setHex(COLOR_CYAN).multiplyScalar(goalPulse);
    this.rightGoalMat.color.setHex(COLOR_FUCHSIA).multiplyScalar(goalPulse);

    // 6. Drain queued particle bursts & simulate GPU Instanced particles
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

  private updateFloorDeformation(juice: JuiceState): void {
    const posAttr = this.floorGeo.attributes.position as THREE.BufferAttribute;
    const colAttr = this.floorGeo.attributes.color as THREE.BufferAttribute;
    const arr = posAttr.array as Float32Array;
    const cols = colAttr.array as Float32Array;
    const hasWaves = juice.shockwaves.length > 0;

    for (let i = 0; i < posAttr.count; i++) {
      const ix = i * 3;
      const bx = this.floorBasePos[ix];
      const by = this.floorBasePos[ix + 1];

      if (hasWaves) {
        const sample = juice.sampleFloorDisplacement(bx, by);
        arr[ix + 2] = sample.z;
        cols[ix] = 0.08 + sample.energy * 0.75;
        cols[ix + 1] = 0.06 + sample.energy * 0.92;
        cols[ix + 2] = 0.18 + sample.energy * 0.8;
      } else {
        arr[ix + 2] *= 0.82;
        cols[ix] = 0.08;
        cols[ix + 1] = 0.06;
        cols[ix + 2] = 0.18;
      }
    }
    posAttr.needsUpdate = true;
    colAttr.needsUpdate = true;
  }

  private updateTetherVisual(snapshot: GameSnapshot): void {
    const [p0, p1] = snapshot.players;
    const { tension, slicingActive, snapFlash } = snapshot.tether;
    const dx = p1.x - p0.x;
    const dy = p1.y - p0.y;
    const dist = Math.max(0.001, Math.hypot(dx, dy));
    const nx = -dy / dist;
    const ny = dx / dist;

    const mainPos = this.tetherMainLine.geometry.attributes.position as THREE.BufferAttribute;
    const arcAPos = this.tetherArcA.geometry.attributes.position as THREE.BufferAttribute;
    const arcBPos = this.tetherArcB.geometry.attributes.position as THREE.BufferAttribute;

    const jitterAmp = 0.08 + tension * 0.42 + snapFlash * 0.55;
    const t = snapshot.time * 24;

    for (let i = 0; i <= TETHER_SEGMENTS; i++) {
      const frac = i / TETHER_SEGMENTS;
      const envelope = Math.sin(frac * Math.PI);
      const bx = p0.x + dx * frac;
      const by = p0.y + dy * frac;

      const mainWobble = Math.sin(frac * 14 + t) * jitterAmp * 0.35 * envelope;
      mainPos.setXYZ(i, bx + nx * mainWobble, by + ny * mainWobble, 0.32);

      const waveA = Math.sin(frac * 22 - t * 1.4) * jitterAmp * envelope;
      arcAPos.setXYZ(i, bx + nx * waveA, by + ny * waveA, 0.38);

      const waveB = Math.cos(frac * 18 + t * 1.65) * jitterAmp * 0.85 * envelope;
      arcBPos.setXYZ(i, bx + nx * waveB, by + ny * waveB, 0.28);
    }

    mainPos.needsUpdate = true;
    arcAPos.needsUpdate = true;
    arcBPos.needsUpdate = true;

    // Position and stretch core glowing ribbon between P0 and P1
    this.tetherCoreRibbon.position.set((p0.x + p1.x) * 0.5, (p0.y + p1.y) * 0.5, 0.28);
    this.tetherCoreRibbon.rotation.z = Math.atan2(dy, dx);
    const thickness = slicingActive ? 1.55 + snapFlash * 1.2 : 0.65 + tension * 0.7;
    this.tetherCoreRibbon.scale.set(dist, thickness, 1);

    if (slicingActive || snapFlash > 0.25) {
      this.tetherRibbonMat.color.setHex(COLOR_LIME);
      this.tetherArcMat.color.setHex(COLOR_WHITE);
      this.tetherRibbonMat.opacity = 0.92;
    } else {
      this.tetherRibbonMat.color.setHex(COLOR_CYAN).lerp(this.tempColor.setHex(COLOR_FUCHSIA), tension);
      this.tetherArcMat.color.setHex(COLOR_LIME);
      this.tetherRibbonMat.opacity = 0.55 + tension * 0.35;
    }
  }

  private syncEnemies(enemies: readonly EnemyState[]): void {
    const alive = new Set<number>();

    for (const enemy of enemies) {
      alive.add(enemy.id);
      let vis = this.enemyVisuals.get(enemy.id);
      if (!vis) {
        vis = this.createEnemyVisual(enemy);
        this.enemyVisuals.set(enemy.id, vis);
        this.scene.add(vis.group);
      }

      vis.group.position.set(enemy.x, enemy.y, 0.35);
      vis.core.rotation.z = enemy.angle;
      vis.core.rotation.x = enemy.angle * 0.6;
      vis.shield.visible = enemy.shieldHp > 0;
      if (vis.shield.visible) {
        vis.shield.rotation.z = -enemy.angle * 1.4;
      }

      if (enemy.hitFlash > 0.15) {
        vis.coreMat.emissive.setHex(COLOR_WHITE);
        vis.coreMat.emissiveIntensity = 2.6;
      } else {
        const baseHex =
          enemy.kind === 'boss'
            ? COLOR_FUCHSIA
            : enemy.kind === 'splitter'
              ? COLOR_LIME
              : enemy.kind === 'shielded'
                ? 0xff5a00
                : 0xff2b6a;
        vis.coreMat.emissive.setHex(baseHex);
        vis.coreMat.emissiveIntensity = 1.25;
      }
    }

    for (const [id, vis] of this.enemyVisuals) {
      if (!alive.has(id)) {
        this.scene.remove(vis.group);
        this.enemyVisuals.delete(id);
      }
    }
  }

  private createEnemyVisual(enemy: EnemyState): EnemyVisual {
    const group = new THREE.Group();
    const coreGeo =
      enemy.kind === 'boss'
        ? new THREE.IcosahedronGeometry(enemy.radius, 0)
        : enemy.kind === 'shielded'
          ? new THREE.BoxGeometry(enemy.radius * 1.45, enemy.radius * 1.45, enemy.radius * 1.45)
          : enemy.kind === 'splitter'
            ? new THREE.TetrahedronGeometry(enemy.radius * 1.25)
            : new THREE.OctahedronGeometry(enemy.radius, 0);

    const coreMat = new THREE.MeshStandardMaterial({
      color: enemy.kind === 'splitter' ? COLOR_LIME : COLOR_FUCHSIA,
      emissive: COLOR_FUCHSIA,
      emissiveIntensity: 1.25,
      roughness: 0.25,
      metalness: 0.35,
    });
    const core = new THREE.Mesh(coreGeo, coreMat);
    group.add(core);

    const shieldGeo = new THREE.TorusGeometry(enemy.radius * 1.42, 0.14, 8, 6);
    const shieldMat = new THREE.MeshBasicMaterial({ color: COLOR_FUCHSIA });
    const shield = new THREE.Mesh(shieldGeo, shieldMat);
    shield.visible = enemy.shieldHp > 0;
    group.add(shield);

    return { group, core, coreMat, shield, kind: enemy.kind };
  }

  private syncChasms(chasms: GameSnapshot['chasms'], time: number): void {
    const alive = new Set<number>();

    for (const chasm of chasms) {
      alive.add(chasm.id);
      let grp = this.chasmVisuals.get(chasm.id);
      if (!grp) {
        grp = new THREE.Group();
        const pit = new THREE.Mesh(
          new THREE.CircleGeometry(chasm.radius, 24),
          new THREE.MeshBasicMaterial({ color: 0x020105 }),
        );
        const rim = new THREE.Mesh(
          new THREE.RingGeometry(chasm.radius * 0.9, chasm.radius * 1.08, 24),
          new THREE.MeshBasicMaterial({ color: COLOR_FUCHSIA, side: THREE.DoubleSide }),
        );
        const innerSwirl = new THREE.Mesh(
          new THREE.RingGeometry(chasm.radius * 0.42, chasm.radius * 0.54, 6),
          new THREE.MeshBasicMaterial({
            color: COLOR_CYAN,
            transparent: true,
            opacity: 0.55,
            side: THREE.DoubleSide,
          }),
        );
        innerSwirl.position.z = 0.02;
        grp.add(pit, rim, innerSwirl);
        grp.position.set(chasm.x, chasm.y, -0.62);
        this.chasmVisuals.set(chasm.id, grp);
        this.scene.add(grp);
      }
      grp.rotation.z = time * 1.5;
    }

    for (const [id, grp] of this.chasmVisuals) {
      if (!alive.has(id)) {
        this.scene.remove(grp);
        this.chasmVisuals.delete(id);
      }
    }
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
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
