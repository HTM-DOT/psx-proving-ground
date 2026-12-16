// Helpers that were copied verbatim across several of the original modules.
// Only byte-identical copies live here; modules with a different variant keep their own.

export function clamp(v, lo, hi) {
  return v < lo ? lo : (v > hi ? hi : v);
}

export function clamp255(v) {
  return v < 0 ? 0 : (v > 255 ? 255 : (v | 0));
}

export function lerp(a, b, t) {
  return a + (b - a) * t;
}

export function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0), 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}

export function safeFinite(v, fallback) {
  return Number.isFinite(v) ? v : fallback;
}

export function wrapAngle(a) {
  let r = a % (Math.PI * 2);
  if (r > Math.PI) r -= Math.PI * 2;
  if (r < -Math.PI) r += Math.PI * 2;
  return r;
}

export function hash2(ix, iy, seed) {
  let h = (Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seed, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

export function tileNoise2D(u, v, freq, seed) {
  const fx = u * freq;
  const fy = v * freq;
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const tx = fx - x0;
  const ty = fy - y0;
  const sx = tx * tx * (3 - 2 * tx);
  const sy = ty * ty * (3 - 2 * ty);
  const ix0 = ((x0 % freq) + freq) % freq;
  const iy0 = ((y0 % freq) + freq) % freq;
  const ix1 = (ix0 + 1) % freq;
  const iy1 = (iy0 + 1) % freq;
  const n00 = hash2(ix0, iy0, seed);
  const n10 = hash2(ix1, iy0, seed);
  const n01 = hash2(ix0, iy1, seed);
  const n11 = hash2(ix1, iy1, seed);
  const nx0 = n00 + (n10 - n00) * sx;
  const nx1 = n01 + (n11 - n01) * sx;
  return nx0 + (nx1 - nx0) * sy;
}

export function sampleTrackGround(track, x, z) {
  if (track && typeof track.getGroundInfo === 'function') {
    const gi = track.getGroundInfo(x, z);
    if (gi && Number.isFinite(gi.height)) return gi.height;
  }
  return 0;
}

/**
 * Length of (x, z). Math.hypot allocates on every call in V8 (it gathers its arguments into an
 * array), which made it the largest source of garbage in the per-frame AI and traffic loops.
 */
export function hypot2(x, z) {
  return Math.sqrt(x * x + z * z);
}
