import { makeRng } from './rng.js';
import { streetscape, edgePoint, PROP_SIZE } from './streetscape.js';

// The people of the open city, as plain data (no THREE): who lives behind each home door, what
// each of them does on a given day, and how they walk there along the sidewalks. Everything is
// derived from the region's seed, so a resident's day is the same every time it is asked for,
// and only the few hundred near the player are ever worked out.
//
// Time is game minutes since midnight of day 0. The clock runs CLOCK_RATE times faster than real
// time; walking happens in real seconds, so a schedule leaves room for each walk.

export const CLOCK_RATE = 15; // game seconds per real second: a day lasts 96 real minutes
export const DAY = 24 * 60;

const EAT = { diner: 1, cafe: 1 }; // a bar is for the evening: it doesn't open until four
const ERRAND = { grocery: 1, pharmacy: 1, laundry: 1, hardware: 1, barber: 1, video: 1, books: 1 };
const NIGHT_OUT = { bar: 1, diner: 1 };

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
      nodes.push({ x: c.x, z: c.z, edge: c.edge, end: c.end, side: c.side, a: c.a, node: nodeId });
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
      const d = Math.hypot(q.x - p.x, q.z - p.z);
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
      if (nodes[ib].a > nodes[ia].a + 0.3) link(ia, ib, nodes[ib].a - nodes[ia].a, 'run');
    }
  }
  const g = { nodes, adj, runs, info: L.info };
  graphs.set(region, g);
  return g;
}

/** Binary-heap Dijkstra from a set of start costs to any of a set of goal costs. */
function shortest(g, starts, goals) {
  const N = g.nodes.length;
  const dist = new Float64Array(N).fill(Infinity), prev = new Int32Array(N).fill(-1);
  const heap = [];
  const push = (i, d) => { heap.push([d, i]); let k = heap.length - 1; while (k > 0) { const p = (k - 1) >> 1; if (heap[p][0] <= heap[k][0]) break; [heap[p], heap[k]] = [heap[k], heap[p]]; k = p; } };
  const pop = () => {
    const top = heap[0], last = heap.pop();
    if (heap.length) {
      heap[0] = last;
      let k = 0;
      for (;;) {
        const l = 2 * k + 1, r = l + 1;
        let m = k;
        if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
        if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
        if (m === k) break;
        [heap[m], heap[k]] = [heap[k], heap[m]]; k = m;
      }
    }
    return top;
  };
  for (const [i, d] of starts) if (d < dist[i]) { dist[i] = d; push(i, d); }
  let best = Infinity, bestNode = -1;
  while (heap.length) {
    const [d, i] = pop();
    if (d > dist[i]) continue;
    if (d >= best) break;
    const gc = goals.get(i);
    if (gc != null && d + gc < best) { best = d + gc; bestNode = i; }
    for (const { to, cost } of g.adj[i]) {
      const nd = d + cost;
      if (nd < dist[to]) { dist[to] = nd; prev[to] = i; push(to, nd); }
    }
  }
  if (bestNode < 0) return null;
  const path = [];
  for (let i = bestNode; i >= 0; i = prev[i]) path.push(i);
  path.reverse();
  return { path, cost: best };
}

/**
 * A walk between two places ({edge, side, a, x, z}) as a polyline in world space, offset into
 * the sidewalk by `off` (-0.5 curb … 0.5 shop fronts). Each point says whether the segment
 * leading to it crosses a road. Returns null when no sidewalk joins them.
 */
export function walkRoute(region, from, to, off = 0) {
  const g = sidewalkGraph(region);
  const rf = g.runs.get(from.edge + ':' + from.side), rt = g.runs.get(to.edge + ':' + to.side);
  if (!rf || !rt) return null;
  const nf = g.nodes, lat = (I, s) => s * (I.hw + I.sw * (0.5 + off));
  const pts = [];
  const add = (x, z, cross) => {
    const last = pts[pts.length - 1];
    if (last && Math.hypot(last.x - x, last.z - z) < 0.4) { if (cross) last.cross = true; return; }
    pts.push({ x, z, cross: !!cross });
  };
  /** sample a run of edge I, side s, from along a0 to a1 */
  const run = (I, s, a0, a1, crossFirst) => {
    const n = Math.max(1, Math.ceil(Math.abs(a1 - a0) / 5));
    for (let k = 0; k <= n; k++) { const p = edgePoint(I, a0 + (a1 - a0) * (k / n), lat(I, s)); add(p.x, p.z, k === 0 && crossFirst); }
  };
  add(from.x, from.z, false);
  const If = g.info.get(from.edge);
  if (from.edge === to.edge && from.side === to.side && Math.abs(from.a - to.a) < 400) {
    run(If, from.side, from.a, to.a, false);
  } else {
    const starts = [[rf[0], Math.abs(from.a - nf[rf[0]].a)], [rf[1], Math.abs(nf[rf[1]].a - from.a)]];
    const goals = new Map([[rt[0], Math.abs(to.a - nf[rt[0]].a)], [rt[1], Math.abs(nf[rt[1]].a - to.a)]]);
    const sp = shortest(g, starts, goals);
    if (!sp) return null;
    const P = sp.path;
    run(If, from.side, from.a, nf[P[0]].a, false);
    let crossNext = false;
    for (let k = 1; k < P.length; k++) {
      const A = nf[P[k - 1]], B = nf[P[k]];
      const lk = g.adj[P[k - 1]].find((l) => l.to === P[k]);
      if (lk.kind === 'run') { run(g.info.get(A.edge), A.side, A.a, B.a, crossNext); crossNext = false; }
      else if (lk.kind === 'cross') crossNext = true;
    }
    const last = nf[P[P.length - 1]];
    run(g.info.get(to.edge), to.side, last.a, to.a, crossNext);
  }
  add(to.x, to.z, false);
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z));
  return { pts, cum, len: cum[cum.length - 1] };
}

/** Point at distance s along a route, with the index of the segment it is on. */
export function routeAt(route, s) {
  const { pts, cum } = route;
  let i = 1;
  while (i < pts.length - 1 && cum[i] < s) i++;
  const L = cum[i] - cum[i - 1] || 1, t = Math.max(0, Math.min(1, (s - cum[i - 1]) / L));
  return { x: pts[i - 1].x + (pts[i].x - pts[i - 1].x) * t, z: pts[i - 1].z + (pts[i].z - pts[i - 1].z) * t, i };
}

// ---- places ---------------------------------------------------------------------------------

const cities = new WeakMap();

/** Places to go, bucketed by street chunk, built on first use. */
function city(region) {
  if (cities.has(region)) return cities.get(region);
  const S = streetscape(region), L = S.layout, size = region.lots.size;
  const byChunk = new Map();
  const doorPlace = (d) => ({ kind: 'door', x: d.x, z: d.z, edge: d.edge, side: d.side, a: d.a, door: d });
  function chunk(cx, cz) {
    const k = cx + ',' + cz;
    if (byChunk.has(k)) return byChunk.get(k);
    const c = { homes: [], work: [], eat: [], errand: [], night: [], bench: [], busStop: [], cafeTable: [], square: [] };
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
      }
    }
    for (const s of ch.spots) {
      if (s.kind === 'cafeTable') {
        const d = S.doors[s.door];
        if (!d || d.a == null || !L.info.has(d.edge)) continue;
        // the chair faces the table, which sits 0.75 m back toward the door's own axis
        c.cafeTable.push({ kind: 'spot', spot: 'cafeTable', x: s.x, z: s.z, edge: d.edge, side: d.side, a: d.a, face: s.yaw });
      } else if (L.info.has(s.edge)) c[s.kind].push({ kind: 'spot', spot: s.kind, x: s.x, z: s.z, edge: s.edge, side: s.side, a: s.a, face: s.yaw });
    }
    byChunk.set(k, c);
    return c;
  }
  const out = { chunk, size, S, near: new Map() };
  cities.set(region, out);
  return out;
}

/** Choose a place of a kind near (x, z), within maxD metres (widening once if none). */
function pick(C, kind, x, z, maxD, rng, notThis) {
  for (const R of [maxD, maxD * 1.8]) {
    // places of this kind near the chunk (x, z) is in, cached: most picks start from a few chunks
    const cx = Math.floor(x / C.size), cz = Math.floor(z / C.size), key = kind + ':' + R + ':' + cx + ',' + cz;
    let pool = C.near.get(key);
    if (!pool) {
      pool = [];
      const n = Math.ceil(R / C.size) + 1, mx = (cx + 0.5) * C.size, mz = (cz + 0.5) * C.size, reach = R + C.size * 0.75;
      for (let i = -n; i <= n; i++) for (let j = -n; j <= n; j++) {
        for (const p of C.chunk(cx + i, cz + j)[kind]) if (Math.abs(p.x - mx) < reach && Math.abs(p.z - mz) < reach) pool.push(p);
      }
      C.near.set(key, pool);
    }
    const list = [];
    for (const p of pool) if (p !== notThis && Math.abs(p.x - x) < R && Math.abs(p.z - z) < R && Math.hypot(p.x - x, p.z - z) < R) list.push(p);
    if (list.length) return list[Math.floor(rng() * list.length)];
  }
  return null;
}

// ---- residents ------------------------------------------------------------------------------

const ROLES = ['worker', 'worker', 'worker', 'worker', 'worker', 'retiree', 'retiree', 'idle', 'idle', 'student'];

/** People living behind a home door: a house has a family, an apartment lobby a whole building. */
export function residentsOf(door, seed) {
  const rng = makeRng((seed ^ Math.imul(door.id + 1, 0x2c1b3c6d) ^ 0x9e0f) >>> 0);
  const flats = door.building.kind !== 'house';
  // flats: about one person per 20 m² of floor, a family per house
  const b = door.building, floors = Math.max(1, Math.floor((b.h || 6) / 3.2) - (b.kind === 'house' ? 0 : 1));
  const n = flats ? Math.max(5, Math.min(64, Math.round((b.hx * b.hz * 4 * floors) / 20 * (0.6 + rng() * 0.5)))) : 1 + Math.floor(rng() * 2.6);
  const out = [];
  for (let k = 0; k < n; k++) {
    const id = door.id * 64 + k; // up to 64 to a block, so the ids of two doors never meet
    out.push({ id, home: { kind: 'door', x: door.x, z: door.z, edge: door.edge, side: door.side, a: door.a, door }, role: ROLES[Math.floor(rng() * ROLES.length)], speed: 1.15 + rng() * 0.4, off: (rng() - 0.5) * 0.36, look: id });
  }
  return out;
}

/** Real seconds to walk from p to q, guessed from the straight line (streets add about a third). */
const walkSecs = (p, q, speed) => (Math.hypot(q.x - p.x, q.z - p.z) * 1.35 + 6) / speed;
const toGame = (sec) => (sec * CLOCK_RATE) / 60;

/**
 * One resident's day as a list of stays: [{place, until, stay}] where stay is 'inside' (behind a
 * door), 'sit' or 'stand', and why: home, work, eat, errand, night, friend, rest or bus. The first stay is home until they head out, the last is home for the
 * night; between stays they walk, and `until` leaves time for the walk to the place.
 */
export function daySchedule(region, res, day) {
  const C = city(region), rng = makeRng((region.seed ^ Math.imul(res.id + 7, 0x51ed27) ^ Math.imul(day + 3, 0x6c8e9cf5)) >>> 0);
  const H = res.home, acts = [];
  let t = 0, here = H, late = false;
  const R = 300;
  const weekend = ((day % 7) + 7) % 7 >= 5;
  const stayOf = (p) => (p.kind === 'door' ? 'inside' : p.spot === 'busStop' ? 'stand' : 'sit');
  /** walk to p and stay there `dwell` minutes, or until `until` if that is later */
  const go = (p, dwell, until, why) => {
    if (!p || (p !== H && t > 21.5 * 60 && !late)) return; // late: straight home instead
    t += toGame(walkSecs(here, p, res.speed));
    t = Math.max(t + dwell, until || 0);
    acts.push({ place: p, until: t, stay: stayOf(p), why: why || (p === H ? 'home' : 'rest') });
    here = p;
  };
  const near = (kind, r = R) => pick(C, kind, here.x, here.z, r, rng, here);
  /** stay in at home until `until` (they are home now) */
  const homeUntil = (until) => { const last = acts[acts.length - 1]; if (last.place === H && until > last.until) last.until = t = until; };
  const outing = () => {
    const r = rng();
    if (r < 0.3) go(near('errand'), 10 + rng() * 20, 0, 'errand');
    else if (r < 0.45) go(near('bench', 200), 15 + rng() * 40);
    else if (r < 0.58) go(near('square', 320) || near('bench', 200), 20 + rng() * 40); // the village green: stand and talk
    else if (r < 0.7) go(near('cafeTable'), 20 + rng() * 30, 0, 'eat');
    else if (r < 0.8) go(near('eat'), 25 + rng() * 30, 0, 'eat');
    else if (r < 0.92) go(near('homes', 260), 40 + rng() * 80, 0, 'friend'); // a friend's
    else go(near('busStop', 260), 6 + rng() * 10, 0, 'bus');
  };
  const wake = { worker: 6.6, retiree: 8.4, idle: 8.6, student: 7.2 }[res.role] * 60 + rng() * 100;
  // one worker in thirteen works nights: sleeps through the morning, out in the afternoon, at work
  // from late evening until six the next morning
  const nights = res.role === 'worker' && res.id % 13 === 5;
  acts.push({ place: H, until: (t = nights ? 13 * 60 + rng() * 60 : wake), stay: 'inside', why: 'home' });
  if (nights) {
    outing();
    go(H, 0, 18 * 60 + rng() * 60);
    const job = pick(C, rng() < 0.5 ? 'night' : 'work', H.x, H.z, R, rng) || pick(C, 'work', H.x, H.z, R, rng);
    if (job) { late = true; go(job, 0, DAY + 6 * 60 + rng() * 20, 'work'); }
    go(H, 0);
    acts[acts.length - 1].until = acts[acts.length - 2].until + 150;
    return acts;
  }
  if (res.role === 'worker' || res.role === 'student') {
    const work = res.role === 'student' ? pick(C, 'work', H.x, H.z, R, rng) : pick(C, 'work', H.x, H.z, R, rng);
    if (rng() < 0.3) go(near(rng() < 0.5 ? 'cafeTable' : 'eat'), 8 + rng() * 12, 0, 'eat');
    if (work) {
      go(work, 0, 12 * 60 + rng() * 50, 'work');
      const lunch = rng();
      if (lunch < 0.4) go(near('eat'), 30 + rng() * 15, 0, 'eat');
      else if (lunch < 0.6) go(near('cafeTable'), 25 + rng() * 15, 0, 'eat');
      else if (lunch < 0.8) go(near('bench', 200), 20 + rng() * 15);
      go(work, 0, (res.role === 'student' ? 15.5 : 16.8) * 60 + rng() * 100, 'work');
    }
    const after = rng();
    if (after < 0.45) go(near('errand'), 10 + rng() * 20, 0, 'errand');
    else if (after < 0.7) go(near('bench', 200), 15 + rng() * 30);
    else if (after < 0.85) go(near('busStop', 260), 6 + rng() * 8, 0, 'bus');
  } else {
    const n = res.role === 'retiree' ? 2 + Math.floor(rng() * 2) : 3 + Math.floor(rng() * 3);
    for (let k = 0; k < n; k++) {
      outing();
      if (res.role === 'retiree' && k === 0 && t < 12 * 60) { go(H, 40, 12.2 * 60 + rng() * 60); } // home for lunch
    }
  }
  go(H, 0, Math.max(t, (res.role === 'retiree' ? 16.5 : 17.5) * 60 + rng() * 120));
  const goesOut = { retiree: 0.15, worker: 0.32, idle: 0.42, student: 0.5 }[res.role] + (weekend ? 0.15 : 0);
  if (rng() < goesOut && t < 21 * 60) {
    // an evening out: a bar or a late diner, and the young and the free stay on past midnight
    const stayLate = res.role !== 'retiree' && rng() < (res.role === 'student' || res.role === 'idle' ? 0.5 : 0.25) + (weekend ? 0.2 : 0);
    late = stayLate;
    if (stayLate) homeUntil((19.4 + rng() * 1.6) * 60); // dinner at home first
    go(near('night'), 60 + rng() * 80, stayLate ? (22.5 + rng() * 2.5) * 60 : 19.2 * 60 + rng() * 90, 'night');
    if (stayLate && rng() < 0.45) go(near(rng() < 0.6 ? 'night' : 'eat'), 30 + rng() * 50, 0, 'night'); // on to a second place
    else if (rng() < 0.4) go(near('bench', 200), 10 + rng() * 15);
    go(H, 0);
  } else if (rng() < 0.22 && t < 22 * 60) {
    // a last walk round the block before bed
    late = true;
    homeUntil(21.3 * 60 + rng() * 80);
    go(near(rng() < 0.5 ? 'bench' : 'square', 200) || near('bench', 260), 8 + rng() * 14);
    go(H, 0);
  }
  // home for the night; a late night stays on this day's schedule until they are in
  const left = acts.length > 1 ? acts[acts.length - 2].until : 0;
  acts[acts.length - 1].until = left > DAY - 90 ? left + 150 : Math.max(DAY + 1, left + 1);
  return acts;
}

/**
 * Where a resident is at game minute m (of the day the schedule is for): heading to or staying
 * at stay k. `walked` is the real seconds since they set off for it (0 while at the first stay).
 */
export function stateAt(acts, m) {
  if (m < acts[0].until) return { k: 0, walked: 0 };
  for (let k = 1; k < acts.length; k++) {
    if (m < acts[k].until) return { k, walked: ((m - acts[k - 1].until) * 60) / CLOCK_RATE };
  }
  return { k: acts.length - 1, walked: Infinity };
}

/** Street furniture that people step around: circles {x, z, r}, per 8 m cell. */
export function obstacleGrid(region) {
  const S = streetscape(region), cells = new Map(), done = new Set();
  const add = (x, z, r) => { const k = Math.floor(x / 8) + ',' + Math.floor(z / 8); if (!cells.has(k)) cells.set(k, []); cells.get(k).push({ x, z, r }); };
  function load(cx, cz) {
    const k = cx + ',' + cz;
    if (done.has(k)) return;
    done.add(k);
    const ch = S.chunk(cx, cz);
    for (const p of ch.props) {
      if (p.kind === 'manhole' || p.kind === 'ac' || p.kind === 'paving') continue;
      const sz = PROP_SIZE[p.kind] || { r: 0.4 };
      if (sz.flat) continue;
      if (sz.r != null) add(p.x, p.z, sz.r);
      else {
        // a long thing (bench, shelter, rack): a few circles along it
        const ax = Math.cos(p.yaw || 0), az = Math.sin(p.yaw || 0), r = Math.min(sz.hx, sz.hz);
        const n = Math.max(1, Math.round(Math.max(sz.hx, sz.hz) / r));
        const long = sz.hx >= sz.hz ? [ax, az] : [-az, ax];
        for (let q = 0; q < n; q++) { const u = (q / Math.max(1, n - 1) - 0.5) * 2 * (Math.max(sz.hx, sz.hz) - r); add(p.x + long[0] * u, p.z + long[1] * u, r); }
      }
    }
    for (const c of ch.parked) add(c.x, c.z, 1.1);
    const lots = region.lots.get(cx, cz);
    if (lots) for (const p of lots.props) if (p.kind === 'streetlight' || p.kind === 'trafficlight') add(p.x, p.z, 0.2);
  }
  return {
    near(x, z) {
      const cx = Math.floor(x / region.lots.size), cz = Math.floor(z / region.lots.size);
      load(cx, cz);
      return cells.get(Math.floor(x / 8) + ',' + Math.floor(z / 8));
    },
  };
}

/** Everyone whose home is within r metres of (x, z), in a stable order. */
export function residentsNear(region, x, z, r, cache) {
  const C = city(region), size = C.size, n = Math.ceil(r / size), out = [];
  const cx = Math.floor(x / size), cz = Math.floor(z / size);
  for (let i = -n; i <= n; i++) for (let j = -n; j <= n; j++) {
    const k = (cx + i) + ',' + (cz + j);
    let list = cache.get(k);
    if (!list) {
      list = [];
      for (const h of C.chunk(cx + i, cz + j).homes) list.push(...residentsOf(h.door, region.seed));
      cache.set(k, list);
    }
    for (const res of list) if (Math.abs(res.home.x - x) < r && Math.abs(res.home.z - z) < r) out.push(res);
  }
  return out;
}
