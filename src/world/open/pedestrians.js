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

const _m = new THREE.Matrix4(), _root = new THREE.Matrix4(), _q = new THREE.Quaternion(), _qSlope = new THREE.Quaternion(), _e = new THREE.Euler(0, 0, 0, 'YXZ');
const _p = new THREE.Vector3(), _s = new THREE.Vector3(), _c = new THREE.Color(), _up = new THREE.Vector3(0, 1, 0), _sn = new THREE.Vector3();
const _propLocal = new THREE.Matrix4(), _propP = new THREE.Vector3(), _propQ = new THREE.Quaternion(), _propE = new THREE.Euler(0, 0, 0, 'YXZ'), _propS = new THREE.Vector3(1, 1, 1);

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
  let extSignalTime = null;

  // reusable scratch containers for zero-allocation hot loop
  const activeList = [];
  const drawPool = [];
  const drawPairs = [];
  const drawn = [];
  const inRoadScratch = [];
  const inRoadPool = [];
  const sepGrid = new Map();
  const _steerOut = [0, 0];
  const _herePt = { x: 0, z: 0, i: 0 };
  const _aheadPt = { x: 0, z: 0, i: 0 };
  const _targetPt = { x: 0, z: 0, i: 0 };
  const _hitScratch = { hit: false, hitX: 0, hitZ: 0, dx: 0, dz: 0, lx: 0, lz: 0, co: 1, si: 0 };
  const poseMod = {
    sit: 0, headYaw: 0, rain: 0, limp: 0, stagger: 0,
    talk: 0, talkPhase: 0, phone: 0, umbrella: 0, coffee: 0, bag: 0,
    ragdoll: 0, ragdollSeed: 0, ragdollTime: 0, idleTime: 0, look: null,
  };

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
          return { x: place.x + Math.cos(y) * u + Math.sin(y) * 0.62, z: place.z + Math.sin(y) * u - Math.cos(y) * 0.62, yaw: Math.PI - y, sit: 1, key };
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
      headTargetYaw: 0, headHoldT: 0, headLookCooldown: 1.5 + (res.id % 5) * 0.6,
      phase: (res.id * 1.7) % 6.28,
      mode: 'walk', dist: 0, route: null,
      sit: 0, sitT: 0,
      hp: 100, state: 'normal', // 'normal' | 'stagger' | 'injured' | 'incapacitated'
      down: 0, staggerT: 0, hitCooldown: 0, incapTime: 0,
      fallTime: 0, downYaw: 0, spinVel: 0, standBlend: 0,
      tumblePitch: 0, tumbleRoll: 0, tumblePitchVel: 0, tumbleRollVel: 0,
      slopePitch: 0, slopeRoll: 0, torsoGy: 0,
      vx: 0, vy: 0, vz: 0, airborne: false,
      panic: 0, dodge: 0, wait: 0, rainPose: 0, umbrellaBlend: 0,
      gy: 0, gyT: 0, onRoad: false,
      seat: null, seatKey: null,
      fade: 1, fadeDir: 0,
      fleeX: 0, fleeZ: 0, fleeT: 0, fleeSlideX: 0, fleeSlideZ: 0, fleeSlideT: 0,
      chatPartner: null, chatT: 0, chatCooldown: 4 + (res.id % 9) * 1.4,
      phoneT: 0, phoneCooldown: 8 + (res.id % 11) * 1.8,
      pairPartner: null, pairT: 0,
    };
    if (k === 0 || walked === Infinity) return null;
    const r = route(res, s, k);
    const d = walked * res.speed;
    if (r && r.pts && r.pts.length >= 2 && r.len > 0.01 && d < r.len) {
      const p = routeAt(r, d, _herePt);
      a.route = r; a.dist = d; a.x = p.x; a.z = p.z;
      const q = r.pts[Math.min(p.i, r.pts.length - 1)] || p;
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
      if (
        (a.state === 'incapacitated' && (dist > INCAP_RECYCLE || (a.incapTime > 35 && dist > 25))) ||
        dist > LIVE + 25
      ) {
        if (a.chatPartner && a.chatPartner.chatPartner === a) { a.chatPartner.chatPartner = null; a.chatPartner.chatT = 0; }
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
    if (!prevPt || !nextPt) return false;
    const mx = (prevPt.x + nextPt.x) * 0.5, mz = (prevPt.z + nextPt.z) * 0.5;
    const nodeId = nearSignalNode(mx, mz);
    if (nodeId < 0) return false;
    const cdx = nextPt.x - prevPt.x, cdz = nextPt.z - prevPt.z;
    const sigTime = extSignalTime != null ? extSignalTime : simTime;
    const carPhase = signalPhase(nodeId, sigTime, -cdz, cdx);
    return carPhase !== 'red';
  }

  function breakSocial(a) {
    if (a.chatPartner) {
      if (a.chatPartner.chatPartner === a) {
        a.chatPartner.chatPartner = null;
        a.chatPartner.chatT = 0;
        a.chatPartner.chatCooldown = Math.max(a.chatPartner.chatCooldown, 5);
      }
      a.chatPartner = null;
      a.chatT = 0;
    }
    a.phoneT = 0;
    a.pairPartner = null;
    a.pairT = 0;
  }

  /** Swept segment (prev -> curr vehicle pos) vs pedestrian capsule OBB check (zero-alloc). */
  function sweptCarHit(a, c, dt, out) {
    const segX = c.vx * dt, segZ = c.vz * dt;
    const segLen2 = segX * segX + segZ * segZ;
    let hitX = c.x, hitZ = c.z;
    if (segLen2 > 0.04) {
      const p0x = c.x - segX, p0z = c.z - segZ;
      const tSeg = Math.max(0, Math.min(1, ((a.x - p0x) * segX + (a.z - p0z) * segZ) / segLen2));
      hitX = p0x + segX * tSeg;
      hitZ = p0z + segZ * tSeg;
    }
    const dx = a.x - hitX, dz = a.z - hitZ;
    const co = Math.cos(c.yaw), si = Math.sin(c.yaw);
    const lx = dx * co - dz * si, lz = dx * si + dz * co;
    out.hit = Math.abs(lx) < c.hw + R && Math.abs(lz) < c.hl + R;
    out.hitX = hitX; out.hitZ = hitZ;
    out.dx = dx; out.dz = dz;
    out.lx = lx; out.lz = lz;
    out.co = co; out.si = si;
    return out.hit;
  }

  /** Sample terrain slope under a fallen body so ragdoll aligns cleanly to hills without floating or sinking. */
  function updateFallenSlope(a) {
    const sy = Math.sin(a.downYaw), cy = Math.cos(a.downYaw);
    const h0 = ground.getGroundInfo(a.x, a.z).height;
    const hFwd = ground.getGroundInfo(a.x + sy * 0.85, a.z + cy * 0.85).height;
    const hSide = ground.getGroundInfo(a.x + cy * 0.4, a.z - sy * 0.4).height;
    a.gy = h0;
    a.torsoGy = (h0 + hFwd) * 0.5;
    a.slopePitch = Math.atan2(hFwd - h0, 0.85);
    a.slopeRoll = Math.atan2(hSide - h0, 0.4);
  }

  /** Apply 3-tier speed-proportional vehicle impact (light brush, medium knockdown, severe launch). */
  function applyCarImpact(a, c, dx, dz, v) {
    const dl = Math.hypot(dx, dz) || 1;
    const sideSign = a.res.id % 2 ? 1 : -1;
    breakSocial(a);
    releaseSeat(a);
    a.restLeft = true;
    a.fade = 1; a.fadeDir = 0;
    a.hitCooldown = 0.22;
    a.downYaw = Math.atan2(c.vx, c.vz);

    if (v > 10.5) {
      // Tier 3 — Severe high-speed impact: strong parabolic launch, 3D tumble, long incapacitation
      a.hp = 0;
      a.state = 'incapacitated';
      a.down = Infinity;
      a.staggerT = 0;
      a.fallTime = 0;
      a.incapTime = 0;
      a.vy = Math.min(9.5, 2.5 + v * 0.28);
      a.vx = c.vx * 0.82 + (dx / dl) * (2.0 + Math.min(4.5, v * 0.16));
      a.vz = c.vz * 0.82 + (dz / dl) * (2.0 + Math.min(4.5, v * 0.16));
      a.y = Math.max(a.y, a.gy + 0.14);
      a.airborne = true;
      a.spinVel = sideSign * Math.min(7.5, 2.0 + v * 0.20);
      a.tumblePitchVel = -Math.min(11, 4.5 + v * 0.26);
      a.tumbleRollVel = sideSign * Math.min(8, 2.2 + v * 0.18);
      a.panic = 0;
    } else if (v > 4.5 || a.down > 0) {
      // Tier 2 — Medium impact (or running over an already-staggered NPC): real HP loss + knockdown/ragdoll
      const dmg = Math.round(35 + Math.max(0, v - 4.5) * 5.5);
      a.hp = Math.max(0, a.hp - dmg);
      a.staggerT = 0;
      a.fallTime = a.down > 0 ? Math.min(a.fallTime, 0.1) : 0;
      if (a.hp <= 0 || (a.down > 0 && v > 8.0)) {
        a.hp = 0;
        a.state = 'incapacitated';
        a.down = Infinity;
        a.incapTime = 0;
        a.vy = Math.min(8.0, 2.0 + v * 0.26);
        a.vx = c.vx * 0.76 + (dx / dl) * 2.0;
        a.vz = c.vz * 0.76 + (dz / dl) * 2.0;
        a.y = Math.max(a.y, a.gy + 0.12);
        a.airborne = true;
        a.spinVel = sideSign * Math.min(5.5, 1.8 + v * 0.18);
        a.tumblePitchVel = -Math.min(8.5, 3.8 + v * 0.22);
        a.tumbleRollVel = sideSign * Math.min(6.0, 1.8 + v * 0.15);
        a.panic = 0;
      } else {
        a.state = 'stagger';
        a.down = 3.0 + (v - 4.5) * 0.25;
        a.vy = Math.min(4.2, 1.0 + v * 0.22);
        a.vx = c.vx * 0.62 + (dx / dl) * 1.6;
        a.vz = c.vz * 0.62 + (dz / dl) * 1.6;
        a.y = Math.max(a.y, a.gy + 0.08);
        a.airborne = true;
        a.spinVel = sideSign * (1.2 + v * 0.12);
        a.tumblePitchVel = -(3.4 + v * 0.18);
        a.tumbleRollVel = sideSign * (1.4 + v * 0.10);
        a.panic = 0;
      }
    } else {
      // Tier 1 — Light brush (1.8 < v <= 4.5 m/s): upright stumble/recoil, modest HP loss, then flees
      const dmg = Math.round(10 + (v - 1.8) * 3.5);
      a.hp = Math.max(0, a.hp - dmg);
      if (a.hp <= 0) {
        a.state = 'incapacitated';
        a.down = Infinity;
        a.incapTime = 0;
        a.fallTime = 0;
        a.vy = 1.6;
        a.vx = c.vx * 0.65 + (dx / dl) * 1.5;
        a.vz = c.vz * 0.65 + (dz / dl) * 1.5;
        a.airborne = true;
        a.tumblePitchVel = -3.8;
        a.tumbleRollVel = sideSign * 1.5;
        a.panic = 0;
      } else {
        a.state = 'stagger';
        a.staggerT = 0.85;
        a.vx = c.vx * 0.45 + (dx / dl) * 2.6;
        a.vz = c.vz * 0.45 + (dz / dl) * 2.6;
        a.panic = Math.max(a.panic, 4.0);
        a.fleeX = c.x;
        a.fleeZ = c.z;
        a.fleeT = Math.max(a.fleeT, 2.4);
      }
    }
    const tier = a.state === 'incapacitated' ? 'heavy' : (a.down > 0 ? 'medium' : 'light');
    events.push({ type: 'hit', speed: v, x: a.x, z: a.z, player: !!c.player, heavy: tier === 'heavy', tier });
  }

  const events = [];

  /** Cars, horn, crashes, and on-foot player reactions + swept 3-tier impact physics. */
  function react(a, cars, walker, env, dt) {
    if (a.state === 'incapacitated') return;
    let wantHead = a.headHoldT > 0 ? a.headTargetYaw : 0;
    let urgentHead = false;
    if (env && env.horn) {
      const hdx = env.horn.x - a.x, hdz = env.horn.z - a.z, hd = Math.hypot(hdx, hdz);
      if (hd < 22) {
        const ang = Math.atan2(-hdx, -hdz) - a.yaw;
        wantHead = Math.max(-0.9, Math.min(0.9, Math.atan2(Math.sin(ang), Math.cos(ang))));
        urgentHead = true;
        if (a.onRoad || hd < 10) {
          breakSocial(a);
          a.panic = Math.max(a.panic, 3.5);
          if (a.mode === 'rest') { releaseSeat(a); a.restLeft = true; }
          if ((a.onRoad || hd < 7.5) && a.dodge <= 0 && a.down <= 0 && hd > 0.1) {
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
        breakSocial(a);
        a.panic = Math.max(a.panic, 4.5);
        a.fleeX = env.crash.x;
        a.fleeZ = env.crash.z;
        a.fleeT = Math.max(a.fleeT, 3.0);
        const ang = Math.atan2(-cdx, -cdz) - a.yaw;
        wantHead = Math.max(-0.9, Math.min(0.9, Math.atan2(Math.sin(ang), Math.cos(ang))));
        urgentHead = true;
        if (a.mode === 'rest') { releaseSeat(a); a.restLeft = true; }
      }
    }
    if (walker && a.down <= 0) {
      const wdx = walker.x - a.x, wdz = walker.z - a.z, wd = Math.hypot(wdx, wdz);
      if (wd < 3.6 && wd > 0.05) {
        const ang = Math.atan2(-wdx, -wdz) - a.yaw;
        const rel = Math.atan2(Math.sin(ang), Math.cos(ang));
        if (Math.abs(rel) < 1.25 && !urgentHead) wantHead = Math.max(-0.85, Math.min(0.85, rel * 0.85));
        if (wd < 1.45 && a.mode === 'walk' && !a.chatPartner) {
          const inv = 1 / wd;
          a.x -= wdx * inv * 0.04;
          a.z -= wdz * inv * 0.04;
        }
      }
    }
    const stepDt = dt > 0 ? dt : 1 / 60;
    for (let i = 0; i < cars.length; i++) {
      const c = cars[i];
      const maxReach = 16 + Math.hypot(c.vx, c.vz) * stepDt;
      const dxRaw = a.x - c.x, dzRaw = a.z - c.z;
      if (Math.abs(dxRaw) > maxReach || Math.abs(dzRaw) > maxReach) continue;
      const v = Math.hypot(c.vx, c.vz);
      if (sweptCarHit(a, c, stepDt, _hitScratch)) {
        if (v > 1.8 && a.hitCooldown <= 0) {
          applyCarImpact(a, c, _hitScratch.dx, _hitScratch.dz, v);
          if (a.state === 'incapacitated' || a.down > 0) return;
        } else {
          const ex = c.hw + R - Math.abs(_hitScratch.lx), ez = c.hl + R - Math.abs(_hitScratch.lz);
          if (ex < ez) { const s = Math.sign(_hitScratch.lx) || 1; a.x += _hitScratch.co * s * ex; a.z -= _hitScratch.si * s * ex; }
          else { const s = Math.sign(_hitScratch.lz) || 1; a.x += _hitScratch.si * s * ez; a.z += _hitScratch.co * s * ez; }
          settle(a);
        }
        continue;
      }
      if (v > 3 && Math.abs(dxRaw) < 10 && Math.abs(dzRaw) < 10 && !urgentHead) {
        const ang = Math.atan2(dxRaw, dzRaw) - a.yaw;
        wantHead = Math.max(-0.7, Math.min(0.7, Math.atan2(Math.sin(ang), Math.cos(ang))));
      }
      if (v > 2.5 && a.down <= 0) {
        const dist = Math.hypot(dxRaw, dzRaw);
        if (dist < 12 && dist > 0.1) {
          const approach = (dxRaw * c.vx + dzRaw * c.vz) / (dist * v);
          if (approach > 0.35 || (!a.onRoad && dist < 6.5)) {
            const tProj = Math.max(0, (dxRaw * c.vx + dzRaw * c.vz) / (v * v));
            const missProj = Math.hypot(dxRaw - c.vx * tProj, dzRaw - c.vz * tProj);
            if (missProj < c.hw + 2.8 || (!a.onRoad && dist < 5.5)) {
              breakSocial(a);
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
      const t = (dxRaw * c.vx + dzRaw * c.vz) / (v * v);
      if (t < 0 || t > 1.4) continue;
      const cx = dxRaw - c.vx * t, cz = dzRaw - c.vz * t, miss = Math.hypot(cx, cz);
      if (miss > c.hw + 1.4) continue;
      const sx = -c.vz / v, sz = c.vx / v, side = cx * sx + cz * sz >= 0 ? 1 : -1;
      breakSocial(a);
      a.vx = sx * side * 5; a.vz = sz * side * 5; a.dodge = 0.45; a.panic = 5;
      if (a.mode === 'rest') { releaseSeat(a); a.restLeft = true; }
    }
    const headAlpha = Math.min(1, stepDt * (urgentHead ? 10 : 5.5));
    a.headYaw += (wantHead - a.headYaw) * headAlpha;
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
    a.fleeSlideT = Math.max(0, a.fleeSlideT - dt);
    a.hitCooldown = Math.max(0, a.hitCooldown - dt);
    a.headHoldT = Math.max(0, a.headHoldT - dt);
    a.headLookCooldown = Math.max(0, a.headLookCooldown - dt);
    a.chatCooldown = Math.max(0, a.chatCooldown - dt);
    a.phoneCooldown = Math.max(0, a.phoneCooldown - dt);
    a.pairT = Math.max(0, a.pairT - dt);
    if (a.pairT <= 0) a.pairPartner = null;
    if (a.standBlend > 0) a.standBlend = Math.max(0, a.standBlend - dt / 0.45);
    const rain = !!(env && env.rain);
    const aliveUpright = a.down <= 0 && a.state !== 'incapacitated';
    a.rainPose += ((rain && a.mode === 'walk' && aliveUpright ? 1 : 0) - a.rainPose) * Math.min(1, dt * 6);
    const wantUmbrella = rain && a.res.hasUmbrella && aliveUpright && a.panic <= 0 && a.sit < 0.4;
    a.umbrellaBlend += ((wantUmbrella ? 1 : 0) - a.umbrellaBlend) * Math.min(1, dt * 5);

    // Smooth doorway fade-in / fade-out (0.35 s)
    if (a.fadeDir > 0) {
      a.fade = Math.min(1, a.fade + dt / DOOR_FADE_SEC);
      if (a.fade >= 1) a.fadeDir = 0;
    } else if (a.fadeDir < 0) {
      a.fade = Math.max(0, a.fade - dt / DOOR_FADE_SEC);
      a.speed = Math.max(0, a.speed - dt * 6);
      if (a.fade <= 0) { breakSocial(a); releaseSeat(a); a.gone = true; }
      return;
    }

    // Knocked down / ballistic launch / incapacitated physics with 3D tumble + slope alignment
    if (a.state === 'incapacitated' || a.down > 0) {
      a.fallTime += dt;
      if (a.state === 'incapacitated') a.incapTime += dt;
      const ox = a.x, oz = a.z;
      a.x += a.vx * dt;
      a.z += a.vz * dt;
      a.vy -= GRAVITY * dt;
      a.y += a.vy * dt;
      updateFallenSlope(a);
      if (a.y <= a.gy) {
        a.y = a.gy;
        if (a.vy < -1.1) {
          a.vy = -a.vy * BOUNCE_RESTITUTION;
          a.tumblePitchVel *= 0.45;
          a.tumbleRollVel *= 0.45;
        } else {
          a.vy = 0;
          a.airborne = false;
        }
        const f = Math.exp(-dt * 4.5);
        a.vx *= f; a.vz *= f;
        a.spinVel *= Math.exp(-dt * 6);
        // Settle 3D tumble smoothly onto resting supine/prone angle (-PI/2)
        const targetPitch = -Math.PI / 2;
        a.tumblePitch += (targetPitch - a.tumblePitch) * Math.min(1, dt * 9);
        a.tumbleRoll += (0 - a.tumbleRoll) * Math.min(1, dt * 8);
        a.tumblePitchVel *= Math.exp(-dt * 8);
        a.tumbleRollVel *= Math.exp(-dt * 8);
      } else {
        const f = Math.exp(-dt * 0.45);
        a.vx *= f; a.vz *= f;
        a.downYaw += a.spinVel * dt;
        a.tumblePitch += a.tumblePitchVel * dt;
        a.tumbleRoll += a.tumbleRollVel * dt;
        a.spinVel *= Math.exp(-dt * 1.8);
        a.tumblePitchVel *= Math.exp(-dt * 1.4);
        a.tumbleRollVel *= Math.exp(-dt * 1.6);
      }
      // Secondary vehicle impacts: deal real HP damage/incapacitation to staggered NPCs + physically push ragdolls
      if (cars && cars.length) {
        for (let i = 0; i < cars.length; i++) {
          const c = cars[i];
          const maxReach = 7 + Math.hypot(c.vx, c.vz) * dt;
          if (Math.abs(a.x - c.x) > maxReach || Math.abs(a.z - c.z) > maxReach) continue;
          if (sweptCarHit(a, c, dt, _hitScratch)) {
            const ex = c.hw + R - Math.abs(_hitScratch.lx), ez = c.hl + R - Math.abs(_hitScratch.lz);
            if (ex < ez) { const s = Math.sign(_hitScratch.lx) || 1; a.x += _hitScratch.co * s * ex; a.z -= _hitScratch.si * s * ex; }
            else { const s = Math.sign(_hitScratch.lz) || 1; a.x += _hitScratch.si * s * ez; a.z += _hitScratch.co * s * ez; }
            const v = Math.hypot(c.vx, c.vz);
            if (a.state !== 'incapacitated' && v > 2.2 && a.hitCooldown <= 0) {
              applyCarImpact(a, c, _hitScratch.dx, _hitScratch.dz, v);
            } else if (v > 0.6) {
              const dl = Math.hypot(_hitScratch.dx, _hitScratch.dz) || 1;
              a.vx = c.vx * 0.68 + (_hitScratch.dx / dl) * Math.min(3.5, 0.8 + v * 0.15);
              a.vz = c.vz * 0.68 + (_hitScratch.dz / dl) * Math.min(3.5, 0.8 + v * 0.15);
              if (v > 3.0 && a.y <= a.gy + 0.1) {
                a.vy = Math.max(a.vy, Math.min(4.5, 0.7 + v * 0.18));
                a.airborne = true;
              }
              const sgn = a.res.id % 2 ? 1 : -1;
              a.spinVel += sgn * Math.min(3.0, v * 0.14);
              a.tumbleRollVel += sgn * Math.min(3.5, v * 0.16);
            }
          }
        }
      }
      if (settle(a)) {
        const bx = a.x - ox, bz = a.z - oz;
        if (Math.hypot(bx, bz) > 1e-4) { a.vx *= -0.25; a.vz *= -0.25; }
      }
      if (a.state === 'incapacitated') return;
      a.down -= dt;
      if (a.down <= 0 && a.y <= a.gy + 0.05) {
        a.state = 'injured';
        a.down = 0;
        a.standBlend = 1;
        a.y = a.gy;
        a.vy = 0;
        a.vx = a.vz = 0;
        a.tumblePitch = 0;
        a.tumbleRoll = 0;
        a.panic = 5.5;
      }
      return;
    }

    a.y = a.gy;

    // Tier 1 light brush: brief upright stumble/recoil before fleeing
    if (a.staggerT > 0) {
      a.staggerT = Math.max(0, a.staggerT - dt);
      const damp = Math.exp(-dt * 4.5);
      a.vx *= damp; a.vz *= damp;
      a.x += a.vx * dt; a.z += a.vz * dt;
      a.speed = Math.hypot(a.vx, a.vz);
      a.phase += dt * a.speed * 3.5;
      settle(a);
      a.onRoad = ground.getGroundInfo(a.x, a.z).surface === 'asphalt';
      if (a.staggerT <= 0 && a.state === 'stagger') a.state = a.hp < 75 ? 'injured' : 'normal';
      react(a, cars, walker, env, dt);
      return;
    }

    if (a.dodge > 0) {
      a.x += a.vx * dt; a.z += a.vz * dt;
      a.speed = 5; a.phase += dt * 11;
      settle(a);
      a.onRoad = ground.getGroundInfo(a.x, a.z).surface === 'asphalt';
      react(a, cars, walker, env, dt);
      return;
    }

    const acts = a.s.acts, act = acts[a.k], m = minute - a.s.day * DAY;
    if (a.mode === 'rest') {
      // Continuously converge onto the exact bench/chair seat (0.00 m horizontal gap) and face outward
      if (a.seat) {
        const sdx = a.seat.x - a.x, sdz = a.seat.z - a.z;
        const distToSeat = Math.hypot(sdx, sdz);
        if (distToSeat > 0.015) {
          const step = Math.min(distToSeat, Math.max(1.8 * dt, distToSeat * Math.min(1, dt * 7)));
          a.x += (sdx / distToSeat) * step;
          a.z += (sdz / distToSeat) * step;
          if (distToSeat > 0.18) {
            a.speed = Math.min(1.3, distToSeat * 3);
            a.phase += dt * a.speed * 4.4;
            const approachYaw = Math.atan2(-sdx, -sdz);
            let dy = approachYaw - a.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
            a.yaw += dy * Math.min(1, dt * 9);
            a.sit = Math.max(0, a.sit - dt * 4);
          } else {
            a.speed = 0;
            let dy = a.seat.yaw - a.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
            a.yaw += dy * Math.min(1, dt * 10);
            a.sit += (a.seat.sit - a.sit) * Math.min(1, dt * 6);
          }
          a.gy = ground.getGroundInfo(a.x, a.z).height;
          a.gyT = 1;
        } else {
          a.x = a.seat.x;
          a.z = a.seat.z;
          let dy = a.seat.yaw - a.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
          a.yaw = Math.abs(dy) < 0.02 ? a.seat.yaw : a.yaw + dy * Math.min(1, dt * 10);
          a.sit += (a.seat.sit - a.sit) * Math.min(1, dt * 6);
          a.speed = 0;
        }
      } else {
        a.sit = Math.max(0, a.sit - dt * 4);
        a.speed = 0;
      }
      // Occasionally check phone while resting
      if (a.phoneT > 0) a.phoneT = Math.max(0, a.phoneT - dt);
      else if (!rain && a.phoneCooldown <= 0 && a.panic <= 0) {
        a.phoneT = 4.5 + (a.res.id % 5) * 0.9;
        a.phoneCooldown = 18 + (a.res.id % 7) * 3;
      }
      if (m >= act.until || a.restLeft || (rain && act.stay === 'sit')) {
        releaseSeat(a);
        a.phoneT = 0;
        if (a.k + 1 >= acts.length) { a.gone = true; return; }
        a.k++;
        a.route = route(a.res, a.s, a.k);
        a.dist = 0; a.mode = 'walk'; a.restLeft = false;
        if (!a.route || !a.route.pts || a.route.pts.length === 0) { a.gone = true; return; }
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
          a.headTargetYaw = Math.max(-0.85, Math.min(0.85, Math.atan2(Math.sin(ang), Math.cos(ang))));
          a.headHoldT = 1.2;
        }
      }
      react(a, cars, walker, env, dt);
      return;
    }

    // Sidewalk conversation pause (facing partner with subtle gestures & head nods)
    if (a.chatT > 0 && a.chatPartner) {
      const p = a.chatPartner;
      a.chatT -= dt;
      if (a.chatT <= 0 || rain || a.panic > 0 || p.gone || p.down > 0 || p.state === 'incapacitated' || p.panic > 0) {
        breakSocial(a);
        a.chatCooldown = 14 + (a.res.id % 7) * 2.5;
      } else {
        a.speed = Math.max(0, a.speed - dt * 6);
        const cdx = p.x - a.x, cdz = p.z - a.z;
        const faceYaw = Math.atan2(-cdx, -cdz);
        let dy = faceYaw - a.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
        a.yaw += dy * Math.min(1, dt * 7);
        a.onRoad = false;
        react(a, cars, walker, env, dt);
        return;
      }
    }

    // Occasional phone glance while strolling calmly on the sidewalk
    if (a.phoneT > 0) {
      a.phoneT = Math.max(0, a.phoneT - dt);
      if (rain || a.panic > 0 || a.onRoad) a.phoneT = 0;
    } else if (!rain && a.panic <= 0 && !a.onRoad && a.phoneCooldown <= 0 && a.res.carryProp !== 'coffee') {
      a.phoneT = 3.5 + (a.res.id % 4) * 0.8;
      a.phoneCooldown = 20 + (a.res.id % 9) * 2.8;
    }

    a.sit = Math.max(0, a.sit - dt * 3);
    const r = a.route;
    if (!r || !r.pts || r.pts.length === 0) {
      if (a.k + 1 < acts.length) {
        a.k++;
        a.route = route(a.res, a.s, a.k);
        a.dist = 0;
      }
      if (!a.route || !a.route.pts || a.route.pts.length === 0) { a.gone = true; return; }
    }
    const activeR = a.route;
    if (activeR.pts.length < 2 || activeR.len <= 0.01) {
      if (act.stay === 'inside') { a.fadeDir = -1; return; }
      a.mode = 'rest';
      a.seat = claimSeat(a.res, act.place);
      a.seatKey = a.seat.key;
      return;
    }

    const here = routeAt(activeR, a.dist, _herePt);
    const segCross = !!(activeR.pts[here.i] && activeR.pts[here.i].cross);
    // at the curb before a crossing: obey traffic signals and wait for oncoming cars (never step into traffic)
    if (!a.onRoad && a.panic <= 0 && a.fleeT <= 0) {
      const ahead = routeAt(activeR, Math.min(activeR.len, a.dist + 1.2), _aheadPt);
      const nextCross = !!(activeR.pts[ahead.i] && activeR.pts[ahead.i].cross);
      if (nextCross && !segCross && ahead.i >= 1 && activeR.pts[ahead.i - 1]) {
        const mid = activeR.pts[ahead.i], prev = activeR.pts[ahead.i - 1];
        const redSignal = signalForbidsCrossing(prev, mid);
        const busy = roadBusy((mid.x + prev.x) * 0.5, (mid.z + prev.z) * 0.5, cars);
        if (redSignal || busy) {
          a.wait += dt;
          a.speed = Math.max(0, a.speed - dt * 5);
          a.mode = 'walk';
          a.headTargetYaw = Math.sin(a.wait * 1.4 + a.res.id) * 0.45;
          a.headHoldT = 0.25;
          settle(a);
          react(a, cars, walker, env, dt);
          return;
        }
      }
    }
    if (!segCross) a.wait = 0;
    if (a.fleeT > 0) {
      a.onRoad = ground.getGroundInfo(a.x, a.z).surface === 'asphalt';
    } else {
      a.onRoad = segCross;
    }

    const injuredScale = a.state === 'injured' ? 0.62 : 1;
    const phoneScale = a.phoneT > 0 ? 0.78 : 1;
    let baseSpeed = (a.panic > 0 ? RUN : a.res.speed * (rain ? 1.25 : 1) * phoneScale) * injuredScale;
    // Walking pair: gently match pace with side-by-side companion
    if (a.pairPartner && !a.pairPartner.gone && a.panic <= 0) {
      baseSpeed = baseSpeed * 0.5 + Math.max(0.9, a.pairPartner.speed) * 0.5;
    }
    const want = baseSpeed * (a.onRoad ? 1.35 : 1);
    a.speed += Math.max(-6 * dt, Math.min(3 * dt, want - a.speed));
    let tx = 0, tz = 0, tl = 0;
    if (a.fleeT > 0) {
      // Actively flee away from crash/car, blending with wall-slide tangent if blocked by a facade
      tx = a.x - a.fleeX; tz = a.z - a.fleeZ;
      tl = Math.hypot(tx, tz);
      if (tl > 0.01) { tx /= tl; tz /= tl; }
      else { tx = -Math.sin(a.yaw); tz = -Math.cos(a.yaw); tl = 1; }
      if (a.fleeSlideT > 0) {
        const w = Math.min(1, a.fleeSlideT * 2.5);
        tx = tx * (1 - w * 0.85) + a.fleeSlideX * (w * 0.85);
        tz = tz * (1 - w * 0.85) + a.fleeSlideZ * (w * 0.85);
        const sl = Math.hypot(tx, tz) || 1;
        tx /= sl; tz /= sl;
      }
    } else {
      const target = routeAt(activeR, Math.min(activeR.len, a.dist + 1.6), _targetPt);
      tx = target.x - a.x; tz = target.z - a.z;
      tl = Math.hypot(tx, tz);
      if (tl > 0.01) { tx /= tl; tz /= tl; }
    }
    if (!a.onRoad) { const st = lookaheadSteer(a, tx, tz); tx = st[0]; tz = st[1]; }
    const preX = a.x + tx * a.speed * dt, preZ = a.z + tz * a.speed * dt;
    a.x = preX; a.z = preZ;
    if (a.fleeT <= 0) a.dist = Math.min(activeR.len, a.dist + a.speed * dt * (tl > 3 ? 0.6 : 1));
    if (tl > 0.01) {
      const yaw = Math.atan2(-tx, -tz);
      let d = yaw - a.yaw; d = Math.atan2(Math.sin(d), Math.cos(d));
      a.yaw += d * Math.min(1, dt * 8);
    }
    a.phase += dt * a.speed * (a.state === 'injured' ? 3.4 : 4.4);
    const hitWall = settle(a);
    if (hitWall && a.fleeT > 0) {
      // Wall-slide: project flee vector onto wall tangent instead of vibrating into facade
      const wx = a.x - preX, wz = a.z - preZ;
      const wl = Math.hypot(wx, wz);
      if (wl > 1e-4) {
        const nx = wx / wl, nz = wz / wl;
        let t1x = -nz, t1z = nx;
        const dot1 = tx * t1x + tz * t1z;
        const sign = Math.abs(dot1) > 0.15 ? (dot1 >= 0 ? 1 : -1) : (a.res.id % 2 ? 1 : -1);
        a.fleeSlideX = t1x * sign;
        a.fleeSlideZ = t1z * sign;
        a.fleeSlideT = 0.75;
        // Apply tangential glide this frame so progress doesn't stall
        const glide = a.speed * dt * 0.65;
        a.x += a.fleeSlideX * glide;
        a.z += a.fleeSlideZ * glide;
        settle(a);
      }
      a.onRoad = ground.getGroundInfo(a.x, a.z).surface === 'asphalt';
    }
    if (walker) {
      const dx = a.x - walker.x, dz = a.z - walker.z, d = Math.hypot(dx, dz);
      if (d < R + 0.35 && d > 1e-4) {
        const pen = R + 0.35 - d;
        a.x += (dx / d) * pen; a.z += (dz / d) * pen;
        const ang = Math.atan2(dx, dz) - a.yaw;
        a.headTargetYaw = Math.max(-0.85, Math.min(0.85, Math.atan2(Math.sin(ang), Math.cos(ang))));
        a.headHoldT = 1.0;
      }
    }
    react(a, cars, walker, env, dt);
    if (a.fleeT <= 0 && activeR.len - a.dist < 0.35) {
      if (act.stay === 'inside') { breakSocial(a); a.fadeDir = -1; return; }
      breakSocial(a);
      a.mode = 'rest';
      a.seat = claimSeat(a.res, act.place);
      a.seatKey = a.seat.key;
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
          } else if (d2 < 6.25 && a.panic <= 0 && b.panic <= 0 && !a.onRoad && !b.onRoad) {
            // Social glance with cooldown (eliminates robotic sawtooth head-snap loop)
            if (a.headLookCooldown <= 0 && a.headHoldT <= 0) {
              const ang = Math.atan2(dx, dz) - a.yaw;
              const rel = Math.atan2(Math.sin(ang), Math.cos(ang));
              if (Math.abs(rel) < 0.95) {
                a.headTargetYaw = rel * 0.42;
                a.headHoldT = 1.3 + ((a.res.id + b.res.id) % 4) * 0.25;
                a.headLookCooldown = 4.5 + ((a.res.id * 3 + b.res.id) % 5) * 0.7;
              }
            }
            // Sidewalk conversation or walking pair between compatible calm pedestrians
            if (b.mode === 'walk' && !a.chatPartner && !b.chatPartner && a.rainPose < 0.2 && b.rainPose < 0.2) {
              const dirDot = Math.cos(a.yaw - b.yaw);
              if (dirDot > 0.75 && d2 > 0.7 && d2 < 4.5 && !a.pairPartner && !b.pairPartner) {
                a.pairPartner = b; a.pairT = 4.0;
                b.pairPartner = a; b.pairT = 4.0;
              } else if (d2 > 0.9 && d2 < 3.4 && a.chatCooldown <= 0 && b.chatCooldown <= 0 && ((a.res.id ^ b.res.id) & 7) === 0) {
                const dur = 4.5 + ((a.res.id + b.res.id) % 5) * 0.9;
                a.chatPartner = b; a.chatT = dur; a.phoneT = 0;
                b.chatPartner = a; b.chatT = dur; b.phoneT = 0;
              }
            }
          }
        }
      }
    }
  }

  // ---- drawing (4 texture variants for torso, head & upper sleeves; shared InstancedMesh for other parts) ----
  const VARIANT_PARTS = [0, 1, 4, 6]; // torso, head, armUpperL, armUpperR
  const VARIANT_PART_SET = new Set(VARIANT_PARTS);
  const PROP_KEYS = ['propCoffee', 'propBag', 'propPhone', 'propUmbrella'];
  let meshes = null, variantMeshes = null, propMeshes = null, bodyMats = null, shadowMat = null;
  const variantCounts = [0, 0, 0, 0];
  const propCounts = [0, 0, 0, 0];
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
    propMeshes = PROP_KEYS.map((key) => {
      const m = new THREE.InstancedMesh(partGeometry(key), bodyMats[0], MAX_DRAWN);
      m.setColorAt(0, _c.setRGB(1, 1, 1));
      m.count = 0;
      m.frustumCulled = false;
      m.name = 'people-' + key;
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
    for (let k = 0; k < propCounts.length; k++) propCounts[k] = 0;

    for (let n = 0; n < count; n++) {
      const a = drawPairs[n].a;
      drawn[n] = a;
      const fallen = a.state === 'incapacitated' || a.down > 0;
      const visScale = a.look.scale * (a.fade < 1 ? a.fade * (2 - a.fade) : 1);
      poseMod.look = a.look;

      const sb = !fallen && a.standBlend > 0.001 ? a.standBlend * a.standBlend * (3 - 2 * a.standBlend) : 0;
      const hasUmbrella = !fallen && sb <= 0 && a.umbrellaBlend > 0.25;
      const hasPhone = !fallen && sb <= 0 && !hasUmbrella && a.phoneT > 0;
      const hasCoffee = !fallen && sb <= 0 && !hasUmbrella && !hasPhone && a.res.carryProp === 'coffee' && a.panic <= 0;
      const hasBag = !fallen && sb <= 0 && a.res.carryProp === 'bag' && a.panic <= 0;

      if (fallen) {
        const ragBlend = Math.min(1, a.fallTime * 4.5);
        const airH = Math.max(0, a.y - a.gy);
        const baseY = airH > 0.05 ? (a.gy + airH) : Math.max(a.gy, a.torsoGy || a.gy);
        _e.set(a.tumblePitch, a.downYaw + Math.PI, a.tumbleRoll, 'YXZ');
        _q.setFromEuler(_e);
        if (airH <= 0.12) {
          // Align resting ragdoll to terrain slope so body never sinks or floats on hills
          _e.set(a.slopePitch || 0, 0, -(a.slopeRoll || 0), 'YXZ');
          _qSlope.setFromEuler(_e);
          _q.premultiply(_qSlope);
        }
        _p.set(a.x, baseY + 0.22, a.z);
        poseMod.sit = 0; poseMod.headYaw = 0; poseMod.rain = 0; poseMod.limp = 0; poseMod.stagger = 0;
        poseMod.talk = 0; poseMod.talkPhase = 0; poseMod.phone = 0; poseMod.umbrella = 0; poseMod.coffee = 0; poseMod.bag = 0;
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
        _q.setFromEuler(_e);
        _p.set(a.x, a.gy + 0.22 * sb, a.z);
        poseMod.sit = 0; poseMod.headYaw = 0; poseMod.rain = 0; poseMod.limp = 1 - sb; poseMod.stagger = 0;
        poseMod.talk = 0; poseMod.talkPhase = 0; poseMod.phone = 0; poseMod.umbrella = 0; poseMod.coffee = 0; poseMod.bag = 0;
        poseMod.ragdoll = sb;
        poseMod.ragdollSeed = a.res.id;
        poseMod.ragdollTime = a.fallTime;
        poseMod.idleTime = 0;
        poseParts(0, 0, local, poseMod);
      } else {
        _e.set(0, a.yaw, 0, 'YXZ');
        _q.setFromEuler(_e);
        _p.set(a.x, a.gy + (a.sit > 0.5 ? 0.02 : 0), a.z);
        const amp = Math.min(1, (a.speed / 5.2) * 1.6);
        poseMod.sit = a.sit;
        poseMod.headYaw = a.headYaw || 0;
        poseMod.rain = a.rainPose || 0;
        poseMod.limp = a.state === 'injured' ? 1 : 0;
        poseMod.stagger = a.staggerT > 0 ? Math.min(1, a.staggerT * 1.5) : 0;
        poseMod.talk = a.chatT > 0 ? 1 : 0;
        poseMod.talkPhase = simTime + (a.res.id % 13) * 0.9;
        poseMod.phone = hasPhone ? 1 : 0;
        poseMod.umbrella = hasUmbrella ? a.umbrellaBlend : 0;
        poseMod.coffee = hasCoffee ? 1 : 0;
        poseMod.bag = hasBag ? 1 : 0;
        poseMod.ragdoll = 0;
        poseMod.ragdollSeed = 0;
        poseMod.ragdollTime = 0;
        poseMod.idleTime = simTime + (a.res.id % 17) * 0.73;
        poseParts(a.speed > 0.05 ? a.phase : 0, amp, local, poseMod);
      }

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

      // Hand props attached to forearm local matrices (armLowerL = 5, armLowerR = 7)
      if (propMeshes) {
        if (hasUmbrella) {
          const pi = propCounts[3]++;
          _propE.set(-1.55, 0, 0, 'YXZ'); _propQ.setFromEuler(_propE);
          _propLocal.compose(_propP.set(0, -0.28, -0.02), _propQ, _propS.set(1, 1, 1));
          _m.multiplyMatrices(_root, local[7]).multiply(_propLocal);
          propMeshes[3].setMatrixAt(pi, _m);
          propMeshes[3].setColorAt(pi, _c.setHex(a.look.umbrella || 0x243048));
        } else if (hasPhone) {
          const pi = propCounts[2]++;
          _propE.set(-1.15, 0, 0, 'YXZ'); _propQ.setFromEuler(_propE);
          _propLocal.compose(_propP.set(0, -0.29, -0.04), _propQ, _propS.set(1, 1, 1));
          _m.multiplyMatrices(_root, local[7]).multiply(_propLocal);
          propMeshes[2].setMatrixAt(pi, _m);
          propMeshes[2].setColorAt(pi, _c.setHex(0xffffff));
        } else if (hasCoffee) {
          const pi = propCounts[0]++;
          _propE.set(-1.25, 0, 0, 'YXZ'); _propQ.setFromEuler(_propE);
          _propLocal.compose(_propP.set(0, -0.29, -0.03), _propQ, _propS.set(1, 1, 1));
          _m.multiplyMatrices(_root, local[7]).multiply(_propLocal);
          propMeshes[0].setMatrixAt(pi, _m);
          propMeshes[0].setColorAt(pi, _c.setHex(0xffffff));
        }
        if (hasBag) {
          const pi = propCounts[1]++;
          _propE.set(0, 0, 0, 'YXZ'); _propQ.setFromEuler(_propE);
          _propLocal.compose(_propP.set(-0.04, -0.29, 0), _propQ, _propS.set(1, 1, 1));
          _m.multiplyMatrices(_root, local[5]).multiply(_propLocal);
          propMeshes[1].setMatrixAt(pi, _m);
          propMeshes[1].setColorAt(pi, _c.setHex(a.look.bag || 0x5c4636));
        }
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
    if (propMeshes) {
      for (let k = 0; k < propMeshes.length; k++) {
        propMeshes[k].count = propCounts[k];
        propMeshes[k].instanceMatrix.needsUpdate = true;
        if (propMeshes[k].instanceColor) propMeshes[k].instanceColor.needsUpdate = true;
      }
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
      if (env && Number.isFinite(env.signalTime)) extSignalTime = env.signalTime;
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
    /** Synchronize pedestrian crosswalk signal clock with traffic/open_world_map simTime. */
    setSignalTime(t) {
      if (Number.isFinite(t)) extSignalTime = t;
    },
    getSignalTime: () => (extSignalTime != null ? extSignalTime : simTime),
    /** People standing, walking, or staggering in the road (zero-alloc scratch, excludes settled incapacitated bodies). */
    inRoad() {
      inRoadScratch.length = 0;
      let idx = 0;
      for (const a of live.values()) {
        if (a.state === 'incapacitated') continue;
        if (a.onRoad || a.down > 0) {
          let o = inRoadPool[idx];
          if (!o) { o = { x: 0, z: 0 }; inRoadPool[idx] = o; }
          o.x = a.x; o.z = a.z;
          inRoadScratch.push(o);
          idx++;
        }
      }
      return inRoadScratch;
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
      if (propMeshes) {
        for (const m of propMeshes) { if (!m) continue; if (scene) scene.remove(m); m.dispose(); }
      }
      if (bodyMats) { for (const mt of bodyMats) mt.dispose(); }
      if (shadowMat) shadowMat.dispose();
      meshes = null; variantMeshes = null; propMeshes = null; bodyMats = null; shadowMat = null;
    },
  };
}

function distToSeg(px, pz, ax, az, bx, bz) {
  const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz || 1;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l2));
  return Math.hypot(ax + dx * t - px, az + dz * t - pz);
}

export { CLOCK_RATE };
