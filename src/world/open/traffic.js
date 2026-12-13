import * as THREE from 'three';
import { registry } from '../../registry.js';
import { makeRng } from './rng.js';
import { Bucket, ROAD_LIFT } from './chunk_mesh.js';
import { isSignalizedNode, signalPhase } from './streetscape.js';

// Ambient traffic for the open world: cheap kinematic cars that follow the road graph near
// the player and hand themselves to the physics engine (onPromote) when something touches them.

const SPEED = { highway: 30, ring: 18, avenue: 16, street: 11, rural: 20, dirt: 9 };
const SHAPES = [
  { name: 'sedan', hx: 0.9, hz: 2.2, specKey: 'sedan90' },
  { name: 'van', hx: 1.0, hz: 2.6, specKey: 'pickup4x4' },
  { name: 'truck', hx: 1.25, hz: 3.8, specKey: 'truckT65' },
];
const COLORS = [0xb03a2e, 0x2e5fa8, 0xd8d4c8, 0x2a2c30, 0x3f7f4a, 0xd0a33a, 0x8a8f96, 0x6b2d5c];
// Cars appear at least SPAWN_MIN m away in front of the player, but as close as SPAWN_BEHIND
// behind them (out of view), and anywhere past SPAWN_FILL while the pool is refilling after a
// load or a teleport, so the streets around the player are busy instead of empty.
export const SPAWN_MIN = 120, SPAWN_BEHIND = 40, SPAWN_FILL = 25, SPAWN_MAX = 300, DESPAWN = 360;
const CAND_RADIUS = SPAWN_MAX + 40, CAND_REFRESH = 40, LANE_SPACING = 70;
const GAP = 12, MIN_GAP = 8.5, ENTRY_CLEAR = 14, STOP_SEC = 1.5;
// a driver held up by someone in the road honks after HONK_AFTER s, again every HONK_EVERY s,
// and after PASS_AFTER s pulls into the oncoming lane to go round if it is clear
export const HONK_AFTER = 1.2, HONK_EVERY = 2.6, HONK_MAX = 4, PASS_AFTER = 4.5;
const PASS_RATE = 1 / 1.4; // lane change takes 1.4 s
// making way for the police: cars a siren is heading for within YIELD_R m slow to YIELD_SPEED and
// edge PULL_OVER m toward the curb, and stay that way YIELD_HOLD s after it stops coming at them
export const YIELD_R = 45, YIELD_SPEED = 2.5, YIELD_HOLD = 2.5;
const PULL_OVER = 0.9;

/** Lateral offset from road centre line to the right-hand travel lane. */
export function laneOffset(edge) {
  if (edge.kind === 'avenue') return 3.2; // leaves 1.28 m+ clearance from curb-parked cars on 16 m avenues
  if (edge.kind === 'highway') return 4.6;
  if (edge.kind === 'ring') return 4.0;
  return edge.width / 4;
}

/** Point on segment i (pts[i-1] -> pts[i]) at fraction t, shifted to the right-hand lane. */
export function laneOffsetPoint(edge, i, t, dir) {
  const a = edge.pts[i - 1], b = edge.pts[i];
  const dx = b.x - a.x, dz = b.z - a.z, L = Math.hypot(dx, dz) || 1;
  // travel direction; with +Y up and forward f, the right side is (-fz, fx)
  const fx = (dx / L) * dir, fz = (dz / L) * dir;
  const off = laneOffset(edge);
  return { x: a.x + dx * t - fz * off, z: a.z + dz * t + fx * off };
}

function shapeGeometry(sh) {
  const b = new Bucket();
  const body = [1, 1, 1], glass = [0.25, 0.3, 0.38], tire = [0.12, 0.12, 0.13];
  const { hx, hz } = sh;
  if (sh.name === 'truck') {
    b.box(0, -hz + 1.1, 0.5, 2.9, hx, 1.1, 0, body);           // cab at the front (-Z)
    b.box(0, -hz + 1.75, 1.9, 2.6, hx * 0.92, 0.4, 0, glass);
    b.box(0, 1.1, 0.7, 3.4, hx, hz - 1.1, 0, [0.85, 0.85, 0.85]); // box body
  } else {
    const roofY = sh.name === 'van' ? 2.1 : 1.45;
    b.box(0, 0, 0.35, 1.0, hx, hz, 0, body);
    b.box(0, sh.name === 'van' ? -0.2 : 0.2, 1.0, roofY, hx * 0.88, hz * (sh.name === 'van' ? 0.8 : 0.55), 0, glass);
  }
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) b.box(sx * (hx - 0.05), sz * (hz - 0.75), 0, 0.7, 0.14, 0.35, 0, tire);
  return b.geometry();
}

/** Head and tail lamp lenses for a shape: white-yellow at the front (-Z), red at the back. */
function lensGeometry(sh) {
  const b = new Bucket();
  const head = [1, 0.95, 0.78], tail = [0.95, 0.1, 0.07];
  const { hx, hz } = sh;
  const fy = sh.name === 'truck' ? [0.72, 0.92] : [0.6, 0.76], ry = sh.name === 'truck' ? [0.82, 1.02] : [0.64, 0.8];
  for (const sx of [-1, 1]) {
    b.box(sx * hx * 0.64, -hz - 0.02, fy[0], fy[1], hx * 0.2, 0.03, 0, head);
    b.box(sx * hx * 0.7, hz + 0.02, ry[0], ry[1], hx * 0.16, 0.03, 0, tail);
  }
  return b.geometry();
}

/** Do two yawed boxes come within `margin` of each other? (physics yaw convention) */
function nearOBB(ax, az, ahx, ahz, ayaw, bx, bz, bhx, bhz, byaw, margin) {
  const axes = [ayaw, byaw];
  const dx = bx - ax, dz = bz - az;
  for (const y of axes) {
    for (const [ux, uz] of [[Math.cos(y), -Math.sin(y)], [Math.sin(y), Math.cos(y)]]) {
      const ra = Math.abs(ahx * (Math.cos(ayaw) * ux - Math.sin(ayaw) * uz)) + Math.abs(ahz * (Math.sin(ayaw) * ux + Math.cos(ayaw) * uz));
      const rb = Math.abs(bhx * (Math.cos(byaw) * ux - Math.sin(byaw) * uz)) + Math.abs(bhz * (Math.sin(byaw) * ux + Math.cos(byaw) * uz));
      if (Math.abs(dx * ux + dz * uz) > ra + rb + margin) return false;
    }
  }
  return true;
}

/**
 * @param {any} region @param {any} scene THREE.Scene or null
 * @param {{count: number, seed?: number, onPromote: (car: {x:number,z:number,yaw:number,speed:number,specKey:string,color:number,edge?:number,hx?:number,hz?:number,id?:number}) => boolean,
 *   near?: {count: number, radius: number, build: (specKey: string) => any}}} opts
 *   near: the closest `count` cars within `radius` m are drawn with full vehicle models from a fixed pool
 */
export function createTraffic(region, scene, opts) {
  const rng = makeRng(((opts.seed != null ? opts.seed : region.seed) ^ 0x7a11c) >>> 0);
  const edges = region.roads.edges;
  const H = region.ground.sampleHeight;
  const lengths = edges.map((e) => {
    const cum = [0];
    for (let i = 1; i < e.pts.length; i++) cum.push(cum[i - 1] + Math.hypot(e.pts[i].x - e.pts[i - 1].x, e.pts[i].z - e.pts[i - 1].z));
    return cum;
  });
  const adj = new Map();
  for (const e of edges) for (const id of [e.a, e.b]) { if (!adj.has(id)) adj.set(id, []); adj.get(id).push(e); }
  const degree = (id) => (adj.get(id) || []).length;
  const signalized = new Set();
  for (const id of adj.keys()) if (isSignalizedNode(id, region.roads)) signalized.add(id);
  const cars = [];
  let nextId = 1;
  let simTime = 0;

  function place(c) {
    const e = edges[c.edgeId], cum = lengths[c.edgeId], L = cum[cum.length - 1];
    const u = c.dir > 0 ? c.s : L - c.s;
    let i = 1;
    while (i < cum.length - 1 && cum[i] < u) i++;
    const seg = cum[i] - cum[i - 1] || 1;
    const t = Math.max(0, Math.min(1, (u - cum[i - 1]) / seg));
    const p = laneOffsetPoint(e, i, t, c.dir);
    const a = e.pts[i - 1], b = e.pts[i];
    const fx = (b.x - a.x) * c.dir, fz = (b.z - a.z) * c.dir;
    c.x = p.x; c.z = p.z;
    if (c.lat > 0) {
      // going round something: shifted left, into the oncoming lane
      const l = Math.hypot(fx, fz) || 1, sh = 2 * laneOffset(e) * smooth(c.lat);
      c.x += (fz / l) * sh; c.z -= (fx / l) * sh;
    }
    if (c.pull > 0) {
      // making way for a siren: over to the right, toward the curb
      const l = Math.hypot(fx, fz) || 1, sh = PULL_OVER * smooth(c.pull);
      c.x -= (fz / l) * sh; c.z += (fx / l) * sh;
    }
    c.yaw = Math.atan2(-fx, -fz) + c.steer; // cars face (-sin yaw, -cos yaw)
  }
  const smooth = (t) => t * t * (3 - 2 * t);
  const laneLen = (c) => { const cum = lengths[c.edgeId]; return cum[cum.length - 1]; };
  const lane = (edgeId, dir) => cars.filter((o) => o.edgeId === edgeId && o.dir === dir);
  const endNode = (c) => (c.dir > 0 ? edges[c.edgeId].b : edges[c.edgeId].a);
  function approachDir(c) {
    const p = edges[c.edgeId].pts;
    const [a, b] = c.dir > 0 ? [p[p.length - 2], p[p.length - 1]] : [p[1], p[0]];
    return [b.x - a.x, b.z - a.z];
  }

  // edges with a point near the player, refreshed as they move; spawning picks from these
  let cand = [], candLen = 0, candX = Infinity, candZ = Infinity, lastX = Infinity, lastZ = Infinity, fillLeft = 0;
  function refreshCandidates(px, pz) {
    if (Math.hypot(px - candX, pz - candZ) < CAND_REFRESH) return;
    candX = px; candZ = pz; cand = []; candLen = 0;
    const r2 = CAND_RADIUS * CAND_RADIUS;
    const inR = (q) => (q.x - px) * (q.x - px) + (q.z - pz) * (q.z - pz) < r2;
    for (const e of edges) {
      if (e.kind === 'dirt' || !e.pts.some(inR)) continue;
      cand.push(e.id);
      for (let i = 1; i < e.pts.length; i++) if (inR(e.pts[i]) || inR(e.pts[i - 1])) candLen += Math.hypot(e.pts[i].x - e.pts[i - 1].x, e.pts[i].z - e.pts[i - 1].z);
    }
  }

  function trySpawn(px, pz, fx, fz, filling) {
    if (!cand.length) return;
    for (let attempt = 0; attempt < 12; attempt++) {
      const id = cand[Math.floor(rng() * cand.length)];
      const e = edges[id];
      const c = { id: nextId, edgeId: id, dir: rng() < 0.5 ? 1 : -1, s: 0, speed: 0, stop: 0, waited: false, x: 0, z: 0, yaw: 0, shape: 0, color: 0, held: 0, honks: 0, lat: 0, passUntil: -1, steer: 0, yieldT: 0, pull: 0 };
      c.s = rng() * laneLen(c);
      place(c);
      const dd = Math.hypot(c.x - px, c.z - pz);
      if (dd > SPAWN_MAX) continue;
      const ahead = (fx || fz) ? ((c.x - px) * fx + (c.z - pz) * fz) / (dd || 1) : 1;
      const minD = filling ? SPAWN_FILL : ahead < -0.3 ? SPAWN_BEHIND : SPAWN_MIN;
      if (dd < minD) continue;
      if (lane(c.edgeId, c.dir).some((o) => Math.abs(o.s - c.s) < GAP + 3)) continue;
      const r = rng();
      c.shape = r < 0.62 ? 0 : r < 0.88 ? 1 : 2;
      c.color = COLORS[Math.floor(rng() * COLORS.length)];
      c.speed = SPEED[e.kind] * 0.8;
      nextId++;
      cars.push(c);
      return;
    }
  }

  // physics cars (the player, promoted traffic, AI) on the road ahead: brake behind them
  // instead of driving through them, which would hand a 40 km/h shove to a parked player
  const obstacles = [];
  const events = [];
  let gapObs = null;
  function obstacleGap(c) {
    const fx = -Math.sin(c.yaw - c.steer), fz = -Math.cos(c.yaw - c.steer), hz = SHAPES[c.shape].hz;
    let gap = Infinity;
    gapObs = null;
    for (const o of obstacles) {
      if (o.car === c) continue;
      const dx = o.x - c.x, dz = o.z - c.z;
      if (dx * dx + dz * dz > 40 * 40) continue;
      const along = dx * fx + dz * fz, lat = Math.abs(dx * fz - dz * fx);
      if (along > 0 && lat < (o.lat || 2.4) && along - hz - o.r < gap) { gap = along - hz - o.r; gapObs = o; }
    }
    return gap;
  }

  /** Is the oncoming lane of this edge clear from just behind the car to `ahead` m in front? */
  function oncomingClear(c, ahead) {
    const L = laneLen(c);
    for (const o of cars) {
      if (o === c || o.edgeId !== c.edgeId) continue;
      const u = o.dir === c.dir ? (o.lat > 0 ? o.s : -1e9) : L - o.s; // in c's own distance along the edge
      if (u > c.s - 8 && u < c.s + ahead) return false;
    }
    return true;
  }

  function advance(c, dt) {
    const e = edges[c.edgeId], L = laneLen(c);
    const cruise = SPEED[e.kind];
    let target = cruise;
    const toEnd = L - c.s;
    const node = endNode(c);
    const isSig = signalized.has(node);
    const junction = !isSig && degree(node) >= 3;
    if (isSig) {
      const [adx, adz] = approachDir(c);
      const phase = signalPhase(node, simTime, adx, adz);
      // stop before the crosswalk (~10 m before node centre) on red/yellow; clear if already inside
      if (phase !== 'green' && toEnd > 6 && toEnd < 42) {
        const stopDist = toEnd - 10;
        target = stopDist <= 0.5 ? 0 : Math.min(target, Math.sqrt(2 * 4.5 * stopDist));
      }
    } else if (junction && !c.waited) {
      // brake for the stop line but keep creeping: a pure sqrt(2ad) profile only reaches the line
      // in the limit, and every car used to freeze 1 m short of its first junction
      target = Math.min(target, Math.max(1.5, Math.sqrt(2 * 4 * Math.max(0, toEnd - 1))));
    }
    // follow the car ahead in this lane
    let leader = null;
    for (const o of cars) if (o !== c && o.edgeId === c.edgeId && o.dir === c.dir && o.s > c.s && (!leader || o.s < leader.s)) leader = o;
    if (leader) target = Math.min(target, Math.sqrt(2 * 5 * Math.max(0, leader.s - c.s - GAP)));
    const og = obstacles.length ? obstacleGap(c) : Infinity;
    const free = target, by = gapObs;
    if (og < Infinity) target = Math.min(target, og < 1.5 ? 0 : Math.sqrt(2 * 6 * Math.max(0, og - 2)));
    if (og < 1) c.speed = 0;
    // held up by a person or a stopped car (not by the lights or the queue): lose patience
    if (by && !by.car && og < 7 && target < free - 0.5 && c.speed < 1.5) {
      c.held += dt;
      // someone crossing gets a few seconds' grace; the player, or a car stopped in the lane, doesn't
      const after = by.kind === 'walker' ? 3.5 : HONK_AFTER;
      if (c.honks < HONK_MAX && c.held >= after + c.honks * HONK_EVERY) {
        events.push({ type: 'honk', id: c.id, x: c.x, z: c.z, long: c.honks >= 1, at: by.kind || 'walker', ox: by.x, oz: by.z });
        c.honks++;
      }
      const passLen = og + 2 * SHAPES[c.shape].hz + 2 * by.r + 10;
      if (c.held > PASS_AFTER && c.passUntil < 0 && edges[c.edgeId].kind !== 'highway' && toEnd > passLen + 12 && oncomingClear(c, passLen + 20)) {
        c.passUntil = c.s + passLen;
      }
    } else if (c.speed > 4) { c.held = 0; c.honks = 0; }
    // going round: steer out, past the obstacle, and back into the lane
    const wantLat = c.passUntil >= 0 && c.s < c.passUntil ? 1 : 0;
    const lat0 = c.lat;
    c.lat += Math.max(-PASS_RATE * dt, Math.min(PASS_RATE * dt, wantLat - c.lat));
    if (c.passUntil >= 0 && c.s >= c.passUntil && c.lat <= 0) { c.passUntil = -1; c.held = 0; c.honks = 0; }
    if (c.lat > 0 && c.lat < 1 && wantLat === 1) target = Math.max(target, Math.min(free, 3)); // creep out round it
    const dl = (c.lat - lat0) * 2 * laneOffset(e) * 1.5; // d(shift)/dt-ish, smooth() peaks at 1.5
    c.steer = c.speed > 0.3 && dt > 0 ? Math.max(-0.35, Math.min(0.35, Math.atan2(dl / dt, Math.max(c.speed, 2)))) : 0;
    // a police car coming with its siren on: slow right down and pull over until it has gone by
    c.yieldT = Math.max(0, c.yieldT - dt);
    if (c.yieldT > 0 && c.lat <= 0) target = Math.min(target, YIELD_SPEED);
    const pull0 = c.pull;
    c.pull += Math.max(-dt / 1.2, Math.min(dt / 1.2, (c.yieldT > 0 && c.lat <= 0 ? 1 : 0) - c.pull));
    if (c.pull !== pull0 && c.speed > 0.3) c.steer -= Math.max(-0.25, Math.min(0.25, Math.atan2((c.pull - pull0) * PULL_OVER * 1.5 / dt, Math.max(c.speed, 2))));
    if (c.stop > 0) { c.stop -= dt; target = 0; c.speed = 0; }
    c.speed += Math.max(-8 * dt, Math.min(3 * dt, target - c.speed));
    c.speed = Math.max(0, c.speed);
    c.s += c.speed * dt;
    if (leader && c.s > leader.s - MIN_GAP) { c.s = leader.s - MIN_GAP; c.speed = Math.min(c.speed, leader.speed); }
    if (c.s >= L - 0.5) {
      c.s = L - 0.5;
      if (junction && !c.waited && c.stop <= 0) { c.stop = STOP_SEC; c.waited = true; return; }
      if (c.stop > 0) return;
      // pick the next road at this node; U-turn only at dead ends (zero-alloc)
      outScratch.length = 0;
      const adjList = adj.get(node);
      if (adjList) for (let i = 0; i < adjList.length; i++) { const x = adjList[i]; if (x !== e && x.kind !== 'dirt') outScratch.push(x); }
      const next = outScratch.length ? outScratch[Math.floor(rng() * outScratch.length)] : e;
      const dir = next.a === node ? 1 : -1;
      let blocked = false;
      for (let i = 0; i < cars.length; i++) { const o = cars[i]; if (o.edgeId === next.id && o.dir === dir && o.s < ENTRY_CLEAR) { blocked = true; break; } }
      if (blocked) { c.speed = 0; return; } // wait for space
      c.edgeId = next.id; c.dir = dir; c.s = 0; c.waited = false; c.lat = 0; c.passUntil = -1; c.steer = 0; c.pull = 0;
    }
  }

  // ---- rendering ----------------------------------------------------------------------------
  let meshes = null, lenses = null, lensMat = null;
  if (scene) {
    const p = registry.PSXPipeline;
    const mat = p && p.makePSXMaterial ? p.makePSXMaterial({ vertexColors: true }) : new THREE.MeshLambertMaterial({ vertexColors: true });
    meshes = SHAPES.map((sh) => {
      const m = new THREE.InstancedMesh(shapeGeometry(sh), mat, opts.count);
      m.setColorAt(0, new THREE.Color(1, 1, 1)); // all three share one material/program, so each needs instanceColor from the start
      m.count = 0;
      m.frustumCulled = false;
      m.name = 'traffic-' + sh.name;
      scene.add(m);
      return m;
    });
    // lamp lenses: dull plastic by day, lit at night (setNight)
    lensMat = new THREE.MeshBasicMaterial({ vertexColors: true, color: 0x4d4d4d });
    lenses = SHAPES.map((sh) => {
      const m = new THREE.InstancedMesh(lensGeometry(sh), lensMat, opts.count);
      m.count = 0;
      m.frustumCulled = false;
      m.name = 'traffic-lamps-' + sh.name;
      scene.add(m);
      return m;
    });
  }
  // full models for the nearest cars: a pool per shape, built on first use and reused
  const near = scene && opts.near ? opts.near : null;
  const pool = SHAPES.map(() => []); // {vis, car}
  const nearSet = new Set();
  let lampsOn = false;
  const outScratch = [];
  const candPool = [];
  const shapeCounts = [0, 0, 0];
  function pickNear(px, pz) {
    nearSet.clear();
    if (!near) return;
    let candCount = 0;
    for (let i = 0; i < cars.length; i++) {
      const c = cars[i], d = Math.hypot(c.x - px, c.z - pz);
      if (d <= near.radius) {
        let slot = candPool[candCount];
        if (!slot) { slot = { d: 0, c: null }; candPool[candCount] = slot; }
        slot.d = d; slot.c = c;
        candCount++;
      }
    }
    // partial insertion sort for the nearest near.count entries (zero allocation)
    const take = Math.min(near.count, candCount);
    for (let i = 0; i < take; i++) {
      let best = i;
      for (let j = i + 1; j < candCount; j++) if (candPool[j].d < candPool[best].d) best = j;
      if (best !== i) { const t = candPool[i]; candPool[i] = candPool[best]; candPool[best] = t; }
      nearSet.add(candPool[i].c);
    }
    for (const list of pool) for (const p of list) if (p.car && !nearSet.has(p.car)) p.car = null;
    for (const c of nearSet) {
      const list = pool[c.shape];
      let p = list.find((q) => q.car === c);
      if (!p) {
        p = list.find((q) => !q.car);
        if (!p) { p = { vis: near.build(SHAPES[c.shape].specKey), car: null }; list.push(p); scene.add(p.vis.root); if (p.vis.setHeadlights) p.vis.setHeadlights(lampsOn); }
        p.car = c;
        if (p.vis.setPaintColor) p.vis.setPaintColor(c.color);
      }
    }
    for (const list of pool) for (const p of list) {
      const c = p.car, r = p.vis.root, sh = p.vis.shadow;
      r.visible = !!c;
      if (sh) sh.visible = !!c;
      if (!c) continue;
      const gy = H(c.x, c.z), s = p.vis.spec || {};
      // a physics car at rest sits with its body centre halfHeight above the ground (the
      // suspension is compressed by the car's weight), so the kinematic model does the same
      r.position.set(c.x, gy + (s.halfHeight || 0.6), c.z);
      r.rotation.set(0, c.yaw, 0);
      if (sh) { sh.position.set(c.x, gy + ROAD_LIFT + 0.04, c.z); sh.rotation.set(0, c.yaw, 0); }
    }
  }
  const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _p = new THREE.Vector3(), _s = new THREE.Vector3(1, 1, 1), _up = new THREE.Vector3(0, 1, 0), _c = new THREE.Color();
  function render() {
    if (!meshes) return;
    const n = shapeCounts;
    n[0] = 0; n[1] = 0; n[2] = 0;
    for (const c of cars) {
      if (nearSet.has(c)) continue;
      const m = meshes[c.shape];
      _q.setFromAxisAngle(_up, c.yaw);
      _m.compose(_p.set(c.x, H(c.x, c.z), c.z), _q, _s);
      m.setMatrixAt(n[c.shape], _m);
      m.setColorAt(n[c.shape], _c.setHex(c.color));
      lenses[c.shape].setMatrixAt(n[c.shape], _m);
      n[c.shape]++;
    }
    meshes.forEach((m, i) => {
      m.count = n[i];
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
      lenses[i].count = n[i];
      lenses[i].instanceMatrix.needsUpdate = true;
    });
  }

  function touching(c, sims) {
    const sh = SHAPES[c.shape];
    for (const s of sims) {
      if (!s || !s.pos) continue;
      if (Math.hypot(s.pos.x - c.x, s.pos.z - c.z) > 12) continue;
      const sp = s.spec || { halfWidth: 0.9, halfLength: 2.2 };
      if (nearOBB(s.pos.x, s.pos.z, sp.halfWidth, sp.halfLength, s.yaw || 0, c.x, c.z, sh.hx, sh.hz, c.yaw, 0.6)) return true;
    }
    return false;
  }

  /**
   * walkers: people in the road ({x, z, player?}); cars stop for them as for a stopped car.
   * Returns this frame's events: `{type:'honk', id, x, z, long, at:'walker'|'player'|'playercar'|'car', ox, oz}`.
   */
  /** Cars a siren is coming up to (from behind or head on) make way for it for a few seconds. */
  function hearSirens(sirens) {
    for (const c of cars) {
      for (const sr of sirens) {
        const dx = c.x - sr.x, dz = c.z - sr.z, d = Math.hypot(dx, dz), v = Math.hypot(sr.vx, sr.vz);
        if (d > YIELD_R || v < 4) continue;
        if ((dx * sr.vx + dz * sr.vz) / (d * v || 1) > 0.5) { c.yieldT = YIELD_HOLD; break; } // it is heading our way
      }
    }
  }

  function update(px, pz, dt, playerSim, otherSims, walkers, sirens) {
    simTime += dt;
    events.length = 0;
    if (sirens && sirens.length) hearSirens(sirens);
    const fx = playerSim ? -Math.sin(playerSim.yaw || 0) : 0, fz = playerSim ? -Math.cos(playerSim.yaw || 0) : 0;
    refreshCandidates(px, pz);
    // a fresh pool or a teleport: fill the streets around the player for a moment (the screen
    // is loading or the view just cut), afterwards cars only appear out of view or far ahead
    if (!(Math.hypot(px - lastX, pz - lastZ) < 150)) fillLeft = 20;
    lastX = px; lastZ = pz;
    const filling = fillLeft > 0;
    if (filling) fillLeft--;
    // about one car per LANE_SPACING m of lane nearby, so a lone country road gets a few cars
    // instead of the whole pool queueing on it
    const want = Math.min(opts.count, Math.round((candLen * 2) / LANE_SPACING));
    for (let k = 0; k < (filling ? 12 : 4) && cars.length < want; k++) trySpawn(px, pz, fx, fz, filling);
    obstacles.length = 0;
    for (const s of [playerSim].concat(otherSims || [])) {
      if (s && s.pos) obstacles.push({ x: s.pos.x, z: s.pos.z, r: s.spec && s.spec.halfLength ? s.spec.halfLength : 2.3, kind: s === playerSim ? 'playercar' : 'car' });
    }
    if (walkers) for (const w of walkers) obstacles.push({ x: w.x, z: w.z, r: 0.6, lat: 1.7, kind: w.player ? 'player' : 'walker' });
    // a car out in the oncoming lane is in the way of the cars coming the other way
    for (const c of cars) if (c.lat > 0.05) obstacles.push({ x: c.x, z: c.z, r: SHAPES[c.shape].hz, lat: 2.2, car: c });
    // leaders first so followers see where they are now
    cars.sort((a, b) => (a.edgeId - b.edgeId) || (a.dir - b.dir) || (b.s - a.s));
    for (const c of cars) { advance(c, dt); place(c); }
    const sims = [playerSim].concat(otherSims || []);
    for (let i = cars.length - 1; i >= 0; i--) {
      const c = cars[i];
      if (Math.hypot(c.x - px, c.z - pz) > DESPAWN) { cars.splice(i, 1); continue; }
      if (touching(c, sims)) {
        const ok = opts.onPromote({ x: c.x, z: c.z, yaw: c.yaw, speed: c.speed, specKey: SHAPES[c.shape].specKey, color: c.color, edge: c.edgeId, hx: SHAPES[c.shape].hx, hz: SHAPES[c.shape].hz, id: c.id });
        if (ok) cars.splice(i, 1);
      }
    }
    pickNear(px, pz);
    render();
    return events;
  }

  /**
   * Take a car out of the traffic (the player is getting in): where it stood, what it was and
   * which road it was on. Its model goes back to the pool.
   */
  function take(id) {
    const i = cars.findIndex((c) => c.id === id);
    if (i < 0) return null;
    const c = cars[i], sh = SHAPES[c.shape];
    cars.splice(i, 1);
    nearSet.delete(c);
    for (const list of pool) for (const p of list) {
      if (p.car !== c) continue;
      p.car = null; p.vis.root.visible = false;
      if (p.vis.shadow) p.vis.shadow.visible = false;
    }
    render();
    return { id: c.id, x: c.x, z: c.z, yaw: c.yaw, speed: c.speed, specKey: sh.specKey, color: c.color, edge: c.edgeId, hx: sh.hx, hz: sh.hz };
  }

  return {
    update,
    take,
    cars: () => cars.map((c) => ({ id: c.id, x: c.x, z: c.z, yaw: c.yaw, speed: c.speed, edgeId: c.edgeId, dir: c.dir, s: c.s, hx: SHAPES[c.shape].hx, hz: SHAPES[c.shape].hz, held: c.held, passing: c.lat, len: laneLen(c), yielding: c.yieldT > 0, pull: c.pull })),
    /** How dark it is (0 day .. 1 night): the lamps on the far cars light up, the near models switch their headlights on. */
    setNight(n) {
      if (lensMat) lensMat.color.setScalar(0.3 + 0.75 * n);
      const on = n > 0.35;
      if (on !== lampsOn) {
        lampsOn = on;
        for (const list of pool) for (const p of list) if (p.vis.setHeadlights) p.vis.setHeadlights(on);
      }
    },
    dispose() {
      cars.length = 0;
      if (meshes) for (const m of meshes) { if (scene) scene.remove(m); m.geometry.dispose(); }
      if (meshes) meshes[0].material.dispose();
      if (lenses) for (const m of lenses) { if (scene) scene.remove(m); m.geometry.dispose(); }
      if (lensMat) lensMat.dispose();
      for (const list of pool) for (const p of list) { if (scene) scene.remove(p.vis.root); p.vis.root.traverse((o) => { if (o.geometry) o.geometry.dispose(); }); }
      for (const list of pool) list.length = 0;
      meshes = null;
    },
  };
}
