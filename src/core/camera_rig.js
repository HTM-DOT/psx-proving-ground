import { resolveCameraCollision } from '../shared/camera.js';

/**
 * PROP-96: Hoisted per-vehicle calibrated driver eye / hood mount table
 * (all 8 vehicles, zero per-frame heap allocation).
 */
export const SEATS = Object.freeze({
  sedan90:   Object.freeze({ sx: -0.22, hy: 0.90, hz: -0.62, cy: 0.84, cz: -0.78 }),
  coupeGT:   Object.freeze({ sx: -0.20, hy: 0.78, hz: -0.65, cy: 0.74, cz: -0.82 }),
  rally96:   Object.freeze({ sx: -0.22, hy: 0.88, hz: -0.60, cy: 0.82, cz: -0.76 }),
  pickup4x4: Object.freeze({ sx: -0.26, hy: 1.24, hz: -0.68, cy: 1.18, cz: -0.85 }),
  truckT65:  Object.freeze({ sx: -0.32, hy: 1.94, hz: -1.75, cy: 1.88, cz: -1.95 }),
  bus88:     Object.freeze({ sx: -0.36, hy: 1.84, hz: -3.20, cy: 1.78, cz: -3.55 }),
  monster99: Object.freeze({ sx: -0.26, hy: 1.76, hz: -0.72, cy: 1.70, cz: -0.88 }),
  buggy04:   Object.freeze({ sx:  0.00, hy: 0.86, hz: -0.46, cy: 0.80, cz: -0.62 })
});

const _focusScratch = { x: 0, y: 0, z: 0 };
const _optsScratch = { minClearance: 0.65, pad: 0.28, keepOut: 0 };

/**
 * PROP-94: Unified world camera clipper delegating to resolveCameraCollision
 * (5-point terrain slope clearance + Segment-vs-OBB occlusion, zero allocations).
 * Returns true if the camera position was pulled in or lifted by collision.
 */
export function clipCameraToWorld(px, py, pz, camPos, track, skipCarLift) {
  if (!camPos) return false;
  const origX = camPos.x, origY = camPos.y, origZ = camPos.z;
  _focusScratch.x = px;
  _focusScratch.y = py;
  _focusScratch.z = pz;
  _optsScratch.minClearance = skipCarLift ? 0.45 : 0.65;
  _optsScratch.pad = 0.28;
  _optsScratch.keepOut = skipCarLift ? 0 : 2.35;
  resolveCameraCollision(_focusScratch, camPos, track, _optsScratch);
  const dx = camPos.x - origX, dy = camPos.y - origY, dz = camPos.z - origZ;
  return (dx * dx + dy * dy + dz * dz) > 1e-4;
}
