// Deterministic randomness for the open-world generator: same seed, same world.

/** mulberry32: fast 32-bit seeded generator, values in [0, 1). */
export function makeRng(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Integer lattice hash -> uint32. */
export function hash2i(x, z, seed) {
  let h = (seed ^ Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(z | 0, 0x165667b1)) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

const unit = (x, z, seed) => hash2i(x, z, seed) / 4294967295;
const fade = (t) => t * t * (3 - 2 * t);

/** Smooth value noise on a unit lattice, in [0, 1]. */
export function valueNoise2(x, z, seed) {
  const x0 = Math.floor(x), z0 = Math.floor(z);
  const tx = fade(x - x0), tz = fade(z - z0);
  const a = unit(x0, z0, seed), b = unit(x0 + 1, z0, seed);
  const c = unit(x0, z0 + 1, seed), d = unit(x0 + 1, z0 + 1, seed);
  const top = a + (b - a) * tx;
  const bot = c + (d - c) * tx;
  return top + (bot - top) * tz;
}

/** Fractal sum of value noise octaves (lacunarity 2, gain 0.5), normalised to [0, 1]. */
export function fbm2(x, z, seed, octaves) {
  let sum = 0, amp = 1, norm = 0, f = 1;
  for (let o = 0; o < octaves; o++) {
    sum += valueNoise2(x * f, z * f, (seed + o * 1013) >>> 0) * amp;
    norm += amp;
    amp *= 0.5;
    f *= 2;
  }
  return sum / norm;
}
