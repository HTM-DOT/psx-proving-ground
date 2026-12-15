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
 * PROP-089: Compute pulled-in third-person orbit distance inside interiors (1.8–2.4 m)
 * scaled smoothly by room size so small rooms never push the camera into walls.
 */
export function getInteriorCamDist(desiredDist, interior) {
  const minRoom = interior && interior.size
    ? Math.min(interior.size.W || 3.2, interior.size.D || 3.2)
    : 3.2;
  const maxIndoorDist = Math.max(1.8, Math.min(2.4, minRoom * 0.62));
  const d = typeof desiredDist === 'number' ? desiredDist : 2.2;
  return Math.max(1.4, Math.min(d, maxIndoorDist));
}

/**
 * Zero-allocation slab raycast against an oriented box in local space.
 * Returns parametric t in [0, tLimit] on hit, or -1 on miss.
 */
function slabHitLocal(lox, owy, loz, dlx, sdy, dlz, ex, ey, ez, tLimit) {
  let tMin = 0.0;
  let tMax = tLimit;
  if (Math.abs(dlx) < 1e-6) {
    if (lox < -ex || lox > ex) return -1;
  } else {
    const inv = 1.0 / dlx;
    let t1 = (-ex - lox) * inv, t2 = (ex - lox) * inv;
    if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
    if (t1 > tMin) tMin = t1;
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax) return -1;
  }
  if (Math.abs(sdy) < 1e-6) {
    if (owy < -ey || owy > ey) return -1;
  } else {
    const inv = 1.0 / sdy;
    let t1 = (-ey - owy) * inv, t2 = (ey - owy) * inv;
    if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
    if (t1 > tMin) tMin = t1;
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax) return -1;
  }
  if (Math.abs(dlz) < 1e-6) {
    if (loz < -ez || loz > ez) return -1;
  } else {
    const inv = 1.0 / dlz;
    let t1 = (-ez - loz) * inv, t2 = (ez - loz) * inv;
    if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
    if (t1 > tMin) tMin = t1;
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax) return -1;
  }
  return tMin;
}

/**
 * PROP-089: Zero-allocation segment-vs-OBB clipper against all interior walls,
 * internal partitions, and furniture colliders.
 */
export function clipInteriorSegment(pivX, pivY, pivZ, tgtX, tgtY, tgtZ, cols, cMargin = 0.18) {
  const sdx = tgtX - pivX, sdy = tgtY - pivY, sdz = tgtZ - pivZ;
  const segLen = Math.hypot(sdx, sdy, sdz);
  if (segLen <= 0.04 || !cols || !cols.length) return 1.0;
  let bestT = 1.0;
  for (let i = 0; i < cols.length; i++) {
    const c = cols[i];
    if (!c || !c.solid) continue;
    // Skip very low items (like rugs/doormats) that cannot occlude an eye-level camera
    if ((c.hy || 0) < 0.22 && c.label !== 'wall' && c.label !== 'partition') continue;
    const cYaw = c.yaw || 0;
    const cCos = Math.cos(cYaw), cSin = Math.sin(cYaw);
    const owx = pivX - c.cx, owy = pivY - c.cy, owz = pivZ - c.cz;
    const lox = owx * cCos - owz * cSin;
    const loz = owx * cSin + owz * cCos;
    const dlx = sdx * cCos - sdz * cSin;
    const dlz = sdx * cSin + sdz * cCos;
    const hx = c.hx || 0.2, hy = c.hy || 0.5, hz = c.hz || 0.2;
    const tExp = slabHitLocal(lox, owy, loz, dlx, sdy, dlz, hx + cMargin, hy + cMargin, hz + cMargin, bestT);
    if (tExp < 0) continue;
    if (tExp > 0.005) {
      if (tExp < bestT) bestT = tExp;
    } else {
      const tReal = slabHitLocal(lox, owy, loz, dlx, sdy, dlz, hx + 0.04, hy + 0.04, hz + 0.04, bestT);
      if (tReal >= 0) {
        bestT = Math.min(bestT, Math.max(0.05, tReal));
      } else {
        const elx = lox + dlx * bestT, ewy = owy + sdy * bestT, elz = loz + dlz * bestT;
        if (Math.abs(elx) < hx + cMargin && Math.abs(ewy) < hy + cMargin && Math.abs(elz) < hz + cMargin) {
          bestT = Math.min(bestT, 0.12);
        }
      }
    }
  }
  return bestT;
}

/**
 * PROP-089 / A23 / P77: Pull-in camera collision & strict room-bounds clamp for interiors.
 * Runs a 5-ray narrow sphere-cast against all interior walls & partitions and clamps
 * strictly inside the room box (half-extents) so the camera never clips into the void.
 * Supports both pocket interiors and seamless world-space interiors (`interior.worldSpace`).
 * Mutates `camPos` in place (zero allocations) and returns true if clipped.
 */
export function clipInteriorCamera(pivX, pivY, pivZ, camPos, interior, camYaw = 0) {
  if (!camPos || !interior) return false;
  const cols = interior.colliders;
  const origX = camPos.x, origY = camPos.y, origZ = camPos.z;
  let clipped = false;

  // 1. 5-ray narrow sphere-cast (radius 0.18 m) against walls, partitions & furniture
  const rOff = 0.18;
  const rx = Math.cos(camYaw) * rOff;
  const rz = -Math.sin(camYaw) * rOff;
  let bestT = clipInteriorSegment(pivX, pivY, pivZ, camPos.x, camPos.y, camPos.z, cols, 0.18);
  bestT = Math.min(bestT, clipInteriorSegment(pivX + rx, pivY, pivZ + rz, camPos.x + rx, camPos.y, camPos.z + rz, cols, 0.12));
  bestT = Math.min(bestT, clipInteriorSegment(pivX - rx, pivY, pivZ - rz, camPos.x - rx, camPos.y, camPos.z - rz, cols, 0.12));
  bestT = Math.min(bestT, clipInteriorSegment(pivX, pivY + 0.15, pivZ, camPos.x, camPos.y + 0.15, camPos.z, cols, 0.12));
  bestT = Math.min(bestT, clipInteriorSegment(pivX, pivY - 0.15, pivZ, camPos.x, camPos.y - 0.15, camPos.z, cols, 0.12));

  if (bestT < 0.999) {
    clipped = true;
    const safeT = Math.max(0.08, bestT - 0.025);
    camPos.x = pivX + (camPos.x - pivX) * safeT;
    camPos.y = pivY + (camPos.y - pivY) * safeT;
    camPos.z = pivZ + (camPos.z - pivZ) * safeT;
  }

  // 2. Strict room-bounds clamp in interior local space using true half-extents (A23/P77)
  const hasOrigin = !!(interior.centre || (Number.isFinite(interior.cx) && Number.isFinite(interior.cz)));
  if (hasOrigin && interior.size) {
    const ox = interior.centre ? interior.centre.x : interior.cx;
    const oz = interior.centre ? interior.centre.z : interior.cz;
    const cs = Math.cos(interior.yaw || 0), sn = Math.sin(interior.yaw || 0);
    const pad = 0.28;
    const maxX = Math.max(0.35, (interior.size.W || 3.2) * 0.5 - pad);
    const maxZ = Math.max(0.35, (interior.size.D || 3.2) * 0.5 - pad);
    // For world-space seamless interiors, resolve floorY from world coordinates (cx, cy, cz)
    // and guard against snapping to pocket depth Y = -400.
    let floorY;
    if (interior.worldSpace) {
      if (Number.isFinite(interior.cy)) {
        floorY = interior.cy;
      } else if (interior.centre && Number.isFinite(interior.centre.y)) {
        floorY = interior.centre.y;
      } else if (Number.isFinite(interior.floorY) && interior.floorY > -200) {
        floorY = interior.floorY;
      } else {
        floorY = pivY - 1.55;
      }
    } else {
      floorY = Number.isFinite(interior.floorY) ? interior.floorY : 0;
    }
    const minY = floorY + 0.42;
    const maxY = floorY + (interior.size.H || 3.0) - pad;
    const dx = camPos.x - ox, dz = camPos.z - oz;
    const rawLx = dx * cs - dz * sn;
    const rawLz = dx * sn + dz * cs;
    const lx = rawLx < -maxX ? -maxX : (rawLx > maxX ? maxX : rawLx);
    const lz = rawLz < -maxZ ? -maxZ : (rawLz > maxZ ? maxZ : rawLz);
    if (lx !== rawLx || lz !== rawLz) clipped = true;
    camPos.x = ox + lx * cs + lz * sn;
    camPos.z = oz - lx * sn + lz * cs;
    if (camPos.y < minY) { camPos.y = minY; clipped = true; }
    else if (camPos.y > maxY) { camPos.y = maxY; clipped = true; }
  }

  const ddx = camPos.x - origX, ddy = camPos.y - origY, ddz = camPos.z - origZ;
  return clipped || (ddx * ddx + ddy * ddy + ddz * ddz) > 1e-4;
}

/**
 * PROP-94 / PROP-089 / A23 / P77: Unified world camera clipper delegating to resolveCameraCollision
 * (5-point terrain slope clearance + Segment-vs-OBB occlusion, zero allocations).
 * When `interior` is provided, enforces tight interior wall/partition pull-in clamp
 * and propagates the real `camYaw` so the 5 lateral occlusion rays follow the player's facing direction.
 * For `interior.worldSpace` seamless walk-in interiors, clips against world wall OBBs and interior-local
 * bounds without snapping to pocket depth Y = -400.
 * Returns true if the camera position was pulled in or lifted by collision.
 */
export function clipCameraToWorld(px, py, pz, camPos, track, skipCarLift, interior, camYaw) {
  if (!camPos) return false;
  if (interior) {
    let resolvedYaw = 0;
    if (typeof camYaw === 'number' && Number.isFinite(camYaw)) {
      resolvedYaw = camYaw;
    } else {
      const dxYaw = camPos.x - px, dzYaw = camPos.z - pz;
      if (dxYaw * dxYaw + dzYaw * dzYaw > 1e-6) {
        resolvedYaw = Math.atan2(dxYaw, dzYaw);
      }
    }
    if (interior.worldSpace) {
      const origX = camPos.x, origY = camPos.y, origZ = camPos.z;
      let clipped = false;
      if (track) {
        _focusScratch.x = px;
        _focusScratch.y = py;
        _focusScratch.z = pz;
        _optsScratch.minClearance = 0.45;
        _optsScratch.pad = 0.28;
        _optsScratch.keepOut = 0;
        resolveCameraCollision(_focusScratch, camPos, track, _optsScratch);
      }
      if ((interior.colliders && interior.colliders.length) || interior.size) {
        clipped = clipInteriorCamera(px, py, pz, camPos, interior, resolvedYaw);
      }
      const dx = camPos.x - origX, dy = camPos.y - origY, dz = camPos.z - origZ;
      return clipped || (dx * dx + dy * dy + dz * dz) > 1e-4;
    }
    return clipInteriorCamera(px, py, pz, camPos, interior, resolvedYaw);
  }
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
