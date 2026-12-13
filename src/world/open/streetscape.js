import { makeRng, hash2i } from './rng.js';
import { roadIndex, clearOfRoads } from './lots.js';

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
  return metro && Math.hypot(mx - metro.x, mz - metro.z) < 1050 ? 3.0 : 2.0;
}

const cross = (ux, uz, vx, vz) => ux * vz - uz * vx;
const hash01 = (a, b, s) => hash2i(Math.round(a * 10), Math.round(b * 10), s) / 4294967296;

// ---- signalized junctions & deterministic traffic light cycle ----------------------------------

const SIGNAL_CYCLE = 14; // 6s NS green, 1s NS yellow, 6s EW green, 1s EW yellow

/** True if node `nodeId` is a signalized urban avenue junction (degree >= 4, meets an avenue). */
export function isSignalizedNode(nodeId, roads) {
  const n = roads && roads.nodes ? roads.nodes[nodeId] : null;
  if (!n) return false;
  const metro = (roads.settlements || []).find((s) => s.kind === 'metro');
  if (metro && Math.hypot(n.x - metro.x, n.z - metro.z) >= 1350) return false;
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
  const offset = ((nodeId * 3.7) % SIGNAL_CYCLE + SIGNAL_CYCLE) % SIGNAL_CYCLE;
  const t = (((timeSec + offset) % SIGNAL_CYCLE) + SIGNAL_CYCLE) % SIGNAL_CYCLE;
  if (ns) return t < 6 ? 'green' : t < 7 ? 'yellow' : 'red';
  return t >= 7 && t < 13 ? 'green' : t >= 13 ? 'yellow' : 'red';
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
    for (let i = 1; i < e.pts.length; i++) cum.push(cum[i - 1] + Math.hypot(e.pts[i].x - e.pts[i - 1].x, e.pts[i].z - e.pts[i - 1].z));
    info.set(e.id, { e, hw: e.width / 2, sw: sidewalkWidth(e, roads.settlements), cum, len: cum[cum.length - 1], trim: { a: { 1: 0, '-1': 0 }, b: { 1: 0, '-1': 0 } }, corner: { a: { 1: 0, '-1': 0 }, b: { 1: 0, '-1': 0 } }, cross: { a: false, b: false } });
  }
  /** unit direction out of node `id` into edge e */
  function outDir(e, id) {
    const p = e.pts, [s, t] = e.a === id ? [p[0], p[1]] : [p[p.length - 1], p[p.length - 2]];
    const l = Math.hypot(t.x - s.x, t.z - s.z) || 1;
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
  const out = { info, corners, atNode, outDir };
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

/**
 * The spot on the curb in front of a door, where someone waits for a car, with the street's
 * direction there; null for a door with no street of its own or set far back from it.
 * @param {any} L sidewalk layout @param {{x:number,z:number,edge:any,a?:number}} d
 */
export function curbPoint(L, d) {
  const I = L && L.info.get(d.edge);
  if (!I || d.a == null) return null;
  const off = I.hw + 0.55;
  const p = edgePoint(I, d.a, off), q = edgePoint(I, d.a, -off);
  const c = Math.hypot(p.x - d.x, p.z - d.z) <= Math.hypot(q.x - d.x, q.z - d.z) ? p : q;
  return Math.hypot(c.x - d.x, c.z - d.z) > 14 ? null : c;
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
  return function curbAt(x, z, roadHit) {
    if (roadHit) return 0;
    const list = cells.get(key(Math.floor(x / CELL), Math.floor(z / CELL)));
    if (!list) return 0;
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
      return CURB;
    }
    return 0;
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
  if (b.e == null || !b.f) return null;
  const k = hash2i(Math.round(b.x * 4), Math.round(b.z * 4), seed ^ 0x5ee7) / 4294967296;
  const k2 = hash2i(Math.round(b.z * 4), Math.round(b.x * 4), seed ^ 0x1d00) / 4294967296;
  let use = null;
  if (b.kind === 'house') use = 'home';
  else if (b.kind === 'shop') use = k < 0.86 ? 'shop' : 'home';
  else if (b.kind === 'midrise') use = k < 0.55 ? 'shop' : 'home';
  else if (b.kind === 'tower') use = k < 0.3 ? 'shop' : k < 0.7 ? 'offices' : 'home';
  if (!use) return null;
  let shop = null;
  if (use === 'shop') {
    const type = SHOP_LIST[Math.floor(k2 * SHOP_LIST.length)];
    const T = SHOP_TYPES[type];
    const nm = NAMES[Math.floor(hash01(b.x, b.z, seed ^ 0x9a3) * NAMES.length)];
    const word = T.words[Math.floor(hash01(b.z, b.x, seed ^ 0x9a4) * T.words.length)];
    shop = { type, name: (nm.length < 6 && hash01(b.x, b.z, 77) < 0.5 ? nm + "'S " : nm + ' ') + word };
  }
  // door along the street front: shops off-centre, homes centred, towers in the middle
  const c = Math.cos(b.yaw), s = Math.sin(b.yaw);
  const span = Math.max(0, b.hx - 1.6);
  const u = use === 'shop' ? (hash01(b.x, b.z, seed ^ 0x77) - 0.5) * 1.4 * span : 0;
  const v = b.f * b.hz;
  const nx = -s * b.f, nz = c * b.f; // outward normal of the front face
  const door = { x: b.x + c * u - s * v, z: b.z + s * u + c * v, nx, nz, u, w: use === 'shop' || b.kind === 'tower' ? 1.8 : 1.0 };
  return { use, shop, door, label: shop ? shop.name : use === 'offices' ? 'OFFICES' : use === 'home' ? (b.kind === 'house' ? 'HOUSE' : 'APARTMENTS') : '' };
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
  // village green
  fountain: { r: 2.25, solid: true, h: 1.6 }, flagpole: { r: 0.4, solid: true, h: 8 },
  // backs of city blocks (flat ones are painted on the ground: nothing to bump into)
  bays: { hx: 6.8, hz: 2.75, flat: true }, lawn: { hx: 3.4, hz: 3.0, flat: true }, court: { hx: 6.5, hz: 5.5, flat: true }, stain: { r: 0.6, flat: true },
  hoop: { r: 0.3, solid: true, h: 3.9 }, dumpster: { hx: 1.0, hz: 0.75, solid: true, h: 1.4 }, pallets: { hx: 0.65, hz: 0.55, solid: true, h: 0.5 },
  drums: { r: 0.65, solid: true, h: 0.9 }, chainlink: { hx: 1.0, hz: 0.06, solid: true, h: 1.9 }, picnic: { hx: 0.95, hz: 0.85, h: 0.8 },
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
      if (list) for (const o of list) if (Math.hypot(o.x - x, o.z - z) < o.r + r) return false;
    }
    return true;
  }
  function take(x, z, r) { const k = okey(x, z); if (!occ.has(k)) occ.set(k, []); occ.get(k).push({ x, z, r }); }

  // every building in a 32 m grid, so garden things never end up inside a neighbour's house
  const bgrid = new Map();
  for (const key of lots.keys()) {
    for (const b of lots.get(...key.split(',').map(Number)).buildings) {
      const r = Math.hypot(b.hx, b.hz);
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
      if (free(p.x, p.z, 1.6)) {
        bucket(p.x, p.z).parked.push({ x: p.x, z: p.z, yaw: Math.atan2(d.nx, d.nz) + (rng() - 0.5) * 0.06, shape: rng() < 0.6 ? 0 : rng() < 0.6 ? 1 : 2, color: Math.floor(rng() * 1e9) });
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
          const px = a.x + dx * t, pz = a.z + dz * t, dd = Math.hypot(px - d.x, pz - d.z);
          if (dd < bd) { bd = dd; best = I.cum[i - 1] + t * Math.sqrt(l2); }
        }
        d.a = best;
        d.lat = bd;
        if (!doorsByEdge.has(b.e)) doorsByEdge.set(b.e, []);
        doorsByEdge.get(b.e).push(d);
      }
      allDoors.push(d);
      bucket(d.x, d.z).doors.push(d);
      // keep the doorway and the path out to the curb open
      for (let q = 0; q <= 3; q++) take(d.x + d.nx * q, d.z + d.nz * q, d.w * 0.5 + 0.7);
    }
  }

  function put(kind, x, z, yaw, extra) {
    const sz = PROP_SIZE[kind] || { r: 0.4 };
    const p = { kind, x, z, yaw, ...extra };
    bucket(x, z).props.push(p);
    take(x, z, sz.r != null ? sz.r : Math.hypot(sz.hx, sz.hz) * 0.8);
    return p;
  }
  const tryPut = (kind, x, z, yaw, r, extra) => (free(x, z, r) ? put(kind, x, z, yaw, extra) : null);

  // signalized intersections: one traffic light per incoming approach on the right-hand sidewalk corner
  const signalNodes = new Set();
  for (const [id, list] of L.atNode) {
    const n = roads.nodes[id];
    if (!n || list.length < 4) continue;
    if (Math.hypot(n.x - metro.x, n.z - metro.z) >= 1350) continue;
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
      tryPut('trafficlight', c.x, c.z, yaw, 0.55, { nodeId: id });
    }
  }

  // every sidewalk run: edge × side, between its junction trims
  for (const I of L.info.values()) {
    const e = I.e;
    const rng = makeRng((seed ^ Math.imul(e.id + 1, 0x9e3779b1)) >>> 0);
    const downtown = I.sw >= 3;
    const r0 = Math.hypot(e.pts[0].x - metro.x, e.pts[0].z - metro.z);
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
          if (rng() < 0.4) { const p = at(1.5, curb - 0.7); tryPut('manhole', p.x, p.z, 0, 0.1); }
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
        // parked cars along avenue curbs (6.65 m from centre on 16 m avenues -> clear of traffic lanes)
        if (avenue) {
          let run = rng() < 0.5;
          for (let a = a0 + 8; a < a1 - 8; a += 6.4) {
            if (rng() < 0.18) run = !run;
            if (!run || Math.abs(a - busA) < 9) continue;
            const p = P(a + (rng() - 0.5) * 0.6, I.hw - 1.35 + rng() * 0.1);
            if (!free(p.x, p.z, 1.8)) continue;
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
        // where a customer walks up to: just outside the chair on the table's local +x side
        if (tb) bucket(p.x, p.z).spots.push({ kind: 'cafeTable', x: p.x + Math.cos(tb.yaw) * 1.15, z: p.z + Math.sin(tb.yaw) * 1.15, yaw: tb.yaw, door: d.id });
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
        bucket(p.x, p.z).props.push({ kind: 'ac', x: p.x, z: p.z, yaw: yRoad, y: storey * 3.2 + 0.9 });
      }
    }
  }

  // village greens: in the corners of each village crossroads, a fountain with benches round
  // it in the widest corner, a flagpole, and trees, benches and planters in the others
  for (const v of roads.settlements) {
    if (v.kind !== 'village') continue;
    const c = roads.nodes.find((n) => n && Math.hypot(n.x - v.x, n.z - v.z) < 1);
    if (!c) continue;
    const rng = makeRng((seed ^ Math.round(v.x * 7 + v.z * 13) ^ 0x6ee7) >>> 0);
    const arms = [];
    for (const e of roads.edges) {
      if (e.a !== c.id && e.b !== c.id) continue;
      const p = e.a === c.id ? e.pts[1] : e.pts[e.pts.length - 2];
      if (p) arms.push(Math.atan2(p.z - c.z, p.x - c.x));
    }
    arms.sort((a, b) => a - b);
    const sectors = arms.map((a, i) => {
      const b = i + 1 < arms.length ? arms[i + 1] : arms[0] + Math.PI * 2;
      return { mid: (a + b) / 2, span: b - a };
    }).sort((p, q) => q.span - p.span);
    const ok = (x, z, r) => free(x, z, r) && !hitsBuilding(x, z, r + 0.3) && clearOfRoads(ridx, { x, z, hx: r, hz: r, yaw: 0 }, 0.8);
    // a green bench is a resting spot too: residents walk the nearest sidewalk of the square's
    // streets, cross the grass and sit down
    const armEdges = roads.edges.filter((e) => (e.a === c.id || e.b === c.id) && L.info.has(e.id));
    const anchor = (x, z) => {
      let best = null, bd = Infinity;
      for (const e of armEdges) {
        const I = L.info.get(e.id);
        // only the stretch near the square: from the centre's end of the edge, 60 m out
        const lo = e.a === c.id ? 0 : I.len - 60, hi = e.a === c.id ? 60 : I.len;
        for (const sd of [1, -1]) for (let a = Math.max(lo, I.trim.a[sd] + 1); a < Math.min(hi, I.len - I.trim.b[sd]); a += 1.5) {
          const q = edgePoint(I, a, sd * (I.hw + I.sw * 0.5)), d = Math.hypot(q.x - x, q.z - z);
          if (d < bd) { bd = d; best = { edge: e.id, side: sd, a }; }
        }
      }
      return bd < 30 ? best : null;
    };
    const benchAt = (x, z, yaw) => {
      put('bench', x, z, yaw, { base: 'ground' });
      const best = anchor(x, z);
      if (best) {
        const sx = x - Math.sin(yaw) * 0.65, sz = z + Math.cos(yaw) * 0.65;
        bucket(sx, sz).spots.push({ kind: 'bench', x: sx, z: sz, yaw, ...best });
      }
    };
    sectors.forEach((sec, i) => {
      const ux = Math.cos(sec.mid), uz = Math.sin(sec.mid);
      const dist = i === 0 ? Math.min(19, 7 / Math.sin(Math.min(sec.span, Math.PI) / 2) + 6) : 15;
      const gx = c.x + ux * dist, gz = c.z + uz * dist;
      if (i === 0 && ok(gx, gz, 3.4)) {
        put('fountain', gx, gz, 0);
        bucket(gx, gz).props.push({ kind: 'paving', x: gx, z: gz, yaw: 0 }); // flat, under the rest
        for (let k = 0; k < 4; k++) {
          const a = sec.mid + Math.PI / 4 + (k * Math.PI) / 2, bx = gx + Math.cos(a) * 4.4, bz = gz + Math.sin(a) * 4.4;
          // a bench's front (+Z) faces the fountain
          if (ok(bx, bz, 0.9)) benchAt(bx, bz, Math.atan2(-(gx - bx), gz - bz));
        }
        // places to stand and talk on the paving, between the benches, facing the fountain
        if (anchor) for (let k = 0; k < 4; k++) {
          const a = sec.mid + (k * Math.PI) / 2, sx = gx + Math.cos(a) * 4.6, sz = gz + Math.sin(a) * 4.6;
          const best = anchor(sx, sz);
          // a standing spot's people line up along `yaw`: across the line to the fountain
          if (best) bucket(sx, sz).spots.push({ kind: 'square', x: sx, z: sz, yaw: a + Math.PI / 2, ...best });
        }
        const fx = gx + ux * 6.5, fz = gz + uz * 6.5;
        if (ok(fx, fz, 0.6)) put('flagpole', fx, fz, rng() * 6);
      } else if (i > 0 && ok(gx, gz, 1.0)) {
        benchAt(gx, gz, Math.atan2(ux, -uz)); // facing the crossroads
        const px = gx + uz * 2.2, pz = gz - ux * 2.2;
        if (ok(px, pz, 0.5)) put('planter', px, pz, 0, { v: 1, base: 'ground' });
      }
      for (const [d2, s2] of [[dist + 6, 1], [dist + 3, -1]]) {
        const a = sec.mid + s2 * Math.min(0.35, sec.span / 5), tx = c.x + Math.cos(a) * d2, tz = c.z + Math.sin(a) * d2;
        if (ok(tx, tz, 1.4)) put('lawnTree', tx, tz, rng() * 6, { s: 0.9 + rng() * 0.3, g: Math.floor(rng() * 3) });
      }
    });
  }

  // the backs of city blocks: where the town is paved, the concrete behind the buildings gets a
  // use, as it would in a real town. Each 36 m patch of it becomes a small car park, a service
  // yard against a shop's back wall, a scrap of grass with a table, a half court, or stays bare
  // with only oil stains on it.
  const H = region.ground && region.ground.sampleHeight;
  const doorNear = (x, z, r) => allDoors.some((d) => Math.abs(d.x - x) < r && Math.abs(d.z - z) < r && Math.hypot(d.x - x, d.z - z) < r);
  const W = (x, z, yaw, lx, lz) => ({ x: x + lx * Math.cos(yaw) - lz * Math.sin(yaw), z: z + lx * Math.sin(yaw) + lz * Math.cos(yaw) });
  // a footprint (half sizes hx, hz) that is level, off the roads and sidewalks, clear of every
  // building and of what is already placed
  const fits = (x, z, yaw, hx, hz, flat) => {
    const hs = [];
    for (const [i, j] of [[0, 0], [-1, -1], [1, -1], [-1, 1], [1, 1], [0, -1], [0, 1], [-1, 0], [1, 0]]) {
      const q = W(x, z, yaw, i * hx, j * hz);
      if (hitsBuilding(q.x, q.z, 0.8) || !free(q.x, q.z, 0.6)) return false;
      if (H) hs.push(H(q.x, q.z));
    }
    if (flat && H && Math.max(...hs) - Math.min(...hs) > 0.06) return false;
    return clearOfRoads(ridx, { x, z, hx, hz, yaw }, 6.5);
  };
  const deco = (kind, x, z, yaw, extra) => bucket(x, z).props.push({ kind, x, z, yaw, ...extra }); // flat: takes no room
  const nearestBuilding = (x, z, r) => {
    let best = null, bd = r;
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
      const list = bgrid.get((Math.floor(x / 32) + i) + ',' + (Math.floor(z / 32) + j));
      if (list) for (const b of list) {
        const c = Math.cos(b.yaw), s2 = Math.sin(b.yaw), dx = x - b.x, dz = z - b.z;
        const lx = c * dx + s2 * dz, lz = -s2 * dx + c * dz;
        const ex = Math.max(Math.abs(lx) - b.hx, 0), ez = Math.max(Math.abs(lz) - b.hz, 0), d = Math.hypot(ex, ez);
        if (d < bd) { bd = d; best = { b, lx, lz, d }; }
      }
    }
    return best;
  };
  const backlots = { parking: 0, service: 0, green: 0, court: 0, bare: 0 };
  for (const v of roads.settlements) {
    if (v.kind !== 'metro' && v.kind !== 'port' && v.kind !== 'industry') continue;
    const R = v.radius - 12;
    const plots = new Map();
    for (let x = Math.ceil((v.x - R) / 12) * 12; x <= v.x + R; x += 12) for (let z = Math.ceil((v.z - R) / 12) * 12; z <= v.z + R; z += 12) {
      if (Math.hypot(x - v.x, z - v.z) > R) continue;
      if (hitsBuilding(x, z, 3) || !hitsBuilding(x, z, 16)) continue; // behind buildings, not open ground
      const k = Math.floor(x / 36) + ',' + Math.floor(z / 36);
      if (!plots.has(k)) plots.set(k, []);
      plots.get(k).push({ x, z });
    }
    for (const [k, pts] of [...plots].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
      const [pi, pj] = k.split(',').map(Number);
      const rng = makeRng((seed ^ (pi * 73856093) ^ (pj * 19349663) ^ 0xbac7) >>> 0);
      // the spot nearest the middle of the patch, lined up with the building next to it
      const mx = (pi + 0.5) * 36, mz = (pj + 0.5) * 36;
      pts.sort((a, b) => Math.hypot(a.x - mx, a.z - mz) - Math.hypot(b.x - mx, b.z - mz));
      const near = [];
      for (const p of pts) { if (clearOfRoads(ridx, { x: p.x, z: p.z, hx: 2, hz: 2, yaw: 0 }, 7)) near.push(p); if (near.length === 4) break; }
      const roll = rng();
      const theme = v.kind === 'metro'
        ? (roll < 0.36 ? 'parking' : roll < 0.6 ? 'service' : roll < 0.82 ? 'green' : roll < 0.9 ? 'court' : 'bare')
        : (roll < 0.4 ? 'parking' : roll < 0.85 ? 'service' : 'bare');
      let done = false;
      for (const p of near) {
        const nb = nearestBuilding(p.x, p.z, 30);
        const base = nb ? nb.b.yaw : 0;
        if (theme === 'parking') {
          // rows of five bays: back to back in pairs, with an aisle between the pairs, side by
          // side along the row; every row that fits on level concrete goes in
          for (const yaw of [base, base + Math.PI / 2]) {
            const rows = [];
            const big = v.kind === 'metro' && rng() < 0.6; // the city's lots run on, row after row
            const RZ = big ? [[0, 0], [-5.0, Math.PI], [11.4, Math.PI], [16.4, 0], [27.8, Math.PI], [32.8, 0]] : [[0, 0], [-5.0, Math.PI], [11.4, Math.PI]];
            const RX = big ? [0, -13.6, 13.6, -27.2, 27.2] : [0, -13.6, 13.6];
            for (const [rz, flip] of RZ) for (const rx of RX) {
              if (rows.length === 0 && (rz !== 0 || rx !== 0)) break; // the first row has to fit
              const q = W(p.x, p.z, yaw, rx, rz);
              if (fits(q.x, q.z, yaw, 7.0, 2.9, true)) rows.push({ q, ry: yaw + flip });
            }
            if (!rows.length) continue;
            // the rows are laid out not to overlap, so they take their room only once all are chosen
            for (const { q } of rows) for (const lx of [-4.6, 0, 4.6]) { const c = W(q.x, q.z, yaw, lx, 0); take(c.x, c.z, 2.9); }
            for (const { q, ry } of rows) {
              deco('bays', q.x, q.z, ry, { v: Math.floor(rng() * 3) });
              for (let b = 0; b < 5; b++) {
                const c = W(q.x, q.z, ry, (b - 2) * 2.6, -0.15);
                if (rng() < (big ? 0.32 : 0.45)) {
                  const back = rng() < 0.3 ? Math.PI : 0; // some reversed in
                  bucket(c.x, c.z).parked.push({ x: c.x, z: c.z, yaw: -ry + back + (rng() - 0.5) * 0.08, shape: rng() < 0.6 ? 0 : rng() < 0.6 ? 1 : 2, color: Math.floor(rng() * 1e9) });
                } else if (rng() < 0.5) deco('stain', c.x + (rng() - 0.5), c.z + (rng() - 0.5), rng() * 6, { v: Math.floor(rng() * 3) });
              }
            }
            // lamps at the ends of the aisle
            const reach = Math.max(...rows.map((r) => Math.abs(((r.q.x - p.x) * Math.cos(yaw) + (r.q.z - p.z) * Math.sin(yaw))))) + 7.8;
            for (const [sx, lz] of [[-1, 5.6], [1, 5.6], [-1, 22.1], [1, 22.1]]) {
              if (lz > 6 && !rows.some((r) => (r.q.x - p.x) * -Math.sin(yaw) + (r.q.z - p.z) * Math.cos(yaw) > 15)) continue;
              const l = W(p.x, p.z, yaw, sx * reach, lz);
              if (!hitsBuilding(l.x, l.z, 0.5) && free(l.x, l.z, 0.5) && clearOfRoads(ridx, { x: l.x, z: l.z, hx: 0.3, hz: 0.3, yaw: 0 }, 6)) put('streetlight', l.x, l.z, yaw - sx * Math.PI / 2, { base: 'ground' });
            }
            done = true; break;
          }
        } else if (theme === 'service' && nb && nb.d < 9) {
          // the nearest point on the back wall, and the way out from it
          const b = nb.b, c = Math.cos(b.yaw), s2 = Math.sin(b.yaw);
          const cl = Math.max(-b.hx, Math.min(b.hx, nb.lx)), cz2 = Math.max(-b.hz, Math.min(b.hz, nb.lz));
          let nx = 0, nz = 0, wx = cl, wz = cz2;
          if (b.hx - Math.abs(nb.lx) < b.hz - Math.abs(nb.lz) || Math.abs(nb.lx) > b.hx) { nx = Math.sign(nb.lx); wx = nx * b.hx; } else { nz = Math.sign(nb.lz); wz = nz * b.hz; }
          const ox = c * nx - s2 * nz, oz = s2 * nx + c * nz; // outward, in the world
          const wallX = b.x + c * wx - s2 * wz, wallZ = b.z + s2 * wx + c * wz;
          const yaw = Math.atan2(-ox, oz); // a prop's +Z points away from the wall
          const at = (along, out) => ({ x: wallX + ox * out + oz * -along, z: wallZ + oz * out - ox * -along });
          const d0 = at(0, 0.95);
          if (doorNear(d0.x, d0.z, 4) || hitsBuilding(d0.x, d0.z, 0.6) || !free(d0.x, d0.z, 1.2) || !clearOfRoads(ridx, { x: d0.x, z: d0.z, hx: 1, hz: 1, yaw: 0 }, 6)) continue;
          put('dumpster', d0.x, d0.z, yaw + (rng() - 0.5) * 0.1, { v: Math.floor(rng() * 3) });
          if (rng() < 0.6) { const q = at(-2.3, 0.85); if (!hitsBuilding(q.x, q.z, 0.4) && free(q.x, q.z, 0.6)) put('dumpster', q.x, q.z, yaw + (rng() - 0.5) * 0.12, { v: Math.floor(rng() * 3) }); }
          const q1 = at(2.4 + rng() * 0.6, 0.8);
          if (!hitsBuilding(q1.x, q1.z, 0.4) && free(q1.x, q1.z, 0.6) && !doorNear(q1.x, q1.z, 2.5)) put(rng() < 0.5 ? 'pallets' : 'drums', q1.x, q1.z, yaw + (rng() - 0.5) * 0.5, { v: Math.floor(rng() * 4) });
          const q2 = at(4.2 + rng(), 0.9);
          if (rng() < 0.6 && !hitsBuilding(q2.x, q2.z, 0.4) && free(q2.x, q2.z, 0.6) && !doorNear(q2.x, q2.z, 2.5)) put(rng() < 0.5 ? 'pallets' : 'crates', q2.x, q2.z, yaw + (rng() - 0.5) * 0.6, { v: Math.floor(rng() * 4), base: 'ground' });
          for (let m = 0; m < 3; m++) { const q = at((rng() - 0.5) * 8, 2 + rng() * 4); if (!hitsBuilding(q.x, q.z, 0.6)) deco('stain', q.x, q.z, rng() * 6, { v: Math.floor(rng() * 4) }); }
          // a run of chain-link out from the wall, closing the yard off on one side
          if (rng() < 0.55) {
            const side = rng() < 0.5 ? -1 : 1, n = 3 + Math.floor(rng() * 3);
            const runs = [];
            for (let f = 0; f < n; f++) {
              const q = at(side * 6.2, 1.0 + f * 2.0);
              if (hitsBuilding(q.x, q.z, 0.3) || !free(q.x, q.z, 0.5) || !clearOfRoads(ridx, { x: q.x, z: q.z, hx: 1, hz: 0.1, yaw: 0 }, 5)) break;
              runs.push(q);
            }
            for (const q of runs) put('chainlink', q.x, q.z, Math.atan2(oz, ox)); // its X runs out from the wall
          }
          done = true;
        } else if (theme === 'green') {
          // a pocket park: four squares of grass with a paved cross between them, a tree on
          // the outer corner of each, benches on the paths and a picnic table on the grass
          for (const yaw of [base, base + Math.PI / 2]) {
            if (!fits(p.x, p.z, yaw, 8.2, 7.4, true)) continue;
            take(p.x, p.z, 7.5);
            const g = Math.floor(rng() * 3);
            for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
              const q = W(p.x, p.z, yaw, sx * 4.2, sz * 3.8);
              deco('lawn', q.x, q.z, yaw, { v: g + (sx > 0 ? 3 : 0) });
              if (rng() < 0.8) { const t = W(p.x, p.z, yaw, sx * (5.6 + rng() * 0.8), sz * (5.0 + rng() * 0.8)); put('lawnTree', t.x, t.z, rng() * 6, { s: 0.75 + rng() * 0.4, g: Math.floor(rng() * 3) }); }
            }
            for (const [lx, lz, by] of [[0, 4.6, Math.PI / 2], [0, -4.6, Math.PI / 2], [5.4, 0, 0], [-5.4, 0, 0]]) {
              const q = W(p.x, p.z, yaw, lx, lz);
              if (rng() < 0.55) put('bench', q.x, q.z, yaw + by + (lx < 0 || lz < 0 ? Math.PI : 0), { base: 'ground' });
            }
            const t2 = W(p.x, p.z, yaw, (rng() < 0.5 ? -1 : 1) * 3.8, (rng() < 0.5 ? -1 : 1) * 3.2);
            if (rng() < 0.7) put('picnic', t2.x, t2.z, yaw + (rng() - 0.5) * 0.4); else put('shrub', t2.x, t2.z, rng() * 6, { v: Math.floor(rng() * 3) });
            const bn = W(p.x, p.z, yaw, 1.2, 1.2);
            if (rng() < 0.6) put('bin', bn.x, bn.z, yaw, { base: 'ground' });
            done = true; break;
          }
        } else if (theme === 'court') {
          for (const yaw of [base, base + Math.PI / 2, base + Math.PI, base - Math.PI / 2]) {
            if (!fits(p.x, p.z, yaw, 7, 6, true)) continue;
            deco('court', p.x, p.z, yaw);
            take(p.x, p.z, 6);
            const h = W(p.x, p.z, yaw, 0, -4.3);
            put('hoop', h.x, h.z, yaw);
            for (const sx of [-1, 1]) { const f = W(p.x, p.z, yaw, sx * 7.2, 0); if (!hitsBuilding(f.x, f.z, 0.5)) put('chainlink', f.x, f.z, yaw + Math.PI / 2); }
            done = true; break;
          }
        } else if (theme === 'bare') {
          for (let m = 0; m < 4; m++) { const q = { x: p.x + (rng() - 0.5) * 14, z: p.z + (rng() - 0.5) * 14 }; if (!hitsBuilding(q.x, q.z, 0.8) && clearOfRoads(ridx, { x: q.x, z: q.z, hx: 0.6, hz: 0.6, yaw: 0 }, 6)) deco('stain', q.x, q.z, rng() * 6, { v: Math.floor(rng() * 4) }); }
          if (rng() < 0.4 && free(p.x, p.z, 0.8)) put('drums', p.x, p.z, rng() * 6, { v: 1 });
          done = true;
        }
        if (done) break;
      }
      if (done) backlots[theme]++;
    }
  }

  const out = {
    chunk(cx, cz) { return chunks.get(cx + ',' + cz) || { props: [], parked: [], doors: [], spots: [] }; },
    doors: allDoors,
    layout: L,
    signalNodes,
    backlots,
  };
  streetCache.set(region, out);
  return out;
}
