import * as THREE from 'three';
import { F1CarMesh } from '../entities/F1CarMesh';
import {
  PhysicsEnvironmentContext,
  createInitialCarState,
  stepVehiclePhysics,
} from '../physics/VehiclePhysics';
import { PLAYER_CAR_SPECS } from '../storage/RaceStorage';
import { TrackCollisionSystem } from '../track/Collision';
import { DynamicRacingLine } from '../track/RacingLine';
import {
  AIDifficulty,
  AIDrivingStyle,
  CarState,
  ControlInput,
  PlayerCarId,
  TireCompoundId,
  TrackData,
} from '../types';

export interface AIDriverProfile {
  code: string;
  name: string;
  carId: PlayerCarId;
  teamName: string;
  primaryHex: string;
  accentHex: string;
  style: AIDrivingStyle;
  preferredCompound: TireCompoundId;
  baseSkillOffset: number; // -0.02..+0.02 natural spread across the grid
}

export const AI_DRIVER_ROSTER: readonly AIDriverProfile[] = [
  {
    code: 'VER',
    name: 'M. Verstappen',
    carId: 'RB19',
    teamName: 'Oracle Red Bull Racing',
    primaryHex: '#1e3a8a',
    accentHex: '#ef4444',
    style: 'AGGRESSIVE',
    preferredCompound: 'SOFT',
    baseSkillOffset: 0.022,
  },
  {
    code: 'NOR',
    name: 'L. Norris',
    carId: 'MCL39',
    teamName: 'McLaren Formula 1 Team',
    primaryHex: '#ff7a00',
    accentHex: '#00b5cc',
    style: 'BALANCED',
    preferredCompound: 'SOFT',
    baseSkillOffset: 0.019,
  },
  {
    code: 'HAM',
    name: 'L. Hamilton',
    carId: 'W11',
    teamName: 'Mercedes-AMG Petronas F1',
    primaryHex: '#00d2be',
    accentHex: '#111827',
    style: 'AGGRESSIVE',
    preferredCompound: 'MEDIUM',
    baseSkillOffset: 0.017,
  },
  {
    code: 'LEC',
    name: 'C. Leclerc',
    carId: 'SF24',
    teamName: 'Scuderia Ferrari HP',
    primaryHex: '#dc0a14',
    accentHex: '#facc15',
    style: 'AGGRESSIVE',
    preferredCompound: 'SOFT',
    baseSkillOffset: 0.015,
  },
  {
    code: 'PIA',
    name: 'O. Piastri',
    carId: 'MCL39',
    teamName: 'McLaren Formula 1 Team',
    primaryHex: '#fb923c',
    accentHex: '#06b6d4',
    style: 'BALANCED',
    preferredCompound: 'MEDIUM',
    baseSkillOffset: 0.010,
  },
  {
    code: 'SAI',
    name: 'C. Sainz',
    carId: 'SF24',
    teamName: 'Scuderia Ferrari HP',
    primaryHex: '#b91c1c',
    accentHex: '#fde047',
    style: 'DEFENSIVE',
    preferredCompound: 'MEDIUM',
    baseSkillOffset: 0.006,
  },
  {
    code: 'RUS',
    name: 'G. Russell',
    carId: 'W11',
    teamName: 'Mercedes-AMG Petronas F1',
    primaryHex: '#14b8a6',
    accentHex: '#cbd5e1',
    style: 'BALANCED',
    preferredCompound: 'HARD',
    baseSkillOffset: 0.002,
  },
  {
    code: 'PER',
    name: 'S. Perez',
    carId: 'RB19',
    teamName: 'Oracle Red Bull Racing',
    primaryHex: '#1d4ed8',
    accentHex: '#facc15',
    style: 'DEFENSIVE',
    preferredCompound: 'MEDIUM',
    baseSkillOffset: -0.004,
  },
  {
    code: 'BOT',
    name: 'V. Bottas',
    carId: 'W11',
    teamName: 'Mercedes-AMG Petronas F1',
    primaryHex: '#2dd4bf',
    accentHex: '#0f172a',
    style: 'DEFENSIVE',
    preferredCompound: 'HARD',
    baseSkillOffset: -0.010,
  },
];

interface DifficultyTuning {
  cornerSpeedScale: number;
  straightThrottleCap: number;
  brakeDecelConfidence: number;
  gripModifier: number;
  drsUseChance: number;
}

const DIFFICULTY_TUNING: Record<AIDifficulty, DifficultyTuning> = {
  EASY: {
    cornerSpeedScale: 0.81,
    straightThrottleCap: 0.84,
    brakeDecelConfidence: 0.82,
    gripModifier: 0.90,
    drsUseChance: 0.4,
  },
  NORMAL: {
    cornerSpeedScale: 0.90,
    straightThrottleCap: 0.93,
    brakeDecelConfidence: 0.92,
    gripModifier: 0.96,
    drsUseChance: 0.75,
  },
  HARD: {
    cornerSpeedScale: 0.97,
    straightThrottleCap: 0.99,
    brakeDecelConfidence: 1.0,
    gripModifier: 1.01,
    drsUseChance: 0.95,
  },
  EXPERT: {
    cornerSpeedScale: 1.03,
    straightThrottleCap: 1.0,
    brakeDecelConfidence: 1.07,
    gripModifier: 1.05,
    drsUseChance: 1.0,
  },
};

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function wrapS(s: number, totalLength: number): number {
  return ((s % totalLength) + totalLength) % totalLength;
}

function shortestAngleDelta(fromRad: number, toRad: number): number {
  let diff = (toRad - fromRad) % (Math.PI * 2);
  if (diff > Math.PI) diff -= Math.PI * 2;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return diff;
}

export interface TrafficCarSnapshot {
  id: string;
  trackS: number;
  lateralOffset: number;
  forwardSpeedMs: number;
}

/**
 * Autonomous Formula 1 AI Rival powered by the exact same 120Hz `stepVehiclePhysics` dynamics
 * as the player, featuring racing-line tracking, corner braking anticipation, slipstream overtaking,
 * defensive inside-line positioning, traffic collision avoidance, and distinct driving styles.
 */
export class AIRacer {
  public readonly id: string;
  public readonly profile: AIDriverProfile;
  public readonly mesh: F1CarMesh;
  public readonly collider: TrackCollisionSystem;
  public car: CarState;

  public currentLap = 0;
  public currentLapTimeMs = 0;
  public bestLapMs: number | null = null;
  public totalRaceTimeMs = 0;
  public finishedRace = false;
  public finishTimeMs = 0;

  public trackS = 0;
  public lateralOffset = 0;
  private prevTrackS = 0;
  private closestNodeIdx = 0;
  private lastEnv: PhysicsEnvironmentContext = {
    surface: 'ASPHALT',
    isInDrsZone: false,
    isOnCurb: false,
    isOffTrack: false,
  };

  private smoothedLateralLaneOffset = 0;
  private reactionLaunchDelaySec = 0;
  private readonly interpPos = new THREE.Vector3();

  constructor(
    index: number,
    profile: AIDriverProfile,
    track: TrackData,
    spawnPos: THREE.Vector3,
    spawnHeading: number,
    difficulty: AIDifficulty
  ) {
    this.id = `ai_${index}_${profile.code}`;
    this.profile = profile;
    this.collider = new TrackCollisionSystem(track.nodes, track.totalLength);

    const spec = PLAYER_CAR_SPECS[profile.carId];
    this.mesh = new F1CarMesh({
      useExternalGlb: true,
      glbUrl: spec.glbUrl,
      primaryColorHex: profile.primaryHex,
      accentColorHex: profile.accentHex,
      enableSmoke: false,
    });

    this.car = createInitialCarState(
      spawnPos,
      spawnHeading,
      profile.preferredCompound,
      0,
      profile.carId
    );
    this.resetOnGrid(spawnPos, spawnHeading, difficulty);
  }

  public resetOnGrid(
    spawnPos: THREE.Vector3,
    spawnHeading: number,
    difficulty: AIDifficulty
  ): void {
    this.car = createInitialCarState(
      spawnPos,
      spawnHeading,
      this.profile.preferredCompound,
      0,
      this.profile.carId
    );
    this.car.throttle = 0;

    const q = this.collider.queryPosition(spawnPos);
    this.collider.resetHint(q.nodeIndex);
    this.trackS = q.trackS;
    this.prevTrackS = q.trackS;
    this.lateralOffset = q.lateralOffset;
    this.closestNodeIdx = q.nodeIndex;

    this.currentLap = 0;
    this.currentLapTimeMs = 0;
    this.bestLapMs = null;
    this.totalRaceTimeMs = 0;
    this.finishedRace = false;
    this.finishTimeMs = 0;

    this.smoothedLateralLaneOffset = q.lateralOffset;

    // Realistic F1 lights-out reaction time (0.08s Expert .. 0.34s Easy)
    const baseDelay =
      difficulty === 'EXPERT' ? 0.08 : difficulty === 'HARD' ? 0.14 : difficulty === 'NORMAL' ? 0.22 : 0.32;
    this.reactionLaunchDelaySec = baseDelay + Math.random() * 0.09;

    this.lastEnv = {
      surface: 'ASPHALT',
      isInDrsZone: q.node.isDrsZone,
      isOnCurb: false,
      isOffTrack: false,
    };
  }

  /**
   * Computes total continuous race progress in meters for instant live standings sorting.
   */
  public getRaceDistanceProgress(totalLength: number): number {
    if (this.currentLap <= 0) {
      // On grid just behind S/F line -> negative small distance before crossing S/F into Lap 1
      const beforeLine = this.trackS > totalLength * 0.5 ? this.trackS - totalLength : this.trackS;
      return beforeLine;
    }
    return (this.currentLap - 1) * totalLength + this.trackS;
  }

  public stepAI(
    track: TrackData,
    racingLine: DynamicRacingLine,
    traffic: readonly TrafficCarSnapshot[],
    difficulty: AIDifficulty,
    lightsOutActive: boolean,
    totalRaceLaps: number,
    dt: number
  ): void {
    const tuning = DIFFICULTY_TUNING[difficulty];
    const style = this.profile.style;

    // Hold brakes on grid before lights go out!
    if (!lightsOutActive) {
      stepVehiclePhysics(
        this.car,
        {
          throttle: 0.35,
          brake: 1.0,
          steer: 0,
          drsToggleRequested: false,
          shiftUpRequested: false,
          shiftDownRequested: false,
        },
        this.lastEnv,
        dt
      );
      return;
    }

    if (this.reactionLaunchDelaySec > 0) {
      this.reactionLaunchDelaySec -= dt;
      stepVehiclePhysics(
        this.car,
        {
          throttle: 0.5,
          brake: 0.4,
          steer: 0,
          drsToggleRequested: false,
          shiftUpRequested: false,
          shiftDownRequested: false,
        },
        this.lastEnv,
        dt
      );
      return;
    }

    const input = this.computeDrivingDecision(track, racingLine, traffic, tuning, style, dt);

    // Apply subtle difficulty grip modifier without mutating compound wear state permanently
    const baseGrip = this.car.tire.gripMultiplier;
    const skillMult = tuning.gripModifier + this.profile.baseSkillOffset;
    this.car.tire.gripMultiplier = baseGrip * skillMult;
    stepVehiclePhysics(this.car, input, this.lastEnv, dt);
    this.car.tire.gripMultiplier = this.car.tire.gripMultiplier / Math.max(0.5, skillMult);

    const col = this.collider.resolveCarCollision(this.car);
    this.closestNodeIdx = col.closestNodeIndex;
    this.trackS = col.trackS;
    this.lateralOffset = col.lateralOffset;
    this.lastEnv = {
      surface: col.surface,
      isInDrsZone: col.isInDrsZone,
      isOnCurb: col.isOnCurb,
      isOffTrack: col.isOffTrack,
      wheelContacts: col.wheelContacts,
    };

    this.updateLapProgress(track.totalLength, totalRaceLaps, dt);
    this.prevTrackS = col.trackS;
  }

  private computeDrivingDecision(
    track: TrackData,
    racingLine: DynamicRacingLine,
    traffic: readonly TrafficCarSnapshot[],
    tuning: DifficultyTuning,
    style: AIDrivingStyle,
    dt: number
  ): ControlInput {
    const nodes = track.nodes;
    const n = nodes.length;
    const totalLen = track.totalLength;
    const nodeSpacing = totalLen / n;
    const vFwd = Math.max(0, this.car.forwardSpeed);

    // 1. Base target lateral offset from optimal racing line at lookahead node
    const lookaheadMeters = clamp(13.5 + vFwd * 0.40, 14, 46);
    const lookaheadSteps = Math.max(2, Math.round(lookaheadMeters / nodeSpacing));
    const targetNodeIdx = (this.closestNodeIdx + lookaheadSteps) % n;
    const targetNode = nodes[targetNodeIdx];

    let desiredLat = racingLine.getOptimalLateralOffset(targetNodeIdx);

    // 2. Scan nearby traffic for Overtaking, Defensive Blocking & Collision Avoidance
    const baseOvertakeRange = style === 'AGGRESSIVE' ? 54 : style === 'BALANCED' ? 46 : 38;
    const overtakeRange = baseOvertakeRange + Math.max(0, vFwd - 50) * 0.45;
    const defendRange = style === 'DEFENSIVE' ? 32 : style === 'BALANCED' ? 22 : 14;

    let closestAheadDist = Infinity;
    let carAhead: TrafficCarSnapshot | null = null;
    let closestBehindDist = Infinity;
    let carBehind: TrafficCarSnapshot | null = null;
    let leftLaneBlocked = false;
    let rightLaneBlocked = false;

    for (const other of traffic) {
      if (other.id === this.id) continue;
      const dAhead = wrapS(other.trackS - this.trackS, totalLen);
      const dBehind = wrapS(this.trackS - other.trackS, totalLen);

      // Check cars immediately alongside (+-7.5m longitudinally) so we never sideswipe!
      if (dAhead < 7.5 || dBehind < 7.5) {
        const latDiff = other.lateralOffset - this.lateralOffset;
        if (latDiff < -0.6 && latDiff > -3.8) leftLaneBlocked = true;
        if (latDiff > 0.6 && latDiff < 3.8) rightLaneBlocked = true;
      }

      if (dAhead > 0.5 && dAhead < overtakeRange && dAhead < closestAheadDist) {
        closestAheadDist = dAhead;
        carAhead = other;
      }
      if (dBehind > 1.0 && dBehind < defendRange && dBehind < closestBehindDist) {
        closestBehindDist = dBehind;
        carBehind = other;
      }
    }

    let trafficCheckBrake = 0;
    let trafficThrottleScale = 1.0;
    let isActivelyOvertaking = false;
    const safeHalfCorridor = targetNode.trackWidth * 0.5 - 1.25;

    // Overtaking maneuver when closing on a slower car ahead
    if (carAhead) {
      const closingSpeed = vFwd - carAhead.forwardSpeedMs;
      const latGap = Math.abs(this.lateralOffset - carAhead.lateralOffset);

      if ((closingSpeed > 0.8 || closestAheadDist < 28) && latGap < 2.55) {
        // Choose wider open side of track that isn't occupied alongside
        const leftSpace = safeHalfCorridor + carAhead.lateralOffset;
        const rightSpace = safeHalfCorridor - carAhead.lateralOffset;

        if (!leftLaneBlocked && leftSpace >= 2.2 && (leftSpace >= rightSpace || rightLaneBlocked)) {
          desiredLat = clamp(carAhead.lateralOffset - 2.75, -safeHalfCorridor, safeHalfCorridor);
          isActivelyOvertaking = true;
        } else if (!rightLaneBlocked && rightSpace >= 2.2) {
          desiredLat = clamp(carAhead.lateralOffset + 2.75, -safeHalfCorridor, safeHalfCorridor);
          isActivelyOvertaking = true;
        } else if (closestAheadDist < 18) {
          // Boxed in behind traffic with no safe gap -> check-up throttle/brake to avoid rear-ending!
          trafficThrottleScale = clamp((closestAheadDist - 7.5) / 8.5, 0.0, 0.7);
          if (closingSpeed > 2.2 || closestAheadDist < 10.5) {
            trafficCheckBrake = clamp((closingSpeed * 0.12) + (11 - closestAheadDist) * 0.12, 0.1, 0.85);
          }
        }
      }
    } else if (carBehind && Math.abs(targetNode.curvature) < 0.008) {
      // Defend position on approach to upcoming corner by covering the inside line cleanly
      const furtherNode = nodes[(this.closestNodeIdx + lookaheadSteps + 12) % n];
      if (Math.abs(furtherNode.curvature) > 0.006) {
        const insideSign = Math.sign(furtherNode.curvature); // >0 right-hander -> +offset is inside!
        const defendBias = style === 'DEFENSIVE' ? 2.6 : 1.7;
        const defendTarget = clamp(insideSign * defendBias, -(safeHalfCorridor - 1.2), safeHalfCorridor - 1.2);
        if (
          (defendTarget < this.lateralOffset && !leftLaneBlocked) ||
          (defendTarget > this.lateralOffset && !rightLaneBlocked)
        ) {
          desiredLat = THREE.MathUtils.lerp(desiredLat, defendTarget, 0.7);
        }
      }
    }

    // Rejoin centerline smoothly if pushed off-track
    if (this.car.isOffTrack) {
      desiredLat = 0;
    }

    const baseRate = style === 'AGGRESSIVE' ? 5.6 : style === 'BALANCED' ? 4.4 : 3.6;
    const laneChangeRate = isActivelyOvertaking ? baseRate * 1.45 : baseRate;
    this.smoothedLateralLaneOffset = THREE.MathUtils.lerp(
      this.smoothedLateralLaneOffset,
      clamp(desiredLat, -safeHalfCorridor, safeHalfCorridor),
      clamp(laneChangeRate * dt, 0, 1)
    );

    // 3. Steering Controller toward 3D World Target Point (closer aim point during slipstream jink)
    const steerTargetNode = isActivelyOvertaking
      ? nodes[(this.closestNodeIdx + Math.max(2, Math.round(20 / nodeSpacing))) % n]
      : targetNode;
    const targetWorldX =
      steerTargetNode.position.x + steerTargetNode.normal.x * this.smoothedLateralLaneOffset;
    const targetWorldZ =
      steerTargetNode.position.z + steerTargetNode.normal.z * this.smoothedLateralLaneOffset;

    const desiredHeading = Math.atan2(
      targetWorldX - this.car.position.x,
      targetWorldZ - this.car.position.z
    );
    const headingError = shortestAngleDelta(this.car.heading, desiredHeading);
    // Remember input.steer: -1 = left (+heading), +1 = right (-heading)
    const steerGain = isActivelyOvertaking ? 4.2 : vFwd > 55 ? 3.2 : 2.5;
    const steerCmd = clamp(-headingError * steerGain, -1, 1);

    // 4. Longitudinal Corner-Speed & Braking Envelope Tracker
    // Note: racingLine.getOptimalSpeedMs() already backward-integrates v^2 aero braking deceleration!
    // Evaluating the envelope ~3-4 nodes (12-16m) ahead compensates for brake actuator ramp time without under-braking from 350 km/h.
    const postFinishCruise = this.finishedRace ? 0.72 : 1.0;
    const cornerScale =
      (tuning.cornerSpeedScale + this.profile.baseSkillOffset) *
      postFinishCruise *
      Math.sqrt(clamp(this.car.tire.gripMultiplier / 1.10, 0.72, 1.08));

    let requiredBrake = trafficCheckBrake;
    let desiredThrottle = tuning.straightThrottleCap * trafficThrottleScale * postFinishCruise;

    const brakeReactionSteps = Math.max(2, Math.round((8 + vFwd * 0.14) / nodeSpacing));
    for (let step = 1; step <= brakeReactionSteps + 3; step++) {
      const scanIdx = (this.closestNodeIdx + step) % n;
      const offLinePenalty =
        Math.abs(this.smoothedLateralLaneOffset - racingLine.getOptimalLateralOffset(scanIdx)) > 2.0
          ? 0.92
          : 1.0;
      const envelopeSpeed = racingLine.getOptimalSpeedMs(scanIdx) * cornerScale * offLinePenalty;
      const excessMs = vFwd - envelopeSpeed;

      if (excessMs > 0.35 && step <= brakeReactionSteps) {
        const urgency = clamp(excessMs / (4.8 * tuning.brakeDecelConfidence), 0.18, 1.0);
        requiredBrake = Math.max(requiredBrake, urgency);
        desiredThrottle = 0;
      } else if (excessMs > -1.2 && envelopeSpeed < 85) {
        desiredThrottle = Math.min(desiredThrottle, 0.22);
      }
    }

    // Smooth throttle modulation in high-steering slow corners & off-track gravel recovery
    if (Math.abs(steerCmd) > 0.72 && vFwd < 34) {
      desiredThrottle = Math.min(desiredThrottle, 0.76);
    }
    if (this.car.isOffTrack) {
      desiredThrottle = Math.min(desiredThrottle, 0.65);
      requiredBrake = Math.min(requiredBrake, 0.35);
    }

    // 5. Intelligent DRS Activation on Straights
    const shouldOpenDrs =
      this.car.drsStatus === 'AVAILABLE' &&
      requiredBrake < 0.02 &&
      Math.abs(steerCmd) < 0.18 &&
      vFwd > 30 &&
      !this.finishedRace &&
      tuning.drsUseChance >= 0.5;

    return {
      throttle: requiredBrake > 0.05 ? 0 : desiredThrottle,
      brake: requiredBrake,
      steer: steerCmd,
      drsToggleRequested: shouldOpenDrs,
      shiftUpRequested: false,
      shiftDownRequested: false,
    };
  }

  private updateLapProgress(totalLen: number, totalRaceLaps: number, dt: number): void {
    const dtMs = dt * 1_000;
    if (this.currentLap > 0 && !this.finishedRace) {
      this.currentLapTimeMs += dtMs;
      this.totalRaceTimeMs += dtMs;
    } else if (this.currentLap === 0) {
      // Accumulate time from lights-out even during the few meters from grid slot to Start/Finish line!
      this.totalRaceTimeMs += dtMs;
    }

    const crossedForward =
      this.prevTrackS > totalLen * 0.75 &&
      this.trackS < totalLen * 0.25 &&
      this.car.forwardSpeed > 2;

    if (crossedForward) {
      const distBefore = totalLen - this.prevTrackS;
      const fracAfter = clamp(this.trackS / Math.max(1e-4, distBefore + this.trackS), 0, 1);
      const overflowMs = fracAfter * dtMs;

      if (this.currentLap > 0 && !this.finishedRace) {
        const lapFinalMs = Math.max(1, this.currentLapTimeMs - overflowMs);
        if (this.bestLapMs === null || lapFinalMs < this.bestLapMs) {
          this.bestLapMs = lapFinalMs;
        }

        if (this.currentLap >= totalRaceLaps) {
          this.finishedRace = true;
          this.finishTimeMs = Math.max(1, this.totalRaceTimeMs - overflowMs);
          this.currentLap = totalRaceLaps;
          return;
        }
      }

      this.currentLap += 1;
      this.currentLapTimeMs = overflowMs;
    }
  }

  public syncVisualMesh(alpha: number, frameDt: number): void {
    this.interpPos.lerpVectors(this.car.previousPosition, this.car.position, alpha);
    const diff = shortestAngleDelta(this.car.previousHeading, this.car.heading);
    const interpHeading = this.car.previousHeading + diff * alpha;
    this.mesh.syncFromCarState(this.car, this.interpPos, interpHeading, frameDt);
  }
}
