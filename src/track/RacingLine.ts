import * as THREE from 'three';
import { BASE_TIRE_MU } from '../physics/VehiclePhysics';
import { TrackNode } from '../types';

const REAL_MONZA_LENGTH_M = 5793.0;
const SPLINE_SAMPLE_COUNT = 3200; // ~1.81m spacing along 5.793 km Monza for ultra-smooth curvature & color gradients
const LINE_RIBBON_HALF_WIDTH_M = 0.58;
const LINE_SURFACE_Y_M = 0.038; // Elevated cleanly above y=0 asphalt + polygonOffset to prevent z-fighting
const CAR_SAFE_EDGE_MARGIN_M = 1.12; // Keeps racing line strictly inside the 11.2m-12.0m track boundaries

export type CornerDirection = 'LEFT' | 'RIGHT';
export type RacingLineColorState = 'GREEN' | 'YELLOW' | 'RED';

export interface TrackRelativeAnchor {
  /** Scene arc-length coordinate along Monza centerline [0, totalLength). */
  s: number;
  /** Normalized lap progress [0, 1). */
  normalizedProgress: number;
  /** Equivalent distance on the real 5.793 km Autodromo Nazionale Monza circuit. */
  realCircuitMeters: number;
  /** Lateral offset along node.normal in meters (< 0 = Left side, > 0 = Right side). */
  lateralOffset: number;
  /** Computed 3D world position aligned to the road surface. */
  worldPosition: THREE.Vector3;
}

export interface MonzaCornerReference {
  turnNumber: number;
  turnLabel: string;
  cornerName: string;
  complexName: string;
  direction: CornerDirection;
  characteristics: string;
  turnIn: TrackRelativeAnchor;
  apex: TrackRelativeAnchor;
  exit: TrackRelativeAnchor;
}

interface RawControlWaypoint {
  s: number;
  offset: number;
}

interface RawCornerSpec {
  turnNumber: number;
  turnLabel: string;
  cornerName: string;
  complexName: string;
  direction: CornerDirection;
  characteristics: string;
  turnIn: RawControlWaypoint;
  apex: RawControlWaypoint;
  exit: RawControlWaypoint;
}

/**
 * Corner-specific Turn-In, Apex, and Exit definitions in track-relative (s, lateralOffset) space
 * calibrated directly against `TrackBuilder.ts` 1:1 Monza geometry (`totalLength = 5793.0m`, clockwise,
 * `trackWidth = 12.0m` on Rettifilo straight and `11.2m` on main circuit):
 * - `offset < 0` = Left side of track; `offset > 0` = Right side of track.
 */
const RAW_MONZA_CORNER_SPECS: readonly RawCornerSpec[] = [
  {
    turnNumber: 1,
    turnLabel: 'T1',
    cornerName: 'Prima Variante (Entry)',
    complexName: 'Variante del Rettifilo',
    direction: 'RIGHT',
    characteristics: 'Hard braking from far left outside, controlled right inside kerb apex',
    turnIn: { s: 1008.0, offset: -4.55 },
    apex: { s: 1050.0, offset: 4.62 },
    exit: { s: 1071.5, offset: 0.85 },
  },
  {
    turnNumber: 2,
    turnLabel: 'T2',
    cornerName: 'Prima Variante (Exit)',
    complexName: 'Variante del Rettifilo',
    direction: 'LEFT',
    characteristics: 'Tight right-to-left chicane switchback prioritizing straight-line exit traction',
    turnIn: { s: 1071.5, offset: 0.85 },
    apex: { s: 1093.5, offset: -4.62 },
    exit: { s: 1152.0, offset: 4.45 },
  },
  {
    turnNumber: 3,
    turnLabel: 'T3',
    cornerName: 'Curva Grande (Biassono)',
    complexName: 'Curva Grande',
    direction: 'RIGHT',
    characteristics: 'Long 385m flat-out sweeping right-hander hugging the inside right arc smoothly',
    turnIn: { s: 1425.0, offset: -4.45 },
    apex: { s: 1633.0, offset: 4.55 },
    exit: { s: 1838.0, offset: -4.48 },
  },
  {
    turnNumber: 4,
    turnLabel: 'T4',
    cornerName: 'Variante della Roggia (Entry)',
    complexName: 'Variante della Roggia',
    direction: 'LEFT',
    characteristics: 'Heavy braking along right outside into crisp left-hand chicane entry apex',
    turnIn: { s: 2210.0, offset: 4.50 },
    apex: { s: 2252.0, offset: -4.60 },
    exit: { s: 2273.5, offset: -0.75 },
  },
  {
    turnNumber: 5,
    turnLabel: 'T5',
    cornerName: 'Variante della Roggia (Exit)',
    complexName: 'Variante della Roggia',
    direction: 'RIGHT',
    characteristics: 'Immediate left-to-right switchback opening steering onto the Lesmo approach chute',
    turnIn: { s: 2273.5, offset: -0.75 },
    apex: { s: 2295.5, offset: 4.60 },
    exit: { s: 2358.0, offset: -4.48 },
  },
  {
    turnNumber: 6,
    turnLabel: 'T6',
    cornerName: 'Curva di Lesmo 1',
    complexName: 'Curve di Lesmo',
    direction: 'RIGHT',
    characteristics: 'Medium-speed ~90-deg right-hander with late apex and full exit width usage',
    turnIn: { s: 2595.0, offset: -4.48 },
    apex: { s: 2672.0, offset: 4.56 },
    exit: { s: 2748.0, offset: -4.48 },
  },
  {
    turnNumber: 7,
    turnLabel: 'T7',
    cornerName: 'Curva di Lesmo 2',
    complexName: 'Curve di Lesmo',
    direction: 'RIGHT',
    characteristics: 'Sharper medium-speed right-hander maximizing exit momentum onto Serraglio straight',
    turnIn: { s: 2948.0, offset: -4.48 },
    apex: { s: 3002.0, offset: 4.58 },
    exit: { s: 3068.0, offset: -4.48 },
  },
  {
    turnNumber: 8,
    turnLabel: 'T8',
    cornerName: 'Variante Ascari (Entry)',
    complexName: 'Variante Ascari',
    direction: 'LEFT',
    characteristics: 'Committed braking from right outside across left entry kerb',
    turnIn: { s: 4012.0, offset: 4.50 },
    apex: { s: 4062.0, offset: -4.56 },
    exit: { s: 4100.0, offset: -0.20 },
  },
  {
    turnNumber: 9,
    turnLabel: 'T9',
    cornerName: 'Variante Ascari (Mid)',
    complexName: 'Variante Ascari',
    direction: 'RIGHT',
    characteristics: 'Sweeping right-hand middle arc building throttle toward flat-out exit',
    turnIn: { s: 4100.0, offset: -0.20 },
    apex: { s: 4145.0, offset: 4.55 },
    exit: { s: 4198.0, offset: 0.85 },
  },
  {
    turnNumber: 10,
    turnLabel: 'T10',
    cornerName: 'Variante Ascari (Exit)',
    complexName: 'Variante Ascari',
    direction: 'LEFT',
    characteristics: 'Flat-out left-hand exit apex unwinding across right exit kerb onto Back Straight',
    turnIn: { s: 4198.0, offset: 0.85 },
    apex: { s: 4251.0, offset: -4.56 },
    exit: { s: 4332.0, offset: 4.48 },
  },
  {
    turnNumber: 11,
    turnLabel: 'T11',
    cornerName: 'Curva Alboreto (Parabolica)',
    complexName: 'Parabolica',
    direction: 'RIGHT',
    characteristics: '180-deg opening-radius right-hander with tight entry apex and wide progressive exit',
    turnIn: { s: 5215.0, offset: -4.50 },
    apex: { s: 5335.0, offset: 4.55 },
    exit: { s: 5585.0, offset: -4.75 },
  },
];

const MONZA_CONTROL_WAYPOINTS: readonly RawControlWaypoint[] = [
  // Main Rettifilo Straight (12.0m wide): hold left-outside setup past Start/Finish & Speed Trap into T1 braking
  { s: 60.0, offset: -4.78 },
  { s: 360.0, offset: -4.80 },
  { s: 680.0, offset: -4.80 },
  { s: 930.0, offset: -4.72 },

  // T1-T2: Variante del Rettifilo (Right -> Left chicane)
  { s: 1008.0, offset: -4.55 },
  { s: 1050.0, offset: 4.62 },
  { s: 1071.5, offset: 0.85 },
  { s: 1093.5, offset: -4.62 },
  { s: 1152.0, offset: 4.45 },

  // Post-T2 alignment -> T3 Curva Grande (385m sweeping right-hander)
  { s: 1275.0, offset: -3.60 },
  { s: 1425.0, offset: -4.45 },
  { s: 1633.0, offset: 4.55 },
  { s: 1838.0, offset: -4.48 },

  // Roggia Straight: smooth cross from left exit of Curva Grande to right outside before T4 braking
  { s: 1985.0, offset: 0.65 },
  { s: 2135.0, offset: 4.48 },
  { s: 2210.0, offset: 4.50 },

  // T4-T5: Variante della Roggia (Left -> Right chicane)
  { s: 2252.0, offset: -4.60 },
  { s: 2273.5, offset: -0.75 },
  { s: 2295.5, offset: 4.60 },
  { s: 2358.0, offset: -4.48 },

  // Approach & T6 Lesmo 1 -> Straight ENE Chute (DRS Det 1) -> T7 Lesmo 2
  { s: 2480.0, offset: -4.48 },
  { s: 2595.0, offset: -4.48 },
  { s: 2672.0, offset: 4.56 },
  { s: 2748.0, offset: -4.48 },
  { s: 2855.0, offset: -4.48 },
  { s: 2948.0, offset: -4.48 },
  { s: 3002.0, offset: 4.58 },
  { s: 3068.0, offset: -4.48 },

  // Curva del Serraglio (DRS Zone 1): hug gentle flat-out left bend, then set up right for Ascari braking
  { s: 3250.0, offset: -4.35 },
  { s: 3425.0, offset: -4.10 },
  { s: 3640.0, offset: 1.55 },
  { s: 3840.0, offset: 4.48 },
  { s: 4012.0, offset: 4.50 },

  // T8-T9-T10: Variante Ascari (Left -> Sweeping Right -> Left)
  { s: 4062.0, offset: -4.56 },
  { s: 4100.0, offset: -0.20 },
  { s: 4145.0, offset: 4.55 },
  { s: 4198.0, offset: 0.85 },
  { s: 4251.0, offset: -4.56 },
  { s: 4332.0, offset: 4.48 },

  // Sector 3 Back Straight: smooth cross from right exit to left outside before Parabolica
  { s: 4580.0, offset: 1.15 },
  { s: 4860.0, offset: -4.40 },
  { s: 5110.0, offset: -4.50 },

  // T11: Curva Alboreto / Parabolica (180-deg opening-radius curve onto Main Straight)
  { s: 5215.0, offset: -4.50 },
  { s: 5335.0, offset: 4.55 },
  { s: 5460.0, offset: 3.10 },
  { s: 5585.0, offset: -4.75 },
  { s: 5710.0, offset: -4.78 },
];

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function wrapS(s: number, totalLength: number): number {
  return ((s % totalLength) + totalLength) % totalLength;
}

/**
 * Tension-controlled cubic Hermite / Catmull-Rom interpolation on non-uniform arc-length knots
 * so tightly spaced chicane apexes and long 1 km Monza straights never suffer Runge overshoot.
 */
function evaluatePeriodicCatmullRomOffset(
  waypoints: readonly RawControlWaypoint[],
  totalLength: number,
  queryS: number
): number {
  const m = waypoints.length;
  const s = wrapS(queryS, totalLength);

  let i1 = m - 1;
  for (let i = 0; i < m; i++) {
    if (waypoints[i].s <= s) {
      i1 = i;
    } else {
      break;
    }
  }
  const i2 = (i1 + 1) % m;
  const i0 = (i1 - 1 + m) % m;
  const i3 = (i1 + 2) % m;

  const s1 = waypoints[i1].s;
  const s2 = waypoints[i2].s > s1 ? waypoints[i2].s : waypoints[i2].s + totalLength;
  const sQuery = s < s1 ? s + totalLength : s;

  const ds01 = Math.max(4.0, wrapS(waypoints[i1].s - waypoints[i0].s, totalLength));
  const ds12 = Math.max(4.0, s2 - s1);
  const ds23 = Math.max(4.0, wrapS(waypoints[i3].s - waypoints[i2].s, totalLength));

  const y0 = waypoints[i0].offset;
  const y1 = waypoints[i1].offset;
  const y2 = waypoints[i2].offset;
  const y3 = waypoints[i3].offset;

  const sec01 = (y1 - y0) / ds01;
  const sec12 = (y2 - y1) / ds12;
  const sec23 = (y3 - y2) / ds23;

  let m1 = (sec01 * ds12 + sec12 * ds01) / (ds01 + ds12);
  let m2 = (sec12 * ds23 + sec23 * ds12) / (ds12 + ds23);

  if (sec01 * sec12 <= 0) {
    m1 = 0;
  } else {
    const cap1 = 2.6 * Math.min(Math.abs(sec01), Math.abs(sec12));
    m1 = clamp(m1, -cap1, cap1);
  }
  if (sec12 * sec23 <= 0) {
    m2 = 0;
  } else {
    const cap2 = 2.6 * Math.min(Math.abs(sec12), Math.abs(sec23));
    m2 = clamp(m2, -cap2, cap2);
  }

  const u = clamp((sQuery - s1) / ds12, 0, 1);
  const u2 = u * u;
  const u3 = u2 * u;

  const h00 = 2 * u3 - 3 * u2 + 1;
  const h10 = u3 - 2 * u2 + u;
  const h01 = -2 * u3 + 3 * u2;
  const h11 = u3 - u2;

  return h00 * y1 + h10 * ds12 * m1 + h01 * y2 + h11 * ds12 * m2;
}

function createRacingLineChevronTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;

  ctx.clearRect(0, 0, 128, 256);

  const grad = ctx.createLinearGradient(0, 0, 128, 0);
  grad.addColorStop(0.0, 'rgba(255,255,255,0.0)');
  grad.addColorStop(0.14, 'rgba(255,255,255,0.88)');
  grad.addColorStop(0.5, 'rgba(255,255,255,1.0)');
  grad.addColorStop(0.86, 'rgba(255,255,255,0.88)');
  grad.addColorStop(1.0, 'rgba(255,255,255,0.0)');

  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.moveTo(14, 226);
  ctx.lineTo(64, 188);
  ctx.lineTo(114, 226);
  ctx.lineTo(114, 54);
  ctx.lineTo(64, 18);
  ctx.lineTo(14, 54);
  ctx.closePath();
  ctx.fill();

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  return tex;
}

/**
 * Autodromo Nazionale Monza Formula 1 Racing Line System (5.793 km, 11.2m-12.0m width):
 * - Track-relative Catmull-Rom spline (`MONZA_CONTROL_WAYPOINTS`) + minimum-curvature corridor relaxation.
 * - Explicit Turn-In, Apex, and Exit reference points for all 11 Monza corners (`cornerReferences`).
 * - Guaranteed inside legal track boundaries across all 3,200 sampled points.
 * - Smooth 3-state Dynamic Racing Line Colors (GREEN acceleration, YELLOW approach/moderate braking, RED heavy braking).
 */
export class DynamicRacingLine {
  public readonly mesh: THREE.Mesh;
  public readonly cornerReferences: readonly MonzaCornerReference[];

  private readonly nodes: TrackNode[];
  private readonly totalLength: number;
  private readonly nodeOffsets: Float64Array;
  private readonly nodeOptimalSpeedMs: Float32Array;

  private readonly sampleS: Float32Array;
  private readonly samplePoints: THREE.Vector3[];
  private readonly sampleOffsets: Float32Array;
  private readonly sampleOptimalSpeedMs: Float32Array;
  private readonly sampleRecommendedUrgency: Float32Array;
  private readonly rawUrgencyBuffer: Float32Array;
  private readonly smoothedUrgencyBuffer: Float32Array;
  private readonly colorAttr: THREE.BufferAttribute;
  private isEnabled = true;

  constructor(nodes: TrackNode[], totalLength: number) {
    this.nodes = nodes;
    this.totalLength = totalLength;

    this.cornerReferences = RAW_MONZA_CORNER_SPECS.map((spec) => ({
      turnNumber: spec.turnNumber,
      turnLabel: spec.turnLabel,
      cornerName: spec.cornerName,
      complexName: spec.complexName,
      direction: spec.direction,
      characteristics: spec.characteristics,
      turnIn: this.createTrackAnchor(spec.turnIn.s, spec.turnIn.offset),
      apex: this.createTrackAnchor(spec.apex.s, spec.apex.offset),
      exit: this.createTrackAnchor(spec.exit.s, spec.exit.offset),
    }));

    const nNodes = nodes.length;
    this.nodeOffsets = new Float64Array(nNodes);
    const guideOffsets = new Float64Array(nNodes);
    const guideWeights = new Float64Array(nNodes);

    // Precompute whether each node is within 105m (~26 nodes) of a corner so straight-line guide weights
    // NEVER create artificial kinks at corner entry/exit, letting pure minimum-curvature open every radius!
    const nearCorner = new Uint8Array(nNodes);
    for (let i = 0; i < nNodes; i++) {
      if (Math.abs(nodes[i].curvature) >= 0.0015) {
        for (let off = -26; off <= 26; off++) {
          nearCorner[(i + off + nNodes) % nNodes] = 1;
        }
      }
    }

    for (let i = 0; i < nNodes; i++) {
      const nd = nodes[i];
      const s = nd.s;
      const maxLegalNodeOffset = nd.trackWidth * 0.5 - CAR_SAFE_EDGE_MARGIN_M;
      const rawOff = evaluatePeriodicCatmullRomOffset(MONZA_CONTROL_WAYPOINTS, totalLength, s);
      const safeGuide = clamp(rawOff, -maxLegalNodeOffset, maxLegalNodeOffset);
      guideOffsets[i] = safeGuide;
      this.nodeOffsets[i] = safeGuide;

      // Apply gentle strategic positioning ONLY on pure straights (>105m from any corner) so every single
      // corner (T1..T11) relaxes to its pure minimum-curvature trajectory without any artificial spline pinch!
      if (nearCorner[i] === 0) {
        guideWeights[i] = 0.045;
      } else {
        guideWeights[i] = 0.0;
      }
    }

    const relaxedPts: THREE.Vector3[] = nodes.map((nd, i) =>
      nd.position.clone().addScaledVector(nd.normal, this.nodeOffsets[i])
    );
    const midVec = new THREE.Vector3();
    const relVec = new THREE.Vector3();

    for (let iter = 0; iter < 280; iter++) {
      for (let i = 0; i < nNodes; i++) {
        const nd = nodes[i];
        const pPrev = relaxedPts[(i - 1 + nNodes) % nNodes];
        const pNext = relaxedPts[(i + 1 + nNodes) % nNodes];
        midVec.addVectors(pPrev, pNext).multiplyScalar(0.5);
        relVec.subVectors(midVec, nd.position);
        const minCurvLat = relVec.dot(nd.normal);

        const baseLegal = nd.trackWidth * 0.5 - CAR_SAFE_EDGE_MARGIN_M;
        const minBound = -(baseLegal + (nd.hasLeftCurb ? 0.30 : 0));
        const maxBound = baseLegal + (nd.hasRightCurb ? 0.30 : 0);
        const targetLat = THREE.MathUtils.lerp(minCurvLat, guideOffsets[i], guideWeights[i]);
        this.nodeOffsets[i] = clamp(
          THREE.MathUtils.lerp(this.nodeOffsets[i], targetLat, 0.72),
          minBound,
          maxBound
        );
      }
      for (let i = 0; i < nNodes; i++) {
        relaxedPts[i]
          .copy(nodes[i].position)
          .addScaledVector(nodes[i].normal, this.nodeOffsets[i]);
      }
    }

    const controlWorldPts: THREE.Vector3[] = [];
    for (let i = 0; i < nNodes; i += 2) {
      controlWorldPts.push(new THREE.Vector3(relaxedPts[i].x, LINE_SURFACE_Y_M, relaxedPts[i].z));
    }

    const splineCurve = new THREE.CatmullRomCurve3(controlWorldPts, true, 'centripetal', 0.5);
    const spacedPts = splineCurve.getSpacedPoints(SPLINE_SAMPLE_COUNT);
    this.sampleS = new Float32Array(SPLINE_SAMPLE_COUNT);
    this.sampleOffsets = new Float32Array(SPLINE_SAMPLE_COUNT);
    this.samplePoints = new Array<THREE.Vector3>(SPLINE_SAMPLE_COUNT);

    let searchNodeHint = 0;

    for (let k = 0; k < SPLINE_SAMPLE_COUNT; k++) {
      const pt = spacedPts[k];
      pt.y = LINE_SURFACE_Y_M;

      let bestIdx = searchNodeHint;
      let bestDistSq = Infinity;
      for (let off = -22; off <= 22; off++) {
        const idx = (searchNodeHint + off + nNodes) % nNodes;
        const dx = pt.x - nodes[idx].position.x;
        const dz = pt.z - nodes[idx].position.z;
        const dSq = dx * dx + dz * dz;
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          bestIdx = idx;
        }
      }
      searchNodeHint = bestIdx;

      const proj = this.projectPointToTrackSegment(pt, bestIdx);
      const localNode = nodes[bestIdx];
      const maxSafe = localNode.trackWidth * 0.5 - CAR_SAFE_EDGE_MARGIN_M + 0.24;
      const clampedLat = clamp(proj.lateralOffset, -maxSafe, maxSafe);
      if (Math.abs(clampedLat - proj.lateralOffset) > 1e-4) {
        pt.set(
          proj.centerX + proj.normalX * clampedLat,
          LINE_SURFACE_Y_M,
          proj.centerZ + proj.normalZ * clampedLat
        );
      }

      this.sampleS[k] = proj.trackS;
      this.sampleOffsets[k] = clampedLat;
      this.samplePoints[k] = pt;
    }

    const { optSpeed, recUrgency } = this.computeSplineVelocityAndStateProfile();
    this.sampleOptimalSpeedMs = optSpeed;
    this.sampleRecommendedUrgency = recUrgency;
    this.rawUrgencyBuffer = new Float32Array(SPLINE_SAMPLE_COUNT);
    this.smoothedUrgencyBuffer = new Float32Array(SPLINE_SAMPLE_COUNT);

    this.nodeOptimalSpeedMs = new Float32Array(nNodes);
    for (let i = 0; i < nNodes; i++) {
      const sampleIdx = this.findClosestSampleIndexByS(nodes[i].s);
      this.nodeOptimalSpeedMs[i] = this.sampleOptimalSpeedMs[sampleIdx];
    }

    const { geometry, colorAttr } = this.buildSplineRibbonGeometry();
    this.colorAttr = colorAttr;

    const material = new THREE.MeshBasicMaterial({
      map: createRacingLineChevronTexture(),
      vertexColors: true,
      transparent: true,
      opacity: 0.90,
      depthTest: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
    });

    this.mesh = new THREE.Mesh(geometry, material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 2;

    this.update(68, totalLength - 195, 1.1);
  }

  public get enabled(): boolean {
    return this.isEnabled;
  }

  public toggle(): boolean {
    this.isEnabled = !this.isEnabled;
    this.mesh.visible = this.isEnabled;
    return this.isEnabled;
  }

  public setEnabled(enabled: boolean): void {
    this.isEnabled = enabled;
    this.mesh.visible = enabled;
  }

  public getOptimalLateralOffset(nodeIndex: number): number {
    const n = this.nodeOffsets.length;
    return this.nodeOffsets[((nodeIndex % n) + n) % n];
  }

  public getOptimalSpeedMs(nodeIndex: number): number {
    const n = this.nodeOptimalSpeedMs.length;
    return this.nodeOptimalSpeedMs[((nodeIndex % n) + n) % n];
  }

  public getSampleOptimalSpeedAtS(s: number): number {
    return this.sampleOptimalSpeedMs[this.findClosestSampleIndexByS(s)];
  }

  public getSampleLateralOffsetAtS(s: number): number {
    return this.sampleOffsets[this.findClosestSampleIndexByS(s)];
  }

  public getSampledOffsets(): Readonly<Float32Array> {
    return this.sampleOffsets;
  }

  public getRecommendedColorStateAtS(s: number): RacingLineColorState {
    const idx = this.findClosestSampleIndexByS(s);
    const urgency = this.sampleRecommendedUrgency[idx];
    if (urgency >= 0.62) return 'RED';
    if (urgency >= 0.24) return 'YELLOW';
    return 'GREEN';
  }

  public findClosestSampleIndexByS(queryS: number): number {
    const targetS = wrapS(queryS, this.totalLength);
    let bestIdx = 0;
    let bestDiff = Infinity;
    for (let i = 0; i < SPLINE_SAMPLE_COUNT; i++) {
      const raw = Math.abs(this.sampleS[i] - targetS);
      const diff = Math.min(raw, this.totalLength - raw);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestIdx = i;
      }
    }
    return bestIdx;
  }

  private createTrackAnchor(sRaw: number, offsetRaw: number): TrackRelativeAnchor {
    const s = wrapS(sRaw, this.totalLength);
    const center = new THREE.Vector3();
    const normal = new THREE.Vector3();
    const localWidth = this.interpolateTrackCenterAndNormal(s, center, normal);
    const maxSafe = localWidth * 0.5 - CAR_SAFE_EDGE_MARGIN_M + 0.16;
    const lateralOffset = clamp(offsetRaw, -maxSafe, maxSafe);

    const normalizedProgress = s / this.totalLength;
    return {
      s,
      normalizedProgress,
      realCircuitMeters: Math.round(normalizedProgress * REAL_MONZA_LENGTH_M * 10) / 10,
      lateralOffset,
      worldPosition: new THREE.Vector3(
        center.x + normal.x * lateralOffset,
        LINE_SURFACE_Y_M,
        center.z + normal.z * lateralOffset
      ),
    };
  }

  private projectPointToTrackSegment(
    pt: THREE.Vector3,
    centerIdx: number
  ): {
    trackS: number;
    lateralOffset: number;
    centerX: number;
    centerZ: number;
    normalX: number;
    normalZ: number;
  } {
    const n = this.nodes.length;
    const evalSeg = (i0: number, i1: number) => {
      const n0 = this.nodes[i0];
      const n1 = this.nodes[i1];
      const sx = n1.position.x - n0.position.x;
      const sz = n1.position.z - n0.position.z;
      const lenSq = Math.max(1e-6, sx * sx + sz * sz);
      const u = clamp(((pt.x - n0.position.x) * sx + (pt.z - n0.position.z) * sz) / lenSq, 0, 1);
      const cx = n0.position.x + sx * u;
      const cz = n0.position.z + sz * u;
      const dx = pt.x - cx;
      const dz = pt.z - cz;
      const dSq = dx * dx + dz * dz;
      let nx = THREE.MathUtils.lerp(n0.normal.x, n1.normal.x, u);
      let nz = THREE.MathUtils.lerp(n0.normal.z, n1.normal.z, u);
      const nLen = Math.max(1e-6, Math.hypot(nx, nz));
      nx /= nLen;
      nz /= nLen;
      const lat = dx * nx + dz * nz;
      const trackS = wrapS(n0.s + u * Math.sqrt(lenSq), this.totalLength);
      return { dSq, trackS, lateralOffset: lat, centerX: cx, centerZ: cz, normalX: nx, normalZ: nz };
    };

    const a = evalSeg((centerIdx - 1 + n) % n, centerIdx);
    const b = evalSeg(centerIdx, (centerIdx + 1) % n);
    return a.dSq < b.dSq ? a : b;
  }

  private interpolateTrackCenterAndNormal(
    queryS: number,
    outCenter: THREE.Vector3,
    outNormal: THREE.Vector3
  ): number {
    const n = this.nodes.length;
    const s = wrapS(queryS, this.totalLength);
    const approxIdx = Math.min(n - 1, Math.floor((s / this.totalLength) * n));

    let i0 = approxIdx;
    while (i0 > 0 && this.nodes[i0].s > s) i0--;
    while (i0 < n - 1 && this.nodes[i0 + 1].s <= s) i0++;

    const i1 = (i0 + 1) % n;
    const s0 = this.nodes[i0].s;
    const s1 = i1 === 0 ? this.totalLength : this.nodes[i1].s;
    const alpha = clamp((s - s0) / Math.max(1e-4, s1 - s0), 0, 1);

    outCenter.lerpVectors(this.nodes[i0].position, this.nodes[i1].position, alpha);
    outNormal.lerpVectors(this.nodes[i0].normal, this.nodes[i1].normal, alpha).normalize();
    return THREE.MathUtils.lerp(this.nodes[i0].trackWidth, this.nodes[i1].trackWidth, alpha);
  }

  private computeSplineVelocityAndStateProfile(): {
    optSpeed: Float32Array;
    recUrgency: Float32Array;
  } {
    const m = SPLINE_SAMPLE_COUNT;
    const optSpeed = new Float32Array(m);
    const recUrgency = new Float32Array(m);
    // Matched directly to MCL39 (mass=800kg, downforceCoeff=4.35 -> 0.6125*4.35=2.664) on Soft C5 (1.13)
    const refMassKg = 800;
    const refAeroCoeff = 0.6125 * 4.35;
    const refQualiMu = BASE_TIRE_MU * 1.11;

    // 1. Menger curvature along the 3,200 Catmull-Rom spline points -> physics-derived max corner speed
    for (let i = 0; i < m; i++) {
      const pPrev = this.samplePoints[(i - 3 + m) % m];
      const pCurr = this.samplePoints[i];
      const pNext = this.samplePoints[(i + 3) % m];

      const ax = pCurr.x - pPrev.x;
      const az = pCurr.z - pPrev.z;
      const bx = pNext.x - pCurr.x;
      const bz = pNext.z - pCurr.z;
      const cx = pNext.x - pPrev.x;
      const cz = pNext.z - pPrev.z;

      const lenA = Math.max(0.5, Math.hypot(ax, az));
      const lenB = Math.max(0.5, Math.hypot(bx, bz));
      const lenC = Math.max(0.5, Math.hypot(cx, cz));
      const area2 = Math.abs(ax * bz - az * bx);
      const absK = (2 * area2) / (lenA * lenB * lenC);

      const nodeIdx = Math.min(
        this.nodes.length - 1,
        Math.floor((this.sampleS[i] / this.totalLength) * this.nodes.length)
      );
      const straightCap = this.nodes[nodeIdx].isDrsZone ? 98.2 : 93.4;
      const lowSpeedCompliance = absK > 0.020 ? 1.08 : 1.02;
      const effMu = refQualiMu * lowSpeedCompliance;

      if (absK < 0.0008) {
        optSpeed[i] = straightCap;
      } else {
        const denom = Math.max(0.30, refMassKg * absK - effMu * refAeroCoeff);
        const vCorner = Math.sqrt((effMu * refMassKg * 9.81) / denom);
        optSpeed[i] = Math.min(straightCap, vCorner);
      }
    }

    // 2. Backward braking integration pass (5G F1 carbon-ceramic v^2 aero-assisted deceleration)
    for (let pass = 0; pass < 2; pass++) {
      for (let i = m - 1; i >= 0; i--) {
        const next = (i + 1) % m;
        const ds = Math.max(0.5, this.samplePoints[i].distanceTo(this.samplePoints[next]));
        const vNext = optSpeed[next];
        const decel = 17.8 + 0.0044 * vNext * vNext;
        const vAllow = Math.sqrt(vNext * vNext + 2 * decel * ds);
        if (vAllow < optSpeed[i]) {
          optSpeed[i] = vAllow;
        }
      }
    }

    // 3. Forward acceleration integration pass
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < m; i++) {
        const next = (i + 1) % m;
        const ds = Math.max(0.5, this.samplePoints[i].distanceTo(this.samplePoints[next]));
        const vCurr = optSpeed[i];
        const accel = Math.max(0.7, 13.4 - 0.00115 * vCurr * vCurr);
        const vAllow = Math.sqrt(vCurr * vCurr + 2 * accel * ds);
        if (vAllow < optSpeed[next]) {
          optSpeed[next] = vAllow;
        }
      }
    }

    // 4. Compute baseline recommended state urgency in [0, 1]
    const rawUrg = new Float32Array(m);
    for (let i = 0; i < m; i++) {
      const look = (i + 6) % m;
      const ds = Math.max(1.0, this.samplePoints[i].distanceTo(this.samplePoints[look]));
      const v0 = optSpeed[i];
      const v1 = optSpeed[look];
      const decelMs2 = Math.max(0, (v0 * v0 - v1 * v1) / (2 * ds));
      const decelUrgency = clamp((decelMs2 - 1.2) / 14.5, 0, 1);

      const isSlowEntry = v1 <= v0 + 0.25 && v0 < 46 ? clamp((46 - v0) / 34, 0, 0.55) : 0;
      rawUrg[i] = Math.max(decelUrgency, isSlowEntry);
    }

    for (let i = 0; i < m; i++) {
      let acc = 0;
      let wSum = 0;
      for (let k = -6; k <= 6; k++) {
        const w = 7 - Math.abs(k);
        acc += rawUrg[(i + k + m) % m] * w;
        wSum += w;
      }
      recUrgency[i] = acc / wSum;
    }

    return { optSpeed, recUrgency };
  }

  private buildSplineRibbonGeometry(): {
    geometry: THREE.BufferGeometry;
    colorAttr: THREE.BufferAttribute;
  } {
    const m = SPLINE_SAMPLE_COUNT;
    const positions = new Float32Array((m + 1) * 2 * 3);
    const normals = new Float32Array((m + 1) * 2 * 3);
    const uvs = new Float32Array((m + 1) * 2 * 2);
    const colors = new Float32Array((m + 1) * 2 * 3);
    const indices: number[] = [];

    const up = new THREE.Vector3(0, 1, 0);
    const tan = new THREE.Vector3();
    const right = new THREE.Vector3();
    let cumArcDist = 0;

    for (let i = 0; i <= m; i++) {
      const idx = i % m;
      const pCurr = this.samplePoints[idx];
      const pPrev = this.samplePoints[(idx - 1 + m) % m];
      const pNext = this.samplePoints[(idx + 1) % m];

      if (i > 0) {
        cumArcDist += pCurr.distanceTo(this.samplePoints[(i - 1) % m]);
      }

      tan.subVectors(pNext, pPrev);
      tan.y = 0;
      tan.normalize();
      right.crossVectors(tan, up).normalize();

      const vBase = i * 2;
      positions[vBase * 3 + 0] = pCurr.x - right.x * LINE_RIBBON_HALF_WIDTH_M;
      positions[vBase * 3 + 1] = LINE_SURFACE_Y_M;
      positions[vBase * 3 + 2] = pCurr.z - right.z * LINE_RIBBON_HALF_WIDTH_M;

      positions[(vBase + 1) * 3 + 0] = pCurr.x + right.x * LINE_RIBBON_HALF_WIDTH_M;
      positions[(vBase + 1) * 3 + 1] = LINE_SURFACE_Y_M;
      positions[(vBase + 1) * 3 + 2] = pCurr.z + right.z * LINE_RIBBON_HALF_WIDTH_M;

      normals[vBase * 3 + 1] = 1;
      normals[(vBase + 1) * 3 + 1] = 1;

      const vTile = cumArcDist / 3.9;
      uvs[vBase * 2 + 0] = 0;
      uvs[vBase * 2 + 1] = vTile;
      uvs[(vBase + 1) * 2 + 0] = 1;
      uvs[(vBase + 1) * 2 + 1] = vTile;

      if (i < m) {
        const a = vBase;
        const b = vBase + 1;
        const c = vBase + 2;
        const d = vBase + 3;
        indices.push(a, b, c, b, d, c);
      }
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));

    const colorAttr = new THREE.BufferAttribute(colors, 3);
    colorAttr.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('color', colorAttr);
    geometry.setIndex(indices);
    geometry.computeBoundingSphere();

    return { geometry, colorAttr };
  }

  public update(carForwardSpeedMs: number, carTrackS: number, tireGripMult: number): void {
    if (!this.isEnabled) return;

    const m = SPLINE_SAMPLE_COUNT;
    const arr = this.colorAttr.array as Float32Array;
    const liveSpeed = Math.max(0, carForwardSpeedMs);
    const gripScale = clamp(tireGripMult / 1.11, 0.68, 1.15);

    for (let i = 0; i < m; i++) {
      let urgency = this.sampleRecommendedUrgency[i];
      const aheadDist = wrapS(this.sampleS[i] - carTrackS, this.totalLength);

      if (aheadDist <= 310) {
        const targetV = this.sampleOptimalSpeedMs[i] * Math.sqrt(gripScale);
        const coastArrivalV = liveSpeed * Math.exp(-0.00052 * aheadDist);
        const speedExcessMs = coastArrivalV - targetV;
        const liveUrgency = clamp((speedExcessMs + 6.0) / 13.0, 0, 1);

        const proximityWeight = clamp(1 - (aheadDist - 155) / 155, 0.0, 1.0);
        const requiresCornerCheck = targetV < 90.0 ? 1.0 : 0.0;
        urgency = THREE.MathUtils.lerp(urgency, liveUrgency * requiresCornerCheck, proximityWeight);
      }

      this.rawUrgencyBuffer[i] = urgency;
    }

    for (let i = 0; i < m; i++) {
      this.smoothedUrgencyBuffer[i] =
        0.12 * this.rawUrgencyBuffer[(i - 2 + m) % m] +
        0.24 * this.rawUrgencyBuffer[(i - 1 + m) % m] +
        0.28 * this.rawUrgencyBuffer[i] +
        0.24 * this.rawUrgencyBuffer[(i + 1) % m] +
        0.12 * this.rawUrgencyBuffer[(i + 2) % m];
    }

    for (let i = 0; i <= m; i++) {
      const u = this.smoothedUrgencyBuffer[i % m];
      let r: number;
      let g: number;
      let b: number;

      if (u < 0.45) {
        const t = u / 0.45;
        r = THREE.MathUtils.lerp(0.0, 1.0, t);
        g = THREE.MathUtils.lerp(0.92, 0.84, t);
        b = THREE.MathUtils.lerp(0.45, 0.02, t);
      } else {
        const t = (u - 0.45) / 0.55;
        r = 1.0;
        g = THREE.MathUtils.lerp(0.84, 0.08, t);
        b = THREE.MathUtils.lerp(0.02, 0.18, t);
      }

      const vBase = i * 2;
      arr[vBase * 3 + 0] = r;
      arr[vBase * 3 + 1] = g;
      arr[vBase * 3 + 2] = b;

      arr[(vBase + 1) * 3 + 0] = r;
      arr[(vBase + 1) * 3 + 1] = g;
      arr[(vBase + 1) * 3 + 2] = b;
    }

    this.colorAttr.needsUpdate = true;
  }
}
