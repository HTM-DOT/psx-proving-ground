import { makeCurbQuery, CURB } from './streetscape.js';
import { ROAD_LIFT } from './bucket.js';

/** PROP-070: Strictly distinct monotonic road layer heights (0.05..0.225 m, 25 mm steps). */
export const ROAD_LAYER_LIFT = {
  dirt: 0.05,
  rural: 0.075,
  street: 0.10,
  avenue: 0.125,
  ring: 0.15,
  highway: 0.175,
  junction: 0.20,
  crossings: 0.225,
};
const roadLiftFor = (kind) => (kind && ROAD_LAYER_LIFT[kind] != null ? ROAD_LAYER_LIFT[kind] : ROAD_LIFT);
const CURB_CHAMFER = 0.22; // PROP-051: 22 cm chamfered curb ramp width

// Ground queries for the open world: terrain bent to the roads, house porches, surface type and grip.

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
/** A34: Sample terrain-gradient surface normal at (x, z) via central differences. */
export function sampleSurfaceNormal(ground, x, z, out) {
  const H = typeof ground === 'function' ? ground : (ground && ground.sampleHeight);
  const res = out || [0, 1, 0];
  if (!H) {
    if (Array.isArray(res)) { res[0] = 0; res[1] = 1; res[2] = 0; }
    else { res.x = 0; res.y = 1; res.z = 0; }
    return res;
  }
  const e = 0.6;
  const hx0 = H(x - e, z), hx1 = H(x + e, z);
  const hz0 = H(x, z - e), hz1 = H(x, z + e);
  const nx = hx0 - hx1, ny = 2 * e, nz = hz0 - hz1;
  const inv = 1 / (Math.sqrt(nx * nx + ny * ny + nz * nz) || 1);
  if (Array.isArray(res)) {
    res[0] = nx * inv; res[1] = ny * inv; res[2] = nz * inv;
  } else {
    res.x = nx * inv; res.y = ny * inv; res.z = nz * inv;
  }
  return res;
}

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

  /** PROP-72: Road blend weight at (x, z) (0..1) for LOD1/LOD2 terrain depression under paved roads. */
  function roadWeightAt(x, z) {
    const base = terrain.sample(x, z);
    roadAt(x, z, base);
    return (rSeg && PAVED[rSeg.kind]) ? rW : 0;
  }

  /** PROP-80: Absolute elevation H(b.x, b.z) + (0.35 or 0.17) for residential house front porches & steps, matching visual deck 1:1 on slopes. */
  function porchAbsHeightAt(x, z) {
    if (!lots || typeof lots.get !== 'function') return NaN;
    const sz = lots.size || 256;
    const cx = Math.floor(x / sz), cz = Math.floor(z / sz);
    const lx = x - cx * sz, lz = z - cz * sz;
    const ox0 = lx < 14 ? -1 : 0, ox1 = lx > sz - 14 ? 1 : 0;
    const oz0 = lz < 14 ? -1 : 0, oz1 = lz > sz - 14 ? 1 : 0;
    let bestY = -Infinity;
    for (let dxC = ox0; dxC <= ox1; dxC++) {
      for (let dzC = oz0; dzC <= oz1; dzC++) {
        const ch = lots.get(cx + dxC, cz + dzC);
        if (!ch || !ch.buildings || !ch.buildings.length) continue;
        for (let i = 0; i < ch.buildings.length; i++) {
          const b = ch.buildings[i];
          if (b.kind !== 'house' || !b.f) continue;
          const dx = x - b.x, dz = z - b.z;
          const lim = b.hx + b.hz + 2.5;
          if (dx > lim || dx < -lim || dz > lim || dz < -lim) continue;
          const c = Math.cos(b.yaw), s = Math.sin(b.yaw);
          const u = dx * c + dz * s;
          const nx = -s * b.f, nz = c * b.f;
          const out = dx * nx + dz * nz - b.hz;
          if (Math.abs(u) <= 1.32 && out >= -0.08 && out <= 1.52) {
            const by = sampleHeight(b.x, b.z) + 0.35;
            if (by > bestY) bestY = by;
          } else if (Math.abs(u) <= 0.74 && out > 1.52 && out <= 2.04) {
            const by = sampleHeight(b.x, b.z) + 0.17;
            if (by > bestY) bestY = by;
          }
        }
      }
    }
    return bestY > -Infinity ? bestY : NaN;
  }

  /** Legacy relative porch lift (or absolute porch height delta above local sampleHeight). */
  function porchLiftAt(x, z) {
    const absY = porchAbsHeightAt(x, z);
    if (!Number.isFinite(absY)) return 0;
    return Math.max(0.05, absY - sampleHeight(x, z));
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

  function chamferedCurbLift(roadLift, curb, distIn) {
    const sidewalkTop = ROAD_LIFT + CURB;
    const rawFrac = Math.min(1, curb / CURB);
    const ramp = distIn < CURB_CHAMFER ? Math.min(rawFrac, smooth(distIn / CURB_CHAMFER)) : rawFrac;
    return roadLift + (sidewalkTop - roadLift) * ramp;
  }

  function sampleSurfaceHeight(x, z) {
    const base = terrain.sample(x, z);
    roadAt(x, z, base);
    const h = rW > 0 ? base + (rY - base) * rW : base;
    const porchY = porchAbsHeightAt(x, z);
    if (Number.isFinite(porchY)) return porchY;
    if (!rSeg) return h;
    const roadLift = roadLiftFor(rSeg.kind);
    if (rD <= rSeg.hw) return h + roadLift;
    const curb = rD <= rSeg.hw + 8.5 ? curbAt(x, z, false) : 0;
    const shoulder = rD - rSeg.hw;
    if (curb > 0) return h + chamferedCurbLift(roadLift, curb, shoulder);
    if (shoulder < 0.35) return h + roadLift * (1 - smooth(shoulder / 0.35));
    return h;
  }

  const _groundScratch = { height: 0, normal: { x: 0, y: 1, z: 0 }, surface: 'dirt', grip: GRIP.dirt, inRoad: false };
  // PROP-051: Zero-allocation 4-slot ring cache avoids redundant center/wheel ground lookups at identical (x, z)
  const _giCache = [
    { x: NaN, z: NaN, height: 0, nx: 0, ny: 1, nz: 0, surface: 'dirt', grip: GRIP.dirt, inRoad: false },
    { x: NaN, z: NaN, height: 0, nx: 0, ny: 1, nz: 0, surface: 'dirt', grip: GRIP.dirt, inRoad: false },
    { x: NaN, z: NaN, height: 0, nx: 0, ny: 1, nz: 0, surface: 'dirt', grip: GRIP.dirt, inRoad: false },
    { x: NaN, z: NaN, height: 0, nx: 0, ny: 1, nz: 0, surface: 'dirt', grip: GRIP.dirt, inRoad: false },
  ];
  let _giCachePtr = 0;

  function getGroundInfo(x, z, out) {
    for (let i = 0; i < 4; i++) {
      const c = _giCache[i];
      if (Math.abs(c.x - x) < 1e-4 && Math.abs(c.z - z) < 1e-4) {
        const res = out || _groundScratch;
        res.height = c.height;
        res.normal.x = c.nx;
        res.normal.y = c.ny;
        res.normal.z = c.nz;
        res.surface = c.surface;
        res.grip = c.grip;
        res.inRoad = c.inRoad;
        return res;
      }
    }
    const base = terrain.sample(x, z);
    roadAt(x, z, base);
    const onRoad = !!(rSeg && rD <= rSeg.hw);
    let surface = surfaceAfterRoad(x, z, base);
    const hBase = rW > 0 ? base + (rY - base) * rW : base;
    let lift = 0;
    let nearRoadOrCurb = false;
    const porchY = onRoad ? NaN : porchAbsHeightAt(x, z);
    let height = hBase;
    if (Number.isFinite(porchY)) {
      height = porchY;
      surface = 'concrete';
      nearRoadOrCurb = true;
    } else if (rSeg) {
      const roadLift = roadLiftFor(rSeg.kind);
      if (onRoad) {
        lift = roadLift;
        nearRoadOrCurb = (rSeg.hw - rD) < 0.8;
      } else {
        const curb = rD <= rSeg.hw + 8.5 ? curbAt(x, z, false) : 0;
        const shoulder = rD - rSeg.hw;
        if (curb > 0) {
          lift = chamferedCurbLift(roadLift, curb, shoulder);
          surface = 'concrete';
          nearRoadOrCurb = true;
        } else {
          if (shoulder < 0.35) {
            lift = roadLift * (1 - smooth(shoulder / 0.35));
            nearRoadOrCurb = true;
          } else if (shoulder < 0.85) {
            nearRoadOrCurb = true;
          }
        }
      }
      height = hBase + lift;
    }
    // Use tighter 0.30 m stencil near curbs/shoulders/porches so the slope reflects in the normal
    const e = nearRoadOrCurb ? 0.30 : 0.5;
    const sampleFn = nearRoadOrCurb ? sampleSurfaceHeight : sampleHeight;
    const hx0 = sampleFn(x - e, z), hx1 = sampleFn(x + e, z);
    const hz0 = sampleFn(x, z - e), hz1 = sampleFn(x, z + e);
    const nx = hx0 - hx1, ny = 2 * e, nz = hz0 - hz1;
    const len = Math.sqrt(nx * nx + ny * ny + nz * nz);
    const nxf = nx / len, nyf = ny / len, nzf = nz / len;
    const grip = GRIP[surface];
    const slot = _giCache[_giCachePtr];
    _giCachePtr = (_giCachePtr + 1) & 3;
    slot.x = x; slot.z = z; slot.height = height;
    slot.nx = nxf; slot.ny = nyf; slot.nz = nzf;
    slot.surface = surface; slot.grip = grip; slot.inRoad = onRoad;
    const res = out || _groundScratch;
    res.height = height;
    res.normal.x = nxf;
    res.normal.y = nyf;
    res.normal.z = nzf;
    res.surface = surface;
    res.grip = grip;
    res.inRoad = onRoad;
    return res;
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

  return { sampleHeight, sampleSurface, sampleSurfaceNormal: (x, z, out) => sampleSurfaceNormal(sampleHeight, x, z, out), getGroundInfo, nearestRoadPoint, curbAt, porchLiftAt, porchAbsHeightAt, roadWeightAt };
}
