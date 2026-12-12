import { buildChunk, disposeChunk } from './chunk_mesh.js';
import { streetscape, PROP_SIZE } from './streetscape.js';
import { ROAD_LIFT } from './bucket.js';

// Streams open-world chunks around the player (two LOD rings) and keeps the physics
// collider list limited to buildings near the player.

const SIZE = 256;
const HALF_CHUNKS = 18; // ±4500 m
const COLLIDER_RADIUS = 300;
const COLLIDER_REFILL = 48;
const SOLID_PROPS = { container: { hx: 6, hz: 1.3, h: 2.8 } };
const STREET_RADIUS = 150; // street furniture and parked cars: only near the player
const NOT_IN_THE_WAY = { manhole: 1, ac: 1 };

/**
 * @param {any} region @param {import('three').Object3D} parent @param {any} mats
 * @param {{lod0Radius?: number, lod1Radius?: number, buildsPerUpdate?: number}} [opts]
 */
export function createStreamer(region, parent, mats, opts = {}) {
  const lod0 = opts.lod0Radius || 320;
  const lod1 = opts.lod1Radius || 900;
  const perUpdate = opts.buildsPerUpdate || 2;
  const loaded = new Map(); // key -> {lod, group}
  const colliders = [];
  let lastFill = null;
  const H = region.ground.sampleHeight;

  function refillColliders(x, z) {
    colliders.length = 0;
    const r = Math.ceil(COLLIDER_RADIUS / SIZE);
    const pcx = Math.floor(x / SIZE), pcz = Math.floor(z / SIZE);
    for (let cx = pcx - r; cx <= pcx + r; cx++) for (let cz = pcz - r; cz <= pcz + r; cz++) {
      const c = region.lots.get(cx, cz);
      if (!c) continue;
      for (const b of c.buildings) {
        if (Math.hypot(b.x - x, b.z - z) > COLLIDER_RADIUS) continue;
        const ground = H(b.x, b.z);
        const base = ground - 2, top = ground + b.h + (b.kind === 'silo' ? 3 : 0);
        colliders.push({ cx: b.x, cz: b.z, cy: (base + top) / 2, hy: (top - base) / 2, hx: b.hx, hz: b.hz, yaw: -b.yaw, solid: true, label: b.kind });
      }
      for (const p of c.props) {
        const sp = SOLID_PROPS[p.kind];
        if (!sp || Math.hypot(p.x - x, p.z - z) > COLLIDER_RADIUS) continue;
        const ground = H(p.x, p.z);
        colliders.push({ cx: p.x, cz: p.z, cy: ground + sp.h / 2, hy: sp.h / 2, hx: sp.hx, hz: sp.hz, yaw: -p.yaw, solid: true, label: p.kind });
      }
    }
    // street furniture: solid things stop cars too, the rest (benches, bins) only people
    if (region.roads && region.roads.nodes && region.roads.settlements) {
      const S = streetscape(region), rs = Math.ceil(STREET_RADIUS / SIZE);
      for (let cx = pcx - rs; cx <= pcx + rs; cx++) for (let cz = pcz - rs; cz <= pcz + rs; cz++) {
        const ch = S.chunk(cx, cz);
        for (const p of ch.props) {
          if (NOT_IN_THE_WAY[p.kind] || Math.abs(p.x - x) > STREET_RADIUS || Math.abs(p.z - z) > STREET_RADIUS) continue;
          const sz = PROP_SIZE[p.kind] || { r: 0.4 };
          const h = sz.h || 1.0, gy = H(p.x, p.z) + ROAD_LIFT;
          const hx = sz.r != null ? sz.r * (p.s || 1) : sz.hx, hz = sz.r != null ? hx : sz.hz;
          colliders.push({ cx: p.x, cz: p.z, cy: gy + h / 2, hy: h / 2, hx, hz, yaw: -(p.yaw || 0), solid: !!sz.solid, label: p.kind });
        }
        for (const c of ch.parked) {
          if (Math.abs(c.x - x) > STREET_RADIUS || Math.abs(c.z - z) > STREET_RADIUS) continue;
          const sz = PROP_SIZE.parked, gy = H(c.x, c.z);
          colliders.push({ cx: c.x, cz: c.z, cy: gy + sz.h / 2, hy: sz.h / 2, hx: sz.hx, hz: sz.hz, yaw: c.yaw, solid: true, label: 'parked' });
        }
      }
    }
    lastFill = { x, z };
  }

  function update(x, z, heading) {
    if (!lastFill || Math.hypot(x - lastFill.x, z - lastFill.z) > COLLIDER_REFILL) refillColliders(x, z);
    const fx = -Math.sin(heading || 0), fz = -Math.cos(heading || 0); // cars face -Z at yaw 0
    const wanted = new Map();
    const r = Math.ceil(lod1 / SIZE);
    const pcx = Math.floor(x / SIZE), pcz = Math.floor(z / SIZE);
    for (let cx = pcx - r; cx <= pcx + r; cx++) for (let cz = pcz - r; cz <= pcz + r; cz++) {
      if (cx < -HALF_CHUNKS || cz < -HALF_CHUNKS || cx >= HALF_CHUNKS || cz >= HALF_CHUNKS) continue;
      const dx = (cx + 0.5) * SIZE - x, dz = (cz + 0.5) * SIZE - z;
      const d = Math.hypot(dx, dz);
      if (d > lod1) continue;
      const ahead = d > 1 && (dx * fx + dz * fz) / d > 0.5;
      wanted.set(cx + ',' + cz, { cx, cz, lod: d < lod0 ? 0 : 1, score: d - (ahead ? 150 : 0) });
    }
    // drop chunks well outside the far ring
    for (const [k, v] of loaded) {
      if (wanted.has(k)) continue;
      const [cx, cz] = k.split(',').map(Number);
      if (Math.hypot((cx + 0.5) * SIZE - x, (cz + 0.5) * SIZE - z) < lod1 + SIZE / 2) continue;
      parent.remove(v.group);
      disposeChunk(v.group);
      loaded.delete(k);
    }
    const todo = [];
    for (const [k, w] of wanted) { const have = loaded.get(k); if (!have || have.lod !== w.lod) todo.push([k, w]); }
    todo.sort((a, b) => a[1].score - b[1].score);
    for (let i = 0; i < Math.min(perUpdate, todo.length); i++) {
      const [k, w] = todo[i];
      const group = buildChunk(region, w.cx, w.cz, w.lod, mats);
      const old = loaded.get(k);
      if (old) { parent.remove(old.group); disposeChunk(old.group); }
      parent.add(group);
      loaded.set(k, { lod: w.lod, group });
    }
  }

  function dispose() {
    for (const v of loaded.values()) { parent.remove(v.group); disposeChunk(v.group); }
    loaded.clear();
    colliders.length = 0;
    lastFill = null;
  }

  return { colliders, update, loadedCount: () => loaded.size, dispose };
}
