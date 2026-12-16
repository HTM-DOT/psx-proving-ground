import { buildChunk, disposeChunk, beginChunkFade, setChunkFade, finishChunkFade } from './chunk_mesh.js';
import { streetscape, PROP_SIZE } from './streetscape.js';
import { ROAD_LIFT } from './bucket.js';
import { isEnterableBuilding, buildPerimeterWallOBBs } from './lots.js';
import { hypot2 } from '../../shared/math.js';

// Streams open-world chunks around the player across 3 LOD rings (LOD0 / LOD1 / LOD2)
// with asymmetric 16 m hysteresis, frustum-prioritized strict <= 3.0 ms frame budgeting,
// incremental per-chunk collider updates, 180 ms Bayer cross-fade capped at 2 chunks,
// zero-leak disposal, and live stream stats.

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
const LOD_HYSTERESIS = 16;     // A32: 16 m hysteresis band between LOD downgrade & upgrade
const MAX_FRAME_BUDGET_MS = 2.5; // A33 / P59: strict <= 2.5 ms per-frame main-thread build budget
const COLLIDER_CACHE_MAX = 128;
const FADE_DURATION_MS = 180;  // A41: 180 ms Bayer dither fade-in / cross-fade
const MAX_FADING_OUT = 8;      // A34 / P62: allow up to 8 concurrent fading chunks so fast turns never pop
const LOOKAHEAD_SEC = 2.5;
const LOOKAHEAD_MAX_M = 180;
const ADAPT_HYSTERESIS_MS = 3000;
const ADAPT_COOLDOWN_MS = 2500; // A34 / P63: >= 2.0 s cooldown after any lodAdaptTier transition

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
 * A32 / PROP-47: 3-tier LOD selection with asymmetric 16 m hysteresis band.
 * promote < R - hyst, demote > R + hyst.
 * @param {number} dist distance from player to chunk center
 * @param {0|1|2|null|undefined} prevLod previously loaded LOD (or null/undefined)
 * @param {number} lod0 LOD0->LOD1 radius
 * @param {number} lod1 LOD1->LOD2 radius
 * @param {number} [hyst=16] hysteresis band in metres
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
const STREET_RADIUS = 150;
const STREET_RADIUS_SQ = STREET_RADIUS * STREET_RADIUS;
const NOT_IN_THE_WAY = { manhole: 1, ac: 1 };

const nowMs = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());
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
  const steadyBudgetMs = Math.min(MAX_FRAME_BUDGET_MS, Math.max(1.0, opts.budgetMs || MAX_FRAME_BUDGET_MS));
  const rendererRef = opts.renderer || null;

  // A34 / P63: Adaptive LoD with deadband (14.0..18.5 ms) + 3.0 s hysteresis + >= 2.5 s cooldown
  let emaFrameMs = 12.0;
  let lastFrameNow = 0;
  let highLoadMs = 0;
  let lowLoadMs = 0;
  let lastAdaptSwitchMs = -1e9;
  let lodAdaptTier = 0; // 0 = full, 1 = throttled
  let loadedVersion = 0;
  let effLod0 = lod0;
  let effLod1 = lod1;
  let effLod2 = lod2;
  let effPerUpdate = perUpdate;
  let effSteadyBudgetMs = steadyBudgetMs;
  let prevPlayerX = null;
  let prevPlayerZ = null;
  let velX = 0;
  let velZ = 0;
  const radiiState = { lod0, lod1, lod2, guaranteedEdge: lod2 - SIZE };

  const loaded = new Map(); // intKey -> {cx, cz, lod, group, shadowCasters, lod1Receivers, casting, fadeStartMs}
  const fadingOut = [];     // A41: capped to MAX_FADING_OUT = 2
  const chunkColliders = new Map(); // intKey -> { macro: Collider[], trees: Collider[], street: Collider[] | null }
  const activeColliderChunks = new Map(); // A40: intKey -> { cx, cz, hasStreet, entry }
  const nextColliderKeys = new Set();
  const colliderQueue = []; // D12: incremental queue drained under MAX_FRAME_BUDGET_MS
  let collidersDirty = false;
  const colliders = [];
  let lastFill = null;
  let lastRefillPcx = Infinity;
  let lastRefillPcz = Infinity;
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
    const y = yaw || 0;
    return { cx, cz, cy, hy, hx, hz, yaw: y, cosYaw: Math.cos(y), sinYaw: Math.sin(y), solid, label };
  }

  function appendBuildingColliders(b, ground, out, doorU = 0) {
    if (isEnterableBuilding(b)) {
      const walls = buildPerimeterWallOBBs(b, ground, doorU);
      for (let wi = 0; wi < walls.length; wi++) out.push(walls[wi]);
    } else {
      const base = ground - 2, top = ground + b.h + (b.kind === 'silo' ? 3 : 0);
      out.push(makeCollider(b.x, b.z, (base + top) / 2, (top - base) / 2, b.hx, b.hz, -b.yaw, true, b.kind));
    }
    if (b.kind === 'station') {
      const c = Math.cos(b.yaw), s = Math.sin(b.yaw);
      const cxS = b.x + c * (b.hx + 5), czS = b.z + s * (b.hx + 5);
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
    if (entry) {
      // B37: LRU touch so active/reused chunks move to the newest slot
      chunkColliders.delete(key);
      chunkColliders.set(key, entry);
    } else {
      const macro = [];
      const trees = [];
      const c = region.lots.get(cx, cz);
      if (c) {
        let doorsByBldg = null;
        if (hasStreetscape) {
          if (!streetscapeCache) streetscapeCache = streetscape(region);
          if (!streetscapeCache?.doorByBuilding) {
            const sc = streetscapeCache && streetscapeCache.chunk(cx, cz);
            if (sc && sc.doors && sc.doors.length) {
              doorsByBldg = new Map();
              for (let di = 0; di < sc.doors.length; di++) {
                const d = sc.doors[di];
                if (d.building) doorsByBldg.set(d.building, d);
              }
            }
          }
        }
        for (let i = 0; i < c.buildings.length; i++) {
          const b = c.buildings[i];
          const doorRec = streetscapeCache?.doorByBuilding?.get(b) ?? (doorsByBldg ? doorsByBldg.get(b) : null);
          const doorU = doorRec ? (doorRec.u || 0) : 0;
          appendBuildingColliders(b, H(b.x, b.z), macro, doorU);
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
      // B37: Evict inactive oldest keys until cache is below COLLIDER_CACHE_MAX (prevents unbounded growth)
      while (chunkColliders.size >= COLLIDER_CACHE_MAX) {
        let evicted = false;
        for (const k of chunkColliders.keys()) {
          if (!activeColliderChunks.has(k)) {
            chunkColliders.delete(k);
            evicted = true;
            break;
          }
        }
        if (!evicted) break;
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
    if (lastFill && hypot2(x - lastFill.x, z - lastFill.z) < COLLIDER_RADIUS - 36) return colliders;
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

  function rebuildCollidersFlat() {
    colliders.length = 0;
    for (const item of activeColliderChunks.values()) {
      const entry = item.entry;
      const macro = entry.macro;
      for (let i = 0; i < macro.length; i++) colliders.push(macro[i]);
      if (item.hasStreet) {
        const trees = entry.trees;
        for (let i = 0; i < trees.length; i++) colliders.push(trees[i]);
        const street = entry.street;
        if (street) {
          for (let i = 0; i < street.length; i++) colliders.push(street[i]);
        }
      }
    }
    collidersDirty = false;
  }

  function drainColliderQueue(frameStart, budgetMs) {
    if (colliderQueue.length === 0) return;
    let drained = 0;
    while (colliderQueue.length > 0) {
      if (drained > 0 && nowMs() - frameStart >= budgetMs) break;
      const q = colliderQueue.pop();
      if (!nextColliderKeys.has(q.key)) continue;
      const existing = activeColliderChunks.get(q.key);
      if (existing) {
        if (q.hasStreet && existing.entry.street === null) {
          existing.entry = getChunkColliders(q.cx, q.cz, true);
        }
        existing.hasStreet = q.hasStreet;
      } else {
        const entry = getChunkColliders(q.cx, q.cz, q.hasStreet);
        activeColliderChunks.set(q.key, { cx: q.cx, cz: q.cz, hasStreet: q.hasStreet, entry });
      }
      collidersDirty = true;
      drained++;
    }
    if (collidersDirty) rebuildCollidersFlat();
  }

  /** A40 / D12: Incremental collider window update — populates current chunk synchronously and queues remaining ring chunks. */
  function refillColliders(x, z, syncAll = false) {
    const pcx = Math.floor(x / SIZE), pcz = Math.floor(z / SIZE);
    if (!syncAll && lastFill && pcx === lastRefillPcx && pcz === lastRefillPcz) {
      lastFill.x = x;
      lastFill.z = z;
      return;
    }
    lastRefillPcx = pcx;
    lastRefillPcz = pcz;

    const r = Math.ceil(COLLIDER_RADIUS / SIZE);
    const rs = Math.ceil(STREET_RADIUS / SIZE);
    nextColliderKeys.clear();
    colliderQueue.length = 0;

    for (let cx = pcx - r; cx <= pcx + r; cx++) {
      for (let cz = pcz - r; cz <= pcz + r; cz++) {
        const key = chunkKey(cx, cz);
        nextColliderKeys.add(key);
        const dcx = cx - pcx, dcz = cz - pcz;
        const inStreetRange = Math.abs(dcx) <= rs && Math.abs(dcz) <= rs;
        const isCenter = dcx === 0 && dcz === 0;
        let isNearBorder = false;
        if (!isCenter && Math.abs(dcx) <= 1 && Math.abs(dcz) <= 1) {
          const minX = cx * SIZE, maxX = minX + SIZE;
          const minZ = cz * SIZE, maxZ = minZ + SIZE;
          const bdx = x < minX ? minX - x : (x > maxX ? x - maxX : 0);
          const bdz = z < minZ ? minZ - z : (z > maxZ ? z - maxZ : 0);
          isNearBorder = (bdx * bdx + bdz * bdz) < 64 * 64;
        }
        const buildSync = syncAll || isCenter || isNearBorder;
        const existing = activeColliderChunks.get(key);
        if (!existing) {
          if (buildSync) {
            const entry = getChunkColliders(cx, cz, inStreetRange);
            activeColliderChunks.set(key, { cx, cz, hasStreet: inStreetRange, entry });
            collidersDirty = true;
          } else {
            const dx = (cx + 0.5) * SIZE - x;
            const dz = (cz + 0.5) * SIZE - z;
            colliderQueue.push({ key, cx, cz, hasStreet: inStreetRange, distSq: dx * dx + dz * dz });
          }
        } else if (existing.hasStreet !== inStreetRange) {
          if (inStreetRange && existing.entry.street === null) {
            if (buildSync) {
              existing.entry = getChunkColliders(cx, cz, true);
              existing.hasStreet = true;
              collidersDirty = true;
            } else {
              const dx = (cx + 0.5) * SIZE - x;
              const dz = (cz + 0.5) * SIZE - z;
              colliderQueue.push({ key, cx, cz, hasStreet: true, distSq: dx * dx + dz * dz });
            }
          } else {
            existing.hasStreet = inStreetRange;
            collidersDirty = true;
          }
        }
      }
    }

    // Sort descending by distSq so colliderQueue.pop() drains closest chunks first in O(1)
    if (colliderQueue.length > 1) {
      colliderQueue.sort((a, b) => b.distSq - a.distSq);
    }

    // Evict chunks that left the active window
    for (const key of activeColliderChunks.keys()) {
      if (!nextColliderKeys.has(key)) {
        activeColliderChunks.delete(key);
        collidersDirty = true;
      }
    }

    if (collidersDirty) rebuildCollidersFlat();

    if (!lastFill) lastFill = { x, z };
    else { lastFill.x = x; lastFill.z = z; }
  }

  function evictGroup(grp) {
    parent.remove(grp);
    disposeGroup(grp);
  }

  function pushFadingOut(grp, startMs) {
    // A41: Cap fadingOut to MAX_FADING_OUT (2), evicting oldest immediately
    while (fadingOut.length >= MAX_FADING_OUT) {
      const oldest = fadingOut.shift();
      if (oldest) evictGroup(oldest.group);
    }
    beginChunkFade(grp, 1.0);
    fadingOut.push({ group: grp, fadeStartMs: startMs });
  }

  function update(x, z, heading, frameWorkMs) {
    const frameStart = nowMs();
    // A38 & A41: Adaptive LoD driven from clamped frameWorkMs (or frame dt fallback) + update radiiState.guaranteedEdge
    let dtMs = 16.6;
    if (lastFrameNow > 0) {
      dtMs = Math.min(100, Math.max(1, frameStart - lastFrameNow));
      const loadSample = (typeof frameWorkMs === 'number' && Number.isFinite(frameWorkMs))
        ? Math.min(100, Math.max(1, frameWorkMs))
        : dtMs;
      emaFrameMs = emaFrameMs * 0.9 + loadSample * 0.1;
      const cooldownReady = (frameStart - lastAdaptSwitchMs) >= ADAPT_COOLDOWN_MS;
      if (emaFrameMs > 18.5) {
        highLoadMs += dtMs;
        lowLoadMs = 0;
        if (lodAdaptTier === 0 && cooldownReady && highLoadMs >= ADAPT_HYSTERESIS_MS) {
          lodAdaptTier = 1;
          lastAdaptSwitchMs = frameStart;
          highLoadMs = 0;
          effLod0 = Math.max(160, Math.round(lod0 * 0.78));
          effLod1 = Math.max(360, Math.round(lod1 * 0.80));
          effLod2 = Math.max(effLod1 + SIZE, Math.round(lod2 * 0.85));
          effPerUpdate = Math.max(1, Math.min(2, perUpdate - 1));
          effSteadyBudgetMs = Math.min(steadyBudgetMs, 2.0);
          radiiState.lod0 = effLod0;
          radiiState.lod1 = effLod1;
          radiiState.lod2 = effLod2;
          radiiState.guaranteedEdge = effLod2 - SIZE;
        }
      } else if (emaFrameMs < 14.0) {
        lowLoadMs += dtMs;
        highLoadMs = 0;
        if (lodAdaptTier === 1 && cooldownReady && lowLoadMs >= ADAPT_HYSTERESIS_MS) {
          lodAdaptTier = 0;
          lastAdaptSwitchMs = frameStart;
          lowLoadMs = 0;
          effLod0 = lod0;
          effLod1 = lod1;
          effLod2 = lod2;
          effPerUpdate = perUpdate;
          effSteadyBudgetMs = steadyBudgetMs;
          radiiState.lod0 = effLod0;
          radiiState.lod1 = effLod1;
          radiiState.lod2 = effLod2;
          radiiState.guaranteedEdge = effLod2 - SIZE;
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
    const laLen = hypot2(laX, laZ);
    if (laLen > LOOKAHEAD_MAX_M) {
      const sc = LOOKAHEAD_MAX_M / laLen;
      laX *= sc; laZ *= sc;
    }
    const focusX = x + laX;
    const focusZ = z + laZ;

    // A41: Step active 180 ms Bayer dither fade-in and cross-fade-out transitions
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

    if (!lastFill || hypot2(x - lastFill.x, z - lastFill.z) > COLLIDER_REFILL) refillColliders(x, z, false);
    if (loaded.size > 0 && colliderQueue.length > 0) {
      drainColliderQueue(frameStart, Math.min(MAX_FRAME_BUDGET_MS, effSteadyBudgetMs));
    }
    const fx = -Math.sin(heading || 0), fz = -Math.cos(heading || 0);
    wanted.clear();
    let poolIdx = 0;
    const r = Math.ceil(effLod2 / SIZE);
    const pcx = Math.floor(focusX / SIZE), pcz = Math.floor(focusZ / SIZE);
    for (let cx = pcx - r; cx <= pcx + r; cx++) for (let cz = pcz - r; cz <= pcz + r; cz++) {
      if (cx < -HALF_CHUNKS || cz < -HALF_CHUNKS || cx >= HALF_CHUNKS || cz >= HALF_CHUNKS) continue;
      const chunkX = (cx + 0.5) * SIZE, chunkZ = (cz + 0.5) * SIZE;
      const dxF = chunkX - focusX, dzF = chunkZ - focusZ;
      const dFocus = hypot2(dxF, dzF);
      const dxP = chunkX - x, dzP = chunkZ - z;
      const dPlayer = hypot2(dxP, dzP);
      const dEff = Math.min(dFocus, dPlayer);
      if (dEff > effLod2) continue;
      const dot = dPlayer > 1 ? (dxP * fx + dzP * fz) / dPlayer : 0;
      let e = entryPool[poolIdx];
      if (!e) { e = { key: 0, cx: 0, cz: 0, lod: 0, score: 0, dist: 0 }; entryPool[poolIdx] = e; }
      poolIdx++;
      const k = chunkKey(cx, cz);
      const prev = loaded.get(k);
      const nextLod = selectChunkLod(dEff, prev ? prev.lod : null, effLod0, effLod1, LOD_HYSTERESIS);
      e.key = k; e.cx = cx; e.cz = cz; e.lod = nextLod; e.dist = dPlayer; e.score = dFocus - dot * 200;
      wanted.set(k, e);
    }

    // Drop chunks well outside the outer LOD2 ring
    dropKeys.length = 0;
    for (const [k, v] of loaded) {
      if (wanted.has(k)) continue;
      if (hypot2((v.cx + 0.5) * SIZE - x, (v.cz + 0.5) * SIZE - z) < effLod2 + SIZE * 0.5) continue;
      evictGroup(v.group);
      dropKeys.push(k);
    }
    if (dropKeys.length > 0) {
      for (let i = 0; i < dropKeys.length; i++) loaded.delete(dropKeys[i]);
      loadedVersion++;
    }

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

    // A33 / P59: Strict <= 2.5 ms per-frame main-thread build budget, max 1 LOD0 build per frame during motion
    const budgetMs = hasNearMissing ? MAX_FRAME_BUDGET_MS : effSteadyBudgetMs;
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
          pushFadingOut(old.group, frameStart);
        } else {
          evictGroup(old.group);
        }
      }
      parent.add(group);
      freezeStatic(group);
      loaded.set(w.key, { cx: w.cx, cz: w.cz, lod: w.lod, group, shadowCasters, lod1Receivers, casting: true, fadeStartMs });
      loadedVersion++;
      built++;
      if (w.lod === 0) lod0Built++;
    }

    // D12: Drain any remaining collider ring chunks within the shared MAX_FRAME_BUDGET_MS budget
    if (colliderQueue.length > 0) {
      drainColliderQueue(frameStart, budgetMs);
    }

    // PROP-24: Exact chunk AABB vs shadow frustum + solar throw with ±24 m hysteresis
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

  /**
   * Chunks never move once built: compute their matrices once and stop three.js from recomposing
   * thousands of static matrices every frame.
   */
  function freezeStatic(group) {
    group.updateMatrixWorld(true);
    group.traverse((o) => { o.matrixAutoUpdate = false; });
    // Skip the per-frame walk over the chunk's children too; it still recomputes when an ancestor
    // forces an update (force === true), so a moved parent would still be honoured.
    const walk = group.updateMatrixWorld;
    group.updateMatrixWorld = function (force) { if (force) walk.call(this, true); };
  }

  /** A41: Preload inner 3x3 LOD0 ring cleanly around spawn point (instant opacity, full colliders). */
  function preloadAround(x, z, heading = 0) {
    refillColliders(x, z, true);
    const pcx = Math.floor(x / SIZE);
    const pcz = Math.floor(z / SIZE);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const cx = pcx + dx;
        const cz = pcz + dz;
        if (cx < -HALF_CHUNKS || cz < -HALF_CHUNKS || cx >= HALF_CHUNKS || cz >= HALF_CHUNKS) continue;
        const k = chunkKey(cx, cz);
        const existing = loaded.get(k);
        if (existing && existing.lod === 0) continue;
        if (existing) evictGroup(existing.group);
        const group = buildChunk(region, cx, cz, 0, mats);
        const shadowCasters = [];
        const lod1Receivers = [];
        collectShadowLists(group, 0, shadowCasters, lod1Receivers);
        parent.add(group);
        freezeStatic(group);
        loaded.set(k, { cx, cz, lod: 0, group, shadowCasters, lod1Receivers, casting: true, fadeStartMs: -1 });
        loadedVersion++;
      }
    }
    update(x, z, heading);
  }

  /** A43: Live streaming telemetry for F3 perf panel and diagnostics. */
  function getStreamStats() {
    let lod0Cnt = 0, lod1Cnt = 0, lod2Cnt = 0;
    for (const v of loaded.values()) {
      if (v.lod === 0) lod0Cnt++;
      else if (v.lod === 1) lod1Cnt++;
      else lod2Cnt++;
    }
    return {
      total: loaded.size,
      lod0: lod0Cnt,
      lod1: lod1Cnt,
      lod2: lod2Cnt,
      fading: fadingOut.length,
    };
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
    activeColliderChunks.clear();
    chunkColliders.clear();
    colliderQueue.length = 0;
    collidersDirty = false;
    colliders.length = 0;
    farColliders.length = 0;
    lastFill = null;
    lastRefillPcx = Infinity;
    lastRefillPcz = Infinity;
    lastFarX = Infinity;
    lastFarZ = Infinity;
    if (rendererRef && rendererRef.renderLists && typeof rendererRef.renderLists.dispose === 'function') {
      rendererRef.renderLists.dispose();
    }
  }

  // R11: a far chunk whose nearest point is past the fog's far plane renders as flat fog color.
  // Linear fog uses view depth (-mvPosition.z), so test the 8 box corners against the camera's
  // forward axis; if even the nearest corner is beyond fogFar the chunk adds nothing but draws.
  const _fogBox = { minY: 0, maxY: 0 };
  function chunkYRange(v) {
    if (v.yRange) return v.yRange;
    let lo = Infinity, hi = -Infinity;
    v.group.traverse((o) => {
      const g = o.geometry;
      if (!g || !o.isMesh) return;
      if (!g.boundingBox) g.computeBoundingBox();
      const bb = g.boundingBox;
      if (!bb || !Number.isFinite(bb.min.y)) return;
      const oy = o.position ? o.position.y : 0;
      if (bb.min.y + oy < lo) lo = bb.min.y + oy;
      if (bb.max.y + oy > hi) hi = bb.max.y + oy;
    });
    if (!(lo <= hi)) { lo = 0; hi = 0; }
    v.yRange = { minY: lo, maxY: hi };
    return v.yRange;
  }
  function cullFogged(camPos, camFwd, fogFar) {
    let hidden = 0;
    const ok = Number.isFinite(fogFar) && fogFar > 0;
    for (const v of loaded.values()) {
      if (v.lod !== 2) continue;
      let show = true;
      if (ok && v.fadeStartMs < 0) {
        const yr = chunkYRange(v) || _fogBox;
        const x0 = v.cx * SIZE, z0 = v.cz * SIZE;
        let minDepth = Infinity;
        for (let c = 0; c < 8; c++) {
          const px = (c & 1 ? x0 + SIZE : x0) - camPos.x;
          const py = (c & 2 ? yr.maxY : yr.minY) - camPos.y;
          const pz = (c & 4 ? z0 + SIZE : z0) - camPos.z;
          const d = px * camFwd.x + py * camFwd.y + pz * camFwd.z;
          if (d < minDepth) minDepth = d;
        }
        show = minDepth <= fogFar + 24; // slack for props that overhang the chunk edge
      }
      if (v.group.visible !== show) v.group.visible = show;
      if (!show) hidden++;
    }
    return hidden;
  }

  return {
    colliders,
    cullFogged,
    collidersNear,
    collectColliders: collidersNear,
    preloadAround,
    update,
    loadedCount: () => loaded.size,
    get chunkCount() { return loaded.size; },
    getStreamStats,
    getEffectiveLod0Radius: () => effLod0,
    getEffectiveLod1Radius: () => effLod1,
    getEffectiveLod2Radius: () => effLod2,
    isChunkLoadedAtLod: (cx, cz, maxLod = 0) => {
      const v = loaded.get(chunkKey(cx, cz));
      return Boolean(v && v.lod <= maxLod);
    },
    getLoadedChunks: () => loaded,
    getLoadedVersion: () => loadedVersion,
    radii: radiiState,
    dispose,
  };
}
