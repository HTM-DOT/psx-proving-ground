import { makeRng } from './rng.js';
import { streetscape, edgePoint, PROP_SIZE } from './streetscape.js';
import { hypot2 } from '../../shared/math.js';

// The people of the open city, as plain data (no THREE): who lives behind each home door, what
// each of them does on a given day, and how they walk there along the sidewalks. Everything is
// derived from the region's seed, so a resident's day is the same every time it is asked for,
// and only the few hundred near the player are ever worked out.
//
// Time is game minutes since midnight of day 0. The clock runs CLOCK_RATE times faster than real
// time; walking happens in real seconds, so a schedule leaves room for each walk.

export const CLOCK_RATE = 15; // game seconds per real second: a day lasts 96 real minutes
export const DAY = 24 * 60;

const EAT = { diner: 1, cafe: 1, bar: 1 };
const ERRAND = { grocery: 1, pharmacy: 1, laundry: 1, hardware: 1, barber: 1, video: 1, books: 1 };
const NIGHT_OUT = { bar: 1, diner: 1 };
const STUDY = { books: 1, cafe: 1 };

// ---- sidewalk graph -------------------------------------------------------------------------

const graphs = new WeakMap();

/**
 * Walkable network: the corner points of every junction (from the sidewalk layout), joined along
 * each sidewalk run and around each junction, either round the block corner or across a road.
 */
export function sidewalkGraph(region) {
  if (graphs.has(region)) return graphs.get(region);
  const S = streetscape(region), L = S.layout;
  const nodes = [], adj = [], index = new Map();
  const key = (edge, end, side) => edge + ':' + end + ':' + side;
  const link = (i, j, cost, kind) => { adj[i].push({ to: j, cost, kind }); adj[j].push({ to: i, cost, kind }); };
  for (const [nodeId, list] of L.corners) {
    const first = nodes.length;
    for (const c of list) {
      index.set(key(c.edge, c.end, c.side), nodes.length);
      nodes.push({ x: c.x, z: c.z, edge: c.edge, end: c.end, side: c.side, a: c.a, node: nodeId, hasRun: false });
      adj.push([]);
    }
    const n = list.length;
    if (n < 2) continue;
    // every road leaving the junction, paved or not, to tell crossings from block corners
    const roadAngles = (L.atNode.get(nodeId) || []).map((e) => { const [dx, dz] = L.outDir(e, nodeId); return Math.atan2(dz, dx); });
    for (let i = 0; i < (n === 2 ? 1 : n); i++) {
      const p = list[i], q = list[(i + 1) % n];
      const span = (q.ang - p.ang + Math.PI * 4) % (Math.PI * 2);
      const cross = roadAngles.some((t) => { const d = (t - p.ang + Math.PI * 4) % (Math.PI * 2); return d > 0 && d < span; });
      const d = hypot2(q.x - p.x, q.z - p.z);
      if (!cross && d > 30) continue; // a wide gap round a corner that isn't a sidewalk
      link(first + i, first + (i + 1) % n, d * (cross ? 1.4 : 1), cross ? 'cross' : 'corner');
    }
  }
  const runs = new Map(); // edge:side -> [nodeA, nodeB]
  for (const I of L.info.values()) {
    for (const s of [1, -1]) {
      const ia = index.get(key(I.e.id, 'a', s)), ib = index.get(key(I.e.id, 'b', s));
      if (ia == null || ib == null) continue;
      runs.set(I.e.id + ':' + s, [ia, ib]);
      nodes[ia].hasRun = true;
      nodes[ib].hasRun = true;
      if (nodes[ib].a > nodes[ia].a + 0.3) link(ia, ib, nodes[ib].a - nodes[ia].a, 'run');
    }
  }
  // E14: Precompute hasRun node list + 64 m spatial index for O(1) nearestSidewalkPlace without string allocations
  const NODE_CELL = 64;
  const runNodes = [];
  const nodeCells = new Map();
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    if (!n.hasRun) continue;
    runNodes.push(n);
    const ck = (Math.floor(n.x / NODE_CELL) + 8192) * 16384 + (Math.floor(n.z / NODE_CELL) + 8192);
    let bucket = nodeCells.get(ck);
    if (!bucket) { bucket = []; nodeCells.set(ck, bucket); }
    bucket.push(n);
  }
  const g = { nodes, adj, runs, runNodes, nodeCells, nodeCellSize: NODE_CELL, info: L.info };
  graphs.set(region, g);
  return g;
}

/**
 * PROP-003 / E14: Find the closest sidewalkGraph node to world position (x, z) and return a place
 * object suitable as `from` for `walkRoute()` when re-projecting a fleeing NPC back onto valid sidewalks.
 */
export function nearestSidewalkPlace(region, x, z, maxDist = 90) {
  const g = sidewalkGraph(region);
  let best = null, bestD2 = maxDist * maxDist;
  const cellSize = g.nodeCellSize;
  const r = Math.ceil(maxDist / cellSize);
  if (r <= 6) {
    const cx0 = Math.floor(x / cellSize), cz0 = Math.floor(z / cellSize);
    const cells = g.nodeCells;
    for (let ox = -r; ox <= r; ox++) {
      const rowKey = (cx0 + ox + 8192) * 16384;
      for (let oz = -r; oz <= r; oz++) {
        const list = cells.get(rowKey + (cz0 + oz + 8192));
        if (!list) continue;
        for (let i = 0; i < list.length; i++) {
          const n = list[i];
          const dx = n.x - x, dz = n.z - z;
          const d2 = dx * dx + dz * dz;
          if (d2 < bestD2) {
            bestD2 = d2;
            best = n;
          }
        }
      }
    }
  } else {
    const runNodes = g.runNodes;
    for (let i = 0; i < runNodes.length; i++) {
      const n = runNodes[i];
      const dx = n.x - x, dz = n.z - z;
      const d2 = dx * dx + dz * dz;
      if (d2 < bestD2) {
        bestD2 = d2;
        best = n;
      }
    }
  }
  if (!best) return null;
  return { kind: 'spot', x: best.x, z: best.z, edge: best.edge, side: best.side, a: best.a };
}

// E14: Reusable Dijkstra scratch buffers with generation stamp + flat binary heap (zero per-call typed array/Map/tuple allocations)
let _dijkCap = 0;
let _dijkDist = new Float64Array(0);
let _dijkPrev = new Int32Array(0);
let _dijkStamp = new Uint32Array(0);
let _dijkGen = 0;
let _heapCap = 256;
let _heapDist = new Float64Array(_heapCap);
let _heapNode = new Int32Array(_heapCap);
const _dijkPath = [];

function ensureDijkScratch(N) {
  if (N > _dijkCap) {
    let cap = _dijkCap || 256;
    while (cap < N) cap <<= 1;
    _dijkCap = cap;
    _dijkDist = new Float64Array(cap);
    _dijkPrev = new Int32Array(cap);
    _dijkStamp = new Uint32Array(cap);
    _dijkGen = 0;
  }
  _dijkGen++;
  if (_dijkGen >= 0xffffffff) {
    _dijkStamp.fill(0);
    _dijkGen = 1;
  }
}

/** Flat binary-heap Dijkstra from 2 scalar starts to 2 scalar goals. Returns reusable path array or null. */
function shortest(g, s0, sd0, s1, sd1, g0, gd0, g1, gd1) {
  const N = g.nodes.length;
  if (N === 0) return null;
  ensureDijkScratch(N);
  const gen = _dijkGen;
  const dist = _dijkDist, prev = _dijkPrev, stamp = _dijkStamp;
  let heapLen = 0;
  const heapPush = (node, d) => {
    if (heapLen >= _heapCap) {
      _heapCap <<= 1;
      const nd = new Float64Array(_heapCap); nd.set(_heapDist); _heapDist = nd;
      const nn = new Int32Array(_heapCap); nn.set(_heapNode); _heapNode = nn;
    }
    let k = heapLen++;
    while (k > 0) {
      const p = (k - 1) >> 1;
      if (_heapDist[p] <= d) break;
      _heapDist[k] = _heapDist[p];
      _heapNode[k] = _heapNode[p];
      k = p;
    }
    _heapDist[k] = d;
    _heapNode[k] = node;
  };
  stamp[s0] = gen; dist[s0] = sd0; prev[s0] = -1; heapPush(s0, sd0);
  if (stamp[s1] !== gen || sd1 < dist[s1]) {
    stamp[s1] = gen; dist[s1] = sd1; prev[s1] = -1; heapPush(s1, sd1);
  }
  let best = Infinity, bestNode = -1;
  const adj = g.adj;
  while (heapLen > 0) {
    const d = _heapDist[0];
    const i = _heapNode[0];
    heapLen--;
    if (heapLen > 0) {
      const ld = _heapDist[heapLen];
      const ln = _heapNode[heapLen];
      let k = 0;
      for (;;) {
        const l = (k << 1) + 1;
        if (l >= heapLen) break;
        const r = l + 1;
        let m = l;
        if (r < heapLen && _heapDist[r] < _heapDist[l]) m = r;
        if (ld <= _heapDist[m]) break;
        _heapDist[k] = _heapDist[m];
        _heapNode[k] = _heapNode[m];
        k = m;
      }
      _heapDist[k] = ld;
      _heapNode[k] = ln;
    }
    if (d > dist[i]) continue;
    if (d >= best) break;
    if (i === g0 && d + gd0 < best) { best = d + gd0; bestNode = i; }
    if (i === g1 && d + gd1 < best) { best = d + gd1; bestNode = i; }
    const edges = adj[i];
    for (let ei = 0; ei < edges.length; ei++) {
      const edge = edges[ei];
      const to = edge.to;
      const nd = d + edge.cost;
      if (stamp[to] !== gen || nd < dist[to]) {
        stamp[to] = gen;
        dist[to] = nd;
        prev[to] = i;
        heapPush(to, nd);
      }
    }
  }
  if (bestNode < 0) return null;
  _dijkPath.length = 0;
  for (let i = bestNode; i >= 0; i = prev[i]) _dijkPath.push(i);
  _dijkPath.reverse();
  return _dijkPath;
}

/**
 * A walk between two places ({edge, side, a, x, z}) as a polyline in world space, offset into
 * the sidewalk by `off` (-0.5 curb … 0.5 shop fronts). Each point says whether the segment
 * leading to it crosses a road and carries explicit `nodeId` for crosswalk traffic signals (PROP-023).
 * Returns null when no sidewalk joins them.
 */
export function walkRoute(region, from, to, off = 0) {
  const g = sidewalkGraph(region);
  const rf = g.runs.get(from.edge + ':' + from.side), rt = g.runs.get(to.edge + ':' + to.side);
  if (!rf || !rt) return null;
  const nf = g.nodes, lat = (I, s) => s * (I.hw + I.sw * (0.5 + off));
  const pts = [];
  const add = (x, z, cross, nodeId = -1) => {
    const last = pts[pts.length - 1];
    if (last && hypot2(last.x - x, last.z - z) < 0.4) {
      if (cross) {
        last.cross = true;
        if (nodeId >= 0) last.nodeId = nodeId;
      }
      return;
    }
    pts.push({ x, z, cross: !!cross, nodeId: cross ? nodeId : -1 });
  };
  /** sample a run of edge I, side s, from along a0 to a1 */
  const run = (I, s, a0, a1, crossFirst, crossNodeId = -1) => {
    const n = Math.max(1, Math.ceil(Math.abs(a1 - a0) / 5));
    for (let k = 0; k <= n; k++) {
      const p = edgePoint(I, a0 + (a1 - a0) * (k / n), lat(I, s));
      const isCross = k === 0 && crossFirst;
      add(p.x, p.z, isCross, isCross ? crossNodeId : -1);
    }
  };
  add(from.x, from.z, false, -1);
  const If = g.info.get(from.edge);
  if (from.edge === to.edge && from.side === to.side && Math.abs(from.a - to.a) < 400) {
    run(If, from.side, from.a, to.a, false, -1);
  } else {
    const P = shortest(
      g,
      rf[0], Math.abs(from.a - nf[rf[0]].a),
      rf[1], Math.abs(nf[rf[1]].a - from.a),
      rt[0], Math.abs(to.a - nf[rt[0]].a),
      rt[1], Math.abs(nf[rt[1]].a - to.a),
    );
    if (!P) return null;
    run(If, from.side, from.a, nf[P[0]].a, false, -1);
    let crossNext = false;
    let crossNextNode = -1;
    for (let k = 1; k < P.length; k++) {
      const A = nf[P[k - 1]], B = nf[P[k]];
      const lk = g.adj[P[k - 1]].find((l) => l.to === P[k]);
      if (lk.kind === 'run') {
        run(g.info.get(A.edge), A.side, A.a, B.a, crossNext, crossNextNode);
        crossNext = false;
        crossNextNode = -1;
      } else if (lk.kind === 'cross') {
        // PROP-13 & PROP-023: Emit explicit entry & exit corner waypoints tagged with exact intersection nodeId
        const crossNode = A.node != null ? A.node : (B.node != null ? B.node : -1);
        add(A.x, A.z, crossNext, crossNext ? crossNextNode : -1);
        add(B.x, B.z, true, crossNode);
        crossNext = false;
        crossNextNode = -1;
      } else if (lk.kind === 'corner') {
        add(A.x, A.z, crossNext, crossNext ? crossNextNode : -1);
        add(B.x, B.z, false, -1);
        crossNext = false;
        crossNextNode = -1;
      }
    }
    const last = nf[P[P.length - 1]];
    run(g.info.get(to.edge), to.side, last.a, to.a, crossNext, crossNextNode);
  }
  add(to.x, to.z, false, -1);
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + hypot2(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z));
  return { pts, cum, len: cum[cum.length - 1] };
}

/** Point at distance s along a route, with the index of the segment it is on. */
export function routeAt(route, s, out) {
  const res = out || { x: 0, z: 0, i: 0 };
  if (!route || !Array.isArray(route.pts) || route.pts.length === 0) {
    res.x = 0; res.z = 0; res.i = 0;
    return res;
  }
  const pts = route.pts;
  const cum = Array.isArray(route.cum) ? route.cum : null;
  if (pts.length === 1) {
    const p0 = pts[0];
    res.x = p0 && Number.isFinite(p0.x) ? p0.x : 0;
    res.z = p0 && Number.isFinite(p0.z) ? p0.z : 0;
    res.i = 0;
    return res;
  }
  const maxLen = Number.isFinite(route.len) ? route.len : (cum && Number.isFinite(cum[cum.length - 1]) ? cum[cum.length - 1] : 0);
  const safeS = Number.isFinite(s) ? Math.max(0, Math.min(maxLen, s)) : 0;
  let i = 1;
  if (cum) {
    const maxIdx = Math.min(pts.length - 1, cum.length - 1);
    while (i < maxIdx && (cum[i] || 0) < safeS) i++;
    if (i > maxIdx) i = Math.max(1, maxIdx);
  }
  const p0 = pts[i - 1] || pts[0];
  const p1 = pts[i] || p0;
  if (!p0 || !p1) {
    res.x = 0; res.z = 0; res.i = 0;
    return res;
  }
  const c0 = cum && Number.isFinite(cum[i - 1]) ? cum[i - 1] : 0;
  const c1 = cum && Number.isFinite(cum[i]) ? cum[i] : c0;
  const L = (c1 - c0) || 1;
  const rawT = (safeS - c0) / L;
  const t = Number.isFinite(rawT) ? Math.max(0, Math.min(1, rawT)) : 0;
  res.x = p0.x + (p1.x - p0.x) * t;
  res.z = p0.z + (p1.z - p0.z) * t;
  res.i = i;
  return res;
}

/**
 * A07 / P11: Collect ALL crosswalk segments at an intersection starting from `fromIdx`
 * (covering multi-leg / consecutive crossings at the same junction, not just the first segment).
 * Writes segment end-point indices into `outIndices` (zero-alloc) and returns count.
 */
export function crosswalkSegmentsAt(route, fromIdx, outIndices) {
  outIndices.length = 0;
  if (!route || !route.pts || fromIdx < 1 || fromIdx >= route.pts.length) return 0;
  const pts = route.pts;
  if (!pts[fromIdx] || !pts[fromIdx].cross) return 0;
  const anchorNode = pts[fromIdx].nodeId != null ? pts[fromIdx].nodeId : -1;
  // Walk backward to the very first cross segment of this intersection
  let start = fromIdx;
  while (start > 1 && pts[start - 1] && pts[start - 1].cross) {
    const prevNode = pts[start - 1].nodeId != null ? pts[start - 1].nodeId : -1;
    if (anchorNode >= 0 && prevNode >= 0 && prevNode !== anchorNode) break;
    start--;
  }
  // Walk forward across all cross segments (including corner-bridged multi-leg crossings at same nodeId)
  for (let i = start; i < pts.length; i++) {
    const pt = pts[i];
    if (!pt) break;
    if (pt.cross) {
      if (anchorNode >= 0 && pt.nodeId >= 0 && pt.nodeId !== anchorNode) break;
      outIndices.push(i);
    } else if (i > start) {
      // Allow bridging a single short corner waypoint (< 6 m) inside the same intersection
      const next = pts[i + 1];
      if (next && next.cross && (anchorNode < 0 || next.nodeId === anchorNode)) {
        const d = hypot2(pt.x - pts[i - 1].x, pt.z - pts[i - 1].z);
        if (d < 6.0) continue;
      }
      break;
    }
  }
  return outIndices.length;
}

/**
 * A09 / P17: Canonical bench & cafeTable seating slots with guaranteed >= 0.75 m spacing.
 */
export const MIN_SEAT_SPACING = 0.75;
export function seatSlotsForPlace(place) {
  if (!place) return [];
  const px = Math.round(place.x * 10);
  const pz = Math.round(place.z * 10);
  const y = place.face || 0;
  const c = Math.cos(y), s = Math.sin(y);
  if (place.spot === 'bench') {
    // Two bench slots spaced 0.88 m apart (>= 0.75 m)
    return [
      { key: 'b:' + px + ',' + pz + ':0', x: place.x + c * (-0.44) + s * 0.62, z: place.z + s * (-0.44) - c * 0.62, yaw: Math.PI - y, sit: 1 },
      { key: 'b:' + px + ',' + pz + ':1', x: place.x + c * 0.44 + s * 0.62, z: place.z + s * 0.44 - c * 0.62, yaw: Math.PI - y, sit: 1 },
    ];
  }
  if (place.spot === 'cafeTable') {
    // Two opposite cafe chairs spaced 1.12 m apart (>= 0.75 m)
    return [
      { key: 'c:' + px + ',' + pz + ':0', x: place.x - c * 0.56, z: place.z - s * 0.56, yaw: Math.atan2(c, s), sit: 1 },
      { key: 'c:' + px + ',' + pz + ':1', x: place.x + c * 0.56, z: place.z + s * 0.56, yaw: Math.atan2(-c, -s), sit: 1 },
    ];
  }
  return [];
}

// ---- places ---------------------------------------------------------------------------------

const cities = new WeakMap();

/** Places to go, bucketed by street chunk, built on first use. */
function city(region) {
  if (cities.has(region)) return cities.get(region);
  const S = streetscape(region), L = S.layout, size = region.lots.size;
  const byChunk = new Map();
  const doorPlace = (d) => ({ kind: 'door', x: d.x, z: d.z, edge: d.edge, side: d.side, a: d.a, door: d });
  const MAX_CITY_CHUNKS = 96;
  function chunk(cx, cz) {
    const k = cx + ',' + cz;
    if (byChunk.has(k)) {
      const hit = byChunk.get(k);
      byChunk.delete(k);
      byChunk.set(k, hit);
      return hit;
    }
    const c = { homes: [], work: [], eat: [], errand: [], night: [], bench: [], busStop: [], cafeTable: [], study: [] };
    const ch = S.chunk(cx, cz);
    for (const d of ch.doors) {
      if (d.a == null || !L.info.has(d.edge)) continue;
      const p = doorPlace(d);
      if (d.use === 'home') c.homes.push(p);
      else if (d.use === 'offices') c.work.push(p);
      else if (d.use === 'shop') {
        c.work.push(p);
        if (EAT[d.shop.type]) c.eat.push(p);
        if (ERRAND[d.shop.type]) c.errand.push(p);
        if (NIGHT_OUT[d.shop.type]) c.night.push(p);
        if (STUDY[d.shop.type]) c.study.push(p);
      }
    }
    for (const s of ch.spots) {
      if (s.kind === 'cafeTable') {
        const d = S.doors[s.door];
        if (!d || d.a == null || !L.info.has(d.edge)) continue;
        c.cafeTable.push({ kind: 'spot', spot: 'cafeTable', x: s.x, z: s.z, edge: d.edge, side: d.side, a: d.a, face: s.yaw });
      } else if (L.info.has(s.edge)) c[s.kind].push({ kind: 'spot', spot: s.kind, x: s.x, z: s.z, edge: s.edge, side: s.side, a: s.a, face: s.yaw });
    }
    if (byChunk.size >= MAX_CITY_CHUNKS) byChunk.delete(byChunk.keys().next().value);
    byChunk.set(k, c);
    return c;
  }
  const out = { chunk, size, S, nearBy: new Map() };
  cities.set(region, out);
  return out;
}

/** Choose a place of a kind near (x, z), within maxD metres (widening once if none). */
function pick(C, kind, x, z, maxD, rng, notThis) {
  // pools are cached per kind, radius and chunk under number keys, and the pick counts the matches
  // and walks to the chosen one instead of collecting them: this runs for every resident whose day
  // is planned, and the string keys and lists it built were a steady source of garbage
  let byR = C.nearBy.get(kind);
  if (!byR) { byR = new Map(); C.nearBy.set(kind, byR); }
  for (let pass = 0; pass < 2; pass++) {
    const R = pass === 0 ? maxD : maxD * 1.8;
    const cx = Math.floor(x / C.size), cz = Math.floor(z / C.size), ck = (cx + 4096) * 8192 + (cz + 4096);
    let cells = byR.get(R);
    if (!cells) { cells = new Map(); byR.set(R, cells); }
    let pool = cells.get(ck);
    if (!pool) {
      pool = [];
      const n = Math.ceil(R / C.size) + 1, mx = (cx + 0.5) * C.size, mz = (cz + 0.5) * C.size, reach = R + C.size * 0.75;
      for (let i = -n; i <= n; i++) for (let j = -n; j <= n; j++) {
        for (const p of C.chunk(cx + i, cz + j)[kind]) if (Math.abs(p.x - mx) < reach && Math.abs(p.z - mz) < reach) pool.push(p);
      }
      if (cells.size >= 48) cells.delete(cells.keys().next().value);
      cells.set(ck, pool);
    }
    let count = 0;
    for (let i = 0; i < pool.length; i++) {
      const p = pool[i];
      if (p !== notThis && Math.abs(p.x - x) < R && Math.abs(p.z - z) < R && hypot2(p.x - x, p.z - z) < R) count++;
    }
    if (!count) continue;
    let want = Math.floor(rng() * count);
    for (let i = 0; i < pool.length; i++) {
      const p = pool[i];
      if (p !== notThis && Math.abs(p.x - x) < R && Math.abs(p.z - z) < R && hypot2(p.x - x, p.z - z) < R && want-- === 0) return p;
    }
  }
  return null;
}

// ---- residents ------------------------------------------------------------------------------

const ROLES = ['worker', 'worker', 'commuter', 'commuter', 'retiree', 'retiree', 'student', 'shopper', 'shopper', 'runner', 'night_owl', 'idle'];

/** A05: Map resident role to canonical Big-Five Lite archetype. */
export function roleToArchetype(role) {
  if (role === 'retiree' || role === 'elder') return 'elder';
  if (role === 'runner' || role === 'jogger') return 'jogger';
  if (role === 'commuter') return 'commuter';
  if (role === 'shopper') return 'shopper';
  if (role === 'night_owl') return 'night_owl';
  if (role === 'worker') return 'worker';
  return 'commuter';
}

/** PROP-020: Role-coupled gait speed and carry-prop selection. */
function roleBiomechanics(role, hurry, propR) {
  if (role === 'retiree' || role === 'elder') {
    return {
      speed: 0.76 + hurry * 0.26,
      carryProp: propR < 0.28 ? 'bag' : (propR < 0.36 ? 'coffee' : 'none'),
    };
  }
  if (role === 'night_owl') {
    return {
      speed: 0.96 + hurry * 0.42,
      carryProp: propR < 0.28 ? 'coffee' : (propR < 0.45 ? 'bag' : 'none'),
    };
  }
  if (role === 'worker' || role === 'commuter') {
    return {
      speed: 1.02 + hurry * 0.45,
      carryProp: propR < 0.34 ? 'bag' : (propR < 0.62 ? 'coffee' : 'none'),
    };
  }
  if (role === 'student') {
    return {
      speed: 1.08 + hurry * 0.48,
      carryProp: propR < 0.42 ? 'bag' : (propR < 0.64 ? 'coffee' : 'none'),
    };
  }
  if (role === 'runner') {
    return {
      speed: 1.55 + hurry * 0.45,
      carryProp: 'none',
    };
  }
  if (role === 'shopper') {
    return {
      speed: 0.90 + hurry * 0.36,
      carryProp: propR < 0.62 ? 'bag' : (propR < 0.76 ? 'coffee' : 'none'),
    };
  }
  return {
    speed: 0.86 + hurry * 0.46,
    carryProp: propR < 0.22 ? 'coffee' : (propR < 0.46 ? 'bag' : 'none'),
  };
}

/** People living behind a home door: a house has a family, an apartment lobby a whole building. */
export function residentsOf(door, seed) {
  const rng = makeRng((seed ^ Math.imul(door.id + 1, 0x2c1b3c6d) ^ 0x9e0f) >>> 0);
  const flats = door.building.kind !== 'house';
  const b = door.building, floors = Math.max(1, Math.floor((b.h || 6) / 3.2) - (b.kind === 'house' ? 0 : 1));
  const n = flats ? Math.max(5, Math.min(64, Math.round((b.hx * b.hz * 4 * floors) / 20 * (0.6 + rng() * 0.5)))) : 1 + Math.floor(rng() * 2.6);
  const out = [];
  for (let k = 0; k < n; k++) {
    const id = door.id * 64 + k;
    const role = ROLES[Math.floor(rng() * ROLES.length)];
    const propR = rng();
    const hasUmbrella = role === 'runner' ? (rng() < 0.15) : (rng() < 0.58);
    // A05 / PROP-11: Deterministic Big-Five Lite personality traits
    const archetype = roleToArchetype(role);
    const sociability = 0.15 + rng() * 0.80;
    const courage = Math.max(0.05, Math.min(0.98, rng() + (archetype === 'worker' ? 0.08 : archetype === 'elder' ? -0.10 : 0)));
    const temper = Math.max(0.05, Math.min(0.98, rng() + (archetype === 'commuter' ? 0.10 : archetype === 'elder' ? -0.12 : 0)));
    const hurry = Math.max(0.05, Math.min(0.98, rng() + (archetype === 'commuter' || archetype === 'jogger' ? 0.18 : archetype === 'elder' ? -0.20 : 0)));
    const personality = { courage, temper, hurry, sociability, archetype };
    const bio = roleBiomechanics(role, hurry, propR);
    out.push({
      id,
      home: { kind: 'door', x: door.x, z: door.z, edge: door.edge, side: door.side, a: door.a, door },
      role,
      archetype,
      personality,
      speed: bio.speed,
      off: (rng() - 0.5) * 0.36,
      look: id,
      carryProp: bio.carryProp,
      hasUmbrella,
      // Backward-compatible trait aliases
      sociable: sociability,
      bravery: courage,
      courage,
      temper,
      hurry,
      pairGroupId: null,
      pairPartnerId: null,
      pairSide: 0,
    });
  }
  // PROP-12: Pair ~18% of co-residents into persistent friend/family walking pairs (±0.38 m offset)
  for (let k = 0; k + 1 < out.length; k += 2) {
    if (rng() < 0.18) {
      const a = out[k], b = out[k + 1];
      const baseOff = Math.max(-0.08, Math.min(0.08, (a.off + b.off) * 0.5));
      const sharedSpeed = (a.speed + b.speed) * 0.5;
      a.pairGroupId = a.id; a.pairPartnerId = b.id; a.pairSide = -1;
      b.pairGroupId = a.id; b.pairPartnerId = a.id; b.pairSide = 1;
      a.off = Math.max(-0.46, Math.min(0.46, baseOff - 0.38));
      b.off = Math.max(-0.46, Math.min(0.46, baseOff + 0.38));
      a.speed = sharedSpeed;
      b.speed = sharedSpeed;
      b.role = a.role;
    }
  }
  return out;
}

/** Real seconds to walk from p to q, guessed from the straight line (streets add about a third). */
const walkSecs = (p, q, speed) => (hypot2(q.x - p.x, q.z - p.z) * 1.35 + 6) / speed;
const toGame = (sec) => (sec * CLOCK_RATE) / 60;

/** Days 5 and 6 of every week are the weekend: no work or study, more time out. */
export const isWeekend = (day) => (((day % 7) + 7) % 7) >= 5;

// Shops that open early or stay open late set their staff's hours.
const EARLY_SHIFT = { cafe: 1, diner: 1, grocery: 1 };
const LATE_SHIFT = { bar: 1, video: 1 };

const lives = new WeakMap();

/**
 * The fixed part of a resident's life, the same every day: where they work or study and on
 * which shift, the bus stop they use, and their usual café, lunch place, bench and shop.
 * Picked once from the resident's id, so a worker goes to the same door every morning.
 */
export function lifeOf(region, res) {
  let byId = lives.get(region);
  if (!byId) { byId = new Map(); lives.set(region, byId); }
  const known = byId.get(res.id);
  if (known && known.home === res.home.door) return known;
  const C = city(region), H = res.home;
  const rng = makeRng((region.seed ^ Math.imul(res.id + 11, 0x2f6b1d35) ^ 0x51f3a7) >>> 0);
  const R = 300;
  const life = { home: res.home.door, work: null, shift: 'day', away: false, busStop: null, study: null, favEat: null, favCafe: null, favBench: null, favErrand: null, favNight: null };
  life.busStop = pick(C, 'busStop', H.x, H.z, 220, rng);
  if (res.role === 'worker') {
    life.work = pick(C, 'work', H.x, H.z, R, rng);
    const shop = life.work && life.work.door && life.work.door.use === 'shop' ? life.work.door.shop.type : null;
    life.shift = shop && LATE_SHIFT[shop] ? 'late' : (shop && EARLY_SHIFT[shop] ? 'early' : 'day');
  } else if (res.role === 'commuter') {
    // works outside the district: rides the bus from the stop nearest home
    life.away = Boolean(life.busStop);
    if (!life.away) life.work = pick(C, 'work', H.x, H.z, R, rng);
  } else if (res.role === 'student') {
    life.study = pick(C, 'study', H.x, H.z, R, rng) || pick(C, 'cafeTable', H.x, H.z, R, rng) || pick(C, 'work', H.x, H.z, R, rng);
  }
  life.favEat = pick(C, 'eat', H.x, H.z, 240, rng);
  life.favCafe = pick(C, 'cafeTable', H.x, H.z, 240, rng);
  life.favBench = pick(C, 'bench', H.x, H.z, 200, rng);
  life.favErrand = pick(C, 'errand', H.x, H.z, 260, rng);
  life.favNight = pick(C, 'night', H.x, H.z, 280, rng);
  if (byId.size > 4096) byId.delete(byId.keys().next().value);
  byId.set(res.id, life);
  return life;
}

/**
 * One resident's day as a list of stays: [{place, until, stay}] where stay is 'inside' (behind a
 * door, or gone off on the bus), 'sit' or 'stand'. The first stay is home until they head out,
 * the last is home for the night; between stays they walk, and `until` leaves time for the walk.
 *
 * Who does what:
 * - workers go to the same workplace every weekday, on the shift that place keeps (cafés and
 *   diners open early, bars and the video store close late), with a lunch break near work;
 * - commuters work outside the district: they walk to their bus stop, wait, ride off and come
 *   back on the bus in the evening;
 * - students study at the same place every weekday;
 * - at weekends, and for shoppers, retirees and the rest, the day is outings, mostly to their
 *   usual places, sometimes a bus ride out of the district;
 * - runners run a loop of waypoints with short stretching stops, not sit-downs.
 */
export function daySchedule(region, res, day) {
  const schedKey = res.pairGroupId != null ? res.pairGroupId : res.id;
  const C = city(region), rng = makeRng((region.seed ^ Math.imul(schedKey + 7, 0x51ed27) ^ Math.imul(day + 3, 0x6c8e9cf5)) >>> 0);
  const H = res.home, acts = [];
  const life = lifeOf(region, res);
  const weekend = isWeekend(day);
  let t = 0, here = H;
  const R = 300;
  const stayOf = (p) => (p.kind === 'door' ? 'inside' : p.spot === 'busStop' ? 'stand' : 'sit');
  const pairGroup = res.pairGroupId != null ? res.pairGroupId : null;
  const go = (p, dwell, until, stay) => {
    if (!p || (p !== H && t > 21.5 * 60)) return;
    if (p === here && acts.length && (!stay || stay === acts[acts.length - 1].stay)) {
      // already there: stay longer instead of a walk of zero metres
      t = Math.max(t + (dwell || 0), until || 0);
      acts[acts.length - 1].until = t;
      return;
    }
    t += toGame(walkSecs(here, p, res.speed));
    t = Math.max(t + dwell, until || 0);
    acts.push({ place: p, until: t, stay: stay || stayOf(p), pairGroup });
    here = p;
  };
  const near = (kind, r = R) => pick(C, kind, here.x, here.z, r, rng, here);
  // their usual place most days, somewhere new now and then
  const usual = (fav, kind, r = R, p = 0.65) => (fav && fav !== here && rng() < p ? fav : near(kind, r));
  // walk to the stop, wait for the bus, be gone (not simulated) until the ride back drops them off
  const busRide = (backAt) => {
    const stop = life.busStop;
    if (!stop || t > 20.5 * 60) return false;
    go(stop, 2 + rng() * 6, 0, 'stand');
    if (here !== stop) return false;
    acts.push({ place: stop, until: (t = Math.max(t + 30, backAt)), stay: 'inside', bus: true, pairGroup });
    return true;
  };
  const outing = () => {
    const r = rng();
    if (res.role === 'shopper') {
      if (r < 0.55) go(usual(life.favErrand, 'errand', R, 0.5), 12 + rng() * 22);
      else if (r < 0.78) go(usual(life.favCafe, 'cafeTable'), 18 + rng() * 25);
      else go(usual(life.favBench, 'bench', 200), 12 + rng() * 25);
      return;
    }
    if (r < 0.28) go(usual(life.favErrand, 'errand', R, 0.5), 10 + rng() * 20);
    else if (r < 0.46) go(usual(life.favBench, 'bench', 200), 15 + rng() * 40);
    else if (r < 0.62) go(usual(life.favCafe, 'cafeTable'), 20 + rng() * 30);
    else if (r < 0.76) go(usual(life.favEat, 'eat'), 25 + rng() * 30);
    else if (r < 0.9) go(near('homes', 260), 40 + rng() * 80); // visiting someone
    else busRide(t + 90 + rng() * 150); // a trip out of the district
  };
  const runLoop = () => {
    // a run: three to five waypoints, a short stretch at each, then home
    const n = 3 + Math.floor(rng() * 3);
    const used = [here];
    for (let i = 0; i < n; i++) {
      // each stretch stop somewhere new and a fair way on, so the run goes somewhere instead of back and forth
      let w = null;
      for (let tries = 0; tries < 5 && !w; tries++) {
        const c = near(rng() < 0.75 ? 'bench' : 'cafeTable', 260);
        if (c && !used.includes(c) && Math.hypot(c.x - here.x, c.z - here.z) > 45) w = c;
      }
      if (!w) continue;
      used.push(w);
      go(w, 0.6 + rng() * 1.2, 0, 'stand');
    }
    go(H, 20 + rng() * 40);
  };
  const lateShift = life.shift === 'late';
  const wakeHour = lateShift ? 10.2 : (life.shift === 'early' ? 5.6 : ({ worker: 6.6, commuter: 6.8, retiree: 8.4, elder: 8.4, idle: 8.6, student: 7.2, runner: 6.3, jogger: 6.3, shopper: 9.0, night_owl: 11.5 }[res.role] || 8.0));
  const wake = (weekend ? wakeHour + 1.2 : wakeHour) * 60 + rng() * 100;
  acts.push({ place: H, until: (t = wake), stay: 'inside' });
  const worksToday = !weekend && (res.role === 'worker' || res.role === 'commuter' || res.role === 'student');
  if (worksToday && res.role === 'commuter' && life.away) {
    if (rng() < 0.25) go(usual(life.favCafe, 'cafeTable', 200), 6 + rng() * 8);
    busRide(17.4 * 60 + rng() * 80);
    const after = rng();
    if (after < 0.4) go(usual(life.favErrand, 'errand', 260), 10 + rng() * 20);
    else if (after < 0.55) go(usual(life.favEat, 'eat', 260), 25 + rng() * 20);
  } else if (worksToday && (life.work || life.study)) {
    const work = res.role === 'student' ? life.study : (life.work || pick(C, 'work', H.x, H.z, R, rng));
    const start = lateShift ? 16.4 : (life.shift === 'early' ? 6.2 : (res.role === 'student' ? 8.0 : 8.4));
    const lunchAt = lateShift ? 19.5 : (life.shift === 'early' ? 10.5 : 12.0);
    const end = lateShift ? 23.3 : (life.shift === 'early' ? 14.4 : (res.role === 'student' ? 15.5 : 16.8));
    if (lateShift) { outing(); if (rng() < 0.5) outing(); }
    else if (rng() < 0.3) go(usual(life.favCafe, 'cafeTable', 200), 8 + rng() * 12);
    go(work, 0, start * 60 + rng() * 30);
    go(work, 0, lunchAt * 60 + rng() * 50);
    if (!lateShift) {
      const lunch = rng();
      if (lunch < 0.45) go(near('eat', 200), 30 + rng() * 15);
      else if (lunch < 0.65) go(near('cafeTable', 200), 25 + rng() * 15);
      else if (lunch < 0.8) go(near('bench', 200), 20 + rng() * 15);
    }
    go(work, 0, end * 60 + rng() * 60);
    if (lateShift) { go(H, 0); acts[acts.length - 1].until = Math.max(DAY + 1, acts[acts.length - 2].until + 1); return acts; }
    const after = rng();
    if (after < 0.45) go(usual(life.favErrand, 'errand', R), 10 + rng() * 20);
    else if (after < 0.7) go(usual(life.favBench, 'bench', 200), 15 + rng() * 30);
  } else if (res.role === 'runner') {
    runLoop();
    const n = 1 + Math.floor(rng() * 2);
    for (let k = 0; k < n; k++) outing();
    if (rng() < 0.45) { go(H, 60, 16.5 * 60 + rng() * 60); runLoop(); }
  } else {
    const n = res.role === 'retiree' ? 2 + Math.floor(rng() * 2) : 3 + Math.floor(rng() * 3) + (weekend ? 1 : 0);
    for (let k = 0; k < n; k++) {
      outing();
      if (res.role === 'retiree' && k === 0 && t < 12 * 60) { go(H, 40, 12.2 * 60 + rng() * 60); }
    }
  }
  go(H, 0, Math.max(t, (res.role === 'retiree' ? 16.5 : 17.5) * 60 + rng() * 120));
  const nightProb = res.role === 'night_owl' ? 0.88 : (res.role === 'retiree' ? 0.15 : (weekend ? 0.55 : 0.35));
  if (rng() < nightProb && t < (res.role === 'night_owl' ? 21.4 * 60 : 21 * 60)) {
    // a night out: night owls stay at the bar until close to midnight, others leave earlier
    const lastCall = res.role === 'night_owl' ? Math.min(23.4, 21.9 + rng() * 1.6) : Math.min(23.0, (weekend ? 21.0 : 20.0) + rng() * 1.6);
    const venue = usual(life.favNight, 'night', R, 0.6);
    // some stand out by the door first (a smoke, waiting for friends), and some come out for a last chat
    if (rng() < 0.4) go(venue, 8 + rng() * 14, 0, 'stand');
    go(venue, 50 + rng() * 40, lastCall * 60, 'inside');
    if (rng() < 0.35) go(venue, 6 + rng() * 12, 0, 'stand');
    if (rng() < 0.3 && t < 21.5 * 60) go(near('bench', 200), 10 + rng() * 15);
    go(H, 0);
  }
  acts[acts.length - 1].until = Math.max(DAY + 1, acts.length > 1 ? acts[acts.length - 2].until + 1 : 0);
  return acts;
}

/**
 * Where a resident is at game minute m (of the day the schedule is for): heading to or staying
 * at stay k. `walked` is the real seconds since they set off for it (0 while at the first stay).
 */
export function stateAt(acts, m, out) {
  const res = out || { k: 0, walked: 0 };
  if (m < acts[0].until) {
    res.k = 0;
    res.walked = 0;
    return res;
  }
  for (let k = 1; k < acts.length; k++) {
    if (m < acts[k].until) {
      res.k = k;
      res.walked = ((m - acts[k - 1].until) * 60) / CLOCK_RATE;
      return res;
    }
  }
  res.k = acts.length - 1;
  res.walked = Infinity;
  return res;
}

/** Street furniture, parked cars (OBB), and buildings (OBB) that people steer around & collide with, per 8 m cell. */
export function obstacleGrid(region) {
  const MAX_OBSTACLE_CHUNKS = 64;
  const S = streetscape(region), cells = new Map(), loadedChunks = new Map();
  const lotSize = region.lots.size;
  const cellKey = (gx, gz) => (gx + 8192) * 16384 + (gz + 8192);
  let activeChunkK = 0;
  let activeChunkCells = null;
  let coastHGrid = null;
  const putCell = (gx, gz, obj) => {
    const k = cellKey(gx, gz);
    let arr = cells.get(k);
    if (!arr) cells.set(k, (arr = []));
    arr.push(obj);
    if (activeChunkCells) activeChunkCells.add(k);
  };
  const add = (x, z, r) => {
    const obj = { x, z, r, isObb: false, isBuilding: false, buildingId: null, _qStamp: 0, _chunkK: activeChunkK };
    const gx0 = Math.floor((x - r) / 8), gx1 = Math.floor((x + r) / 8);
    const gz0 = Math.floor((z - r) / 8), gz1 = Math.floor((z + r) / 8);
    for (let gx = gx0; gx <= gx1; gx++) for (let gz = gz0; gz <= gz1; gz++) putCell(gx, gz, obj);
  };
  const addObb = (x, z, hx, hz, yaw, buildingId = null) => {
    const co = Math.cos(yaw), si = Math.sin(yaw);
    const ax = Math.abs(co) * hx + Math.abs(si) * hz;
    const az = Math.abs(si) * hx + Math.abs(co) * hz;
    const obj = {
      x, z, hx, hz, yaw, co, si,
      r: hypot2(hx, hz),
      isObb: true,
      isBuilding: buildingId != null,
      buildingId,
      _qStamp: 0,
      _chunkK: activeChunkK,
    };
    const gx0 = Math.floor((x - ax) / 8), gx1 = Math.floor((x + ax) / 8);
    const gz0 = Math.floor((z - az) / 8), gz1 = Math.floor((z + az) / 8);
    for (let gx = gx0; gx <= gx1; gx++) for (let gz = gz0; gz <= gz1; gz++) putCell(gx, gz, obj);
  };
  // Least recently used chunk goes first. The last use is a stamp kept beside the chunk, not the
  // Map's order: moving a key to the end (delete + set) on every query made the Map reallocate its
  // table thousands of times a frame, and near() is the hottest query the crowd makes.
  const lastUse = new Map();
  let useClock = 0;
  function evictOldestChunk() {
    let oldK = -1, oldT = Infinity;
    for (const [k, t] of lastUse) if (t < oldT) { oldT = t; oldK = k; }
    const touchedCells = loadedChunks.get(oldK);
    if (!touchedCells) return;
    loadedChunks.delete(oldK);
    lastUse.delete(oldK);
    for (const ck of touchedCells) {
      const arr = cells.get(ck);
      if (!arr) continue;
      let w = 0;
      for (let i = 0; i < arr.length; i++) {
        if (arr[i]._chunkK !== oldK) arr[w++] = arr[i];
      }
      if (w === 0) cells.delete(ck);
      else arr.length = w;
    }
  }
  function load(cx, cz) {
    const k = (cx + 4096) * 8192 + (cz + 4096);
    useClock = (useClock + 1) & 0x3fffffff; // stays a small integer, so it never allocates
    if (loadedChunks.has(k)) { lastUse.set(k, useClock); return; }
    if (loadedChunks.size >= MAX_OBSTACLE_CHUNKS) evictOldestChunk();
    activeChunkK = k;
    activeChunkCells = new Set();
    loadedChunks.set(k, activeChunkCells);
    lastUse.set(k, useClock);
    const ch = S.chunk(cx, cz);
    for (const p of ch.props) {
      if (p.kind === 'manhole' || p.kind === 'ac') continue;
      const sz = PROP_SIZE[p.kind] || { r: 0.4 };
      if (sz.r != null) add(p.x, p.z, sz.r);
      else {
        const ax = Math.cos(p.yaw || 0), az = Math.sin(p.yaw || 0), r = Math.min(sz.hx, sz.hz);
        const n = Math.max(1, Math.round(Math.max(sz.hx, sz.hz) / r));
        const long = sz.hx >= sz.hz ? [ax, az] : [-az, ax];
        for (let q = 0; q < n; q++) { const u = (q / Math.max(1, n - 1) - 0.5) * 2 * (Math.max(sz.hx, sz.hz) - r); add(p.x + long[0] * u, p.z + long[1] * u, r); }
      }
    }
    // Parked cars as full OBBs matching streamer.js yaw convention
    for (const c of ch.parked) addObb(c.x, c.z, 1.1, 2.3, c.yaw || 0, null);
    const lots = region.lots.get(cx, cz);
    if (lots) {
      // PROP-019: Buildings as full OBBs tagged with buildingId for selective doorStepT filtering & LOS occlusion
      for (const b of lots.buildings) {
        const bId = b.id != null ? b.id : b;
        addObb(b.x, b.z, b.hx, b.hz, -(b.yaw || 0), bId);
      }
      for (const p of lots.props) if (p.kind === 'streetlight' || p.kind === 'trafficlight') add(p.x, p.z, 0.2);
    }
    // PROP-03 / E15: Sample coastal elevation via fast region.terrain.sample at 16 m step (avoids 1,156 ground.sampleHeight spikes)
    const sampleH = (region.terrain && typeof region.terrain.sample === 'function')
      ? region.terrain.sample
      : (region.ground && typeof region.ground.sampleHeight === 'function' ? region.ground.sampleHeight : null);
    if (sampleH) {
      const x0 = cx * lotSize, z0 = cz * lotSize;
      const step = 16;
      const n = Math.max(1, Math.round(lotSize / step));
      let maybeCoast = false;
      for (let ci = 0; ci <= 2 && !maybeCoast; ci++) {
        for (let cj = 0; cj <= 2 && !maybeCoast; cj++) {
          if (sampleH(x0 + ci * (lotSize * 0.5), z0 + cj * (lotSize * 0.5)) < 6.0) maybeCoast = true;
        }
      }
      if (maybeCoast) {
        const pn = n + 2;
        if (!coastHGrid || coastHGrid.length < pn * pn) coastHGrid = new Float32Array(pn * pn);
        const hGrid = coastHGrid;
        for (let iz = 0; iz < pn; iz++) {
          const wz = z0 + (iz - 1) * step + step * 0.5;
          for (let ix = 0; ix < pn; ix++) {
            const wx = x0 + (ix - 1) * step + step * 0.5;
            hGrid[iz * pn + ix] = sampleH(wx, wz);
          }
        }
        const COAST_THRESH = -0.35;
        const coastR = 8.5;
        for (let iz = 1; iz <= n; iz++) {
          for (let ix = 1; ix <= n; ix++) {
            const h = hGrid[iz * pn + ix];
            if (h >= COAST_THRESH) continue;
            if (
              hGrid[iz * pn + (ix - 1)] >= COAST_THRESH ||
              hGrid[iz * pn + (ix + 1)] >= COAST_THRESH ||
              hGrid[(iz - 1) * pn + ix] >= COAST_THRESH ||
              hGrid[(iz + 1) * pn + ix] >= COAST_THRESH
            ) {
              const wx = x0 + (ix - 1) * step + step * 0.5;
              const wz = z0 + (iz - 1) * step + step * 0.5;
              const obj = { x: wx, z: wz, r: coastR, isObb: false, isBuilding: false, buildingId: null, isCoast: true, _qStamp: 0, _chunkK: activeChunkK };
              const gx0 = Math.floor((wx - coastR) / 8), gx1 = Math.floor((wx + coastR) / 8);
              const gz0 = Math.floor((wz - coastR) / 8), gz1 = Math.floor((wz + coastR) / 8);
              for (let gx = gx0; gx <= gx1; gx++) for (let gz = gz0; gz <= gz1; gz++) putCell(gx, gz, obj);
            }
          }
        }
      }
    }
    activeChunkCells = null;
  }
  const nearOut = [];
  let qStamp = 0;
  return {
    near(x, z) {
      const cx = Math.floor(x / lotSize), cz = Math.floor(z / lotSize);
      load(cx, cz);
      const lx = x - cx * lotSize, lz = z - cz * lotSize;
      if (lx < 24) load(cx - 1, cz); else if (lx > lotSize - 24) load(cx + 1, cz);
      if (lz < 24) load(cx, cz - 1); else if (lz > lotSize - 24) load(cx, cz + 1);
      const gx = Math.floor(x / 8), gz = Math.floor(z / 8);
      qStamp++;
      nearOut.length = 0;
      for (let ox = -1; ox <= 1; ox++) {
        for (let oz = -1; oz <= 1; oz++) {
          const cell = cells.get(cellKey(gx + ox, gz + oz));
          if (!cell) continue;
          for (let i = 0; i < cell.length; i++) {
            const o = cell[i];
            if (o._qStamp === qStamp) continue;
            o._qStamp = qStamp;
            nearOut.push(o);
          }
        }
      }
      return nearOut.length ? nearOut : null;
    },
  };
}

/** Everyone whose home is within r metres of (x, z), in a stable order. */
/**
 * A05: Find the closest rain shelter (bus stop canopy, shop/cafe doorway, or home doorway)
 * within `maxD` metres so umbrella-less pedestrians can seek cover during rain.
 */
export function nearestShelter(region, x, z, maxD = 70) {
  const C = city(region);
  const cx = Math.floor(x / C.size), cz = Math.floor(z / C.size);
  const n = Math.ceil(maxD / C.size) + 1;
  let best = null, bestD2 = maxD * maxD;
  const kinds = ['busStop', 'eat', 'errand', 'homes'];
  for (let i = -n; i <= n; i++) {
    for (let j = -n; j <= n; j++) {
      const ch = C.chunk(cx + i, cz + j);
      for (let k = 0; k < kinds.length; k++) {
        const list = ch[kinds[k]];
        if (!list) continue;
        for (let m = 0; m < list.length; m++) {
          const p = list[m];
          const dx = p.x - x, dz = p.z - z;
          const d2 = dx * dx + dz * dz;
          if (d2 < bestD2 && d2 > 4.0) {
            bestD2 = d2;
            best = p;
          }
        }
      }
    }
  }
  return best;
}

export function residentsNear(region, x, z, r, cache) {
  const C = city(region), size = C.size, n = Math.ceil(r / size), out = [];
  const cx = Math.floor(x / size), cz = Math.floor(z / size);
  for (let i = -n; i <= n; i++) for (let j = -n; j <= n; j++) {
    const k = (cx + i) + ',' + (cz + j);
    let list = cache.get(k);
    if (list) {
      cache.delete(k);
      cache.set(k, list);
    } else {
      list = [];
      for (const h of C.chunk(cx + i, cz + j).homes) list.push(...residentsOf(h.door, region.seed));
      if (cache.size >= 80) cache.delete(cache.keys().next().value);
      cache.set(k, list);
    }
    for (const res of list) if (Math.abs(res.home.x - x) < r && Math.abs(res.home.z - z) < r) out.push(res);
  }
  return out;
}
