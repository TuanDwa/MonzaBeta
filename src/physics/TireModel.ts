import { ThermalWindowState, TireCompound, TireCompoundId, TireState } from '../types';

export const TIRE_COMPOUNDS: Record<TireCompoundId, TireCompound> = {
  SOFT: {
    id: 'SOFT',
    name: 'Soft (C5)',
    shortCode: 'S',
    colorHex: '#ff2d2d',
    peakGrip: 1.13,
    wearRate: 1.52,
    optimalTempRange: [84, 108],
    overheatTemp: 112,
    heatRate: 1.14,
    coolRate: 0.96,
    cliffThreshold: 0.24,
  },
  MEDIUM: {
    id: 'MEDIUM',
    name: 'Medium (C3)',
    shortCode: 'M',
    colorHex: '#ffd60a',
    peakGrip: 1.00,
    wearRate: 0.90,
    optimalTempRange: [88, 115],
    overheatTemp: 119,
    heatRate: 0.95,
    coolRate: 1.02,
    cliffThreshold: 0.20,
  },
  HARD: {
    id: 'HARD',
    name: 'Hard (C1)',
    shortCode: 'H',
    colorHex: '#f0f4f8',
    peakGrip: 0.91,
    wearRate: 0.45,
    optimalTempRange: [92, 124],
    overheatTemp: 128,
    heatRate: 0.74,
    coolRate: 1.10,
    cliffThreshold: 0.15,
  },
};

export interface TireStepInput {
  speedMs: number;
  /** Normalized lateral load utilization in [0, 1.5]. */
  lateralLoadRatio: number;
  /** Normalized longitudinal drive/brake load in [0, 1.5]. */
  longitudinalLoadRatio: number;
  /** Normalized front lockup intensity in [0, 1]. */
  lockupIntensity: number;
  /** Chassis-specific tire wear multiplier from CAR_PRESETS (e.g. 0.88 MCL39 .. 1.05 W11). */
  carWearMultiplier?: number;
  isOffTrack: boolean;
  isOnCurb: boolean;
}

const AMBIENT_TRACK_TEMP_C = 34;
// Increased overall compound lifespan with gradual, predictable multi-lap degradation
const BASE_WEAR_RATE_PER_SEC = 0.00072;
const LOCKUP_FLATSPOT_WEAR_PER_SEC = 0.0115;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/**
 * Gradual, predictable Pirelli-style wear curve:
 * - Smooth 6.5% linear taper from 100% health down to cliffThreshold.
 * - Progressive nonlinear drop below cliffThreshold down to 66% mechanical grip at 0% life.
 */
export function computeWearGripFactor(wear: number, cliffThreshold: number): number {
  const health = clamp(1 - wear, 0, 1);
  if (health >= cliffThreshold) {
    const t = (health - cliffThreshold) / Math.max(1e-4, 1 - cliffThreshold);
    return 0.935 + 0.065 * t;
  }
  const u = health / Math.max(1e-4, cliffThreshold);
  return 0.66 + 0.275 * Math.pow(u, 1.6);
}

/**
 * Evaluates thermal operating window modifier (cold graining vs optimal window vs hot blistering).
 */
export function computeThermalGripState(
  temperature: number,
  spec: TireCompound
): { factor: number; thermalState: ThermalWindowState; isOverheating: boolean } {
  const [minOpt, maxOpt] = spec.optimalTempRange;

  if (temperature < minOpt) {
    const coldDelta = minOpt - temperature;
    const penalty = clamp(coldDelta / 30, 0, 1) * 0.09;
    return {
      factor: 1 - penalty,
      thermalState: 'COLD',
      isOverheating: false,
    };
  }

  if (temperature <= maxOpt) {
    return {
      factor: 1.0,
      thermalState: 'OPTIMAL',
      isOverheating: false,
    };
  }

  const hotDelta = temperature - maxOpt;
  const isOverheating = temperature >= spec.overheatTemp;
  const blisterRatio = clamp(hotDelta / 26, 0, 1);
  const penalty = blisterRatio * blisterRatio * 0.14 + blisterRatio * 0.025;

  return {
    factor: clamp(1 - penalty, 0.82, 1.0),
    thermalState: isOverheating ? 'OVERHEATING' : 'OPTIMAL',
    isOverheating,
  };
}

export function createFreshTireState(compound: TireCompoundId): TireState {
  const spec = TIRE_COMPOUNDS[compound];
  const blanketTemp = Math.round(
    spec.optimalTempRange[0] + (spec.optimalTempRange[1] - spec.optimalTempRange[0]) * 0.35
  );
  const thermal = computeThermalGripState(blanketTemp, spec);
  const wearFactor = computeWearGripFactor(0, spec.cliffThreshold);

  return {
    compound,
    wear: 0,
    healthPct: 100,
    temperature: blanketTemp,
    gripMultiplier: spec.peakGrip * wearFactor * thermal.factor,
    thermalState: thermal.thermalState,
    isOverheating: thermal.isOverheating,
  };
}

export function stepTireModel(tire: TireState, input: TireStepInput, dt: number): void {
  const spec = TIRE_COMPOUNDS[tire.compound];
  const speed = Math.max(0, input.speedMs);
  const movingFactor = clamp(speed / 12, 0, 1);

  // 1. Core/surface temperature evolution (balanced for sustained high-speed cornering)
  const rollingCarcassEqTemp = AMBIENT_TRACK_TEMP_C + 0.56 * Math.min(speed, 94);
  const cornerHeat = Math.pow(clamp(input.lateralLoadRatio, 0, 1.5), 1.35) * 14.2;
  const longHeat = clamp(input.longitudinalLoadRatio, 0, 1.5) * 4.4;
  const lockupHeat = clamp(input.lockupIntensity, 0, 1) * 24.0;
  const curbHeat = input.isOnCurb ? 1.5 * movingFactor : 0;

  const heatInPerSec = (cornerHeat + longHeat + lockupHeat + curbHeat) * spec.heatRate * movingFactor;
  const airflowCoolCoeff = (0.15 + 0.0034 * speed) * spec.coolRate;
  const offTrackDirtCool = input.isOffTrack ? 0.22 * (tire.temperature - (AMBIENT_TRACK_TEMP_C + 20)) : 0;
  const heatOutPerSec = airflowCoolCoeff * (tire.temperature - rollingCarcassEqTemp) + offTrackDirtCool;

  tire.temperature = clamp(tire.temperature + (heatInPerSec - heatOutPerSec) * dt, AMBIENT_TRACK_TEMP_C, 152);

  // 2. Thermal state & overheating multiplier
  const thermal = computeThermalGripState(tire.temperature, spec);
  tire.thermalState = thermal.thermalState;
  tire.isOverheating = thermal.isOverheating;

  // 3. Gradual mechanical wear (improved durability in normal driving, high-speed corners, braking & traction)
  const rollingWork = 0.11 * clamp(speed / 85, 0, 1.1);
  const lateralScrubWork = 0.62 * Math.pow(clamp(input.lateralLoadRatio, 0, 1.45), 1.35) * movingFactor;
  const tractionWork = 0.18 * Math.pow(clamp(input.longitudinalLoadRatio, 0, 1.35), 1.25) * movingFactor;
  const surfaceAbrasion = input.isOffTrack ? 1.70 : input.isOnCurb ? 1.12 : 1.0;
  const overheatWearMult = tire.isOverheating ? 1.22 : 1.0;

  const chassisWearMult = input.carWearMultiplier ?? 1.0;

  const normalWearDelta =
    BASE_WEAR_RATE_PER_SEC *
    spec.wearRate *
    chassisWearMult *
    (rollingWork + lateralScrubWork + tractionWork) *
    surfaceAbrasion *
    overheatWearMult *
    dt;

  const flatSpotWearDelta =
    LOCKUP_FLATSPOT_WEAR_PER_SEC *
    spec.wearRate *
    chassisWearMult *
    clamp(input.lockupIntensity, 0, 1) *
    movingFactor *
    dt;

  tire.wear = clamp(tire.wear + normalWearDelta + flatSpotWearDelta, 0, 1);
  tire.healthPct = Math.max(0, (1 - tire.wear) * 100);

  // 4. Effective combined grip multiplier
  const wearFactor = computeWearGripFactor(tire.wear, spec.cliffThreshold);
  tire.gripMultiplier = spec.peakGrip * wearFactor * thermal.factor;
}
