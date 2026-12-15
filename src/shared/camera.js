import { hypot2 } from './math.js';
/**
 * Unified camera collision & terrain clearance solver (PROP-94).
 * Zero per-frame heap allocations; mutates `desiredPos` ({ x, y, z }) in place.
 */

/**
 * PROP-106: Finds the lowest overhead ceiling/overhang underside above (x, baseY, z)
 * using rotated OBB checks against nearby colliders. Returns Infinity if open sky.
 */
export function findCeilingHeight(x, baseY, z, track) {
  if (!track) return Infinity;
  const cols = typeof track.collidersNear === 'function'
    ? track.collidersNear(x, z)
    : (track.colliders || null);
  if (!cols || !cols.length) return Infinity;
  let lowest = Infinity;
  const pad = 0.25;
  for (let i = 0; i < cols.length; i++) {
    const c = cols[i];
    if (!c) continue;
    const roofBot = c.cy - c.hy;
    const roofTop = c.cy + c.hy;
    if (roofBot <= baseY + 0.1 || roofBot >= lowest || roofBot > baseY + 32.0) continue;
    if (roofTop <= baseY + 0.5) continue;
    const dx = x - c.cx;
    const dz = z - c.cz;
    const yaw = c.yaw || 0;
    let lx = dx, lz = dz;
    if (yaw !== 0) {
      const co = Math.cos(yaw), si = Math.sin(yaw);
      lx = dx * co - dz * si;
      lz = dx * si + dz * co;
    }
    if (Math.abs(lx) <= c.hx + pad && Math.abs(lz) <= c.hz + pad) {
      lowest = roofBot;
    }
  }
  return lowest;
}

/**
 * A wall behind the car pulled the chase camera in. If that leaves it closer than `keepOut`
 * metres (horizontally) to the car's pivot, raise it over the roof so it looks down at the car
 * instead of ending up inside the body, while clamping below any overhead ceiling/bridge/awning
 * (`ceilingHeight - 0.25 m`, PROP-106). Mutates `cam` ({x, y, z}).
 */
export function liftOverCar(px, py, pz, cam, keepOut, track) {
  const hd = hypot2(cam.x - px, cam.z - pz);
  if (hd < keepOut) {
    let targetY = Math.max(cam.y, py + (keepOut - hd) * 0.85 + 0.5);
    if (track) {
      const ceilCam = findCeilingHeight(cam.x, py, cam.z, track);
      const ceilCar = findCeilingHeight(px, py, pz, track);
      const ceilY = Math.min(ceilCam, ceilCar);
      if (Number.isFinite(ceilY)) {
        const maxAllowedY = ceilY - 0.25;
        targetY = Math.min(targetY, maxAllowedY);
      }
    }
    cam.y = targetY;
  }
  return cam;
}

function sampleTerrainHeight(track, x, z) {
  if (!track) return 0;
  if (typeof track.sampleHeight === 'function') {
    const h = track.sampleHeight(x, z);
    if (Number.isFinite(h)) return h;
  }
  if (typeof track.getGroundInfo === 'function') {
    const gi = track.getGroundInfo(x, z);
    if (gi && Number.isFinite(gi.height)) return gi.height;
  }
  return 0;
}

/**
 * PROP-94: Resolves building OBB occlusion + 5-point terrain slope clearance along the segment
 * from `focusPt` to `desiredPos`. Used by Chase, On-Foot, and Crash Cam.
 */
export function resolveCameraCollision(focusPt, desiredPos, track, opts) {
  if (!focusPt || !desiredPos) return desiredPos;
  const minClearance = (opts && opts.minClearance != null) ? opts.minClearance : 0.65;
  const pad = (opts && opts.pad != null) ? opts.pad : 0.28;
  const keepOut = (opts && opts.keepOut != null) ? opts.keepOut : 0;

  const fx = focusPt.x, fy = focusPt.y, fz = focusPt.z;
  let dx = desiredPos.x - fx;
  let dy = desiredPos.y - fy;
  let dz = desiredPos.z - fz;

  // 1. Segment-vs-OBB occlusion against nearby buildings/walls (no tMin > 0.02 blind spot)
  if (track) {
    const midX = fx + dx * 0.5;
    const midZ = fz + dz * 0.5;
    const cols = typeof track.collidersNear === 'function'
      ? track.collidersNear(midX, midZ)
      : (track.colliders || null);
    if (cols && cols.length) {
      let bestT = 1.0;
      const segMinX = Math.min(fx, desiredPos.x) - pad;
      const segMaxX = Math.max(fx, desiredPos.x) + pad;
      const segMinZ = Math.min(fz, desiredPos.z) - pad;
      const segMaxZ = Math.max(fz, desiredPos.z) + pad;
      for (let i = 0; i < cols.length; i++) {
        const c = cols[i];
        if (!c || c.hy < 0.35) continue;
        const rad = Math.max(c.hx, c.hz) + pad + 0.5;
        if (c.cx + rad < segMinX || c.cx - rad > segMaxX || c.cz + rad < segMinZ || c.cz - rad > segMaxZ) continue;
        const yaw = c.yaw || 0;
        const co = Math.cos(yaw), si = Math.sin(yaw);
        const relX = fx - c.cx, relY = fy - c.cy, relZ = fz - c.cz;
        const ox = relX * co - relZ * si;
        const oy = relY;
        const oz = relX * si + relZ * co;
        const lx = dx * co - dz * si;
        const ly = dy;
        const lz = dx * si + dz * co;
        const hx = c.hx + pad, hy = c.hy + pad * 0.5, hz = c.hz + pad;

        let tMin = 0.0;
        let tMax = bestT;
        // X slab
        if (Math.abs(lx) < 1e-8) {
          if (ox < -hx || ox > hx) continue;
        } else {
          let t1 = (-hx - ox) / lx, t2 = (hx - ox) / lx;
          if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
          if (t1 > tMin) tMin = t1;
          if (t2 < tMax) tMax = t2;
          if (tMin > tMax) continue;
        }
        // Y slab
        if (Math.abs(ly) < 1e-8) {
          if (oy < -hy || oy > hy) continue;
        } else {
          let t1 = (-hy - oy) / ly, t2 = (hy - oy) / ly;
          if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
          if (t1 > tMin) tMin = t1;
          if (t2 < tMax) tMax = t2;
          if (tMin > tMax) continue;
        }
        // Z slab
        if (Math.abs(lz) < 1e-8) {
          if (oz < -hz || oz > hz) continue;
        } else {
          let t1 = (-hz - oz) / lz, t2 = (hz - oz) / lz;
          if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
          if (t1 > tMin) tMin = t1;
          if (t2 < tMax) tMax = t2;
          if (tMin > tMax) continue;
        }
        if (tMax >= 0.0 && tMin < bestT) {
          bestT = Math.max(0.08, tMin - 0.04);
        }
      }
      if (bestT < 1.0) {
        desiredPos.x = fx + dx * bestT;
        desiredPos.y = fy + dy * bestT;
        desiredPos.z = fz + dz * bestT;
        dx = desiredPos.x - fx;
        dy = desiredPos.y - fy;
        dz = desiredPos.z - fz;
      }
    }
  }

  if (keepOut > 0) {
    liftOverCar(fx, fy, fz, desiredPos, keepOut, track);
    dy = desiredPos.y - fy;
  }

  // 2. 5-point terrain slope clearance along ray so camera never clips into hills/embankments
  if (track) {
    let requiredLift = 0;
    for (let s = 1; s <= 5; s++) {
      const frac = s * 0.2;
      const sx = fx + dx * frac;
      const sy = fy + dy * frac;
      const sz = fz + dz * frac;
      const gy = sampleTerrainHeight(track, sx, sz);
      const minY = gy + minClearance;
      if (sy < minY) {
        // Lift the endpoint proportionally so the ray clears the intermediate ridge
        const neededEndY = fy + ((minY - fy) / frac);
        const lift = neededEndY - desiredPos.y;
        if (lift > requiredLift) requiredLift = lift;
      }
    }
    if (requiredLift > 0) {
      desiredPos.y += Math.min(requiredLift, 6.0);
    }
    // Final guarantee at exact camera position
    const endGy = sampleTerrainHeight(track, desiredPos.x, desiredPos.z);
    if (desiredPos.y < endGy + minClearance) {
      desiredPos.y = endGy + minClearance;
    }
    // PROP-106: Never let terrain/keepOut lift push camera through an overhead ceiling/bridge/awning
    const endCeil = findCeilingHeight(desiredPos.x, Math.min(fy, endGy + 0.5), desiredPos.z, track);
    if (Number.isFinite(endCeil) && desiredPos.y > endCeil - 0.25) {
      desiredPos.y = Math.max(endGy + 0.25, endCeil - 0.25);
    }
  }

  return desiredPos;
}
