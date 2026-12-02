import * as THREE from 'three';
import { AI_DRIVER_ROSTER, AIRacer, TrafficCarSnapshot } from './ai/AIRacer';
import { EngineAudio } from './audio/EngineAudio';
import { F1CarMesh } from './entities/F1CarMesh';
import { GhostSystem } from './entities/GhostSystem';
import { InputManager } from './input/InputManager';
import { TIRE_COMPOUNDS } from './physics/TireModel';
import { CollidableRacer, resolveAllCarCollisions } from './physics/CarCollision';
import {
  PhysicsEnvironmentContext,
  createInitialCarState,
  stepVehiclePhysics,
} from './physics/VehiclePhysics';
import { PLAYER_CAR_SPECS, RaceStorage } from './storage/RaceStorage';
import { TrackCollisionSystem } from './track/Collision';
import { DynamicRacingLine } from './track/RacingLine';
import { buildGrandPrixTrack } from './track/TrackBuilder';
import {
  CameraMode,
  CarState,
  CollisionResult,
  GameMode,
  GameSettings,
  LapTimingState,
  LiveLeaderboardEntry,
  MapOpponentDot,
  RaceHistoryEntry,
  RaceStandingEntry,
  SectorData,
  TireCompoundId,
} from './types';
import { MenuSystem } from './ui/MenuSystem';
import { TelemetryHUD } from './ui/TelemetryHUD';

const FIXED_PHYSICS_DT = 1 / 120;
const MAX_FRAME_DT = 0.1;
const FLYING_START_OFFSET_M = -185;
const FLYING_START_SPEED_KMH = 268;
const GANTRY_LIGHTS_OUT_SEC = 3.1;

function lerpAngle(a: number, b: number, t: number): number {
  let diff = (b - a) % (Math.PI * 2);
  if (diff > Math.PI) diff -= Math.PI * 2;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return a + diff * t;
}

function wrapS(s: number, totalLength: number): number {
  return ((s % totalLength) + totalLength) % totalLength;
}

class F1RacingGameApp {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly sunLight: THREE.DirectionalLight;

  private readonly track = buildGrandPrixTrack();
  private readonly racingLine: DynamicRacingLine;
  private readonly collider: TrackCollisionSystem;
  private readonly carMesh = new F1CarMesh();
  private readonly ghost = new GhostSystem('monza');
  private readonly audio = new EngineAudio();
  private readonly hud: TelemetryHUD;
  private readonly menu: MenuSystem;

  private settings: GameSettings;
  private activeMode: GameMode = 'SOLO_RACE';
  private aiRacers: AIRacer[] = [];

  private car!: CarState;
  private timing!: LapTimingState;
  private prevTrackS = 0;
  private playerLateralOffset = 0;
  private lastPhysicsEnv: PhysicsEnvironmentContext = {
    surface: 'ASPHALT',
    isInDrsZone: false,
    isOnCurb: false,
    isOffTrack: false,
  };

  // Race & Odometer Tracking
  private raceCompleted = false;
  private gantryTimerSec = 0;
  private lightsOutActive = true;
  private playerTotalRaceTimeMs = 0;
  private playerLapTimesMs: number[] = [];
  private sessionDistanceMeters = 0;
  private collisionSoundCooldownSec = 0;

  // FIA Track Limits Steward
  private currentOffTrackDuration = 0;
  private excursionCountedThisVisit = false;
  private offTrackStrikeCooldown = 0;

  // Camera
  private cameraMode: CameraMode = 'CHASE';
  private menuOrbitAngle = 0.55;
  private readonly cameraCurrentPos = new THREE.Vector3();
  private readonly cameraCurrentLookAt = new THREE.Vector3();
  private readonly interpPosition = new THREE.Vector3();

  // Unified 3-Mode Input Manager (PC Keyboard / Mobile Touch Joystick / Gamepad API)
  private readonly input: InputManager;

  private accumulator = 0;
  private lastRafTime = performance.now();

  constructor() {
    this.settings = RaceStorage.loadSettings();

    const canvas = document.getElementById('game-canvas') as HTMLCanvasElement;
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#6ea8dc');
    this.scene.fog = new THREE.FogExp2('#84b7e2', 0.00028);

    this.camera = new THREE.PerspectiveCamera(
      60,
      window.innerWidth / window.innerHeight,
      0.15,
      3800
    );

    const hemiLight = new THREE.HemisphereLight('#dceeff', '#263a29', 0.88);
    this.scene.add(hemiLight);

    this.sunLight = new THREE.DirectionalLight('#fff6e5', 1.85);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(2048, 2048);
    this.sunLight.shadow.camera.near = 5;
    this.sunLight.shadow.camera.far = 220;
    const shadowSpan = 48;
    this.sunLight.shadow.camera.left = -shadowSpan;
    this.sunLight.shadow.camera.right = shadowSpan;
    this.sunLight.shadow.camera.top = shadowSpan;
    this.sunLight.shadow.camera.bottom = -shadowSpan;
    this.sunLight.shadow.bias = -0.0004;
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);

    this.racingLine = new DynamicRacingLine(this.track.nodes, this.track.totalLength);
    this.scene.add(this.track.meshGroup);
    this.scene.add(this.racingLine.mesh);
    this.scene.add(this.ghost.ghostMesh.group);
    this.scene.add(this.carMesh.group);
    this.scene.add(this.carMesh.smokeGroup);

    this.collider = new TrackCollisionSystem(this.track.nodes, this.track.totalLength);

    const poleTargetMs =
      this.track.poleSectorTargetsMs[0] +
      this.track.poleSectorTargetsMs[1] +
      this.track.poleSectorTargetsMs[2];

    this.timing = this.createInitialTimingState(poleTargetMs);

    this.hud = new TelemetryHUD(
      this.track,
      poleTargetMs,
      (compound) => this.switchPlayerCompoundMidSession(compound),
      () => {
        const muted = this.audio.toggleMute();
        this.menu.updateSettingsExternal({ soundMuted: muted });
        return muted;
      },
      () => {
        const enabled = this.ghost.toggleEnabled();
        this.timing.ghostEnabled = enabled;
        this.menu.updateSettingsExternal({ ghostEnabled: enabled });
        return enabled;
      },
      () => {
        const enabled = this.racingLine.toggle();
        this.menu.updateSettingsExternal({ racingLineEnabled: enabled });
        return enabled;
      }
    );

    this.menu = new MenuSystem(this.settings, {
      onStartSoloRace: (cfg) => {
        this.settings = cfg;
        this.startSoloRace();
      },
      onStartAiRace: (cfg) => {
        this.settings = cfg;
        this.startAiRace();
      },
      onSettingsChanged: (cfg) => {
        this.settings = cfg;
        this.applyPreferencesLive(cfg);
      },
      onResumeRace: () => {
        this.menu.showScreen('HIDDEN');
      },
      onRestartCurrentRace: () => {
        this.flushUnfinishedDistance();
        if (this.activeMode === 'AI_RACE') {
          this.startAiRace();
        } else {
          this.startSoloRace();
        }
      },
      onExitToMainMenu: () => {
        this.flushUnfinishedDistance();
        this.prepareMenuShowcaseScene();
      },
      onHistoryCleared: () => {
        this.ghost.reloadFromStorage();
        this.timing.hasGhostRecord = this.ghost.hasRecord;
        this.timing.bestLapTimeMs = null;
      },
    });

    this.input = new InputManager(this.settings.controlMode, {
      onPauseToggle: () => {
        if (this.menu.screen === 'HIDDEN') {
          this.input.clearAllTransientInputs();
          this.menu.showScreen('PAUSED');
        } else if (this.menu.screen === 'PAUSED') {
          this.menu.showScreen('HIDDEN');
        }
        this.input.setOverlayMenuOpen(this.menu.isOverlayOpen);
      },
      onUnlockAudio: () => {
        this.audio.unlock();
      },
      onGamepadStatusChange: (status) => {
        this.menu.updateGamepadConnectionInfo(status.connected, status.idLabel);
        this.hud.syncControlMode(this.settings.controlMode, status.connected, status.idLabel);
      },
    });

    this.applyPreferencesLive(this.settings);
    this.prepareMenuShowcaseScene();
    this.bindEvents();
  }

  private createInitialTimingState(poleLapTargetMs: number): LapTimingState {
    const savedGhost = this.ghost.bestLapRecord;
    const records = RaceStorage.computePersonalRecords();
    const overallPb =
      records.fastestLapMs !== null && savedGhost
        ? Math.min(records.fastestLapMs, savedGhost.lapTimeMs)
        : (records.fastestLapMs ?? savedGhost?.lapTimeMs ?? null);

    const makeSector = (idx: 0 | 1 | 2): SectorData => {
      const pbSec = savedGhost?.sectorsMs?.[idx] ?? null;
      const poleSec = this.track.poleSectorTargetsMs[idx];
      return {
        sectorIndex: idx,
        currentTimeMs: 0,
        lastTimeMs: null,
        personalBestMs: pbSec,
        sessionBestMs: pbSec !== null ? Math.min(poleSec, pbSec) : poleSec,
        color: 'NONE',
      };
    };

    return {
      mode: 'SOLO_RACE',
      totalRaceLaps: this.settings.raceLaps,
      playerPosition: 1,
      totalCars: 1,
      raceStartCountdownText: '',
      currentLap: 0,
      currentSector: 0,
      currentLapTimeMs: 0,
      lastLapTimeMs: null,
      lastLapValid: true,
      bestLapTimeMs: overallPb,
      poleLapTargetMs,
      liveDeltaMs: null,
      lapInvalidated: false,
      trackLimitWarnings: 0,
      maxTrackLimitWarnings: 3,
      stewardBannerText: '',
      stewardBannerSeverity: 'WARNING',
      offTrackWarningTimer: 0,
      lastSpeedTrapKmh: null,
      bestSpeedTrapKmh: null,
      ghostEnabled: this.settings.ghostEnabled,
      hasGhostRecord: this.ghost.hasRecord,
      activeGhostPos: null,
      opponentMapDots: [],
      leaderboard: [],
      sectors: [makeSector(0), makeSector(1), makeSector(2)],
    };
  }

  private applyPreferencesLive(cfg: GameSettings): void {
    const spec = PLAYER_CAR_SPECS[cfg.selectedCar];
    this.carMesh.applyLiveryConfig(spec.primaryHex, spec.accentHex, spec.usesExternalGlb, spec.glbUrl);
    this.ghost.ghostMesh.applyLiveryConfig(spec.primaryHex, spec.accentHex, true, spec.glbUrl);

    this.audio.setMuted(cfg.soundMuted);
    this.hud.syncAudioButton(cfg.soundMuted);

    this.ghost.setEnabled(cfg.ghostEnabled);
    this.timing.ghostEnabled = cfg.ghostEnabled;
    this.hud.syncGhostButton(cfg.ghostEnabled);

    this.racingLine.setEnabled(cfg.racingLineEnabled);
    this.hud.syncLineButton(cfg.racingLineEnabled);

    this.input.setMode(cfg.controlMode);
    this.hud.syncControlMode(
      cfg.controlMode,
      this.input.gamepadStatus.connected,
      this.input.gamepadStatus.idLabel
    );

    if (this.car) {
      this.car.carId = cfg.selectedCar;
      this.car.autoGearbox = cfg.autoGearbox;
      if (this.menu.screen === 'MAIN' || this.menu.screen === 'SETTINGS' || this.menu.screen === 'AI_SETUP') {
        this.car.tire.compound = cfg.tireCompound;
      }
    }
  }

  private clearAiRacersFromScene(): void {
    for (const ai of this.aiRacers) {
      this.scene.remove(ai.mesh.group);
    }
    this.aiRacers = [];
    this.timing.opponentMapDots = [];
    this.timing.leaderboard = [];
  }

  private findClosestNodeByS(targetS: number): number {
    let bestIdx = 0;
    let bestDiff = Infinity;
    for (let i = 0; i < this.track.nodes.length; i++) {
      const diff = Math.abs(this.track.nodes[i].s - targetS);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestIdx = i;
      }
    }
    return bestIdx;
  }

  /**
   * Positions the player's car cleanly on the Monza Pole grid slot while browsing Main Menu.
   */
  private prepareMenuShowcaseScene(): void {
    this.clearAiRacersFromScene();
    this.ghost.resetRecordingBuffer();
    this.hud.updateStartGantryLights(false, 0, false, '');

    const poleS = wrapS(this.track.totalLength - 16, this.track.totalLength);
    const idx = this.findClosestNodeByS(poleS);
    const node = this.track.nodes[idx];
    const heading = Math.atan2(node.tangent.x, node.tangent.z);

    this.car = createInitialCarState(
      node.position,
      heading,
      this.settings.tireCompound,
      0,
      this.settings.selectedCar
    );
    this.car.autoGearbox = this.settings.autoGearbox;
    this.raceCompleted = false;
    this.sessionDistanceMeters = 0;
    this.carMesh.syncFromCarState(this.car, this.car.position, this.car.heading, 0.016);
  }

  private flushUnfinishedDistance(): void {
    if (!this.raceCompleted && this.sessionDistanceMeters > 25) {
      RaceStorage.addPracticeDistance(this.sessionDistanceMeters);
      this.sessionDistanceMeters = 0;
    }
  }

  public startSoloRace(): void {
    this.audio.unlock();
    this.activeMode = 'SOLO_RACE';
    this.clearAiRacersFromScene();
    this.applyPreferencesLive(this.settings);
    this.ghost.reloadFromStorage();

    const spawnS = wrapS(FLYING_START_OFFSET_M, this.track.totalLength);
    const spawnIdx = this.findClosestNodeByS(spawnS);
    const spawnNode = this.track.nodes[spawnIdx];
    const spawnHeading = Math.atan2(spawnNode.tangent.x, spawnNode.tangent.z);

    this.car = createInitialCarState(
      spawnNode.position,
      spawnHeading,
      this.settings.tireCompound,
      FLYING_START_SPEED_KMH,
      this.settings.selectedCar
    );
    this.car.autoGearbox = this.settings.autoGearbox;

    this.resetCommonSessionCounters(spawnIdx, 'SOLO_RACE', 1, 1);
    this.lightsOutActive = true;
    this.hud.updateStartGantryLights(false, 0, false, '');
    this.menu.showScreen('HIDDEN');
    this.snapCameraToCar();
  }

  public startAiRace(): void {
    this.audio.unlock();
    this.activeMode = 'AI_RACE';
    this.clearAiRacersFromScene();
    this.applyPreferencesLive(this.settings);
    this.ghost.resetRecordingBuffer();

    const aiCount = Math.max(1, Math.min(9, this.settings.aiCount));
    const gridSize = aiCount + 1;
    // Place player in competitive midfield/front pack so cars are both ahead & behind at Turn 1!
    const playerGridSlot = Math.min(gridSize - 1, Math.max(1, Math.floor(gridSize * 0.55)));

    let aiCreated = 0;
    let playerSpawnIdx = 0;

    for (let slot = 0; slot < gridSize; slot++) {
      const slotS = wrapS(this.track.totalLength - 15 - slot * 8.8, this.track.totalLength);
      const nodeIdx = this.findClosestNodeByS(slotS);
      const node = this.track.nodes[nodeIdx];
      const lateralSide = (slot % 2 === 0 ? -1 : 1) * 2.65;
      const worldPos = node.position.clone().addScaledVector(node.normal, lateralSide);
      const heading = Math.atan2(node.tangent.x, node.tangent.z);

      if (slot === playerGridSlot) {
        this.car = createInitialCarState(
          worldPos,
          heading,
          this.settings.tireCompound,
          0,
          this.settings.selectedCar
        );
        this.car.autoGearbox = this.settings.autoGearbox;
        playerSpawnIdx = nodeIdx;
      } else {
        const profile = AI_DRIVER_ROSTER[aiCreated % AI_DRIVER_ROSTER.length];
        const ai = new AIRacer(
          aiCreated,
          profile,
          this.track,
          worldPos,
          heading,
          this.settings.aiDifficulty
        );
        this.aiRacers.push(ai);
        this.scene.add(ai.mesh.group);
        ai.syncVisualMesh(1, 0.016);
        aiCreated++;
      }
    }

    this.resetCommonSessionCounters(playerSpawnIdx, 'AI_RACE', playerGridSlot + 1, gridSize);
    this.lightsOutActive = false;
    this.gantryTimerSec = 0;
    this.hud.updateStartGantryLights(true, 1, false, 'HOLD THROTTLE • STARTING SEQUENCE');
    this.updateLiveAiStandingsAndRadar();

    this.menu.showScreen('HIDDEN');
    this.snapCameraToCar();
  }

  private resetCommonSessionCounters(
    spawnNodeIdx: number,
    mode: GameMode,
    initialPos: number,
    totalCars: number
  ): void {
    this.collider.resetHint(spawnNodeIdx);
    const initialQuery = this.collider.queryPosition(this.car.position);
    this.prevTrackS = initialQuery.trackS;
    this.playerLateralOffset = initialQuery.lateralOffset;
    this.lastPhysicsEnv = {
      surface: 'ASPHALT',
      isInDrsZone: initialQuery.node.isDrsZone,
      isOnCurb: false,
      isOffTrack: false,
    };

    this.raceCompleted = false;
    this.playerTotalRaceTimeMs = 0;
    this.playerLapTimesMs = [];
    this.sessionDistanceMeters = 0;
    this.collisionSoundCooldownSec = 0;

    this.currentOffTrackDuration = 0;
    this.excursionCountedThisVisit = false;
    this.offTrackStrikeCooldown = 0;

    this.ghost.resetRecordingBuffer();

    const records = RaceStorage.computePersonalRecords();
    const savedGhost = this.ghost.bestLapRecord;
    const pbMs =
      records.fastestLapMs !== null && savedGhost
        ? Math.min(records.fastestLapMs, savedGhost.lapTimeMs)
        : (records.fastestLapMs ?? savedGhost?.lapTimeMs ?? null);

    this.timing.mode = mode;
    this.timing.totalRaceLaps = this.settings.raceLaps;
    this.timing.playerPosition = initialPos;
    this.timing.totalCars = totalCars;
    this.timing.currentLap = 0;
    this.timing.currentSector = 2;
    this.timing.currentLapTimeMs = 0;
    this.timing.lastLapTimeMs = null;
    this.timing.lastLapValid = true;
    this.timing.bestLapTimeMs = pbMs;
    this.timing.liveDeltaMs = null;
    this.timing.lapInvalidated = false;
    this.timing.trackLimitWarnings = 0;
    this.timing.offTrackWarningTimer = 0;
    this.timing.lastSpeedTrapKmh = null;
    this.timing.bestSpeedTrapKmh = null;
    this.timing.hasGhostRecord = this.ghost.hasRecord;
    this.timing.activeGhostPos = null;
    for (const sec of this.timing.sectors) {
      sec.currentTimeMs = 0;
      sec.lastTimeMs = null;
      sec.color = 'NONE';
    }
  }

  private switchPlayerCompoundMidSession(compound: TireCompoundId): void {
    this.settings.tireCompound = compound;
    this.menu.updateSettingsExternal({ tireCompound: compound });
    if (this.menu.isOverlayOpen) return;

    this.flushUnfinishedDistance();
    if (this.activeMode === 'AI_RACE') {
      this.startAiRace();
    } else {
      this.startSoloRace();
    }
  }

  private bindEvents(): void {
    window.addEventListener('resize', () => {
      this.camera.aspect = window.innerWidth / window.innerHeight;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(window.innerWidth, window.innerHeight);
    });

    window.addEventListener('pointerdown', () => {
      this.audio.unlock();
    });

    window.addEventListener('dragover', (e) => {
      e.preventDefault();
    });
    window.addEventListener('drop', (e) => {
      e.preventDefault();
      const file = e.dataTransfer?.files?.[0];
      if (!file || !file.name.toLowerCase().endsWith('.glb')) return;
      const blobUrl = URL.createObjectURL(file);
      void this.carMesh.tryLoadExternalGlb(blobUrl, true);
      void this.ghost.ghostMesh.tryLoadExternalGlb(blobUrl, true);
    });
  }

  private cycleCameraMode(): void {
    const order: readonly CameraMode[] = ['CHASE', 'TCAM', 'COCKPIT'];
    const nextIdx = (order.indexOf(this.cameraMode) + 1) % order.length;
    this.cameraMode = order[nextIdx];
    this.snapCameraToCar();
  }

  private restartCurrentSession(): void {
    this.flushUnfinishedDistance();
    if (this.activeMode === 'AI_RACE') {
      this.startAiRace();
    } else {
      this.startSoloRace();
    }
  }

  private stepStartGantryCountdown(dt: number): void {
    if (this.activeMode !== 'AI_RACE') return;

    this.gantryTimerSec += dt;
    if (!this.lightsOutActive) {
      const litLights = Math.min(5, Math.max(1, Math.floor(this.gantryTimerSec / 0.52) + 1));
      if (this.gantryTimerSec >= GANTRY_LIGHTS_OUT_SEC) {
        this.lightsOutActive = true;
        this.hud.updateStartGantryLights(true, 0, true, 'LIGHTS OUT AND AWAY WE GO!');
      } else {
        this.hud.updateStartGantryLights(
          true,
          litLights,
          false,
          litLights < 5 ? `STARTING SEQUENCE (${litLights}/5)` : 'HOLD CLUTCH...'
        );
      }
    } else if (this.gantryTimerSec >= GANTRY_LIGHTS_OUT_SEC + 1.35) {
      this.hud.updateStartGantryLights(false, 0, false, '');
    }
  }

  private stepFixedPhysics(dt: number): void {
    if (this.raceCompleted) return;

    this.stepStartGantryCountdown(dt);
    if (this.collisionSoundCooldownSec > 0) {
      this.collisionSoundCooldownSec = Math.max(0, this.collisionSoundCooldownSec - dt);
    }

    const polled = this.input.pollRaceInputs(this.lightsOutActive, this.car.autoGearbox);

    if (polled.selectCompoundRequested) {
      this.switchPlayerCompoundMidSession(polled.selectCompoundRequested);
      return;
    }
    if (polled.resetSessionRequested) {
      this.restartCurrentSession();
      return;
    }
    if (polled.cycleCameraRequested) {
      this.cycleCameraMode();
    }
    if (polled.toggleGearboxRequested) {
      this.car.autoGearbox = !this.car.autoGearbox;
      this.menu.updateSettingsExternal({ autoGearbox: this.car.autoGearbox });
    }
    if (polled.toggleAudioRequested) {
      const muted = this.audio.toggleMute();
      this.hud.syncAudioButton(muted);
      this.menu.updateSettingsExternal({ soundMuted: muted });
    }
    if (polled.toggleGhostRequested) {
      const enabled = this.ghost.toggleEnabled();
      this.timing.ghostEnabled = enabled;
      this.hud.syncGhostButton(enabled);
      this.menu.updateSettingsExternal({ ghostEnabled: enabled });
    }
    if (polled.toggleRacingLineRequested) {
      const enabled = this.racingLine.toggle();
      this.hud.syncLineButton(enabled);
      this.menu.updateSettingsExternal({ racingLineEnabled: enabled });
    }
    if (polled.toggleHudRequested) {
      this.hud.toggleHudPanels();
    }

    const input = polled.control;
    stepVehiclePhysics(this.car, input, this.lastPhysicsEnv, dt);

    // Hold car stationary on grid while red lights are illuminated, while letting player rev RPM!
    if (!this.lightsOutActive) {
      this.car.velocity.set(0, 0, 0);
      this.car.forwardSpeed = 0;
      this.car.lateralSpeed = 0;
      this.car.speedKmh = 0;
      this.car.rpm = 4_800 + input.throttle * 7_800;
    }

    const playerCol = this.collider.resolveCarCollision(this.car);
    this.playerLateralOffset = playerCol.lateralOffset;
    this.lastPhysicsEnv = {
      surface: playerCol.surface,
      isInDrsZone: playerCol.isInDrsZone,
      isOnCurb: playerCol.isOnCurb,
      isOffTrack: playerCol.isOffTrack,
      wheelContacts: playerCol.wheelContacts,
    };
    this.car.surface = playerCol.surface;
    this.car.isOnCurb = playerCol.isOnCurb;
    this.car.isOffTrack = playerCol.isOffTrack;

    if (this.lightsOutActive && this.car.forwardSpeed > 0) {
      this.sessionDistanceMeters += this.car.forwardSpeed * dt;
    }

    // Step Autonomous AI Racers & All-Pairs Car-to-Car Collision Physics
    if (this.activeMode === 'AI_RACE' && this.aiRacers.length > 0) {
      const traffic: TrafficCarSnapshot[] = [
        {
          id: 'player',
          trackS: playerCol.trackS,
          lateralOffset: playerCol.lateralOffset,
          forwardSpeedMs: this.car.forwardSpeed,
        },
      ];
      for (const ai of this.aiRacers) {
        traffic.push({
          id: ai.id,
          trackS: ai.trackS,
          lateralOffset: ai.lateralOffset,
          forwardSpeedMs: ai.car.forwardSpeed,
        });
      }

      for (const ai of this.aiRacers) {
        ai.stepAI(
          this.track,
          this.racingLine,
          traffic,
          this.settings.aiDifficulty,
          this.lightsOutActive,
          this.timing.totalRaceLaps,
          dt
        );
      }

      const collidables: CollidableRacer[] = [
        { id: 'player', isPlayer: true, car: this.car },
        ...this.aiRacers.map((ai) => ({ id: ai.id, isPlayer: false, car: ai.car })),
      ];

      const colSummary = resolveAllCarCollisions(collidables);
      if (colSummary.playerHitSeverity > 0.08 && this.collisionSoundCooldownSec <= 0) {
        this.audio.playCollisionImpact(colSummary.playerHitSeverity);
        this.collisionSoundCooldownSec = 0.16;
      }

      this.updateLiveAiStandingsAndRadar();
    }

    this.updateTimingGhostAndSteward(playerCol, dt);
    this.prevTrackS = playerCol.trackS;
  }

  private getPlayerRaceProgressMeters(currS: number): number {
    const totalLen = this.track.totalLength;
    if (this.timing.currentLap <= 0) {
      return currS > totalLen * 0.5 ? currS - totalLen : currS;
    }
    return (this.timing.currentLap - 1) * totalLen + currS;
  }

  private updateLiveAiStandingsAndRadar(): void {
    const totalLen = this.track.totalLength;
    const playerSpec = PLAYER_CAR_SPECS[this.settings.selectedCar];
    const playerProgress = this.getPlayerRaceProgressMeters(this.prevTrackS);

    interface SortEntry {
      code: string;
      name: string;
      teamColor: string;
      isPlayer: boolean;
      currentLap: number;
      progressMeters: number;
      speedMs: number;
      tireShort: 'S' | 'M' | 'H';
      finished: boolean;
      finishTimeMs: number;
    }

    const entries: SortEntry[] = [
      {
        code: 'YOU',
        name: 'Player',
        teamColor: playerSpec.primaryHex,
        isPlayer: true,
        currentLap: Math.max(1, this.timing.currentLap),
        progressMeters: playerProgress,
        speedMs: Math.max(42, this.car.forwardSpeed),
        tireShort: TIRE_COMPOUNDS[this.car.tire.compound].shortCode,
        finished: this.raceCompleted,
        finishTimeMs: this.playerTotalRaceTimeMs,
      },
    ];

    const mapDots: MapOpponentDot[] = [];

    for (const ai of this.aiRacers) {
      entries.push({
        code: ai.profile.code,
        name: ai.profile.name,
        teamColor: ai.profile.primaryHex,
        isPlayer: false,
        currentLap: Math.max(1, ai.currentLap),
        progressMeters: ai.getRaceDistanceProgress(totalLen),
        speedMs: Math.max(42, ai.car.forwardSpeed),
        tireShort: TIRE_COMPOUNDS[ai.car.tire.compound].shortCode,
        finished: ai.finishedRace,
        finishTimeMs: ai.finishTimeMs,
      });

      mapDots.push({
        x: ai.car.position.x,
        z: ai.car.position.z,
        colorHex: ai.profile.primaryHex,
      });
    }

    entries.sort((a, b) => {
      if (a.finished && b.finished) return a.finishTimeMs - b.finishTimeMs;
      if (a.finished) return -1;
      if (b.finished) return 1;
      return b.progressMeters - a.progressMeters;
    });

    const leaderProgress = entries[0]?.progressMeters ?? 0;
    const leaderboard: LiveLeaderboardEntry[] = entries.map((e, idx) => {
      const pos = idx + 1;
      if (e.isPlayer) {
        this.timing.playerPosition = pos;
      }
      const distBehind = Math.max(0, leaderProgress - e.progressMeters);
      return {
        code: e.code,
        name: e.name,
        teamColor: e.teamColor,
        position: pos,
        isPlayer: e.isPlayer,
        currentLap: e.currentLap,
        gapToLeaderSec: distBehind / e.speedMs,
        tireShort: e.tireShort,
        finished: e.finished,
      };
    });

    this.timing.leaderboard = leaderboard;
    this.timing.opponentMapDots = mapDots;
  }

  private updateTimingGhostAndSteward(col: CollisionResult, dt: number): void {
    const dtMs = dt * 1_000;
    const currS = col.trackS;
    const totalLen = this.track.totalLength;
    const [_, s1End, s2End] = this.track.sectorBoundariesS;

    if (this.lightsOutActive) {
      if (this.activeMode === 'AI_RACE' || this.timing.currentLap > 0) {
        this.playerTotalRaceTimeMs += dtMs;
      }
    }

    if (this.timing.offTrackWarningTimer > 0) {
      this.timing.offTrackWarningTimer = Math.max(0, this.timing.offTrackWarningTimer - dt);
    }
    if (this.offTrackStrikeCooldown > 0) {
      this.offTrackStrikeCooldown = Math.max(0, this.offTrackStrikeCooldown - dt);
    }

    if (col.isSpeedTrapZone && !col.isOffTrack && this.car.speedKmh > 120) {
      this.timing.lastSpeedTrapKmh = this.car.speedKmh;
      if (
        this.timing.bestSpeedTrapKmh === null ||
        this.car.speedKmh > this.timing.bestSpeedTrapKmh
      ) {
        this.timing.bestSpeedTrapKmh = this.car.speedKmh;
      }
    }

    // Open-Runoff FIA Track Limits Steward Logic
    if (col.isOffTrack) {
      this.currentOffTrackDuration += dt;

      if (col.isCornerCut && this.currentOffTrackDuration >= 0.08) {
        if (this.timing.currentLap > 0) {
          this.timing.lapInvalidated = true;
        }
        this.excursionCountedThisVisit = true;
        this.timing.stewardBannerText = 'CHICANE CORNER CUT — LAP TIME DELETED';
        this.timing.stewardBannerSeverity = 'INVALID';
        this.timing.offTrackWarningTimer = 2.6;
      } else if (this.currentOffTrackDuration >= 1.5 && this.car.speedKmh > 60) {
        if (this.timing.currentLap > 0) {
          this.timing.lapInvalidated = true;
        }
        this.excursionCountedThisVisit = true;
        this.timing.stewardBannerText = 'EXTENDED OFF-TRACK — LAP TIME DELETED';
        this.timing.stewardBannerSeverity = 'INVALID';
        this.timing.offTrackWarningTimer = 2.6;
      } else if (
        !this.excursionCountedThisVisit &&
        this.currentOffTrackDuration >= 0.16 &&
        this.offTrackStrikeCooldown <= 0
      ) {
        this.excursionCountedThisVisit = true;
        this.offTrackStrikeCooldown = 1.4;

        if (this.timing.currentLap > 0 && !this.timing.lapInvalidated) {
          this.timing.trackLimitWarnings += 1;
          if (this.timing.trackLimitWarnings >= this.timing.maxTrackLimitWarnings) {
            this.timing.lapInvalidated = true;
            this.timing.stewardBannerText = `TRACK LIMITS (${this.timing.maxTrackLimitWarnings}/${this.timing.maxTrackLimitWarnings}) — LAP DELETED`;
            this.timing.stewardBannerSeverity = 'INVALID';
          } else {
            this.timing.stewardBannerText = `TRACK LIMITS WARNING (${this.timing.trackLimitWarnings}/${this.timing.maxTrackLimitWarnings})`;
            this.timing.stewardBannerSeverity = 'WARNING';
          }
          this.timing.offTrackWarningTimer = 2.4;
        } else if (this.timing.lapInvalidated) {
          this.timing.stewardBannerText = 'OFF TRACK — LAP ALREADY INVALID';
          this.timing.stewardBannerSeverity = 'INVALID';
          this.timing.offTrackWarningTimer = 1.6;
        }
      }
    } else {
      this.currentOffTrackDuration = 0;
      this.excursionCountedThisVisit = false;
    }

    if (this.timing.currentLap > 0) {
      this.timing.currentLapTimeMs += dtMs;
      this.timing.sectors[this.timing.currentSector].currentTimeMs += dtMs;
    }

    // 1. Forward Start/Finish Line Crossing
    const crossedStartFinishForward =
      this.prevTrackS > totalLen * 0.75 &&
      currS < totalLen * 0.25 &&
      this.car.forwardSpeed > 2;

    if (crossedStartFinishForward) {
      const distBeforeLine = totalLen - this.prevTrackS;
      const totalStepDist = Math.max(1e-4, distBeforeLine + currS);
      const fracAfterLine = Math.max(0, Math.min(1, currS / totalStepDist));
      const overflowMs = fracAfterLine * dtMs;

      if (this.timing.currentLap > 0) {
        const s3FinalMs = Math.max(1, this.timing.sectors[2].currentTimeMs - overflowMs);
        const lapFinalMs = Math.max(1, this.timing.currentLapTimeMs - overflowMs);
        const lapValid = !this.timing.lapInvalidated;

        this.completeSector(2, s3FinalMs, lapValid);
        this.timing.lastLapTimeMs = lapFinalMs;
        this.timing.lastLapValid = lapValid;
        this.playerLapTimesMs.push(Math.round(lapFinalMs));

        // Commit Ghost Record if valid & faster than Personal Best
        const s0Ms = this.timing.sectors[0].lastTimeMs ?? 0;
        const s1Ms = this.timing.sectors[1].lastTimeMs ?? 0;
        const savedNewGhost = this.ghost.commitCompletedLap(
          this.car,
          lapFinalMs,
          [s0Ms, s1Ms, s3FinalMs],
          totalLen,
          lapValid
        );

        if (
          lapValid &&
          (this.timing.bestLapTimeMs === null || lapFinalMs < this.timing.bestLapTimeMs)
        ) {
          this.timing.bestLapTimeMs = lapFinalMs;
        }

        if (savedNewGhost) {
          this.timing.hasGhostRecord = true;
        }

        // Check Checkered Flag Race Completion!
        if (this.timing.currentLap >= this.timing.totalRaceLaps) {
          const finalTotalRaceMs =
            this.activeMode === 'AI_RACE'
              ? Math.max(1, this.playerTotalRaceTimeMs - overflowMs)
              : this.playerLapTimesMs.reduce((acc, v) => acc + v, 0);
          this.completeAndPersistRace(finalTotalRaceMs);
          return;
        }
      }

      // Begin next timed lap
      this.timing.currentLap += 1;
      this.timing.currentSector = 0;
      this.timing.currentLapTimeMs = overflowMs;
      this.timing.trackLimitWarnings = 0;
      this.timing.lapInvalidated = col.isOffTrack && col.isCornerCut;
      this.timing.sectors[0].currentTimeMs = overflowMs;
      this.timing.sectors[1].currentTimeMs = 0;
      this.timing.sectors[2].currentTimeMs = 0;

      if (this.activeMode === 'SOLO_RACE') {
        this.ghost.startNewLapRecording(this.car, overflowMs, currS);
      }
      return;
    }

    if (this.timing.currentLap === 0) return;

    if (this.activeMode === 'SOLO_RACE') {
      this.ghost.recordPhysicsTick(this.car, this.timing.currentLapTimeMs, currS);
    }

    // 2. Sector 1 -> Sector 2 Split
    if (this.timing.currentSector === 0 && this.prevTrackS < s1End && currS >= s1End) {
      const stepDist = Math.max(1e-4, currS - this.prevTrackS);
      const overflowMs = ((currS - s1End) / stepDist) * dtMs;
      const s1FinalMs = Math.max(1, this.timing.sectors[0].currentTimeMs - overflowMs);

      this.completeSector(0, s1FinalMs, !this.timing.lapInvalidated);
      this.timing.currentSector = 1;
      this.timing.sectors[1].currentTimeMs = overflowMs;
    }

    // 3. Sector 2 -> Sector 3 Split
    if (this.timing.currentSector === 1 && this.prevTrackS < s2End && currS >= s2End) {
      const stepDist = Math.max(1e-4, currS - this.prevTrackS);
      const overflowMs = ((currS - s2End) / stepDist) * dtMs;
      const s2FinalMs = Math.max(1, this.timing.sectors[1].currentTimeMs - overflowMs);

      this.completeSector(1, s2FinalMs, !this.timing.lapInvalidated);
      this.timing.currentSector = 2;
      this.timing.sectors[2].currentTimeMs = overflowMs;
    }

    // Live Delta
    const exactGhostTimeMs = this.ghost.getGhostTimeAtTrackS(currS);
    if (exactGhostTimeMs !== null) {
      this.timing.liveDeltaMs = this.timing.currentLapTimeMs - exactGhostTimeMs;
    } else {
      const expectedMsAtProgress = (currS / totalLen) * this.timing.poleLapTargetMs;
      this.timing.liveDeltaMs = this.timing.currentLapTimeMs - expectedMsAtProgress;
    }
  }

  private completeAndPersistRace(playerTotalRaceTimeMs: number): void {
    this.raceCompleted = true;
    this.input.clearAllTransientInputs();
    this.hud.updateStartGantryLights(false, 0, false, '');

    const prevRecords = RaceStorage.computePersonalRecords();
    const carSpec = PLAYER_CAR_SPECS[this.settings.selectedCar];
    const totalLaps = this.timing.totalRaceLaps;
    const totalLen = this.track.totalLength;

    const playerBestLapMs =
      this.playerLapTimesMs.length > 0 ? Math.min(...this.playerLapTimesMs) : null;
    const isNewFastestLap =
      playerBestLapMs !== null &&
      (prevRecords.fastestLapMs === null || playerBestLapMs < prevRecords.fastestLapMs);

    const standings: RaceStandingEntry[] = [
      {
        position: 1,
        driverCode: 'YOU',
        driverName: 'Player',
        teamName: carSpec.teamName,
        teamColor: carSpec.primaryHex,
        isPlayer: true,
        tireCompound: this.car.tire.compound,
        lapsCompleted: totalLaps,
        totalTimeMs: Math.round(playerTotalRaceTimeMs),
        bestLapMs: playerBestLapMs,
      },
    ];

    if (this.activeMode === 'AI_RACE') {
      const targetRaceDistance = totalLaps * totalLen;
      for (const ai of this.aiRacers) {
        let aiTotalMs: number;
        if (ai.finishedRace && ai.finishTimeMs > 0) {
          aiTotalMs = ai.finishTimeMs;
        } else {
          const remainingMeters = Math.max(
            6,
            targetRaceDistance - ai.getRaceDistanceProgress(totalLen)
          );
          const estSpeedMs = Math.max(46, ai.car.forwardSpeed);
          aiTotalMs = playerTotalRaceTimeMs + (remainingMeters / estSpeedMs) * 1000;
        }

        const estAiBestLap =
          ai.bestLapMs ?? Math.round((aiTotalMs / Math.max(1, totalLaps)) * 0.985);

        standings.push({
          position: 1,
          driverCode: ai.profile.code,
          driverName: ai.profile.name,
          teamName: ai.profile.teamName,
          teamColor: ai.profile.primaryHex,
          isPlayer: false,
          tireCompound: ai.car.tire.compound,
          drivingStyle: ai.profile.style,
          lapsCompleted: totalLaps,
          totalTimeMs: Math.round(aiTotalMs),
          bestLapMs: estAiBestLap,
        });
      }

      standings.sort((a, b) => a.totalTimeMs - b.totalTimeMs);
      standings.forEach((s, idx) => {
        s.position = idx + 1;
      });
    }

    const playerStanding = standings.find((s) => s.isPlayer)!;
    const distanceMeters = Math.round(
      Math.max(this.sessionDistanceMeters, totalLaps * totalLen)
    );

    const historyEntry: RaceHistoryEntry = {
      id: `race_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      dateIso: new Date().toISOString(),
      mode: this.activeMode,
      circuitId: this.track.circuitId,
      trackName: this.track.circuitName,
      carId: this.settings.selectedCar,
      carName: carSpec.name,
      tireCompound: this.car.tire.compound,
      difficulty: this.settings.aiDifficulty,
      aiCount: this.activeMode === 'AI_RACE' ? this.aiRacers.length : 0,
      gridSize: standings.length,
      totalLaps,
      finishingPosition: playerStanding.position,
      lapTimesMs: this.playerLapTimesMs.slice(),
      bestLapMs: playerBestLapMs,
      totalRaceTimeMs: Math.round(playerTotalRaceTimeMs),
      distanceDrivenMeters: distanceMeters,
      topSpeedKmh:
        this.timing.bestSpeedTrapKmh !== null ? Math.round(this.timing.bestSpeedTrapKmh) : null,
      standings,
    };

    RaceStorage.saveRaceResult(historyEntry);
    this.sessionDistanceMeters = 0;
    this.menu.showPostRaceResults(historyEntry, isNewFastestLap);
  }

  private completeSector(sectorIdx: 0 | 1 | 2, splitMs: number, isValid: boolean): void {
    const sec = this.timing.sectors[sectorIdx];
    sec.lastTimeMs = splitMs;
    sec.currentTimeMs = splitMs;

    if (!isValid) {
      sec.color = 'YELLOW';
      return;
    }

    if (splitMs <= sec.sessionBestMs) {
      sec.sessionBestMs = splitMs;
      sec.personalBestMs =
        sec.personalBestMs === null ? splitMs : Math.min(sec.personalBestMs, splitMs);
      sec.color = 'PURPLE';
    } else if (sec.personalBestMs === null || splitMs <= sec.personalBestMs) {
      sec.personalBestMs = splitMs;
      sec.color = 'GREEN';
    } else {
      sec.color = 'YELLOW';
    }
  }

  private computeTargetCameraPose(
    carPos: THREE.Vector3,
    carHeading: number,
    outCamPos: THREE.Vector3,
    outLookAt: THREE.Vector3
  ): void {
    const fwdX = Math.sin(carHeading);
    const fwdZ = Math.cos(carHeading);

    if (this.cameraMode === 'TCAM') {
      outCamPos.set(carPos.x - fwdX * 0.22, carPos.y + 1.18, carPos.z - fwdZ * 0.22);
      outLookAt.set(carPos.x + fwdX * 22.0, carPos.y + 0.52, carPos.z + fwdZ * 22.0);
    } else if (this.cameraMode === 'COCKPIT') {
      outCamPos.set(carPos.x + fwdX * 0.08, carPos.y + 0.72, carPos.z + fwdZ * 0.08);
      outLookAt.set(carPos.x + fwdX * 24.0, carPos.y + 0.56, carPos.z + fwdZ * 24.0);
    } else {
      const speedPullback = Math.min(0.85, (this.car.speedKmh / 345) * 0.85);
      const distBack = 6.35 + speedPullback;
      outCamPos.set(carPos.x - fwdX * distBack, carPos.y + 2.38, carPos.z - fwdZ * distBack);
      outLookAt.set(carPos.x + fwdX * 7.5, carPos.y + 0.68, carPos.z + fwdZ * 7.5);
    }
  }

  private snapCameraToCar(): void {
    this.computeTargetCameraPose(
      this.car.position,
      this.car.heading,
      this.cameraCurrentPos,
      this.cameraCurrentLookAt
    );
    this.camera.position.copy(this.cameraCurrentPos);
    this.camera.lookAt(this.cameraCurrentLookAt);
  }

  private updateShowcaseMenuCamera(frameDt: number): void {
    this.menuOrbitAngle += frameDt * 0.22;
    const radius = 6.6;
    const camX = this.car.position.x + Math.cos(this.menuOrbitAngle) * radius;
    const camZ = this.car.position.z + Math.sin(this.menuOrbitAngle) * radius;

    this.camera.position.set(camX, this.car.position.y + 2.05, camZ);
    this.camera.lookAt(this.car.position.x, this.car.position.y + 0.55, this.car.position.z);
    if (Math.abs(this.camera.fov - 52) > 0.1) {
      this.camera.fov = 52;
      this.camera.updateProjectionMatrix();
    }

    const snapX = Math.round(this.car.position.x / 4) * 4;
    const snapZ = Math.round(this.car.position.z / 4) * 4;
    this.sunLight.position.set(snapX + 45, 72, snapZ + 32);
    this.sunLight.target.position.set(snapX, 0, snapZ);
    this.sunLight.target.updateMatrixWorld();
  }

  private updateCameraAndSun(
    interpPos: THREE.Vector3,
    interpHeading: number,
    frameDt: number
  ): void {
    const desiredPos = new THREE.Vector3();
    const desiredLook = new THREE.Vector3();
    this.computeTargetCameraPose(interpPos, interpHeading, desiredPos, desiredLook);

    if (this.cameraMode === 'CHASE') {
      const posBlend = 1 - Math.exp(-13.5 * frameDt);
      const lookBlend = 1 - Math.exp(-18.0 * frameDt);
      this.cameraCurrentPos.lerp(desiredPos, posBlend);
      this.cameraCurrentLookAt.lerp(desiredLook, lookBlend);
    } else {
      this.cameraCurrentPos.copy(desiredPos);
      this.cameraCurrentLookAt.copy(desiredLook);
    }

    const gravelShake = this.car.surface === 'GRAVEL' && this.car.speedKmh > 25 ? 0.018 : 0;
    const curbShake = this.car.isOnCurb && this.car.speedKmh > 40 ? 0.008 : 0;
    const lateralHitShake =
      Math.abs(this.playerLateralOffset) > 0 && Math.abs(this.car.yawRate) > 1.4 ? 0.008 : 0;
    const shakeAmp = 0.018 * this.car.lockupIntensity + gravelShake + curbShake + lateralHitShake;

    this.camera.position.copy(this.cameraCurrentPos);
    if (shakeAmp > 0.001) {
      const t = performance.now() * 0.06;
      this.camera.position.y += Math.sin(t * 1.7) * shakeAmp;
      this.camera.position.x += Math.cos(t * 2.3) * shakeAmp * 0.6;
    }
    this.camera.lookAt(this.cameraCurrentLookAt);

    const baseFov = this.cameraMode === 'COCKPIT' ? 66 : 58;
    const speedFovBoost = Math.pow(Math.min(1, this.car.speedKmh / 350), 1.4) * 13.0;
    const targetFov = baseFov + speedFovBoost;
    if (Math.abs(this.camera.fov - targetFov) > 0.05) {
      this.camera.fov = THREE.MathUtils.lerp(this.camera.fov, targetFov, Math.min(1, 8 * frameDt));
      this.camera.updateProjectionMatrix();
    }

    const snapX = Math.round(interpPos.x / 4) * 4;
    const snapZ = Math.round(interpPos.z / 4) * 4;
    this.sunLight.position.set(snapX + 45, 72, snapZ + 32);
    this.sunLight.target.position.set(snapX, 0, snapZ);
    this.sunLight.target.updateMatrixWorld();
  }

  public start(): void {
    this.lastRafTime = performance.now();
    const tick = (now: number) => {
      requestAnimationFrame(tick);

      const rawDt = (now - this.lastRafTime) / 1_000;
      this.lastRafTime = now;
      const frameDt = Math.min(Math.max(0, rawDt), MAX_FRAME_DT);

      this.input.setOverlayMenuOpen(this.menu.isOverlayOpen);
      this.input.pollGlobalGamepadStatusAndPause();

      if (this.menu.isOverlayOpen) {
        // Silence engine roar cleanly while inside menus or post-race screen
        const idleCar: CarState = { ...this.car, throttle: 0, speedKmh: 0, rpm: 4_200, lockupIntensity: 0 };
        this.audio.update(idleCar, frameDt);

        if (this.menu.screen === 'PAUSED' || this.menu.screen === 'POST_RACE') {
          this.updateCameraAndSun(this.car.position, this.car.heading, frameDt);
        } else {
          this.carMesh.syncFromCarState(this.car, this.car.position, this.car.heading, frameDt);
          this.updateShowcaseMenuCamera(frameDt);
        }
        this.renderer.render(this.scene, this.camera);
        return;
      }

      this.accumulator += frameDt;
      while (this.accumulator >= FIXED_PHYSICS_DT) {
        this.stepFixedPhysics(FIXED_PHYSICS_DT);
        this.accumulator -= FIXED_PHYSICS_DT;
      }

      const alpha = this.accumulator / FIXED_PHYSICS_DT;
      this.interpPosition.lerpVectors(this.car.previousPosition, this.car.position, alpha);
      const interpHeading = lerpAngle(this.car.previousHeading, this.car.heading, alpha);

      this.carMesh.syncFromCarState(this.car, this.interpPosition, interpHeading, frameDt);
      for (const ai of this.aiRacers) {
        ai.syncVisualMesh(alpha, frameDt);
      }

      this.racingLine.update(this.car.forwardSpeed, this.prevTrackS, this.car.tire.gripMultiplier);
      if (this.activeMode === 'SOLO_RACE') {
        this.ghost.updatePlayback(this.timing.currentLap, this.timing.currentLapTimeMs);
        this.timing.activeGhostPos = this.ghost.activePosition;
      } else {
        this.timing.activeGhostPos = null;
      }

      this.updateCameraAndSun(this.interpPosition, interpHeading, frameDt);
      this.audio.update(this.car, frameDt);
      this.input.syncMobileVehicleState(this.car.drsStatus, this.car.autoGearbox);
      this.hud.update(this.car, this.timing, this.cameraMode);

      this.renderer.render(this.scene, this.camera);
    };

    requestAnimationFrame(tick);
  }
}

const bootGame = () => {
  const game = new F1RacingGameApp();
  game.start();
};

if (document.readyState === 'loading') {
  window.addEventListener('DOMContentLoaded', bootGame, { once: true });
} else {
  bootGame();
}
