import { fbm2, valueNoise2 } from './rng.js';

// Terrain heightfield for the open world: 9 x 9 km (±4500 m) sampled on a grid.
// Fixed layout so the region always reads the same way: flat basin for the city at the
// centre, rolling farmland around it, sea past the east and south coasts, a mountain
// ridge closing the west and north.

const HALF = 4500;
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

function rawHeight(x, z, seed) {
  // farmland hills, always above sea level inland
  let h = 6 + 34 * fbm2(x / 900, z / 900, seed, 4);
  // city basin: near-flat within 1300 m, blending out by 1700 m
  const r = Math.hypot(x, z);
  const basin = 8 + 1.2 * (valueNoise2(x / 400, z / 400, seed + 7) - 0.5);
  h = basin + (h - basin) * smooth(1300, 1700, r);
  // ridge on the west and north
  const inland = Math.max(-x, -z);
  h += 300 * smooth(3300, 4100, inland) * (0.75 + 0.5 * fbm2(x / 500, z / 500, seed + 11, 3));
  // coast on the east and south (wavy coastline around 3700 m)
  const out = Math.max(x, z);
  const coast = 3700 + 140 * (valueNoise2((x - z) / 700, (x + z) / 700, seed + 23) - 0.5) * 2;
  if (out > coast - 260) {
    const beach = Math.min(h, 2.5);                          // flatten to a beach before the water
    h = h + (beach - h) * smooth(coast - 260, coast - 60, out);
    h = h + (-25 - h) * smooth(coast - 60, coast + 260, out);
  }
  return h;
}

/**
 * @param {number} seed
 * @param {{res?: number}} [opts] grid cells across 9 km (default 512)
 */
export function generateTerrain(seed, opts = {}) {
  const res = opts.res || 512;
  const n = res + 1;
  const cell = (HALF * 2) / res;
  const heights = new Float32Array(n * n);
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) heights[j * n + i] = rawHeight(-HALF + i * cell, -HALF + j * cell, seed >>> 0);
  }
  return terrainFromHeights(heights, res);
}

/** Rebuild the sampler around heights transferred from a worker. */
export function terrainFromHeights(heights, res) {
  const n = res + 1;
  const cell = (HALF * 2) / res;
  function sample(x, z) {
    const fx = Math.min(res - 1e-6, Math.max(0, (x + HALF) / cell));
    const fz = Math.min(res - 1e-6, Math.max(0, (z + HALF) / cell));
    const i = Math.floor(fx), j = Math.floor(fz);
    const tx = fx - i, tz = fz - j;
    const a = heights[j * n + i], b = heights[j * n + i + 1];
    const c = heights[(j + 1) * n + i], d = heights[(j + 1) * n + i + 1];
    return (a + (b - a) * tx) * (1 - tz) + (c + (d - c) * tx) * tz;
  }
  return { half: HALF, res, seaLevel: 0, heights, coast: { east: true, south: true }, sample };
}
