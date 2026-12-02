import * as THREE from 'three';
import { RaceStorage } from '../storage/RaceStorage';
import { CarState, GhostFrame, GhostLapRecord } from '../types';
import { F1CarMesh } from './F1CarMesh';

const RECORD_STRIDE_TICKS = 3; // 120Hz / 3 = 40Hz smooth trajectory capture

function lerpAngle(a: number, b: number, t: number): number {
  let diff = (b - a) % (Math.PI * 2);
  if (diff > Math.PI) diff -= Math.PI * 2;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return a + diff * t;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

/**
 * Records player lap trajectories, persists the fastest valid Personal Best lap to localStorage,
 * renders a semi-transparent holographic McLaren Ghost Car in real time, and computes exact
 * spatial split-time deltas against the Ghost record.
 */
export class GhostSystem {
  public readonly ghostMesh = new F1CarMesh({ isGhost: true });

  private readonly circuitId: string;
  private bestRecord: GhostLapRecord | null = null;
  private recordingFrames: GhostFrame[] = [];
  private tickCounter = 0;
  private isEnabled = true;
  private currentWorldPos: { x: number; z: number } | null = null;

  constructor(circuitId = 'monza') {
    this.circuitId = circuitId;
    this.ghostMesh.group.visible = false;
    this.reloadFromStorage();
  }

  public reloadFromStorage(): void {
    const loaded = RaceStorage.loadGhostRecord(this.circuitId);
    if (loaded && loaded.frames.length >= 2) {
      const lastS = loaded.frames[loaded.frames.length - 1].s;
      // Ignore legacy <5.5 km ghosts recorded before the 5,793.0m Monza circuit calibration
      this.bestRecord = lastS >= 5500 ? loaded : null;
    } else {
      this.bestRecord = null;
    }
  }

  public setEnabled(enabled: boolean): void {
    this.isEnabled = enabled;
    if (!enabled) {
      this.ghostMesh.group.visible = false;
      this.currentWorldPos = null;
    }
  }

  public get enabled(): boolean {
    return this.isEnabled;
  }

  public get hasRecord(): boolean {
    return this.bestRecord !== null && this.bestRecord.frames.length >= 2;
  }

  public get bestLapRecord(): GhostLapRecord | null {
    return this.bestRecord;
  }

  public get activePosition(): { x: number; z: number } | null {
    return this.currentWorldPos;
  }

  public toggleEnabled(): boolean {
    this.isEnabled = !this.isEnabled;
    if (!this.isEnabled) {
      this.ghostMesh.group.visible = false;
      this.currentWorldPos = null;
    }
    return this.isEnabled;
  }

  public resetRecordingBuffer(): void {
    this.recordingFrames = [];
    this.tickCounter = 0;
    this.ghostMesh.group.visible = false;
    this.currentWorldPos = null;
  }

  public startNewLapRecording(car: CarState, initialLapTimeMs: number, trackS: number): void {
    this.recordingFrames = [];
    this.tickCounter = 0;
    this.pushFrame(car, initialLapTimeMs, trackS);
  }

  public recordPhysicsTick(car: CarState, lapTimeMs: number, trackS: number): void {
    this.tickCounter++;
    if (this.tickCounter >= RECORD_STRIDE_TICKS) {
      this.tickCounter = 0;
      this.pushFrame(car, lapTimeMs, trackS);
    }
  }

  /**
   * Commits the completed lap if it is valid and faster than the existing Ghost record.
   * Returns true if a new Personal Best Ghost was saved.
   */
  public commitCompletedLap(
    car: CarState,
    finalLapTimeMs: number,
    sectorsMs: [number, number, number],
    totalLength: number,
    isValid: boolean
  ): boolean {
    if (!isValid || this.recordingFrames.length < 10) {
      return false;
    }

    // Append exact finish-line frame
    this.pushFrame(car, finalLapTimeMs, totalLength);

    if (this.bestRecord !== null && finalLapTimeMs >= this.bestRecord.lapTimeMs) {
      return false;
    }

    this.bestRecord = {
      lapTimeMs: Math.round(finalLapTimeMs),
      compound: car.tire.compound,
      sectorsMs: [
        Math.round(sectorsMs[0]),
        Math.round(sectorsMs[1]),
        Math.round(sectorsMs[2]),
      ],
      frames: this.recordingFrames.slice(),
    };

    this.saveToStorage();
    return true;
  }

  /**
   * Updates the semi-transparent 3D Ghost Car pose for the active timed lap.
   */
  public updatePlayback(currentLap: number, currentLapTimeMs: number): void {
    if (!this.isEnabled || currentLap <= 0 || !this.bestRecord || this.bestRecord.frames.length < 2) {
      this.ghostMesh.group.visible = false;
      this.currentWorldPos = null;
      return;
    }

    const frames = this.bestRecord.frames;
    const clampedTime = Math.max(0, Math.min(currentLapTimeMs, this.bestRecord.lapTimeMs));

    // Binary search for surrounding frames [lo, hi]
    let lo = 0;
    let hi = frames.length - 1;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (frames[mid].t <= clampedTime) {
        lo = mid;
      } else {
        hi = mid;
      }
    }

    const f0 = frames[lo];
    const f1 = frames[hi];
    const span = Math.max(1e-3, f1.t - f0.t);
    const alpha = Math.max(0, Math.min(1, (clampedTime - f0.t) / span));

    const x = THREE.MathUtils.lerp(f0.x, f1.x, alpha);
    const z = THREE.MathUtils.lerp(f0.z, f1.z, alpha);
    const heading = lerpAngle(f0.heading, f1.heading, alpha);
    const steer = THREE.MathUtils.lerp(f0.steer, f1.steer, alpha);
    const drs = THREE.MathUtils.lerp(f0.drs, f1.drs, alpha);
    const pitch = THREE.MathUtils.lerp(f0.pitch, f1.pitch, alpha);
    const roll = THREE.MathUtils.lerp(f0.roll, f1.roll, alpha);
    const spin = THREE.MathUtils.lerp(f0.spin, f1.spin, alpha);

    this.ghostMesh.group.visible = true;
    this.ghostMesh.syncGhostPose(x, z, heading, steer, drs, pitch, roll, spin);
    this.currentWorldPos = { x, z };
  }

  /**
   * Queries the Ghost record's exact elapsed time at track distance `currS` for real-time live delta!
   */
  public getGhostTimeAtTrackS(currS: number): number | null {
    if (!this.bestRecord || this.bestRecord.frames.length < 2) return null;
    const frames = this.bestRecord.frames;

    // Monotonic scan / binary search on s (ignoring rare wrap edge on frame 0)
    let lo = 1;
    let hi = frames.length - 1;
    if (currS <= frames[1].s) return frames[1].t * (currS / Math.max(1, frames[1].s));
    if (currS >= frames[hi].s) return this.bestRecord.lapTimeMs;

    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (frames[mid].s <= currS) {
        lo = mid;
      } else {
        hi = mid;
      }
    }

    const f0 = frames[lo];
    const f1 = frames[hi];
    const ds = Math.max(0.01, f1.s - f0.s);
    const alpha = Math.max(0, Math.min(1, (currS - f0.s) / ds));
    return THREE.MathUtils.lerp(f0.t, f1.t, alpha);
  }

  private pushFrame(car: CarState, lapTimeMs: number, trackS: number): void {
    this.recordingFrames.push({
      t: Math.round(lapTimeMs),
      s: round3(trackS),
      x: round3(car.position.x),
      z: round3(car.position.z),
      heading: round3(car.heading),
      steer: round3(car.steerAngle),
      drs: round3(car.drsFlapOpen),
      pitch: round3(car.pitchAngle),
      roll: round3(car.rollAngle),
      spin: round3(car.rearWheelSpin),
    });
  }

  private saveToStorage(): void {
    if (!this.bestRecord) return;
    RaceStorage.saveGhostRecord(this.circuitId, this.bestRecord);
  }
}
