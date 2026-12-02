import * as THREE from 'three';
import { createDefaultMultiWheelSurfaceContext } from '../track/Collision';
import {
  CarPreset,
  CarState,
  ControlInput,
  MultiWheelSurfaceContext,
  PlayerCarId,
  SurfaceType,
  TireCompoundId,
} from '../types';
import { createFreshTireState, stepTireModel } from './TireModel';

const GRAVITY = 9.81;
const AIR_DENSITY_HALF = 0.6125; // 0.5 * 1.225 kg/m^3 standard sea-level air density
const AERO_DRAG_SCALE = 1.06;
const WHEELBASE_M = 3.6;
export const WHEEL_RADIUS_M = 0.36;
const ASPHALT_ROLLING_RESISTANCE_N = 312;

/**
 * Real-world Formula 1 Chassis, Aero & Powertrain Presets:
 * - W11 (2020): Lightweight 746 kg + peak 4.65 downforceCoeff => benchmark high-speed cornering grip.
 * - MCL39 (2025): Strong 4.35 downforceCoeff + class-leading 0.88 tireWearMultiplier for long stints.
 * - RB19 (2023): Slippery 0.81 dragCoeff + 0.30 DRS drag reduction => 362 km/h straight-line rocket.
 * - SF24 (2024): Low-drag 0.84 Monza aero package reaching 340 / 357 km/h.
 */
export const CAR_PRESETS: Record<PlayerCarId, CarPreset> = {
  W11: {
    mass: 746,
    maxSpeed: 332,
    drsMaxSpeed: 348,
    downforceCoeff: 4.65,
    dragCoeff: 0.92,
    drsReduction: 0.22,
    tireWearMultiplier: 1.05,
  },
  MCL39: {
    mass: 800,
    maxSpeed: 336,
    drsMaxSpeed: 353,
    downforceCoeff: 4.35,
    dragCoeff: 0.86,
    drsReduction: 0.25,
    tireWearMultiplier: 0.88,
  },
  RB19: {
    mass: 798,
    maxSpeed: 343,
    drsMaxSpeed: 362,
    downforceCoeff: 4.20,
    dragCoeff: 0.81,
    drsReduction: 0.30,
    tireWearMultiplier: 0.95,
  },
  SF24: {
    mass: 798,
    maxSpeed: 340,
    drsMaxSpeed: 357,
    downforceCoeff: 4.05,
    dragCoeff: 0.84,
    drsReduction: 0.26,
    tireWearMultiplier: 0.98,
  },
};

// Powertrain (1.6L V6 Turbo Hybrid + 120kW MGU-K Qualifying Deployment)
const BASE_PEAK_WHEEL_POWER_W = 815_000;
const IDLE_RPM = 4_200;
const MAX_RPM = 15_000;
const UPSHIFT_RPM = 14_450;
const DOWNSHIFT_RPM = 10_350;

const GEAR_MAX_SPEED_KMH: readonly number[] = [
  55,  // 0: Reverse / Neutral
  132, // 1st
  168, // 2nd
  202, // 3rd
  236, // 4th
  268, // 5th
  299, // 6th
  331, // 7th
  368, // 8th (tall Monza gearing supporting RB19's 362 km/h DRS top speed)
];

// Authentic F1 Pirelli Slick Friction Coefficient (calibrated for ~1:18.792 Monza Qualifying on 5.793 km circuit)
export const BASE_TIRE_MU = 1.785;
const FRONT_BRAKE_BIAS = 0.56;
const DYNAMIC_FRONT_LOAD_SHARE_BRAKING = 0.61;
const CORNERING_STIFFNESS_N_PER_MS = 27_500;

// Fallback surface table when stepVehiclePhysics is invoked without 4-wheel CollisionResult
const FALLBACK_SURFACE_GRIP: Record<SurfaceType, number> = {
  ASPHALT: 1.0,
  CURB: 0.93,
  ASTROTURF: 0.79,
  GRASS: 0.59,
  GRAVEL: 0.46,
};

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function moveTowards(current: number, target: number, maxDelta: number): number {
  if (Math.abs(target - current) <= maxDelta) {
    return target;
  }
  return current + Math.sign(target - current) * maxDelta;
}

/**
 * Computes aerodynamic downforce strictly proportional to velocity squared (v^2):
 * F_downforce = 0.5 * rho * downforceCoeff * v^2 * drsRearWingRetention
 */
export function computeDownforceNewtons(
  forwardSpeedMs: number,
  drsFlapOpen: number,
  carId: PlayerCarId = 'MCL39'
): number {
  const preset = CAR_PRESETS[carId] ?? CAR_PRESETS.MCL39;
  const vSq = forwardSpeedMs * forwardSpeedMs;
  const drsAeroRetain = 1 - 0.45 * preset.drsReduction * drsFlapOpen;
  return AIR_DENSITY_HALF * preset.downforceCoeff * drsAeroRetain * vSq;
}

/**
 * Computes effective aerodynamic drag coefficient C_d * A scaled by DRS reduction.
 */
export function computeEffectiveDragCoeff(carId: PlayerCarId, drsFlapOpen: number): number {
  const preset = CAR_PRESETS[carId] ?? CAR_PRESETS.MCL39;
  return AERO_DRAG_SCALE * preset.dragCoeff * (1 - preset.drsReduction * drsFlapOpen);
}

export function createInitialCarState(
  spawnPos: THREE.Vector3,
  spawnHeading: number,
  compound: TireCompoundId = 'SOFT',
  initialSpeedKmh = 205,
  carId: PlayerCarId = 'MCL39'
): CarState {
  const initialSpeedMs = initialSpeedKmh / 3.6;
  const fwdX = Math.sin(spawnHeading);
  const fwdZ = Math.cos(spawnHeading);

  let initialGear = 1;
  for (let g = 1; g <= 8; g++) {
    if (initialSpeedKmh <= GEAR_MAX_SPEED_KMH[g] * 0.92) {
      initialGear = g;
      break;
    }
    initialGear = g;
  }

  const downforceN = computeDownforceNewtons(initialSpeedMs, 0, carId);
  const effDrag = computeEffectiveDragCoeff(carId, 0);
  const dragN = effDrag * initialSpeedMs * initialSpeedMs + ASPHALT_ROLLING_RESISTANCE_N;

  return {
    carId,
    position: spawnPos.clone(),
    previousPosition: spawnPos.clone(),
    velocity: new THREE.Vector3(fwdX * initialSpeedMs, 0, fwdZ * initialSpeedMs),
    heading: spawnHeading,
    previousHeading: spawnHeading,
    yawRate: 0,
    forwardSpeed: initialSpeedMs,
    lateralSpeed: 0,
    speedKmh: initialSpeedKmh,
    steerAngle: 0,
    gear: initialGear,
    rpm: computeGearRpm(initialSpeedKmh, initialGear),
    autoGearbox: true,
    throttle: initialSpeedKmh > 10 ? 0.9 : 0,
    brake: 0,
    downforceN,
    dragN,
    drsStatus: 'UNAVAILABLE',
    drsFlapOpen: 0,
    isBrakingLockup: false,
    lockupIntensity: 0,
    lateralG: 0,
    longitudinalG: 0,
    frontWheelSpin: 0,
    rearWheelSpin: 0,
    verticalOffset: 0,
    verticalVelocity: 0,
    tireSlipRatio: 0,
    effectiveLongGrip: 1.0,
    effectiveLatGrip: 1.0,
    pitchAngle: 0,
    rollAngle: 0,
    surface: 'ASPHALT',
    isOnCurb: false,
    isOffTrack: false,
    tire: createFreshTireState(compound),
  };
}

function computeGearRpm(speedKmh: number, gear: number): number {
  const absKmh = Math.abs(speedKmh);
  const gearMax = GEAR_MAX_SPEED_KMH[clamp(gear, 0, 8)];
  const rawRpm = (absKmh / gearMax) * MAX_RPM;
  return clamp(rawRpm, IDLE_RPM, MAX_RPM);
}

function engineTorqueEnvelope(rpm: number): number {
  if (rpm < 7_500) {
    return 0.82 + 0.14 * ((rpm - IDLE_RPM) / (7_500 - IDLE_RPM));
  }
  if (rpm <= 13_400) {
    return 0.96 + 0.04 * Math.sin(((rpm - 7_500) / (13_400 - 7_500)) * Math.PI);
  }
  return 0.96 - 0.08 * ((rpm - 13_400) / (MAX_RPM - 13_400));
}

export interface PhysicsEnvironmentContext {
  surface: SurfaceType;
  isInDrsZone: boolean;
  isOnCurb: boolean;
  isOffTrack: boolean;
  wheelContacts?: MultiWheelSurfaceContext;
}

const DEFAULT_WHEEL_CONTACTS = createDefaultMultiWheelSurfaceContext();

export function stepVehiclePhysics(
  car: CarState,
  input: ControlInput,
  env: PhysicsEnvironmentContext,
  dt: number
): void {
  const preset = CAR_PRESETS[car.carId] ?? CAR_PRESETS.MCL39;
  const carMassKg = preset.mass;
  const staticWeightN = carMassKg * GRAVITY;
  const wc = env.wheelContacts;

  car.previousPosition.copy(car.position);
  car.previousHeading = car.heading;
  car.surface = env.surface;
  car.isOnCurb = env.isOnCurb;
  car.isOffTrack = env.isOffTrack;

  // Smoothly evolve effective 4-wheel surface grip multipliers (tau ~ 0.065s -> zero abrupt grip steps)
  const targetSurfLongGrip = wc ? wc.longGrip : FALLBACK_SURFACE_GRIP[env.surface];
  const targetSurfLatGrip = wc ? wc.latGrip : FALLBACK_SURFACE_GRIP[env.surface];
  const gripSmoothBlend = 1 - Math.exp(-dt / 0.065);
  car.effectiveLongGrip = THREE.MathUtils.lerp(car.effectiveLongGrip, targetSurfLongGrip, gripSmoothBlend);
  car.effectiveLatGrip = THREE.MathUtils.lerp(car.effectiveLatGrip, targetSurfLatGrip, gripSmoothBlend);

  const surfBrakeEff = wc ? wc.brakeEff : FALLBACK_SURFACE_GRIP[env.surface];
  const frontLatRatio = wc
    ? clamp(wc.frontLatGrip / Math.max(0.25, wc.latGrip), 0.72, 1.18)
    : 1.0;

  const targetThrottle = clamp(input.throttle, 0, 1);
  const targetBrake = clamp(input.brake, 0, 1);
  car.throttle = moveTowards(
    car.throttle,
    targetThrottle,
    (targetThrottle > car.throttle ? 9.5 : 14.0) * dt
  );
  car.brake = moveTowards(
    car.brake,
    targetBrake,
    (targetBrake > car.brake ? 11.5 : 18.0) * dt
  );

  // 1. Local Velocity Decomposition onto Car Forward & Right Unit Vectors
  const fwdX = Math.sin(car.heading);
  const fwdZ = Math.cos(car.heading);
  const rightX = -Math.cos(car.heading);
  const rightZ = Math.sin(car.heading);

  let forwardVelocity = car.velocity.x * fwdX + car.velocity.z * fwdZ;
  let lateralVelocity = car.velocity.x * rightX + car.velocity.z * rightZ;
  const speedMs = Math.hypot(forwardVelocity, lateralVelocity);
  const absFwdMs = Math.abs(forwardVelocity);

  // FIA DRS State Machine
  if (!env.isInDrsZone || env.isOffTrack) {
    car.drsStatus = 'UNAVAILABLE';
  } else {
    if (car.brake > 0.05 || forwardVelocity < 22) {
      car.drsStatus = 'AVAILABLE';
    } else if (car.drsStatus === 'UNAVAILABLE') {
      car.drsStatus = 'AVAILABLE';
    }

    if (input.drsToggleRequested) {
      if (car.drsStatus === 'AVAILABLE' && car.brake <= 0.05 && forwardVelocity >= 22) {
        car.drsStatus = 'ACTIVE';
      } else if (car.drsStatus === 'ACTIVE') {
        car.drsStatus = 'AVAILABLE';
      }
    }
  }

  const drsTarget = car.drsStatus === 'ACTIVE' ? 1 : 0;
  car.drsFlapOpen = moveTowards(car.drsFlapOpen, drsTarget, (drsTarget === 0 ? 14.0 : 7.2) * dt);

  // 2. Quadratic (v^2) Aerodynamic Downforce, Aero Drag & 4-Wheel Off-Track Surface Resistance
  car.downforceN = computeDownforceNewtons(forwardVelocity, car.drsFlapOpen, car.carId);
  const totalVerticalLoadN = staticWeightN + car.downforceN;

  const effDragCoeff = computeEffectiveDragCoeff(car.carId, car.drsFlapOpen);
  const signedFwdSq = forwardVelocity * Math.abs(forwardVelocity);
  const aeroDragN = effDragCoeff * signedFwdSq;

  const totalRollingResN = wc ? wc.totalRollingResistanceN : ASPHALT_ROLLING_RESISTANCE_N;
  const totalQuadSurfDrag = wc
    ? wc.totalQuadDragCoeff
    : env.surface === 'GRAVEL'
      ? 9.4
      : env.surface === 'GRASS'
        ? 1.68
        : 0;
  const linearTurfDragCoeff = wc
    ? wc.wheelsOnGravel * 70 + wc.wheelsOnGrass * 28
    : env.surface === 'GRAVEL'
      ? 280
      : env.surface === 'GRASS'
        ? 112
        : 0;

  const rollingDragN =
    Math.abs(forwardVelocity) > 0.12 ? Math.sign(forwardVelocity) * totalRollingResN : 0;
  const surfaceDragN = linearTurfDragCoeff * forwardVelocity + totalQuadSurfDrag * signedFwdSq;
  car.dragN = Math.abs(aeroDragN + rollingDragN + surfaceDragN);

  // Authentic Tire Load Sensitivity (single calibrated low-speed mechanical compliance curve, zero double boost)
  const lowSpeedGripBlend = clamp(1 - absFwdMs / 42, 0, 1);
  const lowSpeedMechanicalCompliance = 1 + 0.12 * lowSpeedGripBlend * lowSpeedGripBlend;
  const highSpeedAeroBalance = 1 + 0.035 * clamp((absFwdMs - 40) / 45, 0, 1);

  const baseTireGripFactor =
    BASE_TIRE_MU *
    lowSpeedMechanicalCompliance *
    highSpeedAeroBalance *
    car.tire.gripMultiplier;

  const totalLongGripN = baseTireGripFactor * car.effectiveLongGrip * totalVerticalLoadN;
  const totalLatGripN = baseTireGripFactor * car.effectiveLatGrip * totalVerticalLoadN;

  // Wide Low-Speed Steering Lock (~33 deg) + Composed High-Speed Aero Stability
  const highSpeedSensitivity = 1 / (1 + Math.pow(absFwdMs / 38, 2.18));
  const maxSteerRad = 0.036 + 0.54 * highSpeedSensitivity;
  const desiredSteerAngle = -clamp(input.steer, -1, 1) * maxSteerRad;

  const rackSpeedFactor = THREE.MathUtils.lerp(0.27, 1.38, highSpeedSensitivity);
  const isReversingSteer = desiredSteerAngle * car.steerAngle < -0.0005;
  const isCentering = Math.abs(desiredSteerAngle) < Math.abs(car.steerAngle);
  const directionChangeBoost = isReversingSteer ? 1.75 : isCentering ? 1.50 : 1.0;
  const maxSteerStep = maxSteerRad * 8.2 * rackSpeedFactor * directionChangeBoost * dt;
  car.steerAngle = moveTowards(car.steerAngle, desiredSteerAngle, maxSteerStep);
  const normalizedSteerRatio = clamp(Math.abs(car.steerAngle) / Math.max(0.03, maxSteerRad), 0, 1);

  // 8-Speed Seamless Gearbox
  const currentKmh = forwardVelocity * 3.6;
  if (car.autoGearbox) {
    if (forwardVelocity < -0.5) {
      car.gear = 0;
    } else {
      if (car.gear === 0) car.gear = 1;
      const checkRpm = computeGearRpm(currentKmh, car.gear);
      if (checkRpm >= UPSHIFT_RPM && car.gear < 8 && car.brake < 0.2) {
        car.gear++;
      } else if (checkRpm <= DOWNSHIFT_RPM && car.gear > 1) {
        car.gear--;
      }
    }
  } else {
    if (input.shiftUpRequested && car.gear < 8) {
      car.gear++;
    }
    if (input.shiftDownRequested && car.gear > 1) {
      car.gear--;
    }
    if (car.gear === 0 && forwardVelocity >= 0) {
      car.gear = 1;
    }
  }

  // 3. Longitudinal Traction, Off-Track Wheelspin Slip, Terminal Speed & 56% Front Lockup Model
  let tireLongitudinalForceN = 0;
  let isAccelerating = false;
  let lockupIntensity = 0;
  let longLoadRatio = 0;
  let targetSlipRatio = 0;

  const rearSlipSens = wc ? wc.rearSlipSensitivity : DEFAULT_WHEEL_CONTACTS.rearSlipSensitivity;

  if (forwardVelocity <= 0.6 && car.brake > 0.2 && car.throttle < 0.1) {
    car.gear = 0;
    tireLongitudinalForceN = -car.brake * 6_500 * car.effectiveLongGrip;
  } else {
    if (car.throttle > 0.01 && forwardVelocity >= -1.0) {
      isAccelerating = true;
      const gearTopMs = GEAR_MAX_SPEED_KMH[clamp(car.gear, 1, 8)] / 3.6;
      const revLimiterCut =
        forwardVelocity > gearTopMs ? clamp(1 - (forwardVelocity - gearTopMs) * 1.8, 0, 1) : 1.0;

      const targetTopSpeedKmh = THREE.MathUtils.lerp(
        preset.maxSpeed,
        preset.drsMaxSpeed,
        car.drsFlapOpen
      );
      const targetTopSpeedMs = targetTopSpeedKmh / 3.6;
      const eqDragForceAtTopN =
        effDragCoeff * targetTopSpeedMs * targetTopSpeedMs + ASPHALT_ROLLING_RESISTANCE_N;
      const topRpmTorque = engineTorqueEnvelope(computeGearRpm(targetTopSpeedKmh, 8));
      const calibratedTopPowerW =
        (eqDragForceAtTopN * targetTopSpeedMs) / Math.max(0.85, topRpmTorque);

      const topEndBlend = clamp((currentKmh - 280) / Math.max(15, targetTopSpeedKmh - 280), 0, 1);
      const drsMidSurge =
        1 + 0.22 * preset.drsReduction * car.drsFlapOpen * (1 - topEndBlend * 0.85);
      const peakPowerW =
        THREE.MathUtils.lerp(BASE_PEAK_WHEEL_POWER_W, calibratedTopPowerW, topEndBlend) *
        drsMidSurge;

      const overTopSpeedMs = Math.max(0, forwardVelocity - targetTopSpeedMs);
      const ersCeilingTaper = clamp(1 - overTopSpeedMs * 0.45, 0.15, 1.0);

      const baseRpm = computeGearRpm(currentKmh, car.gear);
      const availablePowerW =
        peakPowerW * engineTorqueEnvelope(baseRpm) * revLimiterCut * ersCeilingTaper;
      const rawDriveForceN = (car.throttle * availablePowerW) / Math.max(absFwdMs, 11.5);

      const rearTractionCapN = totalLongGripN * 0.68;
      if (rawDriveForceN > rearTractionCapN) {
        const excessRatio = (rawDriveForceN - rearTractionCapN) / Math.max(1_200, rearTractionCapN);
        targetSlipRatio = clamp(
          0.05 + excessRatio * (0.24 + 0.68 * rearSlipSens),
          0,
          0.95
        );
      } else {
        targetSlipRatio = 0.04 * (rawDriveForceN / Math.max(1, rearTractionCapN));
      }

      // Excess wheelspin on grass/gravel reduces kinetic forward drive efficiency realistically
      const spinTractionLoss = 1 - 0.22 * targetSlipRatio * rearSlipSens;
      const driveForceN = Math.min(rawDriveForceN, rearTractionCapN) * spinTractionLoss;
      tireLongitudinalForceN += driveForceN;
      longLoadRatio = Math.max(longLoadRatio, rawDriveForceN / Math.max(1, rearTractionCapN));
    }

    if (car.brake > 0.01 && forwardVelocity > 0.2) {
      isAccelerating = false;
      const lowSpeedStopTaper = clamp(forwardVelocity / 8, 0.45, 1.0);
      const effectiveBrakeLoadN = staticWeightN + car.downforceN * 0.92;
      const maxBrakeSystemDemandN = 1.62 * effectiveBrakeLoadN * lowSpeedStopTaper;
      const requestedBrakeForceN = car.brake * maxBrakeSystemDemandN;

      const heavySteerExcess = clamp((normalizedSteerRatio - 0.45) / 0.55, 0, 1);
      const lowMedSpeedLockupFactor = clamp(1.38 - forwardVelocity / 52, 0.25, 1.0);
      const insideFrontUnloadPenalty =
        1 - 0.50 * heavySteerExcess * heavySteerExcess * lowMedSpeedLockupFactor;

      const frontBrakeDemandN = FRONT_BRAKE_BIAS * requestedBrakeForceN;
      const baseBrakeGripN =
        BASE_TIRE_MU * car.tire.gripMultiplier * surfBrakeEff * effectiveBrakeLoadN;
      const frontAvailableGripN =
        DYNAMIC_FRONT_LOAD_SHARE_BRAKING * baseBrakeGripN * insideFrontUnloadPenalty;

      if (frontBrakeDemandN > frontAvailableGripN && forwardVelocity > 10.5) {
        const overload =
          (frontBrakeDemandN - frontAvailableGripN) / Math.max(1, frontAvailableGripN);
        lockupIntensity = clamp(overload * 2.1, 0.14, 0.86);

        const lockedFrontForceN = frontAvailableGripN * (1 - 0.22 * lockupIntensity);
        const rearBrakeForceN = Math.min(
          (1 - FRONT_BRAKE_BIAS) * requestedBrakeForceN,
          (1 - DYNAMIC_FRONT_LOAD_SHARE_BRAKING) * baseBrakeGripN * 0.95
        );
        const achievedBrakeForceN = Math.min(
          totalLongGripN * surfBrakeEff * 0.98,
          lockedFrontForceN + rearBrakeForceN
        );
        tireLongitudinalForceN -= achievedBrakeForceN;
        longLoadRatio = 1.18;
        targetSlipRatio = Math.max(targetSlipRatio, 0.48 * lockupIntensity);
      } else {
        const maxAvailableBrakeN = baseBrakeGripN * 0.98;
        const clampedBrakeN = Math.min(requestedBrakeForceN, maxAvailableBrakeN);
        tireLongitudinalForceN -= clampedBrakeN;
        longLoadRatio = Math.max(longLoadRatio, clampedBrakeN / Math.max(1, maxAvailableBrakeN));
        targetSlipRatio = Math.max(targetSlipRatio, 0.06 * longLoadRatio);
      }
    }
  }

  car.lockupIntensity = moveTowards(
    car.lockupIntensity,
    lockupIntensity,
    (lockupIntensity > car.lockupIntensity ? 8.5 : 18.0) * dt
  );
  car.isBrakingLockup = car.lockupIntensity > 0.12;

  const netLongForceN = tireLongitudinalForceN - (aeroDragN + rollingDragN + surfaceDragN);
  const prevFwd = forwardVelocity;
  const longAccelMs2 = netLongForceN / carMassKg;
  forwardVelocity += longAccelMs2 * dt;
  if (prevFwd > 0 && forwardVelocity < 0 && car.throttle < 0.05) {
    forwardVelocity = 0;
  }
  forwardVelocity = clamp(forwardVelocity, -18, 106);

  // 4. Friction Circle + 4-Wheel Axle Balance + Split-Surface Yaw Dynamics
  const circleCoupling = isAccelerating
    ? THREE.MathUtils.lerp(0.55, 0.84, clamp(absFwdMs / 44, 0, 1))
    : 0.96;
  const effectiveLongInCircleN = Math.min(
    Math.abs(tireLongitudinalForceN) * circleCoupling,
    totalLatGripN * 0.93
  );
  const maxLateralGripN = Math.sqrt(
    Math.max(0, totalLatGripN * totalLatGripN - effectiveLongInCircleN * effectiveLongInCircleN)
  );

  // Wheelspin on grass/gravel & front lockup understeer both modulate effective turning authority
  const wheelspinLatPenalty = 1 - 0.18 * car.tireSlipRatio * rearSlipSens;
  const frontTurningAuthority =
    (1 - 0.56 * car.lockupIntensity) * frontLatRatio * wheelspinLatPenalty;
  const maxCorneringAccelMs2 = (maxLateralGripN / carMassKg) * frontTurningAuthority;

  const effectiveWheelbase = THREE.MathUtils.lerp(
    2.82,
    WHEELBASE_M,
    clamp(absFwdMs / 36, 0, 1)
  );

  const steerDirectionSign = forwardVelocity >= -0.1 ? 1 : -1;
  const kinematicYawRate =
    absFwdMs > 0.25
      ? (absFwdMs / effectiveWheelbase) * Math.tan(car.steerAngle) * steerDirectionSign
      : 0;

  const requestedLatAccelMs2 = forwardVelocity * kinematicYawRate;
  const achievedLatAccelMs2 = clamp(
    requestedLatAccelMs2,
    -maxCorneringAccelMs2,
    maxCorneringAccelMs2
  );
  const lateralLoadRatio = Math.abs(requestedLatAccelMs2) / Math.max(2.5, maxCorneringAccelMs2);

  // Combine longitudinal & lateral slip into smooth tireSlipRatio telemetry
  const cornerSlip = 0.22 * clamp(lateralLoadRatio - 0.82, 0, 1.4);
  car.tireSlipRatio = THREE.MathUtils.lerp(
    car.tireSlipRatio,
    clamp(Math.max(targetSlipRatio, cornerSlip), 0, 1),
    clamp(14.0 * dt, 0, 1)
  );

  //RPM flares realistically during rear wheelspin on grass/gravel
  const wheelspinRpmFlare = isAccelerating ? car.tireSlipRatio * rearSlipSens * 1_850 : 0;
  car.rpm = clamp(computeGearRpm(forwardVelocity * 3.6, car.gear) + wheelspinRpmFlare, IDLE_RPM, MAX_RPM);

  // Split-surface yaw torque (left vs right tires on different grip/drag surfaces) + mild turf wander
  let splitSurfaceYawBias = 0;
  if (wc && absFwdMs > 2.5) {
    const speedFactor = clamp(absFwdMs / 32, 0.15, 1.15);
    // Higher drag on left side (rightMinusLeftDragPull < 0) pulls car left (+yawRate)
    const dragPullYaw = -wc.rightMinusLeftDragPull * 0.085 * speedFactor;
    const rightMinusLeftGrip = wc.rightGrip - wc.leftGrip;
    // Braking with more grip on right side pulls nose right (-yawRate); accelerating pushes nose left (+yawRate)
    const brakeSplitYaw =
      car.brake > 0.05 ? -rightMinusLeftGrip * car.brake * 0.14 * speedFactor : 0;
    const accelSplitYaw =
      isAccelerating ? rightMinusLeftGrip * car.throttle * 0.11 * clamp(1.3 - absFwdMs / 45, 0.3, 1.0) : 0;

    // Subtle deterministic loose-surface wander on grass/gravel (no random frame jitter)
    const spatialPhase = car.position.x * 0.21 + car.position.z * 0.27;
    const turfWander =
      wc.steeringInstability *
      0.065 *
      clamp(absFwdMs / 35, 0, 1) *
      Math.sin(spatialPhase);

    splitSurfaceYawBias = clamp(
      dragPullYaw + brakeSplitYaw + accelSplitYaw + turfWander,
      -0.18,
      0.18
    );
  }

  const baseTargetYawRate =
    absFwdMs > 2.0
      ? achievedLatAccelMs2 / forwardVelocity
      : kinematicYawRate * frontTurningAuthority;
  const targetYawRate = baseTargetYawRate + splitSurfaceYawBias;

  const yawResponseRate = THREE.MathUtils.lerp(31.0, 22.0, clamp(absFwdMs / 48, 0, 1));
  car.yawRate = THREE.MathUtils.lerp(car.yawRate, targetYawRate, clamp(yawResponseRate * dt, 0, 1));
  const prevHeadingStep = car.heading;
  car.heading += car.yawRate * dt;

  // Aerodynamic & surface-scaled lateral damping (smooth controllable slip on grass/gravel, planted on tarmac)
  const rearStabilityGripFloorN = 0.58 * totalLatGripN;
  const lateralDampingCapN = Math.max(maxLateralGripN, rearStabilityGripFloorN);
  const aeroLateralStabilityMult = 1 + 0.34 * clamp(car.downforceN / 16_000, 0, 1.35);
  const lowSpeedStiffnessMult = 1 + 0.24 * lowSpeedGripBlend;
  const stiffnessSurfaceScale = clamp(
    Math.pow(car.effectiveLatGrip, 1.25) * (1 - 0.28 * car.tireSlipRatio * rearSlipSens),
    0.26,
    1.0
  );

  const desiredLateralRestoreForceN =
    -lateralVelocity *
    CORNERING_STIFFNESS_N_PER_MS *
    lowSpeedStiffnessMult *
    aeroLateralStabilityMult *
    stiffnessSurfaceScale;
  const actualLateralRestoreForceN = clamp(
    desiredLateralRestoreForceN,
    -lateralDampingCapN,
    lateralDampingCapN
  );

  const latRestoreDeltaV = (actualLateralRestoreForceN / carMassKg) * dt;
  if (Math.abs(latRestoreDeltaV) >= Math.abs(lateralVelocity)) {
    lateralVelocity = 0;
  } else {
    lateralVelocity += latRestoreDeltaV;
  }

  // Inject mild lateral drift excitation when cornering or spinning wheels on low-grip grass/gravel
  if (car.effectiveLatGrip < 0.88 && absFwdMs > 4) {
    const looseSlipInject =
      -achievedLatAccelMs2 * (1 - car.effectiveLatGrip) * 0.24 * dt +
      splitSurfaceYawBias * absFwdMs * 0.14 * dt;
    lateralVelocity += looseSlipInject;
  }

  const deltaHeading = car.heading - prevHeadingStep;
  if (Math.abs(deltaHeading) > 0 && lateralLoadRatio <= 1.04 && car.effectiveLatGrip > 0.90) {
    lateralVelocity *= Math.exp(-18.0 * dt);
  }
  lateralVelocity = clamp(lateralVelocity, -6.5, 6.5);

  const newFwdX = Math.sin(car.heading);
  const newFwdZ = Math.cos(car.heading);
  const newRightX = -Math.cos(car.heading);
  const newRightZ = Math.sin(car.heading);

  car.forwardSpeed = forwardVelocity;
  car.lateralSpeed = lateralVelocity;
  car.velocity.set(
    newFwdX * forwardVelocity + newRightX * lateralVelocity,
    0,
    newFwdZ * forwardVelocity + newRightZ * lateralVelocity
  );
  car.position.addScaledVector(car.velocity, dt);
  car.speedKmh = Math.max(0, Math.hypot(forwardVelocity, lateralVelocity) * 3.6);

  car.longitudinalG = longAccelMs2 / GRAVITY;
  car.lateralG = achievedLatAccelMs2 / GRAVITY;

  // 5. Critically-Damped Vertical Suspension Model (3D Kerb Profiles & Gravel Sink)
  const targetHeaveM = wc ? wc.targetHeaveM : 0;
  const suspOmega = 28.0; // ~4.45 Hz stiff F1 heave spring
  const suspZeta = 0.85;  // High bump/rebound damping -> zero pogo bounce or airborne launch
  const vertAccelMs2 =
    suspOmega * suspOmega * (targetHeaveM - car.verticalOffset) -
    2 * suspZeta * suspOmega * car.verticalVelocity;

  car.verticalVelocity = clamp(car.verticalVelocity + vertAccelMs2 * dt, -0.60, 0.60);
  car.verticalOffset = clamp(car.verticalOffset + car.verticalVelocity * dt, -0.030, 0.064);

  const aeroSpringStiffening = 1 / (1 + car.downforceN / 20_000);
  const loadPitch = clamp(-car.longitudinalG * 0.0031 * aeroSpringStiffening, -0.012, 0.016);
  const loadRoll = clamp(car.lateralG * 0.0033 * aeroSpringStiffening, -0.016, 0.016);
  const roadPitch = wc ? wc.roadPitchRad : 0;
  const roadRoll = wc ? wc.roadRollRad : 0;

  car.pitchAngle = THREE.MathUtils.lerp(
    car.pitchAngle,
    clamp(loadPitch + roadPitch, -0.036, 0.036),
    clamp(20 * dt, 0, 1)
  );
  car.rollAngle = THREE.MathUtils.lerp(
    car.rollAngle,
    clamp(loadRoll + roadRoll, -0.052, 0.052),
    clamp(22 * dt, 0, 1)
  );

  const frontSpinMult = 1 - 0.92 * car.lockupIntensity;
  const rearSpinMult = isAccelerating ? 1 + 0.85 * car.tireSlipRatio * rearSlipSens : 1.0;
  car.frontWheelSpin =
    (car.frontWheelSpin + ((forwardVelocity * frontSpinMult) / WHEEL_RADIUS_M) * dt) % (Math.PI * 200);
  car.rearWheelSpin =
    (car.rearWheelSpin + ((forwardVelocity * rearSpinMult) / WHEEL_RADIUS_M) * dt) % (Math.PI * 200);

  stepTireModel(
    car.tire,
    {
      speedMs,
      lateralLoadRatio,
      longitudinalLoadRatio: longLoadRatio,
      lockupIntensity: car.lockupIntensity,
      carWearMultiplier: preset.tireWearMultiplier,
      isOffTrack: env.isOffTrack,
      isOnCurb: env.isOnCurb,
    },
    dt
  );
}
