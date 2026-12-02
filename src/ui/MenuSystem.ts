import { AI_DRIVER_ROSTER } from '../ai/AIRacer';
import { TIRE_COMPOUNDS } from '../physics/TireModel';
import { CAR_PRESETS } from '../physics/VehiclePhysics';
import { PLAYER_CAR_SPECS, RaceStorage } from '../storage/RaceStorage';
import {
  AIDifficulty,
  ControlMode,
  GameMode,
  GameSettings,
  PlayerCarId,
  RaceHistoryEntry,
  TireCompoundId,
} from '../types';
import { formatLapTime } from './TelemetryHUD';

export type MenuScreen =
  | 'HIDDEN'
  | 'MAIN'
  | 'AI_SETUP'
  | 'HISTORY'
  | 'RECORDS'
  | 'SETTINGS'
  | 'PAUSED'
  | 'POST_RACE';

export interface MenuSystemCallbacks {
  onStartSoloRace: (settings: GameSettings) => void;
  onStartAiRace: (settings: GameSettings) => void;
  onSettingsChanged: (settings: GameSettings) => void;
  onResumeRace: () => void;
  onRestartCurrentRace: () => void;
  onExitToMainMenu: () => void;
  onHistoryCleared: () => void;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatDateShort(iso: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString(undefined, {
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

function formatDistanceKm(meters: number): string {
  const km = Math.max(0, meters) / 1000;
  return `${km.toFixed(2)} km`;
}

function ordinalPosition(pos: number | null): string {
  if (pos === null || !Number.isFinite(pos)) return '--';
  return `P${Math.round(pos)}`;
}

/**
 * Formula 1 UI & Menu System managing:
 * - Main Menu (Start Race, AI Race, Race History, Personal Records, Settings)
 * - AI Race Grid & Difficulty Setup
 * - Persistent Race History + Detailed Race Classification Modal + Clear History Confirmation Dialog
 * - Career & Per-Circuit Personal Records
 * - Settings Configuration
 * - In-Race Pause Menu & Post-Race Checkered Flag Results Screen
 */
export class MenuSystem {
  private currentScreen: MenuScreen = 'MAIN';
  private settings: GameSettings;
  private readonly callbacks: MenuSystemCallbacks;
  private lastCompletedMode: GameMode = 'SOLO_RACE';
  private gamepadConnected = false;
  private gamepadLabel = '';

  private readonly rootEl: HTMLElement;
  private readonly hudOverlayEl: HTMLElement;
  private readonly screenEls: Record<Exclude<MenuScreen, 'HIDDEN'>, HTMLElement>;
  private readonly mainSummaryEl: HTMLElement;

  // Modals
  private readonly detailModalEl: HTMLElement;
  private readonly detailModalBodyEl: HTMLElement;
  private readonly confirmClearModalEl: HTMLElement;

  constructor(initialSettings: GameSettings, callbacks: MenuSystemCallbacks) {
    this.settings = { ...initialSettings };
    this.callbacks = callbacks;

    this.rootEl = document.getElementById('menu-root')!;
    this.hudOverlayEl = document.getElementById('hud-overlay')!;
    this.mainSummaryEl = document.getElementById('main-active-setup-summary')!;

    this.screenEls = {
      MAIN: document.getElementById('menu-screen-main')!,
      AI_SETUP: document.getElementById('menu-screen-ai')!,
      HISTORY: document.getElementById('menu-screen-history')!,
      RECORDS: document.getElementById('menu-screen-records')!,
      SETTINGS: document.getElementById('menu-screen-settings')!,
      PAUSED: document.getElementById('menu-screen-paused')!,
      POST_RACE: document.getElementById('menu-screen-postrace')!,
    };

    this.detailModalEl = document.getElementById('race-detail-modal')!;
    this.detailModalBodyEl = document.getElementById('race-detail-modal-body')!;
    this.confirmClearModalEl = document.getElementById('confirm-clear-modal')!;

    this.bindNavigationButtons();
    this.bindSettingsAndAiControls();
    this.bindModals();
    this.syncControlsFromSettings();
    this.showScreen('MAIN');
  }

  public get screen(): MenuScreen {
    return this.currentScreen;
  }

  public get isOverlayOpen(): boolean {
    return this.currentScreen !== 'HIDDEN';
  }

  public get currentSettings(): GameSettings {
    return { ...this.settings };
  }

  public updateSettingsExternal(patch: Partial<GameSettings>): void {
    this.settings = { ...this.settings, ...patch };
    RaceStorage.saveSettings(this.settings);
    this.syncControlsFromSettings();
  }

  public updateGamepadConnectionInfo(connected: boolean, label: string): void {
    this.gamepadConnected = connected;
    this.gamepadLabel = label;
    this.refreshControlStatusLines();
  }

  public showScreen(screen: MenuScreen): void {
    this.currentScreen = screen;

    if (screen === 'HIDDEN') {
      this.rootEl.classList.add('hidden');
      this.hudOverlayEl.classList.remove('hidden');
      this.closeModals();
      return;
    }

    this.rootEl.classList.remove('hidden');
    // Keep HUD subtly hidden behind full menus so the 3D Monza background shines cleanly
    this.hudOverlayEl.classList.add('hidden');

    (Object.keys(this.screenEls) as Array<Exclude<MenuScreen, 'HIDDEN'>>).forEach((key) => {
      this.screenEls[key].classList.toggle('active', key === screen);
    });

    if (screen === 'MAIN') {
      this.refreshMainSummary();
    } else if (screen === 'AI_SETUP' || screen === 'SETTINGS') {
      this.syncControlsFromSettings();
    } else if (screen === 'HISTORY') {
      this.renderHistoryTable();
    } else if (screen === 'RECORDS') {
      this.renderPersonalRecords();
    }
  }

  public showPostRaceResults(entry: RaceHistoryEntry, isNewFastestLap: boolean): void {
    this.lastCompletedMode = entry.mode;
    const container = document.getElementById('postrace-content')!;

    const podiumClass =
      entry.finishingPosition === 1
        ? 'pos-p1'
        : entry.finishingPosition <= 3
          ? 'pos-podium'
          : 'pos-standard';

    const lapPillsHtml =
      entry.lapTimesMs.length > 0
        ? entry.lapTimesMs
            .map((ms, idx) => {
              const isBest = entry.bestLapMs !== null && Math.abs(ms - entry.bestLapMs) <= 1;
              return `<span class="lap-chip ${isBest ? 'best' : ''}">L${idx + 1}: ${formatLapTime(ms)}</span>`;
            })
            .join('')
        : '<span class="lap-chip">No timed laps</span>';

    const standingsRowsHtml = entry.standings
      .map((s) => {
        const leaderTime = entry.standings[0]?.totalTimeMs ?? s.totalTimeMs;
        const gapMs = Math.max(0, s.totalTimeMs - leaderTime);
        const timeStr =
          s.position === 1 ? formatLapTime(s.totalTimeMs) : `+${(gapMs / 1000).toFixed(3)}s`;
        return `
          <tr class="${s.isPlayer ? 'player-row' : ''}">
            <td class="pos-cell">P${s.position}</td>
            <td>
              <span class="team-dot" style="background:${escapeHtml(s.teamColor)}"></span>
              <strong>${escapeHtml(s.driverCode)}</strong>
              <span class="muted-sub">${escapeHtml(s.driverName)}</span>
            </td>
            <td>${escapeHtml(s.teamName)}</td>
            <td><span class="tire-pill tire-${s.tireCompound.toLowerCase()}">${s.tireCompound}</span></td>
            <td>${formatLapTime(s.bestLapMs)}</td>
            <td class="time-cell">${timeStr}</td>
          </tr>
        `;
      })
      .join('');

    container.innerHTML = `
      <div class="postrace-hero">
        <div class="postrace-pos-badge ${podiumClass}">P${entry.finishingPosition}</div>
        <div class="postrace-hero-meta">
          <div class="eyebrow-tag">
            ${entry.mode === 'AI_RACE' ? `AI GRAND PRIX • ${entry.difficulty}` : 'SOLO TIME ATTACK RACE'}
            ${isNewFastestLap ? '<span class="record-badge">NEW CIRCUIT RECORD</span>' : ''}
          </div>
          <h2>${escapeHtml(entry.trackName)} — Checkered Flag</h2>
          <p class="muted-sub">
            ${escapeHtml(entry.carName)} • ${entry.tireCompound} Compound • ${entry.totalLaps} ${
              entry.totalLaps === 1 ? 'Lap' : 'Laps'
            } (${formatDistanceKm(entry.distanceDrivenMeters)})
          </p>
        </div>
        <div class="postrace-kpis">
          <div class="mini-kpi">
            <span>TOTAL TIME</span>
            <strong>${formatLapTime(entry.totalRaceTimeMs)}</strong>
          </div>
          <div class="mini-kpi">
            <span>BEST LAP</span>
            <strong class="purple-txt">${formatLapTime(entry.bestLapMs)}</strong>
          </div>
          <div class="mini-kpi">
            <span>TOP SPEED</span>
            <strong>${entry.topSpeedKmh ? `${Math.round(entry.topSpeedKmh)} km/h` : '--'}</strong>
          </div>
        </div>
      </div>

      <div class="lap-breakdown-bar">
        <span class="section-mini-label">YOUR LAP SPLITS</span>
        <div class="lap-chips-wrap">${lapPillsHtml}</div>
      </div>

      <div class="table-scroll-wrap postrace-table-wrap">
        <table class="f1-table">
          <thead>
            <tr>
              <th>POS</th>
              <th>DRIVER</th>
              <th>TEAM</th>
              <th>TIRE</th>
              <th>BEST LAP</th>
              <th>TIME / GAP</th>
            </tr>
          </thead>
          <tbody>${standingsRowsHtml}</tbody>
        </table>
      </div>
    `;

    this.showScreen('POST_RACE');
  }

  private bindNavigationButtons(): void {
    // Main Menu Primary Actions
    document.getElementById('btn-main-start-race')!.addEventListener('click', () => {
      this.callbacks.onStartSoloRace(this.currentSettings);
    });

    document.getElementById('btn-main-ai-race')!.addEventListener('click', () => {
      this.showScreen('AI_SETUP');
    });

    document.getElementById('btn-main-history')!.addEventListener('click', () => {
      this.showScreen('HISTORY');
    });

    document.getElementById('btn-main-records')!.addEventListener('click', () => {
      this.showScreen('RECORDS');
    });

    document.getElementById('btn-main-settings')!.addEventListener('click', () => {
      this.showScreen('SETTINGS');
    });

    // Launch AI Race from AI Setup Screen
    document.getElementById('btn-launch-ai-race')!.addEventListener('click', () => {
      this.callbacks.onStartAiRace(this.currentSettings);
    });

    // All "Back to Main Menu" buttons across submenus, Pause, and Post-Race
    document.querySelectorAll<HTMLButtonElement>('[data-action="back-to-main"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const fromActiveSession =
          this.currentScreen === 'PAUSED' || this.currentScreen === 'POST_RACE';
        this.closeModals();
        this.showScreen('MAIN');
        if (fromActiveSession) {
          this.callbacks.onExitToMainMenu();
        }
      });
    });

    // Pause Screen Buttons
    document.getElementById('btn-pause-resume')!.addEventListener('click', () => {
      this.callbacks.onResumeRace();
    });

    document.getElementById('btn-pause-restart')!.addEventListener('click', () => {
      this.callbacks.onRestartCurrentRace();
    });

    // Post-Race "Race Again" Button
    document.getElementById('btn-postrace-again')!.addEventListener('click', () => {
      if (this.lastCompletedMode === 'AI_RACE') {
        this.callbacks.onStartAiRace(this.currentSettings);
      } else {
        this.callbacks.onStartSoloRace(this.currentSettings);
      }
    });

    // HUD [ESC] Menu button
    const hudMenuBtn = document.getElementById('hud-menu-btn');
    if (hudMenuBtn) {
      hudMenuBtn.addEventListener('click', () => {
        if (this.currentScreen === 'HIDDEN') {
          this.showScreen('PAUSED');
        }
        (hudMenuBtn as HTMLButtonElement).blur();
      });
    }
  }

  private bindSettingsAndAiControls(): void {
    // Control Mode Switcher (HUD, Main Menu, AI Setup & Settings)
    document.querySelectorAll<HTMLButtonElement>('[data-select-control-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.selectControlMode as ControlMode;
        if (mode === 'KEYBOARD' || mode === 'MOBILE' || mode === 'GAMEPAD') {
          this.applySettingUpdate({ controlMode: mode });
          btn.blur();
        }
      });
    });

    // Car Selection Cards (present in both AI Setup & Settings)
    document.querySelectorAll<HTMLButtonElement>('[data-select-car]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const carId = btn.dataset.selectCar as PlayerCarId;
        if (carId && PLAYER_CAR_SPECS[carId]) {
          this.applySettingUpdate({ selectedCar: carId });
        }
      });
    });

    // Tire Compound Selection Buttons
    document.querySelectorAll<HTMLButtonElement>('[data-select-compound]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const comp = btn.dataset.selectCompound as TireCompoundId;
        if (comp && TIRE_COMPOUNDS[comp]) {
          this.applySettingUpdate({ tireCompound: comp });
        }
      });
    });

    // AI Difficulty Selection Buttons
    document.querySelectorAll<HTMLButtonElement>('[data-select-difficulty]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const diff = btn.dataset.selectDifficulty as AIDifficulty;
        if (diff) {
          this.applySettingUpdate({ aiDifficulty: diff });
        }
      });
    });

    // Race Laps Range Inputs
    document.querySelectorAll<HTMLInputElement>('.input-race-laps').forEach((input) => {
      input.addEventListener('input', () => {
        const laps = Math.max(1, Math.min(15, Number(input.value) || 3));
        this.applySettingUpdate({ raceLaps: laps });
      });
    });

    // AI Opponent Count Range Inputs
    document.querySelectorAll<HTMLInputElement>('.input-ai-count').forEach((input) => {
      input.addEventListener('input', () => {
        const count = Math.max(1, Math.min(9, Number(input.value) || 5));
        this.applySettingUpdate({ aiCount: count });
      });
    });

    // Toggle Switches in Settings
    document.getElementById('toggle-auto-gearbox')!.addEventListener('click', () => {
      this.applySettingUpdate({ autoGearbox: !this.settings.autoGearbox });
    });

    document.getElementById('toggle-engine-sound')!.addEventListener('click', () => {
      this.applySettingUpdate({ soundMuted: !this.settings.soundMuted });
    });

    document.getElementById('toggle-ghost-car')!.addEventListener('click', () => {
      this.applySettingUpdate({ ghostEnabled: !this.settings.ghostEnabled });
    });

    document.getElementById('toggle-racing-line')!.addEventListener('click', () => {
      this.applySettingUpdate({ racingLineEnabled: !this.settings.racingLineEnabled });
    });
  }

  private bindModals(): void {
    // Clear Race History trigger -> opens custom confirmation dialog
    document.getElementById('btn-open-clear-confirm')!.addEventListener('click', () => {
      this.confirmClearModalEl.classList.remove('hidden');
    });

    document.getElementById('btn-cancel-clear-history')!.addEventListener('click', () => {
      this.confirmClearModalEl.classList.add('hidden');
    });

    document.getElementById('btn-confirm-clear-history')!.addEventListener('click', () => {
      RaceStorage.clearAllHistoryAndRecords();
      this.confirmClearModalEl.classList.add('hidden');
      this.callbacks.onHistoryCleared();
      this.renderHistoryTable();
      this.renderPersonalRecords();
      this.refreshMainSummary();
    });

    document.getElementById('btn-close-detail-modal')!.addEventListener('click', () => {
      this.detailModalEl.classList.add('hidden');
    });

    // Close modals when clicking backdrop
    this.detailModalEl.addEventListener('click', (e) => {
      if (e.target === this.detailModalEl) this.detailModalEl.classList.add('hidden');
    });
    this.confirmClearModalEl.addEventListener('click', (e) => {
      if (e.target === this.confirmClearModalEl) this.confirmClearModalEl.classList.add('hidden');
    });
  }

  private closeModals(): void {
    this.detailModalEl.classList.add('hidden');
    this.confirmClearModalEl.classList.add('hidden');
  }

  private applySettingUpdate(patch: Partial<GameSettings>): void {
    this.settings = { ...this.settings, ...patch };
    RaceStorage.saveSettings(this.settings);
    this.syncControlsFromSettings();
    this.callbacks.onSettingsChanged(this.currentSettings);
  }

  private syncControlsFromSettings(): void {
    const s = this.settings;

    document.querySelectorAll<HTMLButtonElement>('[data-select-control-mode]').forEach((btn) => {
      btn.classList.toggle('selected', btn.dataset.selectControlMode === s.controlMode);
    });

    document.querySelectorAll<HTMLButtonElement>('[data-select-car]').forEach((btn) => {
      btn.classList.toggle('selected', btn.dataset.selectCar === s.selectedCar);
    });

    document.querySelectorAll<HTMLButtonElement>('[data-select-compound]').forEach((btn) => {
      btn.classList.toggle('selected', btn.dataset.selectCompound === s.tireCompound);
    });

    document.querySelectorAll<HTMLButtonElement>('[data-select-difficulty]').forEach((btn) => {
      btn.classList.toggle('selected', btn.dataset.selectDifficulty === s.aiDifficulty);
    });

    document.querySelectorAll<HTMLInputElement>('.input-race-laps').forEach((input) => {
      input.value = String(s.raceLaps);
    });
    document.querySelectorAll<HTMLElement>('.label-race-laps').forEach((el) => {
      el.textContent = `${s.raceLaps} ${s.raceLaps === 1 ? 'LAP' : 'LAPS'}`;
    });

    document.querySelectorAll<HTMLInputElement>('.input-ai-count').forEach((input) => {
      input.value = String(s.aiCount);
    });
    document.querySelectorAll<HTMLElement>('.label-ai-count').forEach((el) => {
      el.textContent = `${s.aiCount} AI ${s.aiCount === 1 ? 'OPPONENT' : 'OPPONENTS'} (${s.aiCount + 1}-CAR GRID)`;
    });

    // Update AI Rival Roster Preview in AI Race Setup
    const rosterEl = document.getElementById('ai-roster-preview');
    if (rosterEl) {
      const activeRivals = AI_DRIVER_ROSTER.slice(0, s.aiCount);
      rosterEl.innerHTML = activeRivals
        .map(
          (r) => `
          <div class="rival-chip">
            <span class="team-dot" style="background:${r.primaryHex}"></span>
            <strong>${r.code}</strong>
            <span class="muted-sub">${r.carId}</span>
            <span class="style-tag style-${r.style.toLowerCase()}">${r.style}</span>
          </div>
        `
        )
        .join('');
    }

    // Update live CAR_PRESETS technical spec readouts
    const preset = CAR_PRESETS[s.selectedCar];
    const specSummaryHtml = `Mass: <strong>${preset.mass} kg</strong> • Top/DRS: <strong>${preset.maxSpeed}/${preset.drsMaxSpeed} km/h</strong> • Downforce: <strong>${preset.downforceCoeff.toFixed(2)}</strong> • Drag: <strong>${preset.dragCoeff.toFixed(2)} (-${Math.round(preset.drsReduction * 100)}% DRS)</strong> • Tire Wear: <strong>${preset.tireWearMultiplier.toFixed(2)}x</strong>`;
    document.querySelectorAll<HTMLElement>('.car-preset-specs').forEach((el) => {
      el.innerHTML = specSummaryHtml;
    });

    // Settings boolean buttons
    const setToggleBtn = (id: string, active: boolean, onText: string, offText: string) => {
      const btn = document.getElementById(id);
      if (!btn) return;
      btn.textContent = active ? onText : offText;
      btn.classList.toggle('selected', active);
    };

    setToggleBtn('toggle-auto-gearbox', s.autoGearbox, 'AUTOMATIC (8-SPEED)', 'MANUAL [Q / E]');
    setToggleBtn('toggle-engine-sound', !s.soundMuted, 'ENABLED (V6 HYBRID)', 'MUTED');
    setToggleBtn('toggle-ghost-car', s.ghostEnabled, 'ENABLED', 'HIDDEN');
    setToggleBtn('toggle-racing-line', s.racingLineEnabled, 'DYNAMIC 3D LINE ON', 'OFF');

    this.refreshControlStatusLines();
    this.refreshMainSummary();
  }

  private refreshControlStatusLines(): void {
    const mode = this.settings.controlMode;
    let text = '';
    let isGreen = false;

    if (mode === 'KEYBOARD') {
      text = 'Đang chọn: PC (Bàn phím) — W/S hoặc ↑/↓ Ga & Phanh • A/D hoặc ←/→ Lái • Space: DRS • C: Camera • R: Reset.';
    } else if (mode === 'MOBILE') {
      text = 'Đang chọn: Mobile (Cảm ứng) — Joystick Analog góc trái bẻ lái mượt (-1..+1) • Cụm nút phải: Ga, Phanh, DRS, Đổi Cam, Reset.';
    } else if (this.gamepadConnected) {
      isGreen = true;
      text = `🎮 Tay cầm đã kết nối (${this.gamepadLabel}) — Cần trái: Lái • RT/LT: Ga/Phanh • A/R1: DRS • Y: Camera • X: Reset.`;
    } else {
      text = '🎮 Đang chọn: Tay cầm — Hãy cắm tay cầm Xbox/PS/Bluetooth và bấm nút bất kỳ để nhận tín hiệu.';
    }

    document.querySelectorAll<HTMLElement>('.menu-gamepad-status').forEach((el) => {
      el.textContent = text;
      el.classList.toggle('connected', isGreen);
    });
  }

  private refreshMainSummary(): void {
    const car = PLAYER_CAR_SPECS[this.settings.selectedCar];
    const comp = TIRE_COMPOUNDS[this.settings.tireCompound];
    const records = RaceStorage.computePersonalRecords();
    const pbText =
      records.fastestLapMs !== null ? `PB ${formatLapTime(records.fastestLapMs)}` : 'NO RECORD YET';
    const ctrlLabel =
      this.settings.controlMode === 'MOBILE'
        ? 'Mobile Touch'
        : this.settings.controlMode === 'GAMEPAD'
          ? 'Gamepad'
          : 'PC Keyboard';

    this.mainSummaryEl.innerHTML = `
      <span><strong>CAR:</strong> ${escapeHtml(car.name)}</span>
      <span class="sep">•</span>
      <span><strong>TIRE:</strong> ${escapeHtml(comp.name)}</span>
      <span class="sep">•</span>
      <span><strong>CONTROL:</strong> ${ctrlLabel}</span>
      <span class="sep">•</span>
      <span><strong>DISTANCE:</strong> ${this.settings.raceLaps} ${
        this.settings.raceLaps === 1 ? 'Lap' : 'Laps'
      } @ Monza</span>
      <span class="sep">•</span>
      <span class="purple-txt"><strong>${pbText}</strong></span>
    `;
  }

  private renderHistoryTable(): void {
    const history = RaceStorage.loadHistory();
    const tbody = document.getElementById('history-table-body')!;
    const emptyEl = document.getElementById('history-empty-state')!;
    const tableWrap = document.getElementById('history-table-wrap')!;
    const clearBtn = document.getElementById('btn-open-clear-confirm') as HTMLButtonElement;

    clearBtn.disabled = history.length === 0;

    if (history.length === 0) {
      tbody.innerHTML = '';
      tableWrap.classList.add('hidden');
      emptyEl.classList.remove('hidden');
      return;
    }

    emptyEl.classList.add('hidden');
    tableWrap.classList.remove('hidden');

    tbody.innerHTML = history
      .map(
        (race) => `
        <tr>
          <td class="muted-sub">${escapeHtml(formatDateShort(race.dateIso))}</td>
          <td>
            <span class="mode-pill ${race.mode === 'AI_RACE' ? 'mode-ai' : 'mode-solo'}">
              ${race.mode === 'AI_RACE' ? `AI (${race.difficulty})` : 'SOLO'}
            </span>
          </td>
          <td>${escapeHtml(race.trackName)}</td>
          <td>${escapeHtml(race.carName)}</td>
          <td><span class="tire-pill tire-${race.tireCompound.toLowerCase()}">${race.tireCompound}</span></td>
          <td class="pos-cell">P${race.finishingPosition} <span class="muted-sub">/ ${race.gridSize}</span></td>
          <td>${race.totalLaps}</td>
          <td class="purple-txt">${formatLapTime(race.bestLapMs)}</td>
          <td class="time-cell">${formatLapTime(race.totalRaceTimeMs)}</td>
          <td>
            <button type="button" class="table-action-btn" data-view-race-id="${escapeHtml(race.id)}">
              Details
            </button>
          </td>
        </tr>
      `
      )
      .join('');

    tbody.querySelectorAll<HTMLButtonElement>('[data-view-race-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.viewRaceId;
        const match = history.find((h) => h.id === id);
        if (match) this.openRaceDetailModal(match);
      });
    });
  }

  private openRaceDetailModal(entry: RaceHistoryEntry): void {
    const lapsListHtml =
      entry.lapTimesMs.length > 0
        ? entry.lapTimesMs
            .map((ms, i) => {
              const isBest = entry.bestLapMs !== null && Math.abs(ms - entry.bestLapMs) <= 1;
              return `<span class="lap-chip ${isBest ? 'best' : ''}">Lap ${i + 1}: ${formatLapTime(ms)}</span>`;
            })
            .join('')
        : '<span class="muted-sub">No individual lap splits recorded</span>';

    const standingsHtml = entry.standings
      .map((s) => {
        const leaderMs = entry.standings[0]?.totalTimeMs ?? s.totalTimeMs;
        const gapMs = Math.max(0, s.totalTimeMs - leaderMs);
        const gapStr =
          s.position === 1 ? formatLapTime(s.totalTimeMs) : `+${(gapMs / 1000).toFixed(3)}s`;
        return `
          <tr class="${s.isPlayer ? 'player-row' : ''}">
            <td class="pos-cell">P${s.position}</td>
            <td>
              <span class="team-dot" style="background:${escapeHtml(s.teamColor)}"></span>
              <strong>${escapeHtml(s.driverCode)}</strong> ${escapeHtml(s.driverName)}
            </td>
            <td>${escapeHtml(s.teamName)}</td>
            <td><span class="tire-pill tire-${s.tireCompound.toLowerCase()}">${s.tireCompound}</span></td>
            <td>${formatLapTime(s.bestLapMs)}</td>
            <td class="time-cell">${gapStr}</td>
          </tr>
        `;
      })
      .join('');

    this.detailModalBodyEl.innerHTML = `
      <div class="detail-header-grid">
        <div>
          <div class="eyebrow-tag">${escapeHtml(formatDateShort(entry.dateIso))}</div>
          <h3>${escapeHtml(entry.trackName)}</h3>
          <p class="muted-sub">
            ${entry.mode === 'AI_RACE' ? `AI Grand Prix (${entry.difficulty} • ${entry.aiCount} AI)` : 'Solo Race'}
            • ${escapeHtml(entry.carName)} • ${entry.tireCompound} Tires
          </p>
        </div>
        <div class="detail-summary-pills">
          <div class="mini-kpi"><span>FINISH</span><strong>P${entry.finishingPosition} / ${entry.gridSize}</strong></div>
          <div class="mini-kpi"><span>BEST LAP</span><strong class="purple-txt">${formatLapTime(entry.bestLapMs)}</strong></div>
          <div class="mini-kpi"><span>TOTAL TIME</span><strong>${formatLapTime(entry.totalRaceTimeMs)}</strong></div>
          <div class="mini-kpi"><span>DISTANCE</span><strong>${formatDistanceKm(entry.distanceDrivenMeters)}</strong></div>
        </div>
      </div>

      <div class="lap-breakdown-bar">
        <span class="section-mini-label">PLAYER LAP TIMES (${entry.totalLaps} LAPS)</span>
        <div class="lap-chips-wrap">${lapsListHtml}</div>
      </div>

      <div class="table-scroll-wrap modal-table-wrap">
        <table class="f1-table">
          <thead>
            <tr>
              <th>POS</th>
              <th>DRIVER</th>
              <th>TEAM</th>
              <th>TIRE</th>
              <th>BEST LAP</th>
              <th>TIME / GAP</th>
            </tr>
          </thead>
          <tbody>${standingsHtml}</tbody>
        </table>
      </div>
    `;

    this.detailModalEl.classList.remove('hidden');
  }

  private renderPersonalRecords(): void {
    const rec = RaceStorage.computePersonalRecords();
    const ghostRec = RaceStorage.loadGhostRecord('monza');

    // Include Ghost PB lap if faster or if player set a valid Time Attack lap before completing a full race
    const overallFastestMs =
      rec.fastestLapMs !== null && ghostRec
        ? Math.min(rec.fastestLapMs, ghostRec.lapTimeMs)
        : (rec.fastestLapMs ?? ghostRec?.lapTimeMs ?? null);

    document.getElementById('rec-fastest-lap')!.textContent = formatLapTime(overallFastestMs);
    document.getElementById('rec-fastest-sub')!.textContent = rec.fastestLapCar
      ? `${rec.fastestLapCar} (${rec.fastestLapCompound})`
      : ghostRec
        ? `Time Attack Ghost (${ghostRec.compound})`
        : 'Complete a race or valid lap';

    document.getElementById('rec-best-result')!.textContent = ordinalPosition(rec.bestRaceResult);
    document.getElementById('rec-best-result-sub')!.textContent =
      rec.bestAiRaceResult !== null
        ? `Best vs AI: P${rec.bestAiRaceResult}`
        : rec.bestRaceResult !== null
          ? 'Solo Race Finish'
          : 'No races finished yet';

    document.getElementById('rec-total-races')!.textContent = String(rec.totalRacesCompleted);
    document.getElementById('rec-total-distance')!.textContent = formatDistanceKm(
      rec.totalDistanceMeters
    );
    document.getElementById('rec-avg-finish')!.textContent =
      rec.averageFinishingPosition !== null
        ? `P${rec.averageFinishingPosition.toFixed(2)}`
        : '--';

    // Circuit Personal Records Table
    const circuitsContainer = document.getElementById('circuit-records-body')!;
    const monzaRec = rec.circuits['monza'];
    const monzaBestLap =
      monzaRec?.fastestLapMs !== null && monzaRec?.fastestLapMs !== undefined && ghostRec
        ? Math.min(monzaRec.fastestLapMs, ghostRec.lapTimeMs)
        : (monzaRec?.fastestLapMs ?? ghostRec?.lapTimeMs ?? null);

    circuitsContainer.innerHTML = `
      <tr>
        <td>
          <strong>Autodromo Nazionale Monza</strong>
          <div class="muted-sub">Temple of Speed • 5.793 km GP Layout</div>
        </td>
        <td class="purple-txt"><strong>${formatLapTime(monzaBestLap)}</strong></td>
        <td>${monzaRec?.fastestLapCar ? escapeHtml(monzaRec.fastestLapCar) : ghostRec ? 'McLaren MCL39 (2025)' : '--'}</td>
        <td>${
          monzaRec?.fastestLapCompound
            ? `<span class="tire-pill tire-${monzaRec.fastestLapCompound.toLowerCase()}">${monzaRec.fastestLapCompound}</span>`
            : ghostRec
              ? `<span class="tire-pill tire-${ghostRec.compound.toLowerCase()}">${ghostRec.compound}</span>`
              : '--'
        }</td>
        <td class="pos-cell">${ordinalPosition(monzaRec?.bestFinishPosition ?? null)}</td>
        <td>${monzaRec?.bestAiFinishPosition ? `P${monzaRec.bestAiFinishPosition}` : '--'}</td>
        <td>${monzaRec?.topSpeedKmh ? `${Math.round(monzaRec.topSpeedKmh)} km/h` : '--'}</td>
        <td>${monzaRec?.racesCompleted ?? 0}</td>
        <td>${formatDistanceKm(monzaRec?.distanceDrivenMeters ?? 0)}</td>
      </tr>
    `;
  }
}
