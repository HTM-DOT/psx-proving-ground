// The player on foot: walking, running, jumping with gravity, shoreline blocking,
// collisions against buildings, street furniture, dynamic props, and parked/moving cars,
// plus getting in and out of the player's car. Pure state and maths; the body mesh is
// posed from what step() leaves in state.

const R = 0.32; // body radius
const WALK = 1.7, RUN = 5.2;
const STEP_UP = 0.35; // a curb or porch is a step; anything taller is a wall
const STEP_DOWN = 0.35; // curb or downhill step-down snap threshold (avoids airborne flicker)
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
    down: 0, // seconds left lying on the ground after a car hit
    downYaw: 0,
    lastHit: 0,
    lastSafeX: 0,
    lastSafeZ: 0,
  };

  // Pre-allocated scratch objects for zero per-frame GC in step()
  const _carBox = { cx: 0, cz: 0, hx: 0, hz: 0, yaw: 0 };
  const _propBox = { cx: 0, cz: 0, hx: 0, hz: 0, yaw: 0 };
  const _zeroMove = { x: 0, z: 0, run: false, jump: false };
  const _hitEvent = { type: 'hit', speed: 0 };
  const _waterEvent = { type: 'water_respawn' };
  const _giFallback = { height: 0, surface: 'tarmac' };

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

  /** Is a spot free of walls, dynamic vehicles/props, sheer drops, and deep water? */
  function freeAt(track, x, z, refY, cars, props) {
    const gi = sampleGround(track, x, z);
    if (isDeepWater(gi, track)) return false;
    const gy = gi.height;
    // Reject sheer drops (bridges/cliffs) or high ledges relative to the car's ground level
    if (refY != null && (refY - gy > 1.35 || gy - refY > 1.15)) return false;
    const p = { x, z };
    const cols = (track && (track.collidersNear ? track.collidersNear(x, z) : track.colliders)) || [];
    for (let i = 0; i < cols.length; i++) {
      const c = cols[i];
      const top = c.cy + c.hy;
      if (top < gy + STEP_UP || c.cy - c.hy > gy + 1.8) continue;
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
        if (pr.pos.y + h < gy + STEP_UP || pr.pos.y - h > gy + 1.8) continue;
        _propBox.cx = pr.pos.x; _propBox.cz = pr.pos.z;
        _propBox.hx = rad; _propBox.hz = rad;
        _propBox.yaw = (pr.rot ? pr.rot.y : (pr.yaw || 0));
        p.x = x; p.z = z;
        if (pushOutOfBox(p, _propBox, R + 0.05)) return false;
      }
    }
    return true;
  }

  /** Step out beside the car's driver door (left), right door, rear, or front safely. */
  function exitCar(sim, track, cars, props) {
    const yaw = sim.yaw, fx = -Math.sin(yaw), fz = -Math.cos(yaw), rx = Math.cos(yaw), rz = -Math.sin(yaw);
    const hw = (sim.spec && sim.spec.halfWidth) || 0.9, hl = (sim.spec && sim.spec.halfLength) || 2.2;
    const carGi = sampleGround(track, sim.pos.x, sim.pos.z);
    const refY = Math.min(sim.pos.y, carGi.height);
    const tries = [
      [-(hw + 0.55), -0.2], [-(hw + 0.95), -0.2],
      [hw + 0.55, -0.2], [hw + 0.95, -0.2],
      [0, hl + 0.75], [0, -(hl + 0.75)],
      [-(hw + 0.65), hl + 0.4], [hw + 0.65, hl + 0.4],
    ];
    let spot = null;
    for (let i = 0; i < tries.length; i++) {
      const lat = tries[i][0], lon = tries[i][1];
      const x = sim.pos.x + rx * lat + fx * lon, z = sim.pos.z + rz * lat + fz * lon;
      if (freeAt(track, x, z, refY, cars, props)) { spot = { x, z, lat }; break; }
    }
    if (!spot) return false;
    const gi = sampleGround(track, spot.x, spot.z);
    st.active = true;
    st.pos.x = spot.x; st.pos.z = spot.z; st.pos.y = gi.height;
    st.vel.x = 0; st.vel.z = 0; st.vy = 0; st.grounded = true; st.airborne = false;
    st.speed = 0; st.down = 0;
    st.lastSafeX = spot.x; st.lastSafeZ = spot.z;
    st.yaw = yaw + (spot.lat < 0 ? Math.PI / 2 : spot.lat > 0 ? -Math.PI / 2 : 0); // turned away from the door
    return true;
  }

  /** Close enough to an upright, slow car at a reachable height to get in? */
  function canEnter(sim) {
    if (!st.active || st.down > 0 || !sim || !sim.pos) return false;
    if (Math.abs(sim.pos.y - st.pos.y) >= 1.8) return false;
    if (Math.abs(sim.roll || 0) >= 0.9 || Math.abs(sim.pitch || 0) >= 0.9) return false;
    const vx = (sim.vel && sim.vel.x) || 0, vz = (sim.vel && sim.vel.z) || 0;
    if (Math.hypot(vx, vz) >= 3.5) return false;
    return Math.hypot(sim.pos.x - st.pos.x, sim.pos.z - st.pos.z) < ((sim.spec && sim.spec.halfLength) || 2.2) + 1.6;
  }

  /**
   * @param {number} dt
   * @param {{x:number, z:number, run:boolean, jump?:boolean}} move world-space wish direction, length 0..1
   * @param {any} track colliders, ground
   * @param {{x:number,z:number,yaw:number,hw:number,hl:number,vx:number,vz:number}[]} cars moving and parked cars
   * @param {any[]} [props] dynamic world props (crates, barrels, barriers, poles)
   */
  function step(dt, move, track, cars, props) {
    if (!st.active) return null;
    let event = null;
    const safeDt = Math.max(dt, 1e-4);
    if (st.down > 0) {
      st.down -= dt;
      const damp = Math.max(0, 1 - dt * 3);
      st.vel.x *= damp; st.vel.z *= damp;
      move = _zeroMove;
    }
    const len = Math.min(1, Math.hypot(move.x, move.z));
    const want = len * (move.run ? RUN : WALK);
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
      if (move.jump && st.grounded) {
        st.vy = JUMP_VEL;
        st.grounded = false;
        st.airborne = true;
      }
    }

    const ox = st.pos.x, oz = st.pos.z;
    const oldGi = sampleGround(track, ox, oz);
    const oldDry = !isDeepWater(oldGi, track);
    const oldGy = oldGi.height;

    st.pos.x += st.vel.x * dt;
    st.pos.z += st.vel.z * dt;
    const p = st.pos;

    // walls, furniture: twice, so corners settle
    const cols = (track && (track.collidersNear ? track.collidersNear(p.x, p.z) : track.colliders)) || [];
    for (let pass = 0; pass < 2; pass++) {
      const footY = st.pos.y;
      for (let i = 0; i < cols.length; i++) {
        const c = cols[i];
        if (c.cy + c.hy < footY + STEP_UP || c.cy - c.hy > footY + 1.8) continue;
        pushOutOfBox(p, c, R);
      }
    }

    // dynamic world props (barrels, crates, barriers, poles)
    if (props && props.length) {
      const footY = st.pos.y;
      for (let i = 0; i < props.length; i++) {
        const pr = props[i];
        if (!pr || pr.broken || pr.exploded || !pr.pos) continue;
        const rad = pr.radius || 0.48;
        const h = (pr.halfH != null ? pr.halfH : pr.halfHeight) || 0.48;
        if (pr.pos.y + h < footY + STEP_UP || pr.pos.y - h > footY + 1.8) continue;
        _propBox.cx = pr.pos.x;
        _propBox.cz = pr.pos.z;
        _propBox.hx = rad;
        _propBox.hz = rad;
        _propBox.yaw = (pr.rot ? pr.rot.y : (pr.yaw || 0));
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

    // cars: pushed aside by slow ones, knocked over by fast ones
    if (cars && cars.length) {
      for (let i = 0; i < cars.length; i++) {
        const car = cars[i];
        _carBox.cx = car.x; _carBox.cz = car.z;
        _carBox.hx = car.hw; _carBox.hz = car.hl;
        _carBox.yaw = car.yaw;
        const bx = p.x, bz = p.z;
        if (!pushOutOfBox(p, _carBox, R)) continue;
        const v = Math.hypot(car.vx || 0, car.vz || 0);
        if (v > 4 && st.down <= 0) {
          st.down = 2.2;
          st.downYaw = Math.atan2(car.vx, car.vz);
          st.vel.x = car.vx * 0.8; st.vel.z = car.vz * 0.8;
          st.vy = Math.max(st.vy, 3.2);
          st.grounded = false;
          st.airborne = true;
          _hitEvent.speed = v;
          event = _hitEvent;
        } else if (v > 0.3) {
          st.vel.x += (p.x - bx) / Math.max(dt, 1e-3) * 0.2;
          st.vel.z += (p.z - bz) / Math.max(dt, 1e-3) * 0.2;
        }
      }
    }

    // water barrier / shoreline protection: never allow walking underwater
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
    } else if (st.grounded) {
      st.lastSafeX = p.x;
      st.lastSafeZ = p.z;
    }

    // Ground height, step-up and real vertical gravity
    let gy = gi.height;
    if (st.grounded && gy - st.pos.y > STEP_UP + 0.2 && st.down <= 0) {
      // Refuse sheer vertical drop-in/cliff walls while grounded
      p.x = ox; p.z = oz;
      st.vel.x = 0; st.vel.z = 0;
      gy = oldGy;
    }

    const dyGround = gy - st.pos.y;
    if (st.grounded && st.vy <= 0 && dyGround <= STEP_UP + 0.2 && dyGround >= -STEP_DOWN) {
      // Smooth curb / porch step-up AND curb / downhill slope step-down snap
      st.pos.y = gy;
      st.vy = 0;
      st.grounded = true;
    } else {
      st.vy -= GRAVITY * dt;
      st.pos.y += st.vy * dt;
      if (st.pos.y <= gy) {
        st.pos.y = gy;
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
    return event;
  }

  /** How much of a stride to show: 0 standing, 1 full run. */
  function gait() { return st.grounded ? Math.min(1, st.speed / RUN * 1.6) : 0.25; }

  return { state: st, exitCar, canEnter, step, gait, leave() { st.active = false; } };
}
