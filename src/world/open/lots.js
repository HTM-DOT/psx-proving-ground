import { makeRng } from './rng.js';

// Buildings, farms, vegetation and street props for the open world, bucketed per 256 m chunk.
// Lots line the roads (facing them); nothing may overlap a road corridor or another building.

const CHUNK = 256;
const CELL = 64;

/** Spatial hash of road segments, for corridor clearance checks. */
export function roadIndex(roads) {
  const map = new Map();
  for (const e of roads.edges) {
    for (let i = 1; i < e.pts.length; i++) {
      const a = e.pts[i - 1], b = e.pts[i];
      const seg = { ax: a.x, az: a.z, bx: b.x, bz: b.z, hw: e.width / 2, id: e.id };
      const x0 = Math.floor((Math.min(a.x, b.x) - seg.hw) / CELL), x1 = Math.floor((Math.max(a.x, b.x) + seg.hw) / CELL);
      const z0 = Math.floor((Math.min(a.z, b.z) - seg.hw) / CELL), z1 = Math.floor((Math.max(a.z, b.z) + seg.hw) / CELL);
      for (let cx = x0; cx <= x1; cx++) for (let cz = z0; cz <= z1; cz++) {
        const k = cx + ',' + cz;
        if (!map.has(k)) map.set(k, []);
        map.get(k).push(seg);
      }
    }
  }
  return map;
}

/** True if an oriented box (plus margin) stays clear of every road corridor. */
export function clearOfRoads(idx, b, margin) {
  const r = Math.hypot(b.hx, b.hz) + margin;
  const x0 = Math.floor((b.x - r - 14) / CELL), x1 = Math.floor((b.x + r + 14) / CELL);
  const z0 = Math.floor((b.z - r - 14) / CELL), z1 = Math.floor((b.z + r + 14) / CELL);
  const c = Math.cos(-(b.yaw || 0)), s = Math.sin(-(b.yaw || 0));
  for (let cx = x0; cx <= x1; cx++) for (let cz = z0; cz <= z1; cz++) {
    const list = idx.get(cx + ',' + cz);
    if (!list) continue;
    for (const g of list) {
      // sample the segment in the box frame: point-to-box distance must exceed the half width
      const len = Math.hypot(g.bx - g.ax, g.bz - g.az);
      const n = Math.max(1, Math.ceil(len / 2));
      for (let i = 0; i <= n; i++) {
        const px = g.ax + (g.bx - g.ax) * i / n - b.x, pz = g.az + (g.bz - g.az) * i / n - b.z;
        const lx = Math.abs(c * px - s * pz) - b.hx, lz = Math.abs(s * px + c * pz) - b.hz;
        const d = Math.hypot(Math.max(lx, 0), Math.max(lz, 0));
        if (d < g.hw + margin) return false;
      }
    }
  }
  return true;
}

/** 2D separating-axis test for two oriented boxes (inlined 4-axis SAT, zero allocations). */
function obbOverlap(a, b, pad) {
  const dx = b.x - a.x, dz = b.z - a.z;
  const ca = Math.cos(a.yaw), sa = Math.sin(a.yaw);
  const cb = Math.cos(b.yaw), sb = Math.sin(b.yaw);
  const ahx = a.hx + pad, ahz = a.hz + pad;
  const bhx = b.hx + pad, bhz = b.hz + pad;
  const r00 = Math.abs(ca * cb + sa * sb);
  const r01 = Math.abs(-ca * sb + sa * cb);
  if (Math.abs(dx * ca + dz * sa) > ahx + r00 * bhx + r01 * bhz) return false;
  if (Math.abs(-dx * sa + dz * ca) > ahz + r01 * bhx + r00 * bhz) return false;
  if (Math.abs(dx * cb + dz * sb) > bhx + r00 * ahx + r01 * ahz) return false;
  if (Math.abs(-dx * sb + dz * cb) > bhz + r01 * ahx + r00 * ahz) return false;
  return true;
}

/**
 * @param {{sample(x:number,z:number):number}} terrain
 * @param {{nodes:any[], edges:any[], settlements:any[], farms?:{x:number,z:number}[]}} roads
 * @param {number} seed
 * @param {'high'|'low'} detail
 */
export function generateLots(terrain, roads, seed, detail) {
  const rng = makeRng((seed ^ 0x1077a5e5) >>> 0);
  const low = detail === 'low';
  const ridx = roadIndex(roads);
  const chunks = new Map();
  const placed = new Map(); // building hash by CELL
  const chunk = (x, z) => {
    const k = Math.floor(x / CHUNK) + ',' + Math.floor(z / CHUNK);
    if (!chunks.has(k)) chunks.set(k, { buildings: [], trees: [], props: [], fields: [], sites: [] });
    return chunks.get(k);
  };
  const WATER_CLEARANCE = 0.65;
  const land = (x, z) => terrain.sample(x, z) >= 2;
  /** PROP-080: Reject any lot whose 4 rotated footprint corners dip below water + 0.65 m. */
  function cornersAboveWater(b, minH = WATER_CLEARANCE) {
    const c = Math.cos(b.yaw || 0), sn = Math.sin(b.yaw || 0);
    const hx = b.hx || 0, hz = b.hz || 0;
    const h00 = terrain.sample(b.x + c * hx - sn * hz, b.z + sn * hx + c * hz);
    const h01 = terrain.sample(b.x + c * hx + sn * hz, b.z + sn * hx - c * hz);
    const h10 = terrain.sample(b.x - c * hx - sn * hz, b.z - sn * hx + c * hz);
    const h11 = terrain.sample(b.x - c * hx + sn * hz, b.z - sn * hx - c * hz);
    return Math.min(h00, h01, h10, h11) >= minH;
  }
  const metro = roads.settlements.find((s) => s.kind === 'metro');
  const port = roads.settlements.find((s) => s.kind === 'port');
  const industry = roads.settlements.find((s) => s.kind === 'industry');
  const villages = roads.settlements.filter((s) => s.kind === 'village');
  const sites = [];

  function blockedBySite(x, z) { return sites.some((s) => Math.hypot(s.x - x, s.z - z) < s.radius); }
  function nearBuildings(b, pad) {
    const r = Math.hypot(b.hx, b.hz) + pad + 44;
    for (let cx = Math.floor((b.x - r) / CELL); cx <= Math.floor((b.x + r) / CELL); cx++) {
      for (let cz = Math.floor((b.z - r) / CELL); cz <= Math.floor((b.z + r) / CELL); cz++) {
        const list = placed.get(cx + ',' + cz);
        if (list) for (const o of list) if (obbOverlap(b, o, pad)) return true;
      }
    }
    return false;
  }
  function tryBuilding(b, margin = 1.5, pad = 1.5) {
    if (!land(b.x, b.z) || !cornersAboveWater(b, WATER_CLEARANCE) || blockedBySite(b.x, b.z)) return false;
    if (!clearOfRoads(ridx, b, margin) || nearBuildings(b, pad)) return false;
    const k = Math.floor(b.x / CELL) + ',' + Math.floor(b.z / CELL);
    if (!placed.has(k)) placed.set(k, []);
    placed.get(k).push(b);
    chunk(b.x, b.z).buildings.push(b);
    return true;
  }
  /** Find a road-free spot near (tx, tz) for a gadget site so hazards/props never overlap streets. */
  function addSite(kind, tx, tz, radius) {
    let bestX = tx, bestZ = tz, found = false;
    for (let ring = 0; ring <= 220 && !found; ring += 12) {
      const steps = ring === 0 ? 1 : 16;
      for (let k = 0; k < steps; k++) {
        const a = (k / steps) * Math.PI * 2;
        const x = tx + Math.cos(a) * ring, z = tz + Math.sin(a) * ring;
        if (!land(x, z)) continue;
        if (!clearOfRoads(ridx, { x, z, hx: radius, hz: radius, yaw: 0 }, 2.5)) continue;
        if (sites.some((s) => Math.hypot(s.x - x, s.z - z) < s.radius + radius + 10)) continue;
        bestX = x; bestZ = z; found = true; break;
      }
    }
    const s = { x: bestX, z: bestZ, kind, radius };
    sites.push(s);
    chunk(bestX, bestZ).sites.push(s);
  }

  /** A family house: a wide bungalow or a two-storey, its siding and roof colours, maybe a garage. */
  function houseSpec(step) {
    const two = rng() < 0.55;
    return {
      kind: 'house', step, storeys: two ? 2 : 1,
      hx: two ? 4.6 + rng() * 1.6 : 5.6 + rng() * 1.6, hz: two ? 4.3 + rng() * 1.0 : 4.4 + rng() * 1.0,
      h: two ? 5.7 : 3.1, pal: Math.floor(rng() * 8), roof: Math.floor(rng() * 5), chimney: rng() < 0.35,
      garage: rng() < 0.6 ? (rng() < 0.5 ? -1 : 1) : 0,
    };
  }

  // gadget sites first so buildings leave them open and sites never land on roads
  const cAng = rng() * Math.PI * 2;
  addSite('plaza', metro.x + 58, metro.z + 58, 26);
  addSite('construction', metro.x + Math.cos(cAng) * 760, metro.z + Math.sin(cAng) * 760, 28);
  if (industry) addSite('yard', industry.x + 70, industry.z + 70, 34);
  else addSite('yard', port.x - 200, port.z, 34);

  // village main streets: a row of two-storey shops around the centre, so each village has a
  // high street (diner, grocery, barber...) before the houses take the rest of the plots
  for (const v of villages) {
    for (const e of roads.edges) {
      if (e.kind !== 'street') continue;
      for (let i = 1; i < e.pts.length; i++) {
        const a = e.pts[i - 1], p = e.pts[i];
        const len = Math.hypot(p.x - a.x, p.z - a.z);
        if (len < 12) continue;
        const tx = (p.x - a.x) / len, tz = (p.z - a.z) / len, yaw = Math.atan2(tz, tx);
        for (const side of [-1, 1]) {
          for (let t = 4 + rng() * 3; t < len - 4; t += 2.5) {
            const mx = a.x + tx * t, mz = a.z + tz * t;
            const dc = Math.hypot(mx - v.x, mz - v.z);
            if (dc > 150 || dc < 22) continue; // leave the crossroads itself open
            const hx = 4.6 + rng() * 2.4, hz = 6 + rng() * 2;
            const off = e.width / 2 + 3 + hz;
            const b = { x: mx - tz * off * side, z: mz + tx * off * side, hx, hz, yaw, h: +(5.8 + rng() * 1.8).toFixed(1), kind: 'shop', e: e.id, f: -side, setback: 3, roadHalfWidth: e.width / 2 };
            if (nearBuildings(b, 0.4)) continue;
            if (tryBuilding(b, 1.5, 0.4)) t += hx * 2;
          }
        }
      }
    }
  }

  // walk every road, offering lots on both sides
  for (const e of roads.edges) {
    const isMetroRoad = e.kind === 'street' || e.kind === 'avenue';
    for (let i = 1; i < e.pts.length; i++) {
      const a = e.pts[i - 1], p = e.pts[i];
      const len = Math.hypot(p.x - a.x, p.z - a.z);
      if (len < 1) continue;
      const tx = (p.x - a.x) / len, tz = (p.z - a.z) / len;
      const yaw = Math.atan2(tz, tx);
      let t = rng() * 10;
      while (t < len) {
        const mx = a.x + tx * t, mz = a.z + tz * t;
        const r = Math.hypot(mx - metro.x, mz - metro.z);
        const village = villages.find((v) => Math.hypot(v.x - mx, v.z - mz) < v.radius);
        const inPort = Math.hypot(mx - port.x, mz - port.z) < port.radius;
        const inInd = industry && Math.hypot(mx - industry.x, mz - industry.z) < industry.radius;
        let spec = null;
        if (isMetroRoad && r < 600) spec = { kind: 'tower', hx: 11 + rng() * 8, hz: 11 + rng() * 8, h: 48 + rng() * 80, step: 42 };
        else if (isMetroRoad && r < 1050) spec = { kind: 'midrise', hx: 8.5 + rng() * 6, hz: 8 + rng() * 6, h: 14 + rng() * 22, step: 32 };
        else if ((isMetroRoad && r < 1400) || (village && e.kind === 'street')) spec = houseSpec(isMetroRoad && r < 1400 ? 26 : 28);
        else if (inPort || inInd) spec = { kind: 'warehouse', hx: 16 + rng() * 14, hz: 11 + rng() * 9, h: 9 + rng() * 6, step: 54 };
        if (!spec) { t += 40; continue; }
        for (const side of [-1, 1]) {
          // houses sit back behind a full-size front yard (7.5 m); downtown builds up to the sidewalk (3 m)
          const off = e.width / 2 + (spec.kind === 'house' ? 7.5 : 3) + spec.hz;
          // e: the edge it fronts; f: which local-z face looks at that road (its street front)
          const b = { x: mx - tz * off * side, z: mz + tx * off * side, hx: spec.hx, hz: spec.hz, yaw, h: +spec.h.toFixed(1), kind: spec.kind, e: e.id, f: -side, setback: spec.kind === 'house' ? 7.5 : 3, roadHalfWidth: e.width / 2 };
          if (spec.kind === 'house') Object.assign(b, { storeys: spec.storeys, pal: spec.pal, roof: spec.roof, chimney: spec.chimney });
          if (tryBuilding(b) && spec.kind === 'house' && spec.garage) {
            // an attached single garage beside the house, its door flush with the house front
            const gs = spec.garage, gu = gs * (spec.hx + 0.1 + 1.75), goff = off - spec.hz + 3.0;
            const g = { x: mx + tx * gu - tz * goff * side, z: mz + tz * gu + tx * goff * side, hx: 1.75, hz: 3.0, yaw, h: 2.6, kind: 'garage', e: e.id, f: -side, pal: spec.pal, roof: spec.roof, setback: 7.5, roadHalfWidth: e.width / 2 };
            if (tryBuilding(g, 1.2, 0.3)) b.garage = gs; // which side (along the house's x axis) it stands on
          }
        }
        t += spec.step;
      }
    }
  }
  function r0(p) { return Math.hypot(p.x - metro.x, p.z - metro.z); }

  // infill: low shop buildings in the gaps between the big ones, so downtown has a street-level
  // frontage of small businesses and not only tower lobbies
  for (const e of roads.edges) {
    if (e.kind !== 'street' && e.kind !== 'avenue') continue;
    let totalLen = 0;
    for (let i = 1; i < e.pts.length; i++) totalLen += Math.hypot(e.pts[i].x - e.pts[i - 1].x, e.pts[i].z - e.pts[i - 1].z);
    if (totalLen < 30 || r0(e.pts[0]) > 1050) continue;
    let segStart = 0;
    for (let i = 1; i < e.pts.length; i++) {
      const a = e.pts[i - 1], p = e.pts[i];
      const len = Math.hypot(p.x - a.x, p.z - a.z);
      const segEnd = segStart + len;
      if (len < 1 || r0(a) > 1050) { segStart = segEnd; continue; }
      const lo = Math.max(0, 18 - segStart);
      const hi = Math.min(len, totalLen - 18 - segStart);
      if (hi > lo) {
        const tx = (p.x - a.x) / len, tz = (p.z - a.z) / len, yaw = Math.atan2(tz, tx);
        for (const side of [-1, 1]) {
          for (let t = lo + rng() * 4; t < hi; t += 3) {
            const hx = 5 + rng() * 4, hz = 6 + rng() * 3;
            const off = e.width / 2 + 3 + hz;
            const mx = a.x + tx * t, mz = a.z + tz * t;
            const b = { x: mx - tz * off * side, z: mz + tx * off * side, hx, hz, yaw, h: +(7 + rng() * 5.5).toFixed(1), kind: 'shop', e: e.id, f: -side, setback: 3, roadHalfWidth: e.width / 2 };
            // the cheap overlap test first: most gaps along a block are already taken
            if (nearBuildings(b, 0.6)) { t += 3; continue; }
            if (tryBuilding(b, 1.5, 0.6)) t += hx * 2;
          }
        }
      }
      segStart = segEnd;
    }
  }

  // highway service stations (spacing counted along all highway edges) and destination signs
  let acc = 0;
  let nextStation = 500 + rng() * 400;
  for (const e of roads.edges.filter((x) => x.kind === 'highway')) {
    const dest = roads.settlements.reduce((m, s) => {
      const end = e.pts[e.pts.length - 1];
      return Math.hypot(s.x - end.x, s.z - end.z) < Math.hypot(m.x - end.x, m.z - end.z) ? s : m;
    }, roads.settlements[0]);
    let signed = false;
    const edgeStart = acc;
    for (let i = 1; i < e.pts.length; i++) {
      const a = e.pts[i - 1], p = e.pts[i];
      const len = Math.hypot(p.x - a.x, p.z - a.z);
      if (len < 1) continue;
      const tx = (p.x - a.x) / len, tz = (p.z - a.z) / len;
      const yaw = Math.atan2(tz, tx);
      acc += len;
      if (!signed && acc - edgeStart > 60) {
        const off = e.width / 2 + 4.4;
        const sx = p.x + tz * off, sz = p.z - tx * off;
        if (land(sx, sz) && clearOfRoads(ridx, { x: sx, z: sz, hx: 1.4, hz: 1.4, yaw }, 1.2)) {
          chunk(sx, sz).props.push({ x: sx, z: sz, yaw, kind: 'sign', label: dest.name.toUpperCase() });
          signed = true;
        }
      }
      if (acc > nextStation) {
        const off = e.width / 2 + 16;
        const st = { x: p.x + tz * off, z: p.z - tx * off, hx: 8, hz: 5.5, yaw, h: 5.5, kind: 'station', e: e.id, f: 1 };
        if (tryBuilding(st)) nextStation = acc + 1600;
        else nextStation = acc + 150;
      }
    }
  }

  // port cargo
  for (let k = 0; k < (low ? 30 : 60); k++) {
    const x = port.x - 40 - rng() * 220, z = port.z + (rng() - 0.5) * 300;
    const c = { x, z, hx: 6, hz: 1.3, yaw: Math.PI / 2 * Math.round(rng()), h: 2.6, kind: 'container' };
    if (land(x, z) && cornersAboveWater(c, WATER_CLEARANCE) && clearOfRoads(ridx, c, 1) && !nearBuildings(c, 0.5)) {
      chunk(x, z).props.push({ x, z, yaw: c.yaw, kind: 'container' });
      const kk = Math.floor(x / CELL) + ',' + Math.floor(z / CELL);
      if (!placed.has(kk)) placed.set(kk, []);
      placed.get(kk).push(c); // reserve the space so nothing else lands on it
    }
  }
  // up to three quay cranes: nearest free spot to the shore, clear of roads and buildings
  for (let k = 0; k < 3; k++) {
    const z = port.z + (k - 1) * 70;
    for (let x = port.x + 40; x > port.x - 220; x -= 6) {
      const cr = { x, z, hx: 9, hz: 9, yaw: 0, h: 28, kind: 'crane' };
      if (!land(x, z) || !cornersAboveWater(cr, WATER_CLEARANCE) || !clearOfRoads(ridx, cr, 0) || nearBuildings(cr, 0.5)) continue;
      chunk(x, z).props.push({ x, z, yaw: 0, kind: 'crane' });
      const kk = Math.floor(x / CELL) + ',' + Math.floor(z / CELL);
      if (!placed.has(kk)) placed.set(kk, []);
      placed.get(kk).push(cr);
      break;
    }
  }

  // farms: barn, silo, shed and fields around each farmstead
  for (const f of roads.farms || []) {
    let farmEdgeId = null, bestD = Infinity;
    for (const re of roads.edges) {
      const end = re.pts[re.pts.length - 1];
      const d = Math.hypot(end.x - f.x, end.z - f.z);
      if (d < bestD) { bestD = d; farmEdgeId = re.id; }
    }
    const yaw = rng() * Math.PI;
    const c = Math.cos(yaw), s = Math.sin(yaw);
    tryBuilding({ x: f.x + c * 22, z: f.z + s * 22, hx: 9, hz: 6, yaw, h: 8, kind: 'barn', e: farmEdgeId, f: 1 });
    tryBuilding({ x: f.x - s * 20, z: f.z + c * 20, hx: 2.6, hz: 2.6, yaw: 0, h: 14, kind: 'silo' });
    tryBuilding({ x: f.x - c * 24, z: f.z - s * 18, hx: 4, hz: 3, yaw, h: 4, kind: 'shed' });
    const nf = low ? 2 : 4 + Math.floor(rng() * 3);
    for (let q = 0; q < nf; q++) {
      const ang = rng() * Math.PI * 2, dist = 90 + rng() * 140;
      const fld = { x: f.x + Math.cos(ang) * dist, z: f.z + Math.sin(ang) * dist, hx: 30 + rng() * 30, hz: 20 + rng() * 25, yaw, h: 0 };
      if (land(fld.x, fld.z) && cornersAboveWater(fld, WATER_CLEARANCE) && clearOfRoads(ridx, fld, 2) && !nearBuildings(fld, 2)) {
        chunk(fld.x, fld.z).fields.push({ x: fld.x, z: fld.z, hx: fld.hx, hz: fld.hz, yaw, crop: Math.floor(rng() * 3) });
      }
    }
  }

  // tree clusters in the countryside and on the city outskirts
  const clusters = low ? 380 : 900;
  for (let k = 0; k < clusters; k++) {
    const cx = (rng() * 2 - 1) * 4000, cz = (rng() * 2 - 1) * 4000;
    const keep = !low || k % 2 === 0;
    const r = Math.hypot(cx - metro.x, cz - metro.z);
    const h = terrain.sample(cx, cz);
    const n = 6 + Math.floor(rng() * 10);
    if (r < 1450 || h < 3 || h > 260 || !keep) continue;
    for (let q = 0; q < n; q++) {
      const x = cx + (rng() - 0.5) * 80, z = cz + (rng() - 0.5) * 80;
      const tr = { x, z, hx: 1.2, hz: 1.2, yaw: 0 };
      if (!land(x, z) || !clearOfRoads(ridx, tr, 1) || nearBuildings(tr, 1)) continue;
      chunk(x, z).trees.push({ x: +x.toFixed(2), z: +z.toFixed(2), s: +(0.8 + rng() * 0.6).toFixed(2) });
    }
  }

  // construction site clutter
  const cons = sites.find((x) => x.kind === 'construction');
  for (let k = 0; k < 10; k++) {
    const a = rng() * Math.PI * 2, d = rng() * cons.radius * 0.8;
    const px = cons.x + Math.cos(a) * d, pz = cons.z + Math.sin(a) * d;
    if (clearOfRoads(ridx, { x: px, z: pz, hx: 0.4, hz: 0.4, yaw: a }, 1)) {
      chunk(px, pz).props.push({ x: px, z: pz, yaw: a, kind: k % 3 ? 'cone' : 'barrel' });
    }
  }

  return {
    size: CHUNK,
    get(cx, cz) { return chunks.get(cx + ',' + cz); },
    keys() { return Array.from(chunks.keys()).sort(); },
  };
}

/** A22 / P34: Ground-floor building archetypes that support seamless walk-in doorways & split perimeter OBBs. */
export const ENTERABLE_BUILDING_KINDS = new Set(['shop', 'house', 'garage', 'station', 'warehouse', 'barn']);

export function isEnterableBuilding(b) {
  if (!b || !b.f) return false;
  if (!ENTERABLE_BUILDING_KINDS.has(b.kind)) return false;
  return (b.hx >= 1.6 && b.hz >= 2.2);
}

/**
 * A22 / P34, P35: Compute the doorway opening geometry in building-local coordinates
 * (u along front facade X, halfW, height, floorOffset).
 * Aligns 1:1 with streetscape.js door placement when doorU is provided.
 */
export function getDoorOpeningSpec(b, doorU = 0) {
  const isHouse = b.kind === 'house';
  const isGarage = b.kind === 'garage';
  const isWide = isGarage || b.kind === 'warehouse' || b.kind === 'barn';
  const rawHalfW = isGarage ? 1.25 : isWide ? 1.05 : isHouse ? 0.72 : 0.85;
  const maxHalfW = Math.max(0.55, b.hx - 0.35);
  const halfW = Math.min(rawHalfW, maxHalfW);
  const maxU = Math.max(0, b.hx - halfW - 0.32);
  const u = Math.max(-maxU, Math.min(maxU, Number.isFinite(doorU) ? doorU : 0));
  const height = isGarage ? 2.2 : isHouse ? 2.35 : 2.45;
  const baseOffset = (isHouse || isGarage) ? 0.35 : 0.0;
  return { u, halfW, height, baseOffset, isHouse, isGarage };
}

/**
 * A22 / P35: Split an enterable building footprint into 4 perimeter walls (left, right, back,
 * plus split front-left and front-right piers flanking the walkable doorway gap) so players
 * and NPCs can physically walk straight through the doorway at ground level.
 */
export function buildPerimeterWallOBBs(b, groundY, doorU = 0) {
  const spec = getDoorOpeningSpec(b, doorU);
  const c = Math.cos(b.yaw || 0), s = Math.sin(b.yaw || 0);
  const f = b.f || 1;
  const nx = -s * f, nz = c * f; // outward front normal
  const wallT = 0.22; // half-thickness (0.44 m thick wall)
  const base = groundY - 1.5;
  const top = groundY + b.h + spec.baseOffset;
  const wallCy = (base + top) * 0.5;
  const wallHy = (top - base) * 0.5;
  const out = [];
  const pushBox = (lu, lv, hx, hz, cy, hy, label) => {
    if (hx < 0.04 || hz < 0.04 || hy < 0.04) return;
    // local u along (c, s), local v along front outward normal (nx, nz)
    const wx = b.x + c * lu + nx * lv;
    const wz = b.z + s * lu + nz * lv;
    const y = -(b.yaw || 0);
    out.push({
      cx: wx, cz: wz, cy, hy, hx, hz,
      yaw: y, cosYaw: Math.cos(y), sinYaw: Math.sin(y),
      solid: true, label,
    });
  };

  // Back wall (opposite front face)
  pushBox(0, -(b.hz - wallT), b.hx, wallT, wallCy, wallHy, b.kind + '_wall_back');
  // Left & Right side walls (inset by wallT at ends to avoid corner overlap)
  const sideHz = Math.max(0.1, b.hz - wallT * 2);
  pushBox(-(b.hx - wallT), 0, wallT, sideHz, wallCy, wallHy, b.kind + '_wall_left');
  pushBox(b.hx - wallT, 0, wallT, sideHz, wallCy, wallHy, b.kind + '_wall_right');

  // Front wall split around doorway [u - halfW, u + halfW]
  const gapMin = spec.u - spec.halfW;
  const gapMax = spec.u + spec.halfW;
  const frontV = b.hz - wallT;
  const leftSpan = gapMin - (-b.hx);
  if (leftSpan > 0.12) {
    pushBox(-b.hx + leftSpan * 0.5, frontV, leftSpan * 0.5, wallT, wallCy, wallHy, b.kind + '_wall_front_l');
  }
  const rightSpan = b.hx - gapMax;
  if (rightSpan > 0.12) {
    pushBox(gapMax + rightSpan * 0.5, frontV, rightSpan * 0.5, wallT, wallCy, wallHy, b.kind + '_wall_front_r');
  }
  // Lintel collider above doorway so tall vehicles/flyers don't pass through upper wall
  const lintelBot = groundY + spec.baseOffset + spec.height;
  if (top > lintelBot + 0.15) {
    const lCy = (lintelBot + top) * 0.5;
    const lHy = (top - lintelBot) * 0.5;
    pushBox(spec.u, frontV, spec.halfW, wallT, lCy, lHy, b.kind + '_lintel');
  }
  return out;
}
