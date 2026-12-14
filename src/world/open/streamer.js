import { buildChunk, disposeChunk } from './chunk_mesh.js';
import { streetscape, PROP_SIZE } from './streetscape.js';
import { ROAD_LIFT } from './bucket.js';

// Streams open-world chunks around the player across 3 LOD rings (LOD0 / LOD1 / LOD2)
// with asymmetric ±24 m hysteresis, frustum-prioritized 3.5 ms frame budgeting,
// zero-leak disposal, and physics colliders near the player.

const SIZE = 256;
const HALF_CHUNKS = 18; // ±4500 m
const COLLIDER_RADIUS = 480;
const FAR_QUERY_RADIUS = 56;
const COLLIDER_REFILL = 48;
const SOLID_PROPS = {
  container: { hx: 6, hz: 1.3, h: 2.8 },
  sign: { hx: 0.25, hz: 0.25, h: 5.5 },
  silo: { hx: 3.2, hz: 3.2, h: 16.0 },
  tank: { hx: 4.5, hz: 4.5, h: 7.5 },
  chimney: { hx: 1.4, hz: 1.4, h: 24.0 },
};
const DEFAULT_SHADOW_FRUSTUM_RADIUS = 140;
const DEFAULT_MAX_SHADOW_THROW = 60;
const SHADOW_HYSTERESIS = 24;
const LOD_HYSTERESIS = 24; // PROP-48: ±24 m (48 m deadband) around each LOD ring boundary

/** Exact squared distance from point (sx, sz) to chunk AABB [cx*SIZE, (cx+1)*SIZE] x [cz*SIZE, (cz+1)*SIZE]. */
export function chunkAABBShadowDistSq(cx, cz, sx, sz, size = SIZE) {
  const x0 = cx * size, x1 = x0 + size;
  const z0 = cz * size, z1 = z0 + size;
  const dx = Math.max(0, Math.max(x0 - sx, sx - x1));
  const dz = Math.max(0, Math.max(z0 - sz, sz - z1));
  return dx * dx + dz * dz;
}

/**
 * PROP-47 & PROP-48: 3-tier LOD selection with asymmetric ±24 m hysteresis deadband.
 * promote < R - hyst, demote > R + hyst.
 * @param {number} dist distance from player to chunk center
 * @param {0|1|2|null|undefined} prevLod previously loaded LOD (or null/undefined)
 * @param {number} lod0 LOD0->LOD1 radius
 * @param {number} lod1 LOD1->LOD2 radius
 * @param {number} [hyst=24] half-deadband in metres
 * @returns {0|1|2}
 */
export function selectChunkLod(dist, prevLod, lod0, lod1, hyst = LOD_HYSTERESIS) {
  if (prevLod === 0) {
    if (dist <= lod0 + hyst) return 0;
    return dist <= lod1 + hyst ? 1 : 2;
  }
  if (prevLod === 1) {
    if (dist < lod0 - hyst) return 0;
    if (dist <= lod1 + hyst) return 1;
    return 2;
  }
  if (prevLod === 2) {
    if (dist < lod0 - hyst) return 0;
    if (dist < lod1 - hyst) return 1;
    return 2;
  }
  if (dist < lod0) return 0;
  if (dist < lod1) return 1;
  return 2;
}

/** PROP-54: Centralized leak-free group disposal for evicted/swapped chunks. */
export function disposeGroup(group) {
  if (!group) return;
  disposeChunk(group);
  if (typeof group.clear === 'function') group.clear();
}

const FAR_REBUILD_DIST_SQ = 16 * 16;
const STREET_RADIUS = 150; // street furniture and parked cars: only near the player
const NOT_IN_THE_WAY = { manhole: 1, ac: 1 };

const nowMs = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());
const COLLIDER_RADIUS_SQ = COLLIDER_RADIUS * COLLIDER_RADIUS;

/**
 * @param {any} region @param {import('three').Object3D} parent @param {any} mats
 * @param {{lod0Radius?: number, lod1Radius?: number, lod2Radius?: number, buildsPerUpdate?: number, budgetMs?: number, renderer?: any}} [opts]
 */
export function createStreamer(region, parent, mats, opts = {}) {
  const lod0 = opts.lod0Radius || 320;
  const lod1 = opts.lod1Radius || 640;
  const lod2 = opts.lod2Radius || Math.max(lod1 + 256, 1280);
  const perUpdate = opts.buildsPerUpdate || 4;
  const steadyBudgetMs = opts.budgetMs || 3.5;
  const rendererRef = opts.renderer || null;
  let evictionsSinceTrim = 0;

  const loaded = new Map(); // intKey -> {cx, cz, lod, group, shadowCasters, lod1Receivers, casting}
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

  // PROP-77: Structural sub-colliders by archetype (gas station canopy & 4 pillars, house porch columns/roof, crane 4 legs, watertower 4 legs)
  function emitBuildingColliders(b, ground, emit) {
    const base = ground - 2, top = ground + b.h + (b.kind === 'silo' ? 3 : 0);
    emit(b.x, b.z, (base + top) / 2, (top - base) / 2, b.hx, b.hz, -b.yaw, true, b.kind);
    if (b.kind === 'station') {
      const c = Math.cos(b.yaw), s = Math.sin(b.yaw);
      const cxS = b.x + c * (b.hx + 5), czS = b.z + s * (b.hx + 5);
      // Overhead canopy roof (drivable underneath, blocks tall jumps/roofs)
      emit(cxS, czS, ground + 4.4, 0.25, 5.0, b.hz + 2.0, -b.yaw, true, 'station_canopy');
      const pu = 3.8, pv = b.hz + 0.8;
      for (let pi = 0; pi < 4; pi++) {
        const su = (pi & 1) ? 1 : -1, sv = (pi & 2) ? 1 : -1;
        const px = cxS + c * (su * pu) - s * (sv * pv);
        const pz = czS + s * (su * pu) + c * (sv * pv);
        const pg = Math.min(ground, H(px, pz));
        emit(px, pz, pg + 2.1, 2.1, 0.28, 0.28, -b.yaw, true, 'station_pillar');
      }
    } else if (b.kind === 'house' && b.f) {
      const c = Math.cos(b.yaw), s = Math.sin(b.yaw);
      const nx = -s * b.f, nz = c * b.f;
      const fx = b.x + nx * b.hz, fz = b.z + nz * b.hz;
      const fy = ground + 0.35;
      // Overhead porch roof + 2 front columns
      emit(fx + nx * 0.8, fz + nz * 0.8, fy + 2.45, 0.12, 1.45, 0.85, -b.yaw, true, 'porch_roof');
      for (const sg of [-1, 1]) {
        const px = fx + c * sg * 1.25 + nx * 1.45;
        const pz = fz + s * sg * 1.25 + nz * 1.45;
        emit(px, pz, fy + 1.2, 1.2, 0.10, 0.10, -b.yaw, true, 'porch_column');
      }
    }
  }
  function emitPropColliders(p, ground, emit) {
    if (p.kind === 'crane') {
      // 4 individual crane legs keeping central portal drivable + overhead gantry boom
      for (let li = 0; li < 4; li++) {
        const ox = (li & 1) ? 4 : -4, oz = (li & 2) ? 4 : -4;
        const lx = p.x + ox, lz = p.z + oz;
        const lg = Math.min(ground, H(lx, lz));
        emit(lx, lz, lg + 13.0, 13.0, 0.6, 0.6, 0, true, 'crane_leg');
      }
      emit(p.x + 6, p.z, ground + 27.0, 1.0, 22.0, 1.2, 0, true, 'crane_boom');
      return;
    }
    if (p.kind === 'watertower') {
      for (let li = 0; li < 4; li++) {
        const ox = (li & 1) ? 2.2 : -2.2, oz = (li & 2) ? 2.2 : -2.2;
        const lx = p.x + ox, lz = p.z + oz;
        const lg = Math.min(ground, H(lx, lz));
        emit(lx, lz, lg + 7.25, 7.25, 0.4, 0.4, 0, true, 'watertower_leg');
      }
      emit(p.x, p.z, ground + 17.5, 3.5, 3.6, 3.6, -(p.yaw || 0), true, 'watertower_tank');
      return;
    }
    const sp = SOLID_PROPS[p.kind];
    if (!sp) return;
    emit(p.x, p.z, ground + sp.h / 2, sp.h / 2, sp.hx, sp.hz, -(p.yaw || 0), true, p.kind);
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
        if (Math.abs(b.x - x) > FAR_QUERY_RADIUS + b.hx + b.hz + 10 || Math.abs(b.z - z) > FAR_QUERY_RADIUS + b.hx + b.hz + 10) continue;
        emitBuildingColliders(b, H(b.x, b.z), pushFar);
      }
      for (let i = 0; i < c.props.length; i++) {
        const p = c.props[i];
        if (Math.abs(p.x - x) > FAR_QUERY_RADIUS + 8 || Math.abs(p.z - z) > FAR_QUERY_RADIUS + 8) continue;
        if (p.kind !== 'crane' && p.kind !== 'watertower' && !SOLID_PROPS[p.kind]) continue;
        emitPropColliders(p, H(p.x, p.z), pushFar);
      }
      if (c.trees && c.trees.length) {
        for (let i = 0; i < c.trees.length; i++) {
          const t = c.trees[i];
          if (Math.abs(t.x - x) > FAR_QUERY_RADIUS || Math.abs(t.z - z) > FAR_QUERY_RADIUS) continue;
          const tg = H(t.x, t.z);
          pushFar(t.x, t.z, tg + 2.25, 2.25, 0.35, 0.35, 0, true, 'ruralTree');
        }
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
        emitBuildingColliders(b, H(b.x, b.z), pushCollider);
      }
      for (let i = 0; i < c.props.length; i++) {
        const p = c.props[i];
        if (p.kind !== 'crane' && p.kind !== 'watertower' && !SOLID_PROPS[p.kind]) continue;
        const dx = p.x - x, dz = p.z - z;
        if (dx * dx + dz * dz > COLLIDER_RADIUS_SQ) continue;
        emitPropColliders(p, H(p.x, p.z), pushCollider);
      }
      // PROP-78: Rural tree trunk colliders (r = 0.35 m) within STREET_RADIUS = 150 m
      if (c.trees && c.trees.length) {
        const trRadSq = STREET_RADIUS * STREET_RADIUS;
        for (let i = 0; i < c.trees.length; i++) {
          const t = c.trees[i];
          const dx = t.x - x, dz = t.z - z;
          if (dx * dx + dz * dz > trRadSq) continue;
          const tg = H(t.x, t.z);
          pushCollider(t.x, t.z, tg + 2.25, 2.25, 0.35, 0.35, 0, true, 'ruralTree');
        }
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

  function evictGroup(grp) {
    parent.remove(grp);
    disposeGroup(grp);
    evictionsSinceTrim++;
    if (evictionsSinceTrim >= 16 && rendererRef && rendererRef.renderLists && typeof rendererRef.renderLists.dispose === 'function') {
      evictionsSinceTrim = 0;
      rendererRef.renderLists.dispose();
    }
  }

  function update(x, z, heading) {
    if (!lastFill || Math.hypot(x - lastFill.x, z - lastFill.z) > COLLIDER_REFILL) refillColliders(x, z);
    const fx = -Math.sin(heading || 0), fz = -Math.cos(heading || 0); // cars face -Z at yaw 0
    wanted.clear();
    let poolIdx = 0;
    const r = Math.ceil(lod2 / SIZE);
    const pcx = Math.floor(x / SIZE), pcz = Math.floor(z / SIZE);
    for (let cx = pcx - r; cx <= pcx + r; cx++) for (let cz = pcz - r; cz <= pcz + r; cz++) {
      if (cx < -HALF_CHUNKS || cz < -HALF_CHUNKS || cx >= HALF_CHUNKS || cz >= HALF_CHUNKS) continue;
      const dx = (cx + 0.5) * SIZE - x, dz = (cz + 0.5) * SIZE - z;
      const d = Math.hypot(dx, dz);
      if (d > lod2) continue;
      const dot = d > 1 ? (dx * fx + dz * fz) / d : 0;
      let e = entryPool[poolIdx];
      if (!e) { e = { key: 0, cx: 0, cz: 0, lod: 0, score: 0, dist: 0 }; entryPool[poolIdx] = e; }
      poolIdx++;
      const k = chunkKey(cx, cz);
      const prev = loaded.get(k);
      const nextLod = selectChunkLod(d, prev ? prev.lod : null, lod0, lod1, LOD_HYSTERESIS);
      // PROP-50: Frustum/heading-prioritized score: dist - dot(dir, camFwd) * 200
      e.key = k; e.cx = cx; e.cz = cz; e.lod = nextLod; e.dist = d; e.score = d - dot * 200;
      wanted.set(k, e);
    }
    // Drop chunks well outside the outer LOD2 ring
    dropKeys.length = 0;
    for (const [k, v] of loaded) {
      if (wanted.has(k)) continue;
      if (Math.hypot((v.cx + 0.5) * SIZE - x, (v.cz + 0.5) * SIZE - z) < lod2 + SIZE * 0.5) continue;
      evictGroup(v.group);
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

    // PROP-50: Dynamic ms budget (3.5 ms steady-state, 4.5 ms when near chunks are missing)
    // Replaces rigid 1-chunk/frame cap so fast LOD1/LOD2 chunks keep up with 160+ km/h highway driving
    // while capping LOD0 builds to 1/frame to eliminate frame-time stalls.
    const budgetMs = hasNearMissing ? Math.max(steadyBudgetMs, 4.5) : steadyBudgetMs;
    const maxBuilds = Math.min(todo.length, hasNearMissing ? Math.max(perUpdate, 4) : perUpdate);
    const t0 = nowMs();
    let built = 0;
    let lod0Built = 0;
    for (let i = 0; i < todo.length && built < maxBuilds; i++) {
      if (built > 0 && nowMs() - t0 >= budgetMs) break;
      const w = todo[i];
      if (w.lod === 0 && lod0Built >= 1) continue;
      const group = buildChunk(region, w.cx, w.cz, w.lod, mats);
      const shadowCasters = [];
      const lod1Receivers = [];
      if (w.lod <= 1) {
        group.traverse((o) => {
          if (o.castShadow) shadowCasters.push(o);
          if (w.lod === 1 && o.receiveShadow) lod1Receivers.push(o);
        });
      }
      const old = loaded.get(w.key);
      if (old) evictGroup(old.group);
      parent.add(group);
      loaded.set(w.key, { cx: w.cx, cz: w.cz, lod: w.lod, group, shadowCasters, lod1Receivers, casting: true });
      built++;
      if (w.lod === 0) lod0Built++;
    }

    // PROP-24: Exact chunk AABB vs shadow frustum + solar throw with ±24 m hysteresis (eliminates border blink)
    const sceneRoot = parent && parent.parent && parent.parent.userData ? parent.parent.userData : null;
    const sf = sceneRoot && sceneRoot.shadowFocus ? sceneRoot.shadowFocus : null;
    const sx = sf ? sf.x : (x + fx * (DEFAULT_SHADOW_FRUSTUM_RADIUS * 0.55));
    const sz = sf ? sf.z : (z + fz * (DEFAULT_SHADOW_FRUSTUM_RADIUS * 0.55));
    const frustumR = sf && sf.radius > 0 ? sf.radius : DEFAULT_SHADOW_FRUSTUM_RADIUS;
    const throwR = sf && sf.maxShadowThrow > 0 ? sf.maxShadowThrow : DEFAULT_MAX_SHADOW_THROW;
    const rOn = frustumR + throwR;
    const rOff = rOn + SHADOW_HYSTERESIS;
    const rOnSq = rOn * rOn;
    const rOffSq = rOff * rOff;
    for (const v of loaded.values()) {
      if (!v.shadowCasters.length && !v.lod1Receivers.length) continue;
      const d2 = chunkAABBShadowDistSq(v.cx, v.cz, sx, sz, SIZE);
      const shouldCast = v.casting ? (d2 <= rOffSq) : (d2 <= rOnSq);
      if (v.casting !== shouldCast) {
        v.casting = shouldCast;
        for (let i = 0; i < v.shadowCasters.length; i++) v.shadowCasters[i].castShadow = shouldCast;
        for (let i = 0; i < v.lod1Receivers.length; i++) v.lod1Receivers[i].receiveShadow = shouldCast;
      }
    }
  }

  function dispose() {
    for (const v of loaded.values()) {
      parent.remove(v.group);
      disposeGroup(v.group);
    }
    loaded.clear();
    colliders.length = 0;
    farColliders.length = 0;
    lastFill = null;
    lastFarX = Infinity;
    lastFarZ = Infinity;
    if (rendererRef && rendererRef.renderLists && typeof rendererRef.renderLists.dispose === 'function') {
      rendererRef.renderLists.dispose();
    }
  }

  return {
    colliders,
    collidersNear,
    update,
    loadedCount: () => loaded.size,
    radii: { lod0, lod1, lod2, guaranteedEdge: lod2 - SIZE },
    dispose,
  };
}
