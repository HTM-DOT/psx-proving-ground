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
export const SPAWN_MIN = 120, SPAWN_BEHIND = 40, SPAWN_FILL = 25, SPAWN_MAX = 460, DESPAWN = 540;
const CAND_RADIUS = SPAWN_MAX + 40, CAND_REFRESH = 40, LANE_SPACING = 70;
const GAP = 12, ENTRY_CLEAR = 14, YIELD_SEC = 0.55;
const NEAR_DEFAULT_COUNT = 14, NEAR_LOW_COUNT = 6, NEAR_DEFAULT_RADIUS = 150, NEAR_HYSTERESIS = 25;
const IDM_ACCEL = 3.2, IDM_COMF_DECEL = 4.5, IDM_MAX_DECEL = 14.0, IDM_HEADWAY = 1.2, IDM_JAM = 3.8;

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

/** Tapered 3D frustum aligned with car axes (-Z front, +Z rear, +Y up) for sloped hoods/cabins/trunks. */
function addFrustum(b, bx, bzF, bzR, y0, tx, tzF, tzR, y1, colTop, colFront, colRear, colSides) {
  const bFL = [-bx, y0, bzF], bFR = [bx, y0, bzF], bRR = [bx, y0, bzR], bRL = [-bx, y0, bzR];
  const tFL = [-tx, y1, tzF], tFR = [tx, y1, tzF], tRR = [tx, y1, tzR], tRL = [-tx, y1, tzR];
  const dy = y1 - y0;
  // Front face (-Z)
  b.face(bFL, bFR, tFR, tFL, [0, tzF - bzF, -dy], colFront);
  // Rear face (+Z)
  b.face(bRR, bRL, tRL, tRR, [0, bzR - tzR, dy], colRear);
  // Left face (-X)
  b.face(bRL, bFL, tFL, tRL, [-dy, bx - tx, 0], colSides);
  // Right face (+X)
  b.face(bFR, bRR, tRR, tFR, [dy, bx - tx, 0], colSides);
  // Top face (+Y)
  b.face(tFL, tFR, tRR, tRL, [0, 1, 0], colTop);
}

/** Octagonal cylindrical wheel (axle along X, 8-sided circular tread in YZ plane + recessed hubcap). */
function addOctWheel(b, cx, cy, cz, radius, halfWidth, tireCol, hubCol) {
  const sides = 8;
  const xIn = cx - halfWidth, xOut = cx + halfWidth;
  const ringIn = [], ringOut = [];
  for (let k = 0; k < sides; k++) {
    const a = (k / sides) * Math.PI * 2;
    const py = cy + Math.cos(a) * radius;
    const pz = cz + Math.sin(a) * radius;
    ringIn.push(b.v(xIn, py, pz, k / sides, 0, tireCol));
    ringOut.push(b.v(xOut, py, pz, k / sides, 1, tireCol));
  }
  for (let k = 0; k < sides; k++) {
    const kn = (k + 1) % sides;
    const aMid = ((k + 0.5) / sides) * Math.PI * 2;
    b.quad(ringIn[k], ringIn[kn], ringOut[kn], ringOut[k], 0, Math.cos(aMid), Math.sin(aMid));
  }
  const cIn = b.v(xIn, cy, cz, 0.5, 0.5, tireCol);
  const cOut = b.v(xOut, cy, cz, 0.5, 0.5, tireCol);
  for (let k = 0; k < sides; k++) {
    const kn = (k + 1) % sides;
    b.tri(ringIn[k], ringIn[kn], cIn, -1, 0, 0);
    b.tri(ringOut[k], ringOut[kn], cOut, 1, 0, 0);
  }
  // Outer hubcap octagon slightly proud of the outward-facing sidewall
  const outSign = cx >= 0 ? 1 : -1;
  const hubX = cx + outSign * (halfWidth + 0.012);
  const hubR = radius * 0.52;
  const hubCenter = b.v(hubX, cy, cz, 0.5, 0.5, hubCol);
  const hubRing = [];
  for (let k = 0; k < sides; k++) {
    const a = (k / sides) * Math.PI * 2;
    hubRing.push(b.v(hubX, cy + Math.cos(a) * hubR, cz + Math.sin(a) * hubR, 0.5, 0.5, hubCol));
  }
  for (let k = 0; k < sides; k++) {
    b.tri(hubRing[k], hubRing[(k + 1) % sides], hubCenter, outSign, 0, 0);
  }
}

/** Sculpted mid/far LOD traffic mesh (no duplicate headlights/taillights — those live only in lightsGeometry). */
function shapeGeometry(sh) {
  const b = new Bucket();
  const body = [1, 1, 1];
  const bodyShade = [0.88, 0.88, 0.9];
  const roof = [0.95, 0.95, 0.96];
  const glass = [0.22, 0.28, 0.36];
  const trim = [0.18, 0.19, 0.21];
  const grille = [0.13, 0.14, 0.16];
  const bed = [0.17, 0.18, 0.2];
  const tire = [0.11, 0.11, 0.12];
  const hub = [0.58, 0.6, 0.63];
  const { hx, hz } = sh;

  if (sh.name === 'truck') {
    // Dark chassis frame & bumpers
    b.box(0, 0, 0.38, 0.66, hx * 0.86, hz * 0.98, 0, trim);
    b.box(0, -hz + 0.08, 0.42, 0.66, hx * 0.98, 0.10, 0, trim);
    b.box(0, hz - 0.08, 0.50, 0.86, hx * 0.96, 0.10, 0, trim);
    // Forward cab lower section (-Z)
    addFrustum(b, hx * 0.96, -hz, -hz + 2.15, 0.54, hx * 0.94, -hz + 0.06, -hz + 2.15, 1.62, body, bodyShade, bodyShade, body);
    // Dark radiator grille
    b.box(0, -hz + 0.02, 0.72, 1.38, hx * 0.46, 0.05, 0, grille);
    // Sculpted cab upper greenhouse with raked windshield
    addFrustum(b, hx * 0.92, -hz + 0.08, -hz + 2.12, 1.62, hx * 0.84, -hz + 0.48, -hz + 2.08, 2.74, roof, glass, bodyShade, glass);
    // Tall rear cargo box (neutral bright grey with subtle roof taper)
    const cargoCol = [0.86, 0.86, 0.88];
    addFrustum(b, hx, -hz + 2.26, hz, 0.86, hx * 0.98, -hz + 2.28, hz - 0.04, 3.36, [0.92, 0.92, 0.94], cargoCol, cargoCol, cargoCol);
    // 6 heavy octagonal cylindrical wheels (front steer + rear tandem axles)
    const wr = 0.46;
    for (const sx of [-1, 1]) {
      addOctWheel(b, sx * (hx - 0.10), wr, -hz + 1.15, wr, 0.16, tire, hub);
      addOctWheel(b, sx * (hx - 0.10), wr, hz - 1.15, wr, 0.17, tire, hub);
      addOctWheel(b, sx * (hx - 0.10), wr, hz - 2.20, wr, 0.17, tire, hub);
    }
  } else if (sh.name === 'van') {
    // Sculpted sloped-nose van
    b.box(0, 0, 0.28, 0.48, hx * 0.92, hz * 0.98, 0, trim);
    addFrustum(b, hx, -hz, hz, 0.40, hx * 0.96, -hz + 0.12, hz - 0.06, 1.12, body, bodyShade, bodyShade, body);
    b.box(0, -hz + 0.02, 0.58, 0.92, hx * 0.46, 0.04, 0, grille);
    // Raked windshield & full-length tapered van cabin
    addFrustum(b, hx * 0.94, -hz + 0.32, hz - 0.08, 1.12, hx * 0.84, -hz + 0.96, hz - 0.24, 1.94, roof, glass, glass, glass);
    const wr = 0.37;
    for (const sx of [-1, 1]) {
      addOctWheel(b, sx * (hx - 0.08), wr, -hz + 0.85, wr, 0.14, tire, hub);
      addOctWheel(b, sx * (hx - 0.08), wr, hz - 0.85, wr, 0.14, tire, hub);
    }
  } else if (sh.name === 'pickup') {
    // Coherent sculpted pickup4x4: undercarriage + tapered body + sloped hood + raked cab + open bed
    b.box(0, 0, 0.32, 0.50, hx * 0.90, hz * 0.97, 0, trim);
    b.box(0, -hz + 0.06, 0.40, 0.58, hx * 0.98, 0.08, 0, trim);
    b.box(0, hz - 0.06, 0.42, 0.60, hx * 0.96, 0.08, 0, trim);
    // Lower body tub
    addFrustum(b, hx, -hz, hz, 0.44, hx * 0.95, -hz + 0.09, hz - 0.05, 1.08, body, bodyShade, bodyShade, body);
    // Dark front grille
    b.box(0, -hz + 0.02, 0.64, 0.94, hx * 0.46, 0.04, 0, grille);
    // Gently sloped hood
    addFrustum(b, hx * 0.93, -hz + 0.10, -0.88, 1.06, hx * 0.88, -hz + 0.22, -0.86, 1.15, body, bodyShade, body, body);
    // Sculpted forward cab with raked windshield & upright rear glass
    addFrustum(b, hx * 0.92, -0.92, 0.44, 1.08, hx * 0.80, -0.46, 0.34, 1.82, roof, glass, glass, glass);
    // Recessed dark cargo bed liner
    b.box(0, hz * 0.52, 0.96, 1.09, hx * 0.84, hz * 0.44, 0, bed);
    // 4 rugged octagonal cylindrical wheels
    const wr = 0.40;
    for (const sx of [-1, 1]) {
      addOctWheel(b, sx * (hx - 0.08), wr, -hz + 0.92, wr, 0.15, tire, hub);
      addOctWheel(b, sx * (hx - 0.08), wr, hz - 0.92, wr, 0.15, tire, hub);
    }
  } else {
    // Sculpted sedan: low bumper/rockers, sloped hood, raked windshield & rear glass, tapered trunk
    b.box(0, 0, 0.24, 0.40, hx * 0.92, hz * 0.97, 0, trim);
    b.box(0, -hz + 0.05, 0.30, 0.50, hx * 0.98, 0.07, 0, trim);
    b.box(0, hz - 0.05, 0.32, 0.52, hx * 0.96, 0.07, 0, trim);
    // Lower body with subtle nose & tail taper
    addFrustum(b, hx, -hz, hz, 0.36, hx * 0.94, -hz + 0.08, hz - 0.06, 0.93, body, bodyShade, bodyShade, body);
    // Front grille
    b.box(0, -hz + 0.02, 0.54, 0.78, hx * 0.44, 0.04, 0, grille);
    // Sloped hood rising toward cowl
    addFrustum(b, hx * 0.92, -hz + 0.10, -0.76, 0.91, hx * 0.86, -hz + 0.24, -0.74, 0.99, body, bodyShade, body, body);
    // Sloped rear trunk deck
    addFrustum(b, hx * 0.90, 1.16, hz - 0.08, 0.92, hx * 0.84, 1.18, hz - 0.18, 0.98, body, body, bodyShade, body);
    // Sculpted greenhouse (raked windshield + tapered pillars + sloped rear window)
    addFrustum(b, hx * 0.88, -0.78, 1.20, 0.94, hx * 0.74, -0.22, 0.76, 1.46, roof, glass, glass, glass);
    // 4 octagonal cylindrical wheels
    const wr = 0.34;
    for (const sx of [-1, 1]) {
      addOctWheel(b, sx * (hx - 0.07), wr, -hz + 0.82, wr, 0.13, tire, hub);
      addOctWheel(b, sx * (hx - 0.07), wr, hz - 0.82, wr, 0.13, tire, hub);
    }
  }
  return b.geometry();
}

/** Single-source emissive headlight + taillight unit mesh scaled by (hx, 1, hz), cleanly offset from body fascia. */
function lightsGeometry() {
  const b = new Bucket();
  const head = [1.0, 0.95, 0.76];
  const tail = [1.0, 0.15, 0.12];
  for (const sx of [-1, 1]) {
    // Positioned at ±1.024 ± 0.008 so inner face sits cleanly proud of ±1.000 (zero Z-fighting on all shapes)
    b.box(sx * 0.66, -1.024, 0.66, 0.82, 0.17, 0.008, 0, head);
    b.box(sx * 0.70, 1.024, 0.68, 0.84, 0.16, 0.008, 0, tail);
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
 * @param {{count: number, seed?: number, onPromote: (car: {x:number,z:number,yaw:number,pitch:number,roll:number,speed:number,specKey:string,color:number}) => boolean,
 *   near?: {count?: number, radius?: number, detail?: 'high'|'low', build: (specKey: string) => any}}} opts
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
  function departDir(edge, dir) {
    const p = edge.pts;
    const [a, b] = dir > 0 ? [p[0], p[1]] : [p[p.length - 1], p[p.length - 2]];
    const dx = b.x - a.x, dz = b.z - a.z, l = Math.hypot(dx, dz) || 1;
    return [dx / l, dz / l];
  }

  /** True if car `o` currently occupies `laneIdx` (including its previous lane during lateral transitions). */
  function occupiesLane(o, laneIdx) {
    return o.laneIndex === laneIdx || (o.laneBlend < 1 && o.prevLaneIndex === laneIdx);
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

  // edges with a point near the player, refreshed as they move; spawning picks from these
  let cand = [], candNear = [], candLen = 0, candX = Infinity, candZ = Infinity, lastX = Infinity, lastZ = Infinity, fillLeft = 0;
  function refreshCandidates(px, pz) {
    if (Math.hypot(px - candX, pz - candZ) < CAND_REFRESH) return;
    candX = px; candZ = pz; cand = []; candNear = []; candLen = 0;
    const r2 = CAND_RADIUS * CAND_RADIUS;
    const midR2 = 280 * 280;
    const inR = (q) => (q.x - px) * (q.x - px) + (q.z - pz) * (q.z - pz) < r2;
    const inMid = (q) => (q.x - px) * (q.x - px) + (q.z - pz) * (q.z - pz) < midR2;
    for (const e of edges) {
      if (e.kind === 'dirt' || !e.pts.some(inR)) continue;
      cand.push(e.id);
      if (e.pts.some(inMid)) candNear.push(e.id);
      for (let i = 1; i < e.pts.length; i++) if (inR(e.pts[i]) || inR(e.pts[i - 1])) candLen += Math.hypot(e.pts[i].x - e.pts[i - 1].x, e.pts[i].z - e.pts[i - 1].z);
    }
  }

  function hasLaneCarNear(edgeId, dir, laneIndex, sVal, minDist) {
    for (let i = 0; i < cars.length; i++) {
      const o = cars[i];
      if (!o.turning && o.edgeId === edgeId && o.dir === dir && occupiesLane(o, laneIndex) && Math.abs(o.s - sVal) < minDist) return true;
    }
    return false;
  }

  function trySpawn(px, pz, vx, vz, filling) {
    if (!cand.length) return;
    for (let attempt = 0; attempt < 12; attempt++) {
      // Keep inner urban streets lively while still populating long avenues out to SPAWN_MAX (460 m)
      const useNear = candNear.length > 0 && (filling || rng() < 0.6);
      const src = useNear ? candNear : cand;
      const id = src[Math.floor(rng() * src.length)];
      const e = edges[id];
      const lIdx = isMultiLane(e) ? (rng() < 0.5 ? 0 : 1) : 0;
      const lOff = laneOffset(e, lIdx);
      const c = {
        id: nextId, edgeId: id, dir: rng() < 0.5 ? 1 : -1,
        laneIndex: lIdx, prevLaneIndex: lIdx, laneBlend: 1, laneOffsetCur: lOff,
        laneChangeCooldown: 0, s: 0, speed: 0, prevSpeed: 0, stop: 0, waited: false, committedSig: false,
        x: 0, z: 0, gy: 0, yaw: 0, prevYaw: 0, pitch: 0, roll: 0, steerAngle: 0, wheelSpin: 0, braking: false,
        shape: 0, color: 0,
        turning: false, turnT: 0, turnLen: 1, turnNode: -1, turnIsStraight: false,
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
      sampleSlope(c, _slopeRes);
      c.gy = _slopeRes.gy;
      c.pitch = _slopeRes.pitch;
      c.roll = _slopeRes.roll;
      nextId++;
      cars.push(c);
      return;
    }
  }

  // physics cars (the player, promoted traffic, AI) and road walkers ahead: brake & warn
  const obstacles = [];
  const obstaclePool = [];
  const _hornScratch = { x: 0, z: 0 };
  let _hornPending = false;
  function pushObstacle(x, z, r, lat, vx, vz, isWalker = false) {
    const idx = obstacles.length;
    let o = obstaclePool[idx];
    if (!o) { o = { x: 0, z: 0, r: 2.3, lat: 2.4, vx: 0, vz: 0, isWalker: false }; obstaclePool[idx] = o; }
    o.x = x; o.z = z; o.r = r; o.lat = lat; o.vx = vx; o.vz = vz; o.isWalker = isWalker;
    obstacles.push(o);
  }

  const _ogRes = { gap: Infinity, speed: 0, isWalker: false };
  function obstacleGap(c) {
    const fx = -Math.sin(c.yaw), fz = -Math.cos(c.yaw), hz = SHAPES[c.shape].hz;
    let gap = Infinity, leadSpd = 0, isWalker = false;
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
          isWalker = o.isWalker;
        }
      }
    }
    _ogRes.gap = gap;
    _ogRes.speed = leadSpd;
    _ogRes.isWalker = isWalker;
    return _ogRes;
  }

  /**
   * Check whether another traffic car occupies or conflicts with `nodeId` for `c`.
   * Opposing straight-through cars on the same edge (or collinear opposite leg) NEVER block each other;
   * only cross-traffic on different edges or oncoming traffic when making a left turn yields.
   */
  function isNodeBusy(nodeId, c, isLeftTurn) {
    const np = nodes[nodeId];
    if (!np) return false;
    const [adx, adz] = approachDir(c);
    const al = Math.hypot(adx, adz) || 1;
    const cFx = adx / al, cFz = adz / al;

    for (let i = 0; i < cars.length; i++) {
      const o = cars[i];
      if (o === c) continue;
      // Car currently executing a curve through this node
      if (o.turning && o.turnNode === nodeId) {
        if (!isLeftTurn && o.turnIsStraight) {
          const oFx = -Math.sin(o.yaw), oFz = -Math.cos(o.yaw);
          // Parallel opposing straight-through traffic in opposite lane does not conflict
          if (cFx * oFx + cFz * oFz < -0.82) continue;
        }
        return true;
      }
      if (o.turning) continue;
      // Same edge, same direction is handled by lane following
      if (o.edgeId === c.edgeId && o.dir === c.dir) continue;
      // Same edge, opposite direction: NEVER block straight/right; only yield on left turn if approaching
      if (o.edgeId === c.edgeId && o.dir !== c.dir) {
        if (!isLeftTurn) continue;
        if (endNode(o) === nodeId) {
          const d = Math.hypot(o.x - np.x, o.z - np.z);
          if (d < 14.0 && (o.speed > 0.8 || o.id < c.id)) return true;
        }
        continue;
      }
      // Different edge: check if opposing straight-through vs cross-traffic
      const d = Math.hypot(o.x - np.x, o.z - np.z);
      if (d >= 14.0) continue;
      const oFx = -Math.sin(o.yaw), oFz = -Math.cos(o.yaw);
      const dot = cFx * oFx + cFz * oFz;
      if (dot < -0.82) {
        // Collinear oncoming leg: only yield when making a left turn
        if (isLeftTurn && endNode(o) === nodeId && (o.speed > 0.8 || o.id < c.id)) return true;
        continue;
      }
      // Cross-traffic on another edge within the intersection conflict zone
      if (d < 10.5 && (o.speed > 0.8 || o.id < c.id)) return true;
    }
    return false;
  }

  /** True if another vehicle is actually occupying or approaching the conflict zone of unsignalized `nodeId`. */
  function hasConflictNearNode(nodeId, c) {
    const np = nodes[nodeId];
    if (!np) return false;
    const [adx, adz] = approachDir(c);
    const al = Math.hypot(adx, adz) || 1;
    const cFx = adx / al, cFz = adz / al;
    for (let i = 0; i < cars.length; i++) {
      const o = cars[i];
      if (o === c) continue;
      if (o.turning && o.turnNode === nodeId) return true;
      if (!o.turning && o.edgeId === c.edgeId) continue;
      const d = Math.hypot(o.x - np.x, o.z - np.z);
      if (d > 18.0) continue;
      const oFx = -Math.sin(o.yaw), oFz = -Math.cos(o.yaw);
      if (cFx * oFx + cFz * oFz < -0.82) continue; // opposing straight lane doesn't conflict
      if (d < 11.0 || (!o.turning && endNode(o) === nodeId && o.speed > 1.2)) return true;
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

    // Control point p1: tangent intersection clamped cleanly inside the intersection asphalt footprint
    const np = nodes[node];
    const maxHalfW = Math.max(e.width || 10, next.width || 10) * 0.5;
    let p1x = (p0x + p2x) * 0.5, p1z = (p0z + p2z) * 0.5;
    const det = t0x * t2z - t0z * t2x;
    const isStraight = Math.abs(det) <= 0.25 && (t0x * t2x + t0z * t2z) > 0.7;
    if (Math.abs(det) > 0.15) {
      const alpha = ((p2x - p0x) * t2z - (p2z - p0z) * t2x) / det;
      const maxAlpha = Math.min(maxHalfW + 2.5, 10.0);
      if (alpha > 0.5 && alpha < maxAlpha) {
        p1x = p0x + t0x * alpha;
        p1z = p0z + t0z * alpha;
      } else if (np) {
        p1x = (p1x + np.x) * 0.5;
        p1z = (p1z + np.z) * 0.5;
      }
    }
    // Clamp p1 inside the junction asphalt footprint so turns never sweep across sidewalks or parked cars
    if (np) {
      const dx1 = p1x - np.x, dz1 = p1z - np.z;
      const d1 = Math.hypot(dx1, dz1);
      const maxRad = maxHalfW * 0.85;
      if (d1 > maxRad) {
        const k = maxRad / d1;
        p1x = np.x + dx1 * k;
        p1z = np.z + dz1 * k;
      }
    }

    const chord = Math.hypot(p2x - p0x, p2z - p0z);
    const poly = Math.hypot(p1x - p0x, p1z - p0z) + Math.hypot(p2x - p1x, p2z - p1z);
    c.turning = true;
    c.turnT = 0;
    c.turnLen = Math.max(2.0, 0.5 * (chord + poly));
    c.turnNode = node;
    c.turnIsStraight = isStraight;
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
    const cSh = SHAPES[c.shape];

    // Smooth curve traversal across a junction with conflict-zone checks against other traffic cars
    if (c.turning) {
      const eNext = edges[c.nextEdgeId];
      const turnCruise = Math.min(SPEED[eNext.kind], c.turnIsStraight ? SPEED[eNext.kind] : 11.5);
      if (c.hornCooldown > 0) c.hornCooldown -= dt;
      let gap = Infinity, leadSpd = 0, walkerAhead = false;
      if (obstacles.length) {
        const og = obstacleGap(c);
        gap = og.gap; leadSpd = og.speed; walkerAhead = og.isWalker;
      }
      if (walkerAhead && gap < 12 && c.speed > 2.2 && !(c.hornCooldown > 0)) {
        c.hornCooldown = 3.5;
        _hornScratch.x = c.x; _hornScratch.z = c.z;
        _hornPending = true;
      }
      // Yield to other traffic cars (turning or straight) ahead in the intersection conflict zone
      const fx = -Math.sin(c.yaw), fz = -Math.cos(c.yaw);
      for (let i = 0; i < cars.length; i++) {
        const o = cars[i];
        if (o === c) continue;
        const dx = o.x - c.x, dz = o.z - c.z;
        if (dx * dx + dz * dz > 24 * 24) continue;
        const along = dx * fx + dz * fz;
        if (along <= 0) continue;
        const lat = Math.abs(dx * fz - dz * fx);
        const oSh = SHAPES[o.shape];
        if (lat < cSh.hx + oSh.hx + 0.85) {
          // Avoid deadlocks between two mutually facing stopped turning cars via id tie-break
          if (c.speed < 0.6 && o.speed < 0.6 && o.turning && c.id < o.id) continue;
          const oFx = -Math.sin(o.yaw), oFz = -Math.cos(o.yaw);
          const align = Math.abs(oFx * fx + oFz * fz);
          const oProj = oSh.hz * align + oSh.hx * (1 - align);
          const g = along - cSh.hz - oProj;
          if (g < gap) {
            gap = g;
            leadSpd = Math.max(0, (oFx * fx + oFz * fz) * o.speed);
          }
        }
      }
      let acc = idmAccel(c.speed, turnCruise, gap, leadSpd);
      if (walkerAhead && gap < 8.0 && c.speed > 0.8) acc = Math.min(acc, -IDM_MAX_DECEL * 1.5);
      c.speed = Math.max(0, c.speed + acc * dt);
      c.turnT += (c.speed * dt) / c.turnLen;
      c.wheelSpin += c.speed * dt;
      if (c.turnT >= 1) {
        c.turning = false;
        c.turnNode = -1;
        c.turnIsStraight = false;
        c.edgeId = c.nextEdgeId;
        c.dir = c.nextDir;
        c.laneIndex = c.nextLane;
        c.prevLaneIndex = c.laneIndex;
        c.laneBlend = 1;
        c.laneOffsetCur = laneOffset(edges[c.edgeId], c.laneIndex);
        c.s = c.nextS;
        c.waited = false;
        c.committedSig = false;
      }
      return;
    }

    const e = edges[c.edgeId], L = laneLen(c);
    const multi = isMultiLane(e);
    const cruise = SPEED[e.kind] * (multi && c.laneIndex === 1 ? 1.12 : 1.0);
    let target = cruise;

    // Smooth lateral lane-offset convergence (dual-lane occupancy stays active until laneBlend === 1)
    const desiredOff = laneOffset(e, c.laneIndex);
    const offDiff = desiredOff - c.laneOffsetCur;
    const maxLatStep = 3.2 * dt;
    if (Math.abs(offDiff) <= maxLatStep) {
      c.laneOffsetCur = desiredOff;
      c.laneBlend = 1;
      c.prevLaneIndex = c.laneIndex;
    } else {
      c.laneOffsetCur += Math.sign(offDiff) * maxLatStep;
      const prevOff = laneOffset(e, c.prevLaneIndex);
      const totalSpan = Math.abs(desiredOff - prevOff);
      c.laneBlend = totalSpan > 0.01 ? Math.max(0, Math.min(1, 1 - Math.abs(desiredOff - c.laneOffsetCur) / totalSpan)) : 1;
    }

    const enterBack = Math.min(6.5, L * 0.25);
    const toEnd = L - c.s;
    const node = endNode(c);
    const isSig = signalized.has(node);
    const junction = !isSig && degree(node) >= 3;

    // Closest constraint gap for IDM
    let bestGap = Infinity, bestLeadSpd = 0;
    let sigPhase = 'green';

    if (isSig) {
      const [adx, adz] = approachDir(c);
      sigPhase = signalPhase(node, simTime, adx, adz);
      const stopLineBack = Math.min(L * 0.35, Math.max(enterBack + 2.5, (e.width || 12) * 0.5 + 3.5));
      const distToStopLine = toEnd - stopLineBack - cSh.hz;
      if (sigPhase === 'green') {
        c.committedSig = distToStopLine < 0;
      } else if (sigPhase === 'yellow') {
        const comfBrakeDist = (c.speed * c.speed) / (2 * IDM_COMF_DECEL) + 1.5;
        if (!c.committedSig && distToStopLine > 0 && distToStopLine >= comfBrakeDist * 0.75 && toEnd < 52) {
          if (distToStopLine < bestGap) { bestGap = Math.max(0.1, distToStopLine); bestLeadSpd = 0; }
        } else if (distToStopLine <= comfBrakeDist * 0.75) {
          // Already past stop line or inside the yellow dilemma zone: commit cleanly instead of slamming on crosswalk
          c.committedSig = true;
        }
      } else if (!c.committedSig && distToStopLine >= -1.0 && toEnd < 52) {
        // Red phase before stop line: stop smoothly at the stop line
        const g = Math.max(0.1, distToStopLine);
        if (g < bestGap) { bestGap = g; bestLeadSpd = 0; }
      }
    } else if (junction && !c.waited) {
      const stopDist = toEnd - (enterBack + 1.0);
      if (stopDist > 0 && stopDist < 28 && hasConflictNearNode(node, c)) {
        target = Math.min(target, Math.max(2.0, Math.sqrt(2 * 4 * stopDist)));
      }
    }

    // Follow the car ahead occupying our current lane (or old lane during a lane transition)
    let leader = null;
    for (let i = 0; i < cars.length; i++) {
      const o = cars[i];
      if (o !== c && !o.turning && o.edgeId === c.edgeId && o.dir === c.dir && o.s > c.s) {
        if (occupiesLane(o, c.laneIndex) || (c.laneBlend < 1 && occupiesLane(o, c.prevLaneIndex))) {
          if (!leader || o.s < leader.s) leader = o;
        }
      }
    }
    if (leader) {
      const lGap = leader.s - c.s - (cSh.hz + SHAPES[leader.shape].hz);
      // Highway / ring overtaking when leader is slow and adjacent lane is clear
      if (multi && c.laneBlend >= 1 && c.laneChangeCooldown <= 0 && lGap < 28 && leader.speed < cruise * 0.78 && toEnd > 35) {
        const altLane = c.laneIndex === 0 ? 1 : 0;
        let altClear = true;
        for (let i = 0; i < cars.length; i++) {
          const o = cars[i];
          if (o !== c && !o.turning && o.edgeId === c.edgeId && o.dir === c.dir && occupiesLane(o, altLane)) {
            const ds = o.s - c.s;
            if (ds > -14 && ds < 28) { altClear = false; break; }
          }
        }
        if (altClear) {
          c.prevLaneIndex = c.laneIndex;
          c.laneIndex = altLane;
          c.laneBlend = 0;
          c.laneChangeCooldown = 4.0;
          leader = null;
        }
      }
      if (leader && lGap < bestGap) {
        bestGap = lGap;
        bestLeadSpd = leader.speed;
      }
    }

    if (c.hornCooldown > 0) c.hornCooldown -= dt;
    let walkerAhead = false;
    if (obstacles.length) {
      const og = obstacleGap(c);
      if (og.gap < bestGap) { bestGap = og.gap; bestLeadSpd = og.speed; walkerAhead = og.isWalker; }
    }
    if (walkerAhead && bestGap < 14 && c.speed > 2.2 && !(c.hornCooldown > 0)) {
      c.hornCooldown = 3.5;
      _hornScratch.x = c.x; _hornScratch.z = c.z;
      _hornPending = true;
    }

    if (c.stop > 0) {
      c.stop -= dt;
      c.speed = Math.max(0, c.speed - IDM_MAX_DECEL * dt);
    } else {
      let acc = idmAccel(c.speed, target, bestGap, bestLeadSpd);
      if (walkerAhead && bestGap < 8.5 && c.speed > 0.6) {
        acc = Math.min(acc, -IDM_MAX_DECEL * 1.55);
      }
      c.speed = Math.max(0, c.speed + acc * dt);
    }

    const prevS = c.s;
    if (leader) {
      // Proportional minimum center-to-center spacing (no backward teleportation)
      const minGap = cSh.hz + SHAPES[leader.shape].hz + 2.8;
      const maxS = Math.max(prevS, leader.s - minGap);
      if (c.s + c.speed * dt > maxS) {
        c.s = maxS;
        c.speed = Math.min(c.speed, leader.speed, Math.max(0, (maxS - prevS) / Math.max(dt, 1e-4)));
      } else {
        c.s += c.speed * dt;
      }
    } else {
      c.s += c.speed * dt;
    }
    c.wheelSpin += Math.max(0, c.s - prevS);

    if (c.s >= L - enterBack) {
      c.s = L - enterBack;
      // Do not enter a red-light intersection unless already legally committed past the stop line
      if (isSig && sigPhase === 'red' && !c.committedSig) {
        c.speed = Math.max(0, c.speed - IDM_MAX_DECEL * dt);
        return;
      }
      if (junction && !c.waited && c.stop <= 0) {
        c.waited = true;
        if (hasConflictNearNode(node, c)) {
          c.stop = YIELD_SEC;
          return;
        }
      }
      if (c.stop > 0) return;
      // Pick the next road at this node; U-turn only at dead ends (zero-alloc)
      outScratch.length = 0;
      const adjList = adj.get(node);
      if (adjList) for (let i = 0; i < adjList.length; i++) { const x = adjList[i]; if (x !== e && x.kind !== 'dirt') outScratch.push(x); }
      const next = outScratch.length ? outScratch[Math.floor(rng() * outScratch.length)] : e;
      const nextDir = next.a === node ? 1 : -1;
      const nextLane = isMultiLane(next) ? (c.laneIndex & 1) : 0;

      // Determine whether this maneuver is a left turn (requires yielding to oncoming traffic)
      const [adx, adz] = approachDir(c);
      const al = Math.hypot(adx, adz) || 1;
      const [nFx, nFz] = departDir(next, nextDir);
      const turnCross = (adx / al) * nFz - (adz / al) * nFx;
      const isLeftTurn = turnCross < -0.35;

      // Check node occupancy & next-edge entry clearance before entering the junction
      let blocked = isNodeBusy(node, c, isLeftTurn);
      if (!blocked) {
        for (let i = 0; i < cars.length; i++) {
          const o = cars[i];
          if (!o.turning && o.edgeId === next.id && o.dir === nextDir && occupiesLane(o, nextLane) && o.s < ENTRY_CLEAR) {
            blocked = true;
            break;
          }
        }
      }
      if (blocked) {
        c.speed = Math.max(0, c.speed - IDM_MAX_DECEL * dt);
        return;
      }
      c.committedSig = false;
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

  // full models for the nearest cars: a pool per shape, built on first use and reused, with ±25 m hysteresis
  const near = scene && opts.near ? {
    count: opts.near.count != null ? opts.near.count : (opts.near.detail === 'low' ? NEAR_LOW_COUNT : NEAR_DEFAULT_COUNT),
    radius: opts.near.radius != null ? opts.near.radius : NEAR_DEFAULT_RADIUS,
    build: opts.near.build,
  } : null;
  const pool = SHAPES.map(() => []); // {vis, car}
  const nearSet = new Set();
  const prevNearSet = new Set();
  let prevNearPx = Infinity, prevNearPz = Infinity;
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

  function pickNear(px, pz) {
    // Reset hysteresis cleanly if the camera/player teleported
    if (Math.hypot(px - prevNearPx, pz - prevNearPz) > NEAR_HYSTERESIS) {
      prevNearSet.clear();
    } else {
      prevNearSet.clear();
      for (const c of nearSet) prevNearSet.add(c);
    }
    prevNearPx = px;
    prevNearPz = pz;
    nearSet.clear();
    if (!near) return;

    const enterR = near.radius;
    const exitR = enterR + NEAR_HYSTERESIS;
    let candCount = 0;
    for (let i = 0; i < cars.length; i++) {
      const c = cars[i], d = Math.hypot(c.x - px, c.z - pz);
      const wasNear = prevNearSet.has(c);
      if (d <= (wasNear ? exitR : enterR)) {
        let slot = candPool[candCount];
        if (!slot) { slot = { d: 0, effD: 0, c: null }; candPool[candCount] = slot; }
        slot.d = d;
        // ±25 m hysteresis bias keeps already-promoted models from popping back and forth at the boundary
        slot.effD = wasNear ? d - NEAR_HYSTERESIS : d;
        slot.c = c;
        candCount++;
      }
    }
    // partial selection sort for the nearest near.count entries (zero allocation)
    const take = Math.min(near.count, candCount);
    for (let i = 0; i < take; i++) {
      let best = i;
      for (let j = i + 1; j < candCount; j++) if (candPool[j].effD < candPool[best].effD) best = j;
      if (best !== i) { const t = candPool[i]; candPool[i] = candPool[best]; candPool[best] = t; }
      nearSet.add(candPool[i].c);
    }
    for (const list of pool) for (const p of list) if (p.car && !nearSet.has(p.car)) p.car = null;
    let builtThisFrame = 0;
    for (const c of nearSet) {
      const list = pool[c.shape];
      let p = null;
      for (let i = 0; i < list.length; i++) if (list[i].car === c) { p = list[i]; break; }
      if (!p) {
        for (let i = 0; i < list.length; i++) if (!list[i].car) { p = list[i]; break; }
        if (!p) {
          if (builtThisFrame >= 1) {
            nearSet.delete(c);
            continue;
          }
          builtThisFrame++;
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
        // a physics car at rest sits with its body centre halfHeight above the visual road surface
        r.position.set(c.x, c.gy + ROAD_LIFT + (s.halfHeight || 0.6), c.z);
        r.rotation.order = 'YXZ';
        r.rotation.set(c.pitch, c.yaw, c.roll);
        if (sh) {
          sh.position.set(c.x, c.gy + ROAD_LIFT + 0.04, c.z);
          sh.rotation.order = 'YXZ';
          sh.rotation.set(c.pitch, c.yaw, c.roll);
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
      _euler.set(c.pitch, c.yaw, c.roll, 'YXZ');
      _q.setFromEuler(_euler);
      _p.set(c.x, c.gy + ROAD_LIFT, c.z);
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
  const carsOutScratch = [];
  const carsOutPool = [];
  let frameCount = 0;
  const SLOPE_FULL_DIST_SQ = 160 * 160;

  /** walkers: people in the road ({x, z}); viewDir: optional camera forward {x, z} */
  function update(px, pz, dt, playerSim, otherSims, walkers, viewDir) {
    frameCount++;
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
        if (w) pushObstacle(w.x, w.z, 1.15, 1.9, 0, 0, true);
      }
    }

    // leaders first so followers see where they are now
    cars.sort((a, b) => (a.edgeId - b.edgeId) || (a.dir - b.dir) || (a.laneIndex - b.laneIndex) || (b.s - a.s));
    const invDt = 1 / Math.max(dt, 1e-4);
    const slopeAlpha = Math.min(1, dt * 8);
    for (let i = 0; i < cars.length; i++) {
      const c = cars[i];
      advance(c, dt);
      place(c);
      // Spring-damped suspension smoothing over terrain facets; throttle distant cars (>160m) to 1/4 rate
      const cdx = c.x - px, cdz = c.z - pz;
      if (cdx * cdx + cdz * cdz <= SLOPE_FULL_DIST_SQ || ((frameCount + c.id) & 3) === 0) {
        sampleSlope(c, _slopeRes);
        c.gy = _slopeRes.gy;
        c.pitch += (_slopeRes.pitch - c.pitch) * slopeAlpha;
        c.roll += (_slopeRes.roll - c.roll) * slopeAlpha;
      } else {
        c.gy = H(c.x, c.z);
      }
      const yawRate = wrapAngle(c.yaw - c.prevYaw) * invDt;
      const targetSteer = Math.max(-0.55, Math.min(0.55, yawRate * 0.45));
      c.steerAngle += (targetSteer - c.steerAngle) * Math.min(1, dt * 10);
      c.braking = (c.speed < c.prevSpeed - 0.5 * dt) || c.speed < 0.45 || c.stop > 0;
    }
    for (let i = cars.length - 1; i >= 0; i--) {
      const c = cars[i];
      if (Math.hypot(c.x - px, c.z - pz) > DESPAWN) { cars.splice(i, 1); continue; }
      if (touching(c, simsScratch)) {
        const ok = opts.onPromote({
          x: c.x, z: c.z, yaw: c.yaw, pitch: c.pitch, roll: c.roll,
          speed: c.speed, specKey: SHAPES[c.shape].specKey, color: c.color,
        });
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
    consumeHorn() {
      if (!_hornPending) return null;
      _hornPending = false;
      return _hornScratch;
    },
    cars() {
      carsOutScratch.length = cars.length;
      for (let i = 0; i < cars.length; i++) {
        const c = cars[i];
        const sh = SHAPES[c.shape];
        let o = carsOutPool[i];
        if (!o) {
          o = { id: 0, x: 0, z: 0, yaw: 0, pitch: 0, roll: 0, speed: 0, edgeId: 0, dir: 0, laneIndex: 0, s: 0, hx: 0, hz: 0 };
          carsOutPool[i] = o;
        }
        o.id = c.id; o.x = c.x; o.z = c.z; o.yaw = c.yaw; o.pitch = c.pitch; o.roll = c.roll;
        o.speed = c.speed; o.edgeId = c.edgeId; o.dir = c.dir; o.laneIndex = c.laneIndex;
        o.s = c.s; o.hx = sh.hx; o.hz = sh.hz;
        carsOutScratch[i] = o;
      }
      return carsOutScratch;
    },
    dispose() {
      cars.length = 0;
      carsOutScratch.length = 0;
      nearSet.clear();
      prevNearSet.clear();
      if (meshes) {
        const mat = meshes[0] && meshes[0].material;
        for (const m of meshes) {
          if (scene) scene.remove(m);
          if (m.geometry) m.geometry.dispose();
          if (typeof m.dispose === 'function') m.dispose();
        }
        if (mat && typeof mat.dispose === 'function') mat.dispose();
      }
      if (lightsMesh) {
        if (scene) scene.remove(lightsMesh);
        if (lightsMesh.geometry) lightsMesh.geometry.dispose();
        if (typeof lightsMesh.dispose === 'function') lightsMesh.dispose();
        if (lightsMat && typeof lightsMat.dispose === 'function') lightsMat.dispose();
        lightsMesh = null;
        lightsMat = null;
      }
      for (const list of pool) {
        for (const p of list) {
          if (scene) scene.remove(p.vis.root);
          if (typeof p.vis.dispose === 'function') p.vis.dispose();
          else p.vis.root.traverse((o) => { if (o.geometry) o.geometry.dispose(); });
        }
      }
      for (const list of pool) list.length = 0;
      meshes = null;
    },
  };
}
