import * as THREE from 'three';
import { GLTF, GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { TIRE_COMPOUNDS } from '../physics/TireModel';
import { WHEEL_RADIUS_M } from '../physics/VehiclePhysics';
import { CarState, TireCompoundId } from '../types';

interface SmokeParticle {
  mesh: THREE.Mesh;
  material: THREE.MeshBasicMaterial;
  velocity: THREE.Vector3;
  age: number;
  maxAge: number;
  active: boolean;
}

export interface F1CarMeshOptions {
  isGhost?: boolean;
  /** When true, loads & normalizes a real 3D `.glb` F1 car (`w11.glb`, `mcl39.glb`, `rb19.glb`, `sf24.glb`) to 5.48m. */
  useExternalGlb?: boolean;
  glbUrl?: string;
  primaryColorHex?: string;
  accentColorHex?: string;
  enableSmoke?: boolean;
}

const gltfCache = new Map<string, Promise<GLTF | null>>();

function loadCachedGltf(url: string, skipHeadCheck = false): Promise<GLTF | null> {
  const existing = gltfCache.get(url);
  if (existing) return existing;

  const promise = (async (): Promise<GLTF | null> => {
    try {
      if (!skipHeadCheck && typeof fetch !== 'undefined') {
        const res = await fetch(url, { method: 'HEAD' });
        const contentType = res.headers.get('content-type') ?? '';
        if (!res.ok || contentType.includes('text/html')) {
          return null;
        }
      }
      const loader = new GLTFLoader();
      return await loader.loadAsync(url);
    } catch {
      return null;
    }
  })();

  gltfCache.set(url, promise);
  return promise;
}

function createTaperedSectionGeometry(
  wRear: number,
  hRear: number,
  yCenterRear: number,
  wFront: number,
  hFront: number,
  yCenterFront: number,
  length: number
): THREE.BufferGeometry {
  const zR = -length * 0.5;
  const zF = length * 0.5;

  const xr = wRear * 0.5;
  const yrBot = yCenterRear - hRear * 0.5;
  const yrTop = yCenterRear + hRear * 0.5;

  const xf = wFront * 0.5;
  const yfBot = yCenterFront - hFront * 0.5;
  const yfTop = yCenterFront + hFront * 0.5;

  const p = {
    rBL: [-xr, yrBot, zR],
    rBR: [xr, yrBot, zR],
    rTL: [-xr * 0.86, yrTop, zR],
    rTR: [xr * 0.86, yrTop, zR],
    fBL: [-xf, yfBot, zF],
    fBR: [xf, yfBot, zF],
    fTL: [-xf * 0.84, yfTop, zF],
    fTR: [xf * 0.84, yfTop, zF],
  };

  const positions: number[] = [];
  const uvs: number[] = [];
  const pushQuad = (a: number[], b: number[], c: number[], d: number[]) => {
    positions.push(...a, ...b, ...c, ...a, ...c, ...d);
    uvs.push(0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1);
  };

  pushQuad(p.rTL, p.fTL, p.fTR, p.rTR);
  pushQuad(p.rBR, p.fBR, p.fBL, p.rBL);
  pushQuad(p.rBR, p.rTR, p.fTR, p.fBR);
  pushQuad(p.fBL, p.fTL, p.rTL, p.rBL);
  pushQuad(p.fBL, p.fBR, p.fTR, p.fTL);
  pushQuad(p.rBR, p.rBL, p.rTL, p.rTR);

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geom.computeVertexNormals();
  return geom;
}

/**
 * Unified 3D F1 Car Mesh:
 * - Supports high-detail Sketchfab McLaren MCL39 `.glb` (with steerable/spinning front wheels & reduced hubs)
 * - Also builds a sculpted, lightweight (~2,200 vert) multi-element F1 chassis for custom team liveries and
 *   AI Racing Opponents so 10-car races run at locked 60–120 FPS with distinct team colors & animated DRS/wheels!
 */
export class F1CarMesh {
  public readonly group = new THREE.Group();
  public readonly smokeGroup = new THREE.Group();

  private readonly isGhost: boolean;
  private useExternalGlb: boolean;
  private activeGlbUrl: string | null = null;
  private loadRequestSeq = 0;
  private readonly chassisGroup = new THREE.Group();
  private readonly drsFlapPivot = new THREE.Group();
  private readonly primaryBodyMat: THREE.MeshStandardMaterial;
  private readonly accentBodyMat: THREE.MeshStandardMaterial;
  private readonly steerPivotFL = new THREE.Group();
  private readonly steerPivotFR = new THREE.Group();
  private readonly spinGroupFL = new THREE.Group();
  private readonly spinGroupFR = new THREE.Group();
  private readonly spinGroupRL = new THREE.Group();
  private readonly spinGroupRR = new THREE.Group();
  private readonly proceduralWheelGroups: THREE.Object3D[] = [];

  private externalModelRoot: THREE.Group | null = null;
  private glbChassisPivot: THREE.Group | null = null;
  private glbSteerFL: THREE.Group | null = null;
  private glbSteerFR: THREE.Group | null = null;
  private glbSpinFL: THREE.Group | null = null;
  private glbSpinFR: THREE.Group | null = null;
  private glbSpinRear: THREE.Group | null = null;

  private readonly compoundStripeMaterial: THREE.MeshBasicMaterial;
  private currentCompound: TireCompoundId = 'SOFT';

  private readonly smokePool: SmokeParticle[] = [];
  private smokeSpawnAccumulator = 0;
  private pulseClock = 0;

  private readonly tempWorldFL = new THREE.Vector3();
  private readonly tempWorldFR = new THREE.Vector3();

  constructor(options?: F1CarMeshOptions) {
    this.isGhost = options?.isGhost ?? false;
    this.useExternalGlb = options?.useExternalGlb ?? true;
    const primaryHex = options?.primaryColorHex ?? '#ff7a00';
    const accentHex = options?.accentColorHex ?? '#00b5cc';

    this.primaryBodyMat = new THREE.MeshStandardMaterial({
      color: this.isGhost ? '#7dd3fc' : primaryHex,
      roughness: 0.27,
      metalness: 0.24,
    });
    this.accentBodyMat = new THREE.MeshStandardMaterial({
      color: this.isGhost ? '#38bdf8' : accentHex,
      roughness: 0.32,
      metalness: 0.2,
    });

    this.compoundStripeMaterial = new THREE.MeshBasicMaterial({
      color: this.isGhost ? '#38bdf8' : TIRE_COMPOUNDS.SOFT.colorHex,
      side: THREE.DoubleSide,
      transparent: this.isGhost,
      opacity: this.isGhost ? 0.55 : 1.0,
      depthWrite: !this.isGhost,
    });

    this.buildSculptedTeamCar();
    this.group.add(this.chassisGroup);

    if (this.isGhost) {
      this.applyGhostHologramStyle(this.group);
    } else if (options?.enableSmoke ?? true) {
      this.initSmokePool(24);
    }

    if (this.useExternalGlb) {
      const initialUrl = options?.glbUrl ?? '/models/mcl39.glb?v=2';
      void this.tryLoadExternalGlb(initialUrl);
    }
  }

  /**
   * Switches between any of the 4 normalized 5.48m `.glb` F1 models (`w11.glb`, `mcl39.glb`, `rb19.glb`, `sf24.glb`)
   * or fallback sculpted livery dynamically.
   */
  public applyLiveryConfig(
    primaryHex: string,
    accentHex: string,
    preferExternalGlb: boolean,
    glbUrl = '/models/mcl39.glb?v=2'
  ): void {
    if (!this.isGhost) {
      this.primaryBodyMat.color.set(primaryHex);
      this.accentBodyMat.color.set(accentHex);
    }
    this.useExternalGlb = preferExternalGlb;

    if (preferExternalGlb) {
      if (this.externalModelRoot && this.activeGlbUrl === glbUrl) {
        this.externalModelRoot.visible = true;
        this.chassisGroup.visible = false;
        this.proceduralWheelGroups.forEach((wg) => (wg.visible = false));
      } else {
        void this.tryLoadExternalGlb(glbUrl);
      }
    } else {
      if (this.externalModelRoot) {
        this.externalModelRoot.visible = false;
      }
      this.chassisGroup.visible = true;
      this.proceduralWheelGroups.forEach((wg) => (wg.visible = true));
    }
  }

  public async tryLoadExternalGlb(url: string, skipHeadCheck = false): Promise<boolean> {
    const seq = ++this.loadRequestSeq;
    const gltf = await loadCachedGltf(url, skipHeadCheck);
    if (!gltf || seq !== this.loadRequestSeq) return false;
    this.activeGlbUrl = url;
    this.attachAndRigExternalGltf(gltf.scene);
    return true;
  }

  private attachAndRigExternalGltf(sourceScene: THREE.Group): void {
    if (this.externalModelRoot) {
      this.group.remove(this.externalModelRoot);
      this.externalModelRoot = null;
    }
    this.glbChassisPivot = null;
    this.glbSteerFL = null;
    this.glbSteerFR = null;
    this.glbSpinFL = null;
    this.glbSpinFR = null;
    this.glbSpinRear = null;

    const modelClone = sourceScene.clone(true);
    modelClone.updateMatrixWorld(true);

    const initialBox = new THREE.Box3().setFromObject(modelClone);
    const initialSize = initialBox.getSize(new THREE.Vector3());
    if (initialSize.x > initialSize.z * 1.25) {
      modelClone.rotation.y = Math.PI * 0.5;
      modelClone.updateMatrixWorld(true);
    }

    const orientedBox = new THREE.Box3().setFromObject(modelClone);
    const orientedSize = orientedBox.getSize(new THREE.Vector3());
    const uniformScale = 5.48 / Math.max(0.1, orientedSize.z, orientedSize.x);
    modelClone.scale.multiplyScalar(uniformScale);
    modelClone.updateMatrixWorld(true);

    const scaledBox = new THREE.Box3().setFromObject(modelClone);
    const scaledCenter = scaledBox.getCenter(new THREE.Vector3());
    const offset = new THREE.Vector3(-scaledCenter.x, -scaledBox.min.y, -scaledCenter.z);

    const rootHolder = new THREE.Group();
    const chassisHolder = new THREE.Group();
    rootHolder.add(chassisHolder);

    const extractedMeshes: THREE.Object3D[] = [];
    modelClone.traverse((child) => {
      if (child.parent === modelClone) {
        extractedMeshes.push(child);
      }
    });

    let frontWheelLObj: THREE.Object3D | null = null;
    let frontWheelRObj: THREE.Object3D | null = null;
    let windletLObj: THREE.Object3D | null = null;
    let windletRObj: THREE.Object3D | null = null;
    let rearWheelObj: THREE.Object3D | null = null;

    for (const part of extractedMeshes) {
      const lname = part.name.toLowerCase();
      modelClone.remove(part);
      part.scale.multiplyScalar(uniformScale);
      part.position.multiplyScalar(uniformScale).add(offset);
      part.updateMatrixWorld(true);

      if (lname.includes('front_tire_l')) {
        frontWheelLObj = part;
      } else if (lname.includes('front_tire_r')) {
        frontWheelRObj = part;
      } else if (lname.includes('front_wheel_windlet_l')) {
        windletLObj = part;
      } else if (lname.includes('front_wheel_windlet_r')) {
        windletRObj = part;
      } else if (lname.includes('rear_tire')) {
        rearWheelObj = part;
      } else {
        chassisHolder.add(part);
      }
    }

    if (frontWheelLObj) {
      const c = new THREE.Box3().setFromObject(frontWheelLObj).getCenter(new THREE.Vector3());
      const steerG = new THREE.Group();
      steerG.position.copy(c);
      const spinG = new THREE.Group();
      frontWheelLObj.position.sub(c);
      spinG.add(frontWheelLObj);
      steerG.add(spinG);
      if (windletLObj) {
        windletLObj.position.sub(c);
        steerG.add(windletLObj);
      }
      rootHolder.add(steerG);
      this.glbSteerFL = steerG;
      this.glbSpinFL = spinG;
    }

    if (frontWheelRObj) {
      const c = new THREE.Box3().setFromObject(frontWheelRObj).getCenter(new THREE.Vector3());
      const steerG = new THREE.Group();
      steerG.position.copy(c);
      const spinG = new THREE.Group();
      frontWheelRObj.position.sub(c);
      spinG.add(frontWheelRObj);
      steerG.add(spinG);
      if (windletRObj) {
        windletRObj.position.sub(c);
        steerG.add(windletRObj);
      }
      rootHolder.add(steerG);
      this.glbSteerFR = steerG;
      this.glbSpinFR = spinG;
    }

    if (rearWheelObj) {
      const c = new THREE.Box3().setFromObject(rearWheelObj).getCenter(new THREE.Vector3());
      const spinG = new THREE.Group();
      spinG.position.copy(c);
      rearWheelObj.position.sub(c);
      spinG.add(rearWheelObj);
      rootHolder.add(spinG);
      this.glbSpinRear = spinG;
    }

    rootHolder.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      obj.castShadow = !this.isGhost;
      obj.receiveShadow = !this.isGhost;
    });

    if (this.isGhost) {
      this.applyGhostHologramStyle(rootHolder);
    }

    this.externalModelRoot = rootHolder;
    this.glbChassisPivot = chassisHolder;
    this.group.add(rootHolder);

    if (this.useExternalGlb) {
      rootHolder.visible = true;
      this.chassisGroup.visible = false;
      for (const wg of this.proceduralWheelGroups) {
        wg.visible = false;
      }
    } else {
      rootHolder.visible = false;
    }
  }

  private buildSculptedTeamCar(): void {
    const carbonMat = new THREE.MeshStandardMaterial({
      color: '#14171f',
      roughness: 0.5,
      metalness: 0.28,
    });
    const titaniumMat = new THREE.MeshStandardMaterial({
      color: '#202632',
      roughness: 0.35,
      metalness: 0.72,
    });
    const rimMat = new THREE.MeshStandardMaterial({
      color: '#252b38',
      roughness: 0.38,
      metalness: 0.65,
    });
    const hubNutMat = new THREE.MeshStandardMaterial({
      color: '#0e1218',
      roughness: 0.3,
      metalness: 0.8,
    });

    // Underfloor & Diffuser
    const floor = new THREE.Mesh(
      createTaperedSectionGeometry(1.60, 0.045, 0.075, 1.88, 0.04, 0.075, 4.15),
      carbonMat
    );
    floor.position.set(0, 0, -0.16);
    floor.castShadow = !this.isGhost;
    this.chassisGroup.add(floor);

    // Monocoque & Tapered Nosecone
    const monocoque = new THREE.Mesh(
      createTaperedSectionGeometry(0.64, 0.42, 0.33, 0.52, 0.35, 0.34, 1.72),
      this.primaryBodyMat
    );
    monocoque.position.set(0, 0, 0.08);
    monocoque.castShadow = !this.isGhost;
    this.chassisGroup.add(monocoque);

    const noseCone = new THREE.Mesh(
      createTaperedSectionGeometry(0.48, 0.27, 0.36, 0.21, 0.09, 0.17, 1.78),
      this.primaryBodyMat
    );
    noseCone.position.set(0, 0, 1.78);
    noseCone.castShadow = !this.isGhost;
    this.chassisGroup.add(noseCone);

    // Undercut Sidepods + Coke-Bottle Engine Cover
    for (const side of [-1, 1]) {
      const sp = new THREE.Mesh(
        createTaperedSectionGeometry(0.24, 0.20, 0.21, 0.48, 0.35, 0.30, 1.92),
        this.primaryBodyMat
      );
      sp.position.set(side * 0.45, 0, -0.24);
      sp.rotation.y = side * 0.07;
      sp.castShadow = !this.isGhost;
      this.chassisGroup.add(sp);

      const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.07, 1.35), this.accentBodyMat);
      stripe.position.set(side * 0.58, 0.31, -0.05);
      this.chassisGroup.add(stripe);
    }

    const engineSpine = new THREE.Mesh(
      createTaperedSectionGeometry(0.16, 0.22, 0.34, 0.44, 0.42, 0.54, 1.74),
      carbonMat
    );
    engineSpine.position.set(0, 0, -1.06);
    const sharkFin = new THREE.Mesh(new THREE.BoxGeometry(0.032, 0.32, 1.18), this.accentBodyMat);
    sharkFin.position.set(0, 0.72, -1.30);
    this.chassisGroup.add(engineSpine, sharkFin);

    // Cockpit Helmet & Halo
    const helmet = new THREE.Mesh(new THREE.SphereGeometry(0.145, 12, 10), this.accentBodyMat);
    helmet.position.set(0, 0.60, 0.05);
    const haloHoop = new THREE.Mesh(
      new THREE.TorusGeometry(0.34, 0.025, 8, 18, Math.PI * 1.15),
      titaniumMat
    );
    haloHoop.rotation.x = Math.PI * 0.5 + 0.11;
    haloHoop.rotation.z = -Math.PI * 0.08;
    haloHoop.position.set(0, 0.70, 0.16);
    const haloPillar = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.028, 0.28, 8), titaniumMat);
    haloPillar.position.set(0, 0.60, 0.48);
    haloPillar.rotation.x = -0.45;
    this.chassisGroup.add(helmet, haloHoop, haloPillar);

    // Swept Front Wing
    const fwGroup = new THREE.Group();
    fwGroup.position.set(0, 0.105, 2.54);
    const fwMain = new THREE.Mesh(new THREE.BoxGeometry(1.94, 0.032, 0.28), carbonMat);
    const fwFlap = new THREE.Mesh(new THREE.BoxGeometry(1.88, 0.025, 0.18), this.accentBodyMat);
    fwFlap.position.set(0, 0.045, -0.09);
    fwFlap.rotation.x = 0.22;
    fwGroup.add(fwMain, fwFlap);
    for (const side of [-1, 1]) {
      const ep = new THREE.Mesh(new THREE.BoxGeometry(0.034, 0.24, 0.46), this.primaryBodyMat);
      ep.position.set(side * 0.97, 0.11, -0.05);
      fwGroup.add(ep);
    }
    this.chassisGroup.add(fwGroup);

    // Rear Wing with Hinged DRS Flap
    const rwGroup = new THREE.Group();
    rwGroup.position.set(0, 0, -2.22);
    const rwPylon = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.54, 0.24), carbonMat);
    rwPylon.position.set(0, 0.54, 0.08);
    const rwMain = new THREE.Mesh(new THREE.BoxGeometry(1.06, 0.038, 0.25), carbonMat);
    rwMain.position.set(0, 0.76, 0.04);
    rwMain.rotation.x = 0.14;

    this.drsFlapPivot.position.set(0, 0.895, -0.06);
    const drsMesh = new THREE.Mesh(new THREE.BoxGeometry(1.04, 0.03, 0.22), this.accentBodyMat);
    drsMesh.position.set(0, 0, 0.09);
    this.drsFlapPivot.add(drsMesh);
    this.drsFlapPivot.rotation.x = 0.44;
    rwGroup.add(rwPylon, rwMain, this.drsFlapPivot);

    for (const side of [-1, 1]) {
      const rwEp = new THREE.Mesh(new THREE.BoxGeometry(0.036, 0.62, 0.44), this.primaryBodyMat);
      rwEp.position.set(side * 0.54, 0.68, 0);
      rwGroup.add(rwEp);
    }
    this.chassisGroup.add(rwGroup);

    // 4 Proportional Wheels (0.36m radius, aligned 18" rim, brake assembly & reduced 0.036m center hub)
    const makeWheelUnit = (width: number, spinTarget: THREE.Group, wheelHolder: THREE.Group) => {
      const tireGeom = new THREE.CylinderGeometry(WHEEL_RADIUS_M, WHEEL_RADIUS_M, width, 20);
      tireGeom.rotateZ(Math.PI * 0.5);
      const tireMesh = new THREE.Mesh(tireGeom, carbonMat);
      tireMesh.castShadow = !this.isGhost;
      spinTarget.add(tireMesh);

      const rimGeom = new THREE.CylinderGeometry(0.228, 0.228, width + 0.006, 16);
      rimGeom.rotateZ(Math.PI * 0.5);
      spinTarget.add(new THREE.Mesh(rimGeom, rimMat));

      const hubGeom = new THREE.CylinderGeometry(0.036, 0.038, width + 0.014, 12);
      hubGeom.rotateZ(Math.PI * 0.5);
      spinTarget.add(new THREE.Mesh(hubGeom, hubNutMat));

      for (const s of [-1, 1]) {
        const ringGeom = new THREE.RingGeometry(0.256, 0.292, 20);
        ringGeom.rotateY(Math.PI * 0.5);
        const ring = new THREE.Mesh(ringGeom, this.compoundStripeMaterial);
        ring.position.x = s * (width * 0.5 + 0.005);
        spinTarget.add(ring);
      }

      const brakeGeom = new THREE.CylinderGeometry(0.168, 0.168, width * 0.55, 14);
      brakeGeom.rotateZ(Math.PI * 0.5);
      wheelHolder.add(new THREE.Mesh(brakeGeom, titaniumMat));
      wheelHolder.add(spinTarget);
    };

    this.steerPivotFL.position.set(0.87, WHEEL_RADIUS_M, 1.58);
    makeWheelUnit(0.34, this.spinGroupFL, this.steerPivotFL);

    this.steerPivotFR.position.set(-0.87, WHEEL_RADIUS_M, 1.58);
    makeWheelUnit(0.34, this.spinGroupFR, this.steerPivotFR);

    const rearL = new THREE.Group();
    rearL.position.set(0.88, WHEEL_RADIUS_M, -1.70);
    makeWheelUnit(0.42, this.spinGroupRL, rearL);

    const rearR = new THREE.Group();
    rearR.position.set(-0.88, WHEEL_RADIUS_M, -1.70);
    makeWheelUnit(0.42, this.spinGroupRR, rearR);

    this.group.add(this.steerPivotFL, this.steerPivotFR, rearL, rearR);
    this.proceduralWheelGroups.push(this.steerPivotFL, this.steerPivotFR, rearL, rearR);
  }

  private applyGhostHologramStyle(targetRoot: THREE.Object3D): void {
    this.group.renderOrder = 2;
    targetRoot.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      obj.castShadow = false;
      obj.receiveShadow = false;
      obj.material = Array.isArray(obj.material)
        ? obj.material.map((m) => this.makeGhostMaterial(m))
        : this.makeGhostMaterial(obj.material);
    });
  }

  private makeGhostMaterial(mat: THREE.Material): THREE.Material {
    const cloned = mat.clone();
    cloned.transparent = true;
    cloned.opacity = 0.34;
    cloned.depthWrite = false;
    if (cloned instanceof THREE.MeshStandardMaterial) {
      cloned.emissive = new THREE.Color('#38bdf8');
      cloned.emissiveIntensity = 0.42;
      cloned.roughness = 0.25;
    }
    return cloned;
  }

  private initSmokePool(count: number): void {
    const geom = new THREE.SphereGeometry(0.28, 7, 6);
    for (let i = 0; i < count; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: '#e2e8f0',
        transparent: true,
        opacity: 0,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(geom, mat);
      mesh.visible = false;
      this.smokeGroup.add(mesh);
      this.smokePool.push({
        mesh,
        material: mat,
        velocity: new THREE.Vector3(),
        age: 0,
        maxAge: 0.55,
        active: false,
      });
    }
  }

  private spawnSmokePuff(origin: THREE.Vector3, carVel: THREE.Vector3, intensity: number): void {
    const slot = this.smokePool.find((p) => !p.active);
    if (!slot) return;

    slot.active = true;
    slot.age = 0;
    slot.maxAge = 0.42 + 0.22 * intensity;
    slot.mesh.visible = true;
    slot.mesh.position.set(
      origin.x + (Math.random() - 0.5) * 0.18,
      0.14,
      origin.z + (Math.random() - 0.5) * 0.18
    );
    slot.mesh.scale.setScalar(0.65 + 0.45 * intensity);
    slot.velocity.set(
      carVel.x * 0.25 + (Math.random() - 0.5) * 2.2,
      1.35 + Math.random() * 1.1,
      carVel.z * 0.25 + (Math.random() - 0.5) * 2.2
    );
    slot.material.opacity = Math.min(0.62, 0.25 + 0.42 * intensity);
  }

  public syncFromCarState(
    car: CarState,
    interpPos: THREE.Vector3,
    interpHeading: number,
    frameDt: number
  ): void {
    this.pulseClock += frameDt;

    this.group.position.set(interpPos.x, interpPos.y + car.verticalOffset, interpPos.z);
    this.group.rotation.y = interpHeading;

    const rumbleJitter =
      car.speedKmh > 25
        ? car.surface === 'GRAVEL'
          ? Math.sin(this.pulseClock * 72) * 0.0085
          : car.isOnCurb
            ? Math.sin(this.pulseClock * 58) * 0.0042
            : 0
        : 0;

    if (this.glbChassisPivot) {
      this.glbChassisPivot.rotation.x = car.pitchAngle + rumbleJitter;
      this.glbChassisPivot.rotation.z = car.rollAngle;
    }
    if (this.glbSteerFL) this.glbSteerFL.rotation.y = car.steerAngle;
    if (this.glbSteerFR) this.glbSteerFR.rotation.y = car.steerAngle;
    if (this.glbSpinFL) this.glbSpinFL.rotation.x = car.frontWheelSpin;
    if (this.glbSpinFR) this.glbSpinFR.rotation.x = car.frontWheelSpin;
    if (this.glbSpinRear) this.glbSpinRear.rotation.x = car.rearWheelSpin;

    this.chassisGroup.rotation.x = car.pitchAngle + rumbleJitter;
    this.chassisGroup.rotation.z = car.rollAngle;
    this.drsFlapPivot.rotation.x = THREE.MathUtils.lerp(0.44, 0.02, car.drsFlapOpen);
    this.steerPivotFL.rotation.y = car.steerAngle;
    this.steerPivotFR.rotation.y = car.steerAngle;
    this.spinGroupFL.rotation.x = car.frontWheelSpin;
    this.spinGroupFR.rotation.x = car.frontWheelSpin;
    this.spinGroupRL.rotation.x = car.rearWheelSpin;
    this.spinGroupRR.rotation.x = car.rearWheelSpin;

    if (!this.isGhost && car.tire.compound !== this.currentCompound) {
      this.currentCompound = car.tire.compound;
      this.compoundStripeMaterial.color.set(TIRE_COMPOUNDS[this.currentCompound].colorHex);
    }

    if (this.isGhost || this.smokePool.length === 0) return;

    if (car.isBrakingLockup && car.speedKmh > 35) {
      this.smokeSpawnAccumulator += frameDt * (28 + 26 * car.lockupIntensity);
      if (this.smokeSpawnAccumulator >= 1) {
        this.smokeSpawnAccumulator = 0;
        const flRef = this.useExternalGlb && this.glbSteerFL ? this.glbSteerFL : this.steerPivotFL;
        const frRef = this.useExternalGlb && this.glbSteerFR ? this.glbSteerFR : this.steerPivotFR;
        flRef.getWorldPosition(this.tempWorldFL);
        frRef.getWorldPosition(this.tempWorldFR);
        this.spawnSmokePuff(this.tempWorldFL, car.velocity, car.lockupIntensity);
        this.spawnSmokePuff(this.tempWorldFR, car.velocity, car.lockupIntensity);
      }
    } else {
      this.smokeSpawnAccumulator = 0;
    }

    for (const p of this.smokePool) {
      if (!p.active) continue;
      p.age += frameDt;
      if (p.age >= p.maxAge) {
        p.active = false;
        p.mesh.visible = false;
        continue;
      }
      const progress = p.age / p.maxAge;
      p.mesh.position.addScaledVector(p.velocity, frameDt);
      p.mesh.scale.addScalar(frameDt * 2.6);
      p.material.opacity = (1 - progress) * 0.48;
    }
  }

  public syncGhostPose(
    x: number,
    z: number,
    heading: number,
    steerAngle: number,
    drsFlapOpen: number,
    pitchAngle: number,
    rollAngle: number,
    wheelSpin: number
  ): void {
    this.group.position.set(x, 0, z);
    this.group.rotation.y = heading;

    if (this.glbChassisPivot) {
      this.glbChassisPivot.rotation.x = pitchAngle;
      this.glbChassisPivot.rotation.z = rollAngle;
    }
    if (this.glbSteerFL) this.glbSteerFL.rotation.y = steerAngle;
    if (this.glbSteerFR) this.glbSteerFR.rotation.y = steerAngle;
    if (this.glbSpinFL) this.glbSpinFL.rotation.x = wheelSpin;
    if (this.glbSpinFR) this.glbSpinFR.rotation.x = wheelSpin;
    if (this.glbSpinRear) this.glbSpinRear.rotation.x = wheelSpin;

    this.chassisGroup.rotation.x = pitchAngle;
    this.chassisGroup.rotation.z = rollAngle;
    this.drsFlapPivot.rotation.x = THREE.MathUtils.lerp(0.44, 0.02, drsFlapOpen);
    this.steerPivotFL.rotation.y = steerAngle;
    this.steerPivotFR.rotation.y = steerAngle;
    this.spinGroupFL.rotation.x = wheelSpin;
    this.spinGroupFR.rotation.x = wheelSpin;
    this.spinGroupRL.rotation.x = wheelSpin;
    this.spinGroupRR.rotation.x = wheelSpin;
  }
}
