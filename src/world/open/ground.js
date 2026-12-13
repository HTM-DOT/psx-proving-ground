import { makeCurbQuery } from './streetscape.js';

// Ground queries for the open world: terrain bent to the roads, surface type and grip.

const CELL = 32;
const MAX_BLEND = 30;
const GRIP = { asphalt: 1.0, concrete: 0.94, dirt: 0.78, sand: 0.7, water: 0.3 };
const PAVED = { highway: 1, ring: 1, avenue: 1, street: 1, rural: 1 };
const smooth = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
const key = (i, j) => (i + 1000) * 4096 + (j + 1000);

/**
 * @param {{sample(x:number,z:number):number}} terrain
 * @param {{edges:any[], settlements:any[]}} roads
 * @param {{size:number, get(cx:number, cz:number):any}} lots
 */
export function makeGround(terrain, roads, lots) {
  const segs = [];
  const cells = new Map();
  for (const e of roads.edges) {
    for (let i = 1; i < e.pts.length; i++) {
      const a = e.pts[i - 1], b = e.pts[i];
      const dx = b.x - a.x, dz = b.z - a.z, L2 = dx * dx + dz * dz;
      if (L2 < 1e-6) continue;
      const s = { ax: a.x, az: a.z, ay: a.y, by: b.y, dx, dz, L2, hw: e.width / 2, kind: e.kind, edgeId: e.id };
      segs.push(s);
      const r = s.hw + MAX_BLEND;
      const i0 = Math.floor((Math.min(a.x, b.x) - r) / CELL), i1 = Math.floor((Math.max(a.x, b.x) + r) / CELL);
      const j0 = Math.floor((Math.min(a.z, b.z) - r) / CELL), j1 = Math.floor((Math.max(a.z, b.z) + r) / CELL);
      for (let ci = i0; ci <= i1; ci++) for (let cj = j0; cj <= j1; cj++) {
        const k = key(ci, cj);
        let list = cells.get(k);
        if (!list) cells.set(k, (list = []));
        list.push(s);
      }
    }
  }
  const curbAt = /** @type {any} */ (roads).nodes && roads.settlements ? makeCurbQuery(/** @type {any} */ (roads)) : () => 0;
  const paved = (roads.settlements || []).filter((s) => s.kind === 'metro' || s.kind === 'port' || s.kind === 'industry');

  // nearest road influence at (x, z): reused by height and surface
  let rW = 0, rY = 0, rD = Infinity, rSeg = null;
  function roadAt(x, z, base) {
    rW = 0; rY = 0; rD = Infinity; rSeg = null;
    const list = cells.get(key(Math.floor(x / CELL), Math.floor(z / CELL)));
    if (!list) return;
    let sumW = 0, sumY = 0;
    for (let n = 0; n < list.length; n++) {
      const s = list[n];
      let t = ((x - s.ax) * s.dx + (z - s.az) * s.dz) / s.L2;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const px = s.ax + s.dx * t - x, pz = s.az + s.dz * t - z;
      const d = Math.sqrt(px * px + pz * pz);
      if (d > s.hw + MAX_BLEND) continue;
      const y = s.ay + (s.by - s.ay) * t;
      // blend wider where the road cuts or fills more, so the shoulder never steps
      const W = Math.min(MAX_BLEND, Math.max(6, 2.5 * Math.abs(y - base)));
      const w = d <= s.hw ? 1 : 1 - smooth((d - s.hw) / W);
      if (w > 0) {
        const w2 = w * w, wt = w2 * w2;
        sumW += wt; sumY += y * wt;
        if (w > rW || (w === rW && d < rD)) { rW = w; rD = d; rSeg = s; }
      }
    }
    if (sumW > 0) rY = sumY / sumW;
  }

  function sampleHeight(x, z) {
    const base = terrain.sample(x, z);
    roadAt(x, z, base);
    return rW > 0 ? base + (rY - base) * rW : base;
  }

  function inField(x, z) {
    const c = lots.get(Math.floor(x / lots.size), Math.floor(z / lots.size));
    if (!c) return false;
    for (const f of c.fields) {
      const co = Math.cos(-f.yaw), si = Math.sin(-f.yaw), dx = x - f.x, dz = z - f.z;
      if (Math.abs(co * dx - si * dz) <= f.hx && Math.abs(si * dx + co * dz) <= f.hz) return true;
    }
    return false;
  }

  function surfaceAfterRoad(x, z, base) {
    if (rSeg && rD <= rSeg.hw) return PAVED[rSeg.kind] ? 'asphalt' : 'dirt';
    if (base < 0) return 'water';
    if (rSeg && rD <= rSeg.hw + 2.5 && (rSeg.kind === 'street' || rSeg.kind === 'avenue')) return 'concrete';
    if (base < 3) return 'sand';
    for (const s of paved) if (Math.hypot(x - s.x, z - s.z) < s.radius) return 'concrete';
    if (inField(x, z)) return 'dirt';
    return 'dirt'; // grass and meadow drive like dirt
  }

  function sampleSurface(x, z) {
    const base = terrain.sample(x, z);
    roadAt(x, z, base);
    return surfaceAfterRoad(x, z, base);
  }

  function getGroundInfo(x, z) {
    const e = 0.5;
    const hx0 = sampleHeight(x - e, z), hx1 = sampleHeight(x + e, z);
    const hz0 = sampleHeight(x, z - e), hz1 = sampleHeight(x, z + e);
    const base = terrain.sample(x, z);
    roadAt(x, z, base);
    const onRoad = !!(rSeg && rD <= rSeg.hw);
    const surface = surfaceAfterRoad(x, z, base);
    // the raised sidewalk: wheels and feet step up the curb (the terrain mesh itself stays low)
    const height = (rW > 0 ? base + (rY - base) * rW : base) + (rSeg && !onRoad && rD <= rSeg.hw + 3.2 ? curbAt(x, z, onRoad) : 0);
    const nx = hx0 - hx1, ny = 2 * e, nz = hz0 - hz1;
    const len = Math.sqrt(nx * nx + ny * ny + nz * nz);
    return { height, normal: { x: nx / len, y: ny / len, z: nz / len }, surface, grip: GRIP[surface] };
  }

  /** Closest point on a road that sits on land (for respawns); pavedOnly skips dirt tracks. */
  function nearestRoadPoint(x, z, pavedOnly) {
    let best = null, bd = Infinity;
    for (const s of segs) {
      if (pavedOnly && !PAVED[s.kind]) continue;
      let t = ((x - s.ax) * s.dx + (z - s.az) * s.dz) / s.L2;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const px = s.ax + s.dx * t, pz = s.az + s.dz * t;
      const d = Math.hypot(px - x, pz - z);
      if (d < bd && terrain.sample(px, pz) > 0.5) { bd = d; best = { x: px, z: pz, yaw: Math.atan2(-s.dx, -s.dz), edgeId: s.edgeId }; }
    }
    return best;
  }

  return { sampleHeight, sampleSurface, getGroundInfo, nearestRoadPoint, curbAt };
}
