// The player on foot: walking and running with collisions against buildings, street furniture,
// parked and moving cars, and getting in and out of the player's car. Pure state and maths;
// the body mesh is posed from what step() leaves in state.

const R = 0.32; // body radius
const WALK = 1.7, RUN = 5.2;
const STEP_UP = 0.35; // a curb is a step; anything taller is a wall

/** Push a circle out of an oriented box (collider convention: yaw as in the physics). */
function pushOutOfBox(p, c, r) {
  const dx = p.x - c.cx, dz = p.z - c.cz;
  const lim = Math.max(c.hx, c.hz) + r + 1;
  if (dx > lim || dx < -lim || dz > lim || dz < -lim) return false;
  const yaw = c.yaw || 0, co = Math.cos(yaw), si = Math.sin(yaw);
  // world -> box local: the physics' OBBs put local x along (cos yaw, -sin yaw)
  const lx = dx * co - dz * si, lz = dx * si + dz * co;
  const qx = Math.max(-c.hx, Math.min(c.hx, lx)), qz = Math.max(-c.hz, Math.min(c.hz, lz));
  let ox = lx - qx, oz = lz - qz;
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
    yaw: 0, // faces (-sin yaw, -cos yaw), like the cars
    speed: 0,
    phase: 0,
    down: 0, // seconds left lying on the ground after a car hit
    downYaw: 0,
    lastHit: 0,
  };
  const ground = (track, x, z) => {
    if (track.getGroundInfo) return track.getGroundInfo(x, z).height;
    return track.sampleHeight ? track.sampleHeight(x, z) : 0;
  };

  /** Is a spot free of solid things (for stepping out of the car)? */
  function freeAt(track, x, z) {
    const p = { x, z };
    for (const c of track.colliders || []) {
      const top = c.cy + c.hy, gy = ground(track, x, z);
      if (top < gy + STEP_UP || c.cy - c.hy > gy + 1.8) continue;
      if (pushOutOfBox(p, c, R)) return false;
    }
    return true;
  }

  /** Step out beside the car's driver door (left), or the other side, or behind it. */
  function exitCar(sim, track) {
    const yaw = sim.yaw, fx = -Math.sin(yaw), fz = -Math.cos(yaw), rx = Math.cos(yaw), rz = -Math.sin(yaw);
    const hw = (sim.spec && sim.spec.halfWidth) || 0.9, hl = (sim.spec && sim.spec.halfLength) || 2.2;
    const tries = [[-(hw + 0.55), -0.2], [hw + 0.55, -0.2], [0, hl + 0.7], [0, -(hl + 0.7)]];
    let spot = null;
    for (const [lat, lon] of tries) {
      const x = sim.pos.x + rx * lat + fx * lon, z = sim.pos.z + rz * lat + fz * lon;
      if (freeAt(track, x, z)) { spot = { x, z, lat }; break; }
    }
    if (!spot) return false;
    st.active = true;
    st.pos.x = spot.x; st.pos.z = spot.z; st.pos.y = ground(track, spot.x, spot.z);
    st.vel.x = 0; st.vel.z = 0; st.speed = 0; st.down = 0;
    st.yaw = yaw + (spot.lat < 0 ? Math.PI / 2 : spot.lat > 0 ? -Math.PI / 2 : 0); // turned away from the door
    return true;
  }

  /** Close enough to a car's side to get in? */
  function canEnter(sim) {
    if (!st.active || st.down > 0 || !sim) return false;
    return Math.hypot(sim.pos.x - st.pos.x, sim.pos.z - st.pos.z) < ((sim.spec && sim.spec.halfLength) || 2.2) + 1.6;
  }

  /**
   * @param {number} dt
   * @param {{x:number, z:number, run:boolean, runScale?:number}} move world-space wish direction, length 0..1;
   *   runScale: how much of a full run the player has in them (hungry: less)
   * @param {any} track colliders, ground
   * @param {{x:number,z:number,yaw:number,hw:number,hl:number,vx:number,vz:number}[]} cars moving and parked cars
   */
  function step(dt, move, track, cars) {
    if (!st.active) return null;
    let event = null;
    if (st.down > 0) {
      st.down -= dt;
      st.vel.x *= Math.max(0, 1 - dt * 3); st.vel.z *= Math.max(0, 1 - dt * 3);
      move = { x: 0, z: 0, run: false };
    }
    const len = Math.min(1, Math.hypot(move.x, move.z));
    const want = len * (move.run ? Math.max(WALK * 1.2, RUN * (move.runScale == null ? 1 : move.runScale)) : WALK);
    if (st.down <= 0) {
      const tx = len > 0.01 ? (move.x / Math.max(len, 1e-6)) * want : 0, tz = len > 0.01 ? (move.z / Math.max(len, 1e-6)) * want : 0;
      const acc = (len > 0.01 ? 14 : 18) * dt;
      st.vel.x += Math.max(-acc, Math.min(acc, tx - st.vel.x));
      st.vel.z += Math.max(-acc, Math.min(acc, tz - st.vel.z));
      if (len > 0.05) {
        const target = Math.atan2(-move.x, -move.z);
        let d = target - st.yaw;
        while (d > Math.PI) d -= Math.PI * 2;
        while (d < -Math.PI) d += Math.PI * 2;
        st.yaw += d * Math.min(1, dt * 11);
      }
    }
    const ox = st.pos.x, oz = st.pos.z;
    st.pos.x += st.vel.x * dt; st.pos.z += st.vel.z * dt;
    // walls, furniture: twice, so corners settle
    const p = st.pos;
    for (let pass = 0; pass < 2; pass++) {
      for (const c of track.colliders || []) {
        const gy = ground(track, p.x, p.z);
        if (c.cy + c.hy < gy + STEP_UP || c.cy - c.hy > gy + 1.8) continue;
        pushOutOfBox(p, c, R);
      }
    }
    // cars: pushed aside by slow ones, knocked over by fast ones
    for (const car of cars || []) {
      const c = { cx: car.x, cz: car.z, hx: car.hw, hz: car.hl, yaw: car.yaw };
      const before = { x: p.x, z: p.z };
      if (!pushOutOfBox(p, c, R)) continue;
      const v = Math.hypot(car.vx || 0, car.vz || 0);
      if (v > 4 && st.down <= 0) {
        st.down = 2.2;
        st.downYaw = Math.atan2(car.vx, car.vz);
        st.vel.x = car.vx * 0.8; st.vel.z = car.vz * 0.8;
        event = { type: 'hit', speed: v };
      } else if (v > 0.3) {
        st.vel.x += (p.x - before.x) / Math.max(dt, 1e-3) * 0.2;
        st.vel.z += (p.z - before.z) / Math.max(dt, 1e-3) * 0.2;
      }
    }
    // the ground: step up curbs, refuse anything steeper (a wall the colliders missed)
    const gy = ground(track, p.x, p.z);
    if (gy - st.pos.y > STEP_UP + 0.2 && st.down <= 0) { p.x = ox; p.z = oz; st.vel.x = 0; st.vel.z = 0; }
    else st.pos.y += (gy - st.pos.y) * Math.min(1, dt * (gy > st.pos.y ? 18 : 12));
    st.speed = Math.hypot(st.pos.x - ox, st.pos.z - oz) / Math.max(dt, 1e-4);
    st.phase += Math.min(st.speed, RUN) * dt * (st.speed > 3 ? 2.6 : 3.4);
    return event;
  }

  /** How much of a stride to show: 0 standing, 1 full run. */
  function gait() { return Math.min(1, st.speed / RUN * 1.6); }

  return { state: st, exitCar, canEnter, step, gait, leave() { st.active = false; } };
}
