import { generateTerrain, terrainFromHeights } from './terrain.js';
import { generateRoads } from './roads.js';
import { generateLots } from './lots.js';
import { makeGround } from './ground.js';
import { streetscape, serializeStreetscape, hydrateStreetscape } from './streetscape.js';

// Entry point for the open-world generator: seed handling, whole-region generation,
// and loading it off the main thread with a per-seed session cache.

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

function lotsFromEntries(size, entries) {
  const map = new Map(entries);
  return { size, get: (cx, cz) => map.get(cx + ',' + cz), keys: () => Array.from(map.keys()).sort() };
}

function assemble(seed, detail, terrain, roads, lots, hash) {
  return { seed, detail, terrain, roads, lots, ground: makeGround(terrain, roads, lots), hash };
}

/** @param {number} seed @param {'high'|'low'} detail */
export function generateRegion(seed, detail) {
  const terrain = generateTerrain(seed, { res: detail === 'low' ? 384 : 512 });
  const roads = generateRoads(terrain, seed);
  const lots = generateLots(terrain, roads, seed, detail);
  let h = fnv(JSON.stringify(roads));
  for (let i = 0; i < terrain.heights.length; i += 97) h = fnv(terrain.heights[i].toFixed(2), h);
  for (const k of lots.keys()) h = fnv(k + JSON.stringify(lots.get(...k.split(',').map(Number))), h);
  return assemble(seed, detail, terrain, roads, lots, h.toString(16));
}

/** Plain, transferable form of a region (no functions). */
export function serializeRegion(r) {
  const sc = (r.roads && r.roads.nodes && r.roads.settlements) ? serializeStreetscape(streetscape(r)) : null;
  return {
    seed: r.seed, detail: r.detail, hash: r.hash,
    res: r.terrain.res, heights: r.terrain.heights,
    roads: r.roads,
    lotSize: r.lots.size,
    lots: r.lots.keys().map((k) => [k, r.lots.get(...k.split(',').map(Number))]),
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
