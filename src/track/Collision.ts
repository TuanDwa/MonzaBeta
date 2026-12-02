import * as THREE from 'three';
import {
  CarState,
  CollisionResult,
  KerbSpec,
  MultiWheelSurfaceContext,
  SurfaceType,
  TrackNode,
  WheelId,
  WheelSurfaceContact,
} from '../types';
import { evaluateKerbHeight } from './TrackBuilder';

const WHEEL_LONG_OFFSET_M = 1.80; // 3.60m F1 wheelbase (±1.80m from CG)
const WHEEL_LAT_OFFSET_M = 0.88;  // 1.76m tire contact patch track width (±0.88m from CG)
const BOUNDARY_BLEND_M = 0.36;    // Smooth cross-surface tire contact patch transition width
const GRAVEL_START_BEYOND_EDGE_M = 2.20; // Matches TrackBuilder conditional gravel inner border
const MAX_PARK_EXCURSION_M = 145.0;

interface RawSurfaceParams {
  longGrip: number;
  latGrip: number;
  brakeEff: number;
  rollingResPerWheelN: number;
  quadDragPerWheel: number;
  slipSensitivity: number;
  steeringInstability: number;
  sinkDepthM: number;
}

const BASE_SURFACE_PARAMS: Record<SurfaceType, RawSurfaceParams> = {
  ASPHALT: {
    longGrip: 1.0,
    latGrip: 1.0,
    brakeEff: 1.0,
    rollingResPerWheelN: 78, // 4 * 78N = 312N total F1 slick rolling resistance on tarmac
    quadDragPerWheel: 0.0,
    slipSensitivity: 0.04,
    steeringInstability: 0.0,
    sinkDepthM: 0.0,
  },
  CURB: {
    longGrip: 0.92,
    latGrip: 0.94,
    brakeEff: 0.90,
    rollingResPerWheelN: 98,
    quadDragPerWheel: 0.03,
    slipSensitivity: 0.14,
    steeringInstability: 0.05,
    sinkDepthM: 0.0,
  },
  ASTROTURF: {
    longGrip: 0.78,
    latGrip: 0.80,
    brakeEff: 0.78,
    rollingResPerWheelN: 175,
    quadDragPerWheel: 0.16,
    slipSensitivity: 0.30,
    steeringInstability: 0.11,
    sinkDepthM: -0.002,
  },
  GRASS: {
    longGrip: 0.56,
    latGrip: 0.62,
    brakeEff: 0.60,
    rollingResPerWheelN: 390, // 1,560N across 4 wheels (~0.20G turf rolling drag)
    quadDragPerWheel: 0.42,   // 1.68 * v^2 across 4 wheels -> progressive turf drag
    slipSensitivity: 0.58,
    steeringInstability: 0.24,
    sinkDepthM: -0.005,
  },
  GRAVEL: {
    longGrip: 0.44,
    latGrip: 0.48,
    brakeEff: 0.48,
    rollingResPerWheelN: 820, // 3,280N across 4 wheels (~0.42G gravel bed bogging resistance)
    quadDragPerWheel: 1.50,   // 6.00 * v^2 across 4 wheels -> ~4.5G progressive high-speed gravel arrest
    slipSensitivity: 0.78,
    steeringInstability: 0.36,
    sinkDepthM: -0.022,
  },
};

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / Math.max(1e-6, edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function lerpParams(a: RawSurfaceParams, b: RawSurfaceParams, t: number): RawSurfaceParams {
  const u = clamp(t, 0, 1);
  return {
    longGrip: a.longGrip + (b.longGrip - a.longGrip) * u,
    latGrip: a.latGrip + (b.latGrip - a.latGrip) * u,
    brakeEff: a.brakeEff + (b.brakeEff - a.brakeEff) * u,
    rollingResPerWheelN: a.rollingResPerWheelN + (b.rollingResPerWheelN - a.rollingResPerWheelN) * u,
    quadDragPerWheel: a.quadDragPerWheel + (b.quadDragPerWheel - a.quadDragPerWheel) * u,
    slipSensitivity: a.slipSensitivity + (b.slipSensitivity - a.slipSensitivity) * u,
    steeringInstability: a.steeringInstability + (b.steeringInstability - a.steeringInstability) * u,
    sinkDepthM: a.sinkDepthM + (b.sinkDepthM - a.sinkDepthM) * u,
  };
}

function getKerbParams(kerb: KerbSpec): RawSurfaceParams {
  if (kerb.profile === 'HIGH_SPEED_BEVEL') {
    return {
      ...BASE_SURFACE_PARAMS.CURB,
      longGrip: 0.96,
      latGrip: 0.97,
      brakeEff: 0.95,
      rollingResPerWheelN: 88,
      steeringInstability: 0.025,
    };
  }
  if (kerb.profile === 'CHICANE_RAISED') {
    return {
      ...BASE_SURFACE_PARAMS.CURB,
      longGrip: 0.87,
      latGrip: 0.89,
      brakeEff: 0.86,
      rollingResPerWheelN: 122,
      slipSensitivity: 0.20,
      steeringInstability: 0.08,
    };
  }
  return BASE_SURFACE_PARAMS.CURB;
}

export function createDefaultMultiWheelSurfaceContext(): MultiWheelSurfaceContext {
  const makeAsphaltWheel = (wheelId: WheelId, lat: number): WheelSurfaceContact => ({
    wheelId,
    surface: 'ASPHALT',
    lateralOffset: lat,
    groundHeightM: 0,
    kerbHeightM: 0,
    longGrip: 1.0,
    latGrip: 1.0,
    brakeEff: 1.0,
    rollingResistanceN: BASE_SURFACE_PARAMS.ASPHALT.rollingResPerWheelN,
    quadDragCoeff: 0,
    slipSensitivity: BASE_SURFACE_PARAMS.ASPHALT.slipSensitivity,
    steeringInstability: 0,
    isOffAsphalt: false,
  });

  return {
    wheels: {
      FL: makeAsphaltWheel('FL', -WHEEL_LAT_OFFSET_M),
      FR: makeAsphaltWheel('FR', WHEEL_LAT_OFFSET_M),
      RL: makeAsphaltWheel('RL', -WHEEL_LAT_OFFSET_M),
      RR: makeAsphaltWheel('RR', WHEEL_LAT_OFFSET_M),
    },
    longGrip: 1.0,
    latGrip: 1.0,
    brakeEff: 1.0,
    frontLatGrip: 1.0,
    rearLatGrip: 1.0,
    rearLongGrip: 1.0,
    leftGrip: 1.0,
    rightGrip: 1.0,
    totalRollingResistanceN: BASE_SURFACE_PARAMS.ASPHALT.rollingResPerWheelN * 4,
    totalQuadDragCoeff: 0,
    rightMinusLeftDragPull: 0,
    rearSlipSensitivity: BASE_SURFACE_PARAMS.ASPHALT.slipSensitivity,
    steeringInstability: 0,
    targetHeaveM: 0,
    roadPitchRad: 0,
    roadRollRad: 0,
    maxKerbHeightM: 0,
    wheelsOnGrass: 0,
    wheelsOnGravel: 0,
    wheelsOnCurb: 0,
  };
}

/**
 * Open-parkland Monza spatial spline & 4-Wheel Contact Patch Surface Tracker:
 * - Evaluates all 4 tire contact points (`FL`, `FR`, `RL`, `RR`) independently in world space.
 * - Smoothly blends grip, rolling resistance, plowing drag, braking effectiveness, and tire slip across
 *   Asphalt <-> Profiled Kerb <-> Astroturf <-> Gravel <-> Grass boundaries (zero abrupt single-frame steps).
 * - Samples `evaluateKerbHeight()` directly so 3D visual kerb profiles and physical suspension heights match 1:1.
 */
export class TrackCollisionSystem {
  private readonly nodes: TrackNode[];
  private readonly totalLength: number;
  private lastClosestNodeIndex = 0;

  private readonly tempSeg = new THREE.Vector3();
  private readonly tempRel = new THREE.Vector3();
  private readonly tempClosest = new THREE.Vector3();
  private readonly tempNormal = new THREE.Vector3();
  private readonly tempTangent = new THREE.Vector3();
  private readonly tempWheelPos = new THREE.Vector3();

  constructor(nodes: TrackNode[], totalLength: number) {
    this.nodes = nodes;
    this.totalLength = totalLength;
  }

  public resetHint(nodeIndex = 0): void {
    this.lastClosestNodeIndex = clamp(nodeIndex, 0, this.nodes.length - 1);
  }

  public queryPosition(pos: THREE.Vector3): {
    nodeIndex: number;
    trackS: number;
    lateralOffset: number;
    node: TrackNode;
  } {
    const idx = this.findNearestNodeIndex(pos);
    const proj = this.projectOntoSegmentPair(pos, idx);
    return {
      nodeIndex: proj.nodeIndex,
      trackS: proj.trackS,
      lateralOffset: proj.lateralOffset,
      node: this.nodes[proj.nodeIndex],
    };
  }

  public resolveCarCollision(car: CarState): CollisionResult {
    const nearestIdx = this.findNearestNodeIndex(car.position);
    this.lastClosestNodeIndex = nearestIdx;

    const proj = this.projectOntoSegmentPair(car.position, nearestIdx);
    const centerNode = this.nodes[proj.nodeIndex];
    let lateralOffset = proj.lateralOffset;

    // Gentle outer-world safety clamp 145m out in the Parco di Monza trees (no trackside walls)
    if (Math.abs(lateralOffset) > MAX_PARK_EXCURSION_M) {
      const side = Math.sign(lateralOffset) || 1;
      lateralOffset = side * MAX_PARK_EXCURSION_M;
      car.position
        .copy(proj.closestPoint)
        .addScaledVector(proj.interpolatedNormal, lateralOffset);
      car.position.y = 0;
    }

    // Evaluate all 4 actual tire contact points in world space
    const fwdX = Math.sin(car.heading);
    const fwdZ = Math.cos(car.heading);
    const rightX = -Math.cos(car.heading);
    const rightZ = Math.sin(car.heading);

    const fl = this.evaluateSingleWheel(
      'FL',
      car.position.x + fwdX * WHEEL_LONG_OFFSET_M - rightX * WHEEL_LAT_OFFSET_M,
      car.position.z + fwdZ * WHEEL_LONG_OFFSET_M - rightZ * WHEEL_LAT_OFFSET_M,
      proj.nodeIndex
    );
    const fr = this.evaluateSingleWheel(
      'FR',
      car.position.x + fwdX * WHEEL_LONG_OFFSET_M + rightX * WHEEL_LAT_OFFSET_M,
      car.position.z + fwdZ * WHEEL_LONG_OFFSET_M + rightZ * WHEEL_LAT_OFFSET_M,
      proj.nodeIndex
    );
    const rl = this.evaluateSingleWheel(
      'RL',
      car.position.x - fwdX * WHEEL_LONG_OFFSET_M - rightX * WHEEL_LAT_OFFSET_M,
      car.position.z - fwdZ * WHEEL_LONG_OFFSET_M - rightZ * WHEEL_LAT_OFFSET_M,
      proj.nodeIndex
    );
    const rr = this.evaluateSingleWheel(
      'RR',
      car.position.x - fwdX * WHEEL_LONG_OFFSET_M + rightX * WHEEL_LAT_OFFSET_M,
      car.position.z - fwdZ * WHEEL_LONG_OFFSET_M + rightZ * WHEEL_LAT_OFFSET_M,
      proj.nodeIndex
    );

    const wheelList = [fl, fr, rl, rr];
    const frontLatGrip = 0.5 * (fl.latGrip + fr.latGrip);
    const rearLatGrip = 0.5 * (rl.latGrip + rr.latGrip);
    const rearLongGrip = 0.5 * (rl.longGrip + rr.longGrip);
    const frontLongGrip = 0.5 * (fl.longGrip + fr.longGrip);

    // F1 rear-wheel drive biases longitudinal traction to rear axle, braking to front axle (56% front bias)
    const longGrip = 0.30 * frontLongGrip + 0.70 * rearLongGrip;
    const latGrip = 0.48 * frontLatGrip + 0.52 * rearLatGrip;
    const brakeEff = 0.56 * (0.5 * (fl.brakeEff + fr.brakeEff)) + 0.44 * (0.5 * (rl.brakeEff + rr.brakeEff));

    const leftGrip = 0.5 * (fl.brakeEff + rl.longGrip);
    const rightGrip = 0.5 * (fr.brakeEff + rr.longGrip);

    const totalRollingResistanceN =
      fl.rollingResistanceN + fr.rollingResistanceN + rl.rollingResistanceN + rr.rollingResistanceN;
    const totalQuadDragCoeff =
      fl.quadDragCoeff + fr.quadDragCoeff + rl.quadDragCoeff + rr.quadDragCoeff;

    const leftDragScore = fl.rollingResistanceN + rl.rollingResistanceN + 900 * (fl.quadDragCoeff + rl.quadDragCoeff);
    const rightDragScore = fr.rollingResistanceN + rr.rollingResistanceN + 900 * (fr.quadDragCoeff + rr.quadDragCoeff);
    const rightMinusLeftDragPull = clamp((rightDragScore - leftDragScore) / 4_200, -1, 1);

    const rearSlipSensitivity = 0.5 * (rl.slipSensitivity + rr.slipSensitivity);
    const steeringInstability = 0.65 * (0.5 * (fl.steeringInstability + fr.steeringInstability)) +
      0.35 * (0.5 * (rl.steeringInstability + rr.steeringInstability));

    // Chassis target vertical plane from 4 tire contact ground elevations
    const frontAvgY = 0.5 * (fl.groundHeightM + fr.groundHeightM);
    const rearAvgY = 0.5 * (rl.groundHeightM + rr.groundHeightM);
    const leftAvgY = 0.5 * (fl.groundHeightM + rl.groundHeightM);
    const rightAvgY = 0.5 * (fr.groundHeightM + rr.groundHeightM);

    const targetHeaveM = 0.5 * (frontAvgY + rearAvgY);
    // Positive pitchAngle in F1CarMesh tilts nose DOWN / rear UP -> when front wheels are higher, nose pitches UP (-x)
    const roadPitchRad = clamp(-(frontAvgY - rearAvgY) / (WHEEL_LONG_OFFSET_M * 2), -0.032, 0.032);
    // Positive rollAngle tilts left side UP / right side DOWN -> when left kerb is higher, car rolls right (+z)
    const roadRollRad = clamp((leftAvgY - rightAvgY) / (WHEEL_LAT_OFFSET_M * 2), -0.048, 0.048);

    let maxKerbHeightM = 0;
    let wheelsOnGrass = 0;
    let wheelsOnGravel = 0;
    let wheelsOnCurb = 0;
    for (const w of wheelList) {
      if (w.kerbHeightM > maxKerbHeightM) maxKerbHeightM = w.kerbHeightM;
      if (w.surface === 'GRASS' || w.surface === 'ASTROTURF') wheelsOnGrass++;
      if (w.surface === 'GRAVEL') wheelsOnGravel++;
      if (w.surface === 'CURB') wheelsOnCurb++;
    }

    const wheelContacts: MultiWheelSurfaceContext = {
      wheels: { FL: fl, FR: fr, RL: rl, RR: rr },
      longGrip,
      latGrip,
      brakeEff,
      frontLatGrip,
      rearLatGrip,
      rearLongGrip,
      leftGrip,
      rightGrip,
      totalRollingResistanceN,
      totalQuadDragCoeff,
      rightMinusLeftDragPull,
      rearSlipSensitivity,
      steeringInstability,
      targetHeaveM,
      roadPitchRad,
      roadRollRad,
      maxKerbHeightM,
      wheelsOnGrass,
      wheelsOnGravel,
      wheelsOnCurb,
    };

    // Representative HUD surface & FIA 4-wheel track-limits check (all 4 wheels past legal white line / kerb!)
    let surface: SurfaceType = 'ASPHALT';
    if (wheelsOnGravel >= 2) {
      surface = 'GRAVEL';
    } else if (wheelsOnGrass >= 2) {
      surface = 'GRASS';
    } else if (wheelsOnGravel === 1) {
      surface = 'GRAVEL';
    } else if (wheelsOnGrass === 1) {
      surface = 'GRASS';
    } else if (wheelsOnCurb >= 1) {
      surface = 'CURB';
    }

    const isOnCurb = wheelsOnCurb >= 1;

    // FIA Track Limits: violation occurs ONLY when ALL 4 wheels leave the legal asphalt + white-line/kerb envelope
    let wheelsBeyondLegalLine = 0;
    for (const w of wheelList) {
      const absW = Math.abs(w.lateralOffset);
      const onLeft = w.lateralOffset < 0;
      const kerb = onLeft ? centerNode.leftKerb : centerNode.rightKerb;
      const legalEdge =
        centerNode.trackWidth * 0.5 + (kerb && kerb.longitudinalRamp > 0.1 ? kerb.width * 0.85 : 0.18);
      if (absW > legalEdge) {
        wheelsBeyondLegalLine++;
      }
    }
    const isOffTrack = wheelsBeyondLegalLine === 4;

    const isInsideApexSide = lateralOffset * centerNode.curvature > 0.0042;
    const isCornerCut =
      isOffTrack && Math.abs(lateralOffset) > centerNode.trackWidth * 0.5 + 2.15 && isInsideApexSide;

    return {
      closestNodeIndex: proj.nodeIndex,
      trackS: proj.trackS,
      lateralOffset,
      sector: centerNode.sector,
      surface,
      isInDrsZone: centerNode.isDrsZone,
      isSpeedTrapZone: centerNode.isSpeedTrap,
      isOnCurb,
      isOffTrack,
      isCornerCut,
      wheelContacts,
    };
  }

  private evaluateSingleWheel(
    wheelId: WheelId,
    wx: number,
    wz: number,
    hintNodeIdx: number
  ): WheelSurfaceContact {
    this.tempWheelPos.set(wx, 0, wz);
    const localIdx = this.findLocalNodeIndex(this.tempWheelPos, hintNodeIdx);
    const proj = this.projectOntoSegmentPair(this.tempWheelPos, localIdx);
    const node = this.nodes[proj.nodeIndex];

    const lat = proj.lateralOffset;
    const absLat = Math.abs(lat);
    const halfW = node.trackWidth * 0.5;
    const onLeft = lat < 0;
    const kerb = onLeft ? node.leftKerb : node.rightKerb;
    const hasActiveKerb = kerb !== null && kerb.longitudinalRamp > 0.04;
    const sideHasGravel = onLeft ? node.hasLeftGravel : node.hasRightGravel;

    let blended = BASE_SURFACE_PARAMS.ASPHALT;
    let dominantSurface: SurfaceType = 'ASPHALT';
    let kerbHeightM = 0;

    // Outer runoff parameter helper (smoothly transitions from green verge/grass into gravel trap when present)
    const evalOuterRunoff = (distPastEdge: number): { params: RawSurfaceParams; surf: SurfaceType } => {
      if (!sideHasGravel) {
        return { params: BASE_SURFACE_PARAMS.GRASS, surf: 'GRASS' };
      }
      const gravelStart = GRAVEL_START_BEYOND_EDGE_M;
      const gravelEnd = node.runoffWidth;
      if (distPastEdge <= gravelStart - BOUNDARY_BLEND_M) {
        const baseVerge = hasActiveKerb ? BASE_SURFACE_PARAMS.ASTROTURF : BASE_SURFACE_PARAMS.GRASS;
        return { params: baseVerge, surf: hasActiveKerb ? 'ASTROTURF' : 'GRASS' };
      }
      if (distPastEdge < gravelStart + BOUNDARY_BLEND_M) {
        const t = smoothstep(gravelStart - BOUNDARY_BLEND_M, gravelStart + BOUNDARY_BLEND_M, distPastEdge);
        const baseVerge = hasActiveKerb ? BASE_SURFACE_PARAMS.ASTROTURF : BASE_SURFACE_PARAMS.GRASS;
        return {
          params: lerpParams(baseVerge, BASE_SURFACE_PARAMS.GRAVEL, t),
          surf: t >= 0.5 ? 'GRAVEL' : hasActiveKerb ? 'ASTROTURF' : 'GRASS',
        };
      }
      if (distPastEdge <= gravelEnd - BOUNDARY_BLEND_M) {
        return { params: BASE_SURFACE_PARAMS.GRAVEL, surf: 'GRAVEL' };
      }
      if (distPastEdge < gravelEnd + BOUNDARY_BLEND_M) {
        const t = smoothstep(gravelEnd - BOUNDARY_BLEND_M, gravelEnd + BOUNDARY_BLEND_M, distPastEdge);
        return {
          params: lerpParams(BASE_SURFACE_PARAMS.GRAVEL, BASE_SURFACE_PARAMS.GRASS, t),
          surf: t >= 0.5 ? 'GRASS' : 'GRAVEL',
        };
      }
      return { params: BASE_SURFACE_PARAMS.GRASS, surf: 'GRASS' };
    };

    if (hasActiveKerb && kerb) {
      const kerbInner = halfW - 0.04;
      const kerbOuter = kerbInner + kerb.width;

      if (absLat <= kerbInner - 0.14) {
        blended = BASE_SURFACE_PARAMS.ASPHALT;
        dominantSurface = 'ASPHALT';
      } else if (absLat <= kerbOuter) {
        const uAcross = clamp((absLat - kerbInner) / kerb.width, 0, 1);
        kerbHeightM = evaluateKerbHeight(uAcross, proj.trackS, kerb);
        const kParams = getKerbParams(kerb);

        if (uAcross < 0.28) {
          const t = smoothstep(0.0, 0.28, uAcross) * kerb.longitudinalRamp;
          blended = lerpParams(BASE_SURFACE_PARAMS.ASPHALT, kParams, t);
          dominantSurface = uAcross >= 0.10 ? 'CURB' : 'ASPHALT';
        } else if (uAcross <= 0.78) {
          blended = lerpParams(BASE_SURFACE_PARAMS.ASPHALT, kParams, kerb.longitudinalRamp);
          dominantSurface = 'CURB';
        } else {
          const outer = evalOuterRunoff(absLat - halfW);
          const tOut = smoothstep(0.78, 1.0, uAcross);
          const curbed = lerpParams(BASE_SURFACE_PARAMS.ASPHALT, kParams, kerb.longitudinalRamp);
          blended = lerpParams(curbed, outer.params, tOut);
          dominantSurface = tOut >= 0.65 ? outer.surf : 'CURB';
        }
      } else {
        const outer = evalOuterRunoff(absLat - halfW);
        const tPastKerb = smoothstep(kerbOuter, kerbOuter + BOUNDARY_BLEND_M, absLat);
        const kParams = getKerbParams(kerb);
        blended = lerpParams(kParams, outer.params, Math.max(0.55, tPastKerb));
        dominantSurface = outer.surf;
      }
    } else {
      // Non-kerbed track edge: smooth 36cm tire-patch transition directly from Asphalt -> Grass / Gravel
      const innerBlend = halfW - 0.14;
      const outerBlend = halfW + 0.22;
      if (absLat <= innerBlend) {
        blended = BASE_SURFACE_PARAMS.ASPHALT;
        dominantSurface = 'ASPHALT';
      } else if (absLat < outerBlend) {
        const outer = evalOuterRunoff(Math.max(0.05, absLat - halfW));
        const t = smoothstep(innerBlend, outerBlend, absLat);
        blended = lerpParams(BASE_SURFACE_PARAMS.ASPHALT, outer.params, t);
        dominantSurface = t >= 0.5 ? outer.surf : 'ASPHALT';
      } else {
        const outer = evalOuterRunoff(absLat - halfW);
        blended = outer.params;
        dominantSurface = outer.surf;
      }
    }

    // Deterministic micro-undulation on natural turf & gravel bed (zero frame-rate random noise)
    let surfaceMicroWaveM = 0;
    if (dominantSurface === 'GRASS') {
      surfaceMicroWaveM =
        0.0045 * Math.sin(proj.trackS * 1.35 + lat * 1.9) +
        0.0025 * Math.cos(proj.trackS * 3.1 - lat * 2.4);
    } else if (dominantSurface === 'GRAVEL') {
      surfaceMicroWaveM =
        0.0065 * Math.sin(proj.trackS * 4.2 + lat * 3.7) +
        0.0035 * Math.cos(proj.trackS * 7.8 - lat * 5.1);
    }

    const groundHeightM = kerbHeightM + blended.sinkDepthM + surfaceMicroWaveM;

    return {
      wheelId,
      surface: dominantSurface,
      lateralOffset: lat,
      groundHeightM,
      kerbHeightM,
      longGrip: blended.longGrip,
      latGrip: blended.latGrip,
      brakeEff: blended.brakeEff,
      rollingResistanceN: blended.rollingResPerWheelN,
      quadDragCoeff: blended.quadDragPerWheel,
      slipSensitivity: blended.slipSensitivity,
      steeringInstability: blended.steeringInstability,
      isOffAsphalt: dominantSurface !== 'ASPHALT' && dominantSurface !== 'CURB',
    };
  }

  private findLocalNodeIndex(pos: THREE.Vector3, centerHint: number): number {
    const n = this.nodes.length;
    let bestIdx = centerHint;
    let bestDistSq = Infinity;
    for (let offset = -4; offset <= 4; offset++) {
      const idx = (centerHint + offset + n) % n;
      const p = this.nodes[idx].position;
      const dx = pos.x - p.x;
      const dz = pos.z - p.z;
      const dSq = dx * dx + dz * dz;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        bestIdx = idx;
      }
    }
    return bestIdx;
  }

  private findNearestNodeIndex(pos: THREE.Vector3): number {
    const n = this.nodes.length;
    let bestIdx = this.lastClosestNodeIndex;
    let bestDistSq = Infinity;

    const windowRadius = 36;
    for (let offset = -windowRadius; offset <= windowRadius; offset++) {
      const idx = (this.lastClosestNodeIndex + offset + n) % n;
      const p = this.nodes[idx].position;
      const dx = pos.x - p.x;
      const dz = pos.z - p.z;
      const dSq = dx * dx + dz * dz;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        bestIdx = idx;
      }
    }

    if (bestDistSq > 34 * 34) {
      for (let idx = 0; idx < n; idx++) {
        const p = this.nodes[idx].position;
        const dx = pos.x - p.x;
        const dz = pos.z - p.z;
        const dSq = dx * dx + dz * dz;
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          bestIdx = idx;
        }
      }
    }

    return bestIdx;
  }

  private projectOntoSegmentPair(
    pos: THREE.Vector3,
    centerIdx: number
  ): {
    nodeIndex: number;
    trackS: number;
    lateralOffset: number;
    closestPoint: THREE.Vector3;
    interpolatedNormal: THREE.Vector3;
    interpolatedTangent: THREE.Vector3;
  } {
    const n = this.nodes.length;
    const prevIdx = (centerIdx - 1 + n) % n;

    const candA = this.projectSingleSegment(pos, prevIdx, centerIdx);
    const candB = this.projectSingleSegment(pos, centerIdx, (centerIdx + 1) % n);
    const winner = candA.distSq < candB.distSq ? candA : candB;

    this.tempClosest.copy(winner.closestPoint);
    this.tempNormal.copy(winner.normal);
    this.tempTangent.copy(winner.tangent);

    return {
      nodeIndex: winner.u < 0.5 ? winner.i0 : winner.i1,
      trackS: winner.trackS,
      lateralOffset: winner.lateralOffset,
      closestPoint: this.tempClosest,
      interpolatedNormal: this.tempNormal,
      interpolatedTangent: this.tempTangent,
    };
  }

  private projectSingleSegment(
    pos: THREE.Vector3,
    i0: number,
    i1: number
  ): {
    i0: number;
    i1: number;
    u: number;
    distSq: number;
    trackS: number;
    lateralOffset: number;
    closestPoint: THREE.Vector3;
    normal: THREE.Vector3;
    tangent: THREE.Vector3;
  } {
    const n0 = this.nodes[i0];
    const n1 = this.nodes[i1];

    this.tempSeg.subVectors(n1.position, n0.position);
    this.tempSeg.y = 0;
    const segLenSq = Math.max(1e-6, this.tempSeg.lengthSq());
    const segLen = Math.sqrt(segLenSq);

    this.tempRel.subVectors(pos, n0.position);
    this.tempRel.y = 0;

    const u = clamp(this.tempRel.dot(this.tempSeg) / segLenSq, 0, 1);
    const closestPoint = n0.position.clone().addScaledVector(this.tempSeg, u);
    const dx = pos.x - closestPoint.x;
    const dz = pos.z - closestPoint.z;
    const distSq = dx * dx + dz * dz;

    const normal = n0.normal.clone().lerp(n1.normal, u).normalize();
    const tangent = n0.tangent.clone().lerp(n1.tangent, u).normalize();
    const lateralOffset = dx * normal.x + dz * normal.z;
    const trackS = (n0.s + u * segLen) % this.totalLength;

    return {
      i0,
      i1,
      u,
      distSq,
      trackS,
      lateralOffset,
      closestPoint,
      normal,
      tangent,
    };
  }
}
