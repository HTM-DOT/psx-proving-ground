import * as THREE from 'three';
import { registry } from '../../registry.js';
import { PARTS, SHADOW_PART_INDEX, VARIANT_COUNT, partGeometry, poseParts, lookFor, getCharacterTexture } from '../../game/character.js';
import { walkRoute, routeAt, residentsNear, daySchedule, stateAt, obstacleGrid, CLOCK_RATE, DAY } from './people.js';
import { streetscape, signalPhase } from './streetscape.js';

// The people on the streets near the player. Every resident has a day (people.js); the few whose
// day puts them outdoors near the player are brought to life here as walkers that follow their
// route on the sidewalks, obey traffic signals and oncoming cars at crossings, steer smoothly
// around furniture/buildings/parked cars, react to horns/crashes/rain/on-foot player, sit on
// unoccupied benches and café chairs, dodge fast cars, take real speed-proportional damage with
// parabolic launch + articulated ragdoll + grounded horizontal shadow, and fade through doors.

const HOME_RADIUS = 440; // residents whose home is this close may be about
const LIVE = 150; // people are simulated this close to the player
const POP_IN = 70; // and only appear from nowhere farther than this (doors are fine anywhere)
const INCAP_RECYCLE = 95; // incapacitated NPCs stay down until player moves > 95 m away
const DRAW = 110, MAX_DRAWN = 120, MAX_LIVE = 300;
const R = 0.3; // body radius
const RUN = 4.6;
const SEP_CELL = 4; // 4x4 m spatial grid for O(N) pedestrian separation & social glances
const DOOR_FADE_SEC = 0.35;
const GRAVITY = 22;
const BOUNCE_RESTITUTION = 0.25;

const _m = new THREE.Matrix4(), _root = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(0, 0, 0, 'YXZ');
const _p = new THREE.Vector3(), _s = new THREE.Vector3(), _c = new THREE.Color();

/**
 * @param {any} region
 * @param {THREE.Scene|null} scene
 * @param {{ground?: any}} [opts]
 */
export function createPedestrians(region, scene, opts = {}) {
  const ground = opts.ground || region.ground;
  const S = streetscape(region);
  const signalNodes = S.signalNodes || new Set();
  const roadNodes = region.roads && region.roads.nodes ? region.roads.nodes : [];
  const homes = new Map(); // chunk -> residents
  const schedules = new Map(); // resident id -> {day, acts}
  const live = new Map(); // resident id -> agent
  const occupiedSeats = new Map(); // seatKey -> resident id (prevents stacking on benches/chairs)
  const obstacles = obstacleGrid(region);
  let candidates = [], candAt = null, evalTimer = 0, filled = false;
  let simTime = 0;

  // reusable scratch containers for zero-allocation hot loop
  const activeList = [];
  const drawPool = [];
  const drawPairs = [];
  const drawn = [];
  const sepGrid = new Map();
  const _steerOut = [0, 0];
  const poseMod = { sit: 0, headYaw: 0, rain: 0, limp: 0, ragdoll: 0, ragdollSeed: 0, ragdollTime: 0, idleTime: 0, look: null };

  function schedule(res, day) {
    let s = schedules.get(res.id);
    if (!s || s.day !== day) { s = { day, acts: daySchedule(region, res, day), routes: [] }; schedules.set(res.id, s); }
    return s;
  }
  function route(res, s, k) {
    if (s.routes[k] === undefined) s.routes[k] = k > 0 ? walkRoute(region, s.acts[k - 1].place, s.acts[k].place, res.off) : null;
    return s.routes[k];
  }

  /** Nearest signalized intersection node within 24 m of a crosswalk, or -1. */
  function nearSignalNode(x, z) {
    let best = -1, bd = 24;
    for (const id of signalNodes) {
      const n = roadNodes[id];
      if (!n) continue;
      const d = Math.hypot(n.x - x, n.z - z);
      if (d < bd) { bd = d; best = id; }
    }
    return best;
  }

  function releaseSeat(a) {
    if (a && a.seatKey) {
      if (occupiedSeats.get(a.seatKey) === a.res.id) occupiedSeats.delete(a.seatKey);
      a.seatKey = null;
    }
  }

  /** Claim an unoccupied seat slot at a bench/café table, or stand nearby if full. */
  function claimSeat(res, place) {
    const px = Math.round(place.x * 10), pz = Math.round(place.z * 10);
    if (place.spot === 'bench') {
      const y = place.face;
      const pref = res.id % 2;
      for (let t = 0; t < 2; t++) {
        const slot = (pref + t) % 2;
        const key = 'b:' + px + ',' + pz + ':' + slot;
        const owner = occupiedSeats.get(key);
        if (owner == null || owner === res.id) {
          occupiedSeats.set(key, res.id);
          const u = slot ? 0.44 : -0.44;
          return { x: place.x + Math.cos(y) * u + Math.sin(y) * 0.58, z: place.z + Math.sin(y) * u - Math.cos(y) * 0.58, yaw: Math.PI - y, sit: 1, key };
        }
      }
      // Both bench slots occupied: stand politely beside the bench instead of stacking
      const side = res.id % 2 ? 1.35 : -1.35;
      return { x: place.x + Math.cos(y) * side + Math.sin(y) * 0.65, z: place.z + Math.sin(y) * side - Math.cos(y) * 0.65, yaw: Math.PI - y, sit: 0, key: null };
    }
    if (place.spot === 'cafeTable') {
      const y = place.face, c = Math.cos(y), s = Math.sin(y);
      const key = 'c:' + px + ',' + pz;
      const owner = occupiedSeats.get(key);
      if (owner == null || owner === res.id) {
        occupiedSeats.set(key, res.id);
        return { x: place.x - c * 0.53, z: place.z - s * 0.53, yaw: Math.atan2(c, s), sit: 1, key };
      }
      const side = res.id % 2 ? 1.05 : -1.05;
      return { x: place.x - c * 0.65 - s * side, z: place.z - s * 0.65 + c * side, yaw: Math.atan2(c, s), sit: 0, key: null };
    }
    const u = ((res.id * 0.37) % 1 - 0.5) * 3, y = place.face;
    return { x: place.x + Math.cos(y) * u, z: place.z + Math.sin(y) * u, yaw: Math.PI - y + (((res.id * 0.71) % 1) - 0.5) * 0.8, sit: 0, key: null };
  }

  function spawn(res, s, k, walked) {
    const acts = s.acts, act = acts[k];
    const look = lookFor(res.look);
    const a = {
      res, s, k, look,
      x: 0, z: 0, y: 0, yaw: 0, headYaw: 0, speed: 0,
      phase: (res.id * 1.7) % 6.28,
      mode: 'walk', dist: 0, route: null,
      sit: 0, sitT: 0,
      hp: 100, state: 'normal', // 'normal' | 'stagger' | 'injured' | 'incapacitated'
      down: 0, fallTime: 0, downYaw: 0, spinVel: 0, standBlend: 0,
      vx: 0, vy: 0, vz: 0, airborne: false,
      panic: 0, dodge: 0, wait: 0, rainPose: 0,
      gy: 0, gyT: 0, onRoad: false,
      seat: null, seatKey: null,
      fade: 1, fadeDir: 0,
      fleeX: 0, fleeZ: 0, fleeT: 0,
    };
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
      a.mode = 'rest';
      a.seat = claimSeat(res, act.place);
      a.seatKey = a.seat.key;
      a.x = a.seat.x; a.z = a.seat.z; a.yaw = a.seat.yaw; a.sit = a.seat.sit;
    }
    a.gy = ground.getGroundInfo(a.x, a.z).height;
    a.y = a.gy;
    return a;
  }

  /** Every so often: who should be out near the player now, and who is gone. */
  function evaluate(px, pz, minute, camFx, camFz) {
    if (!candAt || Math.hypot(px - candAt.x, pz - candAt.z) > 60) {
      candidates = residentsNear(region, px, pz, HOME_RADIUS, homes).sort((p, q) => Math.hypot(p.home.x - px, p.home.z - pz) - Math.hypot(q.home.x - px, q.home.z - pz));
      candAt = { x: px, z: pz };
    }
    const day = Math.floor(minute / DAY), m = minute - day * DAY;
    let budget = filled ? 120 : 3000;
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
      if (distToSeg(px, pz, from.x, from.z, to.x, to.z) > LIVE + 60) continue;
      if (s.routes[st.k] === undefined) budget -= 2;
      const a = spawn(res, s, st.k, st.walked);
      if (!a) continue;
      const d = Math.hypot(a.x - px, a.z - pz);
      if (d > LIVE) { releaseSeat(a); continue; }
      const justOut = a.mode === 'walk' && a.dist < 1.2;
      const inFront = ((a.x - px) * camFx + (a.z - pz) * camFz) > -10;
      if (filled && !justOut && d < POP_IN && inFront) { releaseSeat(a); continue; }
      // Smooth 0.35 s doorway emergence instead of abrupt pop-in
      if (filled && justOut) { a.fade = 0.02; a.fadeDir = 1; }
      live.set(res.id, a);
    }
    for (const [id, a] of live) {
      const dist = Math.hypot(a.x - px, a.z - pz);
      if ((a.state === 'incapacitated' && dist > INCAP_RECYCLE) || dist > LIVE + 25) {
        releaseSeat(a);
        live.delete(id);
      }
    }
    filled = true;
  }

  /** Is a car about to cross this stretch of road? */
  function roadBusy(x, z, cars) {
    for (let i = 0; i < cars.length; i++) {
      const c = cars[i];
      const dx = x - c.x, dz = z - c.z, d = Math.hypot(dx, dz);
      const v = Math.hypot(c.vx, c.vz);
      if (d < 5.0 && v > 0.5) return true;
      if (d > 24 || v < 2) continue;
      if ((dx * c.vx + dz * c.vz) / (d * v) > 0.52) return true;
    }
    return false;
  }

  /** True if a signalized intersection currently forbids pedestrians from stepping onto this crosswalk. */
  function signalForbidsCrossing(prevPt, nextPt) {
    const mx = (prevPt.x + nextPt.x) * 0.5, mz = (prevPt.z + nextPt.z) * 0.5;
    const nodeId = nearSignalNode(mx, mz);
    if (nodeId < 0) return false;
    const cdx = nextPt.x - prevPt.x, cdz = nextPt.z - prevPt.z;
    const carPhase = signalPhase(nodeId, simTime, -cdz, cdx);
    return carPhase !== 'red';
  }

  const events = [];

  /** Cars, horn, crashes, and on-foot player reactions + real speed-proportional impact physics. */
  function react(a, cars, walker, env) {
    if (a.state === 'incapacitated') return;
    let wantHead = 0;
    if (env && env.horn) {
      const hdx = env.horn.x - a.x, hdz = env.horn.z - a.z, hd = Math.hypot(hdx, hdz);
      if (hd < 22) {
        const ang = Math.atan2(-hdx, -hdz) - a.yaw;
        wantHead = Math.max(-0.9, Math.min(0.9, Math.atan2(Math.sin(ang), Math.cos(ang))));
        if (a.onRoad || hd < 10) {
          a.panic = Math.max(a.panic, 3.5);
          if (a.mode === 'rest') { releaseSeat(a); a.restLeft = true; }
          if ((a.onRoad || hd < 7.5) && a.dodge <= 0 && a.down <= 0 && hd > 0.1) {
            // Startled step away from horn
            a.vx = -(hdx / hd) * 4.2;
            a.vz = -(hdz / hd) * 4.2;
            a.dodge = 0.38;
          }
        }
      }
    }
    if (env && env.crash) {
      const cdx = env.crash.x - a.x, cdz = env.crash.z - a.z, cd = Math.hypot(cdx, cdz);
      if (cd < 26) {
        a.panic = Math.max(a.panic, 4.5);
        a.fleeX = env.crash.x;
        a.fleeZ = env.crash.z;
        a.fleeT = Math.max(a.fleeT, 3.0);
        const ang = Math.atan2(-cdx, -cdz) - a.yaw;
        wantHead = Math.max(-0.9, Math.min(0.9, Math.atan2(Math.sin(ang), Math.cos(ang))));
        if (a.mode === 'rest') { releaseSeat(a); a.restLeft = true; }
      }
    }
    if (walker && a.down <= 0) {
      const wdx = walker.x - a.x, wdz = walker.z - a.z, wd = Math.hypot(wdx, wdz);
      if (wd < 3.6 && wd > 0.05) {
        const ang = Math.atan2(-wdx, -wdz) - a.yaw;
        const rel = Math.atan2(Math.sin(ang), Math.cos(ang));
        if (Math.abs(rel) < 1.25 && wantHead === 0) wantHead = Math.max(-0.85, Math.min(0.85, rel * 0.85));
        if (wd < 1.45 && a.mode === 'walk') {
          // Politely sidestep away from approaching on-foot player
          const inv = 1 / wd;
          a.x -= wdx * inv * 0.04;
          a.z -= wdz * inv * 0.04;
        }
      }
    }
    for (let i = 0; i < cars.length; i++) {
      const c = cars[i];
      const dx = a.x - c.x, dz = a.z - c.z;
      if (Math.abs(dx) > 15 || Math.abs(dz) > 15) continue;
      const v = Math.hypot(c.vx, c.vz);
      const co = Math.cos(c.yaw), si = Math.sin(c.yaw);
      const lx = dx * co - dz * si, lz = dx * si + dz * co;
      if (Math.abs(lx) < c.hw + R && Math.abs(lz) < c.hl + R) {
        if (v > 3.5 && a.down <= 0 && a.state !== 'incapacitated') {
          const dl = Math.hypot(dx, dz) || 1;
          releaseSeat(a);
          a.restLeft = true;
          a.fade = 1; a.fadeDir = 0;
          a.fallTime = 0;
          a.downYaw = Math.atan2(c.vx, c.vz);
          if (v > 8.5) {
            // Medium/heavy impact: incapacitated, real parabolic launch, never gets back up
            a.hp = 0;
            a.state = 'incapacitated';
            a.down = Infinity;
            a.vy = Math.min(9, 2.2 + v * 0.28);
            a.vx = c.vx * 0.78 + (dx / dl) * (1.8 + Math.min(4, v * 0.15));
            a.vz = c.vz * 0.78 + (dz / dl) * (1.8 + Math.min(4, v * 0.15));
            a.y = Math.max(a.y, a.gy + 0.12);
            a.airborne = true;
            a.spinVel = (a.res.id % 2 ? 1 : -1) * Math.min(6, 1.5 + v * 0.18);
            a.panic = 0;
          } else {
            // Light impact (3.5 < v <= 8.5 m/s): proportional HP loss, stagger/short knockdown, rises limping
            const dmg = Math.round(25 + (v - 3.5) * 3);
            a.hp = Math.max(0, a.hp - dmg);
            if (a.hp <= 0) {
              a.state = 'incapacitated';
              a.down = Infinity;
              a.vy = Math.min(9, 2.2 + v * 0.28);
              a.vx = c.vx * 0.75 + (dx / dl) * 1.8;
              a.vz = c.vz * 0.75 + (dz / dl) * 1.8;
              a.y = Math.max(a.y, a.gy + 0.12);
              a.airborne = true;
              a.spinVel = (a.res.id % 2 ? 1 : -1) * 2.2;
              a.panic = 0;
            } else {
              a.state = 'stagger';
              a.down = 3.5;
              a.vy = Math.min(3.2, 0.8 + v * 0.2);
              a.vx = c.vx * 0.55 + (dx / dl) * 1.4;
              a.vz = c.vz * 0.55 + (dz / dl) * 1.4;
              a.y = Math.max(a.y, a.gy + 0.06);
              a.airborne = true;
              a.spinVel = (a.res.id % 2 ? 1 : -1) * 1.1;
              a.panic = 0;
            }
          }
          events.push({ type: 'hit', speed: v, x: a.x, z: a.z, player: !!c.player, heavy: a.state === 'incapacitated' });
        } else {
          const ex = c.hw + R - Math.abs(lx), ez = c.hl + R - Math.abs(lz);
          if (ex < ez) { const s = Math.sign(lx) || 1; a.x += co * s * ex; a.z -= si * s * ex; }
          else { const s = Math.sign(lz) || 1; a.x += si * s * ez; a.z += co * s * ez; }
          settle(a);
        }
        continue;
      }
      if (v > 3 && Math.abs(dx) < 10 && Math.abs(dz) < 10 && wantHead === 0) {
        const ang = Math.atan2(dx, dz) - a.yaw;
        wantHead = Math.max(-0.7, Math.min(0.7, Math.atan2(Math.sin(ang), Math.cos(ang))));
      }
      if (v > 2.5 && a.down <= 0) {
        const dist = Math.hypot(dx, dz);
        if (dist < 12 && dist > 0.1) {
          const approach = (dx * c.vx + dz * c.vz) / (dist * v);
          if (approach > 0.35 || (!a.onRoad && dist < 6.5)) {
            const tProj = Math.max(0, (dx * c.vx + dz * c.vz) / (v * v));
            const missProj = Math.hypot(dx - c.vx * tProj, dz - c.vz * tProj);
            if (missProj < c.hw + 2.8 || (!a.onRoad && dist < 5.5)) {
              a.panic = Math.max(a.panic, 4.0);
              a.fleeX = c.x;
              a.fleeZ = c.z;
              a.fleeT = Math.max(a.fleeT, 2.2);
              if (a.mode === 'rest') { releaseSeat(a); a.restLeft = true; }
            }
          }
        }
      }
      if (v < 4 || a.dodge > 0 || a.down > 0) continue;
      const t = (dx * c.vx + dz * c.vz) / (v * v);
      if (t < 0 || t > 1.4) continue;
      const cx = dx - c.vx * t, cz = dz - c.vz * t, miss = Math.hypot(cx, cz);
      if (miss > c.hw + 1.4) continue;
      const sx = -c.vz / v, sz = c.vx / v, side = cx * sx + cz * sz >= 0 ? 1 : -1;
      a.vx = sx * side * 5; a.vz = sz * side * 5; a.dodge = 0.45; a.panic = 5;
      if (a.mode === 'rest') { releaseSeat(a); a.restLeft = true; }
    }
    a.headYaw += (wantHead - a.headYaw) * 0.2;
  }

  /** Predictive lookahead steering around sidewalk furniture, parked cars & buildings (zero alloc). */
  function lookaheadSteer(a, tx, tz) {
    const list = obstacles.near(a.x + tx * 1.1, a.z + tz * 1.1);
    if (!list) { _steerOut[0] = tx; _steerOut[1] = tz; return _steerOut; }
    let sx = 0, sz = 0;
    for (let i = 0; i < list.length; i++) {
      const o = list[i];
      if (o.isObb) {
        // Check lookahead point against OBB expanded by R + 0.35
        const px = a.x + tx * 1.1 - o.x, pz = a.z + tz * 1.1 - o.z;
        const lx = px * o.co - pz * o.si, lz = px * o.si + pz * o.co;
        const qx = Math.max(-o.hx, Math.min(o.hx, lx)), qz = Math.max(-o.hz, Math.min(o.hz, lz));
        const ox = lx - qx, oz = lz - qz;
        const d2 = ox * ox + oz * oz;
        const pad = R + 0.45;
        if (d2 < pad * pad) {
          let nx, nz, strength;
          if (d2 > 1e-6) { const d = Math.sqrt(d2); nx = ox / d; nz = oz / d; strength = (pad - d) / pad; }
          else {
            const ex = o.hx - Math.abs(lx), ez = o.hz - Math.abs(lz);
            if (ex < ez) { nx = Math.sign(lx) || 1; nz = 0; } else { nx = 0; nz = Math.sign(lz) || 1; }
            strength = 1;
          }
          sx += (nx * o.co + nz * o.si) * strength * 0.9;
          sz += (-nx * o.si + nz * o.co) * strength * 0.9;
        }
        continue;
      }
      const dx = o.x - a.x, dz = o.z - a.z;
      const along = dx * tx + dz * tz;
      if (along < -0.1 || along > 2.2) continue;
      const lat = dx * -tz + dz * tx; // + on left of travel
      const clearance = o.r + R + 0.35;
      if (Math.abs(lat) < clearance) {
        const push = (clearance - Math.abs(lat)) / clearance;
        const side = lat >= 0 ? -1 : 1;
        sx += -tz * side * push * 0.85;
        sz += tx * side * push * 0.85;
      }
    }
    if (sx === 0 && sz === 0) { _steerOut[0] = tx; _steerOut[1] = tz; return _steerOut; }
    const rx = tx + sx, rz = tz + sz, rl = Math.hypot(rx, rz) || 1;
    _steerOut[0] = rx / rl; _steerOut[1] = rz / rl;
    return _steerOut;
  }

  function stepAgent(a, dt, minute, cars, walker, env) {
    a.dodge = Math.max(0, a.dodge - dt);
    a.panic = Math.max(0, a.panic - dt);
    a.fleeT = Math.max(0, a.fleeT - dt);
    if (a.standBlend > 0) a.standBlend = Math.max(0, a.standBlend - dt / 0.45);
    const rain = !!(env && env.rain);
    a.rainPose += ((rain && a.mode === 'walk' && a.down <= 0 && a.state !== 'incapacitated' ? 1 : 0) - a.rainPose) * Math.min(1, dt * 6);

    // Smooth doorway fade-in / fade-out (0.35 s)
    if (a.fadeDir > 0) {
      a.fade = Math.min(1, a.fade + dt / DOOR_FADE_SEC);
      if (a.fade >= 1) a.fadeDir = 0;
    } else if (a.fadeDir < 0) {
      a.fade = Math.max(0, a.fade - dt / DOOR_FADE_SEC);
      a.speed = Math.max(0, a.speed - dt * 6);
      if (a.fade <= 0) { releaseSeat(a); a.gone = true; }
      return;
    }

    // Knocked down / ballistic launch / incapacitated physics
    if (a.state === 'incapacitated' || a.down > 0) {
      a.fallTime += dt;
      const ox = a.x, oz = a.z;
      a.x += a.vx * dt;
      a.z += a.vz * dt;
      a.vy -= GRAVITY * dt;
      a.y += a.vy * dt;
      if (a.y <= a.gy) {
        a.y = a.gy;
        if (a.vy < -1.1) {
          a.vy = -a.vy * BOUNCE_RESTITUTION;
        } else {
          a.vy = 0;
          a.airborne = false;
        }
        const f = Math.exp(-dt * 4.5);
        a.vx *= f; a.vz *= f;
        a.spinVel *= Math.exp(-dt * 6);
      } else {
        const f = Math.exp(-dt * 0.45);
        a.vx *= f; a.vz *= f;
        a.downYaw += a.spinVel * dt;
        a.spinVel *= Math.exp(-dt * 2.2);
      }
      // Secondary vehicle impacts nudge/push already-downed NPCs instead of ghosting them
      if (cars && cars.length) {
        for (let i = 0; i < cars.length; i++) {
          const c = cars[i];
          const dx = a.x - c.x, dz = a.z - c.z;
          if (Math.abs(dx) > 6 || Math.abs(dz) > 6) continue;
          const co = Math.cos(c.yaw), si = Math.sin(c.yaw);
          const lx = dx * co - dz * si, lz = dx * si + dz * co;
          if (Math.abs(lx) < c.hw + R && Math.abs(lz) < c.hl + R) {
            const ex = c.hw + R - Math.abs(lx), ez = c.hl + R - Math.abs(lz);
            if (ex < ez) { const s = Math.sign(lx) || 1; a.x += co * s * ex; a.z -= si * s * ex; }
            else { const s = Math.sign(lz) || 1; a.x += si * s * ez; a.z += co * s * ez; }
            const v = Math.hypot(c.vx, c.vz);
            if (v > 0.6) {
              const dl = Math.hypot(dx, dz) || 1;
              a.vx = c.vx * 0.65 + (dx / dl) * Math.min(3.5, 0.8 + v * 0.15);
              a.vz = c.vz * 0.65 + (dz / dl) * Math.min(3.5, 0.8 + v * 0.15);
              if (v > 3.5 && a.y <= a.gy + 0.1) {
                a.vy = Math.max(a.vy, Math.min(4.0, 0.6 + v * 0.16));
                a.airborne = true;
              }
              a.spinVel += (a.res.id % 2 ? 1 : -1) * Math.min(2.5, v * 0.12);
            }
          }
        }
      }
      // NPC-03: collide with buildings & parked cars even while flying/sliding on the ground
      if (settle(a)) {
        const bx = a.x - ox, bz = a.z - oz;
        if (Math.hypot(bx, bz) > 1e-4) { a.vx *= -0.25; a.vz *= -0.25; }
      }
      if (a.state === 'incapacitated') {
        // Stays incapacitated on the ground until player moves > 95 m away
        return;
      }
      a.down -= dt;
      if (a.down <= 0 && a.y <= a.gy + 0.05) {
        a.state = 'injured';
        a.down = 0;
        a.standBlend = 1;
        a.y = a.gy;
        a.vy = 0;
        a.vx = a.vz = 0;
        a.panic = 5.5;
      }
      return;
    }

    a.y = a.gy;

    if (a.dodge > 0) {
      a.x += a.vx * dt; a.z += a.vz * dt;
      a.speed = 5; a.phase += dt * 11;
      // NPC-03: never dodge through building walls or parked cars
      settle(a);
      react(a, cars, walker, env);
      return;
    }

    const acts = a.s.acts, act = acts[a.k], m = minute - a.s.day * DAY;
    if (a.mode === 'rest') {
      a.sit += ((a.seat ? a.seat.sit : 0) - a.sit) * Math.min(1, dt * 4);
      a.speed = 0;
      if (m >= act.until || a.restLeft || (rain && act.stay === 'sit')) {
        releaseSeat(a);
        if (a.k + 1 >= acts.length) { a.gone = true; return; }
        a.k++;
        a.route = route(a.res, a.s, a.k);
        a.dist = 0; a.mode = 'walk'; a.restLeft = false;
        if (!a.route) { a.gone = true; return; }
      }
      if (walker) {
        const dx = a.x - walker.x, dz = a.z - walker.z, d = Math.hypot(dx, dz);
        if (d < R + 0.35) {
          const pen = R + 0.35 - d;
          const nx = d > 1e-4 ? dx / d : Math.sin(a.yaw);
          const nz = d > 1e-4 ? dz / d : Math.cos(a.yaw);
          walker.x -= nx * pen;
          walker.z -= nz * pen;
          const ang = Math.atan2(dx, dz) - a.yaw;
          a.headYaw = Math.max(-0.85, Math.min(0.85, Math.atan2(Math.sin(ang), Math.cos(ang))));
        }
      }
      react(a, cars, walker, env);
      return;
    }
    a.sit = Math.max(0, a.sit - dt * 3);
    const r = a.route;
    if (!r) { a.gone = true; return; }
    const here = routeAt(r, a.dist);
    const segCross = r.pts[here.i] && r.pts[here.i].cross;
    // at the curb before a crossing: obey traffic signals and wait for oncoming cars (never step into traffic)
    if (!a.onRoad && a.panic <= 0) {
      const ahead = routeAt(r, Math.min(r.len, a.dist + 1.2));
      const nextCross = r.pts[ahead.i] && r.pts[ahead.i].cross;
      if (nextCross && !segCross) {
        const mid = r.pts[ahead.i], prev = r.pts[ahead.i - 1];
        const redSignal = signalForbidsCrossing(prev, mid);
        const busy = roadBusy((mid.x + prev.x) * 0.5, (mid.z + prev.z) * 0.5, cars);
        if (redSignal || busy) {
          a.wait += dt;
          a.speed = Math.max(0, a.speed - dt * 5);
          a.mode = 'walk';
          a.headYaw = Math.sin(a.wait * 1.4 + a.res.id) * 0.45;
          settle(a);
          react(a, cars, walker, env);
          return;
        }
      }
    }
    if (!segCross) a.wait = 0;
    a.onRoad = !!segCross;
    const injuredScale = a.state === 'injured' ? 0.62 : 1;
    const baseSpeed = (a.panic > 0 ? RUN : a.res.speed * (rain ? 1.3 : 1)) * injuredScale;
    const want = baseSpeed * (a.onRoad ? 1.35 : 1);
    a.speed += Math.max(-6 * dt, Math.min(3 * dt, want - a.speed));
    let tx, tz, tl;
    if (a.fleeT > 0) {
      // Actively flee away from a nearby crash
      tx = a.x - a.fleeX; tz = a.z - a.fleeZ;
      tl = Math.hypot(tx, tz);
      if (tl > 0.01) { tx /= tl; tz /= tl; }
    } else {
      const target = routeAt(r, Math.min(r.len, a.dist + 1.6));
      tx = target.x - a.x; tz = target.z - a.z;
      tl = Math.hypot(tx, tz);
      if (tl > 0.01) { tx /= tl; tz /= tl; }
    }
    if (!a.onRoad) { const st = lookaheadSteer(a, tx, tz); tx = st[0]; tz = st[1]; }
    a.x += tx * a.speed * dt; a.z += tz * a.speed * dt;
    if (a.fleeT <= 0) a.dist = Math.min(r.len, a.dist + a.speed * dt * (tl > 3 ? 0.6 : 1));
    if (tl > 0.01) {
      const yaw = Math.atan2(-tx, -tz);
      let d = yaw - a.yaw; d = Math.atan2(Math.sin(d), Math.cos(d));
      a.yaw += d * Math.min(1, dt * 8);
    }
    a.phase += dt * a.speed * (a.state === 'injured' ? 3.4 : 4.4);
    settle(a);
    if (walker) {
      const dx = a.x - walker.x, dz = a.z - walker.z, d = Math.hypot(dx, dz);
      if (d < R + 0.35 && d > 1e-4) {
        const pen = R + 0.35 - d;
        a.x += (dx / d) * pen; a.z += (dz / d) * pen;
        // Look back startled when bumped by on-foot player
        const ang = Math.atan2(dx, dz) - a.yaw;
        a.headYaw = Math.max(-0.85, Math.min(0.85, Math.atan2(Math.sin(ang), Math.cos(ang))));
      }
    }
    react(a, cars, walker, env);
    if (a.fleeT <= 0 && r.len - a.dist < 0.35) {
      if (act.stay === 'inside') { a.fadeDir = -1; return; }
      a.mode = 'rest';
      a.seat = claimSeat(a.res, act.place);
      a.seatKey = a.seat.key;
    }
    if (a.mode === 'rest' && a.seat) {
      a.x += (a.seat.x - a.x) * Math.min(1, dt * 5); a.z += (a.seat.z - a.z) * Math.min(1, dt * 5);
      a.yaw = a.seat.yaw;
    }
  }

  /** Push pedestrian out of street furniture circles, parked car OBBs, and building OBBs. Returns true if pushed. */
  function settle(a) {
    const list = obstacles.near(a.x, a.z);
    if (!list) return false;
    let hit = false;
    for (let i = 0; i < list.length; i++) {
      const o = list[i];
      const dx = a.x - o.x, dz = a.z - o.z;
      if (o.isObb) {
        const lx = dx * o.co - dz * o.si, lz = dx * o.si + dz * o.co;
        const qx = Math.max(-o.hx, Math.min(o.hx, lx)), qz = Math.max(-o.hz, Math.min(o.hz, lz));
        const ox = lx - qx, oz = lz - qz;
        const d2 = ox * ox + oz * oz;
        if (d2 >= R * R) continue;
        let nx, nz, pen;
        if (d2 > 1e-8) { const d = Math.sqrt(d2); nx = ox / d; nz = oz / d; pen = R - d; }
        else {
          const ex = o.hx - Math.abs(lx), ez = o.hz - Math.abs(lz);
          if (ex < ez) { nx = Math.sign(lx) || 1; nz = 0; pen = ex + R; }
          else { nx = 0; nz = Math.sign(lz) || 1; pen = ez + R; }
        }
        a.x += (nx * o.co + nz * o.si) * pen;
        a.z += (-nx * o.si + nz * o.co) * pen;
        hit = true;
      } else {
        const rr = o.r + R, d2 = dx * dx + dz * dz;
        if (d2 >= rr * rr || d2 < 1e-6) continue;
        const d = Math.sqrt(d2), pen = rr - d;
        a.x += (dx / d) * pen; a.z += (dz / d) * pen;
        hit = true;
      }
    }
    return hit;
  }

  /** O(N) spatial-grid (4x4 m) separation & subtle social glances between nearby pedestrians. */
  function separate(list) {
    for (const cell of sepGrid.values()) cell.length = 0;
    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      if (a.down > 0 || a.state === 'incapacitated') continue;
      const gx = Math.floor(a.x / SEP_CELL), gz = Math.floor(a.z / SEP_CELL);
      const k = (gx + 4096) * 8192 + (gz + 4096);
      let cell = sepGrid.get(k);
      if (!cell) sepGrid.set(k, (cell = []));
      cell.push(a);
    }
    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      if (a.mode === 'rest' || a.down > 0 || a.state === 'incapacitated') continue;
      const gx = Math.floor(a.x / SEP_CELL), gz = Math.floor(a.z / SEP_CELL);
      for (let ox = -1; ox <= 1; ox++) for (let oz = -1; oz <= 1; oz++) {
        const cell = sepGrid.get((gx + ox + 4096) * 8192 + (gz + oz + 4096));
        if (!cell) continue;
        for (let j = 0; j < cell.length; j++) {
          const b = cell[j];
          if (b === a) continue;
          const dx = a.x - b.x, dz = a.z - b.z, d2 = dx * dx + dz * dz;
          if (d2 < 0.5 && d2 > 1e-6) {
            const d = Math.sqrt(d2), pen = (0.7 - d) * 0.5;
            if (pen > 0) { a.x += (dx / d) * pen; a.z += (dz / d) * pen; }
          } else if (d2 < 6.25 && a.panic <= 0 && Math.abs(a.headYaw) < 0.05) {
            const ang = Math.atan2(dx, dz) - a.yaw;
            const rel = Math.atan2(Math.sin(ang), Math.cos(ang));
            if (Math.abs(rel) < 0.9) a.headYaw = rel * 0.4;
          }
        }
      }
    }
  }

  // ---- drawing (4 texture variants for torso, head & upper sleeves; shared InstancedMesh for other parts) ----
  const VARIANT_PARTS = [0, 1, 4, 6]; // torso, head, armUpperL, armUpperR
  const VARIANT_PART_SET = new Set(VARIANT_PARTS);
  let meshes = null, variantMeshes = null, bodyMats = null, shadowMat = null;
  const variantCounts = [0, 0, 0, 0];
  if (scene) {
    const P = registry.PSXPipeline;
    const makeM = (o) => (P && P.makePSXMaterial ? P.makePSXMaterial(o) : new THREE.MeshLambertMaterial(o));
    bodyMats = [];
    for (let v = 0; v < VARIANT_COUNT; v++) {
      const atlas = getCharacterTexture(v);
      bodyMats.push(makeM(atlas ? { vertexColors: true, map: atlas } : { vertexColors: true }));
    }
    shadowMat = makeM({ vertexColors: true, transparent: true, opacity: 0.56, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
    variantMeshes = VARIANT_PARTS.map(() => []);
    for (let vp = 0; vp < VARIANT_PARTS.length; vp++) {
      const part = PARTS[VARIANT_PARTS[vp]];
      for (let v = 0; v < VARIANT_COUNT; v++) {
        const m = new THREE.InstancedMesh(partGeometry(part.geo), bodyMats[v], MAX_DRAWN);
        m.setColorAt(0, _c.setRGB(1, 1, 1));
        m.count = 0;
        m.frustumCulled = false;
        m.name = 'people-' + part.name + '-v' + v;
        scene.add(m);
        variantMeshes[vp].push(m);
      }
    }
    meshes = PARTS.map((part, idx) => {
      if (VARIANT_PART_SET.has(idx)) return null; // handled by variantMeshes
      const m = new THREE.InstancedMesh(partGeometry(part.geo), part.tint === 'shadow' ? shadowMat : bodyMats[0], MAX_DRAWN);
      m.setColorAt(0, _c.setRGB(1, 1, 1));
      m.count = 0;
      m.frustumCulled = false;
      m.name = 'people-' + part.name;
      scene.add(m);
      return m;
    });
  }
  const local = PARTS.map(() => new THREE.Matrix4());

  function render(px, pz) {
    if (!meshes) return;
    drawPairs.length = 0;
    let poolIdx = 0;
    for (const a of live.values()) {
      const d = Math.hypot(a.x - px, a.z - pz);
      if (d < DRAW) {
        let pair = drawPool[poolIdx++];
        if (!pair) drawPool.push((pair = { d: 0, a: null }));
        pair.d = d; pair.a = a;
        drawPairs.push(pair);
      }
    }
    drawPairs.sort((p, q) => p.d - q.d);
    const count = Math.min(MAX_DRAWN, drawPairs.length);
    drawn.length = count;
    for (let v = 0; v < VARIANT_COUNT; v++) variantCounts[v] = 0;

    for (let n = 0; n < count; n++) {
      const a = drawPairs[n].a;
      drawn[n] = a;
      const fallen = a.state === 'incapacitated' || a.down > 0;
      const visScale = a.look.scale * (a.fade < 1 ? a.fade * (2 - a.fade) : 1);
      poseMod.look = a.look;

      const sb = !fallen && a.standBlend > 0.001 ? a.standBlend * a.standBlend * (3 - 2 * a.standBlend) : 0;
      if (fallen) {
        const ragBlend = Math.min(1, a.fallTime * 4.5);
        const pitch = -Math.PI / 2 * ragBlend;
        const airH = Math.max(0, a.y - a.gy);
        _e.set(pitch, a.downYaw + Math.PI, 0, 'YXZ');
        _p.set(a.x, a.gy + airH + 0.24, a.z);
        poseMod.sit = 0;
        poseMod.headYaw = 0;
        poseMod.rain = 0;
        poseMod.limp = 0;
        poseMod.ragdoll = ragBlend;
        poseMod.ragdollSeed = a.res.id;
        poseMod.ragdollTime = a.fallTime;
        poseMod.idleTime = 0;
        poseParts(0, 0, local, poseMod);
      } else if (sb > 0) {
        // Smooth 0.45 s stand-up interpolation from -90 deg to upright
        const fallYaw = a.downYaw + Math.PI;
        const dYaw = Math.atan2(Math.sin(fallYaw - a.yaw), Math.cos(fallYaw - a.yaw));
        _e.set(-Math.PI / 2 * sb, a.yaw + dYaw * sb, 0, 'YXZ');
        _p.set(a.x, a.gy + 0.24 * sb, a.z);
        poseMod.sit = 0;
        poseMod.headYaw = 0;
        poseMod.rain = 0;
        poseMod.limp = 1 - sb;
        poseMod.ragdoll = sb;
        poseMod.ragdollSeed = a.res.id;
        poseMod.ragdollTime = a.fallTime;
        poseMod.idleTime = 0;
        poseParts(0, 0, local, poseMod);
      } else {
        _e.set(0, a.yaw, 0, 'YXZ');
        _p.set(a.x, a.gy + (a.sit > 0.5 ? 0.04 : 0), a.z);
        const amp = Math.min(1, (a.speed / 5.2) * 1.6);
        poseMod.sit = a.sit;
        poseMod.headYaw = a.headYaw || 0;
        poseMod.rain = a.rainPose || 0;
        poseMod.limp = a.state === 'injured' ? 1 : 0;
        poseMod.ragdoll = 0;
        poseMod.ragdollSeed = 0;
        poseMod.ragdollTime = 0;
        poseMod.idleTime = simTime + (a.res.id % 17) * 0.73;
        poseParts(a.speed > 0.05 ? a.phase : 0, amp, local, poseMod);
      }

      _q.setFromEuler(_e);
      _root.compose(_p, _q, _s.setScalar(visScale));

      // Variant-bucketed torso (0), head (1), armUpperL (4), armUpperR (6)
      const vId = a.look.variant != null ? a.look.variant : 0;
      const vn = variantCounts[vId]++;
      for (let vp = 0; vp < VARIANT_PARTS.length; vp++) {
        const pIdx = VARIANT_PARTS[vp];
        _m.multiplyMatrices(_root, local[pIdx]);
        variantMeshes[vp][vId].setMatrixAt(vn, _m);
        variantMeshes[vp][vId].setColorAt(vn, _c.setHex(a.look[PARTS[pIdx].tint]));
      }

      // Shared InstancedMeshes for remaining limbs, hair, hat, shoes
      for (let i = 0; i < SHADOW_PART_INDEX; i++) {
        if (!meshes[i]) continue;
        _m.multiplyMatrices(_root, local[i]);
        meshes[i].setMatrixAt(n, _m);
        meshes[i].setColorAt(n, _c.setHex(a.look[PARTS[i].tint]));
      }

      // NPC-01 CRITICAL: Shadow completely decoupled from pitched _root!
      // Always strictly horizontal on the ground at (a.x, a.gy + 0.04, a.z) under the torso.
      const airH = Math.max(0, a.y - a.gy);
      const airShrink = 1 / (1 + airH * 0.38);
      if (fallen || sb > 0) {
        const ragBlend = fallen ? Math.min(1, a.fallTime * 4.5) : sb;
        // Torso lies forward along downYaw when pitched -PI/2; offset shadow slightly under torso center
        const shOff = 0.65 * ragBlend * visScale;
        const shX = a.x + Math.sin(a.downYaw) * shOff;
        const shZ = a.z + Math.cos(a.downYaw) * shOff;
        _e.set(0, a.downYaw, 0, 'YXZ');
        _q.setFromEuler(_e);
        _p.set(shX, a.gy + 0.04, shZ);
        _s.set(visScale * (1.0 + 0.25 * ragBlend) * airShrink, 1, visScale * (1.0 + 1.15 * ragBlend) * airShrink);
        _m.compose(_p, _q, _s);
      } else {
        _e.set(0, a.yaw, 0, 'YXZ');
        _q.setFromEuler(_e);
        _p.set(a.x, a.gy + 0.04, a.z);
        _s.set(visScale, 1, visScale);
        _m.compose(_p, _q, _s);
      }
      meshes[SHADOW_PART_INDEX].setMatrixAt(n, _m);
      meshes[SHADOW_PART_INDEX].setColorAt(n, _c.setHex(a.look.shadow));
    }

    for (let vp = 0; vp < VARIANT_PARTS.length; vp++) {
      for (let v = 0; v < VARIANT_COUNT; v++) {
        const vm = variantMeshes[vp][v];
        vm.count = variantCounts[v];
        vm.instanceMatrix.needsUpdate = true;
        if (vm.instanceColor) vm.instanceColor.needsUpdate = true;
      }
    }
    for (let i = 0; i < meshes.length; i++) {
      if (!meshes[i]) continue;
      meshes[i].count = count;
      meshes[i].instanceMatrix.needsUpdate = true;
      if (meshes[i].instanceColor) meshes[i].instanceColor.needsUpdate = true;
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
     * @param {{horn?: {x:number,z:number}|null, crash?: {x:number,z:number}|null, rain?: boolean}} [env]
     */
    update(px, pz, dt, minute, cars, walker, view, env) {
      simTime += dt;
      events.length = 0;
      evalTimer -= dt;
      if (evalTimer <= 0 || !filled) { evaluate(px, pz, minute, view ? view.x : 0, view ? view.z : 0); evalTimer = 0.5; }
      activeList.length = 0;
      for (const a of live.values()) activeList.push(a);
      for (let i = 0; i < activeList.length; i++) {
        const a = activeList[i];
        stepAgent(a, dt, minute, cars, walker, env);
        if (a.gone) { releaseSeat(a); live.delete(a.res.id); continue; }
      }
      separate(activeList);
      frame++;
      for (let i = 0; i < activeList.length; i++) {
        const a = activeList[i];
        if (a.gone || (a.mode === 'rest' && a.down <= 0 && a.state !== 'incapacitated' && a.gyT > 0)) continue;
        const near = Math.abs(a.x - px) < 45 && Math.abs(a.z - pz) < 45 && Math.hypot(a.x - px, a.z - pz) < 45;
        if (near || (a.res.id + frame) % 3 === 0 || a.down > 0 || a.state === 'incapacitated') {
          a.gy = ground.getGroundInfo(a.x, a.z).height;
          a.gyT = 1;
        }
      }
      render(px, pz);
      return events;
    },
    /** People standing, walking, or staggering in the road (excludes settled incapacitated bodies to prevent traffic deadlock). */
    inRoad() {
      const out = [];
      for (const a of live.values()) {
        if (a.state === 'incapacitated') continue;
        if (a.onRoad || a.down > 0) out.push({ x: a.x, z: a.z });
      }
      return out;
    },
    people: () => [...live.values()],
    drawnCount: () => drawn.length,
    reset() { live.clear(); occupiedSeats.clear(); filled = false; candAt = null; simTime = 0; },
    dispose() {
      live.clear();
      occupiedSeats.clear();
      if (variantMeshes) {
        for (let pIdx = 0; pIdx < variantMeshes.length; pIdx++) {
          for (const m of variantMeshes[pIdx]) { if (scene) scene.remove(m); m.dispose(); }
        }
      }
      if (meshes) {
        for (const m of meshes) { if (!m) continue; if (scene) scene.remove(m); m.dispose(); }
      }
      if (bodyMats) { for (const mt of bodyMats) mt.dispose(); }
      if (shadowMat) shadowMat.dispose();
      meshes = null; variantMeshes = null; bodyMats = null; shadowMat = null;
    },
  };
}

function distToSeg(px, pz, ax, az, bx, bz) {
  const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz || 1;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l2));
  return Math.hypot(ax + dx * t - px, az + dz * t - pz);
}

export { CLOCK_RATE };
