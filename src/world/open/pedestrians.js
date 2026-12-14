import * as THREE from 'three';
import { registry } from '../../registry.js';
import {
  PARTS, SHADOW_PART_INDEX, VARIANT_COUNT, FACE_EXPR, FACE_UV_OFFSETS,
  partGeometry, poseParts, lookFor, getCharacterTexture,
} from '../../game/character.js';
import { walkRoute, routeAt, residentsNear, daySchedule, stateAt, obstacleGrid, CLOCK_RATE, DAY } from './people.js';
import { streetscape, signalPhase } from './streetscape.js';

// The people on the streets near the player. Every resident has a day (people.js); the few whose
// day puts them outdoors near the player are brought to life here as walkers with human perception
// (FOV cone + auditory attenuation + 180-560 ms reaction latency), 2-phase head-turn/evade dodge,
// panic wave propagation & social contagion, Big-3 personality traits (sociable, bravery, hurry),
// mortality & persistent injuries, witness/traffic reactions to fallen victims, tri-sphere fallen
// collision, true surface-normal ragdoll alignment, continuous curb scanning, doorway step-out
// with PSX Bayer screen-door dither (aFade), and omnidirectional spawn protection + draw hysteresis.

const HOME_RADIUS = 440; // residents whose home is this close may be about
const LIVE = 150; // people are simulated this close to the player
const POP_IN = 70; // and only appear from nowhere farther than this in view
const MIN_SPAWN_DIST = 28; // PROP-16: omnidirectional spawn guard regardless of camera angle
const INCAP_RECYCLE = 95; // incapacitated NPCs stay down until off-screen > 65 m or > 95 m
const DRAW = 110, MAX_DRAWN = 120, MAX_LIVE = 300;
const DRAW_HYSTERESIS = 8; // PROP-16: ±8 m hysteresis at MAX_DRAWN boundary
const R = 0.3; // body radius
const FALLEN_SPHERE_R = 0.26; // PROP-09: tri-sphere fallen capsule radius
const RUN = 4.6;
const SEP_CELL = 4; // 4x4 m spatial grid for O(N) pedestrian separation, witnesses & contagion
const DOOR_FADE_SEC = 0.35;
const CORPSE_FADE_SEC = 0.60; // PROP-07: 0.6 s dither fade when recycling off-screen bodies
const GRAVITY = 22;
const BOUNCE_RESTITUTION = 0.25;
const WATER_LIMIT = -0.45;
const WATER_DRY_FLOOR = -0.35;
const WATER_GRAD_EPS = 1.0;
const FOV_COS_LIMIT = 0.26; // PROP-04: ±75° forward vision cone (cos(75°) ≈ 0.2588)

const _m = new THREE.Matrix4(), _root = new THREE.Matrix4(), _q = new THREE.Quaternion(), _qSlope = new THREE.Quaternion(), _e = new THREE.Euler(0, 0, 0, 'YXZ');
const _p = new THREE.Vector3(), _s = new THREE.Vector3(), _c = new THREE.Color(), _up = new THREE.Vector3(0, 1, 0), _sn = new THREE.Vector3();
const _propLocal = new THREE.Matrix4(), _propP = new THREE.Vector3(), _propQ = new THREE.Quaternion(), _propE = new THREE.Euler(0, 0, 0, 'YXZ'), _propS = new THREE.Vector3(1, 1, 1);

/** Deterministic hash in [0, 1) for per-resident reaction latency & timing jitter. */
function idHash(id) {
  let h = Math.imul((id | 0) + 1, 2654435761) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 2246822519) >>> 0;
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
}

/** PROP-04: Realistic human reaction latency (180–560 ms) modulated by divided attention. */
export function computeReactLatency(resId, onPhone, chatting) {
  const base = 0.18 + 0.24 * idHash(resId) + (onPhone ? 0.14 : 0) + (chatting ? 0.10 : 0);
  return Math.min(0.56, Math.max(0.18, base));
}

function isIncapacitatedState(state) {
  return state === 'unconscious' || state === 'deceased' || state === 'incapacitated';
}

function isFallenState(state) {
  return state === 'unconscious' || state === 'deceased' || state === 'crawling' || state === 'incapacitated';
}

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
  const occupiedSeats = new Map(); // seatKey -> resident id
  const incapacitatedIds = new Map(); // PROP-07: res.id -> gameDay (prevents same-day resurrection)
  const prevDrawnSet = new Set(); // PROP-16: hysteresis tracking for MAX_DRAWN
  const currDrawnSet = new Set();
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
    sit: 0, headYaw: 0, rain: 0, limp: 0, stagger: 0, startle: 0, crouch: 0, crawl: 0, tired: 0,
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
      // PROP-07: Clinical states: 'normal' | 'stagger' | 'injured_limp' | 'crawling' | 'unconscious' | 'deceased'
      hp: 100, state: 'normal',
      down: 0, staggerT: 0, hitCooldown: 0, incapTime: 0,
      fallTime: 0, downYaw: 0, spinVel: 0, standBlend: 0,
      tumblePitch: 0, tumbleRoll: 0, tumblePitchVel: 0, tumbleRollVel: 0,
      slopePitch: 0, slopeRoll: 0, slopeNx: 0, slopeNy: 1, slopeNz: 0, torsoGy: 0,
      vx: 0, vy: 0, vz: 0, airborne: false, inWater: false,
      // PROP-04 & PROP-05: Perception pipeline & 2-phase dodge
      reactDelay: 0,
      pendingThreat: null,
      threatType: '',
      alertness: 0,
      _threat: { active: false, type: '', x: 0, z: 0, dodgeVx: 0, dodgeVz: 0, panicDur: 0, fleeDur: 0, isDodge: false },
      startleT: 0, evadeT: 0, evadeVx: 0, evadeVz: 0,
      panic: 0, dodge: 0, wait: 0, rainPose: 0, umbrellaBlend: 0,
      // PROP-08: Witness reaction state
      witnessState: '', witnessTarget: null, witnessT: 0, witnessCooldown: 0,
      gy: 0, gyT: 0, onRoad: false,
      seat: null, seatKey: null,
      fade: 1, fadeDir: 0, fadeDur: DOOR_FADE_SEC, ditherOut: false,
      doorStepT: 0,
      faceExpr: FACE_EXPR.NEUTRAL,
      fleeX: 0, fleeZ: 0, fleeT: 0, fleeSlideX: 0, fleeSlideZ: 0, fleeSlideT: 0,
      chatPartner: null, chatT: 0, chatCooldown: 4 + (res.id % 9) * 1.4,
      phoneT: 0, phoneCooldown: 8 + (res.id % 11) * 1.8,
      pairPartner: null, pairT: 0, persistentPair: false,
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
    const spawnGi = ground.getGroundInfo(a.x, a.z);
    if (isWater(spawnGi)) { releaseSeat(a); return null; }
    a.gy = spawnGi.height;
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
      // PROP-07: Never resurrect an incapacitated/deceased resident on the same game day
      if (incapacitatedIds.get(res.id) === day) continue;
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
      const justOut = a.mode === 'walk' && a.dist < 1.2 && from && from.kind === 'door';
      const inFront = ((a.x - px) * camFx + (a.z - pz) * camFz) > -10;
      // PROP-16: Omnidirectional 28 m spawn protection + POP_IN frustum guard
      if (filled && !justOut && (d < MIN_SPAWN_DIST || (d < POP_IN && inFront))) { releaseSeat(a); continue; }
      // PROP-15: Real step out from doorway recessed 0.8 m with Bayer dither fade (scale stays 1.0)
      if (filled && justOut) {
        const door = from.door;
        let nx = 0, nz = 0;
        if (door && Number.isFinite(door.nx) && Number.isFinite(door.nz)) {
          nx = door.nx; nz = door.nz;
        } else {
          nx = -Math.sin(a.yaw); nz = -Math.cos(a.yaw);
        }
        const recX = a.x - nx * 0.8, recZ = a.z - nz * 0.8;
        const giRec = ground.getGroundInfo(recX, recZ);
        if (!isWater(giRec)) {
          a.x = recX; a.z = recZ; a.gy = giRec.height; a.y = a.gy;
        }
        a.fade = 0.02; a.fadeDir = 1; a.fadeDur = DOOR_FADE_SEC; a.doorStepT = 0.45;
      }
      live.set(res.id, a);
    }
    for (const [id, a] of live) {
      const dx = a.x - px, dz = a.z - pz;
      const dist = Math.hypot(dx, dz);
      const camDot = dist > 0.01 ? ((dx * camFx + dz * camFz) / dist) : 1;
      if (isIncapacitatedState(a.state)) {
        // PROP-07: Recycle fallen victims only when behind camera frustum (dot < -0.2) & dist > 65, or > LIVE + 25, with 0.6 s dither fade
        const canRecycle = (camDot < -0.2 && dist > 65) || dist > INCAP_RECYCLE + 25;
        if (canRecycle && !a.ditherOut) {
          a.ditherOut = true;
          a.fadeDir = -1;
          a.fadeDur = CORPSE_FADE_SEC;
        }
        continue;
      }
      if (dist > LIVE + 25) {
        breakSocial(a);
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
    if (!a.persistentPair) {
      a.pairPartner = null;
      a.pairT = 0;
    }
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

  /** PROP-01: True when ground info indicates water surface or submerged seabed below WATER_LIMIT. */
  function isWater(gi) {
    return !!gi && (gi.surface === 'water' || gi.height < WATER_LIMIT);
  }

  const _shoreOut = { x: 0, z: 0, blocked: false, tangX: 0, tangZ: 0 };
  /**
   * PROP-01: Shoreline barrier with dry-land gradient estimation (eps = 1.0 m) and tangential reflection.
   */
  function constrainShoreline(a, prevX, prevZ, candX, candZ, dirX, dirZ, stepDist) {
    const giCand = ground.getGroundInfo(candX, candZ);
    if (!isWater(giCand) && giCand.height >= WATER_DRY_FLOOR) {
      _shoreOut.x = candX;
      _shoreOut.z = candZ;
      _shoreOut.blocked = false;
      return _shoreOut;
    }
    const hxP = ground.getGroundInfo(prevX + WATER_GRAD_EPS, prevZ).height;
    const hxM = ground.getGroundInfo(prevX - WATER_GRAD_EPS, prevZ).height;
    const hzP = ground.getGroundInfo(prevX, prevZ + WATER_GRAD_EPS).height;
    const hzM = ground.getGroundInfo(prevX, prevZ - WATER_GRAD_EPS).height;
    let nx = hxP - hxM;
    let nz = hzP - hzM;
    let nl = Math.hypot(nx, nz);
    if (nl > 1e-4) {
      nx /= nl; nz /= nl;
    } else {
      const rx = prevX - candX, rz = prevZ - candZ, rl = Math.hypot(rx, rz) || 1;
      nx = rx / rl; nz = rz / rl;
    }
    let t1x = -nz, t1z = nx;
    const dotT = dirX * t1x + dirZ * t1z;
    const sign = Math.abs(dotT) > 0.1 ? (dotT >= 0 ? 1 : -1) : (a.res.id % 2 ? 1 : -1);
    const tangX = t1x * sign;
    const tangZ = t1z * sign;
    const dist = Math.max(0.05, stepDist || Math.hypot(candX - prevX, candZ - prevZ));
    let outX = prevX + tangX * dist;
    let outZ = prevZ + tangZ * dist;
    const giTang = ground.getGroundInfo(outX, outZ);
    if (isWater(giTang) || giTang.height < WATER_DRY_FLOOR) {
      const push = Math.max(dist, 0.35);
      const inX = prevX + nx * push;
      const inZ = prevZ + nz * push;
      const giIn = ground.getGroundInfo(inX, inZ);
      if (!isWater(giIn) && giIn.height >= WATER_DRY_FLOOR) {
        outX = inX; outZ = inZ;
      } else {
        const giPrev = ground.getGroundInfo(prevX, prevZ);
        if (!isWater(giPrev) && giPrev.height >= WATER_DRY_FLOOR) {
          outX = prevX; outZ = prevZ;
        } else {
          outX = prevX + nx * 0.6;
          outZ = prevZ + nz * 0.6;
        }
      }
    }
    _shoreOut.x = outX;
    _shoreOut.z = outZ;
    _shoreOut.blocked = true;
    _shoreOut.tangX = tangX;
    _shoreOut.tangZ = tangZ;
    return _shoreOut;
  }

  /**
   * PROP-10: Sample true world-space surface normal n = normalize((h(x-eps,z)-h(x+eps,z), 2*eps, h(x,z-eps)-h(x,z+eps)))
   * plus symmetric 3-point support (head +0.75 m, torso 0 m, foot -0.75 m) along downYaw.
   */
  function updateFallenSlope(a) {
    const eps = 0.45;
    const sy = Math.sin(a.downYaw), cy = Math.cos(a.downYaw);
    const hMid = ground.getGroundInfo(a.x, a.z).height;
    const hHead = ground.getGroundInfo(a.x + sy * 0.75, a.z + cy * 0.75).height;
    const hFoot = ground.getGroundInfo(a.x - sy * 0.75, a.z - cy * 0.75).height;
    const hxM = ground.getGroundInfo(a.x - eps, a.z).height;
    const hxP = ground.getGroundInfo(a.x + eps, a.z).height;
    const hzM = ground.getGroundInfo(a.x, a.z - eps).height;
    const hzP = ground.getGroundInfo(a.x, a.z + eps).height;
    const nx = hxM - hxP;
    const ny = 2 * eps;
    const nz = hzM - hzP;
    const nl = Math.hypot(nx, ny, nz) || 1;
    a.slopeNx = nx / nl;
    a.slopeNy = ny / nl;
    a.slopeNz = nz / nl;
    a.gy = hMid;
    a.torsoGy = Math.max(hMid, (hHead + hFoot) * 0.5);
    a.slopePitch = Math.atan2(hHead - hFoot, 1.5);
    a.slopeRoll = 0;
  }

  /** Queue a human-delayed threat reaction (PROP-04 / PROP-05 / PROP-06, zero-alloc). */
  function queueThreat(a, type, tx, tz, delaySec, dodgeVx, dodgeVz, panicDur, fleeDur, isDodge) {
    const th = a._threat;
    // Do not downgrade an urgent dodge already pending unless new delay is shorter
    if (th.active && th.isDodge && !isDodge) return;
    if (th.active && delaySec >= a.reactDelay) return;
    th.active = true;
    th.type = type;
    th.x = tx;
    th.z = tz;
    th.dodgeVx = dodgeVx;
    th.dodgeVz = dodgeVz;
    th.panicDur = panicDur;
    th.fleeDur = fleeDur;
    th.isDodge = !!isDodge;
    a.pendingThreat = th;
    a.threatType = type;
    a.reactDelay = Math.max(0.05, delaySec);
    // Immediate visual/auditory head turn toward threat during NOTICE latency
    const ang = Math.atan2(-(tx - a.x), -(tz - a.z)) - a.yaw;
    a.headTargetYaw = Math.max(-0.95, Math.min(0.95, Math.atan2(Math.sin(ang), Math.cos(ang))));
    a.headHoldT = Math.max(a.headHoldT, a.reactDelay + 0.45);
  }

  /** Execute a queued threat reaction once human reaction latency expires (PROP-04/05/06). */
  function commitThreat(a) {
    const th = a._threat;
    if (!th.active) return;
    th.active = false;
    a.pendingThreat = null;
    a.alertness = Math.min(1, a.alertness + 0.55);
    breakSocial(a);
    a.witnessState = '';
    a.witnessTarget = null;
    a.witnessT = 0;
    if (a.mode === 'rest') { releaseSeat(a); a.restLeft = true; }
    if (th.isDodge && a.down <= 0 && a.startleT <= 0 && a.evadeT <= 0) {
      // PROP-05: 2-phase dodge — Phase 1: startle (0.12-0.18 s), Phase 2: damped evade (0.45-0.65 s)
      a.startleT = 0.12 + (a.res.id % 4) * 0.02;
      a.evadeT = 0.45 + (a.res.id % 5) * 0.05;
      a.evadeVx = th.dodgeVx;
      a.evadeVz = th.dodgeVz;
      a.dodge = a.startleT + a.evadeT;
      a.panic = Math.max(a.panic, th.panicDur);
      const ang = Math.atan2(-(th.x - a.x), -(th.z - a.z)) - a.yaw;
      a.headTargetYaw = Math.max(-0.95, Math.min(0.95, Math.atan2(Math.sin(ang), Math.cos(ang))));
      a.headHoldT = 0.6;
    } else {
      a.panic = Math.max(a.panic, th.panicDur);
      if (th.fleeDur > 0) {
        a.fleeX = th.x;
        a.fleeZ = th.z;
        a.fleeT = Math.max(a.fleeT, th.fleeDur);
      }
    }
  }

  /** Apply 3-tier speed-proportional vehicle impact with capped impulses & clinical states (PROP-07). */
  function applyCarImpact(a, c, dx, dz, v) {
    const dl = Math.hypot(dx, dz) || 1;
    const sideSign = a.res.id % 2 ? 1 : -1;
    breakSocial(a);
    releaseSeat(a);
    a._threat.active = false;
    a.pendingThreat = null;
    a.witnessState = '';
    a.witnessTarget = null;
    a.startleT = 0; a.evadeT = 0; a.dodge = 0;
    a.restLeft = true;
    a.fade = 1; a.fadeDir = 0; a.ditherOut = false;
    a.hitCooldown = 0.25;
    a.downYaw = Math.atan2(c.vx, c.vz);

    const clampHoriz = (vx, vz, maxSpd) => {
      const s = Math.hypot(vx, vz);
      if (s > maxSpd) { const k = maxSpd / s; return [vx * k, vz * k]; }
      return [vx, vz];
    };

    const dmg = v > 10.5
      ? Math.round(65 + (v - 10.5) * 6.5)
      : v > 4.5
        ? Math.round(25 + (v - 4.5) * 6.5)
        : Math.round(10 + Math.max(0, v - 1.8) * 4.0);

    a.hp = Math.max(0, a.hp - dmg);

    if (dmg >= 65 || a.hp <= 0 || (a.down > 0 && v > 8.0)) {
      // Tier 3 — Severe / lethal impact: unconscious or deceased, recorded so no same-day resurrection
      a.hp = 0;
      a.state = (v > 13.5 || dmg >= 85) ? 'deceased' : 'unconscious';
      incapacitatedIds.set(a.res.id, a.s.day);
      a.down = Infinity;
      a.staggerT = 0;
      a.fallTime = 0;
      a.incapTime = 0;
      a.vy = Math.min(8.5, 2.2 + v * 0.24);
      const [hvx, hvz] = clampHoriz(
        c.vx * 0.72 + (dx / dl) * (1.8 + Math.min(3.8, v * 0.14)),
        c.vz * 0.72 + (dz / dl) * (1.8 + Math.min(3.8, v * 0.14)),
        14.0
      );
      a.vx = hvx; a.vz = hvz;
      a.y = Math.max(a.y, a.gy + 0.14);
      a.airborne = true;
      a.spinVel = sideSign * Math.min(6.5, 1.8 + v * 0.18);
      a.tumblePitchVel = -Math.min(9.5, 4.0 + v * 0.22);
      a.tumbleRollVel = sideSign * Math.min(6.5, 2.0 + v * 0.15);
      a.panic = 0;
    } else if (dmg >= 25 || a.down > 0) {
      // Tier 2 — Medium impact (25 <= dmg < 65): knockdown -> permanent injured_limp (or crawling if critical)
      a.staggerT = 0;
      a.fallTime = a.down > 0 ? Math.min(a.fallTime, 0.1) : 0;
      a.state = 'stagger';
      a.down = 2.6 + Math.max(0, v - 4.5) * 0.22;
      a.vy = Math.min(4.0, 1.0 + v * 0.20);
      const [hvx, hvz] = clampHoriz(
        c.vx * 0.58 + (dx / dl) * 1.5,
        c.vz * 0.58 + (dz / dl) * 1.5,
        9.5
      );
      a.vx = hvx; a.vz = hvz;
      a.y = Math.max(a.y, a.gy + 0.08);
      a.airborne = true;
      a.spinVel = sideSign * Math.min(4.5, 1.2 + v * 0.12);
      a.tumblePitchVel = -(3.2 + v * 0.16);
      a.tumbleRollVel = sideSign * (1.3 + v * 0.10);
      a.panic = 0;
    } else {
      // Tier 1 — Light brush (dmg < 25): upright stumble/recoil
      a.state = 'stagger';
      a.staggerT = 0.80;
      a.vx = c.vx * 0.42 + (dx / dl) * 2.4;
      a.vz = c.vz * 0.42 + (dz / dl) * 2.4;
      const bravery = a.res.bravery != null ? a.res.bravery : 0.5;
      if (bravery > 0.72 && v < 3.5) {
        // PROP-11: Brave pedestrian gestures/heckles slow reckless driver
        a.witnessState = 'heckle';
        a.witnessT = 2.4;
        a.panic = 0;
      } else {
        a.panic = Math.max(a.panic, 3.8);
        a.fleeX = c.x; a.fleeZ = c.z;
        a.fleeT = Math.max(a.fleeT, 2.2);
      }
    }
    const tier = isIncapacitatedState(a.state) ? 'heavy' : (a.down > 0 ? 'medium' : 'light');
    events.push({ type: 'hit', speed: v, x: a.x, z: a.z, player: !!c.player, heavy: tier === 'heavy', tier });
  }

  const events = [];

  /**
   * PROP-04, PROP-05, PROP-06: Human perception pipeline (FOV ±75°, auditory attenuation,
   * 180-560 ms individual reaction latency, panic wave propagation) + swept 3-tier impact physics.
   */
  function react(a, cars, walker, env, dt) {
    if (isIncapacitatedState(a.state)) return;
    const stepDt = dt > 0 ? dt : 1 / 60;
    const fwdX = -Math.sin(a.yaw), fwdZ = -Math.cos(a.yaw);
    const baseLatency = computeReactLatency(a.res.id, a.phoneT > 0, a.chatT > 0);
    let wantHead = a.headHoldT > 0 ? a.headTargetYaw : 0;
    let urgentHead = false;

    // Horn (auditory, 360° within 22 m) — wave-delayed by dist / 35 + jitter
    if (env && env.horn) {
      const hdx = env.horn.x - a.x, hdz = env.horn.z - a.z, hd = Math.hypot(hdx, hdz);
      if (hd < 22 && hd > 0.05) {
        const ang = Math.atan2(-hdx, -hdz) - a.yaw;
        wantHead = Math.max(-0.9, Math.min(0.9, Math.atan2(Math.sin(ang), Math.cos(ang))));
        urgentHead = true;
        if (a.onRoad || hd < 10) {
          const waveDelay = Math.max(baseLatency, hd / 35 + (a.res.id % 7) * 0.055);
          const isDodge = (a.onRoad || hd < 7.5) && a.dodge <= 0 && a.down <= 0;
          queueThreat(a, 'horn', env.horn.x, env.horn.z, waveDelay, -(hdx / hd) * 4.4, -(hdz / hd) * 4.4, 3.5, 2.0, isDodge);
        }
      }
    }

    // Crash (auditory, 360° within 26 m) — PROP-06 panic wave propagation
    if (env && env.crash) {
      const cdx = env.crash.x - a.x, cdz = env.crash.z - a.z, cd = Math.hypot(cdx, cdz);
      if (cd < 26) {
        const ang = Math.atan2(-cdx, -cdz) - a.yaw;
        wantHead = Math.max(-0.9, Math.min(0.9, Math.atan2(Math.sin(ang), Math.cos(ang))));
        urgentHead = true;
        const waveDelay = Math.max(baseLatency, cd / 35 + (a.res.id % 7) * 0.055);
        const bravery = a.res.bravery != null ? a.res.bravery : 0.5;
        if (bravery < 0.72 || cd < 8) {
          queueThreat(a, 'crash', env.crash.x, env.crash.z, waveDelay, 0, 0, 4.5, 3.0, false);
        } else {
          a.witnessState = 'observe';
          a.witnessT = 4.5;
        }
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

    for (let i = 0; i < cars.length; i++) {
      const c = cars[i];
      const v = Math.hypot(c.vx, c.vz);
      const maxReach = 18 + v * stepDt;
      const dxRaw = a.x - c.x, dzRaw = a.z - c.z;
      if (Math.abs(dxRaw) > maxReach || Math.abs(dzRaw) > maxReach) continue;

      // Physical swept impact always applies regardless of perception
      if (sweptCarHit(a, c, stepDt, _hitScratch)) {
        if (v > 1.8 && a.hitCooldown <= 0) {
          applyCarImpact(a, c, _hitScratch.dx, _hitScratch.dz, v);
          if (isIncapacitatedState(a.state) || a.down > 0) return;
        } else {
          const ex = c.hw + R - Math.abs(_hitScratch.lx), ez = c.hl + R - Math.abs(_hitScratch.lz);
          if (ex < ez) { const s = Math.sign(_hitScratch.lx) || 1; a.x += _hitScratch.co * s * ex; a.z -= _hitScratch.si * s * ex; }
          else { const s = Math.sign(_hitScratch.lz) || 1; a.x += _hitScratch.si * s * ez; a.z += _hitScratch.co * s * ez; }
          settle(a);
        }
        continue;
      }

      const dist = Math.hypot(dxRaw, dzRaw);
      if (dist < 0.05) continue;

      // PROP-04: FOV cone check d_fov = -sin(yaw)*ux - cos(yaw)*uz (u points from agent to car)
      const ux = -dxRaw / dist, uz = -dzRaw / dist;
      const dFov = fwdX * ux + fwdZ * uz;
      const seen = dFov >= FOV_COS_LIMIT;
      // Outside ±75° FOV, only audible at close range when engine is loud/fast (< 9 m)
      const heard = !seen && dist < 9.0 && v > 6.5;
      if (!seen && !heard) continue;

      if (v > 3 && dist < 11 && !urgentHead) {
        const ang = Math.atan2(dxRaw, dzRaw) - a.yaw;
        wantHead = Math.max(-0.75, Math.min(0.75, Math.atan2(Math.sin(ang), Math.cos(ang))));
      }

      if (v > 2.5 && a.down <= 0 && dist < 13) {
        const approach = (dxRaw * c.vx + dzRaw * c.vz) / (dist * v);
        if (approach > 0.35 || (!a.onRoad && dist < 6.5)) {
          const tProj = Math.max(0, (dxRaw * c.vx + dzRaw * c.vz) / (v * v));
          const missProj = Math.hypot(dxRaw - c.vx * tProj, dzRaw - c.vz * tProj);
          if (missProj < c.hw + 2.8 || (!a.onRoad && dist < 5.5)) {
            queueThreat(a, 'car', c.x, c.z, baseLatency, 0, 0, 4.0, 2.2, false);
          }
        }
      }

      if (v < 4 || a.dodge > 0 || a.down > 0) continue;
      const t = (dxRaw * c.vx + dzRaw * c.vz) / (v * v);
      if (t < 0 || t > 1.5) continue;
      const cx = dxRaw - c.vx * t, cz = dzRaw - c.vz * t, miss = Math.hypot(cx, cz);
      if (miss > c.hw + 1.45) continue;
      const sx = -c.vz / v, sz = c.vx / v, side = cx * sx + cz * sz >= 0 ? 1 : -1;
      queueThreat(a, 'car_dodge', c.x, c.z, baseLatency, sx * side * 4.8, sz * side * 4.8, 5.0, 2.0, true);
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
      const lat = dx * -tz + dz * tx;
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
    a.panic = Math.max(0, a.panic - dt);
    a.fleeT = Math.max(0, a.fleeT - dt);
    a.fleeSlideT = Math.max(0, a.fleeSlideT - dt);
    a.hitCooldown = Math.max(0, a.hitCooldown - dt);
    a.headHoldT = Math.max(0, a.headHoldT - dt);
    a.headLookCooldown = Math.max(0, a.headLookCooldown - dt);
    a.chatCooldown = Math.max(0, a.chatCooldown - dt);
    a.phoneCooldown = Math.max(0, a.phoneCooldown - dt);
    a.witnessCooldown = Math.max(0, a.witnessCooldown - dt);
    a.alertness = Math.max(0, a.alertness - dt * 0.12);
    a.doorStepT = Math.max(0, a.doorStepT - dt);
    if (!a.persistentPair) {
      a.pairT = Math.max(0, a.pairT - dt);
      if (a.pairT <= 0) a.pairPartner = null;
    } else if (a.pairPartner && (a.pairPartner.gone || isFallenState(a.pairPartner.state))) {
      a.pairPartner = null;
      a.persistentPair = false;
    }
    if (a.standBlend > 0) a.standBlend = Math.max(0, a.standBlend - dt / 0.45);

    // PROP-04: Tick human reaction latency countdown and commit motor reflex on expiry
    if (a._threat.active) {
      a.reactDelay -= dt;
      if (a.reactDelay <= 0) {
        a.reactDelay = 0;
        commitThreat(a);
      }
    }

    const rain = !!(env && env.rain);
    const aliveUpright = a.down <= 0 && !isFallenState(a.state);
    a.rainPose += ((rain && a.mode === 'walk' && aliveUpright ? 1 : 0) - a.rainPose) * Math.min(1, dt * 6);
    const wantUmbrella = rain && a.res.hasUmbrella && aliveUpright && a.panic <= 0 && a.sit < 0.4 && !a.witnessState;
    a.umbrellaBlend += ((wantUmbrella ? 1 : 0) - a.umbrellaBlend) * Math.min(1, dt * 5);

    // Smooth Bayer dither fade-in / fade-out (PROP-15 doorway & PROP-07 off-screen corpse recycle)
    if (a.fadeDir > 0) {
      a.fade = Math.min(1, a.fade + dt / (a.fadeDur || DOOR_FADE_SEC));
      if (a.fade >= 1) a.fadeDir = 0;
    } else if (a.fadeDir < 0) {
      a.fade = Math.max(0, a.fade - dt / (a.fadeDur || DOOR_FADE_SEC));
      a.speed = Math.max(0, a.speed - dt * 6);
      if (a.fade <= 0) { breakSocial(a); releaseSeat(a); a.gone = true; }
      return;
    }

    // Knocked down / ballistic launch / incapacitated physics with 3D tumble + normal slope alignment
    if (isIncapacitatedState(a.state) || a.down > 0) {
      a.fallTime += dt;
      if (isIncapacitatedState(a.state)) a.incapTime += dt;
      const ox = a.x, oz = a.z;
      a.x += a.vx * dt;
      a.z += a.vz * dt;
      a.vy -= GRAVITY * dt;
      a.y += a.vy * dt;
      updateFallenSlope(a);
      const giFall = ground.getGroundInfo(a.x, a.z);
      a.onRoad = giFall.surface === 'asphalt';
      const overWater = isWater(giFall);
      if (overWater) {
        const floatY = -0.25 + 0.04 * Math.sin(simTime * 2.2 + a.res.id);
        if (a.y <= floatY) {
          if (!a.inWater) {
            events.push({ type: 'splash', x: a.x, y: -0.05, z: a.z, speed: Math.hypot(a.vx, a.vy, a.vz) });
          }
          a.inWater = true;
          a.y = floatY;
          a.vy = 0;
          a.airborne = false;
          const wf = Math.exp(-dt * 2.5);
          a.vx *= wf; a.vz *= wf;
          a.spinVel *= Math.exp(-dt * 3.5);
          const targetPitch = -Math.PI / 2;
          a.tumblePitch += (targetPitch - a.tumblePitch) * Math.min(1, dt * 6);
          a.tumbleRoll += (0 - a.tumbleRoll) * Math.min(1, dt * 6);
          a.tumblePitchVel *= Math.exp(-dt * 6);
          a.tumbleRollVel *= Math.exp(-dt * 6);
          a.torsoGy = floatY;
          a.slopeNx = 0; a.slopeNy = 1; a.slopeNz = 0;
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
      } else if (a.y <= a.gy) {
        a.inWater = false;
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
            if (!isIncapacitatedState(a.state) && v > 2.2 && a.hitCooldown <= 0) {
              applyCarImpact(a, c, _hitScratch.dx, _hitScratch.dz, v);
            } else if (v > 0.6) {
              const dl = Math.hypot(_hitScratch.dx, _hitScratch.dz) || 1;
              a.vx = c.vx * 0.62 + (_hitScratch.dx / dl) * Math.min(3.2, 0.8 + v * 0.14);
              a.vz = c.vz * 0.62 + (_hitScratch.dz / dl) * Math.min(3.2, 0.8 + v * 0.14);
              if (v > 3.0 && a.y <= a.gy + 0.1) {
                a.vy = Math.max(a.vy, Math.min(4.2, 0.7 + v * 0.16));
                a.airborne = true;
              }
              const sgn = a.res.id % 2 ? 1 : -1;
              a.spinVel += sgn * Math.min(2.8, v * 0.12);
              a.tumbleRollVel += sgn * Math.min(3.0, v * 0.14);
            }
          }
        }
      }
      if (settle(a)) {
        const bx = a.x - ox, bz = a.z - oz;
        if (Math.hypot(bx, bz) > 1e-4) { a.vx *= -0.25; a.vz *= -0.25; }
      }
      if (isIncapacitatedState(a.state)) return;
      if (a.inWater) {
        a.state = 'unconscious';
        incapacitatedIds.set(a.res.id, a.s.day);
        a.down = Infinity;
        return;
      }
      a.down -= dt;
      if (a.down <= 0 && a.y <= a.gy + 0.05) {
        // PROP-07: Recover from medium impact into persistent injured_limp or crawling
        a.state = a.hp < 20 ? 'crawling' : 'injured_limp';
        a.down = 0;
        a.standBlend = a.state === 'crawling' ? 0 : 1;
        a.y = a.gy;
        a.vy = 0;
        a.vx = a.vz = 0;
        a.tumblePitch = 0;
        a.tumbleRoll = 0;
        a.panic = a.state === 'crawling' ? 0 : 4.5;
      }
      return;
    }

    a.y = a.gy;

    // Tier 1 light brush: brief upright stumble/recoil
    if (a.staggerT > 0) {
      a.staggerT = Math.max(0, a.staggerT - dt);
      const damp = Math.exp(-dt * 4.5);
      a.vx *= damp; a.vz *= damp;
      const sPrevX = a.x, sPrevZ = a.z;
      const sCandX = sPrevX + a.vx * dt, sCandZ = sPrevZ + a.vz * dt;
      const sSpd = Math.hypot(a.vx, a.vz);
      const sRes = constrainShoreline(a, sPrevX, sPrevZ, sCandX, sCandZ, sSpd > 0.01 ? a.vx / sSpd : 0, sSpd > 0.01 ? a.vz / sSpd : 0, sSpd * dt);
      a.x = sRes.x; a.z = sRes.z;
      if (sRes.blocked) { a.vx = sRes.tangX * sSpd * 0.7; a.vz = sRes.tangZ * sSpd * 0.7; }
      a.speed = Math.hypot(a.vx, a.vz);
      a.phase += dt * a.speed * 3.5;
      settle(a);
      const sGi = ground.getGroundInfo(a.x, a.z);
      a.gy = Math.max(WATER_DRY_FLOOR, sGi.height);
      a.y = a.gy;
      a.onRoad = sGi.surface === 'asphalt';
      if (a.staggerT <= 0 && a.state === 'stagger') a.state = a.hp < 75 ? 'injured_limp' : 'normal';
      react(a, cars, walker, env, dt);
      return;
    }

    // PROP-05: 2-Phase Dodge State Machine (Phase 1: Startle anticipation, Phase 2: Damped Evade with yaw turn)
    if (a.startleT > 0) {
      a.startleT = Math.max(0, a.startleT - dt);
      a.dodge = a.startleT + a.evadeT;
      a.speed = Math.max(0, a.speed - dt * 8);
      settle(a);
      react(a, cars, walker, env, dt);
      return;
    }
    if (a.evadeT > 0) {
      a.evadeT = Math.max(0, a.evadeT - dt);
      a.dodge = a.evadeT;
      // Damped acceleration toward evade velocity (no instant velocity teleport)
      const accelAlpha = Math.min(1, dt * 14);
      a.vx += (a.evadeVx - a.vx) * accelAlpha;
      a.vz += (a.evadeVz - a.vz) * accelAlpha;
      const dPrevX = a.x, dPrevZ = a.z;
      const dCandX = dPrevX + a.vx * dt, dCandZ = dPrevZ + a.vz * dt;
      const dSpd = Math.hypot(a.vx, a.vz);
      if (dSpd > 0.1) {
        const dRes = constrainShoreline(a, dPrevX, dPrevZ, dCandX, dCandZ, a.vx / dSpd, a.vz / dSpd, dSpd * dt);
        a.x = dRes.x; a.z = dRes.z;
        if (dRes.blocked) { a.vx = dRes.tangX * dSpd; a.vz = dRes.tangZ * dSpd; }
        // PROP-05: Continuously rotate body yaw toward movement vector at 12 rad/s (eliminates moonwalk!)
        const targetYaw = Math.atan2(-a.vx, -a.vz);
        let dYaw = targetYaw - a.yaw;
        dYaw = Math.atan2(Math.sin(dYaw), Math.cos(dYaw));
        const maxTurn = 12 * dt;
        a.yaw += Math.max(-maxTurn, Math.min(maxTurn, dYaw));
      }
      a.speed = dSpd;
      a.phase += dt * Math.min(11, dSpd * 2.4);
      settle(a);
      const dGi = ground.getGroundInfo(a.x, a.z);
      a.gy = Math.max(WATER_DRY_FLOOR, dGi.height);
      a.y = a.gy;
      a.onRoad = dGi.surface === 'asphalt';
      react(a, cars, walker, env, dt);
      return;
    }
    a.dodge = 0;

    // PROP-08 & PROP-11: Witness / Heckle / Observe / Check-Victim / Call-Help behavior
    if (a.witnessState && a.witnessT > 0) {
      a.witnessT -= dt;
      const tgt = a.witnessTarget;
      const tgtInvalid = (a.witnessState === 'check_victim' || a.witnessState === 'call_help') &&
        (!tgt || tgt.gone || !isFallenState(tgt.state));
      if (a.witnessT <= 0 || a.panic > 0 || tgtInvalid) {
        a.witnessState = '';
        a.witnessTarget = null;
        a.witnessCooldown = 8.0;
        if (a.phoneT > 0 && a.panic > 0) a.phoneT = 0;
      } else {
        a.speed = Math.max(0, a.speed - dt * 6);
        if (tgt) {
          const tdx = tgt.x - a.x, tdz = tgt.z - a.z;
          const td = Math.hypot(tdx, tdz);
          const faceYaw = Math.atan2(-tdx, -tdz);
          let dy = faceYaw - a.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
          a.yaw += dy * Math.min(1, dt * 8);
          if (td > 2.35 && a.witnessState === 'check_victim') {
            const step = Math.min(td - 2.2, 1.4 * dt);
            const candX = a.x + (tdx / td) * step, candZ = a.z + (tdz / td) * step;
            const sRes = constrainShoreline(a, a.x, a.z, candX, candZ, tdx / td, tdz / td, step);
            a.x = sRes.x; a.z = sRes.z;
            a.speed = 1.4;
            a.phase += dt * 5.2;
          }
        }
        if (a.witnessState === 'call_help') a.phoneT = Math.max(a.phoneT, 0.5);
        settle(a);
        react(a, cars, walker, env, dt);
        return;
      }
    }

    const acts = a.s.acts, act = acts[a.k], m = minute - a.s.day * DAY;
    if (a.mode === 'rest') {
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

    // PROP-12: Sidewalk conversation pause with strict 2.8 m distance break
    if (a.chatT > 0 && a.chatPartner) {
      const p = a.chatPartner;
      const chatDist = Math.hypot(p.x - a.x, p.z - a.z);
      a.chatT -= dt;
      if (
        a.chatT <= 0 || chatDist > 2.8 || rain || a.panic > 0 ||
        p.gone || p.down > 0 || isFallenState(p.state) || p.panic > 0 || p.witnessState
      ) {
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

    // Occasional phone glance while strolling calmly (more frequent when high hurry)
    const hurry = a.res.hurry != null ? a.res.hurry : 0.5;
    if (a.phoneT > 0) {
      a.phoneT = Math.max(0, a.phoneT - dt);
      if (rain || a.panic > 0 || a.onRoad) a.phoneT = 0;
    } else if (!rain && a.panic <= 0 && !a.onRoad && a.phoneCooldown <= 0 && a.res.carryProp !== 'coffee') {
      a.phoneT = 3.5 + (a.res.id % 4) * 0.8;
      a.phoneCooldown = (22 - hurry * 8) + (a.res.id % 9) * 2.4;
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
      if (act.stay === 'inside') { a.fadeDir = -1; a.fadeDur = DOOR_FADE_SEC; return; }
      a.mode = 'rest';
      a.seat = claimSeat(a.res, act.place);
      a.seatKey = a.seat.key;
      return;
    }

    const here = routeAt(activeR, a.dist, _herePt);
    const segCross = !!(activeR.pts[here.i] && activeR.pts[here.i].cross);

    // PROP-14: Continuous curb-zone scan [a.dist, a.dist + max(1.6, a.speed * 0.85)] with left-right head look
    if (!a.onRoad && a.panic <= 0 && a.fleeT <= 0 && !segCross) {
      const scanSpan = Math.max(1.6, a.speed * 0.85);
      let crossIdx = -1;
      for (let st = 1; st <= 4; st++) {
        const probeS = Math.min(activeR.len, a.dist + (scanSpan * st) * 0.25);
        const ahead = routeAt(activeR, probeS, _aheadPt);
        if (activeR.pts[ahead.i] && activeR.pts[ahead.i].cross) {
          crossIdx = ahead.i;
          break;
        }
      }
      if (crossIdx >= 1 && activeR.pts[crossIdx - 1]) {
        const mid = activeR.pts[crossIdx], prev = activeR.pts[crossIdx - 1];
        const redSignal = signalForbidsCrossing(prev, mid);
        const busy = roadBusy((mid.x + prev.x) * 0.5, (mid.z + prev.z) * 0.5, cars);
        const pairWaiting = a.persistentPair && a.pairPartner && a.pairPartner.wait > 0.1;
        if (redSignal || busy || pairWaiting) {
          // Lock a.dist right before the curb entry so nobody slips into traffic
          const curbS = Math.max(0, (activeR.cum[crossIdx - 1] || 0) - 0.35);
          if (a.dist > curbS) a.dist = curbS;
          a.wait += dt;
          a.speed = Math.max(0, a.speed - dt * 5.5);
          a.mode = 'walk';
          // Look left & right (±0.75 rad) before stepping off the curb; impatient (high hurry) looks faster
          const lookFreq = 1.8 + hurry * 0.9;
          a.headTargetYaw = Math.sin(a.wait * lookFreq + a.res.id) >= 0 ? 0.75 : -0.75;
          a.headHoldT = 0.30;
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

    // PROP-07: injured_limp walks at 0.55x; crawling moves slowly at 0.28x
    const injuredScale = a.state === 'crawling' ? 0.28 : (a.state === 'injured_limp' || a.state === 'injured') ? 0.55 : 1;
    const phoneScale = a.phoneT > 0 ? 0.78 : 1;
    let baseSpeed = (a.panic > 0 && a.state !== 'crawling' ? RUN : a.res.speed * (rain ? 1.25 : 1) * phoneScale) * injuredScale;
    if (a.pairPartner && !a.pairPartner.gone && a.panic <= 0) {
      baseSpeed = baseSpeed * 0.5 + Math.max(0.85, a.pairPartner.speed) * 0.5;
    }
    const want = baseSpeed * (a.onRoad ? 1.35 : 1);
    a.speed += Math.max(-6 * dt, Math.min(3 * dt, want - a.speed));
    let tx = 0, tz = 0, tl = 0;
    if (a.fleeT > 0) {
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
    if (!a.onRoad && a.doorStepT <= 0) { const st = lookaheadSteer(a, tx, tz); tx = st[0]; tz = st[1]; }
    const prevX = a.x, prevZ = a.z;
    const preX = prevX + tx * a.speed * dt, preZ = prevZ + tz * a.speed * dt;
    const shore = constrainShoreline(a, prevX, prevZ, preX, preZ, tx, tz, a.speed * dt);
    a.x = shore.x; a.z = shore.z;
    if (shore.blocked) {
      tx = shore.tangX; tz = shore.tangZ; tl = 1;
      if (a.fleeT > 0) {
        a.fleeSlideX = shore.tangX;
        a.fleeSlideZ = shore.tangZ;
        a.fleeSlideT = Math.max(a.fleeSlideT, 0.85);
      }
    }
    if (a.fleeT <= 0) a.dist = Math.min(activeR.len, a.dist + a.speed * dt * (tl > 3 ? 0.6 : 1));
    if (tl > 0.01) {
      const yaw = Math.atan2(-tx, -tz);
      let d = yaw - a.yaw; d = Math.atan2(Math.sin(d), Math.cos(d));
      a.yaw += d * Math.min(1, dt * 8);
    }
    a.phase += dt * a.speed * (a.state === 'injured_limp' ? 3.2 : 4.4);
    const hitWall = a.doorStepT > 0 ? false : settle(a);
    if (hitWall && a.fleeT > 0) {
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
        const glide = a.speed * dt * 0.65;
        const gRes = constrainShoreline(a, a.x, a.z, a.x + a.fleeSlideX * glide, a.z + a.fleeSlideZ * glide, a.fleeSlideX, a.fleeSlideZ, glide);
        a.x = gRes.x; a.z = gRes.z;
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
      if (act.stay === 'inside') { breakSocial(a); a.fadeDir = -1; a.fadeDur = DOOR_FADE_SEC; return; }
      breakSocial(a);
      a.mode = 'rest';
      a.seat = claimSeat(a.res, act.place);
      a.seatKey = a.seat.key;
    }
  }

  /** Resolve one circle (cx, cz, rad) against nearby obstacles, returning pushout into out[0..1]. */
  const _pushTmp = [0, 0];
  function resolveCircleAgainstObstacles(cx, cz, rad, list, out) {
    out[0] = 0; out[1] = 0;
    let hit = false;
    for (let i = 0; i < list.length; i++) {
      const o = list[i];
      const dx = cx - o.x, dz = cz - o.z;
      if (o.isObb) {
        const lx = dx * o.co - dz * o.si, lz = dx * o.si + dz * o.co;
        const qx = Math.max(-o.hx, Math.min(o.hx, lx)), qz = Math.max(-o.hz, Math.min(o.hz, lz));
        const ox = lx - qx, oz = lz - qz;
        const d2 = ox * ox + oz * oz;
        if (d2 >= rad * rad) continue;
        let nx, nz, pen;
        if (d2 > 1e-8) { const d = Math.sqrt(d2); nx = ox / d; nz = oz / d; pen = rad - d; }
        else {
          const ex = o.hx - Math.abs(lx), ez = o.hz - Math.abs(lz);
          if (ex < ez) { nx = Math.sign(lx) || 1; nz = 0; pen = ex + rad; }
          else { nx = 0; nz = Math.sign(lz) || 1; pen = ez + rad; }
        }
        out[0] += (nx * o.co + nz * o.si) * pen;
        out[1] += (-nx * o.si + nz * o.co) * pen;
        hit = true;
      } else {
        const rr = o.r + rad, d2 = dx * dx + dz * dz;
        if (d2 >= rr * rr || d2 < 1e-6) continue;
        const d = Math.sqrt(d2), pen = rr - d;
        out[0] += (dx / d) * pen;
        out[1] += (dz / d) * pen;
        hit = true;
      }
    }
    return hit;
  }

  /**
   * PROP-09: Push pedestrian out of street furniture, parked car OBBs, and building OBBs.
   * When fallen (a.down > 0 || isFallenState), tests 3 spheres along downYaw:
   * head (+0.75 m), torso (0 m), and feet (-0.75 m) with radius 0.26 m, applying accumulated MTV.
   */
  function settle(a) {
    const list = obstacles.near(a.x, a.z);
    if (!list) return false;
    if (a.down > 0 || isFallenState(a.state)) {
      const sy = Math.sin(a.downYaw), cy = Math.cos(a.downYaw);
      let mtvX = 0, mtvZ = 0, anyHit = false;
      for (let sIdx = -1; sIdx <= 1; sIdx++) {
        const off = sIdx * 0.75;
        if (resolveCircleAgainstObstacles(a.x + sy * off + mtvX, a.z + cy * off + mtvZ, FALLEN_SPHERE_R, list, _pushTmp)) {
          mtvX += _pushTmp[0];
          mtvZ += _pushTmp[1];
          anyHit = true;
        }
      }
      if (anyHit) { a.x += mtvX; a.z += mtvZ; }
      return anyHit;
    }
    if (resolveCircleAgainstObstacles(a.x, a.z, R, list, _pushTmp)) {
      a.x += _pushTmp[0];
      a.z += _pushTmp[1];
      return true;
    }
    return false;
  }

  /**
   * O(N) spatial-grid (4x4 m) separation, PROP-06 panic contagion, PROP-08 witness reactions
   * to fallen victims, and PROP-11/12 personality-driven social conversations & persistent pairs.
   */
  function separate(list) {
    for (const cell of sepGrid.values()) cell.length = 0;
    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      if (a.gone) continue;
      // PROP-08: Include fallen/incapacitated bodies in spatial grid so pedestrians react & detour
      const gx = Math.floor(a.x / SEP_CELL), gz = Math.floor(a.z / SEP_CELL);
      const k = (gx + 4096) * 8192 + (gz + 4096);
      let cell = sepGrid.get(k);
      if (!cell) sepGrid.set(k, (cell = []));
      cell.push(a);
    }
    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      if (a.gone || a.mode === 'rest' || a.down > 0 || isFallenState(a.state)) continue;
      const gx = Math.floor(a.x / SEP_CELL), gz = Math.floor(a.z / SEP_CELL);
      const fwdX = -Math.sin(a.yaw), fwdZ = -Math.cos(a.yaw);
      const soc = a.res.sociable != null ? a.res.sociable : 0.5;
      const brav = a.res.bravery != null ? a.res.bravery : 0.5;
      let panickedSeen = 0, panicSrcX = 0, panicSrcZ = 0;

      // Scan 3x3 cells (covers up to ~8-10 m for witnesses & panic contagion)
      for (let ox = -2; ox <= 2; ox++) for (let oz = -2; oz <= 2; oz++) {
        const cell = sepGrid.get((gx + ox + 4096) * 8192 + (gz + oz + 4096));
        if (!cell) continue;
        for (let j = 0; j < cell.length; j++) {
          const b = cell[j];
          if (b === a) continue;
          const dx = a.x - b.x, dz = a.z - b.z, d2 = dx * dx + dz * dz;
          if (d2 > 100) continue; // > 10 m

          // PROP-08: Fallen victim avoidance & witness reaction within 8 m
          const bFallen = b.down > 0 || isFallenState(b.state);
          if (bFallen) {
            const detourR = soc < 0.45 ? 1.4 : 1.05;
            if (d2 < detourR * detourR && d2 > 1e-6) {
              const d = Math.sqrt(d2), pen = (detourR - d) * 0.65;
              const nxP = a.x + (dx / d) * pen, nzP = a.z + (dz / d) * pen;
              const giSep = ground.getGroundInfo(nxP, nzP);
              if (!isWater(giSep) && giSep.height >= WATER_DRY_FLOOR) { a.x = nxP; a.z = nzP; }
            }
            if (d2 < 64 && !a.witnessState && a.witnessCooldown <= 0 && a.panic <= 0) {
              if (soc >= 0.55) {
                // Empathetic witness: break chat, approach to ~2.2 m, crouch or call emergency
                breakSocial(a);
                a.witnessTarget = b;
                a.witnessState = (a.res.id % 2 === 0) ? 'check_victim' : 'call_help';
                a.witnessT = 7.5 + (a.res.id % 4) * 1.2;
                if (a.witnessState === 'call_help') a.phoneT = a.witnessT;
              } else if (soc < 0.45 && brav < 0.45) {
                // Timid/anxious bystander flees in panic
                const lat = computeReactLatency(a.res.id, a.phoneT > 0, a.chatT > 0);
                queueThreat(a, 'witness_gore', b.x, b.z, lat, 0, 0, 4.0, 3.2, false);
                a.witnessCooldown = 8.0;
              } else {
                // Shocked glance / brief observe
                const ang = Math.atan2(dx, dz) - a.yaw;
                a.headTargetYaw = Math.max(-0.9, Math.min(0.9, Math.atan2(Math.sin(ang), Math.cos(ang))));
                a.headHoldT = 1.8;
                a.witnessCooldown = 5.0;
              }
            }
            continue;
          }

          // PROP-06: Visual panic contagion within 10 m inside ±75° FOV
          if ((b.panic > 0 || b.fleeT > 0) && a.panic <= 0 && !a._threat.active && d2 > 0.25) {
            const dist = Math.sqrt(d2);
            const dFov = fwdX * (-dx / dist) + fwdZ * (-dz / dist);
            if (dFov >= FOV_COS_LIMIT) {
              panickedSeen++;
              panicSrcX += b.fleeT > 0 ? b.fleeX : b.x;
              panicSrcZ += b.fleeT > 0 ? b.fleeZ : b.z;
            }
          }

          if (d2 > 6.25) continue; // separation & social interactions only within 2.5 m
          if (d2 < 0.5 && d2 > 1e-6) {
            const d = Math.sqrt(d2), pen = (0.7 - d) * 0.5;
            if (pen > 0) {
              const nxP = a.x + (dx / d) * pen, nzP = a.z + (dz / d) * pen;
              const giSep = ground.getGroundInfo(nxP, nzP);
              if (!isWater(giSep) && giSep.height >= WATER_DRY_FLOOR) { a.x = nxP; a.z = nzP; }
            }
          } else if (a.panic <= 0 && b.panic <= 0 && !a.onRoad && !b.onRoad) {
            // PROP-12: Link persistent scheduled pair companions
            if (
              a.res.pairGroupId != null && b.res.pairGroupId === a.res.pairGroupId &&
              !a.persistentPair && b.mode === 'walk'
            ) {
              a.pairPartner = b; a.persistentPair = true; a.pairT = 999;
              b.pairPartner = a; b.persistentPair = true; b.pairT = 999;
            }
            // Social glance with cooldown
            if (a.headLookCooldown <= 0 && a.headHoldT <= 0) {
              const ang = Math.atan2(dx, dz) - a.yaw;
              const rel = Math.atan2(Math.sin(ang), Math.cos(ang));
              if (Math.abs(rel) < 0.95) {
                a.headTargetYaw = rel * 0.42;
                a.headHoldT = 1.3 + ((a.res.id + b.res.id) % 4) * 0.25;
                a.headLookCooldown = 4.5 + ((a.res.id * 3 + b.res.id) % 5) * 0.7;
              }
            }
            // PROP-11: Sidewalk conversation governed by real res.sociable trait (not static bitmask)
            if (b.mode === 'walk' && !a.chatPartner && !b.chatPartner && !a.witnessState && !b.witnessState && a.rainPose < 0.2 && b.rainPose < 0.2) {
              const bSoc = b.res.sociable != null ? b.res.sociable : 0.5;
              const dirDot = Math.cos(a.yaw - b.yaw);
              if (dirDot > 0.75 && d2 > 0.7 && d2 < 4.5 && !a.pairPartner && !b.pairPartner) {
                a.pairPartner = b; a.pairT = 6.0;
                b.pairPartner = a; b.pairT = 6.0;
              } else if (d2 > 0.85 && d2 < 2.6 * 2.6 && a.chatCooldown <= 0 && b.chatCooldown <= 0 && (soc + bSoc) > 1.15) {
                const dur = 4.5 + ((a.res.id + b.res.id) % 5) * 0.9;
                a.chatPartner = b; a.chatT = dur; a.phoneT = 0;
                b.chatPartner = a; b.chatT = dur; b.phoneT = 0;
              }
            }
          }
        }
      }

      // PROP-06: Commit social contagion when seeing 2+ panicked neighbors
      if (panickedSeen >= 2 && a.panic <= 0 && !a._threat.active) {
        const sx = panicSrcX / panickedSeen, sz = panicSrcZ / panickedSeen;
        const lat = computeReactLatency(a.res.id, a.phoneT > 0, a.chatT > 0);
        if (brav < 0.55) {
          queueThreat(a, 'contagion', sx, sz, lat, 0, 0, 3.6, 2.5, false);
        } else {
          const ang = Math.atan2(-(sx - a.x), -(sz - a.z)) - a.yaw;
          a.headTargetYaw = Math.max(-0.9, Math.min(0.9, Math.atan2(Math.sin(ang), Math.cos(ang))));
          a.headHoldT = 1.6;
          a.witnessState = 'observe';
          a.witnessT = 2.6;
        }
      }
    }
  }

  // ---- drawing (4 texture variants + per-instance aFade Bayer dither + aFaceUv expression) ----
  const VARIANT_PARTS = [0, 1, 4, 6]; // torso, head, armUpperL, armUpperR
  const VARIANT_PART_SET = new Set(VARIANT_PARTS);
  const PROP_KEYS = ['propCoffee', 'propBag', 'propPhone', 'propUmbrella'];
  let meshes = null, variantMeshes = null, propMeshes = null, bodyMats = null, headMats = null, shadowMat = null;
  let ownedGeos = [];
  const variantCounts = [0, 0, 0, 0];
  const propCounts = [0, 0, 0, 0];

  function makeInstancedPart(geoKey, mat, name, castShadow, hasFaceUv) {
    const geo = partGeometry(geoKey).clone();
    const fadeArr = new Float32Array(MAX_DRAWN);
    fadeArr.fill(1);
    const fadeAttr = new THREE.InstancedBufferAttribute(fadeArr, 1);
    geo.setAttribute('aFade', fadeAttr);
    let faceAttr = null;
    if (hasFaceUv) {
      const faceArr = new Float32Array(MAX_DRAWN * 2);
      faceAttr = new THREE.InstancedBufferAttribute(faceArr, 2);
      geo.setAttribute('aFaceUv', faceAttr);
    }
    ownedGeos.push(geo);
    const m = new THREE.InstancedMesh(geo, mat, MAX_DRAWN);
    m.setColorAt(0, _c.setRGB(1, 1, 1));
    m.count = 0;
    m.frustumCulled = false;
    if (castShadow) m.castShadow = true;
    m.name = name;
    m.userData.fadeAttr = fadeAttr;
    m.userData.faceAttr = faceAttr;
    scene.add(m);
    return m;
  }

  if (scene) {
    const P = registry.PSXPipeline;
    const makeM = (o) => {
      if (P && P.makePSXMaterial) return P.makePSXMaterial(o);
      const { instanceFade, instanceFaceUv, ...rest } = o;
      return new THREE.MeshLambertMaterial(rest);
    };
    bodyMats = [];
    headMats = [];
    for (let v = 0; v < VARIANT_COUNT; v++) {
      const atlas = getCharacterTexture(v);
      bodyMats.push(makeM(atlas ? { vertexColors: true, map: atlas, instanceFade: true } : { vertexColors: true, instanceFade: true }));
      headMats.push(makeM(atlas ? { vertexColors: true, map: atlas, instanceFade: true, instanceFaceUv: true } : { vertexColors: true, instanceFade: true, instanceFaceUv: true }));
    }
    shadowMat = makeM({ vertexColors: true, transparent: true, opacity: 0.56, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
    variantMeshes = VARIANT_PARTS.map(() => []);
    for (let vp = 0; vp < VARIANT_PARTS.length; vp++) {
      const pIdx = VARIANT_PARTS[vp];
      const part = PARTS[pIdx];
      const isHead = pIdx === 1;
      for (let v = 0; v < VARIANT_COUNT; v++) {
        variantMeshes[vp].push(makeInstancedPart(part.geo, isHead ? headMats[v] : bodyMats[v], 'people-' + part.name + '-v' + v, true, isHead));
      }
    }
    meshes = PARTS.map((part, idx) => {
      if (VARIANT_PART_SET.has(idx)) return null;
      if (part.tint === 'shadow') {
        const m = new THREE.InstancedMesh(partGeometry(part.geo), shadowMat, MAX_DRAWN);
        m.setColorAt(0, _c.setRGB(1, 1, 1));
        m.count = 0;
        m.frustumCulled = false;
        m.name = 'people-' + part.name;
        scene.add(m);
        return m;
      }
      return makeInstancedPart(part.geo, bodyMats[0], 'people-' + part.name, true, false);
    });
    propMeshes = PROP_KEYS.map((key) => makeInstancedPart(key, bodyMats[0], 'people-' + key, false, false));
  }
  const local = PARTS.map(() => new THREE.Matrix4());

  function render(px, pz) {
    if (!meshes) return;
    drawPairs.length = 0;
    let poolIdx = 0;
    for (const a of live.values()) {
      const d = Math.hypot(a.x - px, a.z - pz);
      if (d < DRAW + DRAW_HYSTERESIS) {
        let pair = drawPool[poolIdx++];
        if (!pair) drawPool.push((pair = { d: 0, effD: 0, a: null }));
        pair.d = d;
        // PROP-16: ±8 m hysteresis keeps boundary pedestrians from flickering at MAX_DRAWN
        pair.effD = prevDrawnSet.has(a.res.id) ? (d - DRAW_HYSTERESIS) : d;
        pair.a = a;
        if (d < DRAW || prevDrawnSet.has(a.res.id)) drawPairs.push(pair);
      }
    }
    drawPairs.sort((p, q) => p.effD - q.effD);
    const count = Math.min(MAX_DRAWN, drawPairs.length);
    drawn.length = count;
    currDrawnSet.clear();
    for (let v = 0; v < VARIANT_COUNT; v++) variantCounts[v] = 0;
    for (let k = 0; k < propCounts.length; k++) propCounts[k] = 0;

    for (let n = 0; n < count; n++) {
      const a = drawPairs[n].a;
      drawn[n] = a;
      currDrawnSet.add(a.res.id);
      const fallen = isIncapacitatedState(a.state) || a.down > 0;
      // PROP-15: Keep full human scale (NO Ant-Man scale shrink); fade is rendered via Bayer screen-door aFade!
      const visScale = a.look.scale;
      const instFade = Math.max(0, Math.min(1, a.fade));
      poseMod.look = a.look;

      const sb = !fallen && a.standBlend > 0.001 ? a.standBlend * a.standBlend * (3 - 2 * a.standBlend) : 0;
      const hasUmbrella = !fallen && sb <= 0 && a.umbrellaBlend > 0.25;
      const hasPhone = !fallen && sb <= 0 && !hasUmbrella && a.phoneT > 0;
      const hasCoffee = !fallen && sb <= 0 && !hasUmbrella && !hasPhone && a.res.carryProp === 'coffee' && a.panic <= 0 && !a.witnessState;
      const hasBag = !fallen && sb <= 0 && a.res.carryProp === 'bag' && a.panic <= 0;

      // PROP-19: Select facial expression UV offset per instance
      if (fallen) a.faceExpr = FACE_EXPR.CLOSED;
      else if (a.panic > 0 || a.startleT > 0 || a.evadeT > 0 || a.staggerT > 0 || a.witnessState === 'check_victim') a.faceExpr = FACE_EXPR.SCARED;
      else if (a.chatT > 0 || a.persistentPair) a.faceExpr = FACE_EXPR.SMILE;
      else a.faceExpr = FACE_EXPR.NEUTRAL;

      if (fallen) {
        const ragBlend = Math.min(1, a.fallTime * 4.5);
        const airH = Math.max(0, a.y - a.gy);
        poseMod.sit = 0; poseMod.headYaw = 0; poseMod.rain = 0; poseMod.limp = 0; poseMod.stagger = 0;
        poseMod.startle = 0; poseMod.crouch = 0; poseMod.crawl = 0; poseMod.tired = 0;
        poseMod.talk = 0; poseMod.talkPhase = 0; poseMod.phone = 0; poseMod.umbrella = 0; poseMod.coffee = 0; poseMod.bag = 0;
        poseMod.ragdoll = ragBlend;
        poseMod.ragdollSeed = a.res.id;
        poseMod.ragdollTime = a.fallTime;
        poseMod.idleTime = 0;
        poseParts(0, 0, local, poseMod);

        const baseY = a.inWater ? a.y : (airH > 0.05 ? (a.gy + airH) : Math.max(a.gy, a.torsoGy || a.gy));
        _e.set(a.tumblePitch, a.downYaw + Math.PI, a.tumbleRoll, 'YXZ');
        _q.setFromEuler(_e);
        if (!a.inWater && airH <= 0.12) {
          // PROP-10: True world-space surface normal alignment via setFromUnitVectors
          _sn.set(a.slopeNx || 0, a.slopeNy || 1, a.slopeNz || 0).normalize();
          _qSlope.setFromUnitVectors(_up, _sn);
          _q.premultiply(_qSlope);
        }
        _p.set(a.x, baseY + (a.inWater ? 0.12 : 0.18), a.z);
      } else if (sb > 0) {
        const fallYaw = a.downYaw + Math.PI;
        const dYaw = Math.atan2(Math.sin(fallYaw - a.yaw), Math.cos(fallYaw - a.yaw));
        _e.set(-Math.PI / 2 * sb, a.yaw + dYaw * sb, 0, 'YXZ');
        _q.setFromEuler(_e);
        _p.set(a.x, a.gy + 0.18 * sb, a.z);
        poseMod.sit = 0; poseMod.headYaw = 0; poseMod.rain = 0; poseMod.limp = 1 - sb; poseMod.stagger = 0;
        poseMod.startle = 0; poseMod.crouch = 0; poseMod.crawl = 0; poseMod.tired = 0;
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
        poseMod.limp = (a.state === 'injured_limp' || a.state === 'injured') ? 1 : 0;
        poseMod.crawl = a.state === 'crawling' ? 1 : 0;
        poseMod.stagger = a.staggerT > 0 ? Math.min(1, a.staggerT * 1.5) : 0;
        poseMod.startle = a.startleT > 0 ? Math.min(1, a.startleT * 8) : 0;
        poseMod.crouch = a.witnessState === 'check_victim' ? 1 : 0;
        poseMod.tired = 0;
        poseMod.talk = (a.chatT > 0 || a.witnessState === 'heckle') ? 1 : 0;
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

      const vId = a.look.variant != null ? a.look.variant : 0;
      const vn = variantCounts[vId]++;
      const uvOff = FACE_UV_OFFSETS[a.faceExpr] || FACE_UV_OFFSETS[0];
      for (let vp = 0; vp < VARIANT_PARTS.length; vp++) {
        const pIdx = VARIANT_PARTS[vp];
        const vm = variantMeshes[vp][vId];
        _m.multiplyMatrices(_root, local[pIdx]);
        vm.setMatrixAt(vn, _m);
        vm.setColorAt(vn, _c.setHex(a.look[PARTS[pIdx].tint]));
        vm.userData.fadeAttr.setX(vn, instFade);
        if (vm.userData.faceAttr) vm.userData.faceAttr.setXY(vn, uvOff[0], uvOff[1]);
      }

      for (let i = 0; i < SHADOW_PART_INDEX; i++) {
        const sm = meshes[i];
        if (!sm) continue;
        _m.multiplyMatrices(_root, local[i]);
        sm.setMatrixAt(n, _m);
        sm.setColorAt(n, _c.setHex(a.look[PARTS[i].tint]));
        sm.userData.fadeAttr.setX(n, instFade);
      }

      if (propMeshes) {
        if (hasUmbrella) {
          const pi = propCounts[3]++;
          _propE.set(-1.55, 0, 0, 'YXZ'); _propQ.setFromEuler(_propE);
          _propLocal.compose(_propP.set(0, -0.28, -0.02), _propQ, _propS.set(1, 1, 1));
          _m.multiplyMatrices(_root, local[7]).multiply(_propLocal);
          propMeshes[3].setMatrixAt(pi, _m);
          propMeshes[3].setColorAt(pi, _c.setHex(a.look.umbrella || 0x243048));
          propMeshes[3].userData.fadeAttr.setX(pi, instFade);
        } else if (hasPhone) {
          const pi = propCounts[2]++;
          _propE.set(-1.15, 0, 0, 'YXZ'); _propQ.setFromEuler(_propE);
          _propLocal.compose(_propP.set(0, -0.29, -0.04), _propQ, _propS.set(1, 1, 1));
          _m.multiplyMatrices(_root, local[7]).multiply(_propLocal);
          propMeshes[2].setMatrixAt(pi, _m);
          propMeshes[2].setColorAt(pi, _c.setHex(0xffffff));
          propMeshes[2].userData.fadeAttr.setX(pi, instFade);
        } else if (hasCoffee) {
          const pi = propCounts[0]++;
          _propE.set(-1.25, 0, 0, 'YXZ'); _propQ.setFromEuler(_propE);
          _propLocal.compose(_propP.set(0, -0.29, -0.03), _propQ, _propS.set(1, 1, 1));
          _m.multiplyMatrices(_root, local[7]).multiply(_propLocal);
          propMeshes[0].setMatrixAt(pi, _m);
          propMeshes[0].setColorAt(pi, _c.setHex(0xffffff));
          propMeshes[0].userData.fadeAttr.setX(pi, instFade);
        }
        if (hasBag) {
          const pi = propCounts[1]++;
          _propE.set(0, 0, 0, 'YXZ'); _propQ.setFromEuler(_propE);
          _propLocal.compose(_propP.set(-0.04, -0.29, 0), _propQ, _propS.set(1, 1, 1));
          _m.multiplyMatrices(_root, local[5]).multiply(_propLocal);
          propMeshes[1].setMatrixAt(pi, _m);
          propMeshes[1].setColorAt(pi, _c.setHex(a.look.bag || 0x5c4636));
          propMeshes[1].userData.fadeAttr.setX(pi, instFade);
        }
      }

      const airH = Math.max(0, a.y - a.gy);
      const airShrink = 1 / (1 + airH * 0.38);
      const shFade = instFade;
      if (fallen || sb > 0) {
        const ragBlend = fallen ? Math.min(1, a.fallTime * 4.5) : sb;
        const shOff = 0.65 * ragBlend * visScale;
        const shX = a.x + Math.sin(a.downYaw) * shOff;
        const shZ = a.z + Math.cos(a.downYaw) * shOff;
        _e.set(0, a.downYaw, 0, 'YXZ');
        _q.setFromEuler(_e);
        _p.set(shX, a.gy + 0.04, shZ);
        _s.set(visScale * (1.0 + 0.25 * ragBlend) * airShrink * shFade, 1, visScale * (1.0 + 1.15 * ragBlend) * airShrink * shFade);
        _m.compose(_p, _q, _s);
      } else {
        _e.set(0, a.yaw, 0, 'YXZ');
        _q.setFromEuler(_e);
        _p.set(a.x, a.gy + 0.04, a.z);
        _s.set(visScale * shFade, 1, visScale * shFade);
        _m.compose(_p, _q, _s);
      }
      meshes[SHADOW_PART_INDEX].setMatrixAt(n, _m);
      meshes[SHADOW_PART_INDEX].setColorAt(n, _c.setHex(a.look.shadow));
    }

    prevDrawnSet.clear();
    for (const id of currDrawnSet) prevDrawnSet.add(id);

    for (let vp = 0; vp < VARIANT_PARTS.length; vp++) {
      for (let v = 0; v < VARIANT_COUNT; v++) {
        const vm = variantMeshes[vp][v];
        vm.count = variantCounts[v];
        vm.instanceMatrix.needsUpdate = true;
        if (vm.instanceColor) vm.instanceColor.needsUpdate = true;
        vm.userData.fadeAttr.needsUpdate = true;
        if (vm.userData.faceAttr) vm.userData.faceAttr.needsUpdate = true;
      }
    }
    for (let i = 0; i < meshes.length; i++) {
      const sm = meshes[i];
      if (!sm) continue;
      sm.count = count;
      sm.instanceMatrix.needsUpdate = true;
      if (sm.instanceColor) sm.instanceColor.needsUpdate = true;
      if (sm.userData.fadeAttr) sm.userData.fadeAttr.needsUpdate = true;
    }
    if (propMeshes) {
      for (let k = 0; k < propMeshes.length; k++) {
        propMeshes[k].count = propCounts[k];
        propMeshes[k].instanceMatrix.needsUpdate = true;
        if (propMeshes[k].instanceColor) propMeshes[k].instanceColor.needsUpdate = true;
        propMeshes[k].userData.fadeAttr.needsUpdate = true;
      }
    }
  }

  let frame = 0;
  return {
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
        if (a.gone || (a.mode === 'rest' && a.down <= 0 && !isFallenState(a.state) && a.gyT > 0)) continue;
        const near = Math.abs(a.x - px) < 45 && Math.abs(a.z - pz) < 45 && Math.hypot(a.x - px, a.z - pz) < 45;
        if (near || (a.res.id + frame) % 3 === 0 || a.down > 0 || isFallenState(a.state)) {
          const giU = ground.getGroundInfo(a.x, a.z);
          if (a.down <= 0 && !isFallenState(a.state) && (isWater(giU) || giU.height < WATER_DRY_FLOOR)) {
            a.gy = Math.max(WATER_DRY_FLOOR, giU.height);
          } else {
            a.gy = giU.height;
          }
          a.gyT = 1;
        }
      }
      render(px, pz);
      return events;
    },
    setSignalTime(t) {
      if (Number.isFinite(t)) extSignalTime = t;
    },
    getSignalTime: () => (extSignalTime != null ? extSignalTime : simTime),
    /**
     * PROP-08: People standing, walking, staggering, OR fallen/incapacitated in the road
     * (zero-alloc scratch). Fallen victims carry `prone: true` so traffic stops 4 m ahead with hazards.
     */
    inRoad() {
      inRoadScratch.length = 0;
      let idx = 0;
      for (const a of live.values()) {
        if (a.gone) continue;
        const fallen = isFallenState(a.state) || a.down > 0;
        const onAsphalt = a.onRoad || (fallen && ground.getGroundInfo(a.x, a.z).surface === 'asphalt');
        if (onAsphalt) {
          let o = inRoadPool[idx];
          if (!o) { o = { x: 0, z: 0, prone: false }; inRoadPool[idx] = o; }
          o.x = a.x; o.z = a.z; o.prone = fallen;
          inRoadScratch.push(o);
          idx++;
        }
      }
      return inRoadScratch;
    },
    people: () => [...live.values()],
    drawnCount: () => drawn.length,
    incapacitatedCount: () => incapacitatedIds.size,
    reset() {
      live.clear();
      occupiedSeats.clear();
      incapacitatedIds.clear();
      prevDrawnSet.clear();
      currDrawnSet.clear();
      filled = false;
      candAt = null;
      simTime = 0;
    },
    dispose() {
      live.clear();
      occupiedSeats.clear();
      incapacitatedIds.clear();
      prevDrawnSet.clear();
      currDrawnSet.clear();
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
      for (let i = 0; i < ownedGeos.length; i++) ownedGeos[i].dispose();
      ownedGeos = [];
      if (bodyMats) { for (const mt of bodyMats) mt.dispose(); }
      if (headMats) { for (const mt of headMats) mt.dispose(); }
      if (shadowMat) shadowMat.dispose();
      meshes = null; variantMeshes = null; propMeshes = null; bodyMats = null; headMats = null; shadowMat = null;
    },
  };
}

function distToSeg(px, pz, ax, az, bx, bz) {
  const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz || 1;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l2));
  return Math.hypot(ax + dx * t - px, az + dz * t - pz);
}

export { CLOCK_RATE };
