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
  { name: 'pickup', hx: 1.0, hz: 2.55, specKey: 'pickup4x4' },
  { name: 'truck', hx: 1.25, hz: 3.8, specKey: 'truckT65' },
];
const COLORS = [0xb03a2e, 0x2e5fa8, 0xd8d4c8, 0x2a2c30, 0x3f7f4a, 0xd0a33a, 0x8a8f96, 0x6b2d5c];
// Cars appear at least SPAWN_MIN m away in front of the camera, but as close as SPAWN_BEHIND
// behind it (out of view), and SPAWN_FILL out of view while the pool is refilling after a
// load or a teleport, so the streets around the player are busy without popping in front of the camera.
export const SPAWN_MIN = 120, SPAWN_BEHIND = 40, SPAWN_FILL = 25, SPAWN_MAX = 300, DESPAWN = 360;
const CAND_RADIUS = SPAWN_MAX + 40, CAND_REFRESH = 40, LANE_SPACING = 70;
const GAP = 12, MIN_GAP = 8.5, ENTRY_CLEAR = 14, STOP_SEC = 1.5;
const IDM_ACCEL = 3.2, IDM_COMF_DECEL = 4.5, IDM_MAX_DECEL = 14.0, IDM_HEADWAY = 1.2, IDM_JAM = 3.2;

function isMultiLane(edge) {
  return edge.kind === 'highway' || edge.kind === 'ring';
}

function wrapAngle(a) {
  let r = a;
  while (r > Math.PI) r -= Math.PI * 2;
  while (r < -Math.PI) r += Math.PI * 2;
  return r;
}

/** Lateral offset from road centre line to the right-hand travel lane (laneIndex 0 = outer, 1 = inner fast lane). */
export function laneOffset(edge, laneIndex = 0) {
  if (edge.kind === 'avenue') return 3.2; // leaves 1.28 m+ clearance from curb-parked cars on 16 m avenues
  if (edge.kind === 'highway') return laneIndex === 1 ? 2.8 : 6.8;
  if (edge.kind === 'ring') return laneIndex === 1 ? 2.2 : 5.8;
  return edge.width / 4;
}

/** Point on segment i (pts[i-1] -> pts[i]) at fraction t, shifted to the right-hand lane. */
export function laneOffsetPoint(edge, i, t, dir, customOff) {
  const a = edge.pts[i - 1], b = edge.pts[i];
  const dx = b.x - a.x, dz = b.z - a.z, L = Math.hypot(dx, dz) || 1;
  // travel direction; with +Y up and forward f, the right side is (-fz, fx)
  const fx = (dx / L) * dir, fz = (dz / L) * dir;
  const off = customOff != null ? customOff : laneOffset(edge, 0);
  return { x: a.x + dx * t - fz * off, z: a.z + dz * t + fx * off };
}

function shapeGeometry(sh) {
  const b = new Bucket();
  const body = [1, 1, 1], glass = [0.25, 0.3, 0.38], tire = [0.12, 0.12, 0.13];
  const bed = [0.18, 0.18, 0.2];
  const head = [1.4, 1.35, 1.05], tail = [1.35, 0.2, 0.16];
  const { hx, hz } = sh;
  if (sh.name === 'truck') {
    b.box(0, -hz + 1.1, 0.5, 2.9, hx, 1.1, 0, body);             // cab at the front (-Z)
    b.box(0, -hz + 1.75, 1.9, 2.6, hx * 0.92, 0.4, 0, glass);
    b.box(0, 1.1, 0.7, 3.4, hx, hz - 1.1, 0, [0.85, 0.85, 0.85]); // box body
    for (const sx of [-1, 1]) {
      b.box(sx * (hx * 0.68), -hz - 0.015, 0.78, 1.02, 0.2, 0.02, 0, head);
      b.box(sx * (hx * 0.72), hz + 0.015, 0.78, 1.02, 0.18, 0.02, 0, tail);
    }
  } else if (sh.name === 'pickup') {
    // Coherent pickup4x4 silhouette: lower body + forward cab + open rear cargo bed
    b.box(0, 0, 0.42, 1.12, hx, hz, 0, body);
    b.box(0, -0.35, 1.12, 1.82, hx * 0.88, hz * 0.34, 0, glass);
    b.box(0, -0.35, 1.74, 1.86, hx * 0.86, hz * 0.32, 0, body);  // cab roof
    b.box(0, hz * 0.46, 0.88, 1.13, hx * 0.84, hz * 0.46, 0, bed); // open bed liner
    for (const sx of [-1, 1]) {
      b.box(sx * (hx * 0.68), -hz - 0.015, 0.78, 0.98, 0.2, 0.02, 0, head);
      b.box(sx * (hx * 0.72), hz + 0.015, 0.78, 0.98, 0.18, 0.02, 0, tail);
    }
  } else {
    b.box(0, 0, 0.35, 1.0, hx, hz, 0, body);
    b.box(0, 0.2, 1.0, 1.45, hx * 0.88, hz * 0.55, 0, glass);
    for (const sx of [-1, 1]) {
      b.box(sx * (hx * 0.66), -hz - 0.015, 0.64, 0.82, 0.18, 0.02, 0, head);
      b.box(sx * (hx * 0.7), hz + 0.015, 0.64, 0.82, 0.16, 0.02, 0, tail);
    }
  }
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) b.box(sx * (hx - 0.05), sz * (hz - 0.75), 0, 0.7, 0.14, 0.35, 0, tire);
  return b.geometry();
}

/** Emissive headlight + taillight unit mesh scaled per car shape (unaffected by paint instanceColor). */
function lightsGeometry() {
  const b = new Bucket();
  const head = [1.0, 0.95, 0.76];
  const tail = [1.0, 0.15, 0.12];
  for (const sx of [-1, 1]) {
    b.box(sx * 0.68, -1.015, 0.68, 0.86, 0.18, 0.025, 0, head);
    b.box(sx * 0.72, 1.015, 0.68, 0.86, 0.17, 0.025, 0, tail);
  }
  return b.geometry();
}

/** Do two yawed boxes come within `margin` of each other? (physics yaw convention) */
function nearOBB(ax, az, ahx, ahz, ayaw, bx, bz, bhx, bhz, byaw, margin) {
  const cA = Math.cos(ayaw), sA = Math.sin(ayaw);
  const cB = Math.cos(byaw), sB = Math.sin(byaw);
  const dx = bx - ax, dz = bz - az;
  // 4 separating axes (local X and Z of A and B) — zero allocations
  for (let k = 0; k < 4; k++) {
    const ux = k === 0 ? cA : k === 1 ? sA : k === 2 ? cB : sB;
    const uz = k === 0 ? -sA : k === 1 ? cA : k === 2 ? -sB : cB;
    const ra = Math.abs(ahx * (cA * ux - sA * uz)) + Math.abs(ahz * (sA * ux + cA * uz));
    const rb = Math.abs(bhx * (cB * ux - sB * uz)) + Math.abs(bhz * (sB * ux + cB * uz));
    if (Math.abs(dx * ux + dz * uz) > ra + rb + margin) return false;
  }
  return true;
}

/**
 * @param {any} region @param {any} scene THREE.Scene or null
 * @param {{count: number, seed?: number, onPromote: (car: {x:number,z:number,yaw:number,speed:number,specKey:string,color:number}) => boolean,
 *   near?: {count: number, radius: number, build: (specKey: string) => any}}} opts
 *   near: the closest `count` cars within `radius` m are drawn with full vehicle models from a fixed pool
 */
export function createTraffic(region, scene, opts) {
  const rng = makeRng(((opts.seed != null ? opts.seed : region.seed) ^ 0x7a11c) >>> 0);
  const edges = region.roads.edges;
  const nodes = region.roads.nodes;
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
  let lastDt = 1 / 60;
  let headlightsOn = false;

  const _ptScratch = { x: 0, z: 0, fx: 0, fz: 1 };
  function sampleEdgeLane(edgeId, dir, sDist, latOff, out) {
    const e = edges[edgeId], cum = lengths[edgeId], L = cum[cum.length - 1];
    const u = dir > 0 ? sDist : L - sDist;
    let i = 1;
    while (i < cum.length - 1 && cum[i] < u) i++;
    const seg = cum[i] - cum[i - 1] || 1;
    const t = Math.max(0, Math.min(1, (u - cum[i - 1]) / seg));
    const a = e.pts[i - 1], b = e.pts[i];
    const dx = b.x - a.x, dz = b.z - a.z, dL = Math.hypot(dx, dz) || 1;
    const fx = (dx / dL) * dir, fz = (dz / dL) * dir;
    out.x = a.x + dx * t - fz * latOff;
    out.z = a.z + dz * t + fx * latOff;
    out.fx = fx;
    out.fz = fz;
  }

  function place(c) {
    if (c.turning) {
      const u = Math.max(0, Math.min(1, c.turnT));
      const om = 1 - u;
      c.x = om * om * c.p0x + 2 * om * u * c.p1x + u * u * c.p2x;
      c.z = om * om * c.p0z + 2 * om * u * c.p1z + u * u * c.p2z;
      const tx = 2 * om * (c.p1x - c.p0x) + 2 * u * (c.p2x - c.p1x);
      const tz = 2 * om * (c.p1z - c.p0z) + 2 * u * (c.p2z - c.p1z);
      if (tx * tx + tz * tz > 1e-6) c.yaw = Math.atan2(-tx, -tz);
      return;
    }
    sampleEdgeLane(c.edgeId, c.dir, c.s, c.laneOffsetCur, _ptScratch);
    c.x = _ptScratch.x;
    c.z = _ptScratch.z;
    c.yaw = Math.atan2(-_ptScratch.fx, -_ptScratch.fz); // cars face (-sin yaw, -cos yaw)
  }

  const laneLen = (c) => { const cum = lengths[c.edgeId]; return cum[cum.length - 1]; };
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

  function hasLaneCarNear(edgeId, dir, laneIndex, sVal, minDist) {
    for (let i = 0; i < cars.length; i++) {
      const o = cars[i];
      if (!o.turning && o.edgeId === edgeId && o.dir === dir && o.laneIndex === laneIndex && Math.abs(o.s - sVal) < minDist) return true;
    }
    return false;
  }

  function trySpawn(px, pz, vx, vz, filling) {
    if (!cand.length) return;
    for (let attempt = 0; attempt < 12; attempt++) {
      const id = cand[Math.floor(rng() * cand.length)];
      const e = edges[id];
      const lIdx = isMultiLane(e) ? (rng() < 0.5 ? 0 : 1) : 0;
      const lOff = laneOffset(e, lIdx);
      const c = {
        id: nextId, edgeId: id, dir: rng() < 0.5 ? 1 : -1, laneIndex: lIdx, laneOffsetCur: lOff,
        laneChangeCooldown: 0, s: 0, speed: 0, prevSpeed: 0, stop: 0, waited: false,
        x: 0, z: 0, yaw: 0, prevYaw: 0, steerAngle: 0, wheelSpin: 0, braking: false,
        shape: 0, color: 0,
        turning: false, turnT: 0, turnLen: 1, turnNode: -1,
        p0x: 0, p0z: 0, p1x: 0, p1z: 0, p2x: 0, p2z: 0,
        nextEdgeId: id, nextDir: 1, nextLane: 0, nextS: 0,
      };
      c.s = rng() * Math.max(1, laneLen(c) - 10);
      place(c);
      c.prevYaw = c.yaw;
      const dd = Math.hypot(c.x - px, c.z - pz);
      if (dd > SPAWN_MAX) continue;
      // Use real camera viewDir when provided so cars never pop in 25-40 m in front of the camera
      const ahead = (vx || vz) ? ((c.x - px) * vx + (c.z - pz) * vz) / (dd || 1) : 1;
      let minD;
      if (filling) {
        minD = ahead > 0.35 ? Math.max(SPAWN_MIN * 0.8, 96) : SPAWN_FILL;
      } else {
        minD = ahead > 0.25 ? SPAWN_MIN : (ahead < -0.3 ? SPAWN_BEHIND : 82);
      }
      if (dd < minD) continue;
      if (hasLaneCarNear(c.edgeId, c.dir, c.laneIndex, c.s, GAP + 3)) continue;
      const r = rng();
      c.shape = r < 0.62 ? 0 : r < 0.88 ? 1 : 2;
      c.color = COLORS[Math.floor(rng() * COLORS.length)];
      c.speed = SPEED[e.kind] * (lIdx === 1 ? 0.95 : 0.78);
      c.prevSpeed = c.speed;
      nextId++;
      cars.push(c);
      return;
    }
  }

  // physics cars (the player, promoted traffic, AI) on the road ahead: brake behind them
  const obstacles = [];
  const obstaclePool = [];
  function pushObstacle(x, z, r, lat, vx, vz) {
    const idx = obstacles.length;
    let o = obstaclePool[idx];
    if (!o) { o = { x: 0, z: 0, r: 2.3, lat: 2.4, vx: 0, vz: 0 }; obstaclePool[idx] = o; }
    o.x = x; o.z = z; o.r = r; o.lat = lat; o.vx = vx; o.vz = vz;
    obstacles.push(o);
  }

  const _ogRes = { gap: Infinity, speed: 0 };
  function obstacleGap(c) {
    const fx = -Math.sin(c.yaw), fz = -Math.cos(c.yaw), hz = SHAPES[c.shape].hz;
    let gap = Infinity, leadSpd = 0;
    for (let i = 0; i < obstacles.length; i++) {
      const o = obstacles[i];
      const dx = o.x - c.x, dz = o.z - c.z;
      if (dx * dx + dz * dz > 44 * 44) continue;
      const along = dx * fx + dz * fz, lat = Math.abs(dx * fz - dz * fx);
      if (along > 0 && lat < o.lat) {
        const g = along - hz - o.r;
        if (g < gap) {
          gap = g;
          leadSpd = Math.max(0, o.vx * fx + o.vz * fz);
        }
      }
    }
    _ogRes.gap = gap;
    _ogRes.speed = leadSpd;
    return _ogRes;
  }

  function isNodeBusy(nodeId, c) {
    const np = nodes[nodeId];
    if (!np) return false;
    for (let i = 0; i < cars.length; i++) {
      const o = cars[i];
      if (o === c) continue;
      // Any car currently executing a curve through this node occupies it
      if (o.turning && o.turnNode === nodeId) return true;
      // Car from another edge (or opposing direction) within 10 m of the node center
      if (o.edgeId !== c.edgeId || o.dir !== c.dir) {
        const d = Math.hypot(o.x - np.x, o.z - np.z);
        if (d < 10.0) {
          // Tie-break two waiting cars by id so intersections never deadlock
          if (o.speed > 0.8 || o.id < c.id) return true;
        }
      }
    }
    return false;
  }

  function idmAccel(v, vDesired, gap, vLead) {
    const vd = Math.max(0.5, vDesired);
    let acc = IDM_ACCEL * (1 - Math.pow(v / vd, 4));
    if (gap < Infinity) {
      const dv = v - vLead;
      const sStar = IDM_JAM + Math.max(0, v * IDM_HEADWAY + (v * dv) / (2 * Math.sqrt(IDM_ACCEL * IDM_COMF_DECEL)));
      const effGap = Math.max(0.25, gap);
      const ratio = sStar / effGap;
      acc -= IDM_ACCEL * ratio * ratio;
    }
    return Math.max(-IDM_MAX_DECEL, Math.min(IDM_ACCEL, acc));
  }

  function startTurn(c, e, node, next, nextDir, nextLane) {
    const nextCum = lengths[next.id];
    const nextL = nextCum[nextCum.length - 1];
    const exitS = Math.min(6.5, nextL * 0.25);
    const nextOff = laneOffset(next, nextLane);

    // Entry point p0 and incoming unit tangent
    const p0x = c.x, p0z = c.z;
    const t0x = -Math.sin(c.yaw), t0z = -Math.cos(c.yaw);

    // Exit point p2 and outgoing unit tangent
    sampleEdgeLane(next.id, nextDir, exitS, nextOff, _ptScratch);
    const p2x = _ptScratch.x, p2z = _ptScratch.z;
    const t2x = _ptScratch.fx, t2z = _ptScratch.fz;

    // Control point p1: tangent intersection clamped near node center (smooth arc for 90 deg, straight for collinear)
    const np = nodes[node];
    let p1x = (p0x + p2x) * 0.5, p1z = (p0z + p2z) * 0.5;
    const det = t0x * t2z - t0z * t2x;
    if (Math.abs(det) > 0.15) {
      const alpha = ((p2x - p0x) * t2z - (p2z - p0z) * t2x) / det;
      if (alpha > 0.5 && alpha < 16) {
        p1x = p0x + t0x * alpha;
        p1z = p0z + t0z * alpha;
      } else if (np) {
        p1x = (p1x + np.x) * 0.5;
        p1z = (p1z + np.z) * 0.5;
      }
    }
    const chord = Math.hypot(p2x - p0x, p2z - p0z);
    const poly = Math.hypot(p1x - p0x, p1z - p0z) + Math.hypot(p2x - p1x, p2z - p1z);
    c.turning = true;
    c.turnT = 0;
    c.turnLen = Math.max(2.0, 0.5 * (chord + poly));
    c.turnNode = node;
    c.p0x = p0x; c.p0z = p0z;
    c.p1x = p1x; c.p1z = p1z;
    c.p2x = p2x; c.p2z = p2z;
    c.nextEdgeId = next.id;
    c.nextDir = nextDir;
    c.nextLane = nextLane;
    c.nextS = exitS;
  }

  function advance(c, dt) {
    c.prevSpeed = c.speed;
    c.prevYaw = c.yaw;
    if (c.laneChangeCooldown > 0) c.laneChangeCooldown -= dt;

    // Smooth curve traversal across a junction
    if (c.turning) {
      const eNext = edges[c.nextEdgeId];
      const turnCruise = Math.min(SPEED[eNext.kind], 11.5);
      let gap = Infinity, leadSpd = 0;
      if (obstacles.length) {
        const og = obstacleGap(c);
        gap = og.gap; leadSpd = og.speed;
      }
      const acc = idmAccel(c.speed, turnCruise, gap, leadSpd);
      c.speed = Math.max(0, c.speed + acc * dt);
      c.turnT += (c.speed * dt) / c.turnLen;
      c.wheelSpin += c.speed * dt;
      if (c.turnT >= 1) {
        c.turning = false;
        c.turnNode = -1;
        c.edgeId = c.nextEdgeId;
        c.dir = c.nextDir;
        c.laneIndex = c.nextLane;
        c.laneOffsetCur = laneOffset(edges[c.edgeId], c.laneIndex);
        c.s = c.nextS;
        c.waited = false;
      }
      return;
    }

    const e = edges[c.edgeId], L = laneLen(c);
    const multi = isMultiLane(e);
    const cruise = SPEED[e.kind] * (multi && c.laneIndex === 1 ? 1.12 : 1.0);
    let target = cruise;

    // Smooth lateral lane-offset convergence (for highway/ring lane changes)
    const desiredOff = laneOffset(e, c.laneIndex);
    const offDiff = desiredOff - c.laneOffsetCur;
    const maxLatStep = 3.2 * dt;
    if (Math.abs(offDiff) <= maxLatStep) c.laneOffsetCur = desiredOff;
    else c.laneOffsetCur += Math.sign(offDiff) * maxLatStep;

    const enterBack = Math.min(6.5, L * 0.25);
    const toEnd = L - c.s;
    const node = endNode(c);
    const isSig = signalized.has(node);
    const junction = !isSig && degree(node) >= 3;

    // Closest constraint gap for IDM
    let bestGap = Infinity, bestLeadSpd = 0;

    if (isSig) {
      const [adx, adz] = approachDir(c);
      const phase = signalPhase(node, simTime, adx, adz);
      // stop before the crosswalk (~10 m before node centre) on red/yellow; clear if already inside
      if (phase !== 'green' && toEnd > 6.5 && toEnd < 44) {
        const stopDist = toEnd - 10;
        if (stopDist < bestGap) { bestGap = Math.max(0.1, stopDist); bestLeadSpd = 0; }
      }
    } else if (junction && !c.waited) {
      const stopDist = toEnd - (enterBack + 1.0);
      if (stopDist > 0 && stopDist < 32) {
        target = Math.min(target, Math.max(1.5, Math.sqrt(2 * 4 * stopDist)));
      }
    }

    // Follow the car ahead in the same lane
    let leader = null;
    for (let i = 0; i < cars.length; i++) {
      const o = cars[i];
      if (o !== c && !o.turning && o.edgeId === c.edgeId && o.dir === c.dir && o.laneIndex === c.laneIndex && o.s > c.s) {
        if (!leader || o.s < leader.s) leader = o;
      }
    }
    if (leader) {
      const lGap = leader.s - c.s - (SHAPES[c.shape].hz + SHAPES[leader.shape].hz);
      // Highway / ring overtaking when leader is slow and adjacent lane is clear
      if (multi && c.laneChangeCooldown <= 0 && lGap < 28 && leader.speed < cruise * 0.78 && toEnd > 35) {
        const altLane = c.laneIndex === 0 ? 1 : 0;
        let altClear = true;
        for (let i = 0; i < cars.length; i++) {
          const o = cars[i];
          if (o !== c && !o.turning && o.edgeId === c.edgeId && o.dir === c.dir && o.laneIndex === altLane) {
            const ds = o.s - c.s;
            if (ds > -14 && ds < 28) { altClear = false; break; }
          }
        }
        if (altClear) {
          c.laneIndex = altLane;
          c.laneChangeCooldown = 4.0;
          leader = null;
        }
      }
      if (leader && lGap < bestGap) {
        bestGap = lGap;
        bestLeadSpd = leader.speed;
      }
    }

    if (obstacles.length) {
      const og = obstacleGap(c);
      if (og.gap < bestGap) { bestGap = og.gap; bestLeadSpd = og.speed; }
    }

    if (c.stop > 0) {
      c.stop -= dt;
      c.speed = Math.max(0, c.speed - IDM_MAX_DECEL * dt);
    } else {
      const acc = idmAccel(c.speed, target, bestGap, bestLeadSpd);
      c.speed = Math.max(0, c.speed + acc * dt);
    }

    c.s += c.speed * dt;
    c.wheelSpin += c.speed * dt;

    if (leader && c.s > leader.s - MIN_GAP) {
      c.s = leader.s - MIN_GAP;
      c.speed = Math.min(c.speed, leader.speed);
    }

    if (c.s >= L - enterBack) {
      c.s = L - enterBack;
      if (junction && !c.waited && c.stop <= 0) { c.stop = STOP_SEC; c.waited = true; return; }
      if (c.stop > 0) return;
      // Pick the next road at this node; U-turn only at dead ends (zero-alloc)
      outScratch.length = 0;
      const adjList = adj.get(node);
      if (adjList) for (let i = 0; i < adjList.length; i++) { const x = adjList[i]; if (x !== e && x.kind !== 'dirt') outScratch.push(x); }
      const next = outScratch.length ? outScratch[Math.floor(rng() * outScratch.length)] : e;
      const nextDir = next.a === node ? 1 : -1;
      const nextLane = isMultiLane(next) ? (c.laneIndex & 1) : 0;

      // Check node occupancy & next-edge entry clearance before entering the junction
      let blocked = isNodeBusy(node, c);
      if (!blocked) {
        for (let i = 0; i < cars.length; i++) {
          const o = cars[i];
          if (!o.turning && o.edgeId === next.id && o.dir === nextDir && o.laneIndex === nextLane && o.s < ENTRY_CLEAR) {
            blocked = true;
            break;
          }
        }
      }
      if (blocked) {
        c.speed = Math.max(0, c.speed - IDM_MAX_DECEL * dt);
        return;
      }
      startTurn(c, e, node, next, nextDir, nextLane);
    }
  }

  // ---- rendering ----------------------------------------------------------------------------
  let meshes = null;
  let lightsMesh = null;
  let lightsMat = null;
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
    lightsMat = new THREE.MeshBasicMaterial({ vertexColors: true, color: 0x999999 });
    lightsMesh = new THREE.InstancedMesh(lightsGeometry(), lightsMat, opts.count);
    lightsMesh.count = 0;
    lightsMesh.frustumCulled = false;
    lightsMesh.name = 'traffic-lights';
    scene.add(lightsMesh);
  }

  // full models for the nearest cars: a pool per shape, built on first use and reused
  const near = scene && opts.near ? opts.near : null;
  const pool = SHAPES.map(() => []); // {vis, car}
  const nearSet = new Set();
  const outScratch = [];
  const candPool = [];
  const shapeCounts = [0, 0, 0];
  const dynPayload = {
    rpm: 1200,
    speedMs: 0,
    steerAngle: 0,
    wheelStates: [
      { spinAngle: 0 }, { spinAngle: 0 }, { spinAngle: 0 }, { spinAngle: 0 },
    ],
    lightStates: { brake: 0, reverse: 0, hlL: 1, hlR: 1, tlL: 1, tlR: 1 },
  };

  function setHeadlights(on) {
    headlightsOn = !!on;
    for (let s = 0; s < pool.length; s++) {
      const list = pool[s];
      for (let i = 0; i < list.length; i++) {
        if (list[i].vis && list[i].vis.setHeadlights) list[i].vis.setHeadlights(headlightsOn);
      }
    }
    if (lightsMat && lightsMat.color) {
      lightsMat.color.setHex(headlightsOn ? 0xffffff : 0x888888);
    }
  }

  const _slopeRes = { gy: 0, pitch: 0, roll: 0 };
  function sampleSlope(c, out) {
    const sh = SHAPES[c.shape];
    const fx = -Math.sin(c.yaw), fz = -Math.cos(c.yaw);
    const rx = Math.cos(c.yaw), rz = -Math.sin(c.yaw);
    const hl = sh.hz * 0.78, hw = sh.hx * 0.85;
    const hF = H(c.x + fx * hl, c.z + fz * hl);
    const hB = H(c.x - fx * hl, c.z - fz * hl);
    const hR = H(c.x + rx * hw, c.z + rz * hw);
    const hL = H(c.x - rx * hw, c.z - rz * hw);
    out.gy = (hF + hB + hR + hL) * 0.25;
    out.pitch = Math.max(-0.45, Math.min(0.45, Math.atan2(hF - hB, hl * 2)));
    out.roll = Math.max(-0.45, Math.min(0.45, Math.atan2(hR - hL, hw * 2)));
  }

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
    // partial selection sort for the nearest near.count entries (zero allocation)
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
      let p = null;
      for (let i = 0; i < list.length; i++) if (list[i].car === c) { p = list[i]; break; }
      if (!p) {
        for (let i = 0; i < list.length; i++) if (!list[i].car) { p = list[i]; break; }
        if (!p) {
          const vis = near.build(SHAPES[c.shape].specKey);
          if (vis.setHeadlights) vis.setHeadlights(headlightsOn);
          p = { vis, car: null };
          list.push(p);
          scene.add(p.vis.root);
        }
        p.car = c;
        if (p.vis.setPaintColor) p.vis.setPaintColor(c.color);
        if (p.vis.setHeadlights) p.vis.setHeadlights(headlightsOn);
      }
    }
    for (let si = 0; si < pool.length; si++) {
      const list = pool[si];
      for (let i = 0; i < list.length; i++) {
        const p = list[i];
        const c = p.car, r = p.vis.root, sh = p.vis.shadow;
        r.visible = !!c;
        if (sh) sh.visible = !!c;
        if (!c) continue;
        const s = p.vis.spec || {};
        sampleSlope(c, _slopeRes);
        // a physics car at rest sits with its body centre halfHeight above the visual road surface
        r.position.set(c.x, _slopeRes.gy + ROAD_LIFT + (s.halfHeight || 0.6), c.z);
        r.rotation.order = 'YXZ';
        r.rotation.set(_slopeRes.pitch, c.yaw, _slopeRes.roll);
        if (sh) {
          sh.position.set(c.x, _slopeRes.gy + ROAD_LIFT + 0.04, c.z);
          sh.rotation.order = 'YXZ';
          sh.rotation.set(_slopeRes.pitch, c.yaw, _slopeRes.roll);
        }
        if (typeof p.vis.updateDynamicParts === 'function') {
          const wr = s.wheelRadius || 0.36;
          const spin = -(c.wheelSpin / wr);
          dynPayload.rpm = 900 + Math.min(4600, c.speed * 145);
          dynPayload.speedMs = c.speed;
          dynPayload.steerAngle = c.steerAngle;
          for (let w = 0; w < 4; w++) dynPayload.wheelStates[w].spinAngle = spin;
          dynPayload.lightStates.brake = c.braking ? 1 : 0;
          p.vis.updateDynamicParts(lastDt, dynPayload);
        }
      }
    }
  }

  const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _euler = new THREE.Euler(0, 0, 0, 'YXZ');
  const _p = new THREE.Vector3(), _s = new THREE.Vector3(1, 1, 1), _ls = new THREE.Vector3(1, 1, 1), _c = new THREE.Color();
  function render() {
    if (!meshes) return;
    const n = shapeCounts;
    n[0] = 0; n[1] = 0; n[2] = 0;
    let lightCount = 0;
    for (let i = 0; i < cars.length; i++) {
      const c = cars[i];
      if (nearSet.has(c)) continue;
      const sh = SHAPES[c.shape];
      const m = meshes[c.shape];
      sampleSlope(c, _slopeRes);
      _euler.set(_slopeRes.pitch, c.yaw, _slopeRes.roll, 'YXZ');
      _q.setFromEuler(_euler);
      _p.set(c.x, _slopeRes.gy + ROAD_LIFT, c.z);
      _m.compose(_p, _q, _s);
      m.setMatrixAt(n[c.shape], _m);
      m.setColorAt(n[c.shape], _c.setHex(c.color));
      n[c.shape]++;
      if (lightsMesh) {
        _ls.set(sh.hx, 1, sh.hz);
        _m.compose(_p, _q, _ls);
        lightsMesh.setMatrixAt(lightCount++, _m);
      }
    }
    for (let i = 0; i < meshes.length; i++) {
      const m = meshes[i];
      m.count = n[i];
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
    }
    if (lightsMesh) {
      lightsMesh.count = lightCount;
      lightsMesh.instanceMatrix.needsUpdate = true;
    }
  }

  function touching(c, sims) {
    const sh = SHAPES[c.shape];
    for (let i = 0; i < sims.length; i++) {
      const s = sims[i];
      if (!s || !s.pos) continue;
      const dx = s.pos.x - c.x, dz = s.pos.z - c.z;
      if (dx * dx + dz * dz > 144) continue;
      const sp = s.spec || { halfWidth: 0.9, halfLength: 2.2 };
      if (nearOBB(s.pos.x, s.pos.z, sp.halfWidth, sp.halfLength, s.yaw || 0, c.x, c.z, sh.hx, sh.hz, c.yaw, 0.6)) return true;
    }
    return false;
  }

  const simsScratch = [];

  /** walkers: people in the road ({x, z}); viewDir: optional camera forward {x, z} */
  function update(px, pz, dt, playerSim, otherSims, walkers, viewDir) {
    simTime += dt;
    lastDt = dt > 0 ? dt : 1 / 60;
    let vx = 0, vz = 0;
    if (viewDir && (viewDir.x || viewDir.z)) {
      const vl = Math.hypot(viewDir.x, viewDir.z) || 1;
      vx = viewDir.x / vl;
      vz = viewDir.z / vl;
    } else if (playerSim) {
      vx = -Math.sin(playerSim.yaw || 0);
      vz = -Math.cos(playerSim.yaw || 0);
    }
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
    for (let k = 0; k < (filling ? 12 : 4) && cars.length < want; k++) trySpawn(px, pz, vx, vz, filling);

    simsScratch.length = 0;
    if (playerSim) simsScratch.push(playerSim);
    if (otherSims) {
      for (let i = 0; i < otherSims.length; i++) if (otherSims[i]) simsScratch.push(otherSims[i]);
    }
    obstacles.length = 0;
    for (let i = 0; i < simsScratch.length; i++) {
      const s = simsScratch[i];
      if (s && s.pos) {
        const r = s.spec && s.spec.halfLength ? s.spec.halfLength : 2.3;
        const svx = s.vel ? s.vel.x : 0, svz = s.vel ? s.vel.z : 0;
        pushObstacle(s.pos.x, s.pos.z, r, 2.4, svx, svz);
      }
    }
    if (walkers) {
      for (let i = 0; i < walkers.length; i++) {
        const w = walkers[i];
        if (w) pushObstacle(w.x, w.z, 0.6, 1.7, 0, 0);
      }
    }

    // leaders first so followers see where they are now
    cars.sort((a, b) => (a.edgeId - b.edgeId) || (a.dir - b.dir) || (a.laneIndex - b.laneIndex) || (b.s - a.s));
    const invDt = 1 / Math.max(dt, 1e-4);
    for (let i = 0; i < cars.length; i++) {
      const c = cars[i];
      advance(c, dt);
      place(c);
      const yawRate = wrapAngle(c.yaw - c.prevYaw) * invDt;
      const targetSteer = Math.max(-0.55, Math.min(0.55, yawRate * 0.45));
      c.steerAngle += (targetSteer - c.steerAngle) * Math.min(1, dt * 10);
      c.braking = (c.speed < c.prevSpeed - 0.5 * dt) || c.speed < 0.45 || c.stop > 0;
    }
    for (let i = cars.length - 1; i >= 0; i--) {
      const c = cars[i];
      if (Math.hypot(c.x - px, c.z - pz) > DESPAWN) { cars.splice(i, 1); continue; }
      if (touching(c, simsScratch)) {
        const ok = opts.onPromote({ x: c.x, z: c.z, yaw: c.yaw, speed: c.speed, specKey: SHAPES[c.shape].specKey, color: c.color });
        if (ok) cars.splice(i, 1);
      }
    }
    pickNear(px, pz);
    render();
  }

  return {
    update,
    setHeadlights,
    getSimTime: () => simTime,
    cars: () => cars.map((c) => ({ id: c.id, x: c.x, z: c.z, yaw: c.yaw, speed: c.speed, edgeId: c.edgeId, dir: c.dir, laneIndex: c.laneIndex, s: c.s, hx: SHAPES[c.shape].hx, hz: SHAPES[c.shape].hz })),
    dispose() {
      cars.length = 0;
      if (meshes) for (const m of meshes) { if (scene) scene.remove(m); m.geometry.dispose(); }
      if (meshes) meshes[0].material.dispose();
      if (lightsMesh) { if (scene) scene.remove(lightsMesh); lightsMesh.geometry.dispose(); lightsMat.dispose(); lightsMesh = null; lightsMat = null; }
      for (const list of pool) for (const p of list) { if (scene) scene.remove(p.vis.root); p.vis.root.traverse((o) => { if (o.geometry) o.geometry.dispose(); }); }
      for (const list of pool) list.length = 0;
      meshes = null;
    },
  };
}
