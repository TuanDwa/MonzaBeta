import { ControlInput, ControlMode, DRSStatus, TireCompoundId } from '../types';

export interface PolledRaceActions {
  control: ControlInput;
  cycleCameraRequested: boolean;
  resetSessionRequested: boolean;
  toggleGearboxRequested: boolean;
  toggleAudioRequested: boolean;
  toggleGhostRequested: boolean;
  toggleRacingLineRequested: boolean;
  toggleHudRequested: boolean;
  selectCompoundRequested: TireCompoundId | null;
}

export interface GamepadLiveStatus {
  connected: boolean;
  idLabel: string;
  steer: number;
  throttle: number;
  brake: number;
}

const GAMEPAD_STICK_DEADZONE = 0.1;
const GAMEPAD_TRIGGER_DEADZONE = 0.03;
const JOYSTICK_CENTER_DEADZONE = 0.03;

/**
 * Unified 3-Mode Input Manager (`KEYBOARD`, `MOBILE`, `GAMEPAD`) with strict input-source isolation:
 * - `KEYBOARD`: PC W/A/S/D or Arrow Keys + Space/Shift DRS + Q/E Manual Shifts + C/R/1-3/M/V/G/L/H
 * - `MOBILE`: Virtual Analog Joystick (-1.0..+1.0 smooth steering) + Multi-Touch Throttle, Brake, DRS, Cam & Reset
 * - `GAMEPAD`: HTML5 Gamepad API (`navigator.getGamepads()`) polled every update tick (Xbox / PlayStation / Bluetooth)
 */
export class InputManager {
  private mode: ControlMode;
  private overlayMenuOpen = true;
  private readonly onPauseToggle: () => void;
  private readonly onUnlockAudio: () => void;
  private readonly onGamepadStatusChange?: (status: GamepadLiveStatus) => void;

  // 1. PC Keyboard State
  private readonly keysDown = new Set<string>();
  private kbDrsQueued = false;
  private kbShiftUpQueued = false;
  private kbShiftDownQueued = false;
  private kbCycleCamQueued = false;
  private kbResetQueued = false;
  private kbToggleGearboxQueued = false;
  private kbToggleAudioQueued = false;
  private kbToggleGhostQueued = false;
  private kbToggleLineQueued = false;
  private kbToggleHudQueued = false;
  private kbCompoundQueued: TireCompoundId | null = null;

  // 2. Mobile Virtual Analog Joystick & Multi-Touch Pedals State
  private readonly mobileRootEl: HTMLElement;
  private readonly joystickZoneEl: HTMLElement;
  private readonly joystickRingEl: HTMLElement;
  private readonly joystickKnobEl: HTMLElement;
  private readonly joystickReadoutEl: HTMLElement;
  private readonly btnThrottleEl: HTMLButtonElement;
  private readonly btnBrakeEl: HTMLButtonElement;
  private readonly btnDrsEl: HTMLButtonElement;
  private readonly btnCamEl: HTMLButtonElement;
  private readonly btnResetEl: HTMLButtonElement;
  private readonly btnShiftUpEl: HTMLButtonElement;
  private readonly btnShiftDownEl: HTMLButtonElement;
  private readonly manualShiftRowEl: HTMLElement;

  private activeJoystickPointerId: number | null = null;
  private mobileSteer = 0;
  private readonly throttlePointers = new Set<number>();
  private readonly brakePointers = new Set<number>();
  private mobileDrsQueued = false;
  private mobileShiftUpQueued = false;
  private mobileShiftDownQueued = false;
  private mobileCycleCamQueued = false;
  private mobileResetQueued = false;

  // 3. Gamepad State (Rising-Edge Button Detection + Live Connection Info)
  private prevGamepadButtons: boolean[] = new Array(20).fill(false);
  private prevPauseBtnPressed = false;
  private lastGamepadConnected = false;
  private lastGamepadLabel = '';
  private liveGamepadStatus: GamepadLiveStatus = {
    connected: false,
    idLabel: 'Chưa phát hiện tay cầm (bấm nút bất kỳ)',
    steer: 0,
    throttle: 0,
    brake: 0,
  };

  constructor(
    initialMode: ControlMode,
    callbacks: {
      onPauseToggle: () => void;
      onUnlockAudio: () => void;
      onGamepadStatusChange?: (status: GamepadLiveStatus) => void;
    }
  ) {
    this.mode = initialMode;
    this.onPauseToggle = callbacks.onPauseToggle;
    this.onUnlockAudio = callbacks.onUnlockAudio;
    this.onGamepadStatusChange = callbacks.onGamepadStatusChange;

    this.mobileRootEl = document.getElementById('mobile-controls-overlay')!;
    this.joystickZoneEl = document.getElementById('mobile-joystick-zone')!;
    this.joystickRingEl = document.getElementById('mobile-joystick-ring')!;
    this.joystickKnobEl = document.getElementById('mobile-joystick-knob')!;
    this.joystickReadoutEl = document.getElementById('mobile-joystick-readout')!;
    this.btnThrottleEl = document.getElementById('mobile-btn-throttle') as HTMLButtonElement;
    this.btnBrakeEl = document.getElementById('mobile-btn-brake') as HTMLButtonElement;
    this.btnDrsEl = document.getElementById('mobile-btn-drs') as HTMLButtonElement;
    this.btnCamEl = document.getElementById('mobile-btn-cam') as HTMLButtonElement;
    this.btnResetEl = document.getElementById('mobile-btn-reset') as HTMLButtonElement;
    this.btnShiftUpEl = document.getElementById('mobile-btn-shift-up') as HTMLButtonElement;
    this.btnShiftDownEl = document.getElementById('mobile-btn-shift-down') as HTMLButtonElement;
    this.manualShiftRowEl = document.getElementById('mobile-manual-shift-row')!;

    this.bindKeyboardEvents();
    this.bindMobileTouchEvents();
    this.bindGamepadEvents();
    this.syncMobileOverlayVisibility();
  }

  public get currentMode(): ControlMode {
    return this.mode;
  }

  public get gamepadStatus(): GamepadLiveStatus {
    return this.liveGamepadStatus;
  }

  public setMode(nextMode: ControlMode): void {
    if (this.mode !== nextMode) {
      this.clearAllTransientInputs();
      this.mode = nextMode;
    }
    this.syncMobileOverlayVisibility();
  }

  public setOverlayMenuOpen(isOpen: boolean): void {
    if (this.overlayMenuOpen !== isOpen) {
      this.overlayMenuOpen = isOpen;
      if (isOpen) {
        this.clearAllTransientInputs();
      }
      this.syncMobileOverlayVisibility();
    }
  }

  public clearAllTransientInputs(): void {
    // Clear PC keys
    this.keysDown.clear();
    this.kbDrsQueued = false;
    this.kbShiftUpQueued = false;
    this.kbShiftDownQueued = false;
    this.kbCycleCamQueued = false;
    this.kbResetQueued = false;
    this.kbToggleGearboxQueued = false;
    this.kbToggleAudioQueued = false;
    this.kbToggleGhostQueued = false;
    this.kbToggleLineQueued = false;
    this.kbToggleHudQueued = false;
    this.kbCompoundQueued = null;

    // Clear Mobile touch state & visuals
    this.resetJoystick();
    this.throttlePointers.clear();
    this.brakePointers.clear();
    this.btnThrottleEl.classList.remove('pressed');
    this.btnBrakeEl.classList.remove('pressed');
    this.btnDrsEl.classList.remove('pressed');
    this.mobileDrsQueued = false;
    this.mobileShiftUpQueued = false;
    this.mobileShiftDownQueued = false;
    this.mobileCycleCamQueued = false;
    this.mobileResetQueued = false;
  }

  private syncMobileOverlayVisibility(): void {
    const showMobileTouch = this.mode === 'MOBILE' && !this.overlayMenuOpen;
    this.mobileRootEl.classList.toggle('hidden', !showMobileTouch);

    const hudEl = document.getElementById('hud-overlay');
    if (hudEl) {
      hudEl.classList.toggle('mobile-controls-active', this.mode === 'MOBILE');
    }
  }

  /**
   * Syncs dynamic visual states onto Mobile buttons (DRS availability color & Manual shift buttons).
   */
  public syncMobileVehicleState(drsStatus: DRSStatus, autoGearbox: boolean): void {
    if (this.mode !== 'MOBILE') return;

    this.manualShiftRowEl.classList.toggle('hidden', autoGearbox);

    this.btnDrsEl.classList.toggle('drs-ready', drsStatus === 'AVAILABLE');
    this.btnDrsEl.classList.toggle('drs-active', drsStatus === 'ACTIVE');
    const labelEl = this.btnDrsEl.querySelector('.m-btn-main');
    if (labelEl) {
      labelEl.textContent =
        drsStatus === 'ACTIVE' ? 'DRS ON' : drsStatus === 'AVAILABLE' ? 'DRS READY' : 'DRS';
    }
  }

  /**
   * Called in the main RAF loop even when paused/in menus so Gamepad `Start/Options` button
   * and connection status stay responsive at all times.
   */
  public pollGlobalGamepadStatusAndPause(): void {
    const gp = this.getActiveGamepad();
    const isConnected = gp !== null;
    const rawId = gp ? this.cleanGamepadName(gp.id) : 'Chưa phát hiện tay cầm (bấm nút bất kỳ)';

    if (isConnected !== this.lastGamepadConnected || rawId !== this.lastGamepadLabel) {
      this.lastGamepadConnected = isConnected;
      this.lastGamepadLabel = rawId;
      this.liveGamepadStatus = {
        ...this.liveGamepadStatus,
        connected: isConnected,
        idLabel: rawId,
      };
      this.onGamepadStatusChange?.(this.liveGamepadStatus);
    }

    if (this.mode !== 'GAMEPAD' || !gp) {
      this.prevPauseBtnPressed = false;
      return;
    }

    const startPressed = Boolean(gp.buttons[9]?.pressed);
    if (startPressed && !this.prevPauseBtnPressed) {
      this.onUnlockAudio();
      this.onPauseToggle();
    }
    this.prevPauseBtnPressed = startPressed;
  }

  /**
   * Polls strictly the currently selected `ControlMode` (`KEYBOARD`, `MOBILE`, or `GAMEPAD`).
   * Signals from unselected input devices are completely ignored.
   */
  public pollRaceInputs(lightsOutActive: boolean, autoGearbox: boolean): PolledRaceActions {
    if (this.mode === 'KEYBOARD') {
      return this.pollKeyboard(lightsOutActive);
    }
    if (this.mode === 'MOBILE') {
      return this.pollMobile(lightsOutActive);
    }
    return this.pollGamepad(lightsOutActive, autoGearbox);
  }

  // ==========================================================================
  // MODE 1: PC KEYBOARD
  // ==========================================================================

  private bindKeyboardEvents(): void {
    window.addEventListener('keydown', (e) => {
      this.onUnlockAudio();
      if (e.repeat) return;
      const code = e.code;

      // Universal safety Escape to pause/resume race
      if (code === 'Escape') {
        this.onPauseToggle();
        return;
      }

      // Strictly ignore keyboard driving & shortcut inputs unless PC Keyboard mode is selected!
      if (this.mode !== 'KEYBOARD' || this.overlayMenuOpen) return;

      this.keysDown.add(code);

      if (code === 'Space' || code === 'ShiftLeft' || code === 'ShiftRight') {
        e.preventDefault();
        this.kbDrsQueued = true;
      } else if (code === 'Digit1') {
        this.kbCompoundQueued = 'SOFT';
      } else if (code === 'Digit2') {
        this.kbCompoundQueued = 'MEDIUM';
      } else if (code === 'Digit3') {
        this.kbCompoundQueued = 'HARD';
      } else if (code === 'KeyR') {
        this.kbResetQueued = true;
      } else if (code === 'KeyC') {
        this.kbCycleCamQueued = true;
      } else if (code === 'KeyM') {
        this.kbToggleGearboxQueued = true;
      } else if (code === 'KeyV') {
        this.kbToggleAudioQueued = true;
      } else if (code === 'KeyG') {
        this.kbToggleGhostQueued = true;
      } else if (code === 'KeyL') {
        this.kbToggleLineQueued = true;
      } else if (code === 'KeyH') {
        this.kbToggleHudQueued = true;
      } else if (code === 'KeyE' || code === 'BracketRight') {
        this.kbShiftUpQueued = true;
      } else if (code === 'KeyQ' || code === 'BracketLeft') {
        this.kbShiftDownQueued = true;
      }
    });

    window.addEventListener('keyup', (e) => {
      this.keysDown.delete(e.code);
    });

    window.addEventListener('blur', () => {
      this.clearAllTransientInputs();
    });
  }

  private pollKeyboard(lightsOutActive: boolean): PolledRaceActions {
    const throttle = this.keysDown.has('KeyW') || this.keysDown.has('ArrowUp') ? 1 : 0;
    const brake = this.keysDown.has('KeyS') || this.keysDown.has('ArrowDown') ? 1 : 0;
    const left = this.keysDown.has('KeyA') || this.keysDown.has('ArrowLeft') ? 1 : 0;
    const right = this.keysDown.has('KeyD') || this.keysDown.has('ArrowRight') ? 1 : 0;

    const actions: PolledRaceActions = {
      control: {
        throttle,
        brake: !lightsOutActive ? 1.0 : brake,
        steer: !lightsOutActive ? 0 : right - left,
        drsToggleRequested: lightsOutActive && this.kbDrsQueued,
        shiftUpRequested: this.kbShiftUpQueued,
        shiftDownRequested: this.kbShiftDownQueued,
      },
      cycleCameraRequested: this.kbCycleCamQueued,
      resetSessionRequested: this.kbResetQueued,
      toggleGearboxRequested: this.kbToggleGearboxQueued,
      toggleAudioRequested: this.kbToggleAudioQueued,
      toggleGhostRequested: this.kbToggleGhostQueued,
      toggleRacingLineRequested: this.kbToggleLineQueued,
      toggleHudRequested: this.kbToggleHudQueued,
      selectCompoundRequested: this.kbCompoundQueued,
    };

    this.kbDrsQueued = false;
    this.kbShiftUpQueued = false;
    this.kbShiftDownQueued = false;
    this.kbCycleCamQueued = false;
    this.kbResetQueued = false;
    this.kbToggleGearboxQueued = false;
    this.kbToggleAudioQueued = false;
    this.kbToggleGhostQueued = false;
    this.kbToggleLineQueued = false;
    this.kbToggleHudQueued = false;
    this.kbCompoundQueued = null;

    return actions;
  }

  // ==========================================================================
  // MODE 2: MOBILE ANALOG JOYSTICK & MULTI-TOUCH PEDALS
  // ==========================================================================

  private bindMobileTouchEvents(): void {
    // Prevent context menu / long-press callout anywhere on the mobile control overlay
    this.mobileRootEl.addEventListener('contextmenu', (e) => e.preventDefault());

    // 1. Virtual Analog Joystick (Bottom-Left)
    this.joystickZoneEl.addEventListener('pointerdown', (e) => {
      if (this.mode !== 'MOBILE' || this.overlayMenuOpen) return;
      e.preventDefault();
      this.onUnlockAudio();
      if (this.activeJoystickPointerId !== null) return;

      this.activeJoystickPointerId = e.pointerId;
      try {
        this.joystickZoneEl.setPointerCapture(e.pointerId);
      } catch {
        // Ignore synthetic event capture errors
      }
      this.joystickRingEl.classList.add('active');
      this.updateJoystickFromClientPoint(e.clientX, e.clientY);
    });

    this.joystickZoneEl.addEventListener('pointermove', (e) => {
      if (this.activeJoystickPointerId !== e.pointerId) return;
      e.preventDefault();
      this.updateJoystickFromClientPoint(e.clientX, e.clientY);
    });

    const endJoystick = (e: PointerEvent) => {
      if (this.activeJoystickPointerId !== e.pointerId) return;
      e.preventDefault();
      this.resetJoystick();
    };

    this.joystickZoneEl.addEventListener('pointerup', endJoystick);
    this.joystickZoneEl.addEventListener('pointercancel', endJoystick);
    this.joystickZoneEl.addEventListener('lostpointercapture', endJoystick);

    // 2. Multi-Touch Hold Pedals: Throttle (Ga) & Brake (Phanh)
    this.bindHoldPedal(this.btnThrottleEl, this.throttlePointers);
    this.bindHoldPedal(this.btnBrakeEl, this.brakePointers);

    // 3. Instant Tap Function Buttons: DRS, Camera, Reset, Manual Gear Shifts
    this.bindTapButton(this.btnDrsEl, () => {
      this.mobileDrsQueued = true;
    });
    this.bindTapButton(this.btnCamEl, () => {
      this.mobileCycleCamQueued = true;
    });
    this.bindTapButton(this.btnResetEl, () => {
      this.mobileResetQueued = true;
    });
    this.bindTapButton(this.btnShiftUpEl, () => {
      this.mobileShiftUpQueued = true;
    });
    this.bindTapButton(this.btnShiftDownEl, () => {
      this.mobileShiftDownQueued = true;
    });
  }

  private bindHoldPedal(btn: HTMLButtonElement, activeSet: Set<number>): void {
    btn.addEventListener('pointerdown', (e) => {
      if (this.mode !== 'MOBILE' || this.overlayMenuOpen) return;
      e.preventDefault();
      this.onUnlockAudio();
      activeSet.add(e.pointerId);
      try {
        btn.setPointerCapture(e.pointerId);
      } catch {
        // Ignore synthetic event capture errors
      }
      btn.classList.add('pressed');
    });

    const release = (e: PointerEvent) => {
      if (!activeSet.has(e.pointerId)) return;
      e.preventDefault();
      activeSet.delete(e.pointerId);
      if (activeSet.size === 0) {
        btn.classList.remove('pressed');
      }
    };

    btn.addEventListener('pointerup', release);
    btn.addEventListener('pointercancel', release);
    btn.addEventListener('lostpointercapture', release);
  }

  private bindTapButton(btn: HTMLButtonElement, onTrigger: () => void): void {
    btn.addEventListener('pointerdown', (e) => {
      if (this.mode !== 'MOBILE' || this.overlayMenuOpen) return;
      e.preventDefault();
      this.onUnlockAudio();
      btn.classList.add('pressed');
      onTrigger();
    });

    const clearPress = () => btn.classList.remove('pressed');
    btn.addEventListener('pointerup', clearPress);
    btn.addEventListener('pointercancel', clearPress);
    btn.addEventListener('pointerleave', clearPress);
  }

  private updateJoystickFromClientPoint(clientX: number, clientY: number): void {
    const rect = this.joystickRingEl.getBoundingClientRect();
    const centerX = rect.left + rect.width * 0.5;
    const centerY = rect.top + rect.height * 0.5;
    const maxRadius = Math.max(36, rect.width * 0.38);

    let dx = clientX - centerX;
    let dy = clientY - centerY;
    const dist = Math.hypot(dx, dy);

    if (dist > maxRadius) {
      const scale = maxRadius / dist;
      dx *= scale;
      dy *= scale;
    }

    this.joystickKnobEl.style.transform = `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0)`;

    const rawX = Math.max(-1, Math.min(1, dx / maxRadius));
    if (Math.abs(rawX) <= JOYSTICK_CENTER_DEADZONE) {
      this.mobileSteer = 0;
    } else {
      const norm = (Math.abs(rawX) - JOYSTICK_CENTER_DEADZONE) / (1 - JOYSTICK_CENTER_DEADZONE);
      this.mobileSteer = Math.sign(rawX) * Math.min(1, norm);
    }

    const pct = Math.round(Math.abs(this.mobileSteer) * 100);
    if (pct === 0) {
      this.joystickReadoutEl.textContent = 'STEER 0%';
    } else {
      this.joystickReadoutEl.textContent = `${this.mobileSteer < 0 ? 'L' : 'R'} ${pct}%`;
    }
  }

  private resetJoystick(): void {
    this.activeJoystickPointerId = null;
    this.mobileSteer = 0;
    this.joystickRingEl.classList.remove('active');
    this.joystickKnobEl.style.transform = 'translate3d(0px, 0px, 0)';
    this.joystickReadoutEl.textContent = 'STEER 0%';
  }

  private pollMobile(lightsOutActive: boolean): PolledRaceActions {
    const throttle = this.throttlePointers.size > 0 ? 1.0 : 0.0;
    const brake = this.brakePointers.size > 0 ? 1.0 : 0.0;

    const actions: PolledRaceActions = {
      control: {
        throttle,
        brake: !lightsOutActive ? 1.0 : brake,
        steer: !lightsOutActive ? 0 : this.mobileSteer,
        drsToggleRequested: lightsOutActive && this.mobileDrsQueued,
        shiftUpRequested: this.mobileShiftUpQueued,
        shiftDownRequested: this.mobileShiftDownQueued,
      },
      cycleCameraRequested: this.mobileCycleCamQueued,
      resetSessionRequested: this.mobileResetQueued,
      toggleGearboxRequested: false,
      toggleAudioRequested: false,
      toggleGhostRequested: false,
      toggleRacingLineRequested: false,
      toggleHudRequested: false,
      selectCompoundRequested: null,
    };

    this.mobileDrsQueued = false;
    this.mobileShiftUpQueued = false;
    this.mobileShiftDownQueued = false;
    this.mobileCycleCamQueued = false;
    this.mobileResetQueued = false;

    return actions;
  }

  // ==========================================================================
  // MODE 3: GAMEPAD API (Xbox / PlayStation / Bluetooth Standard Mapping)
  // ==========================================================================

  private bindGamepadEvents(): void {
    window.addEventListener('gamepadconnected', () => {
      this.pollGlobalGamepadStatusAndPause();
    });
    window.addEventListener('gamepaddisconnected', () => {
      this.prevGamepadButtons.fill(false);
      this.pollGlobalGamepadStatusAndPause();
    });
  }

  private getActiveGamepad(): Gamepad | null {
    if (typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function') {
      return null;
    }
    const pads = navigator.getGamepads();
    let fallbackPad: Gamepad | null = null;
    for (let i = 0; i < pads.length; i++) {
      const gp = pads[i];
      if (!gp || !gp.connected) continue;
      if (gp.mapping === 'standard') return gp;
      if (!fallbackPad) fallbackPad = gp;
    }
    return fallbackPad;
  }

  private cleanGamepadName(rawId: string): string {
    const trimmed = rawId.replace(/\s*\([^)]*\)\s*/g, ' ').trim();
    return trimmed.length > 28 ? `${trimmed.slice(0, 28)}…` : trimmed || 'Controller Connected';
  }

  private pollGamepad(lightsOutActive: boolean, autoGearbox: boolean): PolledRaceActions {
    const gp = this.getActiveGamepad();

    if (!gp) {
      this.prevGamepadButtons.fill(false);
      return {
        control: {
          throttle: 0,
          brake: !lightsOutActive ? 1.0 : 0,
          steer: 0,
          drsToggleRequested: false,
          shiftUpRequested: false,
          shiftDownRequested: false,
        },
        cycleCameraRequested: false,
        resetSessionRequested: false,
        toggleGearboxRequested: false,
        toggleAudioRequested: false,
        toggleGhostRequested: false,
        toggleRacingLineRequested: false,
        toggleHudRequested: false,
        selectCompoundRequested: null,
      };
    }

    // 1. Left Stick X-Axis Steering (axes[0]) with ~0.10 Deadzone + D-Pad fallback
    const rawStickX = gp.axes[0] ?? 0;
    let steer = 0;
    if (Math.abs(rawStickX) > GAMEPAD_STICK_DEADZONE) {
      steer =
        Math.sign(rawStickX) *
        Math.min(1, (Math.abs(rawStickX) - GAMEPAD_STICK_DEADZONE) / (1 - GAMEPAD_STICK_DEADZONE));
    } else {
      const dpadLeft = gp.buttons[14]?.pressed ? 1 : 0;
      const dpadRight = gp.buttons[15]?.pressed ? 1 : 0;
      steer = dpadRight - dpadLeft;
    }

    // 2. Right Trigger RT/R2 (buttons[7]) Analog Throttle + B/Circle (buttons[1]) Digital Fallback
    const rtVal = gp.buttons[7]?.value ?? (gp.buttons[7]?.pressed ? 1 : 0);
    const altAccel = gp.buttons[1]?.pressed ? 1 : 0;
    const rawThrottle = Math.max(rtVal > GAMEPAD_TRIGGER_DEADZONE ? rtVal : 0, altAccel);
    const throttle = Math.max(0, Math.min(1, rawThrottle));

    // 3. Left Trigger LT/L2 (buttons[6]) Analog Brake
    const ltVal = gp.buttons[6]?.value ?? (gp.buttons[6]?.pressed ? 1 : 0);
    const brake = Math.max(0, Math.min(1, ltVal > GAMEPAD_TRIGGER_DEADZONE ? ltVal : 0));

    // 4. Rising-Edge Face & Shoulder Buttons
    const justPressed = (idx: number): boolean => {
      const nowPressed = Boolean(gp.buttons[idx]?.pressed);
      const wasPressed = this.prevGamepadButtons[idx] ?? false;
      this.prevGamepadButtons[idx] = nowPressed;
      return nowPressed && !wasPressed;
    };

    const btnAPressed = justPressed(0); // A (Xbox) / X-Cross (PS) -> DRS
    const btnXPressed = justPressed(2); // X (Xbox) / Square (PS) -> Reset Car
    const btnYPressed = justPressed(3); // Y (Xbox) / Triangle (PS) -> Cycle Camera
    const btnL1Pressed = justPressed(4); // LB / L1 -> Shift Down (Manual)
    const btnR1Pressed = justPressed(5); // RB / R1 -> DRS (Auto) or Shift Up (Manual)
    const btnSelectPressed = justPressed(8); // View / Share / Back -> Reset Car

    this.liveGamepadStatus = {
      connected: true,
      idLabel: this.lastGamepadLabel || this.cleanGamepadName(gp.id),
      steer,
      throttle,
      brake,
    };

    const drsTriggered = btnAPressed || (autoGearbox && btnR1Pressed);
    const shiftUpTriggered = !autoGearbox && btnR1Pressed;
    const shiftDownTriggered = !autoGearbox && btnL1Pressed;

    return {
      control: {
        throttle,
        brake: !lightsOutActive ? 1.0 : brake,
        steer: !lightsOutActive ? 0 : steer,
        drsToggleRequested: lightsOutActive && drsTriggered,
        shiftUpRequested: shiftUpTriggered,
        shiftDownRequested: shiftDownTriggered,
      },
      cycleCameraRequested: btnYPressed,
      resetSessionRequested: btnXPressed || btnSelectPressed,
      toggleGearboxRequested: false,
      toggleAudioRequested: false,
      toggleGhostRequested: false,
      toggleRacingLineRequested: false,
      toggleHudRequested: false,
      selectCompoundRequested: null,
    };
  }
}
