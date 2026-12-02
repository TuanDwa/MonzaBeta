import { CarState } from '../types';

const OBB_HALF_LENGTH_M = 2.58; // 5.16m F1 chassis collision hull
const OBB_HALF_WIDTH_M = 0.99;  // 1.98m tire-to-tire hull width
const BROADPHASE_RADIUS_SQ = (OBB_HALF_LENGTH_M * 2 + 0.8) ** 2;

const RESTITUTION = 0.16;         // Realistic carbon/rubber energy absorption (no pinball bounce)
const CONTACT_FRICTION = 0.28;    // Wheel-to-wheel / sidepod rubbing friction
const MAX_IMPULSE_DELTA_V = 13.5; // Prevents unrealistic high-speed physics explosions

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export interface CollidableRacer {
  id: string;
  isPlayer: boolean;
  car: CarState;
}

export interface CarCollisionSummary {
  playerHitSeverity: number;
  totalContacts: number;
}

interface OBB2D {
  cx: number;
  cz: number;
  fx: number;
  fz: number;
  rx: number;
  rz: number;
}

function buildOBB(car: CarState): OBB2D {
  const s = Math.sin(car.heading);
  const c = Math.cos(car.heading);
  return {
    cx: car.position.x,
    cz: car.position.z,
    fx: s,
    fz: c,
    rx: -c,
    rz: s,
  };
}

function projectExtent(obb: OBB2D, ax: number, az: number): number {
  return (
    OBB_HALF_LENGTH_M * Math.abs(obb.fx * ax + obb.fz * az) +
    OBB_HALF_WIDTH_M * Math.abs(obb.rx * ax + obb.rz * az)
  );
}

/**
 * 4-Axis Separating Axis Theorem (SAT) test for two 2D Oriented Bounding Boxes.
 * Returns Minimum Translation Vector (nx, nz) pointing from A -> B and overlap depth.
 */
function intersectOBBs(
  a: OBB2D,
  b: OBB2D
): { nx: number; nz: number; overlap: number } | null {
  const dx = b.cx - a.cx;
  const dz = b.cz - a.cz;

  const axes: readonly [number, number][] = [
    [a.fx, a.fz],
    [a.rx, a.rz],
    [b.fx, b.fz],
    [b.rx, b.rz],
  ];

  let minOverlap = Infinity;
  let bestNx = 0;
  let bestNz = 0;

  for (const [ax, az] of axes) {
    const centerDist = dx * ax + dz * az;
    const sumExtents = projectExtent(a, ax, az) + projectExtent(b, ax, az);
    const overlap = sumExtents - Math.abs(centerDist);
    if (overlap <= 0) {
      return null; // Separating axis found -> no contact!
    }
    if (overlap < minOverlap) {
      minOverlap = overlap;
      const sign = centerDist >= 0 ? 1 : -1;
      bestNx = ax * sign;
      bestNz = az * sign;
    }
  }

  // Fallback normal if centers happen to be nearly identical
  const len = Math.hypot(bestNx, bestNz);
  if (len < 1e-5) {
    bestNx = 1;
    bestNz = 0;
  } else {
    bestNx /= len;
    bestNz /= len;
  }

  return { nx: bestNx, nz: bestNz, overlap: minOverlap };
}

function syncLocalSpeedComponents(car: CarState): void {
  const fx = Math.sin(car.heading);
  const fz = Math.cos(car.heading);
  const rx = -Math.cos(car.heading);
  const rz = Math.sin(car.heading);

  car.forwardSpeed = clamp(car.velocity.x * fx + car.velocity.z * fz, -18, 105);
  car.lateralSpeed = clamp(car.velocity.x * rx + car.velocity.z * rz, -8.5, 8.5);
  car.velocity.set(
    fx * car.forwardSpeed + rx * car.lateralSpeed,
    0,
    fz * car.forwardSpeed + rz * car.lateralSpeed
  );
  car.speedKmh = Math.max(0, Math.hypot(car.forwardSpeed, car.lateralSpeed) * 3.6);
}

/**
 * Resolves all-pairs car-to-car physical contact (Player <-> AI and AI <-> AI) at 120Hz:
 * 1. Prevents cars from passing through or becoming permanently stuck inside each other.
 * 2. Applies momentum transfer, kinetic speed loss, and contact-angle tangential friction.
 * 3. Induces believable lateral movement & yaw instability during side-by-side or rear-quarter taps.
 */
export function resolveAllCarCollisions(racers: readonly CollidableRacer[]): CarCollisionSummary {
  const count = racers.length;
  let playerHitSeverity = 0;
  let totalContacts = 0;

  if (count < 2) {
    return { playerHitSeverity: 0, totalContacts: 0 };
  }

  // Pass 1: Impulse, momentum transfer, speed scrub, yaw perturbation & initial depenetration
  // Pass 2: Pure positional relaxation so multi-car Turn 1 packs never stay overlapped
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < count; i++) {
      for (let j = i + 1; j < count; j++) {
        const carA = racers[i].car;
        const carB = racers[j].car;

        const rdx = carB.position.x - carA.position.x;
        const rdz = carB.position.z - carA.position.z;
        const distSq = rdx * rdx + rdz * rdz;
        if (distSq > BROADPHASE_RADIUS_SQ) continue;

        const obbA = buildOBB(carA);
        const obbB = buildOBB(carB);
        const hit = intersectOBBs(obbA, obbB);
        if (!hit) continue;

        const { nx, nz, overlap } = hit;

        // 1. Positional separation (anti-tunneling & anti-stuck)
        const push = overlap * 0.52 + 0.014;
        carA.position.x -= nx * push;
        carA.position.z -= nz * push;
        carB.position.x += nx * push;
        carB.position.z += nz * push;

        if (pass > 0) continue;
        totalContacts++;

        // 2. Relative velocity along contact normal & tangent
        const rvx = carB.velocity.x - carA.velocity.x;
        const rvz = carB.velocity.z - carA.velocity.z;
        const vNormal = rvx * nx + rvz * nz;

        // Tangent vector perpendicular to contact normal
        const tx = -nz;
        const tz = nx;
        const vTangent = rvx * tx + rvz * tz;

        // Apply impulse if cars are closing (or mildly pressed together side-by-side)
        const effectiveClosing = vNormal < 0 ? -vNormal : overlap * 4.5;
        const normalDeltaV = clamp(
          effectiveClosing * (1 + RESTITUTION) * 0.5,
          0.35,
          MAX_IMPULSE_DELTA_V
        );
        const tangentDeltaV = clamp(
          vTangent * CONTACT_FRICTION * 0.5,
          -normalDeltaV * 0.55,
          normalDeltaV * 0.55
        );

        carA.velocity.x -= nx * normalDeltaV - tx * tangentDeltaV;
        carA.velocity.z -= nz * normalDeltaV - tz * tangentDeltaV;
        carB.velocity.x += nx * normalDeltaV - tx * tangentDeltaV;
        carB.velocity.z += nz * normalDeltaV - tz * tangentDeltaV;

        // 3. Realistic energy loss / speed scrub based on impact angle & closing velocity
        const severity = clamp(effectiveClosing / 18.0, 0.05, 1.0);
        const speedScrub = 1 - clamp(0.025 + 0.095 * severity, 0.02, 0.12);
        carA.velocity.multiplyScalar(speedScrub);
        carB.velocity.multiplyScalar(speedScrub);

        // 4. Contact-lever yaw instability (wheel-to-wheel rubbing vs nose-to-quarter tap)
        const midContactX = (carA.position.x + carB.position.x) * 0.5;
        const midContactZ = (carA.position.z + carB.position.z) * 0.5;

        const leverA = clamp(
          (midContactX - obbA.cx) * obbA.fx + (midContactZ - obbA.cz) * obbA.fz,
          -2.2,
          2.2
        );
        const leverB = clamp(
          (midContactX - obbB.cx) * obbB.fx + (midContactZ - obbB.cz) * obbB.fz,
          -2.2,
          2.2
        );

        // Cross product of lever * impulse gives rotational kick (bounded so cars wobble realistically without spinning wildly)
        const latImpulseOnA = -(nx * obbA.rx + nz * obbA.rz) * normalDeltaV;
        const latImpulseOnB = (nx * obbB.rx + nz * obbB.rz) * normalDeltaV;

        carA.yawRate = clamp(carA.yawRate - leverA * latImpulseOnA * 0.065, -2.4, 2.4);
        carB.yawRate = clamp(carB.yawRate - leverB * latImpulseOnB * 0.065, -2.4, 2.4);

        syncLocalSpeedComponents(carA);
        syncLocalSpeedComponents(carB);

        if (racers[i].isPlayer || racers[j].isPlayer) {
          playerHitSeverity = Math.max(playerHitSeverity, severity);
        }
      }
    }
  }

  return { playerHitSeverity, totalContacts };
}
