import { buildChunk, disposeChunk, beginChunkFade, setChunkFade, finishChunkFade } from './chunk_mesh.js';
import { streetscape, PROP_SIZE } from './streetscape.js';
import { ROAD_LIFT } from './bucket.js';

// Streams open-world chunks around the player across 3 LOD rings (LOD0 / LOD1 / LOD2)
// with asymmetric ±24 m hysteresis, frustum-prioritized strict frame budgeting,
// incremental per-chunk collider caching, zero-leak disposal, and physics colliders near the player.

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
const DEFAULT_PROP_SIZE = { r: 0.4 };
const DEFAULT_SHADOW_FRUSTUM_RADIUS = 140;
const DEFAULT_MAX_SHADOW_THROW = 60;
const SHADOW_HYSTERESIS = 24;
const LOD_HYSTERESIS = 24; // PROP-48: ±24 m (48 m deadband) around each LOD ring boundary
const MAX_FRAME_BUDGET_MS = 5.0; // PROP-095: strict ceiling per frame
const COLLIDER_CACHE_MAX = 128;
const FADE_DURATION_MS = 350;  // PROP-101: 350 ms Bayer dither fade-in / cross-fade
const LOOKAHEAD_SEC = 2.5;     // PROP-100: velocity-based streaming lookahead horizon
const LOOKAHEAD_MAX_M = 180;   // PROP-100: clamp lookahead shift <= 180 m
const ADAPT_HYSTERESIS_MS = 3000; // PROP-100: 3 s hysteresis before changing adaptive LoD tier

/** PROP-096: Packed integer chunk key (eliminates string template allocation in hot Maps/Sets). */
export function chunkKey(cx, cz) {
  return ((cx + 64) << 8) | (cz + 64);
}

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
const STREET_RADIUS_SQ = STREET_RADIUS * STREET_RADIUS;
const NOT_IN_THE_WAY = { manhole: 1, ac: 1 };

const nowMs = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());
const COLLIDER_RADIUS_SQ = COLLIDER_RADIUS * COLLIDER_RADIUS;
const cmpTodoScore = (a, b) => a.score - b.score;

function collectShadowLists(group, lod, shadowCasters, lod1Receivers) {
  const stack = [group];
  while (stack.length > 0) {
    const o = stack.pop();
    if (o.castShadow) shadowCasters.push(o);
    if (lod === 1 && o.receiveShadow) lod1Receivers.push(o);
    const ch = o.children;
    if (ch && ch.length) {
      for (let i = 0; i < ch.length; i++) stack.push(ch[i]);
    }
  }
}

/**
 * @param {any} region @param {import('three').Object3D} parent @param {any} mats
 * @param {{lod0Radius?: number, lod1Radius?: number, lod2Radius?: number, buildsPerUpdate?: number, budgetMs?: number, renderer?: any}} [opts]
 */
export function createStreamer(region, parent, mats, opts = {}) {
  const lod0 = opts.lod0Radius || 320;
  const lod1 = opts.lod1Radius || 640;
  const lod2 = opts.lod2Radius || Math.max(lod1 + 256, 1280);
  const perUpdate = opts.buildsPerUpdate || 4;
  const steadyBudgetMs = Math.min(MAX_FRAME_BUDGET_MS, Math.max(1.0, opts.budgetMs || 3.5));
  const rendererRef = opts.renderer || null;

  // PROP-100: EMA frame-time adaptive LoD & velocity lookahead state
  let emaFrameMs = 16.6;
  let lastFrameNow = 0;
  let highLoadMs = 0;
  let lowLoadMs = 0;
  let lodAdaptTier = 0; // 0 = full, 1 = throttled
  let effLod0 = lod0;
  let effLod1 = lod1;
  let effPerUpdate = perUpdate;
  let effSteadyBudgetMs = steadyBudgetMs;
  let prevPlayerX = null;
  let prevPlayerZ = null;
  let velX = 0;
  let velZ = 0;
  const radiiState = { lod0, lod1, lod2, guaranteedEdge: lod2 - SIZE };

  const loaded = new Map(); // intKey -> {cx, cz, lod, group, shadowCasters, lod1Receivers, casting, fadeStartMs}
  const fadingOut = [];     // PROP-101: old LOD groups retained during 350 ms Bayer cross-fade
  const chunkColliders = new Map(); // intKey -> { macro: Collider[], trees: Collider[], street: Collider[] | null }
  const colliders = [];
  let lastFill = null;
  let lastFarX = Infinity;
  let lastFarZ = Infinity;
  const H = region.ground.sampleHeight;
  const hasStreetscape = Boolean(region.roads && region.roads.nodes && region.roads.settlements);
  let streetscapeCache = null;

  const wanted = new Map();
  const entryPool = [];
  const todo = [];
  const dropKeys = [];
  const farColliders = [];

  function makeCollider(cx, cz, cy, hy, hx, hz, yaw, solid, label) {
    return { cx, cz, cy, hy, hx, hz, yaw, solid, label };
  }

  // PROP-77: Structural sub-colliders by archetype (gas station canopy & 4 pillars, house porch columns/roof, crane 4 legs, watertower 4 legs)
  function appendBuildingColliders(b, ground, out) {
    const base = ground - 2, top = ground + b.h + (b.kind === 'silo' ? 3 : 0);
    out.push(makeCollider(b.x, b.z, (base + top) / 2, (top - base) / 2, b.hx, b.hz, -b.yaw, true, b.kind));
    if (b.kind === 'station') {
      const c = Math.cos(b.yaw), s = Math.sin(b.yaw);
      const cxS = b.x + c * (b.hx + 5), czS = b.z + s * (b.hx + 5);
      // Overhead canopy roof (drivable underneath, blocks tall jumps/roofs)
      out.push(makeCollider(cxS, czS, ground + 4.4, 0.25, 5.0, b.hz + 2.0, -b.yaw, true, 'station_canopy'));
      const pu = 3.8, pv = b.hz + 0.8;
      for (let pi = 0; pi < 4; pi++) {
        const su = (pi & 1) ? 1 : -1, sv = (pi & 2) ? 1 : -1;
        const px = cxS + c * (su * pu) - s * (sv * pv);
        const pz = czS + s * (su * pu) + c * (sv * pv);
        const pg = Math.min(ground, H(px, pz));
        out.push(makeCollider(px, pz, pg + 2.1, 2.1, 0.28, 0.28, -b.yaw, true, 'station_pillar'));
      }
    } else if (b.kind === 'house' && b.f) {
      const c = Math.cos(b.yaw), s = Math.sin(b.yaw);
      const nx = -s * b.f, nz = c * b.f;
      const fx = b.x + nx * b.hz, fz = b.z + nz * b.hz;
      const fy = ground + 0.35;
      // Overhead porch roof + 2 front columns (zero array literal allocation)
      out.push(makeCollider(fx + nx * 0.8, fz + nz * 0.8, fy + 2.45, 0.12, 1.45, 0.85, -b.yaw, true, 'porch_roof'));
      for (let si = 0; si < 2; si++) {
        const sg = si === 0 ? -1 : 1;
        const px = fx + c * sg * 1.25 + nx * 1.45;
        const pz = fz + s * sg * 1.25 + nz * 1.45;
        out.push(makeCollider(px, pz, fy + 1.2, 1.2, 0.10, 0.10, -b.yaw, true, 'porch_column'));
      }
    }
  }

  function appendPropColliders(p, ground, out) {
    if (p.kind === 'crane') {
      // 4 individual crane legs keeping central portal drivable + overhead gantry boom
      for (let li = 0; li < 4; li++) {
        const ox = (li & 1) ? 4 : -4, oz = (li & 2) ? 4 : -4;
        const lx = p.x + ox, lz = p.z + oz;
        const lg = Math.min(ground, H(lx, lz));
        out.push(makeCollider(lx, lz, lg + 13.0, 13.0, 0.6, 0.6, 0, true, 'crane_leg'));
      }
      out.push(makeCollider(p.x + 6, p.z, ground + 27.0, 1.0, 22.0, 1.2, 0, true, 'crane_boom'));
      return;
    }
    if (p.kind === 'watertower') {
      for (let li = 0; li < 4; li++) {
        const ox = (li & 1) ? 2.2 : -2.2, oz = (li & 2) ? 2.2 : -2.2;
        const lx = p.x + ox, lz = p.z + oz;
        const lg = Math.min(ground, H(lx, lz));
        out.push(makeCollider(lx, lz, lg + 7.25, 7.25, 0.4, 0.4, 0, true, 'watertower_leg'));
      }
      out.push(makeCollider(p.x, p.z, ground + 17.5, 3.5, 3.6, 3.6, -(p.yaw || 0), true, 'watertower_tank'));
      return;
    }
    const sp = SOLID_PROPS[p.kind];
    if (!sp) return;
    out.push(makeCollider(p.x, p.z, ground + sp.h / 2, sp.h / 2, sp.hx, sp.hz, -(p.yaw || 0), true, p.kind));
  }

  /** PROP-096: Incremental per-chunk collider cache keyed by packed int chunkKey(cx, cz). */
  function getChunkColliders(cx, cz, needStreet) {
    const key = chunkKey(cx, cz);
    let entry = chunkColliders.get(key);
    if (!entry) {
      const macro = [];
      const trees = [];
      const c = region.lots.get(cx, cz);
      if (c) {
        for (let i = 0; i < c.buildings.length; i++) {
          const b = c.buildings[i];
          appendBuildingColliders(b, H(b.x, b.z), macro);
        }
        for (let i = 0; i < c.props.length; i++) {
          const p = c.props[i];
          if (p.kind !== 'crane' && p.kind !== 'watertower' && !SOLID_PROPS[p.kind]) continue;
          appendPropColliders(p, H(p.x, p.z), macro);
        }
        if (c.trees && c.trees.length) {
          for (let i = 0; i < c.trees.length; i++) {
            const t = c.trees[i];
            const tg = H(t.x, t.z);
            trees.push(makeCollider(t.x, t.z, tg + 2.25, 2.25, 0.35, 0.35, 0, true, 'ruralTree'));
          }
        }
      }
      entry = { macro, trees, street: null };
      if (chunkColliders.size >= COLLIDER_CACHE_MAX) {
        const oldestKey = chunkColliders.keys().next().value;
        if (oldestKey !== undefined) chunkColliders.delete(oldestKey);
      }
      chunkColliders.set(key, entry);
    }
    if (needStreet && entry.street === null) {
      const street = [];
      if (hasStreetscape) {
        if (!streetscapeCache) streetscapeCache = streetscape(region);
        const ch = streetscapeCache.chunk(cx, cz);
        for (let i = 0; i < ch.props.length; i++) {
          const p = ch.props[i];
          if (NOT_IN_THE_WAY[p.kind]) continue;
          const sz = PROP_SIZE[p.kind] || DEFAULT_PROP_SIZE;
          const h = sz.h || 1.0, gy = H(p.x, p.z) + ROAD_LIFT;
          const hx = sz.r != null ? sz.r * (p.s || 1) : sz.hx, hz = sz.r != null ? hx : sz.hz;
          street.push(makeCollider(p.x, p.z, gy + h / 2, h / 2, hx, hz, -(p.yaw || 0), !!sz.solid, p.kind));
        }
        const parkedSz = PROP_SIZE.parked;
        for (let i = 0; i < ch.parked.length; i++) {
          const pc = ch.parked[i];
          const gy = H(pc.x, pc.z);
          street.push(makeCollider(pc.x, pc.z, gy + parkedSz.h / 2, parkedSz.h / 2, parkedSz.hx, parkedSz.hz, pc.yaw, true, 'parked'));
        }
      }
      entry.street = street;
    }
    return entry;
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
      const entry = getChunkColliders(cx, cz, false);
      const macro = entry.macro;
      for (let i = 0; i < macro.length; i++) {
        const col = macro[i];
        const pad = FAR_QUERY_RADIUS + col.hx + col.hz + 10;
        if (Math.abs(col.cx - x) > pad || Math.abs(col.cz - z) > pad) continue;
        farColliders.push(col);
      }
      const trees = entry.trees;
      for (let i = 0; i < trees.length; i++) {
        const col = trees[i];
        if (Math.abs(col.cx - x) > FAR_QUERY_RADIUS || Math.abs(col.cz - z) > FAR_QUERY_RADIUS) continue;
        farColliders.push(col);
      }
    }
    return farColliders;
  }

  function refillColliders(x, z) {
    colliders.length = 0;
    const r = Math.ceil(COLLIDER_RADIUS / SIZE);
    const rs = Math.ceil(STREET_RADIUS / SIZE);
    const pcx = Math.floor(x / SIZE), pcz = Math.floor(z / SIZE);
    for (let cx = pcx - r; cx <= pcx + r; cx++) for (let cz = pcz - r; cz <= pcz + r; cz++) {
      const inStreetRange = Math.abs(cx - pcx) <= rs && Math.abs(cz - pcz) <= rs;
      const entry = getChunkColliders(cx, cz, inStreetRange);
      const macro = entry.macro;
      for (let i = 0; i < macro.length; i++) {
        const col = macro[i];
        const dx = col.cx - x, dz = col.cz - z;
        if (dx * dx + dz * dz > COLLIDER_RADIUS_SQ) continue;
        colliders.push(col);
      }
      if (inStreetRange) {
        const trees = entry.trees;
        for (let i = 0; i < trees.length; i++) {
          const col = trees[i];
          const dx = col.cx - x, dz = col.cz - z;
          if (dx * dx + dz * dz > STREET_RADIUS_SQ) continue;
          colliders.push(col);
        }
        const street = entry.street;
        if (street) {
          for (let i = 0; i < street.length; i++) {
            const col = street[i];
            if (Math.abs(col.cx - x) > STREET_RADIUS || Math.abs(col.cz - z) > STREET_RADIUS) continue;
            colliders.push(col);
          }
        }
      }
    }
    if (!lastFill) lastFill = { x, z };
    else { lastFill.x = x; lastFill.z = z; }
  }

  // PROP-097: Dispose only evicted chunk geometry/owned resources — never call renderer.renderLists.dispose() mid-drive
  function evictGroup(grp) {
    parent.remove(grp);
    disposeGroup(grp);
  }

  function update(x, z, heading) {
    const frameStart = nowMs();
    // PROP-100: EMA frame-time adaptive LoD with 3 s hysteresis + velocity lookahead
    let dtMs = 16.6;
    if (lastFrameNow > 0) {
      dtMs = Math.min(100, Math.max(1, frameStart - lastFrameNow));
      emaFrameMs = emaFrameMs * 0.9 + dtMs * 0.1;
      if (emaFrameMs > 18.0) {
        highLoadMs += dtMs;
        lowLoadMs = 0;
        if (lodAdaptTier === 0 && highLoadMs >= ADAPT_HYSTERESIS_MS) {
          lodAdaptTier = 1;
          effLod0 = Math.max(160, Math.round(lod0 * 0.78));
          effLod1 = Math.max(360, Math.round(lod1 * 0.80));
          effPerUpdate = Math.max(1, Math.min(2, perUpdate - 1));
          effSteadyBudgetMs = Math.min(steadyBudgetMs, 2.5);
          radiiState.lod0 = effLod0;
          radiiState.lod1 = effLod1;
        }
      } else if (emaFrameMs < 14.5) {
        lowLoadMs += dtMs;
        highLoadMs = 0;
        if (lodAdaptTier === 1 && lowLoadMs >= ADAPT_HYSTERESIS_MS) {
          lodAdaptTier = 0;
          effLod0 = lod0;
          effLod1 = lod1;
          effPerUpdate = perUpdate;
          effSteadyBudgetMs = steadyBudgetMs;
          radiiState.lod0 = effLod0;
          radiiState.lod1 = effLod1;
        }
      } else {
        highLoadMs = Math.max(0, highLoadMs - dtMs * 0.5);
        lowLoadMs = Math.max(0, lowLoadMs - dtMs * 0.5);
      }
    }
    lastFrameNow = frameStart;

    if (prevPlayerX !== null && dtMs > 0) {
      const dispX = x - prevPlayerX, dispZ = z - prevPlayerZ;
      if (dispX * dispX + dispZ * dispZ > 120 * 120) {
        velX = 0; velZ = 0;
      } else {
        const dtSec = dtMs * 0.001;
        velX = velX * 0.8 + (dispX / dtSec) * 0.2;
        velZ = velZ * 0.8 + (dispZ / dtSec) * 0.2;
      }
    }
    prevPlayerX = x;
    prevPlayerZ = z;

    let laX = velX * LOOKAHEAD_SEC;
    let laZ = velZ * LOOKAHEAD_SEC;
    const laLen = Math.hypot(laX, laZ);
    if (laLen > LOOKAHEAD_MAX_M) {
      const sc = LOOKAHEAD_MAX_M / laLen;
      laX *= sc; laZ *= sc;
    }
    const focusX = x + laX;
    const focusZ = z + laZ;

    // PROP-101: Step active Bayer dither fade-in and cross-fade-out transitions
    for (const v of loaded.values()) {
      if (v.fadeStartMs >= 0) {
        const t = (frameStart - v.fadeStartMs) / FADE_DURATION_MS;
        if (t >= 1.0) {
          finishChunkFade(v.group);
          v.fadeStartMs = -1;
        } else {
          setChunkFade(v.group, t);
        }
      }
    }
    for (let i = fadingOut.length - 1; i >= 0; i--) {
      const fo = fadingOut[i];
      const t = (frameStart - fo.fadeStartMs) / FADE_DURATION_MS;
      if (t >= 1.0) {
        evictGroup(fo.group);
        fadingOut.splice(i, 1);
      } else {
        setChunkFade(fo.group, 1.0 - t);
      }
    }

    if (!lastFill || Math.hypot(x - lastFill.x, z - lastFill.z) > COLLIDER_REFILL) refillColliders(x, z);
    const fx = -Math.sin(heading || 0), fz = -Math.cos(heading || 0); // cars face -Z at yaw 0
    wanted.clear();
    let poolIdx = 0;
    const r = Math.ceil(lod2 / SIZE);
    const pcx = Math.floor(focusX / SIZE), pcz = Math.floor(focusZ / SIZE);
    for (let cx = pcx - r; cx <= pcx + r; cx++) for (let cz = pcz - r; cz <= pcz + r; cz++) {
      if (cx < -HALF_CHUNKS || cz < -HALF_CHUNKS || cx >= HALF_CHUNKS || cz >= HALF_CHUNKS) continue;
      const chunkX = (cx + 0.5) * SIZE, chunkZ = (cz + 0.5) * SIZE;
      const dxF = chunkX - focusX, dzF = chunkZ - focusZ;
      const dFocus = Math.hypot(dxF, dzF);
      const dxP = chunkX - x, dzP = chunkZ - z;
      const dPlayer = Math.hypot(dxP, dzP);
      const dEff = Math.min(dFocus, dPlayer);
      if (dEff > lod2) continue;
      const dot = dPlayer > 1 ? (dxP * fx + dzP * fz) / dPlayer : 0;
      let e = entryPool[poolIdx];
      if (!e) { e = { key: 0, cx: 0, cz: 0, lod: 0, score: 0, dist: 0 }; entryPool[poolIdx] = e; }
      poolIdx++;
      const k = chunkKey(cx, cz);
      const prev = loaded.get(k);
      const nextLod = selectChunkLod(dEff, prev ? prev.lod : null, effLod0, effLod1, LOD_HYSTERESIS);
      // PROP-50 & PROP-100: Velocity lookahead + heading-prioritized score
      e.key = k; e.cx = cx; e.cz = cz; e.lod = nextLod; e.dist = dPlayer; e.score = dFocus - dot * 200;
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
    if (todo.length > 1) todo.sort(cmpTodoScore);

    // PROP-095 & PROP-100: Strict per-frame build budget measured from frameStart (includes collider + eviction work).
    // Only allow the single immediate center chunk when loaded.size === 0 so boot never spawns into void;
    // every subsequent chunk strictly respects budgetMs (<= 5.0 ms) and caps LOD0 to 1/frame.
    const budgetMs = hasNearMissing ? Math.min(MAX_FRAME_BUDGET_MS, Math.max(effSteadyBudgetMs, 4.5)) : effSteadyBudgetMs;
    const maxBuilds = Math.min(todo.length, effPerUpdate);
    let built = 0;
    let lod0Built = 0;
    for (let i = 0; i < todo.length && built < maxBuilds; i++) {
      const isInitialCenter = loaded.size === 0 && built === 0;
      if (!isInitialCenter && nowMs() - frameStart >= budgetMs) break;
      const w = todo[i];
      if (w.lod === 0 && lod0Built >= 1) continue;
      const group = buildChunk(region, w.cx, w.cz, w.lod, mats);
      const shadowCasters = [];
      const lod1Receivers = [];
      if (w.lod <= 1) {
        collectShadowLists(group, w.lod, shadowCasters, lod1Receivers);
      }
      const old = loaded.get(w.key);
      let fadeStartMs = -1;
      if (!isInitialCenter) {
        beginChunkFade(group, 0.0);
        fadeStartMs = frameStart;
      }
      if (old) {
        if (!isInitialCenter) {
          // PROP-101: Keep old LOD chunk alive while cross-fading over 350 ms
          beginChunkFade(old.group, 1.0);
          fadingOut.push({ group: old.group, fadeStartMs: frameStart });
        } else {
          evictGroup(old.group);
        }
      }
      parent.add(group);
      loaded.set(w.key, { cx: w.cx, cz: w.cz, lod: w.lod, group, shadowCasters, lod1Receivers, casting: true, fadeStartMs });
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

  /** Fast non-blocking initial preload: fills colliders and builds only the immediate center chunk(s). */
  function preloadAround(x, z, heading = 0) {
    update(x, z, heading);
  }

  function dispose() {
    for (const v of loaded.values()) {
      parent.remove(v.group);
      disposeGroup(v.group);
    }
    loaded.clear();
    for (let i = 0; i < fadingOut.length; i++) {
      parent.remove(fadingOut[i].group);
      disposeGroup(fadingOut[i].group);
    }
    fadingOut.length = 0;
    chunkColliders.clear();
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
    collectColliders: collidersNear,
    preloadAround,
    update,
    loadedCount: () => loaded.size,
    radii: radiiState,
    dispose,
  };
}
