import { CarState, DRSStatus } from '../types';

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/**
 * Procedural Web Audio API Formula 1 1.6L V6 Turbo-Hybrid Audio Synthesizer:
 * - V6 firing fundamental + 0.5x sub-growl + 1.5x bank harmonic through soft-clip exhaust filter
 * - MGU-H / straight-cut transmission whine
 * - Upshift fuel-cut pop & downshift throttle blip transients
 * - Tire lockup squeal, serrated Monza curb rumble, gravel trap roar & FIA DRS cockpit beep
 */
export class EngineAudio {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;

  private oscPrimary: OscillatorNode | null = null;
  private oscHarmonic: OscillatorNode | null = null;
  private oscSub: OscillatorNode | null = null;
  private oscWhine: OscillatorNode | null = null;

  private engineMixGain: GainNode | null = null;
  private whineGain: GainNode | null = null;
  private exhaustFilter: BiquadFilterNode | null = null;

  private screechGain: GainNode | null = null;
  private surfaceGain: GainNode | null = null;
  private surfaceFilter: BiquadFilterNode | null = null;

  private isMuted = false;
  private isInitialized = false;
  private lastGear = 1;
  private lastDrsStatus: DRSStatus = 'UNAVAILABLE';
  private shiftCutTimer = 0;
  private shiftBlipTimer = 0;

  public get muted(): boolean {
    return this.isMuted;
  }

  /**
   * Initializes or resumes the Web Audio graph on user interaction (autoplay-policy safe).
   */
  public unlock(): void {
    if (!this.isInitialized) {
      this.initAudioGraph();
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
  }

  public toggleMute(): boolean {
    this.unlock();
    this.isMuted = !this.isMuted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.isMuted ? 0 : 0.34, this.ctx.currentTime, 0.03);
    }
    return this.isMuted;
  }

  public setMuted(muted: boolean): void {
    this.isMuted = muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.isMuted ? 0 : 0.34, this.ctx.currentTime, 0.03);
    }
  }

  /**
   * Synthesizes a realistic low-frequency carbon bodywork & tire contact thud during collisions.
   */
  public playCollisionImpact(severity: number): void {
    if (!this.ctx || !this.masterGain || this.isMuted || this.ctx.state !== 'running') return;
    const clamped = clamp(severity, 0.08, 1.0);
    const now = this.ctx.currentTime;

    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(135 + clamped * 45, now);
    osc.frequency.exponentialRampToValueAtTime(42, now + 0.14);

    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.32 * clamped, now + 0.006);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.16);

    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.18);
  }

  private initAudioGraph(): void {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    const ctx = new AudioCtx();
    this.ctx = ctx;

    const master = ctx.createGain();
    master.gain.value = this.isMuted ? 0 : 0.34;
    master.connect(ctx.destination);
    this.masterGain = master;

    // Soft-clip saturation curve for warm F1 exhaust harmonics
    const shaper = ctx.createWaveShaper();
    const curve = new Float32Array(256);
    for (let i = 0; i < 256; i++) {
      const x = (i / 127.5) - 1;
      curve[i] = Math.tanh(x * 2.1);
    }
    shaper.curve = curve;
    shaper.oversample = '2x';

    const exhaustFilter = ctx.createBiquadFilter();
    exhaustFilter.type = 'lowpass';
    exhaustFilter.frequency.value = 1800;
    exhaustFilter.Q.value = 2.2;
    this.exhaustFilter = exhaustFilter;

    const engineMix = ctx.createGain();
    engineMix.gain.value = 0.001;
    this.engineMixGain = engineMix;

    // 1. V6 Firing Oscillators
    const oscPrimary = ctx.createOscillator();
    oscPrimary.type = 'sawtooth';
    oscPrimary.frequency.value = 240;
    const primaryGain = ctx.createGain();
    primaryGain.gain.value = 0.48;
    oscPrimary.connect(primaryGain);

    const oscHarmonic = ctx.createOscillator();
    oscHarmonic.type = 'triangle';
    oscHarmonic.frequency.value = 360;
    const harmGain = ctx.createGain();
    harmGain.gain.value = 0.30;
    oscHarmonic.connect(harmGain);

    const oscSub = ctx.createOscillator();
    oscSub.type = 'sine';
    oscSub.frequency.value = 120;
    const subGain = ctx.createGain();
    subGain.gain.value = 0.36;
    oscSub.connect(subGain);

    primaryGain.connect(shaper);
    harmGain.connect(shaper);
    subGain.connect(shaper);
    shaper.connect(exhaustFilter);
    exhaustFilter.connect(engineMix);
    engineMix.connect(master);

    // 2. MGU-H / Straight-Cut Gearbox Whine
    const oscWhine = ctx.createOscillator();
    oscWhine.type = 'sine';
    oscWhine.frequency.value = 900;
    const whineGain = ctx.createGain();
    whineGain.gain.value = 0.0;
    oscWhine.connect(whineGain);
    whineGain.connect(master);

    oscPrimary.start();
    oscHarmonic.start();
    oscSub.start();
    oscWhine.start();

    this.oscPrimary = oscPrimary;
    this.oscHarmonic = oscHarmonic;
    this.oscSub = oscSub;
    this.oscWhine = oscWhine;
    this.whineGain = whineGain;

    // 3. Looping Noise Source for Tire Lockup Squeal, Curbs & Gravel Trap
    const bufferLen = ctx.sampleRate * 2;
    const noiseBuffer = ctx.createBuffer(1, bufferLen, ctx.sampleRate);
    const data = noiseBuffer.getChannelData(0);
    for (let i = 0; i < bufferLen; i++) {
      data[i] = Math.random() * 2 - 1;
    }

    const noiseSource = ctx.createBufferSource();
    noiseSource.buffer = noiseBuffer;
    noiseSource.loop = true;

    // Tire Lockup Screech Filter
    const screechFilter = ctx.createBiquadFilter();
    screechFilter.type = 'bandpass';
    screechFilter.frequency.value = 1260;
    screechFilter.Q.value = 6.5;
    const screechGain = ctx.createGain();
    screechGain.gain.value = 0;
    noiseSource.connect(screechFilter);
    screechFilter.connect(screechGain);
    screechGain.connect(master);
    this.screechGain = screechGain;

    // Curb / Gravel / Grass Surface Rumble Filter
    const surfaceFilter = ctx.createBiquadFilter();
    surfaceFilter.type = 'bandpass';
    surfaceFilter.frequency.value = 240;
    surfaceFilter.Q.value = 1.8;
    const surfaceGain = ctx.createGain();
    surfaceGain.gain.value = 0;
    noiseSource.connect(surfaceFilter);
    surfaceFilter.connect(surfaceGain);
    surfaceGain.connect(master);
    this.surfaceFilter = surfaceFilter;
    this.surfaceGain = surfaceGain;

    noiseSource.start();
    this.isInitialized = true;
  }

  private playCockpitBeep(freqHz: number, durationSec: number): void {
    if (!this.ctx || !this.masterGain || this.isMuted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freqHz, now);

    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.14, now + 0.008);
    g.gain.exponentialRampToValueAtTime(0.001, now + durationSec);

    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + durationSec + 0.01);
  }

  public update(car: CarState, frameDt: number): void {
    if (!this.isInitialized || !this.ctx || this.ctx.state !== 'running') return;

    const now = this.ctx.currentTime;
    const rpmNorm = clamp((car.rpm - 4_200) / (15_000 - 4_200), 0, 1);

    // Detect gear shifts for upshift ignition-cut bark & downshift rev-blip
    if (car.gear !== this.lastGear) {
      if (car.gear > this.lastGear && car.gear > 1) {
        this.shiftCutTimer = 0.048;
      } else if (car.gear < this.lastGear && car.gear >= 1) {
        this.shiftBlipTimer = 0.065;
      }
      this.lastGear = car.gear;
    }

    // Detect DRS availability / activation cockpit tones
    if (car.drsStatus !== this.lastDrsStatus) {
      if (car.drsStatus === 'AVAILABLE' && this.lastDrsStatus === 'UNAVAILABLE') {
        this.playCockpitBeep(1180, 0.065);
      } else if (car.drsStatus === 'ACTIVE') {
        this.playCockpitBeep(1520, 0.085);
      }
      this.lastDrsStatus = car.drsStatus;
    }

    if (this.shiftCutTimer > 0) this.shiftCutTimer = Math.max(0, this.shiftCutTimer - frameDt);
    if (this.shiftBlipTimer > 0) this.shiftBlipTimer = Math.max(0, this.shiftBlipTimer - frameDt);

    // 1. V6 Firing Pitch (3 firings per rev: 210 Hz @ 4,200 RPM -> 750 Hz @ 15,000 RPM)
    const blipBoost = this.shiftBlipTimer > 0 ? 48 : 0;
    const fundamentalHz = (car.rpm / 60) * 3.0 + blipBoost;

    this.oscPrimary!.frequency.setTargetAtTime(fundamentalHz, now, 0.018);
    this.oscHarmonic!.frequency.setTargetAtTime(fundamentalHz * 1.5, now, 0.018);
    this.oscSub!.frequency.setTargetAtTime(fundamentalHz * 0.5, now, 0.018);

    // 2. Dynamic Exhaust Filter & Load Volume
    const drsAirToneBoost = car.drsFlapOpen * 320;
    const targetCutoff =
      720 + car.throttle * 2_850 + rpmNorm * 1_150 + drsAirToneBoost + (this.shiftBlipTimer > 0 ? 900 : 0);
    this.exhaustFilter!.frequency.setTargetAtTime(targetCutoff, now, 0.025);

    const shiftCutMult = this.shiftCutTimer > 0 ? 0.22 : 1.0;
    const baseEngineVol = (0.18 + 0.24 * car.throttle + 0.12 * rpmNorm) * shiftCutMult;
    this.engineMixGain!.gain.setTargetAtTime(baseEngineVol, now, 0.016);

    // 3. MGU-H & Transmission Whine scales with speed & RPM
    const speedNorm = clamp(car.speedKmh / 345, 0, 1);
    this.oscWhine!.frequency.setTargetAtTime(640 + speedNorm * 2_550, now, 0.025);
    this.whineGain!.gain.setTargetAtTime(0.012 + speedNorm * 0.038, now, 0.03);

    // 4. Tire Lockup & High-G Cornering Scrub Squeal
    const cornerSlide = clamp((Math.abs(car.lateralG) - 3.2) / 2.2, 0, 0.35);
    const screechLevel =
      car.speedKmh > 30 ? clamp(car.lockupIntensity * 0.34 + cornerSlide * 0.14, 0, 0.38) : 0;
    this.screechGain!.gain.setTargetAtTime(screechLevel, now, 0.02);

    // 5. Curb Serrated Rumble & Gravel/Grass Runoff Sound
    let surfVol = 0;
    let surfFreq = 220;
    if (car.surface === 'GRAVEL' && car.speedKmh > 12) {
      surfVol = clamp(car.speedKmh / 160, 0.08, 0.34);
      surfFreq = 480;
    } else if ((car.surface === 'GRASS' || car.surface === 'ASTROTURF') && car.speedKmh > 15) {
      surfVol = clamp(car.speedKmh / 220, 0.04, 0.18);
      surfFreq = 310;
    } else if (car.isOnCurb && car.speedKmh > 25) {
      const pulse = 0.65 + 0.35 * Math.sin(performance.now() * 0.09);
      surfVol = clamp(car.speedKmh / 260, 0.06, 0.24) * pulse;
      surfFreq = 135 + speedNorm * 95;
    }
    this.surfaceFilter!.frequency.setTargetAtTime(surfFreq, now, 0.02);
    this.surfaceGain!.gain.setTargetAtTime(surfVol, now, 0.02);
  }
}
