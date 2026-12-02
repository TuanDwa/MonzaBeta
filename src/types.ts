import * as THREE from 'three';

export type TireCompoundId = 'SOFT' | 'MEDIUM' | 'HARD';

export type ThermalWindowState = 'COLD' | 'OPTIMAL' | 'OVERHEATING';

export type SurfaceType = 'ASPHALT' | 'CURB' | 'ASTROTURF' | 'GRAVEL' | 'GRASS';

export type DRSStatus = 'UNAVAILABLE' | 'AVAILABLE' | 'ACTIVE';

export type CameraMode = 'CHASE' | 'TCAM' | 'COCKPIT';

export type ControlMode = 'KEYBOARD' | 'MOBILE' | 'GAMEPAD';

export type GameMode = 'SOLO_RACE' | 'AI_RACE';

export type AIDifficulty = 'EASY' | 'NORMAL' | 'HARD' | 'EXPERT';

export type AIDrivingStyle = 'AGGRESSIVE' | 'BALANCED' | 'DEFENSIVE';

export type PlayerCarId = 'W11' | 'MCL39' | 'RB19' | 'SF24';

export interface CarPreset {
  mass: number;
  maxSpeed: number;
  drsMaxSpeed: number;
  downforceCoeff: number;
  dragCoeff: number;
  drsReduction: number;
  tireWearMultiplier: number;
}

export interface PlayerCarSpec {
  id: PlayerCarId;
  name: string;
  teamName: string;
  year: number;
  primaryHex: string;
  accentHex: string;
  glbUrl: string;
  usesExternalGlb: boolean;
}

export interface TireCompound {
  id: TireCompoundId;
  name: string;
  shortCode: 'S' | 'M' | 'H';
  colorHex: string;
  peakGrip: number;
  wearRate: number;
  optimalTempRange: readonly [number, number];
  overheatTemp: number;
  heatRate: number;
  coolRate: number;
  cliffThreshold: number;
}

export interface TireState {
  compound: TireCompoundId;
  wear: number;
  healthPct: number;
  temperature: number;
  gripMultiplier: number;
  thermalState: ThermalWindowState;
  isOverheating: boolean;
}

export interface ControlInput {
  throttle: number;
  brake: number;
  steer: number;
  drsToggleRequested: boolean;
  shiftUpRequested: boolean;
  shiftDownRequested: boolean;
}

export interface CarState {
  carId: PlayerCarId;
  position: THREE.Vector3;
  previousPosition: THREE.Vector3;
  velocity: THREE.Vector3;
  heading: number;
  previousHeading: number;
  yawRate: number;
  forwardSpeed: number;
  lateralSpeed: number;
  speedKmh: number;
  steerAngle: number;
  gear: number;
  rpm: number;
  autoGearbox: boolean;
  throttle: number;
  brake: number;
  downforceN: number;
  dragN: number;
  drsStatus: DRSStatus;
  drsFlapOpen: number;
  isBrakingLockup: boolean;
  lockupIntensity: number;
  lateralG: number;
  longitudinalG: number;
  frontWheelSpin: number;
  rearWheelSpin: number;
  verticalOffset: number;
  verticalVelocity: number;
  tireSlipRatio: number;
  effectiveLongGrip: number;
  effectiveLatGrip: number;
  pitchAngle: number;
  rollAngle: number;
  surface: SurfaceType;
  isOnCurb: boolean;
  isOffTrack: boolean;
  tire: TireState;
}

export interface GhostFrame {
  t: number;
  s: number;
  x: number;
  z: number;
  heading: number;
  steer: number;
  drs: number;
  pitch: number;
  roll: number;
  spin: number;
}

export interface GhostLapRecord {
  lapTimeMs: number;
  compound: TireCompoundId;
  sectorsMs: [number, number, number];
  frames: GhostFrame[];
}

export interface BrakingBoardInfo {
  distanceMeters: 150 | 100 | 50;
  side: -1 | 1;
}

export interface TurnMarker {
  numberLabel: string;
  name: string;
  position: THREE.Vector3;
}

export type KerbProfileType = 'CHICANE_RAISED' | 'MEDIUM_SAUSAGE' | 'HIGH_SPEED_BEVEL';

export interface KerbSpec {
  profile: KerbProfileType;
  width: number;
  /** Peak height in meters measured strictly relative to adjacent y=0 asphalt surface. */
  peakHeight: number;
  /** Longitudinal FIA rumble serration amplitude in meters. */
  serrationAmp: number;
  /** Distance between rumble ridges in meters. */
  serrationPitch: number;
  /** [0..1] smooth longitudinal entry/exit ramp envelope so kerbs never start/end with a sharp step. */
  longitudinalRamp: number;
}

export interface TrackNode {
  index: number;
  s: number;
  t: number;
  position: THREE.Vector3;
  tangent: THREE.Vector3;
  normal: THREE.Vector3;
  curvature: number;
  trackWidth: number;
  runoffWidth: number;
  sector: 0 | 1 | 2;
  isDrsDetection: boolean;
  isDrsZone: boolean;
  isSpeedTrap: boolean;
  hasLeftCurb: boolean;
  hasRightCurb: boolean;
  leftKerb: KerbSpec | null;
  rightKerb: KerbSpec | null;
  hasLeftGravel: boolean;
  hasRightGravel: boolean;
  brakingBoard?: BrakingBoardInfo;
}

export interface TrackData {
  circuitId: string;
  circuitName: string;
  nodes: TrackNode[];
  turns: TurnMarker[];
  speedTrapNodeIndex: number;
  drsDetectionIndices: readonly [number, number];
  totalLength: number;
  sectorBoundariesS: readonly [number, number, number];
  poleSectorTargetsMs: readonly [number, number, number];
  meshGroup: THREE.Group;
}

export type WheelId = 'FL' | 'FR' | 'RL' | 'RR';

export interface WheelSurfaceContact {
  wheelId: WheelId;
  surface: SurfaceType;
  lateralOffset: number;
  groundHeightM: number;
  kerbHeightM: number;
  longGrip: number;
  latGrip: number;
  brakeEff: number;
  rollingResistanceN: number;
  quadDragCoeff: number;
  slipSensitivity: number;
  steeringInstability: number;
  isOffAsphalt: boolean;
}

export interface MultiWheelSurfaceContext {
  wheels: Record<WheelId, WheelSurfaceContact>;
  /** Load-blended 4-wheel longitudinal traction multiplier. */
  longGrip: number;
  /** Load-blended 4-wheel lateral cornering grip multiplier. */
  latGrip: number;
  /** Front-biased 4-wheel braking effectiveness multiplier. */
  brakeEff: number;
  /** Front axle lateral grip multiplier (controls turn-in authority & front understeer). */
  frontLatGrip: number;
  /** Rear axle lateral grip multiplier (controls rear cornering stability). */
  rearLatGrip: number;
  /** Rear axle longitudinal traction multiplier (controls RWD wheelspin & drive). */
  rearLongGrip: number;
  /** Left side (FL+RL) average longitudinal/brake grip. */
  leftGrip: number;
  /** Right side (FR+RR) average longitudinal/brake grip. */
  rightGrip: number;
  /** Summed rolling resistance across all 4 tires in Newtons. */
  totalRollingResistanceN: number;
  /** Summed quadratic surface/plowing drag coefficient across all 4 tires (N per (m/s)^2). */
  totalQuadDragCoeff: number;
  /** Right minus left off-track drag asymmetry (-1..+1) inducing natural yaw pull toward grass/gravel side. */
  rightMinusLeftDragPull: number;
  /** Driven rear-axle slip sensitivity [0..1] governing wheelspin on grass/gravel. */
  rearSlipSensitivity: number;
  /** Front-axle off-track surface irregularity [0..1] inducing mild steering wander. */
  steeringInstability: number;
  /** Target chassis vertical heave from 4-wheel kerb elevation & gravel sink (meters). */
  targetHeaveM: number;
  /** Road-induced pitch angle (rad) from front vs rear wheel ground heights. */
  roadPitchRad: number;
  /** Road-induced roll angle (rad) from left vs right wheel ground heights. */
  roadRollRad: number;
  /** Maximum kerb elevation currently under any of the 4 tires (meters). */
  maxKerbHeightM: number;
  /** Count of wheels currently on grass (0..4). */
  wheelsOnGrass: number;
  /** Count of wheels currently in gravel (0..4). */
  wheelsOnGravel: number;
  /** Count of wheels currently riding a kerb (0..4). */
  wheelsOnCurb: number;
}

export interface CollisionResult {
  closestNodeIndex: number;
  trackS: number;
  lateralOffset: number;
  sector: 0 | 1 | 2;
  surface: SurfaceType;
  isInDrsZone: boolean;
  isSpeedTrapZone: boolean;
  isOnCurb: boolean;
  isOffTrack: boolean;
  isCornerCut: boolean;
  wheelContacts: MultiWheelSurfaceContext;
}

export type SectorColor = 'PURPLE' | 'GREEN' | 'YELLOW' | 'NONE';

export interface SectorData {
  sectorIndex: 0 | 1 | 2;
  currentTimeMs: number;
  lastTimeMs: number | null;
  personalBestMs: number | null;
  sessionBestMs: number;
  color: SectorColor;
}

export interface LiveLeaderboardEntry {
  code: string;
  name: string;
  teamColor: string;
  position: number;
  isPlayer: boolean;
  currentLap: number;
  gapToLeaderSec: number;
  tireShort: 'S' | 'M' | 'H';
  finished: boolean;
}

export interface MapOpponentDot {
  x: number;
  z: number;
  colorHex: string;
}

export interface LapTimingState {
  mode: GameMode;
  totalRaceLaps: number;
  playerPosition: number;
  totalCars: number;
  raceStartCountdownText: string;
  currentLap: number;
  currentSector: 0 | 1 | 2;
  currentLapTimeMs: number;
  lastLapTimeMs: number | null;
  lastLapValid: boolean;
  bestLapTimeMs: number | null;
  poleLapTargetMs: number;
  liveDeltaMs: number | null;
  lapInvalidated: boolean;
  trackLimitWarnings: number;
  maxTrackLimitWarnings: number;
  stewardBannerText: string;
  stewardBannerSeverity: 'WARNING' | 'INVALID';
  offTrackWarningTimer: number;
  lastSpeedTrapKmh: number | null;
  bestSpeedTrapKmh: number | null;
  ghostEnabled: boolean;
  hasGhostRecord: boolean;
  activeGhostPos: { x: number; z: number } | null;
  opponentMapDots: MapOpponentDot[];
  leaderboard: LiveLeaderboardEntry[];
  sectors: [SectorData, SectorData, SectorData];
}

// ============================================================================
// Persistent Storage, Settings, Race History & Personal Records Types
// ============================================================================

export interface GameSettings {
  controlMode: ControlMode;
  selectedCar: PlayerCarId;
  tireCompound: TireCompoundId;
  raceLaps: number;
  aiCount: number;
  aiDifficulty: AIDifficulty;
  autoGearbox: boolean;
  soundMuted: boolean;
  ghostEnabled: boolean;
  racingLineEnabled: boolean;
}

export interface RaceStandingEntry {
  position: number;
  driverCode: string;
  driverName: string;
  teamName: string;
  teamColor: string;
  isPlayer: boolean;
  tireCompound: TireCompoundId;
  drivingStyle?: AIDrivingStyle;
  lapsCompleted: number;
  totalTimeMs: number;
  bestLapMs: number | null;
}

export interface RaceHistoryEntry {
  id: string;
  dateIso: string;
  mode: GameMode;
  circuitId: string;
  trackName: string;
  carId: PlayerCarId;
  carName: string;
  tireCompound: TireCompoundId;
  difficulty: AIDifficulty;
  aiCount: number;
  gridSize: number;
  totalLaps: number;
  finishingPosition: number;
  lapTimesMs: number[];
  bestLapMs: number | null;
  totalRaceTimeMs: number;
  distanceDrivenMeters: number;
  topSpeedKmh: number | null;
  standings: RaceStandingEntry[];
}

export interface CircuitPersonalRecord {
  circuitId: string;
  trackName: string;
  fastestLapMs: number | null;
  fastestLapCar: string | null;
  fastestLapCompound: TireCompoundId | null;
  fastestLapDateIso: string | null;
  bestFinishPosition: number | null;
  bestAiFinishPosition: number | null;
  topSpeedKmh: number | null;
  racesCompleted: number;
  distanceDrivenMeters: number;
}

export interface CareerPersonalRecords {
  fastestLapMs: number | null;
  fastestLapTrack: string | null;
  fastestLapCar: string | null;
  fastestLapCompound: TireCompoundId | null;
  bestRaceResult: number | null;
  bestAiRaceResult: number | null;
  totalRacesCompleted: number;
  totalDistanceMeters: number;
  averageFinishingPosition: number | null;
  circuits: Record<string, CircuitPersonalRecord>;
}
