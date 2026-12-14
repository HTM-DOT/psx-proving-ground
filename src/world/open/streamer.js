import { buildChunk, disposeChunk } from './chunk_mesh.js';
import { streetscape, PROP_SIZE } from './streetscape.js';
import { ROAD_LIFT } from './bucket.js';

// Streams open-world chunks around the player (two LOD rings) and keeps the physics
// collider list limited to buildings near the player.

const SIZE = 256;
const HALF_CHUNKS = 18; // ±4500 m
const COLLIDER_RADIUS = 480;
const FAR_QUERY_RADIUS = 56;
const COLLIDER_REFILL = 48;
const SOLID_PROPS = {
  container: { hx: 6, hz: 1.3, h: 2.8 },
  crane: { hx: 4.6, hz: 4.6, h: 26 },
  sign: { hx: 0.25, hz: 0.25, h: 5.5 },
};
const SHADOW_RADIUS_SQ = 160 * 160;
const FAR_REBUILD_DIST_SQ = 16 * 16;
const STREET_RADIUS = 150; // street furniture and parked cars: only near the player
const NOT_IN_THE_WAY = { manhole: 1, ac: 1 };

const nowMs = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());
const COLLIDER_RADIUS_SQ = COLLIDER_RADIUS * COLLIDER_RADIUS;

/**
 * @param {any} region @param {import('three').Object3D} parent @param {any} mats
 * @param {{lod0Radius?: number, lod1Radius?: number, buildsPerUpdate?: number}} [opts]
 */
export function createStreamer(region, parent, mats, opts = {}) {
  const lod0 = opts.lod0Radius || 380;
  const lod1 = opts.lod1Radius || 1040;
  const perUpdate = opts.buildsPerUpdate || 2;
  const LOD0_HYST = 48;
  const loaded = new Map(); // intKey -> {cx, cz, lod, group, shadowCasters, casting}
  const colliders = [];
  const colliderPool = [];
  let lastFill = null;
  let lastFarX = Infinity;
  let lastFarZ = Infinity;
  const H = region.ground.sampleHeight;
  const chunkKey = (cx, cz) => ((cx + 64) << 8) | (cz + 64);
  const wanted = new Map();
  const entryPool = [];
  const todo = [];
  const dropKeys = [];
  const farColliders = [];
  const farPool = [];
  function pushCollider(cx, cz, cy, hy, hx, hz, yaw, solid, label) {
    const idx = colliders.length;
    let obj = colliderPool[idx];
    if (!obj) { obj = { cx: 0, cz: 0, cy: 0, hy: 0, hx: 0, hz: 0, yaw: 0, solid: true, label: '' }; colliderPool[idx] = obj; }
    obj.cx = cx; obj.cz = cz; obj.cy = cy; obj.hy = hy; obj.hx = hx; obj.hz = hz; obj.yaw = yaw; obj.solid = solid; obj.label = label;
    colliders.push(obj);
  }
  function pushFar(cx, cz, cy, hy, hx, hz, yaw, solid, label) {
    const idx = farColliders.length;
    let obj = farPool[idx];
    if (!obj) { obj = { cx: 0, cz: 0, cy: 0, hy: 0, hx: 0, hz: 0, yaw: 0, solid: true, label: '' }; farPool[idx] = obj; }
    obj.cx = cx; obj.cz = cz; obj.cy = cy; obj.hy = hy; obj.hx = hx; obj.hz = hz; obj.yaw = yaw; obj.solid = solid; obj.label = label;
    farColliders.push(obj);
  }
  function collidersNear(x, z) {
    if (lastFill && Math.hypot(x - lastFill.x, z - lastFill.z) < COLLIDER_RADIUS - 36) return colliders;
    const fdx = x - lastFarX, fdz = z - lastFarZ;
    if (fdx * fdx + fdz * fdz <= FAR_REBUILD_DIST_SQ) return farColliders;
    lastFarX = x;
    lastFarZ = z;
    farColliders.length = 0;
    const cx0 = Math.floor((x - FAR_QUERY_RADIUS) / SIZE);
    const cx1 = Math.floor((x + FAR_QUERY_RADIUS) / SIZE);
    const cz0 = Math.floor((z - FAR_QUERY_RADIUS) / SIZE);
    const cz1 = Math.floor((z + FAR_QUERY_RADIUS) / SIZE);
    for (let cx = cx0; cx <= cx1; cx++) for (let cz = cz0; cz <= cz1; cz++) {
      const c = region.lots.get(cx, cz);
      if (!c) continue;
      for (let i = 0; i < c.buildings.length; i++) {
        const b = c.buildings[i];
        if (Math.abs(b.x - x) > FAR_QUERY_RADIUS + b.hx + b.hz || Math.abs(b.z - z) > FAR_QUERY_RADIUS + b.hx + b.hz) continue;
        const ground = H(b.x, b.z);
        const base = ground - 2, top = ground + b.h + (b.kind === 'silo' ? 3 : 0);
        pushFar(b.x, b.z, (base + top) / 2, (top - base) / 2, b.hx, b.hz, -b.yaw, true, b.kind);
      }
      for (let i = 0; i < c.props.length; i++) {
        const p = c.props[i];
        const sp = SOLID_PROPS[p.kind];
        if (!sp || Math.abs(p.x - x) > FAR_QUERY_RADIUS || Math.abs(p.z - z) > FAR_QUERY_RADIUS) continue;
        const ground = H(p.x, p.z);
        pushFar(p.x, p.z, ground + sp.h / 2, sp.h / 2, sp.hx, sp.hz, -(p.yaw || 0), true, p.kind);
      }
    }
    return farColliders;
  }

  function refillColliders(x, z) {
    colliders.length = 0;
    const r = Math.ceil(COLLIDER_RADIUS / SIZE);
    const pcx = Math.floor(x / SIZE), pcz = Math.floor(z / SIZE);
    for (let cx = pcx - r; cx <= pcx + r; cx++) for (let cz = pcz - r; cz <= pcz + r; cz++) {
      const c = region.lots.get(cx, cz);
      if (!c) continue;
      for (let i = 0; i < c.buildings.length; i++) {
        const b = c.buildings[i];
        const dx = b.x - x, dz = b.z - z;
        if (dx * dx + dz * dz > COLLIDER_RADIUS_SQ) continue;
        const ground = H(b.x, b.z);
        const base = ground - 2, top = ground + b.h + (b.kind === 'silo' ? 3 : 0);
        pushCollider(b.x, b.z, (base + top) / 2, (top - base) / 2, b.hx, b.hz, -b.yaw, true, b.kind);
      }
      for (let i = 0; i < c.props.length; i++) {
        const p = c.props[i];
        const sp = SOLID_PROPS[p.kind];
        if (!sp) continue;
        const dx = p.x - x, dz = p.z - z;
        if (dx * dx + dz * dz > COLLIDER_RADIUS_SQ) continue;
        const ground = H(p.x, p.z);
        pushCollider(p.x, p.z, ground + sp.h / 2, sp.h / 2, sp.hx, sp.hz, -(p.yaw || 0), true, p.kind);
      }
    }
    // street furniture: solid things stop cars too, the rest (benches, bins) only people
    if (region.roads && region.roads.nodes && region.roads.settlements) {
      const S = streetscape(region), rs = Math.ceil(STREET_RADIUS / SIZE);
      for (let cx = pcx - rs; cx <= pcx + rs; cx++) for (let cz = pcz - rs; cz <= pcz + rs; cz++) {
        const ch = S.chunk(cx, cz);
        for (let i = 0; i < ch.props.length; i++) {
          const p = ch.props[i];
          if (NOT_IN_THE_WAY[p.kind] || Math.abs(p.x - x) > STREET_RADIUS || Math.abs(p.z - z) > STREET_RADIUS) continue;
          const sz = PROP_SIZE[p.kind] || { r: 0.4 };
          const h = sz.h || 1.0, gy = H(p.x, p.z) + ROAD_LIFT;
          const hx = sz.r != null ? sz.r * (p.s || 1) : sz.hx, hz = sz.r != null ? hx : sz.hz;
          pushCollider(p.x, p.z, gy + h / 2, h / 2, hx, hz, -(p.yaw || 0), !!sz.solid, p.kind);
        }
        for (let i = 0; i < ch.parked.length; i++) {
          const c = ch.parked[i];
          if (Math.abs(c.x - x) > STREET_RADIUS || Math.abs(c.z - z) > STREET_RADIUS) continue;
          const sz = PROP_SIZE.parked, gy = H(c.x, c.z);
          pushCollider(c.x, c.z, gy + sz.h / 2, sz.h / 2, sz.hx, sz.hz, c.yaw, true, 'parked');
        }
      }
    }
    if (!lastFill) lastFill = { x, z };
    else { lastFill.x = x; lastFill.z = z; }
  }

  function update(x, z, heading) {
    if (!lastFill || Math.hypot(x - lastFill.x, z - lastFill.z) > COLLIDER_REFILL) refillColliders(x, z);
    const fx = -Math.sin(heading || 0), fz = -Math.cos(heading || 0); // cars face -Z at yaw 0
    wanted.clear();
    let poolIdx = 0;
    const r = Math.ceil(lod1 / SIZE);
    const pcx = Math.floor(x / SIZE), pcz = Math.floor(z / SIZE);
    for (let cx = pcx - r; cx <= pcx + r; cx++) for (let cz = pcz - r; cz <= pcz + r; cz++) {
      if (cx < -HALF_CHUNKS || cz < -HALF_CHUNKS || cx >= HALF_CHUNKS || cz >= HALF_CHUNKS) continue;
      const dx = (cx + 0.5) * SIZE - x, dz = (cz + 0.5) * SIZE - z;
      const d = Math.hypot(dx, dz);
      if (d > lod1) continue;
      const ahead = d > 1 && (dx * fx + dz * fz) / d > 0.5;
      let e = entryPool[poolIdx];
      if (!e) { e = { key: 0, cx: 0, cz: 0, lod: 0, score: 0, dist: 0 }; entryPool[poolIdx] = e; }
      poolIdx++;
      const k = chunkKey(cx, cz);
      const prev = loaded.get(k);
      const nextLod = prev
        ? (prev.lod === 0 ? (d < lod0 + LOD0_HYST ? 0 : 1) : (d < lod0 - LOD0_HYST ? 0 : 1))
        : (d < lod0 ? 0 : 1);
      e.key = k; e.cx = cx; e.cz = cz; e.lod = nextLod; e.dist = d; e.score = d - (ahead ? 150 : 0);
      wanted.set(k, e);
    }
    // drop chunks well outside the far ring
    dropKeys.length = 0;
    for (const [k, v] of loaded) {
      if (wanted.has(k)) continue;
      if (Math.hypot((v.cx + 0.5) * SIZE - x, (v.cz + 0.5) * SIZE - z) < lod1 + SIZE / 2) continue;
      parent.remove(v.group);
      disposeChunk(v.group);
      dropKeys.push(k);
    }
    for (let i = 0; i < dropKeys.length; i++) loaded.delete(dropKeys[i]);
    todo.length = 0;
    let hasNearMissing = false;
    for (const w of wanted.values()) {
      const have = loaded.get(w.key);
      if (!have || have.lod !== w.lod) {
        todo.push(w);
        if (!have && w.dist < 550) hasNearMissing = true;
      }
    }
    if (todo.length > 1) todo.sort((a, b) => a.score - b.score);
    // Strict chunk-build pacing: at most 1 LOD0 chunk per frame when near chunks are missing,
    // and at most 1 chunk per frame during steady-state driving to eliminate frame-time spikes.
    const budgetMs = hasNearMissing ? 4.0 : 2.5;
    const maxBuilds = Math.min(todo.length, hasNearMissing ? Math.min(perUpdate, 2) : 1);
    const t0 = nowMs();
    let built = 0;
    let lod0Built = 0;
    for (let i = 0; i < todo.length && built < maxBuilds; i++) {
      if (built > 0 && nowMs() - t0 >= budgetMs) break;
      const w = todo[i];
      if (w.lod === 0 && lod0Built >= 1) continue;
      const group = buildChunk(region, w.cx, w.cz, w.lod, mats);
      const shadowCasters = [];
      group.traverse((o) => { if (o.castShadow) shadowCasters.push(o); });
      const old = loaded.get(w.key);
      if (old) { parent.remove(old.group); disposeChunk(old.group); }
      parent.add(group);
      loaded.set(w.key, { cx: w.cx, cz: w.cz, lod: w.lod, group, shadowCasters, casting: true });
      built++;
      if (w.lod === 0) lod0Built++;
    }
    // Dynamic shadow culling: only chunks overlapping the 70 m sun shadow frustum cast shadows
    for (const v of loaded.values()) {
      if (!v.shadowCasters.length) continue;
      const dx = (v.cx + 0.5) * SIZE - x, dz = (v.cz + 0.5) * SIZE - z;
      const shouldCast = (dx * dx + dz * dz) <= SHADOW_RADIUS_SQ;
      if (v.casting !== shouldCast) {
        v.casting = shouldCast;
        for (let i = 0; i < v.shadowCasters.length; i++) v.shadowCasters[i].castShadow = shouldCast;
      }
    }
  }

  function dispose() {
    for (const v of loaded.values()) { parent.remove(v.group); disposeChunk(v.group); }
    loaded.clear();
    colliders.length = 0;
    farColliders.length = 0;
    lastFill = null;
    lastFarX = Infinity;
    lastFarZ = Infinity;
  }

  return { colliders, collidersNear, update, loadedCount: () => loaded.size, dispose };
}
