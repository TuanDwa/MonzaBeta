import { TIRE_COMPOUNDS } from '../physics/TireModel';
import { PLAYER_CAR_SPECS } from '../storage/RaceStorage';
import {
  CameraMode,
  CarState,
  ControlMode,
  LapTimingState,
  SectorColor,
  TireCompoundId,
  TrackData,
} from '../types';

export function formatLapTime(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return '--:--.---';
  const clamped = Math.max(0, Math.round(ms));
  const minutes = Math.floor(clamped / 60_000);
  const seconds = Math.floor((clamped % 60_000) / 1_000);
  const millis = clamped % 1_000;
  return `${minutes}:${String(seconds).padStart(2, '0')}.${String(millis).padStart(3, '0')}`;
}

export function formatSectorTime(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms) || ms <= 0) return '--.---';
  return (ms / 1_000).toFixed(3);
}

export class TelemetryHUD {
  private readonly speedEl: HTMLElement;
  private readonly rpmTextEl: HTMLElement;
  private readonly rpmFillEl: HTMLElement;
  private readonly rpmLedEls: HTMLElement[] = [];
  private readonly gearEl: HTMLElement;
  private readonly gearboxModeEl: HTMLElement;
  private readonly thrFillEl: HTMLElement;
  private readonly brkFillEl: HTMLElement;
  private readonly drsPillEl: HTMLElement;
  private readonly lockupPillEl: HTMLElement;

  private readonly modeTitleEl: HTMLElement;
  private readonly posBadgeEl: HTMLElement;
  private readonly lapLabelEl: HTMLElement;
  private readonly deltaPillEl: HTMLElement;
  private readonly currentLapEl: HTMLElement;
  private readonly bestLapEl: HTMLElement;
  private readonly ghostRowEl: HTMLElement;
  private readonly ghostStatusEl: HTMLElement;
  private readonly lastLapEl: HTMLElement;
  private readonly poleLapEl: HTMLElement;
  private readonly speedTrapEl: HTMLElement;
  private readonly limitsCountEl: HTMLElement;
  private readonly stewardBannerEl: HTMLElement;
  private readonly startLightsBannerEl: HTMLElement;
  private readonly startLightBulbEls: HTMLElement[] = [];
  private readonly startLightsTextEl: HTMLElement;
  private readonly leaderboardCardEl: HTMLElement;
  private readonly leaderboardBodyEl: HTMLElement;
  private lastLeaderboardRenderTime = 0;

  private readonly sectorBoxEls: [HTMLElement, HTMLElement, HTMLElement];
  private readonly sectorTimeEls: [HTMLElement, HTMLElement, HTMLElement];

  private readonly compoundNameEl: HTMLElement;
  private readonly thermalBadgeEl: HTMLElement;
  private readonly compoundBadgeEl: HTMLElement;
  private readonly tireWearPctEl: HTMLElement;
  private readonly tireWearFillEl: HTMLElement;
  private readonly tireTempEl: HTMLElement;
  private readonly tireGripEl: HTMLElement;
  private readonly downforceEl: HTMLElement;
  private readonly surfaceEl: HTMLElement;
  private readonly camLabelEl: HTMLElement;
  private readonly audioBtnEl: HTMLButtonElement;
  private readonly ghostBtnEl: HTMLButtonElement;
  private readonly lineBtnEl: HTMLButtonElement;
  private readonly hudVisBtnEl: HTMLButtonElement;
  private readonly hudOverlayEl: HTMLElement;
  private readonly hintKeyboardEl: HTMLElement;
  private readonly hintMobileEl: HTMLElement;
  private readonly hintGamepadEl: HTMLElement;
  private readonly hudGamepadStatusEl: HTMLElement;
  private hudPanelsVisible = true;
  private readonly compoundButtons: NodeListOf<HTMLButtonElement>;

  private readonly mapCanvas: HTMLCanvasElement;
  private readonly mapCtx: CanvasRenderingContext2D;
  private readonly staticTrackCanvas: HTMLCanvasElement;
  private mapMinX = 0;
  private mapMinZ = 0;
  private mapScale = 1;
  private mapOffsetX = 0;
  private mapOffsetY = 0;

  constructor(
    track: TrackData,
    poleLapTargetMs: number,
    onSelectCompound: (compound: TireCompoundId) => void,
    onToggleAudio: () => boolean,
    onToggleGhost: () => boolean,
    onToggleRacingLine: () => boolean
  ) {
    this.speedEl = document.getElementById('hud-speed')!;
    this.rpmTextEl = document.getElementById('hud-rpm-text')!;
    this.rpmFillEl = document.getElementById('hud-rpm-fill')!;
    this.gearEl = document.getElementById('hud-gear')!;
    this.gearboxModeEl = document.getElementById('hud-gearbox-mode')!;
    this.thrFillEl = document.getElementById('hud-thr-fill')!;
    this.brkFillEl = document.getElementById('hud-brk-fill')!;
    this.drsPillEl = document.getElementById('hud-drs-pill')!;
    this.lockupPillEl = document.getElementById('hud-lockup-pill')!;

    this.modeTitleEl = document.getElementById('hud-mode-subtitle')!;
    this.posBadgeEl = document.getElementById('hud-pos-badge')!;
    this.lapLabelEl = document.getElementById('hud-lap-label')!;
    this.deltaPillEl = document.getElementById('hud-delta-pill')!;
    this.currentLapEl = document.getElementById('hud-current-lap')!;
    this.bestLapEl = document.getElementById('hud-best-lap')!;
    this.ghostRowEl = document.getElementById('hud-ghost-row')!;
    this.ghostStatusEl = document.getElementById('hud-ghost-status')!;
    this.lastLapEl = document.getElementById('hud-last-lap')!;
    this.poleLapEl = document.getElementById('hud-pole-lap')!;
    this.speedTrapEl = document.getElementById('hud-speed-trap')!;
    this.limitsCountEl = document.getElementById('hud-limits-count')!;
    this.stewardBannerEl = document.getElementById('steward-banner')!;

    this.startLightsBannerEl = document.getElementById('start-lights-banner')!;
    this.startLightsTextEl = document.getElementById('start-lights-text')!;
    for (let i = 0; i < 5; i++) {
      this.startLightBulbEls.push(document.getElementById(`gantry-light-${i}`)!);
    }

    this.leaderboardCardEl = document.getElementById('hud-leaderboard-card')!;
    this.leaderboardBodyEl = document.getElementById('hud-leaderboard-body')!;

    this.sectorBoxEls = [
      document.getElementById('sector-box-0')!,
      document.getElementById('sector-box-1')!,
      document.getElementById('sector-box-2')!,
    ];
    this.sectorTimeEls = [
      document.getElementById('sector-time-0')!,
      document.getElementById('sector-time-1')!,
      document.getElementById('sector-time-2')!,
    ];

    this.compoundNameEl = document.getElementById('hud-compound-name')!;
    this.thermalBadgeEl = document.getElementById('hud-thermal-badge')!;
    this.compoundBadgeEl = document.getElementById('hud-compound-badge')!;
    this.tireWearPctEl = document.getElementById('hud-tire-wear-pct')!;
    this.tireWearFillEl = document.getElementById('hud-tire-wear-fill')!;
    this.tireTempEl = document.getElementById('hud-tire-temp')!;
    this.tireGripEl = document.getElementById('hud-tire-grip')!;
    this.downforceEl = document.getElementById('hud-downforce')!;
    this.surfaceEl = document.getElementById('hud-surface')!;
    this.camLabelEl = document.getElementById('hud-cam-label')!;
    this.audioBtnEl = document.getElementById('hud-audio-btn') as HTMLButtonElement;
    this.ghostBtnEl = document.getElementById('hud-ghost-btn') as HTMLButtonElement;
    this.lineBtnEl = document.getElementById('hud-line-btn') as HTMLButtonElement;
    this.hudVisBtnEl = document.getElementById('hud-visibility-btn') as HTMLButtonElement;
    this.hudOverlayEl = document.getElementById('hud-overlay')!;
    this.hintKeyboardEl = document.getElementById('hud-hint-keyboard')!;
    this.hintMobileEl = document.getElementById('hud-hint-mobile')!;
    this.hintGamepadEl = document.getElementById('hud-hint-gamepad')!;
    this.hudGamepadStatusEl = document.getElementById('hud-gamepad-status')!;

    const ledsContainer = document.getElementById('hud-rpm-leds')!;
    ledsContainer.innerHTML = '';
    for (let i = 0; i < 15; i++) {
      const led = document.createElement('div');
      led.className = 'rpm-led';
      ledsContainer.appendChild(led);
      this.rpmLedEls.push(led);
    }

    this.poleLapEl.textContent = formatLapTime(poleLapTargetMs);

    this.compoundButtons = document.querySelectorAll<HTMLButtonElement>('.compound-btn');
    this.compoundButtons.forEach((btn) => {
      btn.addEventListener('click', () => {
        const comp = btn.dataset.compound as TireCompoundId | undefined;
        if (comp) {
          onSelectCompound(comp);
          btn.blur();
        }
      });
    });

    this.audioBtnEl.addEventListener('click', () => {
      const muted = onToggleAudio();
      this.syncAudioButton(muted);
      this.audioBtnEl.blur();
    });

    this.ghostBtnEl.addEventListener('click', () => {
      const enabled = onToggleGhost();
      this.syncGhostButton(enabled);
      this.ghostBtnEl.blur();
    });

    this.lineBtnEl.addEventListener('click', () => {
      const enabled = onToggleRacingLine();
      this.syncLineButton(enabled);
      this.lineBtnEl.blur();
    });

    this.hudVisBtnEl.addEventListener('click', () => {
      this.toggleHudPanels();
      this.hudVisBtnEl.blur();
    });

    this.mapCanvas = document.getElementById('minimap-canvas') as HTMLCanvasElement;
    this.mapCtx = this.mapCanvas.getContext('2d')!;
    this.staticTrackCanvas = document.createElement('canvas');
    this.staticTrackCanvas.width = this.mapCanvas.width;
    this.staticTrackCanvas.height = this.mapCanvas.height;
    this.prerenderMonzaMap(track);
  }

  public syncAudioButton(isMuted: boolean): void {
    this.audioBtnEl.textContent = isMuted ? '[V] MUTE' : '[V] SOUND';
    this.audioBtnEl.classList.toggle('off', isMuted);
  }

  public syncGhostButton(isEnabled: boolean): void {
    this.ghostBtnEl.textContent = isEnabled ? '[G] GHOST' : '[G] OFF';
    this.ghostBtnEl.classList.toggle('off', !isEnabled);
  }

  public syncLineButton(isEnabled: boolean): void {
    this.lineBtnEl.textContent = isEnabled ? '[L] LINE' : '[L] OFF';
    this.lineBtnEl.classList.toggle('off', !isEnabled);
  }

  public syncControlMode(
    mode: ControlMode,
    gamepadConnected = false,
    gamepadLabel = ''
  ): void {
    this.hintKeyboardEl.classList.toggle('hidden', mode !== 'KEYBOARD');
    this.hintMobileEl.classList.toggle('hidden', mode !== 'MOBILE');
    this.hintGamepadEl.classList.toggle('hidden', mode !== 'GAMEPAD');
    this.hudOverlayEl.classList.toggle('mobile-controls-active', mode === 'MOBILE');

    this.hudGamepadStatusEl.classList.toggle('connected', gamepadConnected);
    this.hudGamepadStatusEl.textContent = gamepadConnected
      ? `🎮 Đã kết nối: ${gamepadLabel}`
      : '🎮 Bấm nút bất kỳ trên tay cầm...';
  }

  public toggleHudPanels(): boolean {
    this.hudPanelsVisible = !this.hudPanelsVisible;
    this.hudOverlayEl.classList.toggle('hud-panels-hidden', !this.hudPanelsVisible);
    this.hudVisBtnEl.textContent = this.hudPanelsVisible ? '[H] HIDE HUD' : '[H] SHOW HUD';
    return this.hudPanelsVisible;
  }

  public updateStartGantryLights(visible: boolean, redCount: number, isGreenGo: boolean, label: string): void {
    this.startLightsBannerEl.classList.toggle('hidden', !visible);
    if (!visible) return;

    for (let i = 0; i < 5; i++) {
      const bulb = this.startLightBulbEls[i];
      if (isGreenGo) {
        bulb.className = 'gantry-bulb go-green';
      } else if (i < redCount) {
        bulb.className = 'gantry-bulb lit-red';
      } else {
        bulb.className = 'gantry-bulb';
      }
    }
    this.startLightsTextEl.textContent = label;
  }

  private prerenderMonzaMap(track: TrackData): void {
    const nodes = track.nodes;
    const turns = track.turns ?? [];
    const drsDetectionIndices = track.drsDetectionIndices ?? [];
    const speedTrapNodeIndex = track.speedTrapNodeIndex ?? 0;
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;

    for (const n of nodes) {
      if (n.position.x < minX) minX = n.position.x;
      if (n.position.x > maxX) maxX = n.position.x;
      if (n.position.z < minZ) minZ = n.position.z;
      if (n.position.z > maxZ) maxZ = n.position.z;
    }

    const pad = 16;
    const w = this.staticTrackCanvas.width - pad * 2;
    const h = this.staticTrackCanvas.height - pad * 2;
    const spanX = Math.max(1, maxX - minX);
    const spanZ = Math.max(1, maxZ - minZ);

    this.mapScale = Math.min(w / spanX, h / spanZ);
    this.mapMinX = minX;
    this.mapMinZ = minZ;
    this.mapOffsetX = pad + (w - spanX * this.mapScale) * 0.5;
    this.mapOffsetY = pad + (h - spanZ * this.mapScale) * 0.5;

    const ctx = this.staticTrackCanvas.getContext('2d')!;
    ctx.clearRect(0, 0, this.staticTrackCanvas.width, this.staticTrackCanvas.height);

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 6.5;
    ctx.strokeStyle = '#141821';
    ctx.beginPath();
    nodes.forEach((n, idx) => {
      const px = this.worldToMapX(n.position.x);
      const py = this.worldToMapY(n.position.z);
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.closePath();
    ctx.stroke();

    const secColors = ['#ef4444', '#00b4ff', '#ffd600'];
    ctx.lineWidth = 2.4;
    for (let i = 0; i < nodes.length; i++) {
      const curr = nodes[i];
      const next = nodes[(i + 1) % nodes.length];
      ctx.strokeStyle = secColors[curr.sector];
      ctx.beginPath();
      ctx.moveTo(this.worldToMapX(curr.position.x), this.worldToMapY(curr.position.z));
      ctx.lineTo(this.worldToMapX(next.position.x), this.worldToMapY(next.position.z));
      ctx.stroke();
    }

    ctx.lineWidth = 2.0;
    ctx.strokeStyle = '#00e676';
    ctx.setLineDash([2.5, 2.5]);
    ctx.beginPath();
    for (let i = 0; i < nodes.length; i++) {
      const curr = nodes[i];
      const next = nodes[(i + 1) % nodes.length];
      if (!curr.isDrsZone) continue;
      const offX = curr.normal.x * -24;
      const offZ = curr.normal.z * -24;
      ctx.moveTo(this.worldToMapX(curr.position.x + offX), this.worldToMapY(curr.position.z + offZ));
      ctx.lineTo(this.worldToMapX(next.position.x + offX), this.worldToMapY(next.position.z + offZ));
    }
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.fillStyle = '#00e676';
    for (const detIdx of drsDetectionIndices) {
      const dn = nodes[detIdx];
      ctx.beginPath();
      ctx.arc(this.worldToMapX(dn.position.x), this.worldToMapY(dn.position.z), 3.3, 0, Math.PI * 2);
      ctx.fill();
    }

    const trapNode = nodes[speedTrapNodeIndex];
    ctx.fillStyle = '#ff00bf';
    ctx.beginPath();
    ctx.arc(
      this.worldToMapX(trapNode.position.x),
      this.worldToMapY(trapNode.position.z),
      3.5,
      0,
      Math.PI * 2
    );
    ctx.fill();

    const sf = nodes[0];
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(this.worldToMapX(sf.position.x) - 2, this.worldToMapY(sf.position.z) - 5, 4, 10);

    ctx.font = '800 8px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const t of turns) {
      const tx = this.worldToMapX(t.position.x);
      const ty = this.worldToMapY(t.position.z) - 8;
      ctx.fillStyle = 'rgba(15, 23, 42, 0.92)';
      ctx.beginPath();
      ctx.arc(tx, ty, 6.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#f8fafc';
      ctx.fillText(t.numberLabel, tx, ty + 0.5);
    }
  }

  private worldToMapX(x: number): number {
    return this.mapOffsetX + (x - this.mapMinX) * this.mapScale;
  }

  private worldToMapY(z: number): number {
    return this.mapOffsetY + (z - this.mapMinZ) * this.mapScale;
  }

  public update(car: CarState, timing: LapTimingState, cameraMode: CameraMode): void {
    this.speedEl.textContent = String(Math.round(car.speedKmh));
    this.rpmTextEl.textContent = `${Math.round(car.rpm).toLocaleString()} RPM`;

    const rpmNorm = Math.max(0, Math.min(1, (car.rpm - 4_200) / (15_000 - 4_200)));
    this.rpmFillEl.style.width = `${(rpmNorm * 100).toFixed(1)}%`;

    const litLeds = Math.round(
      Math.max(0, Math.min(1, (car.rpm - 9_600) / (14_650 - 9_600))) * 15
    );
    const shiftFlash = car.rpm >= 14_550 && Math.floor(performance.now() / 75) % 2 === 0;
    for (let i = 0; i < 15; i++) {
      const led = this.rpmLedEls[i];
      if (shiftFlash) {
        led.className = 'rpm-led on-purple';
      } else if (i < litLeds) {
        led.className =
          i < 5 ? 'rpm-led on-green' : i < 10 ? 'rpm-led on-red' : 'rpm-led on-purple';
      } else {
        led.className = 'rpm-led';
      }
    }

    this.gearEl.textContent = car.gear === 0 ? (car.forwardSpeed < -0.5 ? 'R' : 'N') : String(car.gear);
    this.gearboxModeEl.textContent = car.autoGearbox ? 'AUTO' : 'MAN';

    this.thrFillEl.style.width = `${Math.round(car.throttle * 100)}%`;
    this.brkFillEl.style.width = `${Math.round(car.brake * 100)}%`;

    if (car.drsStatus === 'ACTIVE') {
      this.drsPillEl.textContent = 'DRS OPEN';
      this.drsPillEl.className = 'active';
    } else if (car.drsStatus === 'AVAILABLE') {
      this.drsPillEl.textContent = 'DRS READY';
      this.drsPillEl.className = 'available';
    } else {
      this.drsPillEl.textContent = 'DRS';
      this.drsPillEl.className = '';
    }

    this.lockupPillEl.className = car.isBrakingLockup ? 'locking' : '';

    // Mode, Position & Lap Header
    this.modeTitleEl.textContent = timing.mode === 'AI_RACE' ? 'AI GRAND PRIX' : 'SOLO RACE';
    if (timing.mode === 'AI_RACE') {
      this.posBadgeEl.classList.remove('hidden');
      this.posBadgeEl.textContent = `P${timing.playerPosition} / ${timing.totalCars}`;
      this.lapLabelEl.textContent =
        timing.currentLap === 0
          ? 'GRID LAUNCH'
          : `LAP ${Math.min(timing.currentLap, timing.totalRaceLaps)} / ${timing.totalRaceLaps}`;
      this.ghostRowEl.classList.add('hidden');
      this.leaderboardCardEl.classList.remove('hidden');
      this.renderLiveLeaderboardThrottled(timing);
    } else {
      this.posBadgeEl.classList.add('hidden');
      this.lapLabelEl.textContent =
        timing.currentLap === 0
          ? 'FLYING OUT-LAP'
          : `LAP ${Math.min(timing.currentLap, timing.totalRaceLaps)} / ${timing.totalRaceLaps}`;
      this.ghostRowEl.classList.remove('hidden');
      this.leaderboardCardEl.classList.add('hidden');
    }

    this.currentLapEl.textContent = formatLapTime(timing.currentLapTimeMs);
    this.currentLapEl.className = timing.lapInvalidated ? 'invalid' : '';

    if (timing.liveDeltaMs === null || timing.currentLap === 0) {
      this.deltaPillEl.textContent = '--.---';
      this.deltaPillEl.style.color = '#cbd5e1';
      this.deltaPillEl.style.background = 'rgba(255, 255, 255, 0.08)';
    } else {
      const deltaSec = timing.liveDeltaMs / 1_000;
      const sign = deltaSec > 0 ? '+' : '';
      this.deltaPillEl.textContent = `${sign}${deltaSec.toFixed(3)}s`;
      if (deltaSec <= 0) {
        this.deltaPillEl.style.color = '#00e676';
        this.deltaPillEl.style.background = 'rgba(0, 230, 118, 0.16)';
      } else {
        this.deltaPillEl.style.color = '#ffd600';
        this.deltaPillEl.style.background = 'rgba(255, 214, 0, 0.15)';
      }
    }

    for (let i = 0; i < 3; i++) {
      const sec = timing.sectors[i];
      const displayMs =
        timing.currentLap > 0 && timing.currentSector === i
          ? sec.currentTimeMs
          : sec.lastTimeMs;
      this.sectorTimeEls[i].textContent = formatSectorTime(displayMs);
      this.sectorBoxEls[i].className = `sector-box ${this.sectorColorClass(sec.color)}`;
    }

    this.bestLapEl.textContent = formatLapTime(timing.bestLapTimeMs);

    if (!timing.ghostEnabled) {
      this.ghostStatusEl.textContent = 'HIDDEN [G]';
      this.ghostStatusEl.style.color = '#94a3b8';
    } else if (timing.hasGhostRecord) {
      this.ghostStatusEl.textContent =
        timing.currentLap > 0 ? 'RACING PB GHOST' : 'PB READY';
      this.ghostStatusEl.style.color = '#38bdf8';
    } else {
      this.ghostStatusEl.textContent =
        timing.currentLap > 0 ? 'RECORDING...' : 'SET VALID LAP';
      this.ghostStatusEl.style.color = '#cbd5e1';
    }

    this.lastLapEl.textContent =
      timing.lastLapTimeMs !== null
        ? `${formatLapTime(timing.lastLapTimeMs)}${timing.lastLapValid ? '' : ' *'}`
        : '--:--.---';

    const trapVal = timing.bestSpeedTrapKmh ?? timing.lastSpeedTrapKmh;
    this.speedTrapEl.textContent = trapVal !== null ? `${Math.round(trapVal)} KM/H` : '--- KM/H';

    this.limitsCountEl.textContent = timing.lapInvalidated
      ? 'DELETED'
      : `${timing.trackLimitWarnings} / ${timing.maxTrackLimitWarnings}`;
    this.limitsCountEl.style.color = timing.lapInvalidated
      ? '#ff5252'
      : timing.trackLimitWarnings > 0
        ? '#ffd600'
        : '#ffffff';

    if (timing.offTrackWarningTimer > 0) {
      this.stewardBannerEl.textContent = timing.stewardBannerText;
      const sevClass = timing.stewardBannerSeverity === 'INVALID' ? 'invalid' : 'warning';
      this.stewardBannerEl.className = `${sevClass} visible`;
    } else {
      this.stewardBannerEl.className = 'warning';
    }

    // Tire & Surface Widget
    const spec = TIRE_COMPOUNDS[car.tire.compound];
    this.compoundNameEl.textContent = spec.name.toUpperCase();
    this.compoundBadgeEl.textContent = spec.shortCode;
    this.compoundBadgeEl.style.borderColor = spec.colorHex;
    this.compoundBadgeEl.style.color = spec.colorHex;

    this.tireWearPctEl.textContent = `${car.tire.healthPct.toFixed(1)}%`;
    this.tireWearFillEl.style.width = `${car.tire.healthPct.toFixed(1)}%`;
    if (car.tire.healthPct <= spec.cliffThreshold * 100) {
      this.tireWearFillEl.style.background = '#ff1744';
    } else if (car.tire.healthPct <= 50) {
      this.tireWearFillEl.style.background = '#ffd600';
    } else {
      this.tireWearFillEl.style.background = '#00e676';
    }

    this.tireTempEl.textContent = `${Math.round(car.tire.temperature)}°C`;
    if (car.tire.thermalState === 'OVERHEATING') {
      this.thermalBadgeEl.textContent = 'OVERHEAT';
      this.thermalBadgeEl.style.color = '#ff5252';
      this.tireTempEl.style.color = '#ff5252';
    } else if (car.tire.thermalState === 'COLD') {
      this.thermalBadgeEl.textContent = 'COLD';
      this.thermalBadgeEl.style.color = '#38bdf8';
      this.tireTempEl.style.color = '#38bdf8';
    } else {
      this.thermalBadgeEl.textContent = 'OPTIMAL';
      this.thermalBadgeEl.style.color = '#00e676';
      this.tireTempEl.style.color = '#00e676';
    }

    this.tireGripEl.textContent = `GRIP ${Math.round(car.tire.gripMultiplier * 100)}%`;
    this.surfaceEl.textContent = car.surface;
    this.surfaceEl.style.color =
      car.surface === 'ASPHALT' || car.surface === 'CURB' ? '#e2e8f0' : '#fbbf24';
    this.downforceEl.textContent = `${(car.downforceN / 9_810).toFixed(2)} t`;
    this.camLabelEl.textContent = cameraMode === 'TCAM' ? 'T-CAM' : cameraMode;

    this.compoundButtons.forEach((btn) => {
      btn.classList.toggle('selected', btn.dataset.compound === car.tire.compound);
    });

    // Update Monza Radar Mini-Map (Ghost / AI Rival Dots + Player Dot)
    this.mapCtx.clearRect(0, 0, this.mapCanvas.width, this.mapCanvas.height);
    this.mapCtx.drawImage(this.staticTrackCanvas, 0, 0);

    if (timing.activeGhostPos && timing.mode === 'SOLO_RACE') {
      const gx = this.worldToMapX(timing.activeGhostPos.x);
      const gy = this.worldToMapY(timing.activeGhostPos.z);
      this.mapCtx.fillStyle = 'rgba(56, 189, 248, 0.85)';
      this.mapCtx.strokeStyle = '#e0f2fe';
      this.mapCtx.lineWidth = 1.6;
      this.mapCtx.beginPath();
      this.mapCtx.arc(gx, gy, 4.0, 0, Math.PI * 2);
      this.mapCtx.fill();
      this.mapCtx.stroke();
    }

    for (const opp of timing.opponentMapDots) {
      const ox = this.worldToMapX(opp.x);
      const oy = this.worldToMapY(opp.z);
      this.mapCtx.fillStyle = opp.colorHex;
      this.mapCtx.strokeStyle = '#0f172a';
      this.mapCtx.lineWidth = 1.3;
      this.mapCtx.beginPath();
      this.mapCtx.arc(ox, oy, 3.6, 0, Math.PI * 2);
      this.mapCtx.fill();
      this.mapCtx.stroke();
    }

    const dotX = this.worldToMapX(car.position.x);
    const dotY = this.worldToMapY(car.position.z);
    const playerDotHex = PLAYER_CAR_SPECS[car.carId]?.primaryHex ?? '#ff7a00';
    this.mapCtx.fillStyle = car.isOffTrack ? '#ef4444' : playerDotHex;
    this.mapCtx.strokeStyle = '#ffffff';
    this.mapCtx.lineWidth = 2.2;
    this.mapCtx.beginPath();
    this.mapCtx.arc(dotX, dotY, 4.8, 0, Math.PI * 2);
    this.mapCtx.fill();
    this.mapCtx.stroke();
  }

  private renderLiveLeaderboardThrottled(timing: LapTimingState): void {
    const now = performance.now();
    if (now - this.lastLeaderboardRenderTime < 150) return;
    this.lastLeaderboardRenderTime = now;

    const rows = timing.leaderboard
      .slice(0, 10)
      .map((item) => {
        const gapTxt =
          item.position === 1
            ? 'INTERVAL'
            : `+${Math.max(0, item.gapToLeaderSec).toFixed(1)}s`;
        return `
          <div class="lb-row ${item.isPlayer ? 'lb-player' : ''}">
            <span class="lb-pos">${item.position}</span>
            <span class="lb-team-bar" style="background:${item.teamColor}"></span>
            <span class="lb-code">${item.code}</span>
            <span class="lb-gap">${gapTxt}</span>
            <span class="lb-tire lb-tire-${item.tireShort.toLowerCase()}">${item.tireShort}</span>
          </div>
        `;
      })
      .join('');

    this.leaderboardBodyEl.innerHTML = rows;
  }

  private sectorColorClass(color: SectorColor): string {
    if (color === 'PURPLE') return 'purple';
    if (color === 'GREEN') return 'green';
    if (color === 'YELLOW') return 'yellow';
    return '';
  }
}
