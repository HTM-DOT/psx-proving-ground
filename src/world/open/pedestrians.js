import * as THREE from 'three';
import { registry } from '../../registry.js';
import { PARTS, partGeometry, poseParts, lookFor } from '../../game/character.js';
import { walkRoute, routeAt, residentsNear, daySchedule, stateAt, obstacleGrid, CLOCK_RATE, DAY } from './people.js';

// The people on the streets near the player. Every resident has a day (people.js); the few whose
// day puts them outdoors near the player are brought to life here as walkers that follow their
// route on the sidewalks, wait for cars at crossings, sit on benches and café chairs, stand at bus
// stops, jump away from cars, get knocked down by fast ones and go in through their door.
// Everyone is drawn with one InstancedMesh per body part.

const HOME_RADIUS = 440; // residents whose home is this close may be about
const LIVE = 150; // people are simulated this close to the player
const POP_IN = 70; // and only appear from nowhere farther than this (doors are fine anywhere)
const DRAW = 110, MAX_DRAWN = 120, MAX_LIVE = 300;
const R = 0.3; // body radius
const RUN = 4.6;

const _m = new THREE.Matrix4(), _root = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(0, 0, 0, 'YXZ');
const _p = new THREE.Vector3(), _s = new THREE.Vector3(), _c = new THREE.Color();

/**
 * @param {any} region
 * @param {THREE.Scene|null} scene
 * @param {{ground?: any}} [opts]
 */
export function createPedestrians(region, scene, opts = {}) {
  const ground = opts.ground || region.ground;
  const homes = new Map(); // chunk -> residents
  const schedules = new Map(); // resident id -> {day, acts}
  const live = new Map(); // resident id -> agent
  const obstacles = obstacleGrid(region);
  let candidates = [], candAt = null, evalTimer = 0, filled = false;

  function schedule(res, day) {
    let s = schedules.get(res.id);
    if (!s || s.day !== day) { s = { day, acts: daySchedule(region, res, day), routes: [] }; schedules.set(res.id, s); }
    return s;
  }
  function route(res, s, k) {
    if (s.routes[k] === undefined) s.routes[k] = k > 0 ? walkRoute(region, s.acts[k - 1].place, s.acts[k].place, res.off) : null;
    return s.routes[k];
  }

  /** Where a resting person sits or stands at a spot, and which way they face. */
  function seat(res, place) {
    if (place.spot === 'bench') {
      const u = (res.id % 2 ? 0.42 : -0.42), y = place.face;
      // the spot is in front of the bench; the seat is half a metre back from it
      return { x: place.x + Math.cos(y) * u + Math.sin(y) * 0.58, z: place.z + Math.sin(y) * u - Math.cos(y) * 0.58, yaw: Math.PI - y, sit: 1 };
    }
    if (place.spot === 'cafeTable') {
      // the chair is 0.62 m from the table centre along the table's local x, facing it
      const y = place.face, c = Math.cos(y), s = Math.sin(y);
      return { x: place.x - c * 0.53, z: place.z - s * 0.53, yaw: Math.atan2(c, s), sit: 1 };
    }
    // bus stop: a loose line along the curb, facing the road
    const u = ((res.id * 0.37) % 1 - 0.5) * 3, y = place.face;
    return { x: place.x + Math.cos(y) * u, z: place.z + Math.sin(y) * u, yaw: Math.PI - y + (((res.id * 0.71) % 1) - 0.5) * 0.8, sit: 0 };
  }

  function spawn(res, s, k, walked) {
    const acts = s.acts, act = acts[k];
    const look = lookFor(res.look);
    const a = { res, s, k, look, x: 0, z: 0, y: 0, yaw: 0, speed: 0, phase: (res.id * 1.7) % 6.28, mode: 'walk', dist: 0, route: null, sit: 0, sitT: 0, down: 0, downYaw: 0, vx: 0, vz: 0, panic: 0, dodge: 0, wait: 0, gy: 0, gyT: 0, onRoad: false, seat: null };
    if (k === 0 || walked === Infinity) return null;
    const r = route(res, s, k);
    const d = walked * res.speed;
    if (r && d < r.len) {
      const p = routeAt(r, d);
      a.route = r; a.dist = d; a.x = p.x; a.z = p.z;
      const q = r.pts[Math.min(p.i, r.pts.length - 1)];
      a.yaw = Math.atan2(-(q.x - p.x), -(q.z - p.z)) || 0;
    } else {
      if (act.stay === 'inside') return null;
      a.mode = 'rest'; a.seat = seat(res, act.place);
      a.x = a.seat.x; a.z = a.seat.z; a.yaw = a.seat.yaw; a.sit = a.seat.sit;
    }
    a.gy = ground.getGroundInfo(a.x, a.z).height;
    return a;
  }

  /** Every so often: who should be out near the player now, and who is gone. */
  function evaluate(px, pz, minute, camFx, camFz) {
    if (!candAt || Math.hypot(px - candAt.x, pz - candAt.z) > 60) { candidates = residentsNear(region, px, pz, HOME_RADIUS, homes).sort((p, q) => Math.hypot(p.home.x - px, p.home.z - pz) - Math.hypot(q.home.x - px, q.home.z - pz)); candAt = { x: px, z: pz }; }
    const day = Math.floor(minute / DAY), m = minute - day * DAY;
    let budget = filled ? 120 : 3000; // schedules and routes worked out per call
    for (const res of candidates) {
      if (live.has(res.id)) continue;
      if (live.size >= MAX_LIVE) break;
      if (budget <= 0) break;
      const known = schedules.get(res.id);
      if (!known || known.day !== day) budget -= 1;
      const s = schedule(res, day);
      const st = stateAt(s.acts, m);
      if (st.k === 0 || st.walked === Infinity) continue;
      const from = s.acts[st.k - 1].place, to = s.acts[st.k].place;
      // a quick test on the straight line between the two places before working out the route
      if (distToSeg(px, pz, from.x, from.z, to.x, to.z) > LIVE + 60) continue;
      if (s.routes[st.k] === undefined) budget -= 2;
      const a = spawn(res, s, st.k, st.walked);
      if (!a) continue;
      const d = Math.hypot(a.x - px, a.z - pz);
      if (d > LIVE) continue;
      // nobody appears out of thin air in view; walking out of a door is how people arrive
      const justOut = a.mode === 'walk' && a.dist < 1.2;
      const inFront = ((a.x - px) * camFx + (a.z - pz) * camFz) > -10;
      if (filled && !justOut && d < POP_IN && inFront) continue;
      live.set(res.id, a);
    }
    for (const [id, a] of live) if (Math.hypot(a.x - px, a.z - pz) > LIVE + 25) live.delete(id);
    filled = true;
  }

  /** Is a car about to cross this stretch of road? */
  function roadBusy(x, z, cars) {
    for (const c of cars) {
      const dx = x - c.x, dz = z - c.z, d = Math.hypot(dx, dz);
      const v = Math.hypot(c.vx, c.vz);
      if (d < 4.5 && v > 0.5) return true;
      if (d > 22 || v < 2) continue;
      if ((dx * c.vx + dz * c.vz) / (d * v) > 0.55) return true; // heading this way
    }
    return false;
  }

  const events = [];

  /** Cars: dodge the ones heading for you, get knocked down by the ones that hit you. */
  function react(a, cars) {
    for (const c of cars) {
      const dx = a.x - c.x, dz = a.z - c.z;
      if (Math.abs(dx) > 14 || Math.abs(dz) > 14) continue;
      const v = Math.hypot(c.vx, c.vz);
      // in the car's own frame: local x across, local z along its length
      const co = Math.cos(c.yaw), si = Math.sin(c.yaw);
      const lx = dx * co - dz * si, lz = dx * si + dz * co;
      if (Math.abs(lx) < c.hw + R && Math.abs(lz) < c.hl + R) {
        if (v > 3.5 && a.down <= 0) {
          a.down = 3.4; a.downYaw = Math.atan2(c.vx, c.vz);
          a.vx = c.vx * 0.75 + (dx / (Math.hypot(dx, dz) || 1)) * 1.5; a.vz = c.vz * 0.75 + (dz / (Math.hypot(dx, dz) || 1)) * 1.5;
          a.panic = 0;
          if (a.mode === 'rest') a.restLeft = true;
          events.push({ type: 'hit', speed: v, x: a.x, z: a.z, player: !!c.player });
        } else {
          // a slow car just nudges: step out of its way
          const ex = c.hw + R - Math.abs(lx), ez = c.hl + R - Math.abs(lz);
          if (ex < ez) { const s = Math.sign(lx) || 1; a.x += co * s * ex; a.z -= si * s * ex; } else { const s = Math.sign(lz) || 1; a.x += si * s * ez; a.z += co * s * ez; }
        }
        continue;
      }
      if (v < 4 || a.dodge > 0 || a.down > 0) continue;
      // closest approach along the car's path in the next second and a bit
      const t = (dx * c.vx + dz * c.vz) / (v * v);
      if (t < 0 || t > 1.4) continue;
      const cx = dx - c.vx * t, cz = dz - c.vz * t, miss = Math.hypot(cx, cz);
      if (miss > c.hw + 1.4) continue;
      // jump to the side of the car's path the person is already on
      const sx = -c.vz / v, sz = c.vx / v, side = cx * sx + cz * sz >= 0 ? 1 : -1;
      a.vx = sx * side * 5; a.vz = sz * side * 5; a.dodge = 0.45; a.panic = 5;
      if (a.mode === 'rest') a.restLeft = true;
    }
  }

  function stepAgent(a, dt, minute, cars, walker) {
    a.dodge = Math.max(0, a.dodge - dt);
    a.panic = Math.max(0, a.panic - dt);
    if (a.down > 0) {
      a.down -= dt;
      a.x += a.vx * dt; a.z += a.vz * dt;
      const f = Math.exp(-dt * 3.2); a.vx *= f; a.vz *= f;
      if (a.down <= 0) { a.panic = 4; a.vx = a.vz = 0; }
      return;
    }
    if (a.dodge > 0) { a.x += a.vx * dt; a.z += a.vz * dt; a.speed = 5; a.phase += dt * 11; react(a, cars); return; }
    const acts = a.s.acts, act = acts[a.k], m = minute - a.s.day * DAY;
    if (a.mode === 'rest') {
      a.sit += ((a.seat ? a.seat.sit : 0) - a.sit) * Math.min(1, dt * 4);
      a.speed = 0;
      if (m >= act.until || a.restLeft) {
        // on to the next stay
        if (a.k + 1 >= acts.length) { a.gone = true; return; }
        a.k++;
        a.route = route(a.res, a.s, a.k);
        a.dist = 0; a.mode = 'walk'; a.restLeft = false;
        if (!a.route) { a.gone = true; return; }
      }
      react(a, cars);
      return;
    }
    a.sit = Math.max(0, a.sit - dt * 3);
    const r = a.route;
    if (!r) { a.gone = true; return; }
    // follow the route: aim a little ahead of the current along-distance
    const here = routeAt(r, a.dist);
    const segCross = r.pts[here.i] && r.pts[here.i].cross;
    // at the curb before a crossing: wait while a car is coming (but not forever)
    if (!a.onRoad && a.panic <= 0) {
      const ahead = routeAt(r, Math.min(r.len, a.dist + 1.2));
      const nextCross = r.pts[ahead.i] && r.pts[ahead.i].cross;
      if (nextCross && !segCross) {
        const mid = r.pts[ahead.i], prev = r.pts[ahead.i - 1];
        const busy = roadBusy((mid.x + prev.x) / 2, (mid.z + prev.z) / 2, cars);
        if (busy && a.wait < 9) { a.wait += dt; a.speed = Math.max(0, a.speed - dt * 4); a.mode = 'walk'; settle(a); react(a, cars); return; }
      }
    }
    if (!segCross) a.wait = 0;
    a.onRoad = !!segCross;
    const want = (a.panic > 0 ? RUN : a.res.speed) * (a.onRoad ? 1.25 : 1);
    a.speed += Math.max(-6 * dt, Math.min(3 * dt, want - a.speed));
    const target = routeAt(r, Math.min(r.len, a.dist + 1.5));
    let tx = target.x - a.x, tz = target.z - a.z;
    const tl = Math.hypot(tx, tz);
    if (tl > 0.01) { tx /= tl; tz /= tl; }
    a.x += tx * a.speed * dt; a.z += tz * a.speed * dt;
    // progress is measured on the route, so pushes off the line don't lose the way
    a.dist = Math.min(r.len, a.dist + a.speed * dt * (tl > 3 ? 0.6 : 1));
    if (tl > 0.01) {
      const yaw = Math.atan2(-tx, -tz);
      let d = yaw - a.yaw; d = Math.atan2(Math.sin(d), Math.cos(d));
      a.yaw += d * Math.min(1, dt * 8);
    }
    a.phase += dt * a.speed * 4.4;
    settle(a);
    if (walker) {
      const dx = a.x - walker.x, dz = a.z - walker.z, d = Math.hypot(dx, dz);
      if (d < R + 0.32 && d > 1e-4) { const pen = R + 0.32 - d; a.x += (dx / d) * pen; a.z += (dz / d) * pen; }
    }
    react(a, cars);
    if (r.len - a.dist < 0.35) {
      if (act.stay === 'inside') { a.gone = true; return; } // in through the door
      a.mode = 'rest'; a.seat = seat(a.res, act.place);
    }
    if (a.mode === 'rest' && a.seat) {
      // the last step onto the seat
      a.x += (a.seat.x - a.x) * Math.min(1, dt * 5); a.z += (a.seat.z - a.z) * Math.min(1, dt * 5);
      a.yaw = a.seat.yaw;
    }
  }

  /** Step around street furniture. */
  function settle(a) {
    const list = obstacles.near(a.x, a.z);
    if (!list) return;
    for (const o of list) {
      const dx = a.x - o.x, dz = a.z - o.z, rr = o.r + R, d2 = dx * dx + dz * dz;
      if (d2 >= rr * rr || d2 < 1e-6) continue;
      const d = Math.sqrt(d2), pen = rr - d;
      a.x += (dx / d) * pen; a.z += (dz / d) * pen;
    }
  }

  function separate(list) {
    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      if (a.mode === 'rest' || a.down > 0) continue;
      for (let j = 0; j < list.length; j++) {
        if (i === j) continue;
        const b = list[j], dx = a.x - b.x, dz = a.z - b.z, d2 = dx * dx + dz * dz;
        if (d2 > 0.5 || d2 < 1e-6) continue;
        const d = Math.sqrt(d2), pen = (0.7 - d) * 0.5;
        if (pen > 0) { a.x += (dx / d) * pen; a.z += (dz / d) * pen; }
      }
    }
  }

  // ---- drawing ------------------------------------------------------------------------------
  let meshes = null;
  if (scene) {
    const P = registry.PSXPipeline;
    const mat = P && P.makePSXMaterial ? P.makePSXMaterial({ vertexColors: true }) : new THREE.MeshLambertMaterial({ vertexColors: true });
    meshes = PARTS.map((part) => {
      const m = new THREE.InstancedMesh(partGeometry(part.geo), mat, MAX_DRAWN);
      m.setColorAt(0, _c.setRGB(1, 1, 1));
      m.count = 0;
      m.frustumCulled = false;
      m.name = 'people-' + part.name;
      scene.add(m);
      return m;
    });
  }
  const local = PARTS.map(() => new THREE.Matrix4());
  let drawn = [];

  function render(px, pz) {
    if (!meshes) return;
    const list = [];
    for (const a of live.values()) { const d = Math.hypot(a.x - px, a.z - pz); if (d < DRAW) list.push([d, a]); }
    list.sort((p, q) => p[0] - q[0]);
    drawn = list.slice(0, MAX_DRAWN).map((p) => p[1]);
    for (let n = 0; n < drawn.length; n++) {
      const a = drawn[n];
      if (a.down > 0) {
        _e.set(-Math.PI / 2 * Math.min(1, (3.4 - a.down) * 5), a.downYaw + Math.PI, 0, 'YXZ');
        _p.set(a.x, a.gy + 0.18, a.z);
        poseParts(0, 0, local);
      } else {
        _e.set(0, a.yaw, 0, 'YXZ');
        _p.set(a.x, a.gy + (a.sit > 0.5 ? 0.04 : 0), a.z);
        const amp = Math.min(1, (a.speed / 5.2) * 1.6);
        poseParts(a.speed > 0.05 ? a.phase : 0, amp, local, a.sit > 0 ? { sit: a.sit } : undefined);
      }
      _q.setFromEuler(_e);
      _root.compose(_p, _q, _s.setScalar(a.look.scale));
      for (let i = 0; i < PARTS.length; i++) {
        _m.multiplyMatrices(_root, local[i]);
        meshes[i].setMatrixAt(n, _m);
        meshes[i].setColorAt(n, _c.setHex(a.look[PARTS[i].tint]));
      }
    }
    for (const m of meshes) {
      m.count = drawn.length;
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
    }
  }

  let frame = 0;
  return {
    /**
     * @param {number} px @param {number} pz where the player is
     * @param {number} dt real seconds @param {number} minute the game clock
     * @param {{x:number,z:number,yaw:number,hw:number,hl:number,vx:number,vz:number,player?:boolean}[]} cars
     * @param {{x:number,z:number}|null} walker the player on foot
     * @param {{x:number,z:number}} [view] camera forward, to keep people from appearing in view
     */
    update(px, pz, dt, minute, cars, walker, view) {
      events.length = 0;
      evalTimer -= dt;
      if (evalTimer <= 0 || !filled) { evaluate(px, pz, minute, view ? view.x : 0, view ? view.z : 0); evalTimer = 0.5; }
      const list = [...live.values()];
      for (const a of list) {
        stepAgent(a, dt, minute, cars, walker);
        if (a.gone) { live.delete(a.res.id); continue; }
      }
      separate(list);
      // ground height for the ones that move, a few each frame
      frame++;
      for (const a of list) {
        if (a.mode === 'rest' && a.down <= 0 && a.gyT > 0) continue;
        if ((a.res.id + frame) % 3 === 0 || a.down > 0) { a.gy = ground.getGroundInfo(a.x, a.z).height; a.gyT = 1; }
      }
      render(px, pz);
      return events;
    },
    /** People standing or walking in the road, for traffic to stop for. */
    inRoad() { const out = []; for (const a of live.values()) if (a.onRoad || a.down > 0) out.push({ x: a.x, z: a.z }); return out; },
    people: () => [...live.values()],
    drawnCount: () => drawn.length,
    reset() { live.clear(); filled = false; candAt = null; },
    dispose() {
      live.clear();
      if (meshes) {
        for (const m of meshes) { if (scene) scene.remove(m); m.dispose(); }
        meshes[0].material.dispose();
      }
      meshes = null;
    },
  };
}

function distToSeg(px, pz, ax, az, bx, bz) {
  const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz || 1;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l2));
  return Math.hypot(ax + dx * t - px, az + dz * t - pz);
}

export { CLOCK_RATE };
