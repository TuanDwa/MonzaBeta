import {
  AIDifficulty,
  CareerPersonalRecords,
  CircuitPersonalRecord,
  ControlMode,
  GameSettings,
  GhostLapRecord,
  PlayerCarId,
  PlayerCarSpec,
  RaceHistoryEntry,
  TireCompoundId,
} from '../types';

/**
 * Dedicated localStorage key namespace for "F1 Racing Game"
 * Guarantees complete data isolation from all other games on localhost.
 */
export const STORAGE_PREFIX = 'f1_racing_game_';

const KEYS = {
  SETTINGS: `${STORAGE_PREFIX}settings_v1`,
  HISTORY: `${STORAGE_PREFIX}race_history_v1`,
  EXTRA_DISTANCE: `${STORAGE_PREFIX}extra_distance_m_v1`,
  GHOST_PREFIX: `${STORAGE_PREFIX}ghost_`,
} as const;

export const PLAYER_CAR_SPECS: Record<PlayerCarId, PlayerCarSpec> = {
  W11: {
    id: 'W11',
    name: 'Mercedes W11 (2020)',
    teamName: 'Mercedes-AMG Petronas F1',
    year: 2020,
    primaryHex: '#00d2be',
    accentHex: '#111827',
    glbUrl: '/models/w11.glb?v=1',
    usesExternalGlb: true,
  },
  MCL39: {
    id: 'MCL39',
    name: 'McLaren MCL39 (2025)',
    teamName: 'McLaren Formula 1 Team',
    year: 2025,
    primaryHex: '#ff7a00',
    accentHex: '#00b5cc',
    glbUrl: '/models/mcl39.glb?v=2',
    usesExternalGlb: true,
  },
  RB19: {
    id: 'RB19',
    name: 'Red Bull RB19 (2023)',
    teamName: 'Oracle Red Bull Racing',
    year: 2023,
    primaryHex: '#1e3a8a',
    accentHex: '#ef4444',
    glbUrl: '/models/rb19.glb?v=1',
    usesExternalGlb: true,
  },
  SF24: {
    id: 'SF24',
    name: 'Ferrari SF-24 (2024)',
    teamName: 'Scuderia Ferrari HP',
    year: 2024,
    primaryHex: '#dc0a14',
    accentHex: '#facc15',
    glbUrl: '/models/sf24.glb?v=1',
    usesExternalGlb: true,
  },
};

export const DEFAULT_GAME_SETTINGS: GameSettings = {
  controlMode: 'KEYBOARD',
  selectedCar: 'MCL39',
  tireCompound: 'SOFT',
  raceLaps: 3,
  aiCount: 5,
  aiDifficulty: 'NORMAL',
  autoGearbox: true,
  soundMuted: false,
  ghostEnabled: true,
  racingLineEnabled: true,
};

const VALID_CONTROL_MODES = new Set<ControlMode>(['KEYBOARD', 'MOBILE', 'GAMEPAD']);
const VALID_CARS = new Set<PlayerCarId>(['W11', 'MCL39', 'RB19', 'SF24']);
const LEGACY_CAR_MAP: Record<string, PlayerCarId> = {
  MCLAREN_MCL39: 'MCL39',
  SCUDERIA_RED: 'SF24',
  SILVER_ARROW: 'W11',
  APEX_BLUE: 'RB19',
};
const VALID_COMPOUNDS = new Set<TireCompoundId>(['SOFT', 'MEDIUM', 'HARD']);
const VALID_DIFFS = new Set<AIDifficulty>(['EASY', 'NORMAL', 'HARD', 'EXPERT']);

function normalizeCarId(raw: unknown): PlayerCarId {
  if (typeof raw !== 'string') return DEFAULT_GAME_SETTINGS.selectedCar;
  if (VALID_CARS.has(raw as PlayerCarId)) return raw as PlayerCarId;
  return LEGACY_CAR_MAP[raw] ?? DEFAULT_GAME_SETTINGS.selectedCar;
}

function clampInt(val: unknown, fallback: number, min: number, max: number): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return Math.max(min, Math.min(max, Math.round(val)));
}

function safeGetItem(key: string): string | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeSetItem(key: string, value: string): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(key, value);
  } catch {
    // Gracefully ignore storage quota / private mode errors
  }
}

function safeRemoveItem(key: string): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.removeItem(key);
  } catch {
    // Ignore
  }
}

export class RaceStorage {
  public static loadSettings(): GameSettings {
    const raw = safeGetItem(KEYS.SETTINGS);
    if (!raw) return { ...DEFAULT_GAME_SETTINGS };

    try {
      const parsed = JSON.parse(raw) as Partial<GameSettings>;
      if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_GAME_SETTINGS };

      return {
        controlMode: VALID_CONTROL_MODES.has(parsed.controlMode as ControlMode)
          ? (parsed.controlMode as ControlMode)
          : DEFAULT_GAME_SETTINGS.controlMode,
        selectedCar: normalizeCarId(parsed.selectedCar),
        tireCompound: VALID_COMPOUNDS.has(parsed.tireCompound as TireCompoundId)
          ? (parsed.tireCompound as TireCompoundId)
          : DEFAULT_GAME_SETTINGS.tireCompound,
        raceLaps: clampInt(parsed.raceLaps, DEFAULT_GAME_SETTINGS.raceLaps, 1, 15),
        aiCount: clampInt(parsed.aiCount, DEFAULT_GAME_SETTINGS.aiCount, 1, 9),
        aiDifficulty: VALID_DIFFS.has(parsed.aiDifficulty as AIDifficulty)
          ? (parsed.aiDifficulty as AIDifficulty)
          : DEFAULT_GAME_SETTINGS.aiDifficulty,
        autoGearbox:
          typeof parsed.autoGearbox === 'boolean'
            ? parsed.autoGearbox
            : DEFAULT_GAME_SETTINGS.autoGearbox,
        soundMuted:
          typeof parsed.soundMuted === 'boolean'
            ? parsed.soundMuted
            : DEFAULT_GAME_SETTINGS.soundMuted,
        ghostEnabled:
          typeof parsed.ghostEnabled === 'boolean'
            ? parsed.ghostEnabled
            : DEFAULT_GAME_SETTINGS.ghostEnabled,
        racingLineEnabled:
          typeof parsed.racingLineEnabled === 'boolean'
            ? parsed.racingLineEnabled
            : DEFAULT_GAME_SETTINGS.racingLineEnabled,
      };
    } catch {
      return { ...DEFAULT_GAME_SETTINGS };
    }
  }

  public static saveSettings(settings: GameSettings): void {
    safeSetItem(KEYS.SETTINGS, JSON.stringify(settings));
  }

  public static loadHistory(): RaceHistoryEntry[] {
    const raw = safeGetItem(KEYS.HISTORY);
    if (!raw) return [];

    try {
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed.filter(RaceStorage.isValidHistoryEntry).map((entry) => ({
        ...entry,
        carId: normalizeCarId(entry.carId),
      }));
    } catch {
      return [];
    }
  }

  public static saveRaceResult(entry: RaceHistoryEntry): RaceHistoryEntry[] {
    const current = RaceStorage.loadHistory();
    const updated = [entry, ...current].slice(0, 200);
    safeSetItem(KEYS.HISTORY, JSON.stringify(updated));
    return updated;
  }

  public static addPracticeDistance(meters: number): void {
    if (!Number.isFinite(meters) || meters <= 0) return;
    const prev = Number(safeGetItem(KEYS.EXTRA_DISTANCE) ?? '0');
    const safePrev = Number.isFinite(prev) && prev >= 0 ? prev : 0;
    safeSetItem(KEYS.EXTRA_DISTANCE, String(Math.round(safePrev + meters)));
  }

  public static getExtraPracticeDistance(): number {
    const val = Number(safeGetItem(KEYS.EXTRA_DISTANCE) ?? '0');
    return Number.isFinite(val) && val >= 0 ? val : 0;
  }

  public static clearAllHistoryAndRecords(): void {
    safeRemoveItem(KEYS.HISTORY);
    safeRemoveItem(KEYS.EXTRA_DISTANCE);
    try {
      if (typeof localStorage !== 'undefined') {
        const toDelete: string[] = [];
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (k && k.startsWith(KEYS.GHOST_PREFIX)) {
            toDelete.push(k);
          }
        }
        toDelete.forEach((k) => localStorage.removeItem(k));
      }
    } catch {
      // Ignore
    }
  }

  public static computePersonalRecords(): CareerPersonalRecords {
    const history = RaceStorage.loadHistory();
    const extraMeters = RaceStorage.getExtraPracticeDistance();

    let fastestLapMs: number | null = null;
    let fastestLapTrack: string | null = null;
    let fastestLapCar: string | null = null;
    let fastestLapCompound: TireCompoundId | null = null;

    let bestRaceResult: number | null = null;
    let bestAiRaceResult: number | null = null;
    let finishSum = 0;
    let raceDistSum = 0;

    const circuits: Record<string, CircuitPersonalRecord> = {};

    for (const race of history) {
      finishSum += race.finishingPosition;
      raceDistSum += Math.max(0, race.distanceDrivenMeters);

      if (bestRaceResult === null || race.finishingPosition < bestRaceResult) {
        bestRaceResult = race.finishingPosition;
      }
      if (
        race.mode === 'AI_RACE' &&
        (bestAiRaceResult === null || race.finishingPosition < bestAiRaceResult)
      ) {
        bestAiRaceResult = race.finishingPosition;
      }

      const isFullScaleMonzaLap =
        race.distanceDrivenMeters / Math.max(1, race.totalLaps) >= 5_200 &&
        race.bestLapMs !== null &&
        race.bestLapMs >= 64_000;

      if (
        isFullScaleMonzaLap &&
        race.bestLapMs !== null &&
        (fastestLapMs === null || race.bestLapMs < fastestLapMs)
      ) {
        fastestLapMs = race.bestLapMs;
        fastestLapTrack = race.trackName;
        fastestLapCar = race.carName;
        fastestLapCompound = race.tireCompound;
      }

      const cid = race.circuitId || 'monza';
      if (!circuits[cid]) {
        circuits[cid] = {
          circuitId: cid,
          trackName: race.trackName,
          fastestLapMs: null,
          fastestLapCar: null,
          fastestLapCompound: null,
          fastestLapDateIso: null,
          bestFinishPosition: null,
          bestAiFinishPosition: null,
          topSpeedKmh: null,
          racesCompleted: 0,
          distanceDrivenMeters: 0,
        };
      }

      const cRec = circuits[cid];
      cRec.racesCompleted += 1;
      cRec.distanceDrivenMeters += Math.max(0, race.distanceDrivenMeters);

      if (cRec.bestFinishPosition === null || race.finishingPosition < cRec.bestFinishPosition) {
        cRec.bestFinishPosition = race.finishingPosition;
      }
      if (
        race.mode === 'AI_RACE' &&
        (cRec.bestAiFinishPosition === null || race.finishingPosition < cRec.bestAiFinishPosition)
      ) {
        cRec.bestAiFinishPosition = race.finishingPosition;
      }
      if (
        isFullScaleMonzaLap &&
        race.bestLapMs !== null &&
        (cRec.fastestLapMs === null || race.bestLapMs < cRec.fastestLapMs)
      ) {
        cRec.fastestLapMs = race.bestLapMs;
        cRec.fastestLapCar = race.carName;
        cRec.fastestLapCompound = race.tireCompound;
        cRec.fastestLapDateIso = race.dateIso;
      }
      if (
        race.topSpeedKmh !== null &&
        (cRec.topSpeedKmh === null || race.topSpeedKmh > cRec.topSpeedKmh)
      ) {
        cRec.topSpeedKmh = race.topSpeedKmh;
      }
    }

    const totalRaces = history.length;
    return {
      fastestLapMs,
      fastestLapTrack,
      fastestLapCar,
      fastestLapCompound,
      bestRaceResult,
      bestAiRaceResult,
      totalRacesCompleted: totalRaces,
      totalDistanceMeters: raceDistSum + extraMeters,
      averageFinishingPosition: totalRaces > 0 ? finishSum / totalRaces : null,
      circuits,
    };
  }

  public static loadGhostRecord(circuitId: string): GhostLapRecord | null {
    const raw = safeGetItem(`${KEYS.GHOST_PREFIX}${circuitId}_v1`);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as GhostLapRecord;
      if (
        parsed &&
        typeof parsed.lapTimeMs === 'number' &&
        parsed.lapTimeMs > 0 &&
        Array.isArray(parsed.frames) &&
        parsed.frames.length >= 10
      ) {
        return parsed;
      }
      return null;
    } catch {
      return null;
    }
  }

  public static saveGhostRecord(circuitId: string, record: GhostLapRecord): void {
    safeSetItem(`${KEYS.GHOST_PREFIX}${circuitId}_v1`, JSON.stringify(record));
  }

  private static isValidHistoryEntry(item: unknown): item is RaceHistoryEntry {
    if (!item || typeof item !== 'object') return false;
    const e = item as Partial<RaceHistoryEntry>;
    return (
      typeof e.id === 'string' &&
      typeof e.dateIso === 'string' &&
      typeof e.trackName === 'string' &&
      typeof e.carName === 'string' &&
      typeof e.finishingPosition === 'number' &&
      Number.isFinite(e.finishingPosition) &&
      typeof e.totalLaps === 'number' &&
      typeof e.totalRaceTimeMs === 'number' &&
      Array.isArray(e.lapTimesMs) &&
      Array.isArray(e.standings)
    );
  }
}
