import { makeRng } from './rng.js';
import { hypot2 } from '../../shared/math.js';

// Settlements and the road network of the open world. Pure data: nodes, edges with a
// centreline polyline {x, y, z} (y = road elevation, grade-limited), settlements with names.

// Proportioned against real vehicle widths (sedan 1.80 m, truck/bus 2.36 m × 8.70 m):
// avenues carry two driving lanes + two curb parking lanes; highways carry four lanes + shoulders.
const WIDTH = { highway: 22, ring: 18, avenue: 16, street: 9.5, rural: 8.5, dirt: 6.5 };
export const ROAD_SPEED_LIMIT = { highway: 30, ring: 18, avenue: 16, street: 11, rural: 20, dirt: 9 };

export function roadSpeedLimit(kind) {
  return ROAD_SPEED_LIMIT[kind] || 14;
}

export function isMultiLaneRoad(edgeKind, roadWidth) {
  const w = Number.isFinite(roadWidth) && roadWidth > 0 ? roadWidth : (WIDTH[edgeKind] || 9.5);
  return edgeKind === 'highway' || edgeKind === 'ring' || (edgeKind === 'avenue' && w >= 14);
}

/**
 * Canonical right-hand lane lateral offset from road centerline (meters).
 * laneIndex 0 = outer/curb driving lane, laneIndex 1 = inner/fast driving lane.
 */
export function getLaneOffset(edgeKind, roadWidth, laneIndex = 0) {
  const w = Number.isFinite(roadWidth) && roadWidth > 0 ? roadWidth : (WIDTH[edgeKind] || 9.5);
  const idx = laneIndex === 1 ? 1 : 0;
  let off;
  if (edgeKind === 'avenue') {
    // 16 m avenues carry two lanes each way plus a parking lane: the outer lane sits at 3.8 m so a
    // 2.5 m truck passes curb-parked cars with 0.8 m to spare (it used to clear them by 23 cm)
    off = w >= 18 ? (idx === 1 ? 1.85 : 4.25) : w >= 14 ? (idx === 1 ? 1.7 : 3.8) : Math.min(3.2, w * 0.25);
  } else if (edgeKind === 'highway') {
    off = idx === 1 ? 2.8 : 6.8;
  } else if (edgeKind === 'ring') {
    off = idx === 1 ? 2.2 : 5.8;
  } else {
    off = w * 0.25;
  }
  const maxSafe = Math.max(1.2, w * 0.5 - 1.35);
  return off < 1.2 ? 1.2 : (off > maxSafe ? maxSafe : off);
}
const MAX_GRADE = { highway: 0.08, ring: 0.08, avenue: 0.1, street: 0.12, rural: 0.12, dirt: 0.14 };
const RING_R = 1400;
const PREFIX = ['Ash', 'Bram', 'Cedar', 'Elm', 'Fair', 'Glen', 'Hart', 'Iron', 'Kings', 'Lark', 'Mill', 'North',
  'Oak', 'Pine', 'Red', 'Silver', 'Stone', 'Thorn', 'West', 'Wolf', 'Amber', 'Bright', 'Cold', 'Dun'];
const SUFFIX = ['ford', 'field', 'haven', 'ridge', 'wood', 'brook', 'dale', 'ton', 'water', 'gate', 'hollow', 'crest'];

/** @param {{sample(x:number,z:number):number}} terrain @param {number} seed */
export function generateRoads(terrain, seed) {
  const rng = makeRng((seed ^ 0x51ed270b) >>> 0);
  const nodes = [];
  const edges = [];
  const nodeKey = new Map();
  const usedNames = new Set();

  function name(suffixWord) {
    for (let tries = 0; tries < 200; tries++) {
      const base = PREFIX[Math.floor(rng() * PREFIX.length)] + SUFFIX[Math.floor(rng() * SUFFIX.length)];
      const n = suffixWord ? base + ' ' + suffixWord : base;
      if (!usedNames.has(n)) { usedNames.add(n); return n; }
    }
    return 'Place ' + usedNames.size;
  }
  function addNode(x, z) {
    const k = Math.round(x) + ',' + Math.round(z);
    if (nodeKey.has(k)) return nodeKey.get(k);
    const n = { id: nodes.length, x, z };
    nodes.push(n);
    nodeKey.set(k, n);
    return n;
  }
  function addEdge(a, b, kind, mid) {
    if (a === b) return null;
    const raw = [{ x: a.x, z: a.z }].concat(mid || [], [{ x: b.x, z: b.z }]);
    const e = { id: edges.length, a: a.id, b: b.id, kind, width: WIDTH[kind], pts: raw.map((p) => ({ x: p.x, y: 0, z: p.z })) }; // heights are set once the network is complete
    edges.push(e);
    return e;
  }
  /** Interior polyline point nearest (x, z) over edges passing `filter`. */
  function nearestOnEdges(x, z, filter) {
    let best = null, bi = -1, bd = Infinity;
    for (const e of edges) {
      if (filter && !filter(e)) continue;
      for (let i = 1; i < e.pts.length - 1; i++) {
        const d = hypot2(e.pts[i].x - x, e.pts[i].z - z);
        if (d < bd) { bd = d; best = e; bi = i; }
      }
    }
    return best ? { edge: best, i: bi, dist: bd } : null;
  }
  /** Split an edge at its polyline point nearest (x, z); returns the junction node. */
  function splitNearest(x, z, filter) {
    const hit = nearestOnEdges(x, z, filter);
    return hit ? { node: splitAt(hit.edge, hit.i), dist: hit.dist } : null;
  }
  function splitAt(best, bi) {
    const p = best.pts[bi];
    const n = addNode(p.x, p.z);
    const tail = best.pts.slice(bi);
    const oldB = best.b;
    best.pts = best.pts.slice(0, bi + 1);
    best.b = n.id;
    edges.push({ id: edges.length, a: n.id, b: oldB, kind: best.kind, width: best.width, pts: tail });
    return n;
  }
  const onLand = (x, z, m = 1.5) => terrain.sample(x, z) >= m;
  const lineOnLand = (a, b) => {
    const n = Math.ceil(hypot2(b.x - a.x, b.z - a.z) / 20);
    for (let i = 0; i <= n; i++) if (!onLand(a.x + (b.x - a.x) * i / n, a.z + (b.z - a.z) * i / n)) return false;
    return true;
  };
  const subdiv = (a, b, step) => {
    const n = Math.max(1, Math.round(hypot2(b.x - a.x, b.z - a.z) / step));
    const out = [];
    for (let i = 1; i < n; i++) out.push({ x: a.x + (b.x - a.x) * i / n, z: a.z + (b.z - a.z) * i / n });
    return out;
  };
  const subdivMax = (a, b, maxLen) => {
    const len = hypot2(b.x - a.x, b.z - a.z);
    if (len <= 40) return [];
    const n = Math.ceil(len / maxLen);
    const out = [];
    for (let i = 1; i < n; i++) out.push({ x: a.x + (b.x - a.x) * i / n, z: a.z + (b.z - a.z) * i / n });
    return out;
  };

  // ---- settlements --------------------------------------------------------------------
  const settlements = [{ name: name('City'), kind: 'metro', x: 0, z: 0, radius: 1500 }];
  const villages = [];
  for (let t = 0; t < 600 && villages.length < 4; t++) {
    const x = (rng() * 2 - 1) * 3100, z = (rng() * 2 - 1) * 3100;
    if (hypot2(x, z) < 2100) continue;
    const h = terrain.sample(x, z);
    if (h < 4 || h > 70) continue;
    const slope = Math.abs(terrain.sample(x + 60, z) - terrain.sample(x - 60, z)) / 120 +
      Math.abs(terrain.sample(x, z + 60) - terrain.sample(x, z - 60)) / 120;
    if (slope > 0.05) continue;
    if (villages.some((v) => hypot2(v.x - x, v.z - z) < 1800)) continue;
    villages.push({ name: name(), kind: 'village', x, z, radius: 450 });
  }
  // port on the east coast: walk east until the shore
  const portZ = (rng() * 2 - 1) * 1200;
  let portX = 1800;
  while (portX < 4200 && onLand(portX + 120, portZ, 3)) portX += 20;
  const port = { name: name('Harbor'), kind: 'port', x: portX - 60, z: portZ, radius: 350 };
  settlements.push(...villages, port);

  // ---- city grid inside the ring --------------------------------------------------------
  // Larger urban blocks (110..160 m) so avenues, setbacks and buildings read at real vehicle scale
  const lines = () => {
    const out = [0];
    for (const sgn of [1, -1]) {
      let p = 0;
      while (true) {
        p += sgn * (110 + 50 * Math.min(1, Math.abs(p) / RING_R));
        if (Math.abs(p) > RING_R - 80) break;
        out.push(p + (rng() - 0.5) * 10);
      }
    }
    return out.sort((a, b) => a - b);
  };
  const gx = lines(), gz = lines();
  const inside = (x, z) => hypot2(x, z) <= RING_R - 45;
  const grid = gx.map((x) => gz.map((z) => (inside(x, z) ? addNode(x, z) : null)));
  const avenueX = new Set(gx.map((_, i) => i).filter((i) => i % 4 === 0));
  const avenueZ = new Set(gz.map((_, j) => j).filter((j) => j % 4 === 0));
  for (let i = 0; i < gx.length; i++) {
    for (let j = 0; j < gz.length; j++) {
      const n = grid[i][j];
      if (!n) continue;
      if (i + 1 < gx.length && grid[i + 1][j]) {
        const nb = grid[i + 1][j];
        addEdge(n, nb, avenueZ.has(j) ? 'avenue' : 'street', subdivMax(n, nb, 36));
      }
      if (j + 1 < gz.length && grid[i][j + 1]) {
        const nb = grid[i][j + 1];
        addEdge(n, nb, avenueX.has(i) ? 'avenue' : 'street', subdivMax(n, nb, 36));
      }
    }
  }

  // ---- ring road --------------------------------------------------------------------------
  const RING_N = 48;
  const ring = [];
  for (let k = 0; k < RING_N; k++) {
    const a = (k / RING_N) * Math.PI * 2;
    ring.push(addNode(Math.cos(a) * RING_R, Math.sin(a) * RING_R));
  }
  for (let k = 0; k < RING_N; k++) {
    const a = ring[k], b = ring[(k + 1) % RING_N];
    addEdge(a, b, 'ring', subdiv(a, b, 40));
  }
  const nearestRing = (x, z) => ring.reduce((m, r) => (hypot2(r.x - x, r.z - z) < hypot2(m.x - x, m.z - z) ? r : m), ring[0]);
  // every grid line's outer ends join the ring
  const linkOut = (n, kind) => { const r = nearestRing(n.x, n.z); addEdge(n, r, kind, subdiv(n, r, 30)); };
  for (let i = 0; i < gx.length; i++) {
    const col = grid[i].filter(Boolean);
    if (col.length) { linkOut(col[0], avenueX.has(i) ? 'avenue' : 'street'); linkOut(col[col.length - 1], avenueX.has(i) ? 'avenue' : 'street'); }
  }
  for (let j = 0; j < gz.length; j++) {
    const row = grid.map((c) => c[j]).filter(Boolean);
    if (row.length) { linkOut(row[0], avenueZ.has(j) ? 'avenue' : 'street'); linkOut(row[row.length - 1], avenueZ.has(j) ? 'avenue' : 'street'); }
  }

  // ---- least-cost paths for highways and rural roads -----------------------------------------
  const CELL = 64, HALF = 4500, NC = Math.ceil((HALF * 2) / CELL);
  const cx = (i) => -HALF + (i + 0.5) * CELL;
  const cellOf = (v) => Math.max(0, Math.min(NC - 1, Math.floor((v + HALF) / CELL)));
  const hgrid = new Float32Array(NC * NC);
  for (let j = 0; j < NC; j++) for (let i = 0; i < NC; i++) hgrid[j * NC + i] = terrain.sample(cx(i), cx(j));
  function path(from, to, avoidCity) {
    const si = cellOf(from.x), sj = cellOf(from.z), ti = cellOf(to.x), tj = cellOf(to.z);
    const g = new Float64Array(NC * NC).fill(Infinity);
    const prev = new Int32Array(NC * NC).fill(-1);
    const heap = [];
    const push = (k, f) => { heap.push([f, k]); let c = heap.length - 1; while (c > 0) { const p = (c - 1) >> 1; if (heap[p][0] <= heap[c][0]) break; [heap[p], heap[c]] = [heap[c], heap[p]]; c = p; } };
    const pop = () => { const top = heap[0]; const last = heap.pop(); if (heap.length) { heap[0] = last; let c = 0; for (;;) { const l = 2 * c + 1, r = l + 1; let m = c; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === c) break; [heap[m], heap[c]] = [heap[c], heap[m]]; c = m; } } return top; };
    const start = sj * NC + si, goal = tj * NC + ti;
    g[start] = 0; push(start, 0);
    while (heap.length) {
      const [, k] = pop();
      if (k === goal) break;
      const i = k % NC, j = (k - i) / NC;
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
        if (!di && !dj) continue;
        const ni = i + di, nj = j + dj;
        if (ni < 0 || nj < 0 || ni >= NC || nj >= NC) continue;
        const nk = nj * NC + ni;
        const h = hgrid[nk];
        if (h < 2 && nk !== goal) continue;
        if (avoidCity && hypot2(cx(ni), cx(nj)) < RING_R + 60 && nk !== goal) continue;
        const d = hypot2(di, dj) * CELL;
        const slope = Math.abs(h - hgrid[k]) / d;
        const cost = d * (1 + 60 * slope * slope + (h > 90 ? 2 : 0));
        if (g[k] + cost < g[nk]) {
          g[nk] = g[k] + cost; prev[nk] = k;
          push(nk, g[nk] + hypot2(ni - ti, nj - tj) * CELL);
        }
      }
    }
    if (prev[goal] < 0 && goal !== start) return null;
    const cells = [];
    for (let k = goal; k !== -1; k = prev[k]) cells.push({ x: cx(k % NC), z: cx(Math.floor(k / NC)) });
    cells.reverse();
    let pts = [{ x: from.x, z: from.z }].concat(cells.slice(1, -1), [{ x: to.x, z: to.z }]);
    for (let it = 0; it < 2; it++) { // Chaikin smoothing keeps the ends fixed
      const out = [pts[0]];
      for (let q = 0; q < pts.length - 1; q++) {
        const a = pts[q], b = pts[q + 1];
        out.push({ x: a.x * 0.75 + b.x * 0.25, z: a.z * 0.75 + b.z * 0.25 }, { x: a.x * 0.25 + b.x * 0.75, z: a.z * 0.25 + b.z * 0.75 });
      }
      out.push(pts[pts.length - 1]);
      pts = out;
    }
    if (!pts.every((p) => onLand(p.x, p.z, 0.8))) return null;
    return pts.slice(1, -1);
  }

  // villages: main street and cross streets around a centre node
  const villageNodes = villages.map((v) => {
    const c = addNode(v.x, v.z);
    const ang = rng() * Math.PI;
    const dx = Math.cos(ang), dz = Math.sin(ang);
    const ends = [-1, 1].map((s) => addNode(v.x + dx * 260 * s, v.z + dz * 260 * s));
    for (const e of ends) if (lineOnLand(c, e)) addEdge(c, e, 'street', subdivMax(c, e, 36));
    const crosses = 2 + Math.floor(rng() * 3);
    for (let k = 0; k < crosses; k++) {
      const off = (k / (crosses - 1) - 0.5) * 360;
      const mx = v.x + dx * off, mz = v.z + dz * off;
      if (Math.abs(off) < 30) continue;
      const hit = nearestOnEdges(mx, mz, (e) => e.kind === 'street' && hypot2(e.pts[0].x - v.x, e.pts[0].z - v.z) < 300);
      const m = hit && hit.dist < 40 ? splitAt(hit.edge, hit.i) : c;
      for (const s of [-1, 1]) {
        const e = addNode(mx - dz * 150 * s, mz + dx * 150 * s);
        if (lineOnLand(m, e)) addEdge(m, e, 'street', subdivMax(m, e, 36));
      }
    }
    return c;
  });

  // highways from the ring to each village and the port
  const targets = villageNodes.map((n) => n).concat([addNode(port.x, port.z)]);
  for (const t of targets) {
    const r = nearestRing(t.x, t.z);
    const mid = path(r, t, true);
    if (mid) addEdge(r, t, 'highway', mid);
    else addEdge(r, t, 'highway', subdiv(r, t, 60)); // straight fallback, still grade-limited
  }
  // industry sits on the port highway, between the ring and the coast
  const ind = splitNearest((RING_R + port.x) / 2, port.z * 0.6, (e) => e.kind === 'highway' && e.b === targets[targets.length - 1].id);
  if (ind) settlements.push({ name: name('Works'), kind: 'industry', x: ind.node.x, z: ind.node.z, radius: 400 });

  // rural roads between neighbouring villages
  for (let i = 0; i < villageNodes.length; i++) {
    const a = villageNodes[i];
    const b = villageNodes.filter((n) => n !== a).sort((p, q) => hypot2(p.x - a.x, p.z - a.z) - hypot2(q.x - a.x, q.z - a.z))[0];
    if (!b || a.id > b.id && villageNodes.length > 2) continue;
    const mid = path(a, b, true);
    if (mid) addEdge(a, b, 'rural', mid);
  }

  // farmsteads with dirt tracks to the nearest road
  const farms = [];
  for (let t = 0; t < 500 && farms.length < 28; t++) {
    const x = (rng() * 2 - 1) * 3300, z = (rng() * 2 - 1) * 3300;
    if (hypot2(x, z) < 1900 || !onLand(x, z, 4) || terrain.sample(x, z) > 80) continue;
    if (villages.some((v) => hypot2(v.x - x, v.z - z) < 550)) continue;
    if (farms.some((f) => hypot2(f.x - x, f.z - z) < 450)) continue;
    const hit = nearestOnEdges(x, z, (e) => e.kind === 'highway' || e.kind === 'rural');
    if (!hit || hit.dist > 1400 || hit.dist < 80) continue;
    const p = hit.edge.pts[hit.i];
    if (!lineOnLand(p, { x, z })) continue;
    const j = splitAt(hit.edge, hit.i);
    const f = addNode(x, z);
    addEdge(j, f, 'dirt', subdiv(j, f, 40));
    farms.push(f);
  }

  // PROP-71: Planar crossing subdivision — split edges that cross without a shared node
  // into a real shared junction node so intersections never Z-fight coplanarly.
  (function subdivideCrossings() {
    const segIntersect = (ax, az, bx, bz, cx, cz, dx, dz) => {
      const rX = bx - ax, rZ = bz - az;
      const sX = dx - cx, sZ = dz - cz;
      const denom = rX * sZ - rZ * sX;
      if (Math.abs(denom) < 1e-5) return null;
      const qpx = cx - ax, qpz = cz - az;
      const t = (qpx * sZ - qpz * sX) / denom;
      const u = (qpx * rZ - qpz * rX) / denom;
      if (t <= 0.03 || t >= 0.97 || u <= 0.03 || u >= 0.97) return null;
      return { x: ax + rX * t, z: az + rZ * t, t, u };
    };
    const SCELL = 64;
    for (let pass = 0; pass < 2; pass++) {
      const gridMap = new Map();
      const segs = [];
      for (let ei = 0; ei < edges.length; ei++) {
        const e = edges[ei];
        for (let i = 1; i < e.pts.length; i++) {
          const p0 = e.pts[i - 1], p1 = e.pts[i];
          const seg = { ei, e, i, ax: p0.x, az: p0.z, bx: p1.x, bz: p1.z };
          segs.push(seg);
          const x0 = Math.floor(Math.min(p0.x, p1.x) / SCELL), x1 = Math.floor(Math.max(p0.x, p1.x) / SCELL);
          const z0 = Math.floor(Math.min(p0.z, p1.z) / SCELL), z1 = Math.floor(Math.max(p0.z, p1.z) / SCELL);
          for (let gx = x0; gx <= x1; gx++) for (let gz = z0; gz <= z1; gz++) {
            const k = gx + ',' + gz;
            let list = gridMap.get(k);
            if (!list) { list = []; gridMap.set(k, list); }
            list.push(seg);
          }
        }
      }
      const splits = new Map(); // edge -> [{ i, t, x, z, node }]
      const seenPairs = new Set();
      for (const list of gridMap.values()) {
        if (list.length < 2) continue;
        for (let a = 0; a < list.length; a++) {
          const sa = list[a];
          for (let b = a + 1; b < list.length; b++) {
            const sb = list[b];
            if (sa.e === sb.e) continue;
            if (sa.e.a === sb.e.a || sa.e.a === sb.e.b || sa.e.b === sb.e.a || sa.e.b === sb.e.b) continue;
            const pk = sa.ei < sb.ei ? (sa.ei + ':' + sa.i + '|' + sb.ei + ':' + sb.i) : (sb.ei + ':' + sb.i + '|' + sa.ei + ':' + sa.i);
            if (seenPairs.has(pk)) continue;
            seenPairs.add(pk);
            const hit = segIntersect(sa.ax, sa.az, sa.bx, sa.bz, sb.ax, sb.az, sb.bx, sb.bz);
            if (!hit) continue;
            const nd = addNode(hit.x, hit.z);
            if (!splits.has(sa.e)) splits.set(sa.e, []);
            if (!splits.has(sb.e)) splits.set(sb.e, []);
            splits.get(sa.e).push({ i: sa.i, t: hit.t, x: nd.x, z: nd.z, node: nd });
            splits.get(sb.e).push({ i: sb.i, t: hit.u, x: nd.x, z: nd.z, node: nd });
          }
        }
      }
      if (!splits.size) break;
      for (const [e, list] of splits) {
        // Sort splits along the edge from start to end
        list.sort((p, q) => (p.i - q.i) || (p.t - q.t));
        // Deduplicate splits very close together
        const uniq = [];
        for (const sp of list) {
          const prev = uniq[uniq.length - 1];
          if (prev && hypot2(prev.x - sp.x, prev.z - sp.z) < 2.0) continue;
          uniq.push(sp);
        }
        if (!uniq.length) continue;
        // Rebuild sub-edges from original polyline
        const origPts = e.pts;
        const origB = e.b;
        const chunks = [];
        let curPts = [origPts[0]];
        let curStartNode = e.a;
        let spIdx = 0;
        for (let i = 1; i < origPts.length; i++) {
          while (spIdx < uniq.length && uniq[spIdx].i === i) {
            const sp = uniq[spIdx++];
            curPts.push({ x: sp.x, y: 0, z: sp.z });
            if (curStartNode !== sp.node.id) {
              chunks.push({ a: curStartNode, b: sp.node.id, pts: curPts });
            }
            curStartNode = sp.node.id;
            curPts = [{ x: sp.x, y: 0, z: sp.z }];
          }
          curPts.push(origPts[i]);
        }
        if (curStartNode !== origB && curPts.length >= 2) {
          chunks.push({ a: curStartNode, b: origB, pts: curPts });
        }
        if (!chunks.length) continue;
        e.a = chunks[0].a;
        e.b = chunks[0].b;
        e.pts = chunks[0].pts;
        for (let c = 1; c < chunks.length; c++) {
          edges.push({ id: edges.length, a: chunks[c].a, b: chunks[c].b, kind: e.kind, width: e.width, pts: chunks[c].pts });
        }
      }
    }
  })();

  // One road surface for the whole network: every point takes its height from the same
  // smoothed terrain, so edges meeting at a node, and roads crossing without one, agree.
  // Grade limiting then works on the interior only, with both ends pinned.
  const roadY = (x, z) => {
    let sum = 0;
    for (const dx of [-18, 0, 18]) for (const dz of [-18, 0, 18]) sum += Math.max(1.2, terrain.sample(x + dx, z + dz));
    return sum / 9;
  };
  for (const e of edges) {
    const P = e.pts, y = P.map((p) => roadY(p.x, p.z)), g = MAX_GRADE[e.kind];
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 1; i < y.length - 1; i++) {
        const d = hypot2(P[i].x - P[i - 1].x, P[i].z - P[i - 1].z);
        y[i] = Math.min(y[i - 1] + g * d, Math.max(y[i - 1] - g * d, y[i]));
      }
      for (let i = y.length - 2; i >= 1; i--) {
        const d = hypot2(P[i + 1].x - P[i].x, P[i + 1].z - P[i].z);
        y[i] = Math.min(y[i + 1] + g * d, Math.max(y[i + 1] - g * d, y[i]));
      }
    }
    e.pts = P.map((p, i) => ({ x: p.x, y: y[i], z: p.z }));
  }

  // drop nodes nobody uses (e.g. village ends that ran into water)
  const used = new Set();
  for (const e of edges) { used.add(e.a); used.add(e.b); }
  const remap = new Map();
  const outNodes = [];
  for (const n of nodes) if (used.has(n.id)) { remap.set(n.id, outNodes.length); outNodes.push({ id: outNodes.length, x: n.x, z: n.z }); }
  const outEdges = edges.map((e, i) => ({ id: i, a: remap.get(e.a), b: remap.get(e.b), kind: e.kind, width: e.width, pts: e.pts }));

  return { nodes: outNodes, edges: outEdges, settlements, farms: farms.map((f) => ({ x: f.x, z: f.z })) };
}

/** A27 / P49: Canonical junction boundary trim radius so straight road ribbons stop cleanly at junctions. */
export function junctionTrimRadius(nodeWidth, edgeWidth) {
  const w = Math.max(nodeWidth || 0, edgeWidth || 0, 6);
  return Math.max(0, w * 0.68 + 1.4 - 0.15);
}

const _DIRT_CELL = 32;
const _DIRT_BLEND = 10;
const _dirtKey = (i, j) => (i + 1000) * 4096 + (j + 1000);
const _dirtSmooth = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

/**
 * A28 / P50: Dirt road blend weight at (x, z) in [0..1] so terrain along dirt road
 * centerlines is depressed/leveled and hill crests never poke through dirt road ribbons.
 */
export function dirtRoadWeightAt(roads, x, z) {
  if (!roads || !roads.edges) return 0;
  let cells = roads._dirtCells;
  if (!cells) {
    cells = new Map();
    for (let ei = 0; ei < roads.edges.length; ei++) {
      const e = roads.edges[ei];
      if (e.kind !== 'dirt') continue;
      const hw = (e.width || 6.5) * 0.5;
      const r = hw + _DIRT_BLEND;
      for (let i = 1; i < e.pts.length; i++) {
        const a = e.pts[i - 1], b = e.pts[i];
        const dx = b.x - a.x, dz = b.z - a.z, L2 = dx * dx + dz * dz;
        if (L2 < 1e-6) continue;
        const seg = { ax: a.x, az: a.z, dx, dz, L2, hw };
        const i0 = Math.floor((Math.min(a.x, b.x) - r) / _DIRT_CELL);
        const i1 = Math.floor((Math.max(a.x, b.x) + r) / _DIRT_CELL);
        const j0 = Math.floor((Math.min(a.z, b.z) - r) / _DIRT_CELL);
        const j1 = Math.floor((Math.max(a.z, b.z) + r) / _DIRT_CELL);
        for (let ci = i0; ci <= i1; ci++) {
          for (let cj = j0; cj <= j1; cj++) {
            const k = _dirtKey(ci, cj);
            let list = cells.get(k);
            if (!list) { list = []; cells.set(k, list); }
            list.push(seg);
          }
        }
      }
    }
    roads._dirtCells = cells;
  }
  const list = cells.get(_dirtKey(Math.floor(x / _DIRT_CELL), Math.floor(z / _DIRT_CELL)));
  if (!list) return 0;
  let bestW = 0;
  for (let i = 0; i < list.length; i++) {
    const s = list[i];
    let t = ((x - s.ax) * s.dx + (z - s.az) * s.dz) / s.L2;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const px = s.ax + s.dx * t - x, pz = s.az + s.dz * t - z;
    const d = Math.sqrt(px * px + pz * pz);
    if (d > s.hw + _DIRT_BLEND) continue;
    const w = d <= s.hw ? 1.0 : 1.0 - _dirtSmooth((d - s.hw) / _DIRT_BLEND);
    if (w > bestW) bestW = w;
  }
  return bestW;
}
