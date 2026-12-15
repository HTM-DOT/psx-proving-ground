// The player on foot: 2.5D walking, running with stamina, jumping with gravity & ceiling clip,
// automatic 0.35 m step-up & 0.40-1.35 m low wall/fence mantle/vault, bench sitting,
// climbable vehicle hoods/roofs & ledges, airborne cliff blocking, shoreline blocking,
// swept vehicle collision with HP/knockdown, raycasted safe vehicle exit/entry with door-step animation.
// Pure state and maths; zero per-frame heap allocations in step().

const R = 0.32; // body radius
const PLAYER_H = 1.75; // player standing height
const WALK = 1.7, RUN = 5.2;
const STEP_UP = 0.35; // a curb, porch, or low ledge is a step; anything taller is a wall
const STEP_DOWN = 0.35; // curb or downhill step-down snap threshold (avoids airborne flicker)
const MANTLE_MIN = 0.38; // minimum ledge height above feet to trigger mantle/vault
const MANTLE_MAX = 1.35; // maximum low wall/fence/ledge height for mantle/vault (PROP-093)
const MANTLE_DUR = 0.30; // seconds for mantle/vault arc
const GRAVITY = 22.0; // m/s^2
const JUMP_VEL = 7.2; // m/s
const WATER_LIMIT = -0.45; // below this depth is impassable water on open-world maps

/** Push a circle out of an oriented box (collider convention: yaw as in the physics). */
function pushOutOfBox(p, c, r) {
  const dx = p.x - c.cx, dz = p.z - c.cz;
  const lim = Math.max(c.hx, c.hz) + r + 1;
  if (dx > lim || dx < -lim || dz > lim || dz < -lim) return false;
  const yaw = c.yaw || 0, co = Math.cos(yaw), si = Math.sin(yaw);
  // world -> box local: the physics' OBBs put local x along (cos yaw, -sin yaw)
  const lx = dx * co - dz * si, lz = dx * si + dz * co;
  const qx = Math.max(-c.hx, Math.min(c.hx, lx)), qz = Math.max(-c.hz, Math.min(c.hz, lz));
  const ox = lx - qx, oz = lz - qz;
  const d2 = ox * ox + oz * oz;
  if (d2 >= r * r) return false;
  let nx, nz, pen;
  if (d2 > 1e-8) { const d = Math.sqrt(d2); nx = ox / d; nz = oz / d; pen = r - d; }
  else { // centre inside: leave through the nearest face
    const ex = c.hx - Math.abs(lx), ez = c.hz - Math.abs(lz);
    if (ex < ez) { nx = Math.sign(lx) || 1; nz = 0; pen = ex + r; } else { nx = 0; nz = Math.sign(lz) || 1; pen = ez + r; }
  }
  // back to world
  p.x += (nx * co + nz * si) * pen;
  p.z += (-nx * si + nz * co) * pen;
  return true;
}

/** Test if 2D point (x, z) is inside an OBB expanded by pad (zero-alloc). */
function pointInOBB(x, z, c, pad) {
  const dx = x - c.cx, dz = z - c.cz;
  const lim = Math.max(c.hx, c.hz) + pad + 0.5;
  if (dx > lim || dx < -lim || dz > lim || dz < -lim) return false;
  const yaw = c.yaw || 0, co = Math.cos(yaw), si = Math.sin(yaw);
  const lx = dx * co - dz * si, lz = dx * si + dz * co;
  return Math.abs(lx) <= c.hx + pad && Math.abs(lz) <= c.hz + pad;
}

/**
 * PROP-60 / PROP-64 / PROP-68: 2D segment-vs-OBB occlusion test (zero-alloc).
 * Returns true if the horizontal segment (x0,z0)->(x1,z1) at height refY intersects any solid OBB.
 */
export function segmentBlocked(x0, z0, x1, z1, refY, cols, pad = 0.12) {
  if (!cols || !cols.length) return false;
  const sdx = x1 - x0, sdz = z1 - z0;
  const segLen = Math.hypot(sdx, sdz);
  if (segLen < 1e-4) return false;
  const minX = (x0 < x1 ? x0 : x1) - pad, maxX = (x0 > x1 ? x0 : x1) + pad;
  const minZ = (z0 < z1 ? z0 : z1) - pad, maxZ = (z0 > z1 ? z0 : z1) + pad;
  for (let i = 0; i < cols.length; i++) {
    const c = cols[i];
    if (!c) continue;
    const top = c.cy + c.hy, bot = c.cy - c.hy;
    if (top < refY + STEP_UP || bot > refY + PLAYER_H) continue;
    const rad = Math.max(c.hx, c.hz) + pad + 0.5;
    if (c.cx + rad < minX || c.cx - rad > maxX || c.cz + rad < minZ || c.cz - rad > maxZ) continue;
    const yaw = c.yaw || 0, co = Math.cos(yaw), si = Math.sin(yaw);
    // Transform segment start and delta into box local space
    const ox = (x0 - c.cx) * co - (z0 - c.cz) * si;
    const oz = (x0 - c.cx) * si + (z0 - c.cz) * co;
    const lx = sdx * co - sdz * si;
    const lz = sdx * si + sdz * co;
    const hx = c.hx + pad, hz = c.hz + pad;
    let tMin = 0, tMax = 1;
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
    if (tMin <= tMax && tMax >= 0 && tMin <= 1) return true;
  }
  return false;
}

/** PROP-63: Swept segment (prev -> curr vehicle pos) vs player capsule OBB check (zero-alloc). */
function sweptCarHit(p, car, dt, out) {
  const vx = car.vx || 0, vz = car.vz || 0;
  const segX = vx * dt, segZ = vz * dt;
  const segLen2 = segX * segX + segZ * segZ;
  let hitX = car.x, hitZ = car.z;
  if (segLen2 > 0.04) {
    const p0x = car.x - segX, p0z = car.z - segZ;
    let tSeg = ((p.x - p0x) * segX + (p.z - p0z) * segZ) / segLen2;
    if (tSeg < 0) tSeg = 0; else if (tSeg > 1) tSeg = 1;
    hitX = p0x + segX * tSeg;
    hitZ = p0z + segZ * tSeg;
  }
  const dx = p.x - hitX, dz = p.z - hitZ;
  const co = Math.cos(car.yaw || 0), si = Math.sin(car.yaw || 0);
  const lx = dx * co - dz * si, lz = dx * si + dz * co;
  out.hit = Math.abs(lx) < car.hw + R && Math.abs(lz) < car.hl + R;
  out.hitX = hitX; out.hitZ = hitZ;
  out.lx = lx; out.lz = lz;
  out.co = co; out.si = si;
  return out.hit;
}

export function createOnFoot() {
  const st = {
    active: false,
    pos: { x: 0, y: 0, z: 0 },
    vel: { x: 0, z: 0 },
    vy: 0,
    grounded: true,
    airborne: false,
    yaw: 0, // faces (-sin yaw, -cos yaw), like the cars
    speed: 0,
    phase: 0,
    down: 0, // seconds left lying on the ground after a car hit or moving-car roll
    downYaw: 0,
    lastHit: 0,
    lastHitCooldown: 0,
    lastSafeX: 0,
    lastSafeZ: 0,
    hp: 100,
    maxHp: 100,
    stamina: 1.0,
    staggerT: 0,
    lookYaw: 0,
    umbrella: false,
    flashlight: false,
    faceExpr: 0,
    blinkTimer: 0,
    doorOpenTimer: 0,
    exitSide: -1, // -1 left/driver, +1 right/passenger (PROP-091)
    exitAnimT: 0,
    exitStartX: 0,
    exitStartZ: 0,
    exitEndX: 0,
    exitEndZ: 0,
    exitRoll: false,
    onVehicleRoof: false,
    // PROP-090: Bench sitting state
    seated: false,
    seatX: 0,
    seatY: 0,
    seatZ: 0,
    seatYaw: 0,
    // PROP-093: Low wall/fence mantle/vault state
    mantling: false,
    mantleT: 0,
    mantleStartX: 0,
    mantleStartY: 0,
    mantleStartZ: 0,
    mantleEndX: 0,
    mantleEndY: 0,
    mantleEndZ: 0,
  };

  // Pre-allocated scratch objects for zero per-frame GC in step()
  const _carBox = { cx: 0, cz: 0, hx: 0, hz: 0, yaw: 0 };
  const _propBox = { cx: 0, cz: 0, hx: 0, hz: 0, yaw: 0 };
  const _zeroMove = { x: 0, z: 0, run: false, jump: false };
  const _hitEvent = { type: 'hit', speed: 0, damage: 0, hp: 100 };
  const _fatalEvent = { type: 'fatal_hit', speed: 0, hp: 0 };
  const _waterEvent = { type: 'water_respawn' };
  const _mantleEvent = { type: 'mantle', height: 0 };
  const _giFallback = { height: 0, surface: 'tarmac' };
  const _sweptOut = { hit: false, hitX: 0, hitZ: 0, lx: 0, lz: 0, co: 1, si: 0 };
  const _ptScratch = { x: 0, z: 0 };
  const _enterResult = { car: null, doorX: 0, doorZ: 0, dist: Infinity, isPlayerCar: false, side: -1 };
  const _mantleCand = { found: false, endX: 0, endY: 0, endZ: 0, ledgeH: 0 };
  const _exitTries = [
    [0, 0], [0, 0], [0, 0], [0, 0],
    [0, 0], [0, 0], [0, 0], [0, 0],
  ];
  const _exitSpot = { x: 0, z: 0, lat: 0, lon: 0 };
  const _standCandidates = [
    [0, 0], [0, 0], [0, 0], [0, 0], [0, 0],
  ];
  const _doorAnchorScratch = { x: 0, z: 0, dist: 0, side: -1 };
  let _roofCarId = null;
  let _roofPrevVx = 0;
  let _roofPrevVz = 0;
  let _lastTrack = null;
  let _lastCars = null;

  function sampleGround(track, x, z) {
    if (track && track.getGroundInfo) {
      const gi = track.getGroundInfo(x, z);
      if (gi) return gi;
    }
    _giFallback.height = track && track.sampleHeight ? track.sampleHeight(x, z) : 0;
    _giFallback.surface = 'tarmac';
    return _giFallback;
  }

  function isDeepWater(gi, track) {
    if (!gi || gi.indoor || (track && track.floorY != null)) return false;
    if (gi.surface === 'water') return true;
    const isOpenWorld = !!(track && (track.region || track.mapId === 'cityCross'));
    return isOpenWorld && gi.height < WATER_LIMIT;
  }

  /** Is a spot free of walls (with segment raycast from origin), dynamic vehicles/props, sheer drops, and deep water? */
  function freeAt(track, x, z, refY, cars, props, originX, originZ) {
    const gi = sampleGround(track, x, z);
    if (isDeepWater(gi, track)) return false;
    const gy = gi.height;
    // Reject sheer drops (bridges/cliffs) or high ledges relative to the car's ground level
    if (refY != null && (refY - gy > 1.35 || gy - refY > 1.15)) return false;
    const cols = (track && (track.collidersNear ? track.collidersNear(x, z) : track.colliders)) || [];
    // PROP-60: Segment-vs-OBB raycast from car center to exit point prevents teleporting through thin fences/walls
    if (originX != null && originZ != null) {
      if (segmentBlocked(originX, originZ, x, z, refY != null ? refY : gy, cols, 0.14)) return false;
    }
    const p = _ptScratch;
    p.x = x; p.z = z;
    for (let i = 0; i < cols.length; i++) {
      const c = cols[i];
      const top = c.cy + c.hy;
      if (top < gy + STEP_UP || c.cy - c.hy > gy + PLAYER_H) continue;
      if (pushOutOfBox(p, c, R)) return false;
    }
    if (cars && cars.length) {
      for (let i = 0; i < cars.length; i++) {
        const car = cars[i];
        if (!car) continue;
        _carBox.cx = car.x; _carBox.cz = car.z;
        _carBox.hx = car.hw; _carBox.hz = car.hl;
        _carBox.yaw = car.yaw || 0;
        p.x = x; p.z = z;
        if (pushOutOfBox(p, _carBox, R + 0.18)) return false;
      }
    }
    if (props && props.length) {
      for (let i = 0; i < props.length; i++) {
        const pr = props[i];
        if (!pr || pr.broken || pr.exploded || !pr.pos) continue;
        const rad = pr.radius || 0.48;
        const h = (pr.halfH != null ? pr.halfH : pr.halfHeight) || 0.48;
        if (pr.pos.y + h < gy + STEP_UP || pr.pos.y - h > gy + PLAYER_H) continue;
        _propBox.cx = pr.pos.x; _propBox.cz = pr.pos.z;
        _propBox.hx = rad; _propBox.hz = rad;
        _propBox.yaw = (pr.rot ? pr.rot.y : (pr.yaw || 0));
        p.x = x; p.z = z;
        if (pushOutOfBox(p, _propBox, R + 0.05)) return false;
      }
    }
    return true;
  }

  /**
   * PROP-093: Probe directly ahead of the walker for a climbable low wall/fence/ledge
   * (height in [MANTLE_MIN, MANTLE_MAX]) with clear headroom on top. Zero allocations.
   */
  function findMantleTarget(track, cols, dirX, dirZ) {
    _mantleCand.found = false;
    if (!cols || !cols.length) return false;
    const probeDist = R + 0.46;
    const probeX = st.pos.x + dirX * probeDist;
    const probeZ = st.pos.z + dirZ * probeDist;
    const footY = st.pos.y;
    let bestTop = -Infinity;
    let bestCollider = null;

    for (let i = 0; i < cols.length; i++) {
      const c = cols[i];
      if (!c || c.solid === false) continue;
      if (c.noMantle || c.label === 'roof_parapet') continue;
      if (c.label === 'wall' && (c.hy || 0) > 1.0) continue;
      const top = c.cy + c.hy;
      const ledgeH = top - footY;
      if (ledgeH < MANTLE_MIN || ledgeH > MANTLE_MAX) continue;
      if (c.cy - c.hy > footY + 0.85) continue;
      if (!pointInOBB(probeX, probeZ, c, R * 0.65)) continue;
      if (top > bestTop) {
        bestTop = top;
        bestCollider = c;
      }
    }
    if (!bestCollider) return false;

    // Choose landing point: on top of the ledge (or vaulted just over a thin fence <= 0.35 m thick)
    const minHalf = Math.min(bestCollider.hx || 0.4, bestCollider.hz || 0.4);
    const isThinFence = minHalf <= 0.24;
    const forwardStep = isThinFence ? (R + minHalf * 2 + 0.42) : (R + 0.42);
    const endX = st.pos.x + dirX * forwardStep;
    const endZ = st.pos.z + dirZ * forwardStep;
    const giEnd = sampleGround(track, endX, endZ);
    if (isDeepWater(giEnd, track)) return false;
    if (isThinFence && bestTop - giEnd.height > 2.5) {
      let hasSupport = false;
      for (let i = 0; i < cols.length; i++) {
        const c = cols[i];
        if (!c || c.solid === false || c === bestCollider) continue;
        const cTop = c.cy + c.hy;
        if (bestTop - cTop <= 2.5 && cTop <= bestTop + 0.15 && pointInOBB(endX, endZ, c, R * 0.5)) {
          hasSupport = true;
          break;
        }
      }
      if (!hasSupport) return false;
    }
    const endY = isThinFence ? Math.max(giEnd.height, bestTop - 0.1) : bestTop;

    // Verify headroom & no tall wall blocking the landing spot
    for (let i = 0; i < cols.length; i++) {
      const c = cols[i];
      if (!c || c.solid === false || c === bestCollider) continue;
      const top = c.cy + c.hy;
      const bot = c.cy - c.hy;
      if (top <= endY + 0.15 || bot >= endY + PLAYER_H) continue;
      if (pointInOBB(endX, endZ, c, R * 0.85)) return false;
    }

    _mantleCand.found = true;
    _mantleCand.endX = endX;
    _mantleCand.endY = endY;
    _mantleCand.endZ = endZ;
    _mantleCand.ledgeH = bestTop - footY;
    return true;
  }

  /** PROP-60, PROP-61 & PROP-091: Step out beside a clear door (raycasted) with 0.35 s door-open step animation. */
  function exitCar(sim, track, cars, props) {
    const yaw = sim.yaw, fx = -Math.sin(yaw), fz = -Math.cos(yaw), rx = Math.cos(yaw), rz = -Math.sin(yaw);
    const hw = (sim.spec && sim.spec.halfWidth) || 0.9, hl = (sim.spec && sim.spec.halfLength) || 2.2;
    const carGi = sampleGround(track, sim.pos.x, sim.pos.z);
    const refY = Math.min(sim.pos.y, carGi.height);
    _exitTries[0][0] = -(hw + 0.58); _exitTries[0][1] = -0.18;
    _exitTries[1][0] = -(hw + 0.98); _exitTries[1][1] = -0.18;
    _exitTries[2][0] = hw + 0.58;    _exitTries[2][1] = -0.18;
    _exitTries[3][0] = hw + 0.98;    _exitTries[3][1] = -0.18;
    _exitTries[4][0] = 0;            _exitTries[4][1] = hl + 0.78;
    _exitTries[5][0] = 0;            _exitTries[5][1] = -(hl + 0.78);
    _exitTries[6][0] = -(hw + 0.68); _exitTries[6][1] = hl + 0.4;
    _exitTries[7][0] = hw + 0.68;    _exitTries[7][1] = hl + 0.4;
    let spot = null;
    for (let i = 0; i < _exitTries.length; i++) {
      const lat = _exitTries[i][0], lon = _exitTries[i][1];
      const x = sim.pos.x + rx * lat + fx * lon, z = sim.pos.z + rz * lat + fz * lon;
      if (freeAt(track, x, z, refY, cars, props, sim.pos.x, sim.pos.z)) {
        _exitSpot.x = x; _exitSpot.z = z; _exitSpot.lat = lat; _exitSpot.lon = lon;
        spot = _exitSpot;
        break;
      }
    }
    if (!spot) return false;
    const gi = sampleGround(track, spot.x, spot.z);
    const vx = (sim.vel && sim.vel.x) || 0;
    const vz = (sim.vel && sim.vel.z) || 0;
    const carSpd = Math.hypot(vx, vz);

    st.active = true;
    st.seated = false;
    st.mantling = false;
    st.exitSide = spot.lat > 0.1 ? 1 : -1;
    st.lastSafeX = spot.x; st.lastSafeZ = spot.z;
    st.doorOpenTimer = 0.35;
    st.onVehicleRoof = false;
    // PROP-61: Align player yaw forward with car/camera (eliminates 90-degree profile snap)
    st.yaw = yaw;

    if (carSpd <= 3.0) {
      // PROP-091: Smooth 0.35 s step-out from open door sill to clear sidewalk spot
      const sillLat = st.exitSide * (hw + 0.12);
      st.exitStartX = sim.pos.x + rx * sillLat + fx * -0.12;
      st.exitStartZ = sim.pos.z + rz * sillLat + fz * -0.12;
      st.exitEndX = spot.x;
      st.exitEndZ = spot.z;
      st.exitAnimT = 0.35;
      st.pos.x = st.exitStartX;
      st.pos.z = st.exitStartZ;
      st.pos.y = gi.height;
      // PROP-60: Engage automatic parking handbrake when exiting at low speed
      sim.parkedHandbrake = true;
      st.vel.x = 0; st.vel.z = 0; st.vy = 0;
      st.grounded = true; st.airborne = false;
      st.speed = 0; st.down = 0; st.exitRoll = false;
    } else {
      // PROP-60: Moving-car eject — inherit 45% vehicle velocity + roll animation
      st.exitAnimT = 0;
      st.pos.x = spot.x; st.pos.z = spot.z; st.pos.y = gi.height;
      sim.parkedHandbrake = false;
      st.vel.x = vx * 0.45; st.vel.z = vz * 0.45;
      st.vy = Math.min(4.2, 2.2 + carSpd * 0.08);
      st.grounded = false; st.airborne = true;
      st.speed = carSpd * 0.45;
      st.down = Math.min(1.6, 0.55 + carSpd * 0.06);
      st.downYaw = Math.atan2(vx, vz);
      st.exitRoll = true;
    }
    return true;
  }

  /** Compute nearest unoccluded door anchor (left or right) for a vehicle; returns null if blocked or out of reach. */
  function doorAnchorFor(cx, cz, cy, yaw, hw, track, maxDist = 1.85) {
    const rx = Math.cos(yaw || 0), rz = -Math.sin(yaw || 0);
    const off = (hw || 0.9) + 0.5;
    const cols = (track && (track.collidersNear ? track.collidersNear(st.pos.x, st.pos.z) : track.colliders)) || null;
    let bestD = maxDist, bestX = 0, bestZ = 0, bestSide = -1, found = false;
    for (let s = -1; s <= 1; s += 2) {
      const dx = cx + rx * off * s;
      const dz = cz + rz * off * s;
      const d = Math.hypot(st.pos.x - dx, st.pos.z - dz);
      if (d >= bestD) continue;
      if (cols && segmentBlocked(st.pos.x, st.pos.z, dx, dz, st.pos.y, cols, 0.12)) continue;
      bestD = d; bestX = dx; bestZ = dz; bestSide = s; found = true;
    }
    if (!found) return null;
    _doorAnchorScratch.x = bestX;
    _doorAnchorScratch.z = bestZ;
    _doorAnchorScratch.dist = bestD;
    _doorAnchorScratch.side = bestSide;
    return _doorAnchorScratch;
  }

  /** PROP-64: Close enough (< 1.85 m) to a valid, unoccluded left/right door anchor of an upright, slow car? */
  function canEnter(sim, track) {
    if (!st.active || st.down > 0 || st.exitAnimT > 0 || !sim || !sim.pos) return false;
    if (Math.abs(sim.pos.y - st.pos.y) >= 1.8) return false;
    if (Math.abs(sim.roll || 0) >= 0.9 || Math.abs(sim.pitch || 0) >= 0.9) return false;
    const vx = (sim.vel && sim.vel.x) || 0, vz = (sim.vel && sim.vel.z) || 0;
    if (Math.hypot(vx, vz) >= 3.5) return false;
    const hw = (sim.spec && sim.spec.halfWidth) || 0.9;
    return !!doorAnchorFor(sim.pos.x, sim.pos.z, sim.pos.y, sim.yaw, hw, track, 1.85);
  }

  /** PROP-64: Find nearest enterable vehicle (player car OR any stopped/parked traffic/AI car) with clear door LOS. */
  function findEnterableCar(playerSimOrCars, carsOrTrack, maybeTrack) {
    // Support both (playerSim, cars, track) and legacy (cars, track) call signatures
    let playerSim = playerSimOrCars;
    let cars = carsOrTrack;
    let track = maybeTrack;
    if (Array.isArray(playerSimOrCars)) {
      playerSim = null;
      cars = playerSimOrCars;
      track = carsOrTrack;
    }
    _enterResult.car = null;
    _enterResult.dist = Infinity;
    _enterResult.isPlayerCar = false;
    _enterResult.side = -1;
    if (!st.active || st.down > 0) return null;
    if (playerSim && playerSim.pos && canEnter(playerSim, track)) {
      const hw = (playerSim.spec && playerSim.spec.halfWidth) || 0.9;
      const anc = doorAnchorFor(playerSim.pos.x, playerSim.pos.z, playerSim.pos.y, playerSim.yaw, hw, track, 1.85);
      if (anc) {
        _enterResult.car = playerSim;
        _enterResult.doorX = anc.x;
        _enterResult.doorZ = anc.z;
        _enterResult.dist = anc.dist;
        _enterResult.isPlayerCar = true;
        _enterResult.side = anc.side;
      }
    }
    if (cars && cars.length) {
      for (let i = 0; i < cars.length; i++) {
        const car = cars[i];
        if (!car) continue;
        const cx = car.pos ? car.pos.x : car.x;
        const cz = car.pos ? car.pos.z : car.z;
        const cy = car.pos ? car.pos.y : (car.y != null ? car.y : st.pos.y);
        const cvx = car.vel ? (car.vel.x || 0) : (car.vx || 0);
        const cvz = car.vel ? (car.vel.z || 0) : (car.vz || 0);
        const spd = Math.hypot(cvx, cvz);
        if (spd >= 3.5) continue;
        if (Math.abs(cy - st.pos.y) >= 1.8) continue;
        const chw = (car.spec && car.spec.halfWidth) || car.hw || 0.9;
        const anc = doorAnchorFor(cx, cz, cy, car.yaw || 0, chw, track, Math.min(1.85, _enterResult.dist));
        if (anc) {
          _enterResult.car = car;
          _enterResult.doorX = anc.x;
          _enterResult.doorZ = anc.z;
          _enterResult.dist = anc.dist;
          _enterResult.isPlayerCar = false;
          _enterResult.side = anc.side;
        }
      }
    }
    return _enterResult.car ? _enterResult : null;
  }

  /** PROP-090: Sit down on a public bench or indoor chair. */
  function sitAt(x, y, z, yaw) {
    st.seated = true;
    st.mantling = false;
    st.seatX = x;
    st.seatY = y;
    st.seatZ = z;
    st.seatYaw = yaw;
    st.pos.x = x;
    st.pos.y = y;
    st.pos.z = z;
    st.yaw = yaw;
    st.vel.x = 0;
    st.vel.z = 0;
    st.vy = 0;
    st.speed = 0;
    st.grounded = true;
    st.airborne = false;
  }

  /** A07: Vertical capsule clearance check [gy, gy + PLAYER_H] against static colliders & vehicles. */
  function hasStandingClearance(cx, cz, gy, track, cars) {
    const cols = (track && (track.collidersNear ? track.collidersNear(cx, cz) : track.colliders)) || null;
    if (cols && cols.length) {
      for (let i = 0; i < cols.length; i++) {
        const c = cols[i];
        if (!c || c.solid === false) continue;
        const top = c.cy + c.hy;
        const bot = c.cy - c.hy;
        // Skip floor/seat below step height or anything fully above standing head height
        if (top <= gy + STEP_UP + 0.04 || bot >= gy + PLAYER_H + 0.02) continue;
        if (pointInOBB(cx, cz, c, R * 0.85)) return false;
      }
    }
    if (cars && cars.length) {
      for (let i = 0; i < cars.length; i++) {
        const car = cars[i];
        if (!car) continue;
        const carBaseY = car.y != null ? car.y : gy;
        const carRoofH = car.h != null ? car.h : 1.42;
        if (carBaseY + carRoofH <= gy + 0.12 || carBaseY >= gy + PLAYER_H) continue;
        _carBox.cx = car.x; _carBox.cz = car.z;
        _carBox.hx = car.hw; _carBox.hz = car.hl;
        _carBox.yaw = car.yaw || 0;
        if (pointInOBB(cx, cz, _carBox, R + 0.08)) return false;
      }
    }
    return true;
  }

  /** A07 / PROP-090: Stand up from a bench or chair only when vertical capsule headroom is clear. */
  function standUp(trackArg, carsArg) {
    if (!st.seated) return true;
    const track = trackArg || _lastTrack;
    const cars = carsArg || _lastCars;
    const fx = -Math.sin(st.seatYaw), fz = -Math.cos(st.seatYaw);
    const rx = Math.cos(st.seatYaw), rz = -Math.sin(st.seatYaw);
    // Candidate offsets: forward off bench, slightly further forward, side steps, in-place
    _standCandidates[0][0] = fx * 0.42; _standCandidates[0][1] = fz * 0.42;
    _standCandidates[1][0] = fx * 0.68; _standCandidates[1][1] = fz * 0.68;
    _standCandidates[2][0] = rx * 0.55 + fx * 0.20; _standCandidates[2][1] = rz * 0.55 + fz * 0.20;
    _standCandidates[3][0] = -rx * 0.55 + fx * 0.20; _standCandidates[3][1] = -rz * 0.55 + fz * 0.20;
    _standCandidates[4][0] = 0; _standCandidates[4][1] = 0;
    for (let i = 0; i < _standCandidates.length; i++) {
      const cx = st.seatX + _standCandidates[i][0];
      const cz = st.seatZ + _standCandidates[i][1];
      const gi = sampleGround(track, cx, cz);
      if (isDeepWater(gi, track)) continue;
      if (hasStandingClearance(cx, cz, gi.height, track, cars)) {
        st.seated = false;
        st.pos.x = cx;
        st.pos.z = cz;
        st.pos.y = gi.height;
        st.vel.x = 0;
        st.vel.z = 0;
        return true;
      }
    }
    // All stand-up spots blocked by overhead ceiling or parked vehicle: stay seated safely
    return false;
  }

  /**
   * @param {number} dt
   * @param {{x:number, z:number, run:boolean, jump?:boolean}} move world-space wish direction, length 0..1
   * @param {any} track colliders, ground
   * @param {{x:number,z:number,y?:number,h?:number,hoodH?:number,yaw:number,hw:number,hl:number,vx:number,vz:number}[]} cars moving and parked cars
   * @param {any[]} [props] dynamic world props (crates, barrels, barriers, poles)
   */
  function step(dt, move, track, cars, props) {
    _lastTrack = track || _lastTrack;
    _lastCars = cars || _lastCars;
    if (!st.active) return null;
    let event = null;
    const safeDt = Math.max(dt, 1e-4);
    st.blinkTimer += dt;
    if (st.blinkTimer > 4.4) st.blinkTimer -= 4.4;
    if (st.doorOpenTimer > 0) st.doorOpenTimer = Math.max(0, st.doorOpenTimer - dt);
    if (st.staggerT > 0) st.staggerT = Math.max(0, st.staggerT - dt);
    if (st.lastHitCooldown > 0) st.lastHitCooldown = Math.max(0, st.lastHitCooldown - dt);

    // PROP-091 + A43/P81: Smooth 0.35 s step-out animation from vehicle door sill (with live sweptCarHit)
    if (st.exitAnimT > 0) {
      st.exitAnimT = Math.max(0, st.exitAnimT - dt);
      const u = 1 - st.exitAnimT / 0.35;
      const s = u * u * (3 - 2 * u);
      st.pos.x = st.exitStartX + (st.exitEndX - st.exitStartX) * s;
      st.pos.z = st.exitStartZ + (st.exitEndZ - st.exitStartZ) * s;
      const giExit = sampleGround(track, st.pos.x, st.pos.z);
      st.pos.y = giExit.height;
      st.speed = 1.6;
      st.phase += dt * 6.5;
      st.grounded = true;
      st.airborne = false;
      if (cars && cars.length && st.lastHitCooldown <= 0) {
        for (let i = 0; i < cars.length; i++) {
          const car = cars[i];
          if (!car) continue;
          const v = Math.hypot(car.vx || 0, car.vz || 0);
          if (v <= 2.5) continue;
          const carBaseY = car.y != null ? car.y : st.pos.y;
          const carRoofH = car.h != null ? car.h : 1.38;
          if (st.pos.y >= carBaseY + carRoofH - 0.08 || st.pos.y + PLAYER_H <= carBaseY) continue;
          if (sweptCarHit(st.pos, car, dt, _sweptOut)) {
            st.exitAnimT = 0;
            st.lastHitCooldown = 0.45;
            _carBox.cx = _sweptOut.hitX;
            _carBox.cz = _sweptOut.hitZ;
            _carBox.hx = car.hw;
            _carBox.hz = car.hl;
            _carBox.yaw = car.yaw || 0;
            pushOutOfBox(st.pos, _carBox, R);
            const dmg = v > 24.0 ? st.maxHp : Math.max(8, Math.round((v - 2.5) * 4.5));
            st.hp = Math.max(0, st.hp - dmg);
            st.down = Math.min(3.0, 0.9 + v * 0.08);
            st.downYaw = Math.atan2(car.vx, car.vz);
            st.vel.x = car.vx * 0.8; st.vel.z = car.vz * 0.8;
            st.vy = Math.max(st.vy, Math.min(8.5, 2.0 + v * 0.22));
            st.grounded = false;
            st.airborne = true;
            st.staggerT = 0.8;
            if (st.hp <= 0) {
              _fatalEvent.speed = v;
              _fatalEvent.hp = 0;
              return _fatalEvent;
            }
            _hitEvent.speed = v;
            _hitEvent.damage = dmg;
            _hitEvent.hp = st.hp;
            return _hitEvent;
          }
        }
      }
      return null;
    }

    // PROP-090: Bench sitting idle & gentle HP/stamina recovery; moving or jumping stands up
    if (st.seated) {
      // B10: Even while seated, test sweptCarHit against moving vehicles (v > 2.5)
      if (cars && cars.length) {
        for (let i = 0; i < cars.length; i++) {
          const car = cars[i];
          if (!car) continue;
          const v = Math.hypot(car.vx || 0, car.vz || 0);
          if (v <= 2.5) continue;
          const carBaseY = car.y != null ? car.y : st.seatY;
          const carRoofH = car.h != null ? car.h : 1.38;
          if (st.seatY >= carBaseY + carRoofH - 0.08 || st.seatY + PLAYER_H <= carBaseY) continue;
          if (sweptCarHit(st.pos, car, dt, _sweptOut)) {
            st.seated = false;
            st.lastHitCooldown = 0.45;
            _carBox.cx = _sweptOut.hitX;
            _carBox.cz = _sweptOut.hitZ;
            _carBox.hx = car.hw;
            _carBox.hz = car.hl;
            _carBox.yaw = car.yaw || 0;
            pushOutOfBox(st.pos, _carBox, R);
            const dmg = v > 24.0 ? st.maxHp : Math.max(8, Math.round((v - 2.5) * 4.5));
            st.hp = Math.max(0, st.hp - dmg);
            st.down = Math.min(3.0, 0.9 + v * 0.08);
            st.downYaw = Math.atan2(car.vx, car.vz);
            st.vel.x = car.vx * 0.8; st.vel.z = car.vz * 0.8;
            st.vy = Math.max(st.vy, Math.min(8.5, 2.0 + v * 0.22));
            st.grounded = false;
            st.airborne = true;
            st.staggerT = 0.8;
            if (st.hp <= 0) {
              _fatalEvent.speed = v;
              _fatalEvent.hp = 0;
              return _fatalEvent;
            }
            _hitEvent.speed = v;
            _hitEvent.damage = dmg;
            _hitEvent.hp = st.hp;
            return _hitEvent;
          }
        }
      }
      const mLen = Math.hypot(move.x, move.z);
      if (mLen > 0.25 || move.jump || st.down > 0) {
        if (!standUp(track, cars)) return null;
      } else {
        st.pos.x = st.seatX;
        st.pos.y = st.seatY;
        st.pos.z = st.seatZ;
        st.yaw = st.seatYaw;
        st.speed = 0;
        st.stamina = Math.min(1, st.stamina + dt * 0.35);
        st.hp = Math.min(st.maxHp, st.hp + dt * 4.0);
        return null;
      }
    }

    // PROP-093: Smooth low-wall / fence mantle/vault arc (0.30 s)
    if (st.mantling) {
      st.mantleT += dt;
      const u = Math.min(1, st.mantleT / MANTLE_DUR);
      const s = u * u * (3 - 2 * u);
      st.pos.x = st.mantleStartX + (st.mantleEndX - st.mantleStartX) * s;
      st.pos.z = st.mantleStartZ + (st.mantleEndZ - st.mantleStartZ) * s;
      // Vertical curve rises quickly in the first 60% then settles onto the ledge
      const vyU = Math.min(1, u * 1.45);
      const vyS = vyU * (2 - vyU);
      st.pos.y = st.mantleStartY + (st.mantleEndY - st.mantleStartY) * vyS + Math.sin(u * Math.PI) * 0.14;
      st.vel.x = 0; st.vel.z = 0; st.vy = 0;
      st.speed = 2.2;
      st.phase += dt * 7.5;
      st.grounded = u >= 1;
      st.airborne = !st.grounded;
      if (u >= 1) {
        st.mantling = false;
        st.pos.y = st.mantleEndY;
        st.grounded = true;
        st.airborne = false;
      }
      return null;
    }

    if (st.down > 0) {
      st.down -= dt;
      if (st.down <= 0) { st.down = 0; st.exitRoll = false; }
      const damp = Math.max(0, 1 - dt * 3);
      st.vel.x *= damp; st.vel.z *= damp;
      move = _zeroMove;
    }

    const len = Math.min(1, Math.hypot(move.x, move.z));
    // PROP-63: Stamina-governed sprint with smooth recovery
    const wantsRun = !!(move.run && len > 0.15 && st.down <= 0 && st.stamina > 0.05);
    if (wantsRun && st.grounded) {
      st.stamina = Math.max(0, st.stamina - dt * 0.22);
    } else {
      st.stamina = Math.min(1, st.stamina + dt * (len > 0.1 ? 0.12 : 0.24));
    }
    const maxSpd = wantsRun ? RUN : WALK;
    const want = len * maxSpd;
    const colsPre = (track && (track.collidersNear ? track.collidersNear(st.pos.x, st.pos.z) : track.colliders)) || [];
    if (st.down <= 0) {
      const tx = len > 0.01 ? (move.x / Math.max(len, 1e-6)) * want : 0;
      const tz = len > 0.01 ? (move.z / Math.max(len, 1e-6)) * want : 0;
      const acc = (st.grounded ? (len > 0.01 ? 14 : 18) : 5.5) * dt;
      st.vel.x += Math.max(-acc, Math.min(acc, tx - st.vel.x));
      st.vel.z += Math.max(-acc, Math.min(acc, tz - st.vel.z));
      if (len > 0.05) {
        const target = Math.atan2(-move.x, -move.z);
        let d = target - st.yaw;
        while (d > Math.PI) d -= Math.PI * 2;
        while (d < -Math.PI) d += Math.PI * 2;
        st.yaw += d * Math.min(1, dt * 11);
      }
      if (move.jump && (st.grounded || st.vy > -1.2)) {
        // PROP-093: Check for low wall / fence mantle (0.38–1.35 m) ahead before standard jump
        const dirX = len > 0.1 ? (move.x / len) : -Math.sin(st.yaw);
        const dirZ = len > 0.1 ? (move.z / len) : -Math.cos(st.yaw);
        if (findMantleTarget(track, colsPre, dirX, dirZ)) {
          st.mantling = true;
          st.mantleT = 0;
          st.mantleStartX = st.pos.x;
          st.mantleStartY = st.pos.y;
          st.mantleStartZ = st.pos.z;
          st.mantleEndX = _mantleCand.endX;
          st.mantleEndY = _mantleCand.endY;
          st.mantleEndZ = _mantleCand.endZ;
          st.grounded = false;
          st.airborne = true;
          st.stamina = Math.max(0, st.stamina - 0.10);
          _mantleEvent.height = _mantleCand.ledgeH;
          return _mantleEvent;
        }
        if (st.grounded) {
          st.vy = JUMP_VEL;
          st.grounded = false;
          st.airborne = true;
        }
      }
    }

    const ox = st.pos.x, oz = st.pos.z;
    const oldGi = sampleGround(track, ox, oz);
    const oldDry = !isDeepWater(oldGi, track);
    const oldGy = oldGi.height;

    st.pos.x += st.vel.x * dt;
    st.pos.z += st.vel.z * dt;
    const p = st.pos;

    // PROP-62: 2.5D supportY and ceilY accumulators
    let ceilY = Infinity;
    let objSupportY = -Infinity;
    st.onVehicleRoof = false;

    // Static walls, furniture, ledges, canopies (2.5D): twice so corners settle
    const cols = (track && (track.collidersNear ? track.collidersNear(p.x, p.z) : track.colliders)) || [];
    for (let pass = 0; pass < 2; pass++) {
      const footY = st.pos.y;
      for (let i = 0; i < cols.length; i++) {
        const c = cols[i];
        const top = c.cy + c.hy;
        const bot = c.cy - c.hy;
        // PROP-093: Automatic 0.35 m curb/stair step-up support (no horizontal pushback)
        if (top <= footY + STEP_UP + 0.04) {
          if (pass === 1 && pointInOBB(p.x, p.z, c, R * 0.55) && top > objSupportY) {
            objSupportY = top;
            if (c.label === 'parked') st.onVehicleRoof = true;
          }
          continue;
        }
        // Overhead ceiling / awning / canopy
        if (bot >= footY + 1.15) {
          if (pass === 1 && pointInOBB(p.x, p.z, c, R * 0.45) && bot < ceilY) {
            ceilY = bot;
          }
          continue;
        }
        pushOutOfBox(p, c, R);
      }
    }

    // Dynamic world props (barrels, crates, barriers, poles) with 2.5D top support
    if (props && props.length) {
      const footY = st.pos.y;
      for (let i = 0; i < props.length; i++) {
        const pr = props[i];
        if (!pr || pr.broken || pr.exploded || !pr.pos) continue;
        const rad = pr.radius || 0.48;
        const h = (pr.halfH != null ? pr.halfH : pr.halfHeight) || 0.48;
        const prTop = pr.pos.y + h;
        const prBot = pr.pos.y - h;
        _propBox.cx = pr.pos.x;
        _propBox.cz = pr.pos.z;
        _propBox.hx = rad;
        _propBox.hz = rad;
        _propBox.yaw = (pr.rot ? pr.rot.y : (pr.yaw || 0));
        if (prTop <= footY + STEP_UP + 0.08) {
          if (pointInOBB(p.x, p.z, _propBox, R * 0.5) && prTop > objSupportY) objSupportY = prTop;
          continue;
        }
        if (prBot >= footY + PLAYER_H) continue;
        const bx = p.x, bz = p.z;
        if (pushOutOfBox(p, _propBox, R)) {
          // Light shove on movable props so crates/barrels feel physical
          if (pr.vel && !pr.static) {
            const pushX = bx - p.x, pushZ = bz - p.z;
            pr.vel.x += pushX * 3.5;
            pr.vel.z += pushZ * 3.5;
          }
        }
      }
    }

    // PROP-62 & PROP-63 + A43/P81: Cars — 2.5D climbable hoods/roofs + swept collision with speed-scaled knockdown & HP
    let roofCar = null;
    if (cars && cars.length) {
      for (let i = 0; i < cars.length; i++) {
        const car = cars[i];
        if (!car) continue;
        const carBaseY = car.y != null ? car.y : oldGy;
        const carRoofH = car.h != null ? car.h : 1.38;
        const carHoodH = car.hoodH != null ? car.hoodH : Math.min(0.92, carRoofH * 0.68);
        _carBox.cx = car.x; _carBox.cz = car.z;
        _carBox.hx = car.hw; _carBox.hz = car.hl;
        _carBox.yaw = car.yaw || 0;

        // Determine local Z along car to distinguish hood/trunk (lower) vs cabin roof (taller)
        const cdx = p.x - car.x, cdz = p.z - car.z;
        const co = Math.cos(_carBox.yaw), si = Math.sin(_carBox.yaw);
        const clx = cdx * co - cdz * si, clz = cdx * si + cdz * co;
        const inCarXZ = Math.abs(clx) <= car.hw + R * 0.5 && Math.abs(clz) <= car.hl + R * 0.5;
        const onHoodEnd = Math.abs(clz) > car.hl * 0.45;
        const surfTop = carBaseY + (onHoodEnd ? carHoodH : carRoofH);

        // If player is above or stepping onto the hood/roof, support them on top instead of pushing horizontally
        if (inCarXZ && st.pos.y >= surfTop - STEP_UP - 0.18 && st.vy <= 0.5) {
          if (surfTop > objSupportY) {
            objSupportY = surfTop;
            st.onVehicleRoof = true;
          }
          // A43/P81 + C07: Inherit 1.0 of car horizontal velocity keyed on stable car.id + car.yawRate
          roofCar = car;
          const cvx = car.vx || 0, cvz = car.vz || 0;
          const carSpd = Math.hypot(cvx, cvz);
          const carKey = car.id != null ? car.id : car;
          const sameRoofCar = (_roofCarId !== null && carKey === _roofCarId);
          const ax = sameRoofCar ? (cvx - _roofPrevVx) / safeDt : 0;
          const az = sameRoofCar ? (cvz - _roofPrevVz) / safeDt : 0;
          const accelMag = Math.hypot(ax, az);
          const yawRate = Number.isFinite(car.yawRate)
            ? car.yawRate
            : ((car.angVel && Number.isFinite(car.angVel.y)) ? car.angVel.y : 0);
          const latAccel = Math.max(accelMag, Math.abs(yawRate) * carSpd);
          const excessAccel = Math.max(0, latAccel - 4.5);
          const inherit = Math.max(0.15, 1.0 - excessAccel * 0.065);
          p.x += cvx * dt * inherit;
          p.z += cvz * dt * inherit;
          if (excessAccel > 0 && accelMag > 0.5) {
            const slide = Math.min(3.5, excessAccel * 0.18) * dt;
            p.x -= (ax / accelMag) * slide;
            p.z -= (az / accelMag) * slide;
          }
          _roofCarId = carKey;
          _roofPrevVx = cvx;
          _roofPrevVz = cvz;
          continue;
        }
        // Above car roof while jumping: no horizontal collision
        if (st.pos.y >= carBaseY + carRoofH - 0.08) continue;

        const v = Math.hypot(car.vx || 0, car.vz || 0);
        const bx = p.x, bz = p.z;
        let hit = false;
        if (v > 4.0) {
          hit = sweptCarHit(p, car, dt, _sweptOut);
          if (hit) {
            _carBox.cx = _sweptOut.hitX;
            _carBox.cz = _sweptOut.hitZ;
            pushOutOfBox(p, _carBox, R);
          }
        } else {
          hit = pushOutOfBox(p, _carBox, R);
        }
        if (!hit) continue;

        if (v > 4.0 && st.lastHitCooldown <= 0) {
          // PROP-63 + A43/P81: Speed-scaled knockdown & crush damage (short cooldown prevents st.down invincibility)
          st.lastHitCooldown = 0.45;
          const wasDown = st.down > 0;
          const dmg = v > 24.0 ? st.maxHp : Math.max(8, Math.round((v - 4.0) * 4.5));
          st.hp = Math.max(0, st.hp - dmg);
          st.down = Math.max(st.down, Math.min(3.0, 0.9 + v * 0.08));
          st.downYaw = Math.atan2(car.vx, car.vz);
          st.vel.x = car.vx * 0.8; st.vel.z = car.vz * 0.8;
          if (!wasDown) {
            st.vy = Math.max(st.vy, Math.min(8.5, 2.0 + v * 0.22));
            st.grounded = false;
            st.airborne = true;
          } else {
            st.vy = Math.max(st.vy, Math.min(4.5, 1.0 + v * 0.12));
          }
          st.staggerT = 0.8;
          if (st.hp <= 0) {
            _fatalEvent.speed = v;
            _fatalEvent.hp = 0;
            event = _fatalEvent;
          } else {
            _hitEvent.speed = v;
            _hitEvent.damage = dmg;
            _hitEvent.hp = st.hp;
            event = _hitEvent;
          }
        } else if (v > 0.3) {
          st.vel.x += (p.x - bx) / Math.max(dt, 1e-3) * 0.2;
          st.vel.z += (p.z - bz) / Math.max(dt, 1e-3) * 0.2;
        }
      }
    }
    if (!roofCar) {
      _roofCarId = null;
      _roofPrevVx = 0;
      _roofPrevVz = 0;
    }

    // Water barrier / shoreline protection: never allow walking underwater
    let gi = sampleGround(track, p.x, p.z);
    if (isDeepWater(gi, track)) {
      if (oldDry) {
        p.x = ox; p.z = oz;
        st.vel.x = 0; st.vel.z = 0;
        gi = oldGi;
      } else {
        // Already submerged (e.g. knocked into water): respawn back on shore / nearest road
        let rx = st.lastSafeX, rz = st.lastSafeZ;
        const safeGi = sampleGround(track, rx, rz);
        if (isDeepWater(safeGi, track) && track && typeof track.respawnPoint === 'function') {
          const rp = track.respawnPoint(p.x, p.z);
          if (rp) { rx = rp.x; rz = rp.z; }
        }
        p.x = rx; p.z = rz;
        gi = sampleGround(track, p.x, p.z);
        p.y = gi.height;
        st.vel.x = 0; st.vel.z = 0; st.vy = 0; st.grounded = true; st.airborne = false;
        return _waterEvent;
      }
    } else if (st.grounded && !st.onVehicleRoof) {
      st.lastSafeX = p.x;
      st.lastSafeZ = p.z;
    }

    // PROP-62: Ground height + airborne cliff rejection (eliminates jump-climbing vertical cliffs!)
    let gy = gi.height;
    const stepDist = Math.hypot(p.x - ox, p.z - oz);
    const slopeRatio = stepDist > 0.02 ? (gy - oldGy) / stepDist : 0;
    const sheerWall = (gy - st.pos.y > STEP_UP + 0.2) || (!st.grounded && st.pos.y < gy - 0.15 && slopeRatio > 1.05);
    if (sheerWall && st.down <= 0 && objSupportY < gy) {
      p.x = ox; p.z = oz;
      st.vel.x = 0; st.vel.z = 0;
      gy = oldGy;
    }

    // Effective 2.5D support height = max(terrain ground, climbable OBB/car/prop top)
    const supportY = Math.max(gy, objSupportY);
    const dySupport = supportY - st.pos.y;
    if (st.grounded && st.vy <= 0 && dySupport <= STEP_UP + 0.05 && dySupport >= -STEP_DOWN) {
      // PROP-093: Smooth curb / stair / porch step-up & step-down without airborne flicker
      if (dySupport > 0.04) {
        st.pos.y += Math.min(dySupport, Math.max(0.06, dt * 4.5));
      } else {
        st.pos.y = supportY;
      }
      st.vy = 0;
      st.grounded = true;
    } else {
      st.vy -= GRAVITY * dt;
      st.pos.y += st.vy * dt;
      // PROP-62: Ceiling collision stops upward jump beneath awnings/canopies/porch roofs
      if (st.vy > 0 && st.pos.y + PLAYER_H > ceilY) {
        st.pos.y = Math.max(supportY, ceilY - PLAYER_H);
        st.vy = 0;
      }
      if (st.pos.y <= supportY) {
        st.pos.y = supportY;
        st.vy = 0;
        st.grounded = true;
      } else {
        st.grounded = false;
      }
    }
    st.airborne = !st.grounded;

    st.speed = Math.hypot(st.pos.x - ox, st.pos.z - oz) / safeDt;
    if (st.grounded) {
      st.phase += Math.min(st.speed, RUN) * dt * (st.speed > 3 ? 2.6 : 3.4);
    }
    // A07: 6-state facial expression state (0:neutral, 1:effort, 2:pain, 3:surprise, 4:talk, 5:blink)
    if (st.down > 0 || st.staggerT > 0) st.faceExpr = 2;
    else if (st.mantling || st.airborne || (st.speed > 3.4 && st.stamina < 0.45)) st.faceExpr = 1;
    else if (st.blinkTimer > 4.26) st.faceExpr = 5;
    else st.faceExpr = 0;
    return event;
  }

  /** How much of a stride to show: 0 standing, 1 full run. */
  function gait() {
    if (st.seated) return 0;
    if (st.mantling) return 0.55;
    return st.grounded ? Math.min(1, st.speed / RUN * 1.6) : 0.25;
  }

  function heal(amount = 100) {
    st.hp = Math.min(st.maxHp, st.hp + amount);
    st.stamina = 1.0;
    st.down = 0;
    st.downYaw = 0;
    st.lastHitCooldown = 0;
    st.staggerT = 0;
    st.exitRoll = false;
    _roofCarId = null;
    _roofPrevVx = 0;
    _roofPrevVz = 0;
    st.vel.x = 0;
    st.vel.z = 0;
    st.vy = 0;
    st.speed = 0;
    st.grounded = true;
    st.airborne = false;
  }

  return {
    state: st,
    exitCar,
    canEnter,
    findEnterableCar,
    sitAt,
    standUp,
    step,
    gait,
    heal,
    setUmbrella(on) { st.umbrella = !!on; },
    setFlashlight(on) { st.flashlight = !!on; },
    hasStandingClearance,
    leave() {
      st.active = false;
      st.seated = false;
      st.mantling = false;
      st.exitAnimT = 0;
      st.exitRoll = false;
      st.down = 0;
      st.downYaw = 0;
      st.lastHitCooldown = 0;
      st.staggerT = 0;
      st.vel.x = 0;
      st.vel.z = 0;
      st.vy = 0;
      st.speed = 0;
      st.grounded = true;
      st.airborne = false;
      st.onVehicleRoof = false;
      _roofCarId = null;
      _roofPrevVx = 0;
      _roofPrevVz = 0;
      _lastTrack = null;
      _lastCars = null;
    }
  };
}
