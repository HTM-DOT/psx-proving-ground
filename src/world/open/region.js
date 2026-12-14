import { generateTerrain, terrainFromHeights } from './terrain.js';
import { generateRoads } from './roads.js';
import { generateLots } from './lots.js';
import { makeGround } from './ground.js';
import { streetscape, serializeStreetscape, hydrateStreetscape } from './streetscape.js';

// Entry point for the open-world generator: seed handling, whole-region generation,
// and loading it off the main thread with a per-seed session cache.

/** PROP-096: Packed integer chunk key (eliminates string allocation in hot Maps/Sets). */
export function chunkKey(cx, cz) {
  return ((cx + 64) << 8) | (cz + 64);
}

/** Any input -> uint32 seed. Numeric strings parse, other text hashes, junk becomes 1. */
export function normalizeSeed(v) {
  if (typeof v === 'string') {
    const t = v.trim();
    if (t === '') return 1;
    if (/^\d+$/.test(t)) return Number(BigInt(t) % 4294967296n);
    let h = 2166136261;
    for (let i = 0; i < t.length; i++) h = Math.imul(h ^ t.charCodeAt(i), 16777619);
    return h >>> 0;
  }
  if (typeof v !== 'number' || !Number.isFinite(v)) return 1;
  return (Math.floor(Math.abs(v)) % 4294967296) >>> 0;
}

function fnv(str, h = 2166136261) {
  for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619);
  return h >>> 0;
}

function fnvNum(v, h = 2166136261) {
  const q = Math.round((v || 0) * 100) | 0;
  h = Math.imul(h ^ (q & 0xff), 16777619);
  h = Math.imul(h ^ ((q >>> 8) & 0xff), 16777619);
  h = Math.imul(h ^ ((q >>> 16) & 0xff), 16777619);
  h = Math.imul(h ^ ((q >>> 24) & 0xff), 16777619);
  return h >>> 0;
}

function parseChunkKeyStr(k) {
  const comma = k.indexOf(',');
  return chunkKey(Number(k.slice(0, comma)), Number(k.slice(comma + 1)));
}

function lotsFromEntries(size, entries) {
  const byInt = new Map();
  const strKeys = new Array(entries.length);
  for (let i = 0; i < entries.length; i++) {
    const k = entries[i][0];
    strKeys[i] = k;
    byInt.set(parseChunkKeyStr(k), entries[i][1]);
  }
  strKeys.sort();
  return {
    size,
    get: (cx, cz) => byInt.get(((cx + 64) << 8) | (cz + 64)),
    keys: () => strKeys.slice(),
  };
}

function packLots(rawLots) {
  const keys = rawLots.keys();
  const byInt = new Map();
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const comma = k.indexOf(',');
    const cx = Number(k.slice(0, comma));
    const cz = Number(k.slice(comma + 1));
    byInt.set(chunkKey(cx, cz), rawLots.get(cx, cz));
  }
  return {
    size: rawLots.size,
    get: (cx, cz) => byInt.get(((cx + 64) << 8) | (cz + 64)),
    keys: () => keys.slice(),
  };
}

function assemble(seed, detail, terrain, roads, lots, hash) {
  return { seed, detail, terrain, roads, lots, ground: makeGround(terrain, roads, lots), hash };
}

/** @param {number} seed @param {'high'|'low'} detail */
export function generateRegion(seed, detail) {
  const terrain = generateTerrain(seed, { res: detail === 'low' ? 384 : 512 });
  const roads = generateRoads(terrain, seed);
  const lots = packLots(generateLots(terrain, roads, seed, detail));
  // D20: Fast incremental numeric FNV-1a hash over counts & quantized coordinates (zero JSON.stringify)
  let h = 2166136261;
  const rNodes = roads.nodes || [];
  const rEdges = roads.edges || [];
  const rSettle = roads.settlements || [];
  const rFarms = roads.farms || [];
  h = fnvNum(rNodes.length, h);
  for (let i = 0; i < rNodes.length; i++) {
    const n = rNodes[i];
    h = fnvNum(n.id, h); h = fnvNum(n.x, h); h = fnvNum(n.z, h);
  }
  h = fnvNum(rEdges.length, h);
  for (let i = 0; i < rEdges.length; i++) {
    const e = rEdges[i];
    h = fnvNum(e.id, h); h = fnvNum(e.a, h); h = fnvNum(e.b, h); h = fnvNum(e.width, h);
    if (e.kind) h = fnv(e.kind, h);
    const pts = e.pts || [];
    h = fnvNum(pts.length, h);
    for (let j = 0; j < pts.length; j++) {
      const p = pts[j];
      h = fnvNum(p.x, h); h = fnvNum(p.y, h); h = fnvNum(p.z, h);
    }
  }
  h = fnvNum(rSettle.length, h);
  for (let i = 0; i < rSettle.length; i++) {
    const s = rSettle[i];
    h = fnvNum(s.x, h); h = fnvNum(s.z, h); h = fnvNum(s.radius, h);
  }
  h = fnvNum(rFarms.length, h);
  for (let i = 0; i < rFarms.length; i++) {
    const f = rFarms[i];
    h = fnvNum(f.x, h); h = fnvNum(f.z, h);
  }
  for (let i = 0; i < terrain.heights.length; i += 97) h = fnvNum(terrain.heights[i], h);
  const lotKeys = lots.keys();
  h = fnvNum(lotKeys.length, h);
  for (let i = 0; i < lotKeys.length; i++) {
    const k = lotKeys[i];
    const comma = k.indexOf(',');
    const cx = Number(k.slice(0, comma));
    const cz = Number(k.slice(comma + 1));
    h = fnvNum(cx, h); h = fnvNum(cz, h);
    const c = lots.get(cx, cz);
    if (!c) continue;
    const bs = c.buildings || [];
    h = fnvNum(bs.length, h);
    for (let j = 0; j < bs.length; j++) {
      const b = bs[j];
      h = fnvNum(b.x, h); h = fnvNum(b.z, h); h = fnvNum(b.hx, h); h = fnvNum(b.hz, h); h = fnvNum(b.h, h); h = fnvNum(b.yaw, h);
    }
    const ps = c.props || [];
    h = fnvNum(ps.length, h);
    for (let j = 0; j < ps.length; j++) {
      const p = ps[j];
      h = fnvNum(p.x, h); h = fnvNum(p.z, h); h = fnvNum(p.yaw, h);
    }
    const ts = c.trees || [];
    h = fnvNum(ts.length, h);
    for (let j = 0; j < ts.length; j++) {
      const t = ts[j];
      h = fnvNum(t.x, h); h = fnvNum(t.z, h); h = fnvNum(t.s, h);
    }
  }
  return assemble(seed, detail, terrain, roads, lots, h.toString(16));
}

/** Plain, transferable form of a region (no functions). */
export function serializeRegion(r) {
  const sc = (r.roads && r.roads.nodes && r.roads.settlements) ? serializeStreetscape(streetscape(r)) : null;
  const rawH = r.terrain.heights;
  const heights = (rawH instanceof Float32Array && rawH.byteOffset === 0 && rawH.byteLength === rawH.buffer.byteLength)
    ? rawH
    : new Float32Array(rawH);
  const lotKeys = r.lots.keys();
  const lots = new Array(lotKeys.length);
  for (let i = 0; i < lotKeys.length; i++) {
    const k = lotKeys[i];
    const comma = k.indexOf(',');
    const cx = Number(k.slice(0, comma));
    const cz = Number(k.slice(comma + 1));
    lots[i] = [k, r.lots.get(cx, cz)];
  }
  return {
    seed: r.seed, detail: r.detail, hash: r.hash,
    res: r.terrain.res, heights,
    roads: r.roads,
    lotSize: r.lots.size,
    lots,
    streetscape: sc,
  };
}

export function deserializeRegion(d) {
  const r = assemble(d.seed, d.detail, terrainFromHeights(d.heights, d.res), d.roads, lotsFromEntries(d.lotSize, d.lots), d.hash);
  if (d.streetscape) hydrateStreetscape(r, d.streetscape);
  return r;
}

const cache = new Map();
const CACHE_MAX = 2;
let ticket = 0;
/** @type {{worker: any, resolve: (v: any) => void} | null} */
let inflight = null;

function defaultWorker() {
  if (typeof Worker === 'undefined') return null;
  try { return new Worker(new URL('./region.worker.js', import.meta.url), { type: 'module' }); } catch { return null; }
}

/**
 * Generate (or reuse) a region. Resolves null when a newer call superseded this one.
 * @param {number} seed @param {'high'|'low'} detail
 * @param {{makeWorker?: () => any, cache?: boolean}} [opts]
 */
export function loadRegion(seed, detail, opts = {}) {
  const my = ++ticket;
  // a newer request supersedes the one in flight: stop its worker and answer it with null
  if (inflight) { inflight.worker.terminate(); inflight.resolve(null); inflight = null; }
  const useCache = opts.cache !== false;
  const k = seed + '|' + detail;
  if (useCache && cache.has(k)) {
    const hit = cache.get(k);
    cache.delete(k); cache.set(k, hit); // most recent last
    return Promise.resolve(hit);
  }
  const done = (region) => {
    if (useCache) {
      cache.set(k, region);
      while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value); // regions are ~10 MB each
    }
    return my === ticket ? region : null;
  };
  const onMain = () => new Promise((res) => setTimeout(() => res(done(generateRegion(seed, detail))), 0));
  const worker = (opts.makeWorker || defaultWorker)();
  if (!worker) return onMain();
  return new Promise((res) => {
    const finish = (v) => { if (inflight && inflight.worker === worker) inflight = null; res(v); };
    inflight = { worker, resolve: res };
    worker.onmessage = (ev) => { worker.terminate(); finish(done(deserializeRegion(ev.data))); };
    // e.g. a browser without module workers: build it here instead
    worker.onerror = () => { worker.terminate(); if (inflight && inflight.worker === worker) inflight = null; onMain().then(res); };
    worker.postMessage({ seed, detail });
  });
}

/** Number of regions kept in the session cache (for tests). */
export function regionCacheSize() { return cache.size; }
