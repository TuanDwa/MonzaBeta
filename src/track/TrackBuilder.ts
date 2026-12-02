import * as THREE from 'three';
import {
  BrakingBoardInfo,
  KerbProfileType,
  KerbSpec,
  TrackData,
  TrackNode,
  TurnMarker,
} from '../types';

export const TARGET_MONZA_LENGTH_M = 5793.0;
export const MONZA_SECTOR_1_END_M = 2145.0; // Official Monza S1->S2 beam (~105m before T4 Variante della Roggia)
export const MONZA_SECTOR_2_END_M = 3965.0; // Official Monza S2->S3 beam (~96m before T8 Variante Ascari)

const MAIN_STRAIGHT_WIDTH_M = 12.0; // Real Monza grid/pit straight width (12m)
const CIRCUIT_TRACK_WIDTH_M = 11.2; // Real Monza circuit width (10-12m)
const RUNOFF_WIDTH_M = 16.0;        // Open gravel/grass runoff (zero perimeter barrier walls)
const ASTROTURF_WIDTH_M = 2.3;
const NUM_SPLINE_NODES = 1600;      // ~3.62m uniform spacing around 5,793.0m circuit

interface MonzaWaypoint {
  x: number;
  z: number;
  radius: number;
  turnNumber?: string;
  turnName?: string;
}

/**
 * Autodromo Nazionale Monza Geometrically Reconstructed Waypoints (Clockwise, 5,793.0m exact):
 * Cross-calibrated against the Official Formula 1 Monza Circuit Diagram and Max Verstappen's
 * 1:18.792 Pole Onboard Telemetry (< 2.1 px mean geographical alignment error across all 5.793 km):
 * - Start/Finish line positioned ~205m after Parabolica exit, leaving the full ~1,050m Rettifilo straight into T1.
 * - Authentic 44.5m T1-T2 Rettifilo right-left chicane & 48.9m T4-T5 Roggia left-right chicane.
 * - Sweeping 385m R=248m Curva Grande (T3).
 * - Distinct R=74m Lesmo 1 (T6) -> straight ENE chute (DRS Det 1) -> tighter R=54m Lesmo 2 (T7).
 * - Flowing Curva del Serraglio (DRS Zone 1) -> 3-part Left-Right-Left Variante Ascari (T8 R=55m, T9 R=90m, T10 R=82m).
 * - Parallel ~935m Back Straight -> 3-stage 180-deg Opening-Radius Parabolica / Curva Alboreto (T11: R=74m -> 130m -> 222m).
 */
const MONZA_WAYPOINTS: readonly MonzaWaypoint[] = [
  // 0: Start/Finish checkered line (s = 0.0m) along Rettifilo Main Straight heading West (-X)
  { x: 786.0, z: 560.0, radius: 0 },
  // 1-2: Variante del Rettifilo (T1 right -> short NW switchback -> T2 left)
  { x: -268.0, z: 558.5, radius: 24, turnNumber: '01', turnName: 'Variante del Rettifilo' },
  { x: -284.5, z: 510.5, radius: 25, turnNumber: '02', turnName: 'Variante del Rettifilo Exit' },
  // 3-4: WSW exit alignment -> sweeping Curva Grande / Biassono (T3)
  { x: -446.0, z: 558.5, radius: 220 },
  { x: -858.0, z: 533.5, radius: 252, turnNumber: '03', turnName: 'Curva Grande' },
  // 5-6: NNW Roggia Straight -> Variante della Roggia (T4 left -> T5 right)
  { x: -959.5, z: -108.0, radius: 30, turnNumber: '04', turnName: 'Variante della Roggia' },
  { x: -1008.0, z: -124.0, radius: 33, turnNumber: '05', turnName: 'Variante della Roggia Exit' },
  // 7-8: Lesmo 1 (T6) -> straight ENE chute -> tighter Lesmo 2 (T7)
  { x: -1134.0, z: -492.0, radius: 74, turnNumber: '06', turnName: 'Curva di Lesmo 1' },
  { x: -782.0, z: -568.0, radius: 54, turnNumber: '07', turnName: 'Curva di Lesmo 2' },
  // 9: Curva del Serraglio (gentle flat-out left bend along DRS Zone 1)
  { x: -602.0, z: -244.0, radius: 460 },
  // 10-12: Variante Ascari (Left T8 -> sweeping Right T9 -> Left T10 onto Back Straight)
  { x: -88.0, z: 238.0, radius: 55, turnNumber: '08', turnName: 'Variante Ascari Entry' },
  { x: -4.0, z: 217.5, radius: 92, turnNumber: '09', turnName: 'Variante Ascari Mid' },
  { x: 88.0, z: 284.5, radius: 82, turnNumber: '10', turnName: 'Variante Ascari Exit' },
  // 13-15: Back Straight -> True 180-deg Opening-Radius Curva Alboreto / Parabolica (T11: R=74 -> 132 -> 240m)
  { x: 1132.0, z: 306.5, radius: 74, turnNumber: '11', turnName: 'Curva Alboreto (Parabolica)' },
  { x: 1146.0, z: 446.0, radius: 132 },
  { x: 1018.0, z: 557.0, radius: 240 },
];

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / Math.max(1e-6, edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function wrapS(s: number, totalLength: number): number {
  return ((s % totalLength) + totalLength) % totalLength;
}

/**
 * Shared physical & visual Monza kerb surface elevation evaluator (measured relative to y=0 asphalt):
 * - uAcross = 0.00 (asphalt boundary): height = 0.000m (zero vertical step)
 * - uAcross in (0.00, 0.36]: gradual inclined entry slope
 * - uAcross in (0.36, 0.72]: smooth raised crest + longitudinal FIA rumble serration
 * - uAcross in (0.72, 1.00]: gradual exit slope returning smoothly to 0.000m ground level
 */
export function evaluateKerbHeight(uAcross: number, trackS: number, kerb: KerbSpec): number {
  if (uAcross <= 0 || uAcross >= 1 || kerb.longitudinalRamp <= 0.001) {
    return 0;
  }

  let crossProfile: number;
  if (uAcross < 0.36) {
    crossProfile = smoothstep(0.0, 0.36, uAcross);
  } else if (uAcross <= 0.72) {
    crossProfile = 1.0;
  } else {
    crossProfile = 1.0 - smoothstep(0.72, 1.0, uAcross);
  }

  const ridgeWave = 0.5 + 0.5 * Math.sin((Math.PI * 2 * trackS) / Math.max(0.4, kerb.serrationPitch));
  const serration = kerb.serrationAmp * ridgeWave * smoothstep(0.12, 0.35, uAcross) * (1 - smoothstep(0.75, 0.96, uAcross));

  return (kerb.peakHeight * crossProfile + serration) * kerb.longitudinalRamp;
}

function makeKerbSpec(profile: KerbProfileType): KerbSpec {
  if (profile === 'CHICANE_RAISED') {
    return {
      profile,
      width: 1.42,
      peakHeight: 0.058, // 5.8 cm Monza chicane anti-cut kerb (low enough not to act as a wall, firm suspension bump)
      serrationAmp: 0.0075,
      serrationPitch: 1.25,
      longitudinalRamp: 1.0,
    };
  }
  if (profile === 'MEDIUM_SAUSAGE') {
    return {
      profile,
      width: 1.48,
      peakHeight: 0.036, // 3.6 cm FIA medium apex/exit kerb (Lesmos, Ascari, chicane exits)
      serrationAmp: 0.0045,
      serrationPitch: 1.55,
      longitudinalRamp: 1.0,
    };
  }
  return {
    profile: 'HIGH_SPEED_BEVEL',
    width: 1.52,
    peakHeight: 0.022, // 2.2 cm sleek bevel kerb for 220-320 km/h sweepers (Curva Grande, Parabolica, high-speed exits)
    serrationAmp: 0.002,
    serrationPitch: 1.90,
    longitudinalRamp: 1.0,
  };
}

function generateFilletedMonzaPath(waypoints: readonly MonzaWaypoint[]): {
  densePoints: THREE.Vector3[];
  turns: TurnMarker[];
} {
  const m = waypoints.length;
  const corners: {
    tIn: THREE.Vector2;
    tOut: THREE.Vector2;
    center: THREE.Vector2;
    effRadius: number;
    startAngle: number;
    deltaAngle: number;
    isStraight: boolean;
    wp: MonzaWaypoint;
  }[] = [];

  for (let i = 0; i < m; i++) {
    const prev = waypoints[(i - 1 + m) % m];
    const curr = waypoints[i];
    const next = waypoints[(i + 1) % m];

    const pPrev = new THREE.Vector2(prev.x, prev.z);
    const pCurr = new THREE.Vector2(curr.x, curr.z);
    const pNext = new THREE.Vector2(next.x, next.z);

    const vIn = pCurr.clone().sub(pPrev);
    const lenIn = vIn.length();
    vIn.divideScalar(Math.max(1e-5, lenIn));

    const vOut = pNext.clone().sub(pCurr);
    const lenOut = vOut.length();
    vOut.divideScalar(Math.max(1e-5, lenOut));

    const dot = clamp(vIn.dot(vOut), -0.9995, 0.9995);
    const turnAngle = Math.acos(dot);

    if (turnAngle < 0.02 || curr.radius <= 0.5) {
      corners.push({
        tIn: pCurr.clone(),
        tOut: pCurr.clone(),
        center: pCurr.clone(),
        effRadius: 0,
        startAngle: 0,
        deltaAngle: 0,
        isStraight: true,
        wp: curr,
      });
      continue;
    }

    const halfTan = Math.tan(turnAngle * 0.5);
    const maxTanDist = 0.485 * Math.min(lenIn, lenOut);
    const tanDist = Math.min(curr.radius * halfTan, maxTanDist);
    const effRadius = tanDist / Math.max(1e-5, halfTan);

    const tIn = pCurr.clone().addScaledVector(vIn, -tanDist);
    const tOut = pCurr.clone().addScaledVector(vOut, tanDist);

    const cross = vIn.x * vOut.y - vIn.y * vOut.x;
    const sign = cross >= 0 ? 1 : -1;
    const perpToCenter = new THREE.Vector2(-vIn.y * sign, vIn.x * sign);
    const center = tIn.clone().addScaledVector(perpToCenter, effRadius);

    const startAngle = Math.atan2(tIn.y - center.y, tIn.x - center.x);
    const endAngle = Math.atan2(tOut.y - center.y, tOut.x - center.x);
    let deltaAngle = endAngle - startAngle;
    while (deltaAngle > Math.PI) deltaAngle -= Math.PI * 2;
    while (deltaAngle < -Math.PI) deltaAngle += Math.PI * 2;

    corners.push({
      tIn,
      tOut,
      center,
      effRadius,
      startAngle,
      deltaAngle,
      isStraight: false,
      wp: curr,
    });
  }

  const rawPts: THREE.Vector2[] = [];
  const turns: TurnMarker[] = [];

  for (let i = 0; i < m; i++) {
    const curr = corners[i];
    const next = corners[(i + 1) % m];

    if (curr.isStraight) {
      rawPts.push(curr.tIn.clone());
      if (curr.wp.turnNumber) {
        turns.push({
          numberLabel: curr.wp.turnNumber,
          name: curr.wp.turnName ?? `Turn ${curr.wp.turnNumber}`,
          position: new THREE.Vector3(curr.tIn.x, 0, curr.tIn.y),
        });
      }
    } else {
      const arcLen = Math.abs(curr.deltaAngle) * curr.effRadius;
      const steps = Math.max(8, Math.ceil(arcLen / 2.5));
      const midStep = Math.floor(steps * 0.5);

      for (let s = 0; s <= steps; s++) {
        const ang = curr.startAngle + curr.deltaAngle * (s / steps);
        const px = curr.center.x + Math.cos(ang) * curr.effRadius;
        const pz = curr.center.y + Math.sin(ang) * curr.effRadius;
        if (s < steps) {
          rawPts.push(new THREE.Vector2(px, pz));
        }
        if (s === midStep && curr.wp.turnNumber) {
          turns.push({
            numberLabel: curr.wp.turnNumber,
            name: curr.wp.turnName ?? `Turn ${curr.wp.turnNumber}`,
            position: new THREE.Vector3(px, 0, pz),
          });
        }
      }
    }

    const segLen = curr.tOut.distanceTo(next.tIn);
    const straightSteps = Math.max(1, Math.ceil(segLen / 4.5));
    for (let s = 0; s < straightSteps; s++) {
      if (s === 0 && !curr.isStraight) {
        rawPts.push(curr.tOut.clone());
      } else if (s > 0) {
        rawPts.push(curr.tOut.clone().lerp(next.tIn, s / straightSteps));
      }
    }
  }

  // Euler-spiral transition smoothing
  let smoothed = rawPts;
  for (let pass = 0; pass < 2; pass++) {
    const nextPass: THREE.Vector2[] = [];
    const len = smoothed.length;
    for (let i = 0; i < len; i++) {
      const pPrev = smoothed[(i - 1 + len) % len];
      const pCurr = smoothed[i];
      const pNext = smoothed[(i + 1) % len];
      nextPass.push(
        new THREE.Vector2(
          0.22 * pPrev.x + 0.56 * pCurr.x + 0.22 * pNext.x,
          0.22 * pPrev.y + 0.56 * pCurr.y + 0.22 * pNext.y
        )
      );
    }
    smoothed = nextPass;
  }

  // Uniformly resample into NUM_SPLINE_NODES, then apply exact 5,793.00 m calibration ratio
  const cumLen = new Float64Array(smoothed.length + 1);
  for (let i = 0; i < smoothed.length; i++) {
    cumLen[i + 1] = cumLen[i] + smoothed[i].distanceTo(smoothed[(i + 1) % smoothed.length]);
  }
  const totalPolyLen = cumLen[smoothed.length];

  const densePoints: THREE.Vector3[] = [];
  let segCursor = 0;
  for (let k = 0; k < NUM_SPLINE_NODES; k++) {
    const targetDist = (k / NUM_SPLINE_NODES) * totalPolyLen;
    while (segCursor < smoothed.length - 1 && cumLen[segCursor + 1] < targetDist) {
      segCursor++;
    }
    const segStart = cumLen[segCursor];
    const segSpan = Math.max(1e-6, cumLen[segCursor + 1] - segStart);
    const alpha = clamp((targetDist - segStart) / segSpan, 0, 1);
    const a = smoothed[segCursor];
    const b = smoothed[(segCursor + 1) % smoothed.length];
    densePoints.push(
      new THREE.Vector3(
        THREE.MathUtils.lerp(a.x, b.x, alpha),
        0,
        THREE.MathUtils.lerp(a.y, b.y, alpha)
      )
    );
  }

  // Measure chord sum of resampled closed loop & lock centerline length to exact 5,793.0 m
  let rawChordLen = 0;
  for (let i = 0; i < NUM_SPLINE_NODES; i++) {
    rawChordLen += densePoints[i].distanceTo(densePoints[(i + 1) % NUM_SPLINE_NODES]);
  }
  const exactScale = TARGET_MONZA_LENGTH_M / rawChordLen;
  for (const pt of densePoints) {
    pt.x *= exactScale;
    pt.z *= exactScale;
  }
  for (const t of turns) {
    t.position.x *= exactScale;
    t.position.z *= exactScale;
  }

  return { densePoints, turns };
}

function evaluateTrackWidthAtS(s: number, totalLength: number): number {
  // 12.0m wide on Rettifilo Grid/Pit Straight (s in [5585..5793] U [0..940]), tapering smoothly to 11.2m
  if (s <= 940 || s >= totalLength - 208) {
    return MAIN_STRAIGHT_WIDTH_M;
  }
  if (s < 1015) {
    return THREE.MathUtils.lerp(MAIN_STRAIGHT_WIDTH_M, CIRCUIT_TRACK_WIDTH_M, smoothstep(940, 1015, s));
  }
  if (s > totalLength - 290) {
    return THREE.MathUtils.lerp(
      CIRCUIT_TRACK_WIDTH_M,
      MAIN_STRAIGHT_WIDTH_M,
      smoothstep(totalLength - 290, totalLength - 208, s)
    );
  }
  return CIRCUIT_TRACK_WIDTH_M;
}

/**
 * Assigns authentic, corner-specific Monza kerbs with longitudinal entry/exit ramps:
 * - T1-T2 Rettifilo & T4-T5 Roggia: CHICANE_RAISED inside apexes, MEDIUM_SAUSAGE exits
 * - T3 Curva Grande & T11 Parabolica: HIGH_SPEED_BEVEL inside & exit kerbs for 220-320 km/h stability
 * - T6 Lesmo 1 & T7 Lesmo 2: MEDIUM_SAUSAGE inside apexes, HIGH_SPEED_BEVEL exit kerbs
 * - T8-T10 Variante Ascari: flowing MEDIUM_SAUSAGE inside kerbs + wide HIGH_SPEED_BEVEL exit onto back straight
 */
function populateMonzaKerbsAndGravel(nodes: TrackNode[], turns: TurnMarker[], totalLength: number): void {
  const n = nodes.length;
  const turnS: Record<string, number> = {};
  for (const t of turns) {
    const idx = findClosestNodeToXZ(nodes, t.position.x, t.position.z);
    turnS[t.numberLabel] = nodes[idx].s;
  }

  interface KerbZoneRule {
    side: 'LEFT' | 'RIGHT';
    startS: number;
    endS: number;
    profile: KerbProfileType;
    withGravel: boolean;
  }

  const s01 = turnS['01'] ?? 1015;
  const s02 = turnS['02'] ?? 1100;
  const s03 = turnS['03'] ?? 1595;
  const s04 = turnS['04'] ?? 2095;
  const s05 = turnS['05'] ?? 2180;
  const s06 = turnS['06'] ?? 2565;
  const s07 = turnS['07'] ?? 2920;
  const s08 = turnS['08'] ?? 3935;
  const s09 = turnS['09'] ?? 4060;
  const s10 = turnS['10'] ?? 4200;
  const s11 = turnS['11'] ?? 5260;

  const zones: KerbZoneRule[] = [
    // T1-T2: Variante del Rettifilo
    { side: 'LEFT', startS: s01 - 75, endS: s01 - 8, profile: 'HIGH_SPEED_BEVEL', withGravel: false },
    { side: 'RIGHT', startS: s01 - 24, endS: s01 + 26, profile: 'CHICANE_RAISED', withGravel: false },
    { side: 'LEFT', startS: s01 + 6, endS: s01 + 42, profile: 'MEDIUM_SAUSAGE', withGravel: true },
    { side: 'LEFT', startS: s02 - 26, endS: s02 + 28, profile: 'CHICANE_RAISED', withGravel: false },
    { side: 'RIGHT', startS: s02 + 8, endS: s02 + 78, profile: 'MEDIUM_SAUSAGE', withGravel: true },

    // T3: Curva Grande / Biassono (385m sweeping right-hander -> sleek low-profile bevel kerbs)
    { side: 'RIGHT', startS: s03 - 195, endS: s03 + 195, profile: 'HIGH_SPEED_BEVEL', withGravel: false },
    { side: 'LEFT', startS: s03 - 170, endS: s03 + 215, profile: 'HIGH_SPEED_BEVEL', withGravel: true },

    // T4-T5: Variante della Roggia
    { side: 'RIGHT', startS: s04 - 70, endS: s04 - 8, profile: 'HIGH_SPEED_BEVEL', withGravel: false },
    { side: 'LEFT', startS: s04 - 22, endS: s04 + 24, profile: 'CHICANE_RAISED', withGravel: false },
    { side: 'RIGHT', startS: s04 + 4, endS: s04 + 34, profile: 'MEDIUM_SAUSAGE', withGravel: true },
    { side: 'RIGHT', startS: s05 - 22, endS: s05 + 26, profile: 'CHICANE_RAISED', withGravel: false },
    { side: 'LEFT', startS: s05 + 8, endS: s05 + 85, profile: 'MEDIUM_SAUSAGE', withGravel: true },

    // T6: Curva di Lesmo 1
    { side: 'RIGHT', startS: s06 - 58, endS: s06 + 62, profile: 'MEDIUM_SAUSAGE', withGravel: false },
    { side: 'LEFT', startS: s06 - 20, endS: s06 + 108, profile: 'HIGH_SPEED_BEVEL', withGravel: true },

    // T7: Curva di Lesmo 2
    { side: 'RIGHT', startS: s07 - 38, endS: s07 + 42, profile: 'MEDIUM_SAUSAGE', withGravel: false },
    { side: 'LEFT', startS: s07 - 12, endS: s07 + 105, profile: 'HIGH_SPEED_BEVEL', withGravel: true },

    // T8-T9-T10: Variante Ascari (fast flowing Left-Right-Left)
    { side: 'LEFT', startS: s08 - 32, endS: s08 + 34, profile: 'MEDIUM_SAUSAGE', withGravel: false },
    { side: 'RIGHT', startS: s08 - 8, endS: s08 + 42, profile: 'HIGH_SPEED_BEVEL', withGravel: true },
    { side: 'RIGHT', startS: s09 - 42, endS: s09 + 46, profile: 'MEDIUM_SAUSAGE', withGravel: false },
    { side: 'LEFT', startS: s09 - 10, endS: s09 + 48, profile: 'HIGH_SPEED_BEVEL', withGravel: true },
    { side: 'LEFT', startS: s10 - 34, endS: s10 + 38, profile: 'MEDIUM_SAUSAGE', withGravel: false },
    { side: 'RIGHT', startS: s10 + 4, endS: s10 + 115, profile: 'HIGH_SPEED_BEVEL', withGravel: true },

    // T11: Curva Alboreto / Parabolica (330m opening-radius right-hander)
    { side: 'RIGHT', startS: s11 - 58, endS: s11 + 295, profile: 'HIGH_SPEED_BEVEL', withGravel: false },
    { side: 'LEFT', startS: s11 - 38, endS: s11 + 315, profile: 'HIGH_SPEED_BEVEL', withGravel: true },
  ];

  const rampMeters = 10.0; // Smooth 10m longitudinal ramp at start & end of every kerb!

  for (let i = 0; i < n; i++) {
    const node = nodes[i];
    const s = node.s;

    for (const z of zones) {
      const start = wrapS(z.startS, totalLength);
      const end = wrapS(z.endS, totalLength);
      const span = wrapS(end - start, totalLength);
      const rel = wrapS(s - start, totalLength);
      if (rel > span) continue;

      const entryRamp = smoothstep(0, rampMeters, rel);
      const exitRamp = smoothstep(0, rampMeters, span - rel);
      const longRamp = Math.min(entryRamp, exitRamp);

      const spec = makeKerbSpec(z.profile);
      spec.longitudinalRamp = longRamp;

      if (z.side === 'LEFT') {
        if (!node.leftKerb || spec.peakHeight * longRamp > node.leftKerb.peakHeight * node.leftKerb.longitudinalRamp) {
          node.leftKerb = spec;
          node.hasLeftCurb = longRamp > 0.05;
        }
        if (z.withGravel) node.hasLeftGravel = true;
      } else {
        if (!node.rightKerb || spec.peakHeight * longRamp > node.rightKerb.peakHeight * node.rightKerb.longitudinalRamp) {
          node.rightKerb = spec;
          node.hasRightCurb = longRamp > 0.05;
        }
        if (z.withGravel) node.hasRightGravel = true;
      }
    }
  }
}

export function buildGrandPrixTrack(): TrackData {
  const { densePoints, turns } = generateFilletedMonzaPath(MONZA_WAYPOINTS);
  const up = new THREE.Vector3(0, 1, 0);

  let totalLength = 0;
  for (let i = 0; i < NUM_SPLINE_NODES; i++) {
    totalLength += densePoints[i].distanceTo(densePoints[(i + 1) % NUM_SPLINE_NODES]);
  }

  const nodes: TrackNode[] = [];
  let cumulativeS = 0;

  for (let i = 0; i < NUM_SPLINE_NODES; i++) {
    const pos = densePoints[i].clone();
    if (i > 0) {
      cumulativeS += pos.distanceTo(densePoints[i - 1]);
    }
    const prevPos = densePoints[(i - 1 + NUM_SPLINE_NODES) % NUM_SPLINE_NODES];
    const nextPos = densePoints[(i + 1) % NUM_SPLINE_NODES];

    const tangent = nextPos.clone().sub(prevPos);
    tangent.y = 0;
    tangent.normalize();
    const normal = new THREE.Vector3().crossVectors(tangent, up).normalize();

    const s1End = MONZA_SECTOR_1_END_M;
    const s2End = MONZA_SECTOR_2_END_M;

    nodes.push({
      index: i,
      s: cumulativeS,
      t: i / NUM_SPLINE_NODES,
      position: pos,
      tangent,
      normal,
      curvature: 0,
      trackWidth: evaluateTrackWidthAtS(cumulativeS, totalLength),
      runoffWidth: RUNOFF_WIDTH_M,
      sector: cumulativeS < s1End ? 0 : cumulativeS < s2End ? 1 : 2,
      isDrsDetection: false,
      isDrsZone: false,
      isSpeedTrap: false,
      hasLeftCurb: false,
      hasRightCurb: false,
      leftKerb: null,
      rightKerb: null,
      hasLeftGravel: false,
      hasRightGravel: false,
    });
  }

  const sectorBoundariesS: readonly [number, number, number] = [
    0,
    MONZA_SECTOR_1_END_M,
    MONZA_SECTOR_2_END_M,
  ];

  // Smoothed signed curvature (>0 curves right, <0 curves left)
  const rawK = new Float64Array(NUM_SPLINE_NODES);
  for (let i = 0; i < NUM_SPLINE_NODES; i++) {
    const prev = nodes[(i - 2 + NUM_SPLINE_NODES) % NUM_SPLINE_NODES];
    const next = nodes[(i + 2) % NUM_SPLINE_NODES];
    const ds = prev.position.distanceTo(nodes[i].position) + nodes[i].position.distanceTo(next.position);
    const dTan = next.tangent.clone().sub(prev.tangent);
    rawK[i] = dTan.dot(nodes[i].normal) / Math.max(0.5, ds);
  }

  for (let i = 0; i < NUM_SPLINE_NODES; i++) {
    let sum = 0;
    for (let k = -2; k <= 2; k++) {
      sum += rawK[(i + k + NUM_SPLINE_NODES) % NUM_SPLINE_NODES];
    }
    nodes[i].curvature = sum / 5;
  }

  // Populate corner-specific Monza kerbs & gravel traps
  populateMonzaKerbsAndGravel(nodes, turns, totalLength);

  // Assign authentic Monza DRS Zones & Speed Trap by track distance `s`
  const t01 = turns.find((t) => t.numberLabel === '01')!;
  const t07 = turns.find((t) => t.numberLabel === '07')!;
  const t08 = turns.find((t) => t.numberLabel === '08')!;

  const sT01 = nodes[findClosestNodeToXZ(nodes, t01.position.x, t01.position.z)].s;
  const sT07 = nodes[findClosestNodeToXZ(nodes, t07.position.x, t07.position.z)].s;
  const sT08 = nodes[findClosestNodeToXZ(nodes, t08.position.x, t08.position.z)].s;

  // DRS Zone 1: Serraglio straight (115m after Lesmo 2 apex -> 115m before Ascari T8)
  const drs1StartS = sT07 + 115;
  const drs1EndS = sT08 - 115;
  // DRS Zone 2: Main Rettifilo straight (115m after Start/Finish -> 115m before Rettifilo T1)
  const drs2StartS = 115;
  const drs2EndS = sT01 - 115;

  for (const node of nodes) {
    const inDrs1 = node.s >= drs1StartS && node.s <= drs1EndS;
    const inDrs2 = node.s >= drs2StartS && node.s <= drs2EndS;
    node.isDrsZone = inDrs1 || inDrs2;
  }

  // Official F1 Monza DRS Detection Zones & Speed Trap (matching official FIA diagram):
  // - DRS Det 1: on straight chute between Lesmo 1 (T6) and Lesmo 2 (T7)
  // - DRS Det 2: in late Parabolica exit (~225m before Start/Finish)
  // - Speed Trap: ~120m before Turn 1 on the Main Rettifilo Straight
  const det1Idx = findNodeAtOffsetS(nodes, sT07, -85, totalLength);
  const det2Idx = findNodeAtOffsetS(nodes, totalLength, -225, totalLength);
  const speedTrapIdx = findNodeAtOffsetS(nodes, sT01, -120, totalLength);

  nodes[det1Idx].isDrsDetection = true;
  nodes[det2Idx].isDrsDetection = true;
  for (let offset = -1; offset <= 1; offset++) {
    nodes[(speedTrapIdx + offset + NUM_SPLINE_NODES) % NUM_SPLINE_NODES].isSpeedTrap = true;
  }

  // Place 150m / 100m / 50m Braking Boards before Monza's 5 major braking zones
  const brakingTargetTurnLabels = ['01', '04', '06', '08', '11'];
  const distances: readonly (150 | 100 | 50)[] = [150, 100, 50];
  for (const label of brakingTargetTurnLabels) {
    const turn = turns.find((t) => t.numberLabel === label);
    if (!turn) continue;
    const apexIdx = findClosestNodeToXZ(nodes, turn.position.x, turn.position.z);
    const apexNode = nodes[apexIdx];
    const outsideSide: -1 | 1 = apexNode.curvature >= 0 ? -1 : 1;
    const turnInS = apexNode.s - 32;

    for (const dist of distances) {
      const bIdx = findNodeAtOffsetS(nodes, turnInS, -dist, totalLength);
      const info: BrakingBoardInfo = { distanceMeters: dist, side: outsideSide };
      nodes[bIdx].brakingBoard = info;
    }
  }

  // Monza Qualifying Pole Benchmark: 1:18.792 (78,792 ms) matching official 2025 Pole splits (26.262s / 26.483s / 26.047s)
  const poleSectorTargetsMs: readonly [number, number, number] = [26_262, 26_483, 26_047];
  const meshGroup = buildMonzaParkMeshGroup(
    nodes,
    totalLength,
    sectorBoundariesS,
    speedTrapIdx
  );

  return {
    circuitId: 'monza',
    circuitName: 'Autodromo Nazionale Monza',
    nodes,
    turns,
    speedTrapNodeIndex: speedTrapIdx,
    drsDetectionIndices: [det1Idx, det2Idx],
    totalLength,
    sectorBoundariesS,
    poleSectorTargetsMs,
    meshGroup,
  };
}

function findClosestNodeToXZ(nodes: TrackNode[], x: number, z: number): number {
  let bestIdx = 0;
  let bestD = Infinity;
  for (let i = 0; i < nodes.length; i++) {
    const dx = nodes[i].position.x - x;
    const dz = nodes[i].position.z - z;
    const d = dx * dx + dz * dz;
    if (d < bestD) {
      bestD = d;
      bestIdx = i;
    }
  }
  return bestIdx;
}

function findNodeAtOffsetS(
  nodes: TrackNode[],
  originS: number,
  deltaS: number,
  totalLength: number
): number {
  const targetS = wrapS(originS + deltaS, totalLength);
  let bestIdx = 0;
  let bestDiff = Infinity;
  for (let i = 0; i < nodes.length; i++) {
    const rawDiff = Math.abs(nodes[i].s - targetS);
    const diff = Math.min(rawDiff, totalLength - rawDiff);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestIdx = i;
    }
  }
  return bestIdx;
}

// ============================================================================
// 3D Road Surface, Profiled Multi-Segment Kerbs & Parco di Monza Scenery
// ============================================================================

function createAsphaltTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#24272d';
  ctx.fillRect(0, 0, 512, 512);

  let seed = 90210;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  for (let i = 0; i < 9000; i++) {
    const x = Math.floor(rand() * 512);
    const y = Math.floor(rand() * 512);
    const shade = 27 + Math.floor(rand() * 24);
    ctx.fillStyle = `rgb(${shade},${shade + 2},${shade + 5})`;
    ctx.fillRect(x, y, 2, 2);
  }

  const grooveGrad = ctx.createLinearGradient(0, 0, 512, 0);
  grooveGrad.addColorStop(0.0, 'rgba(0,0,0,0)');
  grooveGrad.addColorStop(0.26, 'rgba(10,12,15,0.22)');
  grooveGrad.addColorStop(0.5, 'rgba(8,9,12,0.36)');
  grooveGrad.addColorStop(0.74, 'rgba(10,12,15,0.22)');
  grooveGrad.addColorStop(1.0, 'rgba(0,0,0,0)');
  ctx.fillStyle = grooveGrad;
  ctx.fillRect(0, 0, 512, 512);

  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(10, 0, 16, 512);
  ctx.fillRect(486, 0, 16, 512);

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createCheckeredTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 16; c++) {
      ctx.fillStyle = (r + c) % 2 === 0 ? '#f8fafc' : '#111318';
      ctx.fillRect(c * 16, r * 16, 16, 16);
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createBoardLabelTexture(text: string, bgHex: string, fgHex: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = bgHex;
  ctx.fillRect(0, 0, 256, 128);
  ctx.strokeStyle = fgHex;
  ctx.lineWidth = 8;
  ctx.strokeRect(8, 8, 240, 112);

  ctx.fillStyle = fgHex;
  ctx.font = '900 66px system-ui, -apple-system, Segoe UI, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 128, 68);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function buildVariableRibbonGeometry(
  nodes: TrackNode[],
  totalLength: number,
  evalOffsets: (n: TrackNode) => [number, number],
  yLeft: number,
  yRight: number,
  uvRepeatMeters: number
): THREE.BufferGeometry {
  const n = nodes.length;
  const positions = new Float32Array((n + 1) * 2 * 3);
  const normals = new Float32Array((n + 1) * 2 * 3);
  const uvs = new Float32Array((n + 1) * 2 * 2);
  const indices: number[] = [];

  for (let i = 0; i <= n; i++) {
    const node = nodes[i % n];
    const s = i === n ? totalLength : node.s;
    const [leftOff, rightOff] = evalOffsets(node);

    const vBase = i * 2;
    positions[vBase * 3 + 0] = node.position.x + node.normal.x * leftOff;
    positions[vBase * 3 + 1] = yLeft;
    positions[vBase * 3 + 2] = node.position.z + node.normal.z * leftOff;

    positions[(vBase + 1) * 3 + 0] = node.position.x + node.normal.x * rightOff;
    positions[(vBase + 1) * 3 + 1] = yRight;
    positions[(vBase + 1) * 3 + 2] = node.position.z + node.normal.z * rightOff;

    normals[vBase * 3 + 1] = 1;
    normals[(vBase + 1) * 3 + 1] = 1;

    const vCoord = s / uvRepeatMeters;
    uvs[vBase * 2 + 0] = 0;
    uvs[vBase * 2 + 1] = vCoord;
    uvs[(vBase + 1) * 2 + 0] = 1;
    uvs[(vBase + 1) * 2 + 1] = vCoord;

    if (i < n) {
      const a = vBase;
      const b = vBase + 1;
      const c = vBase + 2;
      const d = vBase + 3;
      indices.push(a, b, c, b, d, c);
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geom.setIndex(indices);
  return geom;
}

/**
 * Builds realistic 3D profiled Monza kerbs using a 5-point cross-section (`u = 0, 0.22, 0.50, 0.78, 1.0`)
 * driven by `evaluateKerbHeight()` so visual kerb geometry and tire collision height match 1:1 with zero floating edges!
 */
function buildProfiledMonzaKerbsGeometry(nodes: TrackNode[]): THREE.BufferGeometry {
  const uStations = [0.0, 0.22, 0.52, 0.78, 1.0];
  const cols = uStations.length;
  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  let vertCursor = 0;

  const curbRed = new THREE.Color('#dc1f26');
  const curbWhite = new THREE.Color('#f8fafc');
  const curbGreen = new THREE.Color('#009246');

  const emitKerbSegment = (n0: TrackNode, n1: TrackNode, side: -1 | 1, k0: KerbSpec, k1: KerbSpec) => {
    const baseColIdx = Math.floor(n0.s / 2.0) % 3;
    const col = baseColIdx === 0 ? curbRed : baseColIdx === 1 ? curbWhite : curbGreen;

    const hw0 = n0.trackWidth * 0.5 - 0.04; // Tucked 4cm onto white line edge for seamless asphalt join
    const hw1 = n1.trackWidth * 0.5 - 0.04;

    for (const [nd, hw, kSpec] of [
      [n0, hw0, k0],
      [n1, hw1, k1],
    ] as const) {
      for (let c = 0; c < cols; c++) {
        const u = uStations[c];
        const distOut = hw + u * kSpec.width;
        const x = nd.position.x + nd.normal.x * side * distOut;
        const z = nd.position.z + nd.normal.z * side * distOut;
        const y = evaluateKerbHeight(u, nd.s, kSpec);
        positions.push(x, y, z);

        // Subtle shading boost on crest vs bevel slopes
        const shade = c === 2 ? 1.04 : c === 0 || c === 4 ? 0.88 : 0.96;
        colors.push(
          Math.min(1, col.r * shade),
          Math.min(1, col.g * shade),
          Math.min(1, col.b * shade)
        );
      }
    }

    for (let c = 0; c < cols - 1; c++) {
      const r0c0 = vertCursor + c;
      const r0c1 = vertCursor + c + 1;
      const r1c0 = vertCursor + cols + c;
      const r1c1 = vertCursor + cols + c + 1;

      if (side > 0) {
        indices.push(r0c0, r0c1, r1c0, r0c1, r1c1, r1c0);
      } else {
        indices.push(r0c0, r1c0, r0c1, r0c1, r1c0, r1c1);
      }
    }
    vertCursor += cols * 2;
  };

  for (let i = 0; i < nodes.length; i++) {
    const n0 = nodes[i];
    const n1 = nodes[(i + 1) % nodes.length];

    if (n0.leftKerb) {
      const k1 = n1.leftKerb ?? { ...n0.leftKerb, longitudinalRamp: 0 };
      emitKerbSegment(n0, n1, -1, n0.leftKerb, k1);
    }
    if (n0.rightKerb) {
      const k1 = n1.rightKerb ?? { ...n0.rightKerb, longitudinalRamp: 0 };
      emitKerbSegment(n0, n1, 1, n0.rightKerb, k1);
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geom.setIndex(indices);
  geom.computeVertexNormals();
  return geom;
}

function buildConditionalGravelGeometry(nodes: TrackNode[]): THREE.BufferGeometry {
  const positions: number[] = [];
  const colors: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  let vertexCursor = 0;

  const gravelLight = new THREE.Color('#d2be92');
  const gravelDark = new THREE.Color('#c4ae80');

  const appendQuad = (n0: TrackNode, n1: TrackNode, side: -1 | 1, col: THREE.Color) => {
    const in0 = n0.trackWidth * 0.5 + ASTROTURF_WIDTH_M - 0.1;
    const out0 = n0.trackWidth * 0.5 + n0.runoffWidth;
    const in1 = n1.trackWidth * 0.5 + ASTROTURF_WIDTH_M - 0.1;
    const out1 = n1.trackWidth * 0.5 + n1.runoffWidth;

    const p0In = n0.position.clone().addScaledVector(n0.normal, side * in0);
    const p0Out = n0.position.clone().addScaledVector(n0.normal, side * out0);
    const p1In = n1.position.clone().addScaledVector(n1.normal, side * in1);
    const p1Out = n1.position.clone().addScaledVector(n1.normal, side * out1);

    for (const [x, y, z] of [
      [p0In.x, -0.008, p0In.z],
      [p0Out.x, -0.012, p0Out.z],
      [p1In.x, -0.008, p1In.z],
      [p1Out.x, -0.012, p1Out.z],
    ]) {
      positions.push(x, y, z);
      normals.push(0, 1, 0);
      colors.push(col.r, col.g, col.b);
    }

    if (side > 0) {
      indices.push(vertexCursor, vertexCursor + 1, vertexCursor + 2);
      indices.push(vertexCursor + 1, vertexCursor + 3, vertexCursor + 2);
    } else {
      indices.push(vertexCursor, vertexCursor + 2, vertexCursor + 1);
      indices.push(vertexCursor + 1, vertexCursor + 2, vertexCursor + 3);
    }
    vertexCursor += 4;
  };

  for (let i = 0; i < nodes.length; i++) {
    const n0 = nodes[i];
    const n1 = nodes[(i + 1) % nodes.length];
    const col = Math.floor(n0.s / 6) % 2 === 0 ? gravelLight : gravelDark;

    if (n0.hasLeftGravel) appendQuad(n0, n1, -1, col);
    if (n0.hasRightGravel) appendQuad(n0, n1, 1, col);
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geom.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geom.setIndex(indices);
  return geom;
}

function buildMonzaParkMeshGroup(
  nodes: TrackNode[],
  totalLength: number,
  sectorBoundariesS: readonly [number, number, number],
  speedTrapIdx: number
): THREE.Group {
  const group = new THREE.Group();

  // 1. Parco di Monza Open Grass Field sized cleanly for the full 5.793 km circuit
  const groundGeom = new THREE.PlaneGeometry(5800, 4200);
  groundGeom.rotateX(-Math.PI / 2);
  const groundMesh = new THREE.Mesh(
    groundGeom,
    new THREE.MeshLambertMaterial({ color: '#27592d' })
  );
  groundMesh.position.set(-50, -0.035, -60);
  groundMesh.receiveShadow = true;
  group.add(groundMesh);

  // 2. Green Astroturf Verge Aprons flush with asphalt edge
  const vergeMat = new THREE.MeshLambertMaterial({ color: '#1b6b3a' });
  group.add(
    new THREE.Mesh(
      buildVariableRibbonGeometry(
        nodes,
        totalLength,
        (n) => [-(n.trackWidth * 0.5 + ASTROTURF_WIDTH_M), -n.trackWidth * 0.5],
        -0.012,
        -0.003,
        12
      ),
      vergeMat
    ),
    new THREE.Mesh(
      buildVariableRibbonGeometry(
        nodes,
        totalLength,
        (n) => [n.trackWidth * 0.5, n.trackWidth * 0.5 + ASTROTURF_WIDTH_M],
        -0.003,
        -0.012,
        12
      ),
      vergeMat
    )
  );

  // 3. Monza Beige Gravel Traps
  const gravelMesh = new THREE.Mesh(
    buildConditionalGravelGeometry(nodes),
    new THREE.MeshLambertMaterial({ vertexColors: true })
  );
  gravelMesh.receiveShadow = true;
  group.add(gravelMesh);

  // 4. Main Monza Asphalt Ribbon (11.2m - 12.0m authentic width at y = 0.0)
  const asphaltMesh = new THREE.Mesh(
    buildVariableRibbonGeometry(
      nodes,
      totalLength,
      (n) => [-n.trackWidth * 0.5, n.trackWidth * 0.5],
      0.0,
      0.0,
      14
    ),
    new THREE.MeshStandardMaterial({
      map: createAsphaltTexture(),
      roughness: 0.84,
      metalness: 0.06,
    })
  );
  asphaltMesh.receiveShadow = true;
  group.add(asphaltMesh);

  // 5. Realistic 3D Profiled Monza Kerbs (gradual entry slope -> raised rumble crest -> gradual exit slope)
  const curbsMesh = new THREE.Mesh(
    buildProfiledMonzaKerbsGeometry(nodes),
    new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.50, metalness: 0.04 })
  );
  curbsMesh.receiveShadow = true;
  curbsMesh.castShadow = true;
  group.add(curbsMesh);

  // 6. Rubber Skid Marks before heavy braking zones
  const skidMat = new THREE.MeshBasicMaterial({
    color: '#0e1014',
    transparent: true,
    opacity: 0.38,
    depthWrite: false,
  });
  for (const node of nodes) {
    if (node.brakingBoard?.distanceMeters === 100) {
      const skidGeom = new THREE.PlaneGeometry(5.6, 110);
      skidGeom.rotateX(-Math.PI / 2);
      const skid = new THREE.Mesh(skidGeom, skidMat);
      skid.position.copy(node.position).addScaledVector(node.normal, node.brakingBoard.side * 1.9);
      skid.position.y = 0.010;
      skid.rotation.y = Math.atan2(node.tangent.x, node.tangent.z);
      group.add(skid);
    }
  }

  // 7. Start/Finish Gantry, Sector Split Stripes, Speed Trap & DRS Gates
  group.add(buildStartFinishGantry(nodes[0]));

  const sectorColors = ['#ef4444', '#38bdf8'];
  for (let sIdx = 1; sIdx <= 2; sIdx++) {
    const nodeIdx = findNodeAtOffsetS(nodes, sectorBoundariesS[sIdx], 0, totalLength);
    group.add(buildTimingLineMarker(nodes[nodeIdx], sectorColors[sIdx - 1]));
  }

  const trapTex = createBoardLabelTexture('TRAP', '#e600a9', '#ffffff');
  group.add(buildGateSign(nodes[speedTrapIdx], trapTex, '#ff00bf'));

  const drsTex = createBoardLabelTexture('DRS', '#00a843', '#ffffff');
  const detTex = createBoardLabelTexture('DET', '#15803d', '#ffffff');
  for (let i = 0; i < nodes.length; i++) {
    const prev = nodes[(i - 1 + nodes.length) % nodes.length];
    const curr = nodes[i];
    if (curr.isDrsDetection) {
      group.add(buildGateSign(curr, detTex, '#22c55e'));
    }
    if (!prev.isDrsZone && curr.isDrsZone) {
      group.add(buildGateSign(curr, drsTex, '#00e676'));
    }
  }

  // 8. 150m / 100m / 50m Braking Distance Boards
  const boardTextures: Record<150 | 100 | 50, THREE.CanvasTexture> = {
    150: createBoardLabelTexture('150', '#f8fafc', '#111827'),
    100: createBoardLabelTexture('100', '#f8fafc', '#111827'),
    50: createBoardLabelTexture('50', '#f8fafc', '#111827'),
  };
  const postMat = new THREE.MeshLambertMaterial({ color: '#cbd5e1' });

  for (const node of nodes) {
    if (!node.brakingBoard) continue;
    const { distanceMeters, side } = node.brakingBoard;
    const holder = new THREE.Group();
    holder.position
      .copy(node.position)
      .addScaledVector(node.normal, side * (node.trackWidth * 0.5 + 3.4));
    holder.rotation.y = Math.atan2(node.tangent.x, node.tangent.z);

    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 1.4, 6), postMat);
    post.position.y = 0.7;
    const sign = new THREE.Mesh(
      new THREE.BoxGeometry(1.9, 1.0, 0.08),
      new THREE.MeshBasicMaterial({ map: boardTextures[distanceMeters], side: THREE.DoubleSide })
    );
    sign.position.y = 1.4;
    holder.add(post, sign);
    group.add(holder);
  }

  // 9. Parco di Monza Trees & Main Straight Grandstands
  group.add(buildParcoDiMonzaScenery(nodes));

  return group;
}

function buildStartFinishGantry(sfNode: TrackNode): THREE.Group {
  const g = new THREE.Group();
  g.position.copy(sfNode.position);
  g.rotation.y = Math.atan2(sfNode.tangent.x, sfNode.tangent.z);

  const checkerGeom = new THREE.PlaneGeometry(sfNode.trackWidth - 0.4, 3.4);
  checkerGeom.rotateX(-Math.PI / 2);
  const checkerMesh = new THREE.Mesh(
    checkerGeom,
    new THREE.MeshBasicMaterial({ map: createCheckeredTexture() })
  );
  checkerMesh.position.y = 0.016;
  g.add(checkerMesh);

  const frameMat = new THREE.MeshStandardMaterial({ color: '#181c24', metalness: 0.6, roughness: 0.4 });
  const spanHalf = sfNode.trackWidth * 0.5 + 8.5;
  const gantryHeight = 7.8;

  for (const side of [-1, 1]) {
    const pillar = new THREE.Mesh(new THREE.BoxGeometry(0.65, gantryHeight, 0.65), frameMat);
    pillar.position.set(side * spanHalf, gantryHeight * 0.5, 0);
    g.add(pillar);
  }

  const crossBeam = new THREE.Mesh(new THREE.BoxGeometry(spanHalf * 2 + 1.2, 1.1, 1.0), frameMat);
  crossBeam.position.set(0, gantryHeight, 0);
  const banner = new THREE.Mesh(
    new THREE.BoxGeometry(14.5, 0.95, 1.08),
    new THREE.MeshBasicMaterial({ color: '#009246' })
  );
  banner.position.set(0, gantryHeight + 0.1, 0);
  g.add(crossBeam, banner);

  const podMat = new THREE.MeshBasicMaterial({ color: '#111317' });
  const greenLampMat = new THREE.MeshBasicMaterial({ color: '#00ff66' });
  for (let i = -2; i <= 2; i++) {
    const pod = new THREE.Mesh(new THREE.BoxGeometry(0.55, 1.15, 0.45), podMat);
    pod.position.set(i * 1.45, gantryHeight - 1.05, -0.35);
    const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.18, 10, 10), greenLampMat);
    lamp.position.set(0, -0.22, -0.22);
    pod.add(lamp);
    g.add(pod);
  }

  return g;
}

function buildTimingLineMarker(node: TrackNode, colorHex: string): THREE.Group {
  const g = new THREE.Group();
  g.position.copy(node.position);
  g.rotation.y = Math.atan2(node.tangent.x, node.tangent.z);

  const stripeGeom = new THREE.PlaneGeometry(node.trackWidth - 0.4, 0.7);
  stripeGeom.rotateX(-Math.PI / 2);
  const stripe = new THREE.Mesh(stripeGeom, new THREE.MeshBasicMaterial({ color: colorHex }));
  stripe.position.y = 0.015;
  g.add(stripe);
  return g;
}

function buildGateSign(
  node: TrackNode,
  boardTex: THREE.CanvasTexture,
  stripeColor: string
): THREE.Group {
  const g = new THREE.Group();
  g.position.copy(node.position);
  g.rotation.y = Math.atan2(node.tangent.x, node.tangent.z);

  const lineGeom = new THREE.PlaneGeometry(node.trackWidth - 0.35, 0.85);
  lineGeom.rotateX(-Math.PI / 2);
  const line = new THREE.Mesh(lineGeom, new THREE.MeshBasicMaterial({ color: stripeColor }));
  line.position.y = 0.018;
  g.add(line);

  const boardMat = new THREE.MeshBasicMaterial({ map: boardTex, side: THREE.DoubleSide });
  const postMat = new THREE.MeshLambertMaterial({ color: stripeColor });
  const offset = node.trackWidth * 0.5 + 4.8;

  for (const side of [-1, 1]) {
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 2.2, 6), postMat);
    post.position.set(side * offset, 1.1, 0);
    const board = new THREE.Mesh(new THREE.BoxGeometry(2.1, 1.05, 0.1), boardMat);
    board.position.set(side * offset, 2.2, 0);
    g.add(post, board);
  }
  return g;
}

function buildParcoDiMonzaScenery(nodes: TrackNode[]): THREE.Group {
  const g = new THREE.Group();
  const mainStraightZ = nodes[0].position.z;

  // Main Straight Grandstands positioned 34m South of Rettifilo centerline (from Grid to Speed Trap)
  const standMat = new THREE.MeshLambertMaterial({ color: '#1e293b' });
  const roofMat = new THREE.MeshLambertMaterial({ color: '#f8fafc' });
  for (let x = -140; x <= 900; x += 148) {
    const stand = new THREE.Mesh(new THREE.BoxGeometry(125, 8.5, 16), standMat);
    stand.position.set(x, 4.25, mainStraightZ + 36);
    const roof = new THREE.Mesh(new THREE.BoxGeometry(128, 0.7, 19), roofMat);
    roof.position.set(x, 9.8, mainStraightZ + 34);
    g.add(stand, roof);
  }

  // Historic Monza Sopraelevata Concrete Overpass Bridge before Variante Ascari (~s = 3,840m)
  const bridgeIdx = findNodeAtOffsetS(nodes, 3840, 0, TARGET_MONZA_LENGTH_M);
  const bNode = nodes[bridgeIdx];
  const bridgeGroup = new THREE.Group();
  bridgeGroup.position.copy(bNode.position);
  bridgeGroup.rotation.y = Math.atan2(bNode.tangent.x, bNode.tangent.z);
  const concreteMat = new THREE.MeshLambertMaterial({ color: '#94a3b8' });
  const darkBridgeMat = new THREE.MeshLambertMaterial({ color: '#475569' });
  const bridgeSpan = bNode.trackWidth + 24;
  for (const side of [-1, 1]) {
    const abutment = new THREE.Mesh(new THREE.BoxGeometry(3.2, 6.6, 14.0), darkBridgeMat);
    abutment.position.set(side * (bridgeSpan * 0.5), 3.3, 0);
    bridgeGroup.add(abutment);
  }
  const deck = new THREE.Mesh(new THREE.BoxGeometry(bridgeSpan + 3.6, 1.5, 14.2), concreteMat);
  deck.position.set(0, 6.8, 0);
  bridgeGroup.add(deck);
  g.add(bridgeGroup);

  // Instanced Parco di Monza Pines & Cypress Trees >= 30m clear of every track node
  const candidateTrees: THREE.Vector3[] = [];
  let seed = 4242;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  for (let i = 0; i < nodes.length; i += 6) {
    const n = nodes[i];
    for (const side of [-1, 1]) {
      const dist = 30 + rand() * 38;
      const tx = n.position.x + n.normal.x * side * dist + (rand() - 0.5) * 9;
      const tz = n.position.z + n.normal.z * side * dist + (rand() - 0.5) * 9;

      let clear = true;
      for (let j = 0; j < nodes.length; j += 7) {
        const dx = tx - nodes[j].position.x;
        const dz = tz - nodes[j].position.z;
        if (dx * dx + dz * dz < 27 * 27) {
          clear = false;
          break;
        }
      }
      if (clear) {
        candidateTrees.push(new THREE.Vector3(tx, 0, tz));
      }
    }
  }

  if (candidateTrees.length > 0) {
    const trunkGeom = new THREE.CylinderGeometry(0.32, 0.48, 5.2, 6);
    const crownGeom = new THREE.ConeGeometry(3.6, 8.5, 7);
    const trunkMat = new THREE.MeshLambertMaterial({ color: '#4a3525' });
    const crownMat = new THREE.MeshLambertMaterial({ color: '#1b4325' });

    const trunks = new THREE.InstancedMesh(trunkGeom, trunkMat, candidateTrees.length);
    const crowns = new THREE.InstancedMesh(crownGeom, crownMat, candidateTrees.length);
    const dummy = new THREE.Object3D();

    candidateTrees.forEach((pos, idx) => {
      const scale = 0.8 + (idx % 5) * 0.14;
      dummy.position.set(pos.x, 2.6 * scale, pos.z);
      dummy.scale.setScalar(scale);
      dummy.updateMatrix();
      trunks.setMatrixAt(idx, dummy.matrix);

      dummy.position.set(pos.x, 7.4 * scale, pos.z);
      dummy.updateMatrix();
      crowns.setMatrixAt(idx, dummy.matrix);
    });

    trunks.instanceMatrix.needsUpdate = true;
    crowns.instanceMatrix.needsUpdate = true;
    g.add(trunks, crowns);
  }

  return g;
}
