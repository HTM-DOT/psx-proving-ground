import { makeRng, hash2i } from './rng.js';
import { roadIndex, clearOfRoads } from './lots.js';
import { hypot2 } from '../../shared/math.js';

// Street level of the open world, as plain data (no THREE): sidewalks with curbs, crossings,
// what each building is for and where its door is, and the street furniture around them.
// Everything is derived from the region (seeded), so it never needs to be stored or sent.
//
// Conventions: an edge runs a -> b; "side" s is +1 or -1 and puts a point at s * (-tz, tx)
// from the centre line (lots.js uses the same sign for the building it puts on that side).
// Along-distance `a` is measured in metres from edge.a.

export const CURB = 0.15; // sidewalk top above the road surface
const PED = { street: 1, avenue: 1 };
export const isPedEdge = (e) => !!PED[e.kind];

/** Downtown sidewalks reach the facades (3 m); residential streets get a comfortable 2 m walk. */
export function sidewalkWidth(e, settlements) {
  const metro = settlements.find((s) => s.kind === 'metro');
  const a = e.pts[0], b = e.pts[e.pts.length - 1];
  const mx = (a.x + b.x) / 2, mz = (a.z + b.z) / 2;
  return metro && hypot2(mx - metro.x, mz - metro.z) < 1050 ? 3.0 : 2.0;
}

const cross = (ux, uz, vx, vz) => ux * vz - uz * vx;
const hash01 = (a, b, s) => hash2i(Math.round(a * 10), Math.round(b * 10), s) / 4294967296;

// ---- signalized junctions & deterministic traffic light cycle ----------------------------------

// A real city cycle: 12 s green, 3 s yellow and 1 s all-red per direction. The old 14 s cycle
// (6 s green) left a wide avenue's crosswalk red for cars only 7 s, too short to ever walk across.
export const SIGNAL_CYCLE = 32;
/** Centre of a curb-parked car, measured in from the road edge (at most 5 cm further in). */
export const PARKED_FROM_CURB = 1.15;
const SIG_GREEN = 12, SIG_YELLOW = 3, SIG_HALF = 16;

/** True if node `nodeId` is a signalized urban avenue junction (degree >= 4, meets an avenue). */
export function isSignalizedNode(nodeId, roads) {
  const n = roads && roads.nodes ? roads.nodes[nodeId] : null;
  if (!n) return false;
  const metro = (roads.settlements || []).find((s) => s.kind === 'metro');
  if (metro && hypot2(n.x - metro.x, n.z - metro.z) >= 1350) return false;
  let deg = 0, hasAvenue = false;
  for (const e of roads.edges) {
    if (e.kind === 'dirt') continue;
    if (e.a === nodeId || e.b === nodeId) {
      deg++;
      if (e.kind === 'avenue') hasAvenue = true;
    }
  }
  return deg >= 4 && hasAvenue;
}

/**
 * Deterministic signal phase ('green' | 'yellow' | 'red') for traffic approaching `nodeId`
 * along direction `(dx, dz)` at simulation time `timeSec`.
 */
export function signalPhase(nodeId, timeSec, dx, dz) {
  const ns = Math.abs(dz) >= Math.abs(dx);
  const t = signalCycleTime(nodeId, timeSec);
  const local = ns ? t : (t - SIG_HALF + SIGNAL_CYCLE) % SIGNAL_CYCLE;
  return local < SIG_GREEN ? 'green' : local < SIG_GREEN + SIG_YELLOW ? 'yellow' : 'red';
}

function signalCycleTime(nodeId, timeSec) {
  const offset = ((nodeId * 3.7) % SIGNAL_CYCLE + SIGNAL_CYCLE) % SIGNAL_CYCLE;
  return (((timeSec + offset) % SIGNAL_CYCLE) + SIGNAL_CYCLE) % SIGNAL_CYCLE;
}

/** Seconds of red left for traffic approaching along (dx, dz); 0 while it is green or yellow. */
export function remainingRedSec(nodeId, timeSec, dx, dz) {
  const ns = Math.abs(dz) >= Math.abs(dx);
  const t = signalCycleTime(nodeId, timeSec);
  const local = ns ? t : (t - SIG_HALF + SIGNAL_CYCLE) % SIGNAL_CYCLE;
  return local >= SIG_GREEN + SIG_YELLOW ? SIGNAL_CYCLE - local : 0;
}

// ---- sidewalk layout (roads only) -------------------------------------------------------------

const layouts = new WeakMap();

/** Per-edge sidewalk geometry, trims at junctions and the corner points pedestrians walk between. */
export function sidewalkLayout(roads) {
  if (layouts.has(roads)) return layouts.get(roads);
  const nodes = roads.nodes, edges = roads.edges;
  const info = new Map(); // edge id -> {e, hw, sw, cum, len, trim:{a:{1,-1}, b:{1,-1}}, cross:{a,b}}
  const atNode = new Map();
  for (const e of edges) {
    if (e.kind === 'dirt') continue;
    for (const id of [e.a, e.b]) { if (!atNode.has(id)) atNode.set(id, []); atNode.get(id).push(e); }
    if (!isPedEdge(e)) continue;
    const cum = [0];
    for (let i = 1; i < e.pts.length; i++) cum.push(cum[i - 1] + hypot2(e.pts[i].x - e.pts[i - 1].x, e.pts[i].z - e.pts[i - 1].z));
    info.set(e.id, { e, hw: e.width / 2, sw: sidewalkWidth(e, roads.settlements), cum, len: cum[cum.length - 1], trim: { a: { 1: 0, '-1': 0 }, b: { 1: 0, '-1': 0 } }, corner: { a: { 1: 0, '-1': 0 }, b: { 1: 0, '-1': 0 } }, cross: { a: false, b: false } });
  }
  /** unit direction out of node `id` into edge e */
  function outDir(e, id) {
    const p = e.pts, [s, t] = e.a === id ? [p[0], p[1]] : [p[p.length - 1], p[p.length - 2]];
    const l = hypot2(t.x - s.x, t.z - s.z) || 1;
    return [(t.x - s.x) / l, (t.z - s.z) / l];
  }
  const prio = (e, o) => e.width > o.width || (e.width === o.width && e.id < o.id);
  const corners = new Map(); // node id -> [{edge, end, side, x, z, ang}]
  for (const [id, list] of atNode) {
    const n = nodes[id];
    for (const e of list) {
      const I = info.get(e.id);
      if (!I) continue;
      const end = e.a === id ? 'a' : 'b';
      const [dx, dz] = outDir(e, id);
      // the edge's +1 normal, in world space (independent of the end)
      const [tx, tz] = end === 'a' ? [dx, dz] : [-dx, -dz];
      let anyNeighbour = false, crossAt = 0;
      for (const s of [1, -1]) {
        const nx = -tz * s, nz = tx * s;
        let trim = 0, corner = 0;
        for (const o of list) {
          if (o === e) continue;
          const [ox, oz] = outDir(o, id);
          if (ox * nx + oz * nz < 0.15) continue; // not on this side
          const c1 = cross(ox, oz, dx, dz);
          if (Math.abs(c1) < 0.2) continue; // nearly straight on
          const c2 = cross(ox, oz, nx, nz), sg = Math.sign(c1);
          const oI = info.get(o.id), ohw = o.width / 2, osw = oI ? oI.sw : 0;
          const H = prio(e, o) || !oI ? ohw : ohw + osw;
          for (const l of [I.hw, I.hw + I.sw]) trim = Math.max(trim, (H - l * c2 * sg) / Math.abs(c1));
          const mid = ohw + osw / 2;
          corner = Math.max(corner, (mid - (I.hw + I.sw / 2) * c2 * sg) / Math.abs(c1));
          anyNeighbour = true;
        }
        I.trim[end][s] = Math.min(Math.max(0, trim), I.len / 2 - 0.5);
        I.corner[end][s] = Math.min(Math.max(0, corner), I.len / 2 - 0.5);
        crossAt = Math.max(crossAt, I.corner[end][s]);
      }
      I.cross[end] = anyNeighbour && list.length >= 3;
      // corner points: both ends of the crossing over this edge (or plain sidewalk ends)
      for (const s of [1, -1]) {
        const a = I.cross[end] ? crossAt : I.corner[end][s];
        const nx = -tz * s, nz = tx * s, l = I.hw + I.sw / 2;
        const x = n.x + dx * a + nx * l, z = n.z + dz * a + nz * l;
        if (!corners.has(id)) corners.set(id, []);
        corners.get(id).push({ edge: e.id, end, side: s, a: end === 'a' ? a : I.len - a, x, z, ang: Math.atan2(z - n.z, x - n.x) });
      }
      I.crossAt = I.crossAt || {};
      I.crossAt[end] = crossAt;
    }
  }
  for (const list of corners.values()) list.sort((p, q) => p.ang - q.ang);

  // PROP-73 & PROP-74: Unified corner polygons (3-segment curved curb arc + T-junction bridges)
  // computed once here and shared 1:1 by buildSidewalks() and makeCurbQuery().
  const intersect2D = (ox1, oz1, dx1, dz1, ox2, oz2, dx2, dz2) => {
    const det = dx1 * dz2 - dz1 * dx2;
    if (Math.abs(det) < 1e-4) return null;
    const t = ((ox2 - ox1) * dz2 - (oz2 - oz1) * dx2) / det;
    return { x: ox1 + dx1 * t, z: oz1 + dz1 * t, t };
  };
  const cornerPolys = [];
  for (const [id, edgeList] of atNode) {
    if (!edgeList || edgeList.length < 2) continue;
    const n = nodes[id];
    if (!n) continue;
    const dirs = [];
    for (let k = 0; k < edgeList.length; k++) {
      const e = edgeList[k];
      const [dx, dz] = outDir(e, id);
      dirs.push({ e, dx, dz, ang: Math.atan2(dz, dx) });
    }
    dirs.sort((a, b) => a.ang - b.ang);
    for (let k = 0; k < dirs.length; k++) {
      const d1 = dirs[k], d2 = dirs[(k + 1) % dirs.length];
      let dAng = d2.ang - d1.ang;
      if (dAng <= 0) dAng += Math.PI * 2;
      if (dAng < 0.22) continue;
      const I1 = info.get(d1.e.id), I2 = info.get(d2.e.id);
      if (!I1 || !I2) continue;
      const end1 = d1.e.a === id ? 'a' : 'b';
      const end2 = d2.e.a === id ? 'a' : 'b';
      const t1x = end1 === 'a' ? d1.dx : -d1.dx, t1z = end1 === 'a' ? d1.dz : -d1.dz;
      const t2x = end2 === 'a' ? d2.dx : -d2.dx, t2z = end2 === 'a' ? d2.dz : -d2.dz;

      // PROP-74: Direct bridge on continuous side of T-junctions (dAng > PI - 0.15)
      if (dAng > Math.PI - 0.15) {
        if (dAng > Math.PI + 0.22) continue; // reflex side > ~192 deg is not a straight T-side
        // Both edges point roughly opposite; pick the outward side away from the T-stem
        const s1 = (t1x * d1.dx + t1z * d1.dz) > 0 ? 1 : -1;
        // Choose side facing the sector midpoint (d1.ang + dAng * 0.5)
        const midAng = d1.ang + dAng * 0.5;
        const mx = Math.cos(midAng), mz = Math.sin(midAng);
        const side1 = (mx * (-t1z) + mz * t1x) >= 0 ? 1 : -1;
        const side2 = (mx * (-t2z) + mz * t2x) >= 0 ? 1 : -1;
        const a1 = end1 === 'a' ? I1.trim.a[side1] : I1.len - I1.trim.b[side1];
        const a2 = end2 === 'a' ? I2.trim.a[side2] : I2.len - I2.trim.b[side2];
        const qi1 = edgePoint(I1, a1, side1 * I1.hw), qo1 = edgePoint(I1, a1, side1 * (I1.hw + I1.sw));
        const qi2 = edgePoint(I2, a2, side2 * I2.hw), qo2 = edgePoint(I2, a2, side2 * (I2.hw + I2.sw));
        const span = hypot2(qi2.x - qi1.x, qi2.z - qi1.z);
        if (span < 0.08 || span > 44) continue;
        const n1x = -t1z * side1, n1z = t1x * side1;
        const n2x = -t2z * side2, n2z = t2x * side2;
        const poly = [qi1, qi2, qo2, qo1];
        let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
        for (const pt of poly) {
          if (pt.x < minX) minX = pt.x; if (pt.x > maxX) maxX = pt.x;
          if (pt.z < minZ) minZ = pt.z; if (pt.z > maxZ) maxZ = pt.z;
        }
        cornerPolys.push({
          type: 'tbridge', nodeId: id, nx: n.x, nz: n.z,
          qi1, qo1, qo2, qi2, pIn: null, pOut: null,
          arcPts: [qi1, qi2], n1x, n1z, n2x, n2z, poly,
          minX, maxX, minZ, maxZ,
        });
        continue;
      }

      const s1 = (d2.dx * (-t1z) + d2.dz * t1x) >= 0 ? 1 : -1;
      const s2 = (d1.dx * (-t2z) + d1.dz * t2x) >= 0 ? 1 : -1;
      const n1x = -t1z * s1, n1z = t1x * s1;
      const n2x = -t2z * s2, n2z = t2x * s2;

      const pIn = intersect2D(
        n.x + n1x * I1.hw, n.z + n1z * I1.hw, d1.dx, d1.dz,
        n.x + n2x * I2.hw, n.z + n2z * I2.hw, d2.dx, d2.dz
      );
      const pOut = intersect2D(
        n.x + n1x * (I1.hw + I1.sw), n.z + n1z * (I1.hw + I1.sw), d1.dx, d1.dz,
        n.x + n2x * (I2.hw + I2.sw), n.z + n2z * (I2.hw + I2.sw), d2.dx, d2.dz
      );
      if (!pIn || !pOut) continue;
      if (hypot2(pIn.x - n.x, pIn.z - n.z) > 36 || hypot2(pOut.x - n.x, pOut.z - n.z) > 44) continue;

      const a1 = end1 === 'a' ? I1.trim.a[s1] : I1.len - I1.trim.b[s1];
      const a2 = end2 === 'a' ? I2.trim.a[s2] : I2.len - I2.trim.b[s2];
      const qi1 = edgePoint(I1, a1, s1 * I1.hw), qo1 = edgePoint(I1, a1, s1 * (I1.hw + I1.sw));
      const qi2 = edgePoint(I2, a2, s2 * I2.hw), qo2 = edgePoint(I2, a2, s2 * (I2.hw + I2.sw));

      // PROP-74: 3-segment curved inner curb chamfer (quadratic Bezier qi1 -> pIn -> qi2)
      const qBez = (t) => {
        const mt = 1 - t;
        return {
          x: mt * mt * qi1.x + 2 * mt * t * pIn.x + t * t * qi2.x,
          z: mt * mt * qi1.z + 2 * mt * t * pIn.z + t * t * qi2.z,
        };
      };
      const arc1 = qBez(1 / 3);
      const arc2 = qBez(2 / 3);
      const arcPts = [qi1, arc1, arc2, qi2];
      const poly = [qi1, arc1, arc2, qi2, qo2, pOut, qo1];
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (const pt of poly) {
        if (pt.x < minX) minX = pt.x; if (pt.x > maxX) maxX = pt.x;
        if (pt.z < minZ) minZ = pt.z; if (pt.z > maxZ) maxZ = pt.z;
      }
      cornerPolys.push({
        type: 'corner', nodeId: id, nx: n.x, nz: n.z,
        qi1, qo1, pOut, qo2, qi2, pIn,
        arcPts, n1x, n1z, n2x, n2z, poly,
        minX, maxX, minZ, maxZ,
      });
    }
  }

  const out = { info, corners, atNode, outDir, cornerPolys };
  layouts.set(roads, out);
  return out;
}

/** Point on an edge's polyline at along-distance a, shifted laterally by `lat` (signed, side included). */
export function edgePoint(I, a, lat) {
  const p = I.e.pts, cum = I.cum;
  let i = 1;
  while (i < p.length - 1 && cum[i] < a) i++;
  const p0 = p[i - 1], p1 = p[i], L = cum[i] - cum[i - 1] || 1;
  const t = Math.max(0, Math.min(1, (a - cum[i - 1]) / L));
  const tx = (p1.x - p0.x) / L, tz = (p1.z - p0.z) / L;
  return { x: p0.x + (p1.x - p0.x) * t - tz * lat, z: p0.z + (p1.z - p0.z) * t + tx * lat, tx, tz };
}

/** Is (x, z) on a raised sidewalk? Used by the ground query so wheels and feet climb the curb. */
export function makeCurbQuery(roads) {
  const L = sidewalkLayout(roads);
  const CELL = 32, cells = new Map();
  const key = (i, j) => (i + 1000) * 4096 + (j + 1000);
  for (const I of L.info.values()) {
    const p = I.e.pts, r = I.hw + I.sw + 1;
    for (let i = 1; i < p.length; i++) {
      const seg = { I, i, ax: p[i - 1].x, az: p[i - 1].z, dx: p[i].x - p[i - 1].x, dz: p[i].z - p[i - 1].z };
      seg.L2 = seg.dx * seg.dx + seg.dz * seg.dz;
      if (seg.L2 < 1e-6) continue;
      seg.L = Math.sqrt(seg.L2);
      const i0 = Math.floor((Math.min(p[i - 1].x, p[i].x) - r) / CELL), i1 = Math.floor((Math.max(p[i - 1].x, p[i].x) + r) / CELL);
      const j0 = Math.floor((Math.min(p[i - 1].z, p[i].z) - r) / CELL), j1 = Math.floor((Math.max(p[i - 1].z, p[i].z) + r) / CELL);
      for (let ci = i0; ci <= i1; ci++) for (let cj = j0; cj <= j1; cj++) {
        const k = key(ci, cj);
        if (!cells.has(k)) cells.set(k, []);
        cells.get(k).push(seg);
      }
    }
  }
  // PROP-73: Index unified corner polygons into 32 m spatial hash for exact 1:1 visual/physics parity
  const cornerCells = new Map();
  const cPolys = L.cornerPolys || [];
  for (let ci = 0; ci < cPolys.length; ci++) {
    const cp = cPolys[ci];
    const i0 = Math.floor((cp.minX - 0.5) / CELL), i1 = Math.floor((cp.maxX + 0.5) / CELL);
    const j0 = Math.floor((cp.minZ - 0.5) / CELL), j1 = Math.floor((cp.maxZ + 0.5) / CELL);
    for (let gx = i0; gx <= i1; gx++) for (let gz = j0; gz <= j1; gz++) {
      const k = key(gx, gz);
      let arr = cornerCells.get(k);
      if (!arr) { arr = []; cornerCells.set(k, arr); }
      arr.push(cp);
    }
  }
  function pointInPoly(x, z, poly) {
    let inside = false;
    const len = poly.length;
    for (let i = 0, j = len - 1; i < len; j = i++) {
      const xi = poly[i].x, zi = poly[i].z;
      const xj = poly[j].x, zj = poly[j].z;
      if (((zi > z) !== (zj > z)) && (x < (xj - xi) * (z - zi) / ((zj - zi) || 1e-9) + xi)) {
        inside = !inside;
      }
    }
    return inside;
  }
  function distToPolyline(x, z, pts) {
    let bestSq = Infinity;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      const dx = b.x - a.x, dz = b.z - a.z, l2 = dx * dx + dz * dz;
      let t = l2 > 1e-8 ? ((x - a.x) * dx + (z - a.z) * dz) / l2 : 0;
      if (t < 0) t = 0; else if (t > 1) t = 1;
      const px = a.x + dx * t - x, pz = a.z + dz * t - z;
      const d2 = px * px + pz * pz;
      if (d2 < bestSq) bestSq = d2;
    }
    return Math.sqrt(bestSq);
  }
  const CURB_RAMP = 0.30; // 30 cm chamfered smoothstep ramp (eliminates discontinuous curb impact spike)
  return function curbAt(x, z, roadHit) {
    if (roadHit) return 0;
    const ck = key(Math.floor(x / CELL), Math.floor(z / CELL));
    let best = 0;
    const list = cells.get(ck);
    if (list) {
      for (let n = 0; n < list.length; n++) {
        const g = list[n];
        let t = ((x - g.ax) * g.dx + (z - g.az) * g.dz) / g.L2;
        if (t < 0 || t > 1) continue;
        const lat = cross(g.dx, g.dz, x - g.ax, z - g.az) / g.L; // + on the +1 side
        const d = Math.abs(lat);
        if (d <= g.I.hw || d > g.I.hw + g.I.sw) continue;
        const s = lat > 0 ? 1 : -1;
        const a = g.I.cum[g.i - 1] + t * g.L;
        if (a < g.I.trim.a[s] || a > g.I.len - g.I.trim.b[s]) continue;
        const distIn = d - g.I.hw;
        if (distIn >= CURB_RAMP) return CURB;
        const k = distIn / CURB_RAMP;
        const h = CURB * (k * k * (3 - 2 * k));
        if (h > best) best = h;
      }
    }
    // Check unified corner & T-bridge polygons (eliminates 21 cm corner sinking)
    const cList = cornerCells.get(ck);
    if (cList) {
      for (let n = 0; n < cList.length; n++) {
        const cp = cList[n];
        if (x < cp.minX || x > cp.maxX || z < cp.minZ || z > cp.maxZ) continue;
        if (!pointInPoly(x, z, cp.poly)) continue;
        const distIn = distToPolyline(x, z, cp.arcPts);
        if (distIn >= CURB_RAMP) return CURB;
        const k = distIn / CURB_RAMP;
        const h = CURB * (k * k * (3 - 2 * k));
        if (h > best) best = h;
      }
    }
    return best;
  };
}

// ---- what buildings are for ---------------------------------------------------------------------

export const SHOP_TYPES = {
  diner: { words: ['DINER', 'GRILL', 'EATS'], sign: ['#8a1e1e', '#f6e7c8'], awning: [[0.75, 0.15, 0.14], [0.95, 0.92, 0.85]] },
  grocery: { words: ['GROCERY', 'MARKET', 'FOODS'], sign: ['#1e5a2a', '#f4f0d8'], awning: [[0.2, 0.5, 0.25], [0.92, 0.92, 0.86]] },
  pharmacy: { words: ['PHARMACY', 'DRUGS'], sign: ['#f2f2ee', '#1c4f8a'], awning: [[0.16, 0.36, 0.66], [0.92, 0.94, 0.96]] },
  laundry: { words: ['LAUNDRY', 'WASH'], sign: ['#2a6e8c', '#ffffff'], awning: [[0.2, 0.55, 0.7], [0.95, 0.95, 0.95]] },
  hardware: { words: ['HARDWARE', 'TOOLS'], sign: ['#c8501e', '#1a1a1a'], awning: [[0.8, 0.38, 0.14], [0.2, 0.2, 0.22]] },
  barber: { words: ['BARBER', 'CUTS'], sign: ['#1a1a1a', '#e8d27a'], awning: [[0.12, 0.2, 0.45], [0.75, 0.12, 0.12]] },
  bar: { words: ['TAVERN', 'BAR', 'LOUNGE'], sign: ['#2a1a12', '#e8a83a'], awning: [[0.3, 0.12, 0.1], [0.2, 0.15, 0.12]] },
  video: { words: ['VIDEO', 'RENTALS'], sign: ['#241a52', '#ffd43a'], awning: [[0.32, 0.18, 0.6], [0.95, 0.8, 0.2]] },
  books: { words: ['BOOKS', 'READS'], sign: ['#3a2a1a', '#efe2c4'], awning: [[0.36, 0.26, 0.18], [0.85, 0.8, 0.7]] },
  cafe: { words: ['CAFE', 'COFFEE'], sign: ['#4a2e1e', '#f2e6d0'], awning: [[0.42, 0.26, 0.16], [0.94, 0.9, 0.82]] },
};
const SHOP_LIST = Object.keys(SHOP_TYPES);
const NAMES = ['ROSA', 'MILLER', 'KING', 'SUNNY', 'BLUE MOON', 'CORNER', 'GOLDEN', 'PARK', 'OLD TOWN', 'LUCKY', 'HARBOR', 'MAPLE', 'STAR', 'NINA', 'DELUXE', 'UNION', 'EASTSIDE', 'CENTRAL', 'MAIN ST', 'BRIGHT'];

/**
 * What a building is used for, its sign and its street door, or null if it has no public door.
 * Deterministic from the building and the region seed.
 */
export function buildingUse(b, seed) {
  const freeStanding = b.kind === 'station' || b.kind === 'barn';
  if (!freeStanding && (b.e == null || !b.f)) return null;
  const face = b.f || 1;
  const k = hash2i(Math.round(b.x * 4), Math.round(b.z * 4), seed ^ 0x5ee7) / 4294967296;
  const k2 = hash2i(Math.round(b.z * 4), Math.round(b.x * 4), seed ^ 0x1d00) / 4294967296;
  let use = null;
  if (b.kind === 'house') use = 'home';
  else if (b.kind === 'shop') use = k < 0.86 ? 'shop' : 'home';
  else if (b.kind === 'midrise') use = k < 0.55 ? 'shop' : 'home';
  else if (b.kind === 'tower') use = k < 0.3 ? 'shop' : k < 0.7 ? 'offices' : 'home';
  else if (b.kind === 'station') use = 'station';
  else if (b.kind === 'warehouse') use = 'warehouse';
  else if (b.kind === 'barn') use = 'barn';
  else if (b.kind === 'garage') use = 'garage';
  if (!use) return null;
  let shop = null;
  if (use === 'shop') {
    const type = SHOP_LIST[Math.floor(k2 * SHOP_LIST.length)];
    const T = SHOP_TYPES[type];
    const nm = NAMES[Math.floor(hash01(b.x, b.z, seed ^ 0x9a3) * NAMES.length)];
    const word = T.words[Math.floor(hash01(b.z, b.x, seed ^ 0x9a4) * T.words.length)];
    shop = { type, name: (nm.length < 6 && hash01(b.x, b.z, 77) < 0.5 ? nm + "'S " : nm + ' ') + word };
  }
  // door along the street front: shops off-centre, homes/industrial centred
  const c = Math.cos(b.yaw), s = Math.sin(b.yaw);
  const span = Math.max(0, b.hx - 1.6);
  const u = use === 'shop' ? (hash01(b.x, b.z, seed ^ 0x77) - 0.5) * 1.4 * span : 0;
  const v = face * b.hz;
  const nx = -s * face, nz = c * face; // outward normal of the front face
  const w = (use === 'warehouse' || use === 'barn' || use === 'garage') ? 2.2 : (use === 'shop' || use === 'station' || b.kind === 'tower') ? 1.8 : 1.0;
  const door = { x: b.x + c * u - s * v, z: b.z + s * u + c * v, nx, nz, u, w };
  const label = shop ? shop.name
    : use === 'station' ? 'SERVICE STATION'
    : use === 'warehouse' ? 'WAREHOUSE'
    : use === 'barn' ? 'BARN'
    : use === 'garage' ? 'GARAGE'
    : use === 'offices' ? 'OFFICES'
    : use === 'home' ? (b.kind === 'house' ? 'HOUSE' : 'APARTMENTS')
    : '';
  return { use, shop, door, label };
}

// ---- street furniture ---------------------------------------------------------------------------

/** Footprints used to keep props apart and, for the solid ones, to collide with. */
export const PROP_SIZE = {
  streetlight: { r: 0.18, solid: true, h: 7.4 }, trafficlight: { r: 0.22, solid: true, h: 5.8 },
  tree: { r: 0.35, solid: true, h: 6 }, hydrant: { r: 0.25, solid: true, h: 0.8 }, bollard: { r: 0.15, solid: true, h: 0.9 },
  meter: { r: 0.12, solid: true, h: 1.3 }, mailbox: { r: 0.4, solid: true, h: 1.2 }, phone: { r: 0.55, solid: true, h: 2.3 },
  shelter: { hx: 1.9, hz: 0.75, solid: true, h: 2.5 }, busSign: { r: 0.1, solid: true, h: 2.8 }, stopSign: { r: 0.1, solid: true, h: 2.4 },
  bench: { hx: 0.9, hz: 0.3 }, bin: { r: 0.32 }, newsbox: { r: 0.3 }, planter: { r: 0.45, solid: true, h: 0.7 }, board: { r: 0.3 },
  table: { r: 0.9 }, crates: { r: 0.6 }, bags: { r: 0.5 }, bikeRack: { hx: 0.9, hz: 0.2 }, wheelieBin: { r: 0.35 },
  ac: { r: 0.3 }, manhole: { r: 0.4 }, lawnTree: { r: 0.4, solid: true, h: 7 }, parked: { hx: 0.92, hz: 2.3, solid: true, h: 1.5 },
  // yards
  picket: { hx: 1.0, hz: 0.06, solid: true, h: 1.0 }, hedge: { hx: 1.0, hz: 0.4, solid: true, h: 1.1 }, lowWall: { hx: 1.0, hz: 0.2, solid: true, h: 0.7 },
  shrub: { r: 0.5 }, flowerbed: { hx: 1.0, hz: 0.32 }, shed: { hx: 1.3, hz: 1.1, solid: true, h: 2.2 }, swing: { hx: 1.5, hz: 0.6, solid: true, h: 2.2 },
  bbq: { r: 0.3 }, clothesline: { hx: 2.0, hz: 0.45 },
};

const streetCache = new WeakMap();

/**
 * Street furniture, doors and parked cars for the whole region, bucketed per 256 m chunk.
 * @param {any} region
 */
export function streetscape(region) {
  if (streetCache.has(region)) return streetCache.get(region);
  const roads = region.roads, L = sidewalkLayout(roads), lots = region.lots, seed = region.seed;
  const ridx = roadIndex(roads);
  const SIZE = lots.size;
  const chunks = new Map();
  const bucket = (x, z) => {
    const k = Math.floor(x / SIZE) + ',' + Math.floor(z / SIZE);
    if (!chunks.has(k)) chunks.set(k, { props: [], parked: [], doors: [], spots: [] });
    return chunks.get(k);
  };
  const metro = roads.settlements.find((s) => s.kind === 'metro') || { x: 0, z: 0 };

  // occupancy grid (4 m) so things keep apart from each other
  const occ = new Map();
  const okey = (x, z) => Math.floor(x / 4) + ',' + Math.floor(z / 4);
  function free(x, z, r) {
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
      const list = occ.get((Math.floor(x / 4) + i) + ',' + (Math.floor(z / 4) + j));
      if (list) for (const o of list) if (hypot2(o.x - x, o.z - z) < o.r + r) return false;
    }
    return true;
  }
  function take(x, z, r) { const k = okey(x, z); if (!occ.has(k)) occ.set(k, []); occ.get(k).push({ x, z, r }); }

  // every building in a 32 m grid, so garden things never end up inside a neighbour's house
  const bgrid = new Map();
  for (const key of lots.keys()) {
    for (const b of lots.get(...key.split(',').map(Number)).buildings) {
      const r = hypot2(b.hx, b.hz);
      for (let i = Math.floor((b.x - r) / 32); i <= Math.floor((b.x + r) / 32); i++) for (let j = Math.floor((b.z - r) / 32); j <= Math.floor((b.z + r) / 32); j++) {
        const k = i + ',' + j; if (!bgrid.has(k)) bgrid.set(k, []); bgrid.get(k).push(b);
      }
    }
  }
  function hitsBuilding(x, z, r) {
    const list = bgrid.get(Math.floor(x / 32) + ',' + Math.floor(z / 32));
    if (list) for (const b of list) {
      const c = Math.cos(b.yaw), s = Math.sin(b.yaw), dx = x - b.x, dz = z - b.z;
      if (Math.abs(c * dx + s * dz) < b.hx + r && Math.abs(-s * dx + c * dz) < b.hz + r) return true;
    }
    return false;
  }

  /**
   * A family house's yard: a fence, hedge or low wall behind the sidewalk with a gate at the path
   * and a gap at the driveway, a car on some driveways, shrubs and flowers along the house, and
   * a shed, swing, grill or washing line out the back.
   */
  function yard(d, I, rng) {
    const b = d.building, hc = Math.cos(b.yaw), hs = Math.sin(b.yaw);
    const at = (u, out) => ({ x: b.x + hc * u + d.nx * (b.hz + out), z: b.z + hs * u + d.nz * (b.hz + out) });
    const yaw = b.f > 0 ? b.yaw : b.yaw + Math.PI; // local +Z of a yard prop faces the street
    const fenceOut = d.lat - (I.hw + I.sw + 0.45);
    const style = hash01(b.x, b.z, seed ^ 0xfe9);
    const kind = style < 0.34 ? 'picket' : style < 0.62 ? 'hedge' : style < 0.76 ? 'lowWall' : null;
    const gu = b.garage ? b.garage * (b.hx + 0.1 + 1.75) : null;
    const gaps = [[-0.95, 0.95]];
    if (gu != null) gaps.push([gu - 1.75, gu + 1.75]);
    if (kind && fenceOut > 1.5) {
      const left = -(b.hx + 2.4) - (b.garage === -1 ? 3.6 : 0), right = b.hx + 2.4 + (b.garage === 1 ? 3.6 : 0);
      const v = Math.floor(hash01(b.z, b.x, seed ^ 0xfea) * 3);
      for (let u = left; u + 2 <= right + 0.01; u += 2) {
        if (gaps.some(([g0, g1]) => u < g1 && u + 2 > g0)) continue;
        const p = at(u + 1, fenceOut);
        if (hitsBuilding(p.x, p.z, 0.3) || !clearOfRoads(ridx, { x: p.x, z: p.z, hx: 1.0, hz: 0.3, yaw: b.yaw }, 0.1)) continue;
        tryPut(kind, p.x, p.z, yaw, 0.3, { v });
      }
    }
    if (gu != null && rng() < 0.55) { // the family car on the driveway, nose to the garage
      const p = at(gu, 3.1);
      const carYaw = Math.atan2(d.nx, d.nz) + (rng() - 0.5) * 0.06;
      if (free(p.x, p.z, 1.6) && !hitsBuilding(p.x, p.z, 0.9) && clearOfRoads(ridx, { x: p.x, z: p.z, hx: 0.92, hz: 2.3, yaw: carYaw }, 0.1)) {
        bucket(p.x, p.z).parked.push({ x: p.x, z: p.z, yaw: carYaw, shape: rng() < 0.6 ? 0 : rng() < 0.6 ? 1 : 2, color: Math.floor(rng() * 1e9) });
        take(p.x, p.z, 2.0);
      }
    }
    // planting along the front of the house, clear of the porch
    for (let u = -b.hx + 1.1; u <= b.hx - 1.1; u += 2.1 + rng() * 0.6) {
      if (Math.abs(u) < 1.9) continue;
      const p = at(u, 0.55);
      if (rng() < 0.45) tryPut('flowerbed', p.x, p.z, yaw, 0.2, { v: Math.floor(rng() * 4) });
      else tryPut('shrub', p.x, p.z, rng() * 6, 0.3, { v: Math.floor(rng() * 4) });
    }
    // out the back
    const back = (u, out) => ({ x: b.x + hc * u - d.nx * (b.hz + out), z: b.z + hs * u - d.nz * (b.hz + out) });
    const things = [
      { k: 'shed', chance: 0.45, r: 1.6, u: () => (rng() < 0.5 ? -1 : 1) * (b.hx - 1.2), out: 4.2 },
      { k: 'swing', chance: 0.3, r: 1.7, u: () => (rng() - 0.5) * b.hx, out: 6.0 },
      { k: 'clothesline', chance: 0.3, r: 1.4, u: () => (rng() - 0.5) * b.hx, out: 3.4 },
      { k: 'bbq', chance: 0.35, r: 0.5, u: () => (rng() < 0.5 ? -1 : 1) * 1.8, out: 1.4 },
    ];
    for (const { k, chance, r, u, out } of things) {
      if (rng() > chance) continue;
      const p = back(u(), out + rng() * 0.8);
      if (hitsBuilding(p.x, p.z, r) || !clearOfRoads(ridx, { x: p.x, z: p.z, hx: r, hz: r, yaw: 0 }, 0.5)) continue;
      tryPut(k, p.x, p.z, yaw + (k === 'bbq' ? rng() * 6 : 0), r, { v: Math.floor(rng() * 3) });
    }
  }

  // doors first so street furniture leaves doorways and curb paths clear
  const doorsByEdge = new Map();
  const allDoors = [];
  const doorByBuilding = new Map();
  for (const key of lots.keys()) {
    const ch = lots.get(...key.split(',').map(Number));
    for (const b of ch.buildings) {
      const u = buildingUse(b, seed);
      if (!u) continue;
      const d = /** @type {any} */ ({ ...u.door, use: u.use, shop: u.shop, label: u.label, building: b, edge: b.e, side: -b.f, id: allDoors.length });
      const I = L.info.get(b.e);
      if (I) {
        // along-distance of the door on its edge
        let best = 0, bd = Infinity;
        for (let i = 1; i < I.e.pts.length; i++) {
          const a = I.e.pts[i - 1], p = I.e.pts[i];
          const dx = p.x - a.x, dz = p.z - a.z, l2 = dx * dx + dz * dz || 1;
          const t = Math.max(0, Math.min(1, ((d.x - a.x) * dx + (d.z - a.z) * dz) / l2));
          const px = a.x + dx * t, pz = a.z + dz * t, dd = hypot2(px - d.x, pz - d.z);
          if (dd < bd) { bd = dd; best = I.cum[i - 1] + t * Math.sqrt(l2); }
        }
        d.a = best;
        d.lat = bd;
        if (!doorsByEdge.has(b.e)) doorsByEdge.set(b.e, []);
        doorsByEdge.get(b.e).push(d);
      }
      allDoors.push(d);
      doorByBuilding.set(b, d);
      bucket(d.x, d.z).doors.push(d);
      // keep the doorway and the path out to the curb open
      for (let q = 0; q <= 3; q++) take(d.x + d.nx * q, d.z + d.nz * q, d.w * 0.5 + 0.7);
    }
  }

  function put(kind, x, z, yaw, extra) {
    const sz = PROP_SIZE[kind] || { r: 0.4 };
    const p = { kind, x, z, yaw, ...extra };
    bucket(x, z).props.push(p);
    take(x, z, sz.r != null ? sz.r : hypot2(sz.hx, sz.hz) * 0.8);
    return p;
  }
  const tryPut = (kind, x, z, yaw, r, extra) => {
    if (!free(x, z, r)) return null;
    if (kind !== 'manhole') {
      const hr = Math.min(r, 0.35);
      if (hitsBuilding(x, z, hr)) return null;
      if (!clearOfRoads(ridx, { x, z, hx: hr, hz: hr, yaw: yaw || 0 }, 0.05)) return null;
    }
    return put(kind, x, z, yaw, extra);
  };

  // signalized intersections: one traffic light per incoming approach on the right-hand sidewalk corner
  const signalNodes = new Set();
  const trafficLights = [];
  for (const [id, list] of L.atNode) {
    const n = roads.nodes[id];
    if (!n || list.length < 4) continue;
    if (hypot2(n.x - metro.x, n.z - metro.z) >= 1350) continue;
    if (!list.some((o) => o.kind === 'avenue')) continue;
    signalNodes.add(id);
    const cList = L.corners.get(id) || [];
    for (const c of cList) {
      // right-hand side of approaching traffic: side +1 when approaching b, side -1 when approaching a
      const wantSide = c.end === 'b' ? 1 : -1;
      if (c.side !== wantSide) continue;
      const e = roads.edges[c.edge];
      if (!e || !clearOfRoads(ridx, { x: c.x, z: c.z, hx: 0.22, hz: 0.22, yaw: 0 }, 0.25)) continue;
      const [dx, dz] = L.outDir(e, id);
      const yaw = Math.atan2(-dx, dz); // local +Z faces oncoming traffic; mast arm (-X) overhangs the lane
      const tl = tryPut('trafficlight', c.x, c.z, yaw, 0.55, { nodeId: id, adx: -dx, adz: -dz });
      if (tl) trafficLights.push(tl);
    }
  }

  // every sidewalk run: edge × side, between its junction trims
  for (const I of L.info.values()) {
    const e = I.e;
    const rng = makeRng((seed ^ Math.imul(e.id + 1, 0x9e3779b1)) >>> 0);
    const downtown = I.sw >= 3;
    const r0 = hypot2(e.pts[0].x - metro.x, e.pts[0].z - metro.z);
    const inCity = r0 < 1450;
    const avenue = e.kind === 'avenue';
    for (const s of [1, -1]) {
      const a0 = I.trim.a[s], a1 = I.len - I.trim.b[s];
      if (a1 - a0 < 6) continue;
      const curb = I.hw + 0.55, front = I.hw + I.sw - 0.45;
      const P = (a, lat) => edgePoint(I, a, s * lat);
      // props are modelled with their front toward local +Z = (-sin yaw, cos yaw), as in lots.js
      const t0 = P(a0, 1);
      const yRoad = Math.atan2(-s * t0.tz, -s * t0.tx); // front toward the road
      const along = Math.atan2(t0.tz, t0.tx); // local x along the edge
      // pedestrians' resting spots (benches, bus stops) are collected for the schedules
      const spot = (kind, a, lat, yaw) => { const q = P(a, lat); bucket(q.x, q.z).spots.push({ kind, x: q.x, z: q.z, yaw, edge: e.id, side: s, a }); };

      // streetlights strictly inside the trimmed sidewalk run, validated clear of all road surfaces
      if (inCity && a1 - a0 >= 12) {
        const lampStep = avenue ? 28 : 34;
        for (let a = a0 + 6 + (s > 0 ? 0 : lampStep * 0.5); a < a1 - 6; a += lampStep) {
          const p = P(a, I.hw + 0.45);
          if (!clearOfRoads(ridx, { x: p.x, z: p.z, hx: 0.2, hz: 0.2, yaw: 0 }, 0.25)) continue;
          const lYaw = Math.atan2(-s * p.tz, -s * p.tx);
          tryPut('streetlight', p.x, p.z, lYaw, 0.85);
        }
      }

      if (downtown && inCity) {
        // corners: newspaper boxes, a mailbox, a bin, bollards, a stop sign where an unsignalized street meets an avenue
        for (const [end, aC, dir] of [['a', a0, 1], ['b', a1, -1]]) {
          if (!I.cross[end]) continue;
          const at = (da, lat) => P(aC + dir * da, lat);
          if (rng() < 0.28) { const n = 1 + Math.floor(rng() * 2.4); for (let q = 0; q < n; q++) { const p = at(2.2 + q * 0.62, front - 0.05); tryPut('newsbox', p.x, p.z, yRoad, 0.28, { v: Math.floor(rng() * 4) }); } }
          if (rng() < 0.3) { const p = at(4.4 + rng(), curb); tryPut('mailbox', p.x, p.z, yRoad + Math.PI / 2, 0.4); }
          if (rng() < 0.3) { const p = at(1.2, curb + 0.2); tryPut('bin', p.x, p.z, rng() * 6, 0.32); }
          if (rng() < 0.15) for (let q = 0; q < 3; q++) { const p = at(0.4, I.hw + 0.5 + q * 0.9); tryPut('bollard', p.x, p.z, 0, 0.15); }
          if (!avenue && rng() < 0.85) {
            const n = roads.nodes[end === 'a' ? e.a : e.b];
            const meetsAvenue = !signalNodes.has(n.id) && (L.atNode.get(n.id) || []).some((o) => o.kind === 'avenue');
            if (meetsAvenue) {
              const p = at(0.6, I.hw + 0.35);
              if (clearOfRoads(ridx, { x: p.x, z: p.z, hx: 0.12, hz: 0.12, yaw: 0 }, 0.2)) {
                tryPut('stopSign', p.x, p.z, dir === 1 ? Math.atan2(-t0.tx, t0.tz) : Math.atan2(t0.tx, -t0.tz), 0.15);
              }
            }
          }
          if (a1 - a0 >= 10 && rng() < 0.4) { const p = at(4.8, I.hw - 0.55); tryPut('manhole', p.x, p.z, 0, 0.4, { roadKind: e.kind }); }
        }
        // a bus stop on some avenue blocks, toward the far end in the direction of travel
        let busA = -100;
        if (avenue && a1 - a0 > 50 && rng() < 0.55) {
          busA = s === 1 ? a1 - 18 - rng() * 8 : a0 + 18 + rng() * 8;
          const sh = P(busA, I.hw + I.sw - 0.85);
          if (free(sh.x, sh.z, 1.2) && clearOfRoads(ridx, { x: sh.x, z: sh.z, hx: 1.9, hz: 0.75, yaw: yRoad }, 0.2)) {
            put('shelter', sh.x, sh.z, yRoad, {});
            spot('busStop', busA, I.hw + 1.3, yRoad);
            const sg = P(busA + (s === 1 ? 2.6 : -2.6), I.hw + 0.4);
            tryPut('busSign', sg.x, sg.z, yRoad, 0.15);
            const bn = P(busA + (s === 1 ? -2.6 : 2.6), front);
            tryPut('bin', bn.x, bn.z, 0, 0.32);
          } else busA = -100;
        }
        // trees in a loose rhythm with gaps, not in front of doors or bus stops
        const step = avenue ? 10 : 13;
        for (let a = a0 + 4 + rng() * 3; a < a1 - 4; a += step + (rng() - 0.5) * 3) {
          if (rng() < (avenue ? 0.18 : 0.38) || Math.abs(a - busA) < 4) continue;
          const p = P(a, curb + 0.05);
          if (!clearOfRoads(ridx, { x: p.x, z: p.z, hx: 0.35, hz: 0.35, yaw: 0 }, 0.2)) continue;
          tryPut('tree', p.x, p.z, rng() * 6, 1.6, { s: 0.85 + rng() * 0.35, g: Math.floor(rng() * 3) });
        }
        // a hydrant or two
        const nh = a1 - a0 > 60 ? 2 : 1;
        for (let q = 0; q < nh; q++) {
          const a = a0 + 5 + rng() * (a1 - a0 - 10);
          const p = P(a, curb - 0.15);
          if (clearOfRoads(ridx, { x: p.x, z: p.z, hx: 0.25, hz: 0.25, yaw: 0 }, 0.15)) tryPut('hydrant', p.x, p.z, rng() * 6, 2.0);
        }
        // benches along the frontage, often with a bin beside them
        for (let a = a0 + 8 + rng() * 10; a < a1 - 8; a += 34 + rng() * 40) {
          if (Math.abs(a - busA) < 6) continue;
          const p = P(a, front - 0.1);
          if (tryPut('bench', p.x, p.z, yRoad, 1.2)) {
            spot('bench', a, front - 0.75, yRoad);
            if (rng() < 0.35) { const q = P(a + (rng() < 0.5 ? 1.5 : -1.5), front); tryPut('bin', q.x, q.z, rng() * 6, 0.32); }
          }
        }
        // a phone booth now and then; a bike rack
        if (rng() < 0.22) { const a = a0 + 10 + rng() * (a1 - a0 - 20); const p = P(a, front - 0.15); tryPut('phone', p.x, p.z, yRoad, 0.7); }
        if (rng() < 0.3) { const a = a0 + 10 + rng() * (a1 - a0 - 20); const p = P(a, curb + 0.2); tryPut('bikeRack', p.x, p.z, along, 1.0, { v: Math.floor(rng() * 4) }); }
        // parked cars hug avenue curbs (6.8-6.85 m from centre on 16 m avenues -> clear of traffic lanes)
        if (avenue) {
          let run = rng() < 0.5;
          for (let a = a0 + 8; a < a1 - 8; a += 6.4) {
            if (rng() < 0.18) run = !run;
            if (!run || Math.abs(a - busA) < 9) continue;
            const p = P(a + (rng() - 0.5) * 0.6, I.hw - PARKED_FROM_CURB - rng() * 0.05);
            if (!free(p.x, p.z, 1.8) || hitsBuilding(p.x, p.z, 0.95)) continue;
            const yaw = Math.atan2(-p.tx * s, -p.tz * s) + (rng() - 0.5) * 0.05; // facing its lane's travel
            bucket(p.x, p.z).parked.push({ x: p.x, z: p.z, yaw, shape: rng() < 0.72 ? 0 : rng() < 0.6 ? 1 : 2, color: Math.floor(rng() * 1e9) });
            take(p.x, p.z, 2.0);
            if (rng() < 0.75) { const m = P(a + 2.2, I.hw + 0.35); tryPut('meter', m.x, m.z, yRoad, 0.15); }
          }
        }
      } else {
        // residential: hydrants, a mailbox and a wheelie bin by some houses, trees in the yards
        const doors = (doorsByEdge.get(e.id) || []).filter((d) => d.side === s);
        for (const d of doors) {
          if (rng() < 0.7) { const p = P(d.a + 1.6, I.hw + I.sw - 0.2); if (clearOfRoads(ridx, { x: p.x, z: p.z, hx: 0.3, hz: 0.3, yaw: 0 }, 0.15)) tryPut('mailbox', p.x, p.z, yRoad, 0.3, { post: true }); }
          if (rng() < 0.45) { const p = P(d.a - 2.2 + rng() * 0.6, I.hw + 0.62); if (clearOfRoads(ridx, { x: p.x, z: p.z, hx: 0.3, hz: 0.3, yaw: 0 }, 0.1)) tryPut('wheelieBin', p.x, p.z, yRoad + (rng() - 0.5) * 0.4, 0.35, { v: Math.floor(rng() * 3) }); }
          if (rng() < 0.65) { const p = P(d.a + (rng() < 0.5 ? -3.2 : 3.2), I.hw + I.sw + 0.4 + 1.6 + rng() * 1.6); if (clearOfRoads(ridx, { x: p.x, z: p.z, hx: 0.4, hz: 0.4, yaw: 0 }, 0.2)) tryPut('lawnTree', p.x, p.z, rng() * 6, 1.5, { s: 0.8 + rng() * 0.4, g: Math.floor(rng() * 3) }); }
        }
        for (const d of doors) if (d.building.kind === 'house') yard(d, I, rng);
        if (a1 - a0 > 40 && rng() < 0.6) { const a = a0 + 4 + rng() * (a1 - a0 - 8); const p = P(a, I.hw + 0.4); if (clearOfRoads(ridx, { x: p.x, z: p.z, hx: 0.25, hz: 0.25, yaw: 0 }, 0.15)) tryPut('hydrant', p.x, p.z, rng() * 6, 1.5); }
      }
    }
  }

  // shop fronts: planters, A-boards, café tables, crates, AC units up the wall
  for (const d of allDoors) {
    const b = d.building, rng = makeRng((seed ^ d.id * 7919 ^ 0x5a5a) >>> 0);
    const tx = Math.cos(b.yaw), tz = Math.sin(b.yaw);
    const I = L.info.get(d.edge);
    if (!I || I.sw < 3) continue;
    const yRoad = Math.atan2(-d.nx, d.nz); // faces the street
    const atFront = (du, out) => ({ x: d.x + tx * du + d.nx * out, z: d.z + tz * du + d.nz * out });
    if (d.use === 'shop') {
      const t = d.shop.type;
      if (rng() < 0.45) for (const sg of [-1, 1]) { const p = atFront(sg * (d.w / 2 + 0.7), 0.55); tryPut('planter', p.x, p.z, 0, 0.42, { v: Math.floor(rng() * 3) }); }
      if ((t === 'diner' || t === 'cafe' || t === 'bar') && rng() < 0.6) { const p = atFront((rng() < 0.5 ? -1 : 1) * 1.2, 1.9); tryPut('board', p.x, p.z, yRoad + (rng() - 0.5), 0.3); }
      if ((t === 'diner' || t === 'cafe') && rng() < 0.65) {
        const sg = rng() < 0.5 ? -1 : 1; const p = atFront(sg * (d.w / 2 + 2.6), 1.1);
        const tb = tryPut('table', p.x, p.z, rng() * 6, 1.0);
        // where customers walk up to: just outside both chairs on the table's local +x and -x sides
        if (tb) {
          const spots = bucket(p.x, p.z).spots;
          const ctb = Math.cos(tb.yaw), stb = Math.sin(tb.yaw);
          spots.push({ kind: 'cafeTable', x: p.x + ctb * 1.15, z: p.z + stb * 1.15, yaw: tb.yaw, door: d.id });
          spots.push({ kind: 'cafeTable', x: p.x - ctb * 1.15, z: p.z - stb * 1.15, yaw: tb.yaw + Math.PI, door: d.id });
        }
      }
      if ((t === 'grocery' || t === 'hardware') && rng() < 0.6) { const p = atFront((rng() < 0.5 ? -1 : 1) * (d.w / 2 + 1.4), 0.7); tryPut('crates', p.x, p.z, yRoad, 0.6, { v: t === 'grocery' ? 0 : 1 }); }
      if (rng() < 0.35) { const p = atFront((rng() < 0.5 ? -1 : 1) * (d.w / 2 + 3.5 + rng() * 2), 0.5); tryPut('bags', p.x, p.z, rng() * 6, 0.5); }
    }
    // AC units on the upper floors of the front wall
    if (b.kind !== 'house' && b.kind !== 'tower') {
      const n = Math.floor(rng() * 2.4);
      for (let q = 0; q < n; q++) {
        const du = (rng() - 0.5) * 2 * Math.max(0, b.hx - 1.2), storey = 1 + Math.floor(rng() * Math.max(1, Math.floor(b.h / 3.2) - 1));
        const p = atFront(du, 0.32);
        if (Math.abs(du - d.u) < 1.4 && storey === 1) continue;
        bucket(p.x, p.z).props.push({ kind: 'ac', x: p.x, z: p.z, yaw: yRoad, y: storey * 3.2 + 0.9, bx: b.x, bz: b.z });
      }
    }
  }

  const out = {
    chunk(cx, cz) { return chunks.get(cx + ',' + cz) || EMPTY_CHUNK; },
    _chunks: chunks,
    doors: allDoors,
    doorByBuilding,
    layout: L,
    signalNodes,
    trafficLights,
  };
  streetCache.set(region, out);
  return out;
}

const EMPTY_CHUNK = { props: [], parked: [], doors: [], spots: [] };

/** Plain, transferable form of streetscape data (no functions, safe for Worker postMessage). */
export function serializeStreetscape(S) {
  if (!S) return null;
  return {
    chunks: S._chunks ? Array.from(S._chunks.entries()) : [],
    doors: S.doors || [],
    signalNodes: S.signalNodes ? Array.from(S.signalNodes) : [],
    trafficLights: S.trafficLights || [],
  };
}

/** Re-attaches helper methods and WeakMap cache entry on the main thread after Worker transfer. */
export function hydrateStreetscape(region, data) {
  if (!data) return null;
  const chunks = new Map(data.chunks || []);
  const doors = data.doors || [];
  const doorByBuilding = new Map();
  for (let i = 0; i < doors.length; i++) {
    if (doors[i] && doors[i].building) doorByBuilding.set(doors[i].building, doors[i]);
  }
  const out = {
    chunk(cx, cz) { return chunks.get(cx + ',' + cz) || EMPTY_CHUNK; },
    _chunks: chunks,
    doors,
    doorByBuilding,
    layout: sidewalkLayout(region.roads),
    signalNodes: new Set(data.signalNodes || []),
    trafficLights: data.trafficLights || [],
  };
  streetCache.set(region, out);
  return out;
}
