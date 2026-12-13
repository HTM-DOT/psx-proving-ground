import { skyAt } from './daylight.js';
import * as THREE from 'three';
import { registry } from '../../registry.js';
import { PARTS, partGeometry, poseParts, lookFor, getCharacterTexture } from '../../game/character.js';
import { walkRoute, routeAt, residentsNear, daySchedule, stateAt, obstacleGrid, CLOCK_RATE, DAY } from './people.js';
import { streetscape, signalPhase, CURB } from './streetscape.js';
import { ROAD_LIFT } from './bucket.js';

// The people on the streets near the player. Every resident has a day (people.js); the few whose
// day puts them outdoors near the player are brought to life here as walkers that follow their
// route on the sidewalks, obey traffic signals and oncoming cars at crossings, steer smoothly
// around furniture with lookahead, react to horns/crashes/rain, sit naturally on benches and café
// chairs, jump away from fast cars, get knocked down on impact and enter/exit doors.
// Drawn with one InstancedMesh per articulated body part using the PSX 128x128 character atlas.

const HOME_RADIUS = 440; // residents whose home is this close may be about
const LIVE = 150; // people are simulated this close to the player
const POP_IN = 70; // and only appear from nowhere farther than this (doors are fine anywhere)
const DRAW = 110, MAX_DRAWN = 120, MAX_LIVE = 300;
const R = 0.3; // body radius
const RUN = 4.6;
const DOOR_WALK = 0.9; // metres walked through a doorway, in or out, behind the opened door
const SEP_CELL = 4; // 4x4 m spatial grid for O(N) pedestrian separation & social glances
const CHAT_R2 = 1.7 * 1.7; // two people this close on a sidewalk may stop for a word
const CHAT_CHANCE = 25; // percent of the pairs who meet that do (decided once per pair and day)
const CHAT_COOL = 45; // seconds before someone stops to chat again
const SAY_GAP = 2.5; // seconds between lines the player hears from the street
const BUMP_LINES = ['WATCH IT!', 'HEY, EXCUSE YOU!', 'OI! LOOK WHERE YOU ARE GOING', 'SORRY... OH, IT WAS YOU', 'DO YOU MIND?'];
const GREET_DAY = ['MORNING!', 'NICE DAY, HUH?', 'HELLO THERE', 'ALRIGHT?'];
const GREET_NIGHT = ['EVENING!', 'NIGHT, NEIGHBOUR', 'LATE ONE, EH?'];
const CHAT_LINES = ['...AND THEN THE BUS NEVER CAME', 'DID YOU HEAR ABOUT THE BAKERY?', 'SAME TIME TOMORROW?',
  'MY CAR IS IN THE SHOP AGAIN', 'THEY ARE DIGGING UP THE ROAD AGAIN', 'HOW IS YOUR MOTHER DOING?', 'YOU WILL NEVER GUESS WHO I SAW'];
const CHAT_RAIN = ['CAN YOU BELIEVE THIS RAIN?', 'FORGOT MY UMBRELLA AGAIN'];
const CHAT_POLICE = ['DID YOU SEE ALL THOSE POLICE CARS?', 'SOMEBODY TOOK A CAR, I HEARD'];
// in the rain most people put up an umbrella (the same people every time); the rest hurry along
// a car on fire: people keep their distance, stop and stare, and some call it in
export const FIRE_SEE = 16; // metres: close enough to stop and watch a burning car
export const FIRE_BACK = 7; // and this close they back away from it
export const BLAST_DOWN = 9; // an explosion knocks down whoever is this close
const FIRE_LINES = ['SOMEBODY CALL THE FIRE DEPARTMENT!', 'IS ANYONE STILL IN THERE?', 'GET BACK, IT COULD BLOW!',
  "I'M CALLING 911 RIGHT NOW", 'OH MY GOD, LOOK AT THAT', 'STAY BACK, EVERYBODY!'];
const UMBRELLA_COLORS = [0x1c1c22, 0x7a1d1d, 0x1d3a72, 0x2c5a2e, 0xa8822a, 0x55285f, 0x2a2a2a, 0x8a3a1a];
export const hasUmbrella = (a) => !a.stray && a.res.id % 10 < 6;
const pairHash = (i, j, day) => (Math.imul(i, 73856093) ^ Math.imul(j, 19349663) ^ Math.imul(day + 7, 83492791)) >>> 0;
const STRAY_ID = 2e9; // ids for people who aren't living a resident's day (a driver the player pulled out)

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
  const schedules = new Map(); // resident id -> day -> {day, acts, routes}
  const live = new Map(); // resident id -> agent
  const obstacles = obstacleGrid(region);
  let candidates = [], candAt = null, evalTimer = 0, filled = false;
  let simTime = 0;
  const openDoors = new Map(); // door id -> {d, t}: doors standing open while someone goes through
  const openDoor = (d, t) => { const o = openDoors.get(d.id); if (o) o.t = Math.max(o.t, t); else openDoors.set(d.id, { d, t }); };

  // reusable scratch containers for zero-allocation hot loop
  const activeList = [];
  const drawPairs = [];
  const drawn = [];
  const sepGrid = new Map();
  const poseMod = { sit: 0, headYaw: 0, talk: 0, talkT: 0, phone: 0 };

  function schedule(res, day) {
    let e = schedules.get(res.id);
    if (!e) { e = new Map(); schedules.set(res.id, e); }
    let s = e.get(day);
    if (!s) {
      s = { day, acts: daySchedule(region, res, day), routes: [] };
      e.set(day, s);
      for (const d of e.keys()) if (d < day - 1 || d > day + 1) e.delete(d);
    }
    return s;
  }
  /**
   * Which day's plan a resident is living at this minute, and where in it: today's, unless last
   * night's is still going on (out past midnight, or on a night shift until morning).
   */
  function current(res, minute) {
    const day = Math.floor(minute / DAY), m = minute - day * DAY;
    if (m < 8 * 60) {
      const p = schedule(res, day - 1), acts = p.acts;
      if (acts.length > 1 && acts[acts.length - 2].until > DAY - 90 && m + DAY < acts[acts.length - 1].until) return { s: p, st: stateAt(acts, m + DAY) };
    }
    const s = schedule(res, day);
    return { s, st: stateAt(s.acts, m) };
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

  /** Where a resting person sits or stands at a spot, and which way they face. */
  function seat(res, place) {
    if (place.spot === 'bench') {
      const u = (res.id % 2 ? 0.42 : -0.42), y = place.face;
      return { x: place.x + Math.cos(y) * u + Math.sin(y) * 0.58, z: place.z + Math.sin(y) * u - Math.cos(y) * 0.58, yaw: Math.PI - y, sit: 1 };
    }
    if (place.spot === 'cafeTable') {
      const y = place.face, c = Math.cos(y), s = Math.sin(y);
      return { x: place.x - c * 0.53, z: place.z - s * 0.53, yaw: Math.atan2(c, s), sit: 1 };
    }
    const u = ((res.id * 0.37) % 1 - 0.5) * 3, y = place.face;
    return { x: place.x + Math.cos(y) * u, z: place.z + Math.sin(y) * u, yaw: Math.PI - y + (((res.id * 0.71) % 1) - 0.5) * 0.8, sit: 0 };
  }

  function spawn(res, s, k, walked) {
    const acts = s.acts, act = acts[k];
    const look = lookFor(res.look);
    const a = { res, s, k, look, x: 0, z: 0, y: 0, yaw: 0, headYaw: 0, speed: 0, phase: (res.id * 1.7) % 6.28, mode: 'walk', dist: 0, route: null, sit: 0, sitT: 0, down: 0, downYaw: 0, vx: 0, vz: 0, panic: 0, dodge: 0, wait: 0, gy: 0, gyT: 0, onRoad: false, seat: null, chat: 0, chatWith: null, chatCool: 0, sayCool: 0, greeted: false, talk: 0, heard: false, umb: 0, gawk: 0, phone: 0, fireSaid: false };
    if (k === 0 || walked === Infinity) return null;
    const r = route(res, s, k);
    const d = walked * res.speed;
    const from = acts[k - 1].place;
    if (r && d < 0.6 && from.door) {
      // just leaving: start behind the door and step out through it
      const dr = from.door;
      a.route = r; a.dist = 0; a.mode = 'door'; a.door = dr; a.doorOut = true; a.doorT = DOOR_WALK / 1.15;
      a.x = dr.x - dr.nx * DOOR_WALK; a.z = dr.z - dr.nz * DOOR_WALK; a.yaw = Math.atan2(-dr.nx, -dr.nz); a.speed = 1.15;
      openDoor(dr, a.doorT + 0.7);
    } else if (r && d < r.len) {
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
    const day = Math.floor(minute / DAY);
    let budget = filled ? 120 : 3000;
    for (const res of candidates) {
      if (live.has(res.id)) continue;
      if (live.size >= MAX_LIVE) break;
      if (budget <= 0) break;
      const known = schedules.get(res.id);
      if (!known || !known.has(day)) budget -= 1;
      const { s, st } = current(res, minute);
      if (st.k === 0 || st.walked === Infinity) continue;
      const from = s.acts[st.k - 1].place, to = s.acts[st.k].place;
      if (distToSeg(px, pz, from.x, from.z, to.x, to.z) > LIVE + 60) continue;
      if (s.routes[st.k] === undefined) budget -= 2;
      const a = spawn(res, s, st.k, st.walked);
      if (!a) continue;
      const d = Math.hypot(a.x - px, a.z - pz);
      if (d > LIVE) continue;
      const justOut = (a.mode === 'walk' || a.mode === 'door') && a.dist < 1.2;
      const inFront = ((a.x - px) * camFx + (a.z - pz) * camFz) > -10;
      if (filled && !justOut && d < POP_IN && inFront) continue;
      live.set(res.id, a);
    }
    for (const [id, a] of live) if (Math.hypot(a.x - px, a.z - pz) > LIVE + 25) live.delete(id);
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
    // crosswalk runs along (dx, dz); vehicles crossing it travel perpendicular (-dz, dx)
    const cdx = nextPt.x - prevPt.x, cdz = nextPt.z - prevPt.z;
    const carPhase = signalPhase(nodeId, simTime, -cdz, cdx);
    return carPhase !== 'red';
  }

  const events = [];
  let strays = 0;
  let curWalker = null, curEnv = null, sayGap = 0, said = 0;
  /** A line the player hears from the street. */
  function say(text, x, z, kind) {
    if (sayGap > 0) return false;
    sayGap = SAY_GAP; said++;
    events.push({ type: 'say', text, x, z, kind });
    return true;
  }

  /** Cars: dodge the ones heading for you, get knocked down by the ones that hit you, glance at nearby traffic. */
  function react(a, cars, env) {
    let wantHead = 0;
    if (env && env.horn) {
      const hdx = env.horn.x - a.x, hdz = env.horn.z - a.z, hd = Math.hypot(hdx, hdz);
      if (hd < 18) {
        const ang = Math.atan2(-hdx, -hdz) - a.yaw;
        wantHead = Math.max(-0.85, Math.min(0.85, Math.atan2(Math.sin(ang), Math.cos(ang))));
        if (a.onRoad || hd < 9) a.panic = Math.max(a.panic, 3.0);
      }
    }
    if (env && env.crash) {
      const cdx = env.crash.x - a.x, cdz = env.crash.z - a.z, cd = Math.hypot(cdx, cdz);
      if (cd < (env.crash.r || 22)) {
        a.panic = Math.max(a.panic, 4.0);
        if (a.mode === 'rest') a.restLeft = true;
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
        if (v > 3.5 && a.down <= 0) {
          a.down = 3.4; a.downYaw = Math.atan2(c.vx, c.vz);
          const dl = Math.hypot(dx, dz) || 1;
          a.vx = c.vx * 0.75 + (dx / dl) * 1.5; a.vz = c.vz * 0.75 + (dz / dl) * 1.5;
          a.panic = 0;
          if (a.mode === 'rest') a.restLeft = true;
          events.push({ type: 'hit', speed: v, x: a.x, z: a.z, player: !!c.player });
        } else {
          const ex = c.hw + R - Math.abs(lx), ez = c.hl + R - Math.abs(lz);
          if (ex < ez) { const s = Math.sign(lx) || 1; a.x += co * s * ex; a.z -= si * s * ex; } else { const s = Math.sign(lz) || 1; a.x += si * s * ez; a.z += co * s * ez; }
        }
        continue;
      }
      if (v > 3 && Math.abs(dx) < 10 && Math.abs(dz) < 10 && wantHead === 0) {
        const ang = Math.atan2(dx, dz) - a.yaw;
        wantHead = Math.max(-0.7, Math.min(0.7, Math.atan2(Math.sin(ang), Math.cos(ang))));
      }
      if (v < 4 || a.dodge > 0 || a.down > 0) continue;
      const t = (dx * c.vx + dz * c.vz) / (v * v);
      if (t < 0 || t > 1.4) continue;
      const cx = dx - c.vx * t, cz = dz - c.vz * t, miss = Math.hypot(cx, cz);
      if (miss > c.hw + 1.4) continue;
      const sx = -c.vz / v, sz = c.vx / v, side = cx * sx + cz * sz >= 0 ? 1 : -1;
      a.vx = sx * side * 5; a.vz = sz * side * 5; a.dodge = 0.45; a.panic = 5;
      if (a.mode === 'rest') a.restLeft = true;
    }
    if (wantHead === 0 && curWalker && a.panic <= 0) {
      // people look at you as you walk past them
      const wdx = curWalker.x - a.x, wdz = curWalker.z - a.z;
      if (wdx * wdx + wdz * wdz < 4.5 * 4.5) {
        const ang = Math.atan2(-wdx, -wdz) - a.yaw, rel = Math.atan2(Math.sin(ang), Math.cos(ang));
        if (Math.abs(rel) < 1.6) wantHead = Math.max(-0.9, Math.min(0.9, rel));
      }
    }
    a.headYaw += (wantHead - a.headYaw) * 0.2;
  }

  /** Stopped for a word (with someone they met, or turned to the player who bumped them). */
  function stepChat(a, dt, cars, env) {
    const b = a.chatWith;
    a.chat -= dt;
    if (a.panic > 0 || (b && (b.gone || b.down > 0 || b.panic > 0 || b.chatWith !== a || live.get(b.res.id) !== b))) a.chat = 0;
    a.speed = Math.max(0, a.speed - dt * 6);
    a.phase += dt * a.speed * 4.4;
    const fx = b ? b.x : a.faceX, fz = b ? b.z : a.faceZ;
    if (fx != null) {
      let d = Math.atan2(-(fx - a.x), -(fz - a.z)) - a.yaw; d = Math.atan2(Math.sin(d), Math.cos(d));
      a.yaw += d * Math.min(1, dt * 5);
    }
    settle(a);
    react(a, cars, env);
    // a little nod and turn of the head as they talk
    if (b && a.panic <= 0) a.headYaw = Math.sin(simTime * 2.1 + a.res.id) * 0.16;
    // they take turns: one talks with their hands while the other listens
    const turn = b && a.panic <= 0 && (Math.floor((simTime + ((a.res.id + b.res.id) % 7)) / 2.4) + (a.res.id < b.res.id ? 0 : 1)) % 2 === 0;
    a.talk += ((turn ? 1 : 0) - a.talk) * Math.min(1, dt * 5);
    if (turn && !a.heard && curWalker && Math.hypot(curWalker.x - a.x, curWalker.z - a.z) < 6) {
      // you catch a bit of what they are saying as you go by
      const lines = curEnv && curEnv.wanted > 0 ? CHAT_POLICE : curEnv && curEnv.rain ? CHAT_RAIN : CHAT_LINES;
      if (say(lines[(a.res.id + b.res.id) % lines.length], a.x, a.z, 'chat')) a.heard = b.heard = true;
    }
    if (a.chat <= 0) { a.chat = 0; a.chatWith = null; a.chatCool = CHAT_COOL; a.talk = 0; }
  }

  /** The player on foot, right next to someone: bumped into them, or passing close enough to say hello. */
  function meetPlayer(a, walker, minute) {
    if (a.panic > 0 || a.down > 0) return;
    const dx = a.x - walker.x, dz = a.z - walker.z, d = Math.hypot(dx, dz);
    if (d < R + 0.45) {
      if (a.sayCool > 0) return;
      a.sayCool = 10;
      // they stop, turn round to you and say something
      a.chat = 1.6; a.chatWith = null; a.faceX = walker.x; a.faceZ = walker.z;
      say(BUMP_LINES[(a.res.id + said) % BUMP_LINES.length], a.x, a.z, 'bump');
    } else if (d < 2.4 && !a.greeted && !a.stray && a.res.id % 10 < 3) {
      a.greeted = true;
      const h = (minute % DAY) / 60, night = h < 6 || h >= 19;
      const lines = night ? GREET_NIGHT : GREET_DAY;
      say(lines[a.res.id % lines.length], a.x, a.z, 'greet');
    }
  }

  /** Predictive lookahead steering around sidewalk furniture so agents curve smoothly instead of snagging. */
  function lookaheadSteer(a, tx, tz) {
    const list = obstacles.near(a.x + tx * 1.1, a.z + tz * 1.1);
    if (!list) return [tx, tz];
    let sx = 0, sz = 0;
    for (let i = 0; i < list.length; i++) {
      const o = list[i];
      const dx = o.x - a.x, dz = o.z - a.z;
      const along = dx * tx + dz * tz;
      if (along < -0.1 || along > 2.2) continue;
      const lat = dx * -tz + dz * tx; // + on left of travel
      const clearance = o.r + R + 0.35;
      if (Math.abs(lat) < clearance) {
        const push = (clearance - Math.abs(lat)) / clearance;
        const side = lat >= 0 ? -1 : 1; // steer opposite to obstacle side
        sx += -tz * side * push * 0.85;
        sz += tx * side * push * 0.85;
      }
    }
    if (sx === 0 && sz === 0) return [tx, tz];
    const rx = tx + sx, rz = tz + sz, rl = Math.hypot(rx, rz) || 1;
    return [rx / rl, rz / rl];
  }

  /** A car blowing up: knocked flat close to it, running for it farther off. */
  function blastHit(a, env) {
    const bdx = a.x - env.blast.x, bdz = a.z - env.blast.z, bd = Math.hypot(bdx, bdz);
    if (bd < BLAST_DOWN) {
      // thrown off their feet, away from the blast
      const l = bd || 1, f = 6 * (1 - bd / BLAST_DOWN) + 2;
      a.down = 3.4; a.downYaw = Math.atan2(bdx, bdz); a.vx = bdx / l * f; a.vz = bdz / l * f;
      a.panic = 0; a.chat = 0; a.gawk = 0; a.startle = 0;
      if (a.mode === 'rest') a.restLeft = true;
    } else if (bd < 40) { a.panic = Math.max(a.panic, 6); a.gawk = 0; if (a.mode === 'rest') a.restLeft = true; }
  }

  /**
   * A car burning nearby: too close and they back off; ahead of them (or close) they stop at a
   * safe distance, turn to watch, and a few get on the phone to call it in. True while watching.
   */
  function watchFire(a, dt, cars, env) {
    const fires = env && env.fires;
    if (!fires || !fires.length || a.stray || a.mode === 'door') { a.gawk = 0; return false; }
    let f = null, d = Infinity;
    for (let i = 0; i < fires.length; i++) { const dd = Math.hypot(fires[i].x - a.x, fires[i].z - a.z); if (dd < d) { d = dd; f = fires[i]; } }
    if (d > FIRE_SEE) { a.gawk = 0; return false; }
    const dx = f.x - a.x, dz = f.z - a.z;
    if (a.mode === 'rest') { a.restLeft = true; return false; } // up off the bench: they won't sit by a fire
    if (d < FIRE_BACK) {
      // even running, nobody goes past a burning car close enough to touch it
      const l = d || 1;
      a.vx = -dx / l * RUN; a.vz = -dz / l * RUN; a.dodge = 0.35; a.chat = 0; a.chatWith = null;
      return true;
    }
    if (a.panic > 0) { a.gawk = 0; return false; }
    if (a.onRoad) return false; // finish crossing first
    // walking away from it: a look over the shoulder, and on they go
    const ahead = (-Math.sin(a.yaw)) * dx + (-Math.cos(a.yaw)) * dz;
    if (a.gawk <= 0 && ahead < 0 && d > 10) {
      const ang = Math.atan2(-dx, -dz) - a.yaw;
      a.headYaw += (Math.max(-1, Math.min(1, Math.atan2(Math.sin(ang), Math.cos(ang)))) - a.headYaw) * 0.1;
      return false;
    }
    a.gawk += dt; a.chat = 0; a.chatWith = null; a.talk = 0;
    a.speed = Math.max(0, a.speed - dt * 5);
    a.phase += dt * a.speed * 4.4;
    let t = Math.atan2(-dx, -dz) - a.yaw; t = Math.atan2(Math.sin(t), Math.cos(t));
    a.yaw += t * Math.min(1, dt * 3);
    a.headYaw *= 0.9;
    // one in three gets their phone out
    a.phone += ((a.res.id % 3 === 0 && a.gawk > 1.5 ? 1 : 0) - a.phone) * Math.min(1, dt * 4);
    if (!a.fireSaid && a.gawk > 1 && curWalker && Math.hypot(curWalker.x - a.x, curWalker.z - a.z) < 12) {
      if (say(FIRE_LINES[(a.res.id + said) % FIRE_LINES.length], a.x, a.z, 'fire')) a.fireSaid = true;
    }
    settle(a);
    react(a, cars, env);
    return true;
  }

  function stepAgent(a, dt, minute, cars, walker, env) {
    a.dodge = Math.max(0, a.dodge - dt);
    a.panic = Math.max(0, a.panic - dt);
    a.chatCool = Math.max(0, a.chatCool - dt);
    a.sayCool = Math.max(0, a.sayCool - dt);
    const rain = !!(env && env.rain);
    if (env && env.blast && a.down <= 0 && a.mode !== 'door') blastHit(a, env);
    if (a.down > 0) {
      a.down -= dt;
      a.x += a.vx * dt; a.z += a.vz * dt;
      const f = Math.exp(-dt * 3.2); a.vx *= f; a.vz *= f;
      if (a.down <= 0) { a.panic = 4; a.vx = a.vz = 0; }
      return;
    }
    if (a.startle > 0) {
      // a driver just pulled out of their car: stands there, turned to the thief, then runs
      a.startle -= dt; a.speed = 0;
      if (a.faceX != null) {
        let d = Math.atan2(-(a.faceX - a.x), -(a.faceZ - a.z)) - a.yaw; d = Math.atan2(Math.sin(d), Math.cos(d));
        a.yaw += d * Math.min(1, dt * 6);
      }
      if (a.startle <= 0) a.panic = 7;
      settle(a);
      react(a, cars, env);
      return;
    }
    if (a.mode === 'door') {
      // through a doorway: straight along the door's normal, out to the step or in out of sight
      const dr = a.door, sg = a.doorOut ? 1 : -1;
      a.x += dr.nx * sg * a.speed * dt; a.z += dr.nz * sg * a.speed * dt;
      a.phase += dt * a.speed * 4.4;
      a.doorT -= dt;
      if (a.doorT <= 0) {
        if (!a.doorOut) { a.gone = true; return; }
        a.mode = 'walk'; a.door = null;
      }
      return;
    }
    if (a.dodge > 0) { a.x += a.vx * dt; a.z += a.vz * dt; a.speed = 5; a.phase += dt * 11; react(a, cars, env); return; }
    if (watchFire(a, dt, cars, env)) return;
    a.phone = Math.max(0, a.phone - dt * 3);
    const acts = a.s.acts, act = acts[a.k], m = minute - a.s.day * DAY;
    if (a.mode === 'rest') {
      a.sit += ((a.seat ? a.seat.sit : 0) - a.sit) * Math.min(1, dt * 4);
      a.speed = 0;
      if (a.stray) { a.restLeft = false; a.yaw += (a.seat.yaw - a.yaw) * Math.min(1, dt * 3); react(a, cars, env); return; }
      if (m >= act.until || a.restLeft || (rain && act.stay === 'sit')) {
        if (a.k + 1 >= acts.length) { a.gone = true; return; }
        a.k++;
        a.route = route(a.res, a.s, a.k);
        a.dist = 0; a.mode = 'walk'; a.restLeft = false;
        if (!a.route) { a.gone = true; return; }
      }
      react(a, cars, env);
      return;
    }
    a.sit = Math.max(0, a.sit - dt * 3);
    if (a.chat > 0) { stepChat(a, dt, cars, env); if (walker) meetPlayer(a, walker, minute); return; }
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
          // subtle look left/right while waiting at curb
          a.headYaw = Math.sin(a.wait * 1.4 + a.res.id) * 0.45;
          settle(a);
          react(a, cars, env);
          return;
        }
      }
    }
    if (!segCross) a.wait = 0;
    a.onRoad = !!segCross;
    const baseSpeed = a.panic > 0 ? RUN : a.res.speed * (rain && !(a.umb > 0.5) ? 1.3 : 1);
    const want = baseSpeed * (a.onRoad ? 1.35 : 1);
    a.speed += Math.max(-6 * dt, Math.min(3 * dt, want - a.speed));
    const target = routeAt(r, Math.min(r.len, a.dist + 1.6));
    let tx = target.x - a.x, tz = target.z - a.z;
    const tl = Math.hypot(tx, tz);
    if (tl > 0.01) { tx /= tl; tz /= tl; }
    if (!a.onRoad) { const st = lookaheadSteer(a, tx, tz); tx = st[0]; tz = st[1]; }
    a.x += tx * a.speed * dt; a.z += tz * a.speed * dt;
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
      meetPlayer(a, walker, minute);
    }
    react(a, cars, env);
    const inDoor = act.stay === 'inside' ? act.place.door : null;
    if (inDoor) {
      // the door opens as they come up to it; at the step they walk on in through it
      const dd = Math.hypot(a.x - inDoor.x, a.z - inDoor.z);
      if (dd < 2.2) openDoor(inDoor, 0.8);
      if (dd < 0.55 || r.len - a.dist < 0.35) {
        const t = (a.x - inDoor.x) * inDoor.nx + (a.z - inDoor.z) * inDoor.nz;
        a.mode = 'door'; a.door = inDoor; a.doorOut = false; a.speed = Math.max(0.9, Math.min(1.4, a.speed));
        a.doorT = (Math.max(0, t) + DOOR_WALK) / a.speed; a.yaw = Math.atan2(inDoor.nx, inDoor.nz);
        openDoor(inDoor, a.doorT + 0.8);
        return;
      }
    }
    if (r.len - a.dist < 0.35) {
      if (act.stay === 'inside') { a.gone = true; return; }
      // a driver who lost their car stops at the end of their run and stares back at the street
      a.mode = 'rest'; a.seat = a.stray ? { x: a.x, z: a.z, yaw: a.yaw + Math.PI, sit: 0 } : seat(a.res, act.place);
    }
    if (a.mode === 'rest' && a.seat) {
      a.x += (a.seat.x - a.x) * Math.min(1, dt * 5); a.z += (a.seat.z - a.z) * Math.min(1, dt * 5);
      a.yaw = a.seat.yaw;
    }
  }

  /** Step around street furniture. */
  function settle(a) {
    const list = obstacles.near(a.x, a.z);
    if (!list) return;
    for (let i = 0; i < list.length; i++) {
      const o = list[i];
      const dx = a.x - o.x, dz = a.z - o.z, rr = o.r + R, d2 = dx * dx + dz * dz;
      if (d2 >= rr * rr || d2 < 1e-6) continue;
      const d = Math.sqrt(d2), pen = rr - d;
      a.x += (dx / d) * pen; a.z += (dz / d) * pen;
    }
  }

  const canChat = (a) => a.mode === 'walk' && !a.stray && !a.onRoad && a.wait <= 0 && a.panic <= 0 && a.down <= 0
    && a.dodge <= 0 && !(a.startle > 0) && a.chat <= 0 && a.chatCool <= 0 && a.dist > 3 && a.route && a.route.len - a.dist > 6;
  function startChat(a, b) {
    const t = 4 + (pairHash(b.res.id, a.res.id, 0) % 5);
    a.chat = b.chat = t; a.chatWith = b; b.chatWith = a;
    a.heard = b.heard = false;
  }

  /** O(N) spatial-grid (4x4 m) separation & subtle social glances between nearby pedestrians. */
  function separate(list) {
    for (const cell of sepGrid.values()) cell.length = 0;
    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      if (a.down > 0) continue;
      const gx = Math.floor(a.x / SEP_CELL), gz = Math.floor(a.z / SEP_CELL);
      const k = (gx + 4096) * 8192 + (gz + 4096);
      let cell = sepGrid.get(k);
      if (!cell) sepGrid.set(k, (cell = []));
      cell.push(a);
    }
    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      if (a.mode === 'rest' || a.down > 0) continue;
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
            // brief social glance toward a nearby pedestrian
            const ang = Math.atan2(-dx, -dz) - a.yaw;
            const rel = Math.atan2(Math.sin(ang), Math.cos(ang));
            if (Math.abs(rel) < 0.9) a.headYaw = rel * 0.4;
          }
          // two people who know each other stop for a word (the same pairs, day after day)
          if (d2 < CHAT_R2 && a.res.id < b.res.id && canChat(a) && canChat(b)
            && pairHash(a.res.id, b.res.id, a.s.day) % 100 < CHAT_CHANCE) startChat(a, b);
        }
      }
    }
  }

  // ---- drawing ------------------------------------------------------------------------------
  let meshes = null, bodyMat = null, shadowMat = null;
  if (scene) {
    const P = registry.PSXPipeline;
    const atlas = getCharacterTexture();
    const makeM = (o) => (P && P.makePSXMaterial ? P.makePSXMaterial(o) : new THREE.MeshLambertMaterial(o));
    bodyMat = makeM(atlas ? { vertexColors: true, map: atlas } : { vertexColors: true });
    shadowMat = makeM({ vertexColors: true, transparent: true, opacity: 0.56, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
    meshes = PARTS.map((part) => {
      const m = new THREE.InstancedMesh(partGeometry(part.geo), part.tint === 'shadow' ? shadowMat : bodyMat, MAX_DRAWN);
      m.setColorAt(0, _c.setRGB(1, 1, 1));
      m.count = 0;
      m.frustumCulled = false;
      m.name = 'people-' + part.name;
      scene.add(m);
      return m;
    });
  }
  const local = PARTS.map(() => new THREE.Matrix4());
  let canopy = null, stick = null, umbMat = null, stickMat = null;
  if (scene) {
    const P = registry.PSXPipeline;
    const makeM = (o) => (P && P.makePSXMaterial ? P.makePSXMaterial(o) : new THREE.MeshLambertMaterial(o));
    umbMat = makeM({ side: THREE.DoubleSide, flatShading: true });
    stickMat = makeM({ color: 0x2a2622 });
    canopy = new THREE.InstancedMesh(new THREE.ConeGeometry(0.62, 0.3, 8, 1, true), umbMat, MAX_DRAWN);
    canopy.setColorAt(0, _c.setRGB(1, 1, 1));
    stick = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.018, 0.018, 0.95, 4), stickMat, MAX_DRAWN);
    for (const m of [canopy, stick]) { m.count = 0; m.frustumCulled = false; scene.add(m); }
    canopy.name = 'people-umbrella'; stick.name = 'people-umbrella-stick';
  }
  const _u = new THREE.Matrix4(), _uo = new THREE.Matrix4();

  // an open door is its doorway gone dark (by day) or lit from inside (at night), in front of the
  // painted door, for as long as someone is passing through
  const doorPool = [];
  const doorMat = scene ? new THREE.MeshBasicMaterial({ color: 0x241e1a }) : null;
  const doorGeo = scene ? new THREE.PlaneGeometry(1, 1) : null;
  const doorShape = (d) => d.use === 'shop' ? { hw: 0.9, h: 2.5, out: 0.1, lift: ROAD_LIFT + CURB }
    : d.building && d.building.kind === 'house' ? { hw: 0.5, h: 2.1, out: 0.12, lift: 0.35 }
      : { hw: 0.9, h: 2.6, out: 0.09, lift: ROAD_LIFT + CURB };
  function drawDoors(px, pz, dt, minute) {
    let n = 0;
    if (doorMat) {
      // the light inside only shows once it is dark out, the same dark the sky is
      const k = skyAt(minute).dark;
      doorMat.color.setRGB(0.14 + (0.74 - 0.14) * k, 0.12 + (0.56 - 0.12) * k, 0.1 + (0.33 - 0.1) * k);
    }
    for (const [id, o] of openDoors) {
      o.t -= dt;
      if (o.t <= 0) { openDoors.delete(id); continue; }
      if (!scene || n >= 12 || Math.hypot(o.d.x - px, o.d.z - pz) > DRAW) continue;
      if (!doorPool[n]) { const mm = new THREE.Mesh(doorGeo, doorMat); mm.name = 'open-door'; scene.add(mm); doorPool.push(mm); }
      const mesh = doorPool[n++], d = o.d, sh = o.sh || (o.sh = doorShape(d));
      if (o.gy == null) o.gy = ground.getGroundInfo(d.x + d.nx * 0.6, d.z + d.nz * 0.6).height + sh.lift;
      mesh.position.set(d.x + d.nx * sh.out, o.gy + sh.h / 2, d.z + d.nz * sh.out);
      mesh.rotation.set(0, Math.atan2(d.nx, d.nz), 0);
      mesh.scale.set(sh.hw * 2, sh.h, 1);
      mesh.visible = true;
    }
    for (let k = n; k < doorPool.length; k++) doorPool[k].visible = false;
  }

  /** Height of a house's porch deck or step under someone near its front door, else 0. */
  function porchLift(a) {
    const acts = a.s.acts;
    for (const p of [acts[a.k] && acts[a.k].place, a.k > 0 && acts[a.k - 1].place]) {
      const d = p && p.door;
      if (!d || !d.building || d.building.kind !== 'house') continue;
      const dx = a.x - d.x, dz = a.z - d.z, t = dx * d.nx + dz * d.nz, u = Math.abs(dx * d.nz - dz * d.nx);
      if (u > 1.3 || t < -1.2 || t > 2.0) continue;
      return t < 1.5 ? 0.35 : 0.17;
    }
    return 0;
  }

  function render(px, pz) {
    if (!meshes) return;
    drawPairs.length = 0;
    for (const a of live.values()) {
      const d = Math.hypot(a.x - px, a.z - pz);
      if (d < DRAW) drawPairs.push([d, a]);
    }
    drawPairs.sort((p, q) => p[0] - q[0]);
    const count = Math.min(MAX_DRAWN, drawPairs.length);
    drawn.length = count;
    for (let n = 0; n < count; n++) {
      const a = drawPairs[n][1];
      drawn[n] = a;
      if (a.down > 0) {
        _e.set(-Math.PI / 2 * Math.min(1, (3.4 - a.down) * 5), a.downYaw + Math.PI, 0, 'YXZ');
        _p.set(a.x, a.gy + 0.18, a.z);
        poseParts(0, 0, local);
      } else {
        _e.set(0, a.yaw, 0, 'YXZ');
        _p.set(a.x, a.gy + (a.sit > 0.5 ? 0.04 : 0) + porchLift(a), a.z);
        const amp = Math.min(1, (a.speed / 5.2) * 1.6);
        poseMod.sit = a.sit;
        poseMod.headYaw = a.headYaw || 0;
        poseMod.talk = Math.max(a.talk || 0, (a.umb || 0) * 0.75); // an umbrella is held up like this
        poseMod.phone = a.phone || 0;
        poseMod.talkT = a.talk > 0.05 ? simTime + a.res.id : 0; // an umbrella is held still
        poseParts(a.speed > 0.05 ? a.phase : 0, amp, local, poseMod);
      }
      _q.setFromEuler(_e);
      _root.compose(_p, _q, _s.setScalar(a.look.scale));
      for (let i = 0; i < PARTS.length; i++) {
        _m.multiplyMatrices(_root, local[i]);
        meshes[i].setMatrixAt(n, _m);
        meshes[i].setColorAt(n, _c.setHex(a.look[PARTS[i].tint]));
      }
    }
    if (canopy) {
      let u = 0;
      for (let n = 0; n < count; n++) {
        const a = drawn[n];
        if (!(a.umb > 0.02) || a.down > 0) continue;
        _e.set(0, a.yaw, 0, 'YXZ'); _q.setFromEuler(_e);
        _p.set(a.x, a.gy + porchLift(a), a.z);
        _root.compose(_p, _q, _s.setScalar(a.look.scale));
        // held in the right hand, the canopy over the head; it opens out from closed
        _uo.makeTranslation(0.16, 1.62 + 0.34 * a.umb, -0.2).multiply(_u.makeScale(0.15 + 0.85 * a.umb, 0.5 + 0.5 * a.umb, 0.15 + 0.85 * a.umb));
        canopy.setMatrixAt(u, _m.multiplyMatrices(_root, _uo));
        canopy.setColorAt(u, _c.setHex(UMBRELLA_COLORS[a.res.id % UMBRELLA_COLORS.length]));
        stick.setMatrixAt(u, _m.multiplyMatrices(_root, _uo.makeTranslation(0.16, 1.15 + 0.34 * a.umb, -0.2)));
        u++;
      }
      canopy.count = stick.count = u;
      canopy.instanceMatrix.needsUpdate = stick.instanceMatrix.needsUpdate = true;
      if (canopy.instanceColor) canopy.instanceColor.needsUpdate = true;
    }
    for (let i = 0; i < meshes.length; i++) {
      meshes[i].count = count;
      meshes[i].instanceMatrix.needsUpdate = true;
      if (meshes[i].instanceColor) meshes[i].instanceColor.needsUpdate = true;
    }
  }

  let frame = 0;
  /**
   * Who is behind a door at this minute: residents whose day has them arrived there (at home, at
   * work, eating, visiting a friend), each with why they are there. Nobody still on their way in.
   */
  function insideAt(door, minute) {
    const out = [];
    const isHere = (p) => p.door ? p.door.id === door.id : Math.hypot(p.x - door.x, p.z - door.z) < 0.5;
    for (const res of residentsNear(region, door.x, door.z, HOME_RADIUS, homes)) {
      if (live.has(res.id)) continue; // out on the street right now
      const { s, st } = current(res, minute), act = s.acts[st.k];
      if (act.stay !== 'inside' || !isHere(act.place)) continue;
      if (st.k > 0 && st.walked !== Infinity) {
        const r = route(res, s, st.k);
        if (r && st.walked * res.speed < r.len) continue;
      }
      out.push({ res, why: act.why || 'home', look: res.look });
    }
    return out;
  }

  return {
    insideAt,
    /**
     * @param {number} px @param {number} pz where the player is
     * @param {number} dt real seconds @param {number} minute the game clock
     * @param {{x:number,z:number,yaw:number,hw:number,hl:number,vx:number,vz:number,player?:boolean}[]} cars
     * @param {{x:number,z:number}|null} walker the player on foot
     * @param {{x:number,z:number}} [view] camera forward, to keep people from appearing in view
     * @param {{horn?: {x:number,z:number}, crash?: {x:number,z:number}, blast?: {x:number,z:number}, fires?: {x:number,z:number}[], rain?: boolean, wanted?: number}} [env]
     * @returns {({type:'hit', speed:number, x:number, z:number, player:boolean}|{type:'say', text:string, x:number, z:number, kind:string})[]}
     */
    update(px, pz, dt, minute, cars, walker, view, env) {
      simTime += dt;
      events.length = 0;
      curWalker = walker || null; curEnv = env || null; sayGap = Math.max(0, sayGap - dt);
      evalTimer -= dt;
      if (evalTimer <= 0 || !filled) { evaluate(px, pz, minute, view ? view.x : 0, view ? view.z : 0); evalTimer = 0.5; }
      activeList.length = 0;
      for (const a of live.values()) activeList.push(a);
      for (let i = 0; i < activeList.length; i++) {
        const a = activeList[i];
        stepAgent(a, dt, minute, cars, walker, env);
        if (a.gone) { live.delete(a.res.id); continue; }
        // up when it rains, down indoors, when they are knocked over or running for their lives
        const up = env && env.rain && hasUmbrella(a) && a.mode !== 'door' && a.down <= 0 && a.panic <= 0 && a.dodge <= 0 ? 1 : 0;
        a.umb += (up - a.umb) * Math.min(1, dt * 3);
        if (a.umb < 0.01) a.umb = 0;
      }
      separate(activeList);
      frame++;
      for (let i = 0; i < activeList.length; i++) {
        const a = activeList[i];
        if (a.gone || (a.mode === 'rest' && a.down <= 0 && a.gyT > 0)) continue;
        if ((a.res.id + frame) % 3 === 0 || a.down > 0) { a.gy = ground.getGroundInfo(a.x, a.z).height; a.gyT = 1; }
      }
      render(px, pz);
      drawDoors(px, pz, dt, minute);
      return events;
    },
    /**
     * Someone who isn't living a resident's day: the driver of a car the player just took. They
     * stand and stare for `startle` seconds, run off along `route`, and stay standing at its end
     * until the player is far away.
     * @param {{route:{pts:{x:number,z:number,cross:boolean}[],cum:number[],len:number}, look:number, faceX?:number, faceZ?:number, startle?:number}} o
     */
    addStray(o) {
      const id = STRAY_ID + (strays++ % 1000), p = o.route.pts[0];
      const res = { id, speed: 1.35, look: o.look, off: 0 };
      const s = { day: 0, acts: [{ place: {} }, { place: {}, stay: 'out', until: Infinity }], routes: {} };
      const a = { res, s, k: 1, look: lookFor(o.look), x: p.x, z: p.z, y: 0, yaw: 0, headYaw: 0, speed: 0, phase: 0, mode: 'walk', dist: 0, route: o.route, sit: 0, sitT: 0, down: 0, downYaw: 0, vx: 0, vz: 0, panic: 0, dodge: 0, wait: 0, gy: 0, gyT: 0, onRoad: true, seat: null, chat: 0, chatWith: null, chatCool: 0, sayCool: 0, greeted: false, talk: 0, heard: false, umb: 0, gawk: 0, phone: 0, fireSaid: false, stray: true, startle: o.startle != null ? o.startle : 1.4, faceX: o.faceX, faceZ: o.faceZ };
      if (o.faceX != null) a.yaw = Math.atan2(-(o.faceX - p.x), -(o.faceZ - p.z));
      a.gy = ground.getGroundInfo(a.x, a.z).height;
      live.set(id, a);
      return a;
    },
    /** People standing or walking in the road, for traffic to stop for. */
    inRoad() { const out = []; for (const a of live.values()) if (a.onRoad || a.down > 0) out.push({ x: a.x, z: a.z }); return out; },
    people: () => [...live.values()],
    drawnCount: () => drawn.length,
    /** Doors standing open right now (someone going through), for tests and the HUD. */
    openDoors: () => [...openDoors.values()].map((o) => o.d),
    reset() { openDoors.clear(); live.clear(); filled = false; candAt = null; simTime = 0; },
    dispose() {
      live.clear();
      if (meshes) {
        for (const m of meshes) { if (scene) scene.remove(m); m.dispose(); }
        if (bodyMat) bodyMat.dispose();
        if (shadowMat) shadowMat.dispose();
        for (const m of doorPool) scene.remove(m);
        for (const m of [canopy, stick]) { scene.remove(m); m.geometry.dispose(); m.dispose(); }
        umbMat.dispose(); stickMat.dispose();
        if (doorMat) doorMat.dispose();
        if (doorGeo) doorGeo.dispose();
      }
      meshes = null; bodyMat = null; shadowMat = null;
    },
  };
}

function distToSeg(px, pz, ax, az, bx, bz) {
  const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz || 1;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l2));
  return Math.hypot(ax + dx * t - px, az + dz * t - pz);
}

export { CLOCK_RATE };
