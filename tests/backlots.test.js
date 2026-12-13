import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { generateRegion } from '../src/world/open/region.js';
import { roadIndex, clearOfRoads } from '../src/world/open/lots.js';
import { streetscape, PROP_SIZE } from '../src/world/open/streetscape.js';
import { PROP_BASE } from '../src/world/open/street_kit.js';
import { buildStreetLevel } from '../src/world/open/street_mesh.js';
import { createStreamer } from '../src/world/open/streamer.js';
import { createOpenMaterials } from '../src/world/open/materials.js';
import { SHOP_HOURS } from '../src/world/open/interiors.js';

const region = generateRegion(1234, 'low');
const S = streetscape(region);
const ridx = roadIndex(region.roads);
const BACK = new Set(['bays', 'lawn', 'court', 'hoop', 'dumpster', 'pallets', 'drums', 'chainlink', 'picnic', 'stain']);
const all = [];
for (const key of region.lots.keys()) { const [cx, cz] = key.split(',').map(Number); all.push(S.chunk(cx, cz)); }
const props = all.flatMap((c) => c.props);

function inBuilding(x, z, pad) {
  const ch = region.lots.get(Math.floor(x / region.lots.size), Math.floor(z / region.lots.size));
  for (const b of ch.buildings) {
    const c = Math.cos(b.yaw), s = Math.sin(b.yaw), dx = x - b.x, dz = z - b.z;
    if (Math.abs(c * dx + s * dz) < b.hx + pad && Math.abs(-s * dx + c * dz) < b.hz + pad) return true;
  }
  return false;
}

describe('the backs of city blocks', () => {
  it('fills the city with car parks, service yards, pocket parks and courts', () => {
    expect(S.backlots.parking).toBeGreaterThan(200);
    expect(S.backlots.service).toBeGreaterThan(200);
    expect(S.backlots.green).toBeGreaterThan(50);
    expect(S.backlots.court).toBeGreaterThan(20);
    for (const k of BACK) expect(PROP_BASE[k]).toBe('ground');
    // only in the paved towns: none out in the villages or the countryside
    const paved = region.roads.settlements.filter((v) => v.kind === 'metro' || v.kind === 'port' || v.kind === 'industry');
    for (const p of props) if (BACK.has(p.kind)) expect(paved.some((v) => Math.hypot(p.x - v.x, p.z - v.z) < v.radius)).toBe(true);
  });

  it('keeps every back-lot thing off the roads and out of the buildings', () => {
    let n = 0;
    for (const p of props) {
      if (!BACK.has(p.kind) || p.kind === 'stain') continue;
      const sz = PROP_SIZE[p.kind];
      const hx = sz.r != null ? sz.r : sz.hx, hz = sz.r != null ? sz.r : sz.hz;
      expect(clearOfRoads(ridx, { x: p.x, z: p.z, hx, hz, yaw: p.yaw }, 4), p.kind + ' near a road at ' + p.x.toFixed(1) + ',' + p.z.toFixed(1)).toBe(true);
      expect(inBuilding(p.x, p.z, 0), p.kind + ' inside a building').toBe(false);
      n++;
    }
    expect(n).toBeGreaterThan(3000);
  });

  it('parks the cars in the bays, square to the row and clear of each other', () => {
    const bays = props.filter((p) => p.kind === 'bays');
    const parked = all.flatMap((c) => c.parked);
    let inBay = 0;
    for (const car of parked) {
      // a parked car inside a row of bays lines up with it (its yaw is the row's turned back)
      const row = bays.find((b) => Math.hypot(b.x - car.x, b.z - car.z) < 7);
      if (!row) continue;
      const c = Math.cos(row.yaw), s = Math.sin(row.yaw), dx = car.x - row.x, dz = car.z - row.z;
      if (Math.abs(c * dx + s * dz) > 6.6 || Math.abs(-s * dx + c * dz) > 2.6) continue;
      inBay++;
      const d = Math.abs(Math.sin(car.yaw + row.yaw));
      expect(d).toBeLessThan(0.06);
      expect(inBuilding(car.x, car.z, 0.5)).toBe(false);
    }
    expect(inBay).toBeGreaterThan(2000);
    // no two parked cars on the same spot
    const seen = new Map();
    for (const car of parked) {
      const k = Math.round(car.x) + ',' + Math.round(car.z);
      expect(seen.has(k)).toBe(false);
      seen.set(k, 1);
    }
  });

  it('paints the flat ones on the ground: nothing to bump into, but bins and fences stop you', () => {
    const mats = createOpenMaterials(null);
    const st = createStreamer(region, new THREE.Group(), mats);
    const bays = props.find((p) => p.kind === 'bays' && Math.hypot(p.x, p.z) > 500);
    const bin = props.find((p) => p.kind === 'dumpster' && Math.hypot(p.x, p.z) > 500);
    st.update(bays.x, bays.z, 0);
    expect(st.colliders.some((c) => c.label === 'bays' || c.label === 'lawn' || c.label === 'stain' || c.label === 'court')).toBe(false);
    st.update(bin.x, bin.z, 0);
    expect(st.colliders.some((c) => c.solid && c.label === 'dumpster' && Math.hypot(c.cx - bin.x, c.cz - bin.z) < 0.01)).toBe(true);
    st.dispose();
    mats.dispose();
  });

  it('tells each shop window its opening hours, so it lights only while the shop is open', () => {
    const mats = createOpenMaterials(null);
    const shop = S.doors.find((d) => d.use === 'shop' && d.shop.type === 'bar');
    const g = new THREE.Group();
    buildStreetLevel(region, Math.floor(shop.x / region.lots.size), Math.floor(shop.z / region.lots.size), 0, mats, g);
    const fronts = g.getObjectByName('storefronts');
    const h = fronts.geometry.attributes.hours;
    expect(h.count).toBe(fronts.geometry.attributes.position.count);
    const seen = new Set();
    for (let k = 0; k < h.count; k++) seen.add(h.getX(k) + '-' + h.getY(k));
    expect(seen.has(SHOP_HOURS.bar.join('-'))).toBe(true);
    g.traverse((o) => { if (o.geometry) o.geometry.dispose(); });
    mats.dispose();
  });

  it('answers the road test the same with its quick reject as without', () => {
    // the slow sampled test, as it was, on a thousand boxes round the city
    const slow = (b, margin) => {
      const c = Math.cos(-(b.yaw || 0)), s = Math.sin(-(b.yaw || 0));
      for (const list of ridx.values()) for (const g of list) {
        const len = Math.hypot(g.bx - g.ax, g.bz - g.az), n = Math.max(1, Math.ceil(len / 2));
        for (let i = 0; i <= n; i++) {
          const px = g.ax + (g.bx - g.ax) * i / n - b.x, pz = g.az + (g.bz - g.az) * i / n - b.z;
          const lx = Math.abs(c * px - s * pz) - b.hx, lz = Math.abs(s * px + c * pz) - b.hz;
          if (Math.hypot(Math.max(lx, 0), Math.max(lz, 0)) < g.hw + margin) return false;
        }
      }
      return true;
    };
    let x = 12345;
    const rnd = () => ((x = (x * 1103515245 + 12345) % 2147483648) / 2147483648);
    let agree = 0;
    for (let k = 0; k < 400; k++) {
      const b = { x: (rnd() - 0.5) * 1600, z: (rnd() - 0.5) * 1600, hx: 0.3 + rnd() * 7, hz: 0.3 + rnd() * 4, yaw: rnd() * 6 };
      const m = rnd() * 7;
      if (clearOfRoads(ridx, b, m) === slow(b, m)) agree++;
    }
    expect(agree).toBe(400);
  });
});
