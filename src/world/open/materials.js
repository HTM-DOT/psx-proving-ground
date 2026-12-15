import * as THREE from 'three';
import { registry } from '../../registry.js';
import { hypot2 } from '../../shared/math.js';

// Shared materials for open-world chunks. Created once per map build; chunks never dispose them.
// Textures are painted in code into pixel arrays (testable without a DOM), then uploaded as
// mipmapped canvas/data textures with heightfield-derived bump & specular maps.

function makeMat(opts) {
  const p = registry.PSXPipeline;
  if (p && typeof p.makePSXMaterial === 'function') return p.makePSXMaterial(opts);
  const usePhong = Boolean(opts && (opts.usePhong || opts.bumpMap || opts.specularMap || opts.shininess !== undefined));
  return usePhong ? new THREE.MeshPhongMaterial(opts) : new THREE.MeshLambertMaterial(opts);
}

const own = new Set(); // textures this module drew; factory textures are shared with other maps

// ---- pixel painting -------------------------------------------------------------------------

function newImg(w, h) { return { w, h, data: new Uint8ClampedArray(w * h * 4) }; }
const rgb = (hex) => { const n = parseInt(hex.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
const hashi = (x, y, s) => {
  let h = (x * 374761393 + y * 668265263 + s * 2246822519) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};
/** Value noise that wraps every `periodX` / `periodY` cells, so tiles have no seam. */
function pnoise(x, y, periodX, seed, periodY = periodX) {
  const xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi;
  const wx = (v) => ((v % periodX) + periodX) % periodX;
  const wy = (v) => ((v % periodY) + periodY) % periodY;
  const g = (a, b) => hashi(wx(a), wy(b), seed);
  const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
  const top = g(xi, yi) + (g(xi + 1, yi) - g(xi, yi)) * sx;
  const bot = g(xi, yi + 1) + (g(xi + 1, yi + 1) - g(xi, yi + 1)) * sx;
  return top + (bot - top) * sy;
}
/** Seamless fBm over a w×h tile, roughly 0..1. */
function tileFbm(x, y, size, base, octaves, seed, sizeY = size, baseY = base) {
  let sum = 0, amp = 0.5, norm = 0;
  for (let o = 0; o < octaves; o++) {
    const cx = base << o;
    const cy = baseY << o;
    sum += pnoise((x / size) * cx, (y / sizeY) * cy, cx, seed + o * 101, cy) * amp;
    norm += amp; amp *= 0.5;
  }
  return sum / norm;
}
function setPx(img, x, y, c, a = 1) {
  x = ((x % img.w) + img.w) % img.w; y = ((y % img.h) + img.h) % img.h;
  const i = (y * img.w + x) * 4, d = img.data;
  d[i] = d[i] * (1 - a) + c[0] * a; d[i + 1] = d[i + 1] * (1 - a) + c[1] * a; d[i + 2] = d[i + 2] * (1 - a) + c[2] * a; d[i + 3] = 255;
}
function rect(img, x, y, w, h, c, a = 1) { for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) setPx(img, i, j, c, a); }
const shade = (c, k) => c.map((v) => Math.max(0, Math.min(255, v * k)));

/**
 * PROP-34: Seamless heightfield + directional top-left gradient relief.
 * Retains `img.hf` (Float32Array) so bumpMap and specularMap can be generated at zero extra noise cost.
 */
export function applyDirectionalRelief(img, strength, base, octaves, seed, baseY = base) {
  const { w, h, data } = img;
  const hf = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      hf[y * w + x] = tileFbm(x, y, w, base, octaves, seed, h, baseY);
    }
  }
  for (let y = 0; y < h; y++) {
    const yn = (y + 1) % h;
    for (let x = 0; x < w; x++) {
      const xn = (x + 1) % w;
      const h0 = hf[y * w + x];
      const gx = hf[y * w + xn] - h0;
      const gy = hf[yn * w + x] - h0;
      const k = 1 - (gx + gy) * strength;
      const i = (y * w + x) * 4;
      data[i] = Math.max(0, Math.min(255, data[i] * k));
      data[i + 1] = Math.max(0, Math.min(255, data[i + 1] * k));
      data[i + 2] = Math.max(0, Math.min(255, data[i + 2] * k));
    }
  }
  img.hf = hf;
  return hf;
}

/** Fill with a colour broken up by seamless low-frequency blotches and per-pixel grain. */
function weathered(img, c, blotch, grain, seed) {
  for (let y = 0; y < img.h; y++) for (let x = 0; x < img.w; x++) {
    const n = tileFbm(x, y, img.w, 4, 4, seed, img.h, 4) - 0.5;
    const k = 1 + n * blotch + (hashi(x, y, seed + 7) - 0.5) * grain;
    setPx(img, x, y, shade(c, k));
  }
}

/** Neutral ground detail; vertex colours tint it to grass, sand, rock or pavement. */
export function paintGround(size = 256) {
  const img = newImg(size, size);
  weathered(img, [206, 206, 206], 0.24, 0.16, 11);
  applyDirectionalRelief(img, 0.85, 6, 4, 15);
  for (let k = 0; k < size * size / 40; k++) {
    const x = Math.floor(hashi(k, 5, 13) * size), y = Math.floor(hashi(k, 6, 13) * size);
    const len = 2 + Math.floor(hashi(k, 7, 13) * 2);
    for (let j = 0; j < len; j++) setPx(img, x, y - j, j === len - 1 ? [236, 236, 228] : [140, 140, 136], 0.35);
  }
  for (let k = 0; k < size * size / 90; k++) {
    const x = Math.floor(hashi(k, 1, 12) * size), y = Math.floor(hashi(k, 2, 12) * size);
    const light = hashi(k, 3, 12) > 0.5;
    const c = light ? [236, 236, 230] : [150, 150, 146];
    setPx(img, x, y, c, 0.7);
    if (hashi(k, 4, 12) > 0.6) setPx(img, x + 1, y, c, 0.45);
  }
  return img;
}

/** Asphalt without markings, for junction pads; same grain as the road asphalt. */
export function paintPlainAsphalt(size = 256) {
  const img = newImg(size, size);
  weathered(img, [74, 76, 80], 0.28, 0.2, 21);
  applyDirectionalRelief(img, 0.75, 8, 4, 29);
  for (let k = 0; k < size * size / 14; k++) {
    const x = Math.floor(hashi(k, 1, 22) * size), y = Math.floor(hashi(k, 2, 22) * size);
    setPx(img, x, y, hashi(k, 3, 22) > 0.35 ? [128, 128, 126] : [40, 41, 44], 0.55);
  }
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const n = tileFbm(x, y, size, 2, 3, 23);
    if (n > 0.62) setPx(img, x, y, [30, 31, 34], Math.min(0.35, (n - 0.62) * 2.2));
  }
  return img;
}

/**
 * PROP-058: Standalone 256×256 local street asphalt with coherent diffuse, heightfield bump,
 * and specular mask (aggregate grain, wheel ruts, tar cracks, and dashed yellow center line).
 */
export function paintLocalRoad(size = 256) {
  const img = newImg(size, size);
  const seed = 26;
  weathered(img, [68, 70, 74], 0.24, 0.20, seed);
  applyDirectionalRelief(img, 0.72, 8, 4, seed + 19);
  const specMask = new Float32Array(size * size);
  for (let i = 0; i < specMask.length; i++) specMask[i] = 0.20 + img.hf[i] * 0.16;

  // Mineral aggregate grit
  for (let k = 0; k < size * size / 15; k++) {
    const x = Math.floor(hashi(k, 1, seed + 1) * size), y = Math.floor(hashi(k, 2, seed + 1) * size);
    setPx(img, x, y, hashi(k, 3, seed + 1) > 0.38 ? [124, 124, 122] : [36, 38, 42], 0.52);
  }
  // Subtle wheel-rut wear tracks in both travel lanes
  const tracks = [0.26, 0.38, 0.62, 0.74];
  const rutHalf = Math.max(4, Math.round(size * 0.022));
  for (let y = 0; y < size; y++) {
    for (const tr of tracks) {
      const cx = Math.round(tr * size);
      for (let dx = -rutHalf; dx <= rutHalf; dx++) {
        const fall = 1 - Math.abs(dx) / (rutHalf + 1);
        const px = ((cx + dx) % size + size) % size;
        setPx(img, px, y, [42, 44, 48], 0.15 * fall);
        specMask[y * size + px] = Math.min(1, specMask[y * size + px] + 0.16 * fall);
      }
    }
  }
  // Procedural tar-sealed cracks
  for (let c = 0; c < 8; c++) {
    let cx = Math.floor(hashi(c, 1, seed + 31) * size);
    let cy = Math.floor(hashi(c, 2, seed + 31) * size);
    const steps = Math.floor(size * (0.12 + hashi(c, 3, seed + 31) * 0.20));
    for (let s = 0; s < steps; s++) {
      const px = ((cx % size) + size) % size;
      const py = ((cy % size) + size) % size;
      setPx(img, px, py, [22, 23, 26], 0.75);
      specMask[py * size + px] = Math.min(1, specMask[py * size + px] + 0.32);
      const r = hashi(c * 113 + s, 4, seed + 37);
      cy += r > 0.25 ? 1 : 0;
      cx += r < 0.34 ? -1 : (r > 0.66 ? 1 : 0);
    }
  }
  // Subtle edge shoulder lines + dashed yellow center line
  const lineW = Math.max(2, Math.round(size / 128));
  const edgeOff = Math.max(6, Math.round(size * 0.055));
  const white = [218, 216, 206];
  const yellow = [220, 180, 56];
  const paintLine = (x0, y0, w, h, col, alpha) => {
    for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) {
      const wear = alpha * (0.70 + 0.24 * hashi(x, y, seed + 9));
      setPx(img, x, y, col, wear);
      const idx = (((y % size) + size) % size) * size + (((x % size) + size) % size);
      specMask[idx] = Math.min(1, specMask[idx] + 0.08);
    }
  };
  paintLine(edgeOff, 0, lineW, size, white, 0.72);
  paintLine(size - edgeOff - lineW, 0, lineW, size, white, 0.72);
  const mid = Math.floor(size / 2) - (lineW >> 1);
  const dashPeriod = Math.floor(size / 4);
  const dashLen = Math.floor(dashPeriod * 0.45);
  for (let y = 0; y < size; y += dashPeriod) paintLine(mid, y, lineW, dashLen, yellow, 0.88);
  img.specMask = specMask;
  return img;
}

/**
 * PROP-058: Standalone 256×256 rutted gravel/dirt road texture with coherent bump heightfield.
 */
export function paintDirtRoad(size = 256) {
  const img = newImg(size, size);
  weathered(img, [164, 142, 110], 0.28, 0.22, 27);
  applyDirectionalRelief(img, 0.85, 8, 4, 28);
  const tracks = [0.28, 0.72];
  const rutHalf = Math.max(8, Math.round(size * 0.055));
  for (let y = 0; y < size; y++) {
    for (const tr of tracks) {
      const cx = Math.round(tr * size);
      for (let dx = -rutHalf; dx <= rutHalf; dx++) {
        const fall = 1 - Math.abs(dx) / (rutHalf + 1);
        const px = ((cx + dx) % size + size) % size;
        setPx(img, px, y, [118, 98, 72], 0.28 * fall);
        img.hf[y * size + px] = Math.max(0, img.hf[y * size + px] - 0.18 * fall);
      }
    }
  }
  for (let k = 0; k < size * size / 18; k++) {
    const x = Math.floor(hashi(k, 1, 29) * size), y = Math.floor(hashi(k, 2, 29) * size);
    const c = hashi(k, 3, 29) > 0.5 ? [204, 188, 158] : [96, 80, 58];
    setPx(img, x, y, c, 0.62);
  }
  return img;
}

/**
 * PROP-060: 512×512 2×2 4-biome terrain splat atlas (each 256×256 quadrant is internally seamless):
 *   TL (0,0) = Urban concrete/grit   | TR (1,0) = Suburban lush turf
 *   BL (0,1) = Coastal sand & pebbles| BR (1,1) = Rural meadow / earth
 */
export const BIOME_ATLAS_PAD = 8;

export function paintTerrainBiomeAtlas(size = 512) {
  const q = size >> 1;
  const pad = BIOME_ATLAS_PAD;
  const inner = q - pad * 2;
  const img = newImg(size, size);
  // A32 / P53: 8 px wrapped/extruded gutter around each quadrant prevents mipmap & linear bleed across biome edges
  const blit = (sub, ox, oy) => {
    for (let cy = 0; cy < q; cy++) {
      const ty = Math.max(0, Math.min(inner - 1, cy - pad));
      const sy = Math.floor((ty / inner) * q) % q;
      for (let cx = 0; cx < q; cx++) {
        const tx = Math.max(0, Math.min(inner - 1, cx - pad));
        const sx = Math.floor((tx / inner) * q) % q;
        const srcOff = (sy * q + sx) * 4;
        const dstOff = ((oy + cy) * size + (ox + cx)) * 4;
        img.data[dstOff] = sub.data[srcOff];
        img.data[dstOff + 1] = sub.data[srcOff + 1];
        img.data[dstOff + 2] = sub.data[srcOff + 2];
        img.data[dstOff + 3] = 255;
      }
    }
  };
  // TL: Urban concrete / compacted aggregate
  const urban = newImg(q, q);
  weathered(urban, [202, 202, 200], 0.18, 0.16, 401);
  applyDirectionalRelief(urban, 0.58, 6, 3, 402);
  const half = q >> 1;
  for (let y = 0; y < q; y++) for (let x = 0; x < q; x++) {
    if (x === 0 || y === 0 || x === half || y === half) setPx(urban, x, y, [138, 138, 136], 0.45);
  }
  for (let k = 0; k < q * q / 48; k++) {
    const x = Math.floor(hashi(k, 1, 403) * q), y = Math.floor(hashi(k, 2, 403) * q);
    setPx(urban, x, y, hashi(k, 3, 403) > 0.5 ? [232, 232, 228] : [142, 142, 140], 0.45);
  }
  blit(urban, 0, 0);

  // TR: Suburban fine manicured turf
  const sub = newImg(q, q);
  weathered(sub, [206, 214, 198], 0.20, 0.14, 411);
  applyDirectionalRelief(sub, 0.72, 8, 4, 412);
  for (let k = 0; k < q * q / 22; k++) {
    const x = Math.floor(hashi(k, 1, 413) * q), y = Math.floor(hashi(k, 2, 413) * q);
    const len = 2 + Math.floor(hashi(k, 3, 413) * 3);
    const light = hashi(k, 4, 413) > 0.48;
    for (let j = 0; j < len; j++) setPx(sub, x, y - j, light ? [236, 242, 224] : [142, 152, 134], 0.36);
  }
  blit(sub, q, 0);

  // BL: Coastal wind-rippled sand & coastal pebbles
  const coast = newImg(q, q);
  for (let y = 0; y < q; y++) {
    for (let x = 0; x < q; x++) {
      const n = tileFbm(x, y, q, 4, 3, 421);
      const rip = Math.sin((y / q) * Math.PI * 2 * 10 + (n - 0.5) * 4.2) * 0.5 + 0.5;
      const g = (hashi(x, y, 422) - 0.5) * 0.14;
      const k = 0.86 + 0.22 * rip + g;
      setPx(coast, x, y, shade([212, 206, 192], k));
    }
  }
  applyDirectionalRelief(coast, 0.68, 6, 3, 423);
  for (let k = 0; k < q * q / 70; k++) {
    const x = Math.floor(hashi(k, 1, 424) * q), y = Math.floor(hashi(k, 2, 424) * q);
    const c = hashi(k, 3, 424) > 0.5 ? [242, 238, 226] : [136, 128, 118];
    setPx(coast, x, y, c, 0.65);
    if (hashi(k, 4, 424) > 0.55) setPx(coast, x + 1, y, c, 0.45);
  }
  blit(coast, 0, q);

  // BR: Rural meadow / organic soil & wild grass tufts
  const rural = newImg(q, q);
  weathered(rural, [202, 204, 194], 0.28, 0.18, 431);
  applyDirectionalRelief(rural, 0.92, 6, 4, 432);
  for (let k = 0; k < q * q / 32; k++) {
    const x = Math.floor(hashi(k, 1, 433) * q), y = Math.floor(hashi(k, 2, 433) * q);
    const len = 2 + Math.floor(hashi(k, 3, 433) * 3);
    for (let j = 0; j < len; j++) setPx(rural, x, y - j, j === len - 1 ? [234, 232, 216] : [134, 136, 122], 0.42);
  }
  for (let k = 0; k < q * q / 85; k++) {
    const x = Math.floor(hashi(k, 1, 434) * q), y = Math.floor(hashi(k, 2, 434) * q);
    setPx(rural, x, y, hashi(k, 3, 434) > 0.5 ? [226, 220, 204] : [126, 118, 108], 0.60);
  }
  blit(rural, q, q);

  return img;
}

/**
 * PROP-41: Multi-lane asphalt for avenues (256 px) and highways/rings (512×512 with 3 px = ~13 cm stripes,
 * branching tar-sealed cracks, and polished wheel-rut wear tracks).
 */
export function paintMultiLaneAsphalt(kind = 'avenue', size = (kind === 'highway' ? 512 : 256)) {
  const img = newImg(size, size);
  const seed = kind === 'highway' ? 25 : 24;
  weathered(img, [68, 70, 75], 0.24, 0.2, seed);
  applyDirectionalRelief(img, 0.72, 8, 4, seed + 17);
  const specMask = new Float32Array(size * size);
  for (let i = 0; i < specMask.length; i++) specMask[i] = 0.22 + img.hf[i] * 0.16;

  // mineral aggregate
  for (let k = 0; k < size * size / 16; k++) {
    const x = Math.floor(hashi(k, 1, seed + 1) * size), y = Math.floor(hashi(k, 2, seed + 1) * size);
    setPx(img, x, y, hashi(k, 3, seed + 1) > 0.35 ? [122, 122, 120] : [36, 38, 41], 0.5);
  }
  // wheel-rut tyre-wear tracks in the travel lanes (seamless along Y, subtly polished in specular)
  const tracks = kind === 'highway' ? [0.18, 0.35, 0.65, 0.82] : [0.28, 0.36, 0.64, 0.72];
  const rutHalf = Math.max(5, Math.round(size * 0.022));
  for (let y = 0; y < size; y++) {
    for (const tr of tracks) {
      const cx = Math.round(tr * size);
      for (let dx = -rutHalf; dx <= rutHalf; dx++) {
        const fall = 1 - Math.abs(dx) / (rutHalf + 1);
        const px = ((cx + dx) % size + size) % size;
        setPx(img, px, y, [40, 42, 46], 0.16 * fall);
        specMask[y * size + px] = Math.min(1, specMask[y * size + px] + 0.18 * fall);
      }
    }
  }
  // PROP-41: Procedural tar-sealed asphalt cracks (glossy dark tar seams)
  const crackCount = kind === 'highway' ? 14 : 7;
  for (let c = 0; c < crackCount; c++) {
    let cx = Math.floor(hashi(c, 1, seed + 41) * size);
    let cy = Math.floor(hashi(c, 2, seed + 41) * size);
    const steps = Math.floor(size * (0.14 + hashi(c, 3, seed + 41) * 0.24));
    for (let s = 0; s < steps; s++) {
      const px = ((cx % size) + size) % size;
      const py = ((cy % size) + size) % size;
      setPx(img, px, py, [22, 23, 26], 0.78);
      setPx(img, (px + 1) % size, py, [28, 29, 32], 0.35);
      specMask[py * size + px] = Math.min(1, specMask[py * size + px] + 0.35);
      const r = hashi(c * 131 + s, 4, seed + 43);
      cy += r > 0.25 ? 1 : 0;
      cx += r < 0.32 ? -1 : (r > 0.68 ? 1 : 0);
    }
  }

  const S = (v) => Math.max(1, Math.round((v * size) / 256));
  // Highway 512px uses lineW = 3 px (~12.9 cm on 22 m highway); Avenue 256px uses lineW = 2 px (~12.5 cm)
  const lineW = kind === 'highway' ? Math.max(2, Math.round((3 * size) / 512)) : Math.max(2, Math.round((2 * size) / 256));
  const white = [226, 224, 214];
  const yellow = [222, 182, 58];
  const paintLine = (x0, y0, w, h, col) => {
    for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) {
      const wear = 0.72 + 0.22 * hashi(x, y, seed + 9);
      setPx(img, x, y, col, wear);
    }
  };
  const edgeOff = kind === 'highway' ? S(14) : S(26);
  paintLine(edgeOff, 0, lineW, size, white);
  paintLine(size - edgeOff - lineW, 0, lineW, size, white);
  const mid = Math.floor(size / 2);
  paintLine(mid - lineW - 1, 0, lineW, size, yellow);
  paintLine(mid + 2, 0, lineW, size, yellow);
  if (kind === 'highway') {
    const laneXs = [Math.round(size * 0.28), Math.round(size * 0.72)];
    const dashPeriod = Math.floor(size / 4);
    const dashLen = Math.floor(dashPeriod * 0.42);
    for (const lx of laneXs) {
      for (let y = 0; y < size; y += dashPeriod) paintLine(lx, y, lineW, dashLen, white);
    }
  }
  img.specMask = specMask;
  return img;
}

/**
 * PROP-32: Dedicated 128×128 tree bark texture with anisotropic vertical furrows,
 * lichen spots, and base Ambient Occlusion.
 */
export function paintBark(size = 128) {
  const img = newImg(size, size);
  for (let y = 0; y < size; y++) {
    const v = y / size; // 0 = top, 1 = ground base
    const baseAO = v > 0.75 ? (1.0 - ((v - 0.75) / 0.25) * 0.28) : 1.0;
    for (let x = 0; x < size; x++) {
      // Anisotropic vertical furrows: high X frequency (10), low Y frequency (2)
      const furrow = tileFbm(x, y, size, 10, 4, 171, size, 2);
      const ridge = Math.sin((x / size) * Math.PI * 2 * 11 + furrow * 5.2) * 0.5 + 0.5;
      const micro = (hashi(x, y, 173) - 0.5) * 0.12;
      const k = (0.58 + 0.42 * furrow + 0.24 * ridge + micro) * baseAO;
      let col = shade([108, 82, 58], k);
      // Deep bark fissures
      if (furrow < 0.36 && ridge < 0.38) {
        col = shade([52, 38, 26], baseAO);
      }
      setPx(img, x, y, col);
      // Subtle pale-green lichen blotches on upper/mid trunk
      const lichen = tileFbm(x, y, size, 6, 3, 179);
      if (lichen > 0.74 && v < 0.78) {
        setPx(img, x, y, [136, 152, 118], Math.min(0.45, (lichen - 0.74) * 2.4));
      }
    }
  }
  applyDirectionalRelief(img, 1.15, 10, 4, 181, 3);
  return img;
}

/**
 * PROP-32: 128×128 organic leaf-cluster foliage texture with internal twigs/branches
 * and crisp leafy silhouette (uploaded with alpha-preserving mipmaps).
 */
export function paintFoliage(size = 128) {
  const img = newImg(size, size);
  weathered(img, [160, 178, 144], 0.30, 0.14, 131);
  applyDirectionalRelief(img, 1.05, 6, 4, 132);
  // Subtle dark internal branches radiating upward from lower-center
  const cx0 = size >> 1;
  for (let b = 0; b < 5; b++) {
    const ang = -Math.PI * 0.5 + (b - 2) * 0.36;
    const len = size * (0.34 + (b % 2) * 0.10);
    for (let s = 0; s < len; s++) {
      const bx = Math.round(cx0 + Math.cos(ang) * s);
      const by = Math.round(size * 0.80 + Math.sin(ang) * s);
      const w = s < len * 0.4 ? 2 : 1;
      rect(img, bx, by, w, w, [74, 58, 42], 0.55);
    }
  }
  // Layered organic leaf clusters (shadow base -> mid leaf -> sunlit crown tip)
  const leafCount = Math.floor((size * size) / 14);
  for (let k = 0; k < leafCount; k++) {
    const cx = Math.floor(hashi(k, 1, 133) * size), cy = Math.floor(hashi(k, 2, 133) * size);
    const rx = 2 + Math.floor(hashi(k, 3, 133) * (size / 26));
    const ry = Math.max(1, Math.floor(rx * (0.6 + hashi(k, 5, 133) * 0.5)));
    const tone = hashi(k, 4, 133);
    const col = tone > 0.62 ? [228, 240, 198] : (tone > 0.28 ? [162, 186, 136] : [86, 108, 76]);
    for (let dy = -ry; dy <= ry; dy++) for (let dx = -rx; dx <= rx; dx++) {
      if ((dx * dx) / (rx * rx + 0.1) + (dy * dy) / (ry * ry + 0.1) <= 1.0) {
        setPx(img, cx + dx, cy + dy, col, 0.52);
      }
    }
  }
  // Organic leafy tree-crown alpha silhouette
  const d = img.data;
  for (let y = 0; y < size; y++) {
    const ny = (y + 0.5) / size;
    let halfW;
    if (ny < 0.05) {
      halfW = 0;
    } else if (ny < 0.84) {
      const t = (ny - 0.05) / 0.79;
      const dome = Math.sin(Math.pow(t, 0.72) * Math.PI);
      const bough = 0.09 * Math.sin(ny * Math.PI * 7.0);
      halfW = Math.max(0.08, 0.45 * dome + bough + 0.05);
    } else {
      halfW = 0.08;
    }
    for (let x = 0; x < size; x++) {
      const nx = Math.abs((x + 0.5) / size - 0.5);
      const jitter = (tileFbm(x, y, size, 10, 3, 137) - 0.5) * 0.16;
      const inside = nx <= (halfW + (ny < 0.84 ? jitter : 0));
      const idx = (y * size + x) * 4;
      d[idx + 3] = inside ? 255 : 0;
    }
  }
  return img;
}

/** Seamless coastal water with multi-frequency cross-swell and organic PSX glints. */
export function paintWater(size = 256) {
  const img = newImg(size, size);
  const TAU = Math.PI * 2;
  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const n1 = tileFbm(x, y, size, 3, 4, 141);
      const n2 = tileFbm(x, y, size, 7, 3, 149);
      const warp = (n1 - 0.5) * 1.45 + (n2 - 0.5) * 0.55;
      const w1 = Math.sin((v * 5 + u * 2) * TAU + warp * 3.2) * 0.5 + 0.5;
      const w2 = Math.sin((v * 3 - u * 4) * TAU + warp * 2.4 + 1.3) * 0.5 + 0.5;
      const w3 = Math.sin((v * 9 + u * 6) * TAU - warp * 2.1 + 0.7) * 0.5 + 0.5;
      const swell = w1 * 0.48 + w2 * 0.34 + w3 * 0.18;
      const depthMod = (n1 - 0.5) * 0.30 + (n2 - 0.5) * 0.14;
      const k = 0.72 + 0.34 * swell + depthMod;
      setPx(img, x, y, shade([46, 98, 128], k));
      if (swell > 0.80 && n2 > 0.58) {
        const gA = Math.min(0.42, (swell - 0.80) * 2.1);
        setPx(img, x, y, [186, 218, 232], gA);
      } else if (swell < 0.22 && n1 < 0.44) {
        setPx(img, x, y, [26, 62, 86], 0.28);
      }
    }
  }
  applyDirectionalRelief(img, 0.48, 6, 3, 142);
  return img;
}

/** PROP-33: 128×128 brushed painted metal / weathered surface for generic props and lamps. */
export function paintProps(size = 128) {
  const img = newImg(size, size);
  weathered(img, [224, 224, 222], 0.16, 0.12, 151);
  applyDirectionalRelief(img, 0.6, 4, 3, 152);
  // Horizontal brushed metal streaks
  for (let k = 0; k < size * 3; k++) {
    const x = Math.floor(hashi(k, 1, 153) * size), y = Math.floor(hashi(k, 2, 153) * size);
    const len = 6 + Math.floor(hashi(k, 3, 153) * 14);
    const c = hashi(k, 4, 153) > 0.5 ? [246, 246, 244] : [168, 168, 166];
    for (let i = 0; i < len; i++) setPx(img, x + i, y, c, 0.24);
  }
  // Subtle panel seams & corner bolts, kept off the texture's edge rows so the tile wraps cleanly
  // (a seam on row 0 drew a hard line wherever the texture repeated)
  const half = size >> 1, q = size >> 2;
  rect(img, 0, q, size, 1, [148, 148, 146], 0.5);
  rect(img, 0, q + half, size, 1, [148, 148, 146], 0.45);
  for (const [bx, by] of [[5, q + 5], [size - 7, q + 5], [5, q + half + 5], [size - 7, q + half + 5]]) {
    rect(img, bx, by, 2, 2, [120, 122, 126], 0.75);
    setPx(img, bx, by, [244, 244, 242], 0.65);
  }
  return img;
}

const FACADE = {
  glass: { wall: '#2a3440', glass: '#5d7f9c', frame: '#1a1f26', lit: '#f2e4a8' },
  office: { wall: '#a89a88', glass: '#34404c', frame: '#6e6458', lit: '#f0d890' },
  'office-lit': { wall: '#a89a88', glass: '#34404c', frame: '#6e6458', lit: '#f0d890' },
  house: { wall: '#e4ded2', glass: '#3a4652', frame: '#f4f0e6', lit: '#fff4d0' },
  siding: { wall: '#e4ded2' },
  metal: { wall: '#9aa0a6' },
  wood: { wall: '#9a3a2a' },
};

/** Bevelled window cell with variable blinds, interior silhouette, optional AC unit, and sill drip stains. */
function windowCell(img, x, y, w, h, c, panes, seed, kind) {
  const frame = rgb(c.frame), glass = rgb(c.glass), wall = rgb(c.wall);
  rect(img, x - 1, y - 1, w + 2, h + 2, frame);
  rect(img, x - 1, y - 1, w + 2, 1, shade(frame, 1.25));
  rect(img, x - 1, y - 1, 1, h + 2, shade(frame, 1.15));
  rect(img, x - 1, y + h, w + 2, 1, shade(frame, 0.7));
  rect(img, x + w, y - 1, 1, h + 2, shade(frame, 0.75));
  // Interior depth gradient (darker floor, slightly brighter upper ceiling)
  for (let j = 0; j < h; j++) {
    const k = 1.18 - 0.42 * (j / Math.max(1, h));
    rect(img, x, y + j, w, 1, shade(glass, k));
  }
  // Subtle interior silhouette (office partition/desk or residential curtains)
  const h1 = hashi(seed, 1, 701);
  const h2 = hashi(seed, 2, 701);
  const h3 = hashi(seed, 3, 701);
  if (kind === 'house') {
    // Draped curtains on left/right with varying width
    const cw = Math.max(2, Math.round(w * (0.14 + h1 * 0.14)));
    const curCol = h2 > 0.5 ? [216, 206, 186] : [188, 174, 154];
    rect(img, x + 1, y + 1, cw, h - 2, curCol, 0.42);
    rect(img, x + w - cw - 1, y + 1, cw, h - 2, curCol, 0.42);
  } else {
    // Subtle office ceiling grid + occasional interior partition/desk silhouette
    const blindDrop = Math.floor(h * (h1 < 0.25 ? 0.15 : h1 < 0.55 ? 0.38 : h1 < 0.8 ? 0.62 : 0.82));
    for (let bj = y + 2; bj < y + blindDrop; bj += Math.max(2, Math.round(h / 18))) {
      rect(img, x + 1, bj, Math.max(1, w - 2), 1, shade(glass, 1.34), 0.34);
    }
    if (h2 > 0.45 && h > 16) {
      const dh = Math.max(3, Math.round(h * 0.22));
      rect(img, x + Math.round(w * 0.2), y + h - dh, Math.round(w * 0.55), dh, shade(glass, 0.55), 0.55);
    }
  }
  if (panes) {
    rect(img, x + (w >> 1), y, 1, h, frame);
    rect(img, x, y + (h >> 1), w, 1, frame);
  }
  // Sill + shadow + rainwater drip weathering below sill
  rect(img, x - 2, y + h + 1, w + 4, 2, shade(wall, 1.2));
  rect(img, x - 2, y + h + 3, w + 4, 1, shade(wall, 0.72));
  if (h3 > 0.42) {
    const dripH = Math.max(2, Math.round(h * 0.16));
    rect(img, x - 1, y + h + 4, 2, dripH, shade(wall, 0.78), 0.45);
    rect(img, x + w - 1, y + h + 4, 2, Math.max(2, dripH - 2), shade(wall, 0.78), 0.45);
  }
  // Occasional window AC unit on sill (office / house)
  if ((kind === 'office' || kind === 'office-lit' || kind === 'house') && h3 > 0.80 && w >= 12 && h >= 18) {
    const acW = Math.max(6, Math.round(w * 0.42));
    const acH = Math.max(5, Math.round(h * 0.22));
    const acX = x + w - acW - 1;
    const acY = y + h - acH;
    rect(img, acX, acY, acW, acH, [186, 184, 176]);
    rect(img, acX, acY, acW, 1, [224, 222, 214]);
    rect(img, acX + 1, acY + 2, Math.max(2, acW - 3), Math.max(2, acH - 3), [74, 78, 82]);
  }
}

/**
 * PROP-37 & PROP-42:
 * - Multi-storey 4×4 architectural facade atlas (256×512 default = 4 bays × 4 storeys = 16 distinct windows)
 *   for 'glass', 'office', 'office-lit', 'house' (supports explicit square `size` for legacy tests).
 * - Rich corrugated metal with sheet seams, rivets, rust drips, and splash grime.
 * - Rich barn wood with staggered planks, wood knots, grain waves, and nails.
 */
export function paintFacade(kind, size) {
  const c = FACADE[kind] || FACADE.office;
  const isAtlas = kind === 'glass' || kind === 'office' || kind === 'office-lit' || kind === 'house';
  const w = typeof size === 'number' ? size : (isAtlas ? 256 : 128);
  const h = typeof size === 'number' ? size : (isAtlas ? 512 : 128);
  const img = newImg(w, h), wall = rgb(c.wall);
  weathered(img, wall, kind === 'glass' ? 0.08 : 0.16, 0.09, kind.length * 31);
  if (kind !== 'glass') applyDirectionalRelief(img, 0.48, 4, 3, kind.length * 47 + 3, 4);

  if (kind === 'glass') {
    const glassC = rgb(c.glass);
    const frameC = rgb(c.frame);
    const cols = 4, rows = 4;
    const cw = Math.floor(w / cols), ch = Math.floor(h / rows);
    const specMask = new Float32Array(w * h);
    specMask.fill(0.24);
    for (let row = 0; row < rows; row++) {
      const y0 = row * ch;
      const spandrelY = y0 + Math.round(ch * 0.76);
      const spandrelH = ch - Math.round(ch * 0.76);
      for (let col = 0; col < cols; col++) {
        const x0 = col * cw;
        const seed = row * 13 + col * 7 + 19;
        const tintShift = (hashi(col, row, 811) - 0.5) * 0.10;
        const blindDrop = Math.round((spandrelY - y0 - 2) * (0.12 + hashi(col, row, 813) * 0.65));
        const hasDesk = hashi(col, row, 817) > 0.45;
        // Curtain-wall glass pane (no static 45-deg white stripe; Fresnel sky reflection is live in shader!)
        for (let j = y0 + 2; j < spandrelY; j++) {
          const t = (j - (y0 + 2)) / Math.max(1, spandrelY - (y0 + 2));
          const grad = 1.16 - 0.36 * t + tintShift;
          for (let x = x0 + 2; x < x0 + cw - 1; x++) {
            const n = (tileFbm(x, j, w, 6, 2, 71, h, 8) - 0.5) * 0.06;
            setPx(img, x, j, shade(glassC, grad + n));
            specMask[j * w + x] = 0.94;
          }
        }
        // Per-cell blinds & interior office silhouettes
        for (let bj = y0 + 4; bj < y0 + 4 + blindDrop; bj += Math.max(2, Math.round(ch / 20))) {
          rect(img, x0 + 2, bj, Math.max(1, cw - 3), 1, shade(glassC, 0.78), 0.38);
        }
        if (hasDesk && ch >= 32) {
          const dh = Math.max(3, Math.round(ch * 0.14));
          rect(img, x0 + 5, spandrelY - dh, Math.max(4, cw - 10), dh, shade(glassC, 0.52), 0.52);
        }
        // Horizontal transom bar
        const trY = y0 + Math.round(ch * 0.36);
        rect(img, x0, trY, cw, Math.max(1, Math.round(ch / 64)), shade(frameC, 1.18), 0.85);
        // Brushed metallic spandrel panel between floors
        rect(img, x0, spandrelY, cw, spandrelH, shade(wall, 0.86));
        rect(img, x0, spandrelY, cw, Math.max(1, Math.round(ch / 64)), shade(wall, 1.32));
        rect(img, x0, y0 + ch - 1, cw, 1, shade(wall, 0.58));
        // Vertical anodized aluminum mullion at cell left edge (seamless wrap across X)
        const mw = Math.max(1, Math.round(cw / 22));
        rect(img, x0, y0, mw, ch, frameC);
        rect(img, x0 + mw, y0, 1, ch, shade(frameC, 1.65), 0.72);
        for (let j = y0; j < y0 + ch; j++) for (let mx = x0; mx < x0 + mw + 1; mx++) specMask[j * w + (mx % w)] = 0.25;
      }
    }
    applyDirectionalRelief(img, 0.18, 6, 2, 79, 8);
    img.specMask = specMask;
    return img;
  }

  if (kind === 'office' || kind === 'office-lit') {
    const cols = 4, rows = 4;
    const cw = Math.floor(w / cols), ch = Math.floor(h / rows);
    const specMask = new Float32Array(w * h);
    specMask.fill(0.12);
    for (let j = 0; j < h; j += Math.max(2, Math.round(ch / 10))) rect(img, 0, j, w, 1, shade(wall, 0.90), 0.30);
    for (let row = 0; row < rows; row++) {
      const y0 = row * ch;
      const lintelH = Math.max(2, Math.round(ch * 0.09));
      const spandrelH = Math.max(2, Math.round(ch * 0.12));
      rect(img, 0, y0, w, lintelH, shade(wall, 0.88));
      rect(img, 0, y0 + lintelH, w, 1, shade(wall, 0.68));
      rect(img, 0, y0 + ch - spandrelH, w, spandrelH, shade(wall, 0.82));
      rect(img, 0, y0 + ch - spandrelH, w, 1, shade(wall, 1.22));
      for (let col = 0; col < cols; col++) {
        const x0 = col * cw;
        const padX = Math.max(2, Math.round(cw * 0.14));
        const winY = y0 + Math.round(ch * 0.18);
        const winH = Math.max(6, Math.round(ch * 0.58));
        const winW = Math.max(4, cw - padX * 2);
        windowCell(img, x0 + padX, winY, winW, winH, c, false, row * 17 + col * 5 + 3, kind);
        // Vertical center mullion + upper transom
        rect(img, x0 + padX + (winW >> 1), winY, 1, winH, rgb(c.frame));
        rect(img, x0 + padX, winY + Math.round(winH * 0.28), winW, 1, rgb(c.frame));
        // PROP-055: High specular mask on glass panes, matte on masonry/mullions
        const mX = x0 + padX + (winW >> 1), trY = winY + Math.round(winH * 0.28);
        for (let sj = winY; sj < winY + winH && sj < h; sj++) {
          for (let si = x0 + padX; si < x0 + padX + winW && si < w; si++) {
            specMask[sj * w + si] = (si === mX || sj === trY) ? 0.18 : 0.88;
          }
        }
      }
    }
    img.specMask = specMask;
    return img;
  }

  if (kind === 'house' || kind === 'siding') {
    const rows = kind === 'house' ? 4 : 1;
    const cols = kind === 'house' ? 4 : 1;
    const cw = Math.floor(w / cols), ch = Math.floor(h / rows);
    const boardH = Math.max(2, Math.round(ch / 12));
    for (let j = 0; j < h; j += boardH) {
      rect(img, 0, j, w, Math.max(1, Math.round(boardH * 0.2)), shade(wall, 0.82));
      rect(img, 0, j + Math.max(1, Math.round(boardH * 0.2)), w, 1, shade(wall, 1.10), 0.55);
    }
    if (kind === 'siding') return img;
    const specMask = new Float32Array(w * h);
    specMask.fill(0.10);
    const shCol = [68, 72, 76];
    for (let row = 0; row < rows; row++) {
      const y0 = row * ch;
      for (let col = 0; col < cols; col++) {
        const x0 = col * cw;
        const ww = Math.max(6, Math.round(cw * 0.44));
        const wh = Math.max(8, Math.round(ch * 0.48));
        const wx = x0 + Math.round((cw - ww) * 0.5);
        const wy = y0 + Math.round(ch * 0.22);
        windowCell(img, wx, wy, ww, wh, c, true, row * 23 + col * 11 + 7, 'house');
        const sw = Math.max(2, Math.round(cw * 0.10));
        for (const sx of [wx - sw - 2, wx + ww + 2]) {
          rect(img, sx, wy - 1, sw, wh + 2, shCol);
          for (let lj = wy + 1; lj < wy + wh; lj += Math.max(2, Math.round(wh / 12))) {
            rect(img, sx + 1, lj, Math.max(1, sw - 2), 1, shade(shCol, 0.72));
          }
        }
        // PROP-055: High specular mask on house window panes, matte on clapboard & shutters
        const mX = wx + (ww >> 1), mY = wy + (wh >> 1);
        for (let sj = wy; sj < wy + wh && sj < h; sj++) {
          for (let si = wx; si < wx + ww && si < w; si++) {
            specMask[sj * w + si] = (si === mX || sj === mY) ? 0.16 : 0.84;
          }
        }
      }
    }
    img.specMask = specMask;
    return img;
  }

  const s = w / 128;
  const S = (v) => Math.max(1, Math.round(v * s));
  if (kind === 'metal') {
    // PROP-42: Corrugated steel with horizontal sheet lap seams, rivets, rust drips & base splash grime
    const ridges = 16;
    for (let x = 0; x < w; x++) {
      const phase = (x / w) * Math.PI * 2 * ridges;
      const k = 0.80 + 0.28 * Math.sin(phase) + 0.06 * Math.sin(phase * 2.0);
      for (let y = 0; y < h; y++) {
        const baseGrime = y > h * 0.76 ? ((y - h * 0.76) / (h * 0.24)) * 0.30 : 0;
        const cPx = shade(wall, k * (1.0 - baseGrime));
        setPx(img, x, y, cPx, 0.72);
      }
    }
    // Horizontal sheet lap seams + rivets + vertical rust drips
    const seamStep = Math.max(16, S(32));
    for (let y = 0; y < h; y += seamStep) {
      rect(img, 0, y, w, S(2), shade(wall, 0.54), 0.85);
      rect(img, 0, y + S(2), w, 1, shade(wall, 1.28), 0.65);
      for (let x = S(4); x < w; x += S(16)) {
        rect(img, x, y + S(3), S(2), S(2), [66, 68, 72], 0.9);
        setPx(img, x, y + S(3), [190, 194, 198], 0.6);
        if (hashi(x, y, 521) > 0.52) {
          const dripLen = S(6) + Math.floor(hashi(x, y, 523) * S(18));
          for (let d = 0; d < dripLen; d++) {
            const a = (1 - d / dripLen) * 0.48;
            setPx(img, x, y + S(4) + d, [126, 62, 34], a);
            if (d < dripLen * 0.5) setPx(img, x + 1, y + S(4) + d, [112, 54, 30], a * 0.5);
          }
        }
      }
    }
    return img;
  }

  if (kind === 'wood') {
    // PROP-42: Staggered weathered barn planks with grain waves, elliptical wood knots & nail heads
    const pw = Math.max(8, S(16));
    const numPlanks = Math.max(1, Math.floor(w / pw));
    for (let pi = 0; pi < numPlanks; pi++) {
      const x0 = pi * pw;
      const tone = 0.86 + hashi(pi, 0, 41) * 0.28;
      const jointY = Math.floor(hashi(pi, 2, 43) * h);
      rect(img, x0, 0, Math.max(1, S(2)), h, shade(wall, 0.48));
      for (let y = 0; y < h; y++) {
        for (let i = Math.max(1, S(2)); i < pw; i++) {
          const grain = 0.92 + 0.14 * Math.sin((y * 0.28 + pi * 5.3) + Math.sin(y * 0.07 + i * 0.4) * 1.8);
          setPx(img, x0 + i, y, shade(wall, tone * grain), 0.62);
        }
      }
      // Horizontal plank butt-joint + two nail heads
      rect(img, x0 + 1, jointY, pw - 1, 1, shade(wall, 0.42), 0.85);
      setPx(img, x0 + Math.round(pw * 0.35), (jointY + 3) % h, [52, 48, 46], 0.85);
      setPx(img, x0 + Math.round(pw * 0.72), (jointY + 3) % h, [52, 48, 46], 0.85);
      // Occasional dark wood knot
      if (hashi(pi, 5, 47) > 0.45 && pw >= 8) {
        const kx = x0 + Math.round(pw * (0.35 + hashi(pi, 6, 47) * 0.3));
        const ky = Math.floor(hashi(pi, 7, 47) * h);
        const krx = Math.max(1, S(2)), kry = Math.max(2, S(4));
        for (let dy = -kry; dy <= kry; dy++) for (let dx = -krx; dx <= krx; dx++) {
          const d2 = (dx * dx) / (krx * krx) + (dy * dy) / (kry * kry);
          if (d2 <= 1.0) setPx(img, kx + dx, ky + dy, shade(wall, 0.45 + 0.2 * d2), 0.78);
        }
      }
    }
    // Top trim rail + nails
    rect(img, 0, 0, w, S(6), [228, 222, 210]);
    rect(img, 0, S(6), w, S(2), shade(wall, 0.48));
    for (let x = S(4); x < w; x += pw) setPx(img, x + (pw >> 1), S(3), [74, 70, 66], 0.85);
    return img;
  }
  return img;
}

/**
 * PROP-37 & PROP-38: 4×4 multi-storey emissive window mask (256×512).
 * Paints ALL 16 window interiors as a crisp neutral mask (mullions/frames/blinds masked black)
 * so the fragment shader's deterministic per-window hash turns individual windows ON/OFF with
 * 2700K/5200K color variation — completely eliminating repeating vertical barcode stripes.
 */
export function paintFacadeEmissive(kind, w = 256, h = 512) {
  const img = newImg(w, h);
  for (let i = 3; i < img.data.length; i += 4) img.data[i] = 255;
  const cols = 4, rows = 4;
  const cw = Math.floor(w / cols), ch = Math.floor(h / rows);

  if (kind === 'glass') {
    for (let row = 0; row < rows; row++) {
      const y0 = row * ch;
      const spandrelY = y0 + Math.round(ch * 0.76);
      const trY = y0 + Math.round(ch * 0.36);
      for (let col = 0; col < cols; col++) {
        const x0 = col * cw;
        const mw = Math.max(1, Math.round(cw / 22));
        const blindStep = Math.max(3, Math.round(ch / 18));
        for (let j = y0 + 3; j < spandrelY - 1; j++) {
          const t = (j - y0) / Math.max(1, spandrelY - y0);
          const warm = 0.74 + 0.26 * t;
          const blind = (j % blindStep < 1) ? 0.72 : 1.0;
          rect(img, x0 + mw + 2, j, Math.max(1, cw - mw - 4), 1, shade([242, 242, 242], warm * blind));
        }
        rect(img, x0, trY, cw, Math.max(2, Math.round(ch / 56)), [0, 0, 0]);
      }
    }
  } else if (kind === 'office' || kind === 'office-lit') {
    for (let row = 0; row < rows; row++) {
      const y0 = row * ch;
      for (let col = 0; col < cols; col++) {
        const x0 = col * cw;
        const padX = Math.max(2, Math.round(cw * 0.14));
        const winY = y0 + Math.round(ch * 0.18);
        const winH = Math.max(6, Math.round(ch * 0.58));
        const winW = Math.max(4, cw - padX * 2);
        const blindStep = Math.max(3, Math.round(ch / 20));
        for (let j = 1; j < winH - 1; j++) {
          const grad = 0.76 + 0.24 * (j / winH);
          const blind = (j % blindStep < 1) ? 0.78 : 1.0;
          rect(img, x0 + padX + 1, winY + j, Math.max(1, winW - 2), 1, shade([248, 244, 236], grad * blind));
        }
        rect(img, x0 + padX + (winW >> 1), winY, 1, winH, [0, 0, 0]);
        rect(img, x0 + padX, winY + Math.round(winH * 0.28), winW, 1, [0, 0, 0]);
      }
    }
  } else if (kind === 'house') {
    for (let row = 0; row < rows; row++) {
      const y0 = row * ch;
      for (let col = 0; col < cols; col++) {
        const x0 = col * cw;
        const ww = Math.max(6, Math.round(cw * 0.44));
        const wh = Math.max(8, Math.round(ch * 0.48));
        const wx = x0 + Math.round((cw - ww) * 0.5);
        const wy = y0 + Math.round(ch * 0.22);
        for (let j = 1; j < wh - 1; j++) {
          const grad = 0.76 + 0.24 * (j / wh);
          rect(img, wx + 1, wy + j, Math.max(1, ww - 2), 1, shade([252, 246, 232], grad));
        }
        rect(img, wx + (ww >> 1), wy, 1, wh, [0, 0, 0]);
        rect(img, wx, wy + (wh >> 1), ww, 1, [0, 0, 0]);
      }
    }
  }
  return img;
}

/** Flat-roof membrane with gravel and seams. */
export function paintRoof(size = 128) {
  const img = newImg(size, size);
  weathered(img, [92, 88, 84], 0.3, 0.28, 31);
  applyDirectionalRelief(img, 0.75, 6, 3, 35);
  for (let k = 0; k < size * size / 10; k++) {
    const x = Math.floor(hashi(k, 1, 32) * size), y = Math.floor(hashi(k, 2, 32) * size);
    setPx(img, x, y, hashi(k, 3, 32) > 0.5 ? [140, 134, 126] : [56, 54, 52], 0.5);
  }
  for (let y = 0; y < size; y += size / 2) rect(img, 0, y, size, 1, [60, 58, 56], 0.7);
  return img;
}

/** PROP-41: Dedicated 128×128 pitched roof shingles texture (overlapping staggered tabs + mineral grit). */
export function paintShingles(size = 128) {
  const img = newImg(size, size);
  weathered(img, [176, 174, 172], 0.16, 0.14, 331);
  const courses = 8;
  const ch = Math.floor(size / courses);
  const tabW = Math.floor(size / 4);
  for (let row = 0; row < courses; row++) {
    const y0 = row * ch;
    const offset = (row % 2) * (tabW >> 1);
    for (let t = 0; t < 4; t++) {
      const tx = (t * tabW + offset) % size;
      const tone = 0.88 + hashi(t, row, 337) * 0.24;
      for (let j = 0; j < ch; j++) {
        const grad = 0.90 + 0.16 * (1 - j / ch);
        for (let i = 0; i < tabW; i++) {
          setPx(img, (tx + i) % size, y0 + j, shade([176, 174, 172], tone * grad), 0.72);
        }
      }
      // Vertical tab cutout slot
      rect(img, tx, y0 + Math.round(ch * 0.35), 2, ch - Math.round(ch * 0.35), [64, 62, 60], 0.82);
    }
    // Overlapping course shadow lip + highlight edge
    rect(img, 0, y0 + ch - 2, size, 2, [58, 56, 54], 0.78);
    rect(img, 0, y0, size, 1, [224, 222, 218], 0.35);
  }
  applyDirectionalRelief(img, 0.65, 8, 3, 341);
  return img;
}

/** PROP-059: 2x2 grid of weathered sidewalk concrete slabs (3.0 m tile at 256×256 px). */
export function paintSidewalk(size = 256) {
  const img = newImg(size, size);
  const half = size >> 1;
  const jw = Math.max(1, Math.round(size / 128));
  weathered(img, [176, 174, 168], 0.18, 0.14, 41);
  const slabTone = [1.03, 0.96, 0.98, 1.02];
  for (let y = 0; y < size; y++) {
    const sy = y < half ? 0 : 1;
    for (let x = 0; x < size; x++) {
      const sx = x < half ? 0 : 1;
      const k = slabTone[sy * 2 + sx];
      const i = (y * size + x) * 4;
      img.data[i] = Math.min(255, img.data[i] * k);
      img.data[i + 1] = Math.min(255, img.data[i + 1] * k);
      img.data[i + 2] = Math.min(255, img.data[i + 2] * k);
    }
  }
  applyDirectionalRelief(img, 0.58, 6, 4, 45);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const onJoint = (x < jw || y < jw || (x >= half && x < half + jw) || (y >= half && y < half + jw));
    const onLip = (!onJoint && (x < jw * 2 || y < jw * 2 || (x >= half + jw && x < half + jw * 2) || (y >= half + jw && y < half + jw * 2)));
    if (onJoint) {
      setPx(img, x, y, [92, 90, 86], 0.84);
      img.hf[y * size + x] = Math.max(0, img.hf[y * size + x] - 0.35);
    } else if (onLip) {
      setPx(img, x, y, [208, 206, 200], 0.44);
    }
  }
  const flecks = Math.round((size * size) / 220);
  for (let k = 0; k < flecks; k++) {
    const x = Math.floor(hashi(k, 1, 42) * size), y = Math.floor(hashi(k, 2, 42) * size);
    setPx(img, x, y, hashi(k, 3, 42) > 0.5 ? [96, 94, 90] : [216, 214, 208], 0.44);
  }
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const n = tileFbm(x, y, size, 3, 3, 43);
    if (n > 0.62) setPx(img, x, y, [126, 122, 116], Math.min(0.24, (n - 0.62) * 1.4));
  }
  return img;
}

/** PROP-33: 128×128 weathered thermoplastic road paint for crossings. */
export function paintPaint(size = 128) {
  const img = newImg(size, size);
  weathered(img, [232, 230, 222], 0.24, 0.16, 51);
  applyDirectionalRelief(img, 0.45, 6, 3, 53);
  for (let k = 0; k < size * size / 10; k++) {
    setPx(img, Math.floor(hashi(k, 1, 52) * size), Math.floor(hashi(k, 2, 52) * size), [120, 120, 118], 0.45);
  }
  return img;
}

/** PROP-33: 128×128 brushed painted metal & grime for street furniture (tinted by vertex color). */
export function paintGrime(size = 128) {
  const img = newImg(size, size);
  weathered(img, [232, 232, 230], 0.16, 0.12, 61);
  applyDirectionalRelief(img, 0.52, 6, 3, 63);
  // Brushed streaks + subtle edge wear & rivets
  for (let k = 0; k < size * 2; k++) {
    const x = Math.floor(hashi(k, 1, 62) * size), y = Math.floor(hashi(k, 2, 62) * size);
    const len = 4 + Math.floor(hashi(k, 3, 62) * 10);
    for (let i = 0; i < len; i++) setPx(img, x + i, y, [196, 196, 194], 0.35);
  }
  rect(img, 0, size - 6, size, 6, [172, 166, 158], 0.40);
  for (const [bx, by] of [[4, 4], [size - 6, 4], [4, size - 8], [size - 6, size - 8]]) {
    rect(img, bx, by, 2, 2, [140, 140, 142], 0.75);
  }
  return img;
}

/** Metallic-flake car body texture for parked cars (tinted by vertex color). */
export function paintParkedCar(size = 128) {
  const img = newImg(size, size);
  for (let y = 0; y < size; y++) {
    const v = y / size;
    const skyGlow = v < 0.36 ? (1 - v / 0.36) * 20 : 0;
    const midBand = Math.exp(-Math.pow((v - 0.45) / 0.10, 2)) * -14;
    const rocker = v > 0.76 ? Math.pow((v - 0.76) / 0.24, 1.4) * -36 : 0;
    for (let x = 0; x < size; x++) {
      const flake = (hashi(x, y, 607) - 0.5) * 10;
      const n = (tileFbm(x, y, size, 4, 2, 613) - 0.5) * 8;
      let lum = 216 + skyGlow + midBand + rocker + flake + n;
      if (y === (size >> 1) - 1 || x === (size >> 1) - 1) lum *= 0.55;
      else if (y === (size >> 1) || x === (size >> 1)) lum += 14;
      setPx(img, x, y, shade([lum, lum + 1, lum + 3], 1));
    }
  }
  applyDirectionalRelief(img, 0.18, 6, 2, 619);
  return img;
}

/** Shop types in storefront-atlas order: slot k holds two window bays for that kind of shop. */
export const STOREFRONT_SLOTS = ['diner', 'grocery', 'pharmacy', 'laundry', 'hardware', 'barber', 'bar', 'video', 'books', 'cafe'];

/**
 * PROP-42: Native 128×128 per-bay storefront atlas (256×2048, ZERO 2× pixel doubling)
 * with internal ceiling AO, shelf/counter cast shadows, perspective floor lines,
 * crisp 1 px mullion highlights, glass sheen, and legible signs.
 */
export function paintStorefrontAtlas() {
  const img = newImg(256, 2048);
  const BACK = {
    diner: [224, 196, 150], grocery: [232, 228, 206], pharmacy: [236, 242, 242], laundry: [222, 234, 240], hardware: [214, 202, 172],
    barber: [218, 208, 188], bar: [78, 50, 38], video: [92, 78, 140], books: [214, 182, 120], cafe: [226, 200, 160],
  };
  const pal = [[180, 60, 50], [60, 110, 170], [220, 200, 90], [80, 150, 90], [230, 230, 220], [200, 120, 60], [140, 70, 140]];
  const FONT3X5 = {
    O: ['111', '101', '101', '101', '111'], P: ['111', '101', '111', '100', '100'],
    E: ['111', '100', '110', '100', '111'], N: ['101', '111', '111', '101', '101'],
    S: ['111', '100', '111', '001', '111'], A: ['010', '101', '111', '101', '101'],
    L: ['100', '100', '100', '100', '111'], C: ['111', '100', '100', '100', '111'],
    F: ['111', '100', '110', '100', '100'], B: ['110', '101', '110', '101', '110'],
    R: ['110', '101', '110', '101', '101'], X: ['101', '101', '010', '101', '101'],
  };
  STOREFRONT_SLOTS.forEach((type, slot) => {
    for (let v = 0; v < 2; v++) {
      const ox = v * 128, oy = slot * 128, seed = slot * 7 + v;
      // Native 1:1 128x128 pixel drawing helpers (no 2x pixel doubling!)
      const R = (x, y, w, h, c, a = 1) => rect(img, ox + x, oy + y, Math.max(1, w), Math.max(1, h), c, a);
      const P = (x, y, c, a = 1) => setPx(img, ox + x, oy + y, c, a);
      const drawWord = (word, sx, sy, c, scale = 2) => {
        for (let ci = 0; ci < word.length; ci++) {
          const g = FONT3X5[word[ci]];
          if (!g) continue;
          for (let gy = 0; gy < 5; gy++) for (let gx = 0; gx < 3; gx++) {
            if (g[gy][gx] === '1') rect(img, ox + sx + ci * 4 * scale + gx * scale, oy + sy + gy * scale, scale, scale, c);
          }
        }
      };
      const disc = (cx, cy, r, c, a = 1) => {
        for (let j = -r; j <= r; j++) for (let i = -r; i <= r; i++) {
          if (i * i + j * j <= r * r + r * 0.4) setPx(img, ox + cx + i, oy + cy + j, c, a);
        }
      };
      const h = (a, b) => hashi(a, b, 900 + seed);

      // Outer structural frame
      R(0, 0, 128, 128, [48, 46, 44]);
      const back = BACK[type];
      // Interior wall with deep ceiling AO gradient (top darkened to simulate recessed ceiling)
      for (let j = 20; j < 104; j++) {
        const t = (j - 20) / 84;
        const ceilAO = t < 0.16 ? (0.58 + 0.42 * (t / 0.16)) : 1.0;
        const depthFade = 0.72 + 0.36 * (1 - t);
        R(6, j, 116, 1, shade(back, ceilAO * depthFade));
      }
      // Interior floor with subtle converging perspective tile/plank lines
      R(6, 94, 116, 10, shade(back, 0.52));
      for (let j = 94; j < 104; j++) {
        const ft = (j - 94) / 10;
        if (j === 96 || j === 99 || j === 102) R(6, j, 116, 1, shade(back, 0.38), 0.55);
        for (let ln = -3; ln <= 3; ln++) {
          const px = Math.round(64 + ln * (14 + ft * 8));
          if (px > 6 && px < 121) P(px, j, shade(back, 0.36), 0.55);
        }
      }

      if (type === 'diner') {
        if (v === 0) {
          R(16, 26, 96, 15, [36, 30, 26]);
          R(17, 27, 94, 1, [88, 76, 62]);
          for (let x = 20; x < 108; x += 3) if (h(x, 1) > 0.32) R(x, 30 + (x % 6 ? 0 : 4), 2, 2, [242, 232, 200]);
          R(6, 66, 116, 6, [176, 44, 40]);
          R(6, 66, 116, 1, [226, 96, 88]);
          R(6, 72, 116, 14, [214, 210, 198]);
          R(6, 72, 116, 2, [110, 106, 98], 0.55); // under-counter shadow
          for (let x = 16; x < 118; x += 18) {
            R(x, 86, 2, 9, [156, 158, 162]);
            R(x - 5, 81, 12, 4, [190, 40, 36]);
            R(x - 4, 81, 10, 1, [238, 100, 92]);
          }
          for (let x = 24; x < 116; x += 32) {
            R(x, 42, 1, 10, [54, 54, 58]);
            R(x - 5, 52, 11, 4, [252, 224, 142]);
          }
        } else {
          for (const x of [10, 68]) {
            R(x, 56, 8, 36, [168, 38, 34]); R(x + 38, 56, 8, 36, [168, 38, 34]);
            R(x + 12, 68, 22, 4, [238, 236, 228]); R(x + 12, 72, 22, 2, [90, 86, 80], 0.45);
            R(x + 21, 72, 4, 20, [126, 128, 132]);
            R(x + 18, 63, 4, 5, [230, 196, 76]); R(x + 26, 64, 4, 4, [196, 74, 56]);
          }
          for (let x = 6; x < 122; x += 8) {
            R(x, 94, 4, 10, [238, 236, 226]); R(x + 4, 94, 4, 10, [38, 38, 42]);
          }
          const n = [255, 74, 86];
          R(34, 24, 58, 2, n); R(34, 42, 58, 2, n); R(34, 24, 2, 20, n); R(90, 24, 2, 20, n);
          drawWord('OPEN', 47, 29, [255, 226, 212], 2);
        }
      } else if (type === 'grocery') {
        for (let r = 0; r < 3; r++) {
          const y = 36 + r * 14;
          R(6, y, 116, 2, [118, 96, 76]);
          R(6, y + 2, 116, 2, [50, 42, 34], 0.42); // shelf cast shadow
          for (let x = 8; x < 118; x += 4) {
            const bh = 6 + Math.floor(h(x, r + 3) * 4);
            R(x, y - bh, 3, bh, shade(pal[Math.floor(h(x, r) * 7)], 0.85 + h(r, x) * 0.25));
          }
        }
        for (let b = 0; b < 4; b++) {
          const x = 8 + b * 28, c = [[200, 40, 36], [240, 140, 40], [110, 170, 60], [236, 210, 70]][(b + v) % 4];
          R(x, 80, 25, 14, [132, 96, 60]); R(x, 80, 25, 2, [172, 132, 90]);
          R(x, 86, 25, 1, [92, 66, 40]);
          for (let i = 0; i < 6; i++) disc(x + 4 + i * 4, 77 + (i % 2) * 2, 2, shade(c, 0.85 + h(b, i) * 0.3));
        }
        if (v === 1) { R(70, 22, 48, 22, [210, 30, 30]); R(71, 23, 46, 1, [245, 110, 100]); drawWord('SALE', 78, 28, [250, 246, 236], 2); }
      } else if (type === 'pharmacy') {
        for (let r = 0; r < 4; r++) {
          const y = 34 + r * 14;
          R(6, y, 116, 2, [200, 204, 206]);
          R(6, y + 2, 116, 2, [120, 128, 134], 0.35);
          for (let x = 8; x < 118; x += 5) {
            R(x, y - 9, 4, 9, shade([[180, 210, 230], [240, 200, 210], [250, 250, 250], [190, 230, 190]][Math.floor(h(x, r) * 4)], 0.9 + h(r, x) * 0.15));
          }
        }
        R(6, 88, 116, 6, [220, 226, 230]);
        if (v === 0) { const g = [38, 168, 82]; R(52, 40, 24, 8, g); R(60, 32, 8, 24, g); }
        else { R(20, 60, 88, 8, [40, 90, 160]); drawWord('RX', 54, 62, [245, 248, 252], 1); }
      } else if (type === 'laundry') {
        const rows = v === 0 ? [64] : [40, 66];
        for (const y of rows) for (let x = 12; x < 102; x += 26) {
          R(x, y, 24, 24, [226, 228, 224]); R(x, y, 24, 2, [250, 250, 250]); R(x + 22, y, 2, 24, [148, 150, 148]);
          disc(x + 12, y + 14, 8, [86, 92, 100]); disc(x + 12, y + 14, 6, [118, 168, 198]);
          disc(x + 9, y + 11, 2, [230, 246, 252], 0.75);
          R(x + 4, y + 3, 7, 2, [58, 60, 64]);
        }
        if (v === 0) R(6, 28, 116, 3, [250, 252, 255]);
      } else if (type === 'hardware') {
        R(6, 24, 116, 44, [176, 146, 104]);
        for (let j = 26; j < 68; j += 5) for (let i = 10; i < 120; i += 5) P(i, j, [112, 88, 58]);
        for (let t = 0; t < 7; t++) {
          const x = 12 + t * 16, c = [[70, 70, 76], [200, 70, 40], [60, 60, 66], [230, 190, 40]][t % 4];
          R(x, 30, 3, 20, c); R(x - 2, 30, 7, 4, c);
        }
        for (let x = 8; x < 118; x += 10) {
          R(x, 78, 8, 14, shade(pal[Math.floor(h(x, 3) * 7)], 0.9));
          R(x, 78, 8, 2, [210, 210, 206]);
        }
        if (v === 1) { const o = [236, 140, 30]; R(88, 28, 2, 66, o); R(104, 28, 2, 66, o); for (let y = 34; y < 92; y += 10) R(88, y, 18, 2, o); }
      } else if (type === 'barber') {
        if (v === 0) {
          R(16, 26, 96, 30, [96, 92, 84]); R(18, 28, 92, 26, [170, 196, 210]);
          R(26, 32, 3, 18, [236, 246, 250], 0.5);
          for (const x of [28, 76]) {
            R(x, 66, 24, 14, [30, 28, 28]); R(x + 2, 56, 20, 12, [142, 26, 26]);
            R(x + 10, 80, 4, 12, [190, 192, 198]); R(x + 4, 90, 16, 2, [190, 192, 198]);
          }
        } else {
          for (let j = 24; j < 94; j++) for (let i = 12; i < 22; i++) {
            P(i, j, [[220, 40, 40], [250, 250, 250], [40, 70, 170], [250, 250, 250]][((i + j) >> 2) % 4]);
          }
          R(44, 28, 32, 40, [236, 228, 200]); R(48, 32, 24, 20, [80, 60, 50]);
          R(48, 56, 24, 2, [60, 60, 60]); R(48, 60, 18, 2, [60, 60, 60]);
          R(88, 66, 24, 14, [30, 28, 28]); R(90, 56, 20, 12, [142, 26, 26]);
        }
      } else if (type === 'bar') {
        R(6, 32, 116, 2, [110, 80, 50]); R(6, 50, 116, 2, [110, 80, 50]);
        for (let r = 0; r < 2; r++) for (let x = 10; x < 118; x += 6) {
          const c = [[230, 160, 60], [120, 190, 90], [200, 210, 220], [170, 70, 40]][Math.floor(h(x, r) * 4)];
          R(x, 22 + r * 18, 4, 10, c); R(x + 1, 19 + r * 18, 2, 3, shade(c, 0.65));
        }
        R(6, 70, 116, 6, [92, 52, 30]); R(6, 76, 116, 18, [58, 32, 20]);
        const n = v === 0 ? [80, 200, 255] : [255, 80, 140];
        disc(64, 58, 10, n, 0.55); disc(64, 58, 7, back, 0.9);
        drawWord('BAR', 53, 55, n, 1);
      } else if (type === 'video') {
        for (let k = 0; k < 4; k++) {
          const x = 8 + k * 28, c = [[230, 60, 50], [40, 160, 220], [240, 200, 40], [140, 230, 120]][(k + v) % 4];
          R(x, 24, 24, 34, [20, 20, 24]); R(x + 2, 26, 20, 30, c); disc(x + 12, 38, 6, shade(c, 0.45)); R(x + 4, 50, 16, 4, [250, 250, 240]);
        }
        for (let r = 0; r < 2; r++) {
          const y = 74 + r * 10;
          R(6, y, 116, 2, [60, 50, 80]);
          for (let x = 8; x < 118; x += 3) R(x, y - 8, 2, 8, shade(pal[Math.floor(h(x, r + 5) * 7)], 1.1));
        }
      } else if (type === 'books') {
        for (let r = 0; r < 3; r++) {
          const y = 44 + r * 18;
          R(6, y, 116, 3, [92, 70, 48]);
          R(6, y + 3, 116, 2, [46, 34, 22], 0.45);
          for (let x = 8; x < 118; x += 3) {
            const bh = 10 + Math.floor(h(x, r) * 5);
            R(x, y - bh, 2, bh, shade(pal[Math.floor(h(r, x) * 7)], 0.72 + h(x, r + 9) * 0.35));
          }
        }
        if (v === 1) { R(28, 80, 72, 6, [120, 84, 52]); for (let k = 0; k < 5; k++) R(32 + k * 14, 72, 10, 8, pal[k]); }
      } else if (type === 'cafe') {
        R(16, 26, 46, 24, [30, 36, 32]);
        drawWord('CAFE', 23, 33, [238, 234, 220], 1);
        if (v === 0) {
          R(6, 68, 116, 4, [110, 70, 44]); R(6, 72, 116, 20, [200, 220, 224]);
          for (let x = 12; x < 116; x += 8) disc(x, 82, 3, [[150, 90, 50], [230, 160, 170], [220, 180, 90]][x % 3]);
          R(80, 28, 28, 24, [86, 58, 40]); disc(94, 40, 6, [230, 220, 200]);
        } else {
          for (const x of [28, 84]) {
            R(x - 12, 72, 24, 4, [120, 80, 50]); R(x - 2, 76, 4, 16, [60, 60, 60]);
            R(x - 20, 68, 4, 24, [80, 60, 50]); R(x + 16, 68, 4, 24, [80, 60, 50]);
          }
          disc(112, 80, 8, [60, 130, 60]); R(108, 86, 10, 8, [150, 90, 60]);
        }
      }
      // Subtle glass sheen reflection + kickplate + transom + crisp 1 px mullion bevels
      for (let j = 20; j < 104; j++) {
        const rx = 16 + Math.floor((j - 20) * 0.9);
        if (rx < 120) { P(rx, j, [255, 250, 238], 0.22); P(rx + 1, j, [255, 250, 238], 0.12); }
      }
      R(0, 104, 128, 24, [68, 64, 60]); R(0, 104, 128, 2, [126, 122, 116]);
      R(6, 4, 116, 12, [68, 84, 98]); R(6, 16, 116, 2, [40, 42, 46]);
      R(0, 0, 2, 128, [96, 94, 90]); R(126, 0, 2, 128, [28, 28, 30]);
    }
  });
  return img;
}

/**
 * PROP-33: High-detail doors at 128×256 (garage 128×128):
 * recessed panels, anisotropic wood grain, metallic handle, protective kickplate & glass transom.
 */
export function paintDoor(kind, w = (kind === 'garage' ? 128 : 128), h = (kind === 'garage' ? 128 : 256)) {
  const img = newImg(w, h);
  const sx = w / 128, sy = h / (kind === 'garage' ? 128 : 256);
  const X = (v) => Math.max(0, Math.round(v * sx));
  const Y = (v) => Math.max(0, Math.round(v * sy));
  const W = (v) => Math.max(1, Math.round(v * sx));
  const H = (v) => Math.max(1, Math.round(v * sy));

  if (kind === 'garage') {
    weathered(img, [224, 222, 214], 0.10, 0.08, 83);
    for (let p = 0; p < 4; p++) {
      const y0 = Math.floor((p * h) / 4);
      const ph = Math.floor(h / 4);
      rect(img, 0, y0, w, 2, [142, 140, 134]);
      rect(img, 0, y0 + 2, w, 1, [248, 246, 240]);
      for (let x = W(6); x < w - W(6); x += W(30)) {
        rect(img, x, y0 + H(5), W(24), ph - H(10), [234, 232, 226]);
        rect(img, x, y0 + H(5), W(24), 2, [190, 188, 180]);
        rect(img, x, y0 + ph - H(6), W(24), 1, [250, 248, 244]);
      }
    }
    // Top glazed window row
    for (let x = W(8); x < w - W(8); x += W(28)) {
      rect(img, x, Y(8), W(22), H(14), [52, 64, 74]);
      rect(img, x + 2, Y(10), W(18), H(10), [84, 102, 118]);
    }
    rect(img, 0, h - H(4), w, H(4), [52, 50, 48]); // rubber seal
    applyDirectionalRelief(img, 0.35, 6, 3, 89);
    return img;
  }

  if (kind === 'house') {
    // Rich anisotropic wood grain
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const g = tileFbm(x, y, w, 12, 3, 81, h, 3);
      const wave = Math.sin(x * 0.45 + g * 4.5) * 0.08;
      setPx(img, x, y, shade([118, 68, 42], 0.86 + g * 0.24 + wave));
    }
    // Transom window at top with muntins
    rect(img, X(14), Y(10), W(100), H(32), [58, 44, 34]);
    for (let j = Y(14); j < Y(38); j++) {
      const k = 1.25 - 0.35 * ((j - Y(14)) / Math.max(1, H(24)));
      rect(img, X(18), j, W(92), 1, shade([78, 98, 116], k));
    }
    rect(img, X(48), Y(14), W(3), H(24), [58, 44, 34]);
    rect(img, X(78), Y(14), W(3), H(24), [58, 44, 34]);
    // 4 recessed beveled wood panels
    for (const [py, ph] of [[54, 72], [140, 82]]) {
      for (const [px, pw] of [[16, 42], [70, 42]]) {
        rect(img, X(px), Y(py), W(pw), H(ph), [96, 54, 34]);
        rect(img, X(px), Y(py), W(pw), H(3), [64, 36, 22]);
        rect(img, X(px), Y(py), W(3), H(ph), [64, 36, 22]);
        rect(img, X(px), Y(py + ph - 3), W(pw), H(3), [158, 102, 68]);
        rect(img, X(px + pw - 3), Y(py), W(3), H(ph), [158, 102, 68]);
      }
    }
    // Brass escutcheon plate + handle + deadbolt
    rect(img, X(102), Y(126), W(12), H(28), [182, 152, 74]);
    rect(img, X(104), Y(134), W(8), H(8), [232, 204, 106]);
    rect(img, X(106), Y(128), W(4), H(4), [210, 182, 92]);
    // Protective brass kickplate at bottom
    rect(img, X(6), h - H(18), W(116), H(16), [176, 148, 76]);
    rect(img, X(6), h - H(18), W(116), H(2), [228, 200, 118]);
    return img;
  }

  // Shop / Lobby double glass doors
  const glass = kind === 'shop' ? [200, 170, 112] : [148, 140, 118];
  rect(img, 0, 0, w, h, [42, 40, 38]);
  // Top transom bar
  rect(img, X(6), Y(6), W(116), H(26), shade(glass, 0.72));
  rect(img, 0, Y(34), w, H(5), [58, 56, 54]);
  for (const x0 of [8, 68]) {
    for (let j = Y(44); j < h - H(28); j++) {
      const t = (j - Y(44)) / Math.max(1, h - H(72));
      rect(img, X(x0), j, W(52), 1, shade(glass, 0.75 + 0.35 * (1 - t)));
    }
    // Metallic push bar + highlight
    rect(img, X(x0 + 6), Y(126), W(40), H(7), [184, 186, 190]);
    rect(img, X(x0 + 6), Y(126), W(40), H(2), [232, 234, 238]);
  }
  // Kickplate
  rect(img, 0, h - H(24), w, H(24), [68, 66, 62]);
  rect(img, 0, h - H(24), w, H(2), [132, 128, 122]);
  if (kind === 'shop') {
    rect(img, X(16), Y(68), W(36), H(18), [204, 38, 30]);
    rect(img, X(18), Y(70), W(32), H(14), [244, 236, 224]);
  }
  return img;
}

/** PROP-33: 128×128 woven canvas awning with textile grain, scalloped valance shadow & sun fading. */
export function paintAwning(size = 128) {
  const img = newImg(size, size);
  const stripeW = Math.max(4, size >> 2);
  for (let y = 0; y < size; y++) {
    const v = y / size;
    const sunBleach = 1.0 + (1 - v) * 0.08;
    const valanceShade = v > 0.84 ? (1.0 - ((v - 0.84) / 0.16) * 0.24) : 1.0;
    for (let x = 0; x < size; x++) {
      const stripe = Math.floor(x / stripeW) % 2 === 0;
      // Woven canvas cross-hatch textile micro-grain
      const weave = ((x & 1) ^ (y & 1)) ? 1.04 : 0.96;
      const base = stripe ? [232, 232, 230] : [132, 132, 132];
      setPx(img, x, y, shade(base, weave * sunBleach * valanceShade));
    }
  }
  // Scalloped valance crease shadow at 84%
  const creaseY = Math.floor(size * 0.84);
  rect(img, 0, creaseY, size, 2, [70, 70, 72], 0.65);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const n = tileFbm(x, y, size, 3, 3, 91);
    if (n > 0.54) setPx(img, x, y, [56, 56, 58], (n - 0.54) * 0.55);
  }
  return img;
}

/** PROP-33: 128×128 interior floors: checker tiles, wood planks with knots, woven carpet. */
export function paintFloor(kind, size = 128) {
  const img = newImg(size, size);
  if (kind === 'tile') {
    const t = size / 4;
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const dark = (Math.floor(x / t) + Math.floor(y / t)) % 2 === 1;
      const g = (hashi(x, y, 101) - 0.5) * 0.08;
      setPx(img, x, y, shade(dark ? [66, 70, 74] : [214, 210, 198], 1 + g));
      if (x % t === 0 || y % t === 0) setPx(img, x, y, [104, 102, 96], 0.80);
      else if (x % t === 1 || y % t === 1) setPx(img, x, y, [234, 230, 220], 0.30);
    }
  } else if (kind === 'wood') {
    weathered(img, [150, 104, 64], 0.12, 0.1, 103);
    const pw = size / 8;
    for (let x = 0; x < size; x++) {
      const row = Math.floor(x / pw);
      for (let y = 0; y < size; y++) {
        const g = Math.sin((y + row * 13) * 0.32 + Math.sin(y * 0.09 + row) * 2) * 0.09;
        setPx(img, x, y, shade([150, 104, 64], 0.9 + g + (row % 3) * 0.05));
        if (x % pw === 0 || (y + row * 29) % size === 0) setPx(img, x, y, [66, 42, 24], 0.82);
      }
    }
  } else {
    weathered(img, [92, 82, 104], 0.15, 0.22, 105);
    for (let y = 0; y < size; y += 4) for (let x = ((y / 4) % 2) * 2; x < size; x += 4) setPx(img, x, y, [120, 108, 134], 0.48);
  }
  // PROP-055: Populate heightfield + specular mask for Phong interior floors
  applyDirectionalRelief(img, kind === 'carpet' ? 0.52 : 0.36, 6, 3, kind === 'tile' ? 102 : kind === 'wood' ? 104 : 106);
  if (kind === 'tile' || kind === 'wood') {
    const specMask = new Float32Array(size * size);
    const t = size / 4, pw = size / 8;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        if (kind === 'tile') {
          specMask[y * size + x] = (x % t === 0 || y % t === 0) ? 0.08 : 0.64;
        } else {
          const row = Math.floor(x / pw);
          specMask[y * size + x] = (x % pw === 0 || (y + row * 29) % size === 0) ? 0.08 : 0.44;
        }
      }
    }
    img.specMask = specMask;
  }
  return img;
}

/** Smooth weathered urban architectural concrete. */
export function paintConcrete(size = 128) {
  const img = newImg(size, size);
  weathered(img, [154, 152, 146], 0.12, 0.07, 131);
  for (let y = 0; y < size; y += 32) {
    rect(img, 0, y, size, 1, [112, 110, 106], 0.55);
    rect(img, 0, y + 1, size, 1, [176, 174, 168], 0.28);
  }
  for (let x = 0; x < size; x += 64) rect(img, x, 0, 1, size, [114, 112, 108], 0.42);
  for (let y = 16; y < size; y += 32) for (let x = 16; x < size; x += 32) rect(img, x, y, 2, 2, [104, 102, 98], 0.45);
  applyDirectionalRelief(img, 0.26, 6, 3, 137);
  return img;
}

/** PROP-33: 128×128 interior walls: plaster with molded dado rail and skirting. */
export function paintWall(size = 128) {
  const img = newImg(size, size);
  weathered(img, [222, 218, 206], 0.1, 0.06, 107);
  const skirtH = Math.round(size * 0.07);
  const dadoY = Math.round(size * 0.60);
  rect(img, 0, size - skirtH, size, skirtH, [108, 94, 78]);
  rect(img, 0, size - skirtH, size, 1, [148, 132, 112]);
  rect(img, 0, dadoY, size, 3, [186, 180, 166]);
  rect(img, 0, dadoY + 3, size, 1, [142, 136, 124]);
  for (let y = 0; y < dadoY; y++) for (let x = 0; x < size; x++) {
    const n = tileFbm(x, y, size, 3, 3, 109);
    if (n > 0.62) setPx(img, x, y, [180, 170, 150], (n - 0.62) * 0.75);
  }
  // PROP-057: Directional relief heightfield for interior plaster & dado rail bumpMap
  applyDirectionalRelief(img, 0.35, 6, 3, 111);
  return img;
}

// ---- texture uploaders ----------------------------------------------------------------------

function texFromImg(img, repeat) {
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = img.w; c.height = img.h;
  c.getContext('2d').putImageData(new ImageData(img.data, img.w, img.h), 0, 0);
  const t = new THREE.CanvasTexture(c);
  const p = registry.PSXPipeline;
  const maxAniso = (p && typeof p.getMaxAnisotropy === 'function') ? p.getMaxAnisotropy() : 8;
  t.magFilter = THREE.NearestFilter;
  t.minFilter = repeat ? THREE.LinearMipmapLinearFilter : THREE.NearestFilter;
  t.generateMipmaps = !!repeat;
  if (repeat) {
    t.wrapS = THREE.RepeatWrapping;
    t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = Math.min(8, maxAniso);
  } else {
    t.wrapS = THREE.ClampToEdgeWrapping;
    t.wrapT = THREE.ClampToEdgeWrapping;
  }
  own.add(t);
  return t;
}

/**
 * PROP-32: Builds alpha-coverage-preserving mipmap chain for foliage so distance mipmaps
 * never shimmer or thin out under alphaTest.
 */
export function buildAlphaPreservingMipmaps(img, alphaRef = 128) {
  const mips = [];
  let w = img.w, h = img.h;
  let cur = new Uint8Array(img.data);
  mips.push({ data: cur, width: w, height: h });

  let baseOpaque = 0;
  for (let i = 3; i < cur.length; i += 4) if (cur[i] >= alphaRef) baseOpaque++;
  const targetCov = baseOpaque / (w * h);

  while (w > 1 || h > 1) {
    const nw = Math.max(1, w >> 1);
    const nh = Math.max(1, h >> 1);
    const next = new Uint8Array(nw * nh * 4);
    const rawAlpha = new Float32Array(nw * nh);
    for (let y = 0; y < nh; y++) {
      const sy0 = Math.min(h - 1, y * 2), sy1 = Math.min(h - 1, sy0 + 1);
      for (let x = 0; x < nw; x++) {
        const sx0 = Math.min(w - 1, x * 2), sx1 = Math.min(w - 1, sx0 + 1);
        const idxs = [
          (sy0 * w + sx0) * 4, (sy0 * w + sx1) * 4,
          (sy1 * w + sx0) * 4, (sy1 * w + sx1) * 4
        ];
        let r = 0, g = 0, b = 0, aSum = 0, wSum = 0;
        for (let k = 0; k < 4; k++) {
          const ii = idxs[k];
          const a = cur[ii + 3];
          aSum += a;
          if (a > 0) {
            r += cur[ii] * a; g += cur[ii + 1] * a; b += cur[ii + 2] * a; wSum += a;
          }
        }
        const oi = (y * nw + x) * 4;
        if (wSum > 0) {
          next[oi] = Math.round(r / wSum);
          next[oi + 1] = Math.round(g / wSum);
          next[oi + 2] = Math.round(b / wSum);
        } else {
          next[oi] = cur[idxs[0]]; next[oi + 1] = cur[idxs[0] + 1]; next[oi + 2] = cur[idxs[0] + 2];
        }
        rawAlpha[y * nw + x] = aSum * 0.25;
      }
    }
    // Binary search alpha scale so coverage at alphaRef matches level 0 targetCov
    let lo = 0.5, hi = 2.6, bestScale = 1.0;
    for (let it = 0; it < 7; it++) {
      const mid = (lo + hi) * 0.5;
      let cnt = 0;
      for (let i = 0; i < rawAlpha.length; i++) if (rawAlpha[i] * mid >= alphaRef) cnt++;
      const cov = cnt / rawAlpha.length;
      bestScale = mid;
      if (cov < targetCov) lo = mid; else hi = mid;
    }
    for (let i = 0; i < rawAlpha.length; i++) {
      next[i * 4 + 3] = Math.max(0, Math.min(255, Math.round(rawAlpha[i] * bestScale)));
    }
    mips.push({ data: next, width: nw, height: nh });
    cur = next; w = nw; h = nh;
  }
  return mips;
}

function texFromFoliageAlphaMip(img) {
  if (typeof document === 'undefined') return null;
  const mips = buildAlphaPreservingMipmaps(img, 128);
  const t = new THREE.DataTexture(mips[0].data, img.w, img.h, THREE.RGBAFormat);
  const p = registry.PSXPipeline;
  const maxAniso = (p && typeof p.getMaxAnisotropy === 'function') ? p.getMaxAnisotropy() : 8;
  t.mipmaps = mips;
  t.generateMipmaps = false;
  t.magFilter = THREE.NearestFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.wrapS = THREE.ClampToEdgeWrapping;
  t.wrapT = THREE.ClampToEdgeWrapping;
  t.anisotropy = Math.min(4, maxAniso);
  t.flipY = true;
  t.needsUpdate = true;
  own.add(t);
  return t;
}

/**
 * PROP-34: Generates grayscale bumpMap & specularMap CanvasTextures directly from img.hf / img.specMask.
 */
function mapsFromHeightfield(img, opts = {}) {
  if (typeof document === 'undefined' || !img || !img.hf) return { bumpMap: null, specularMap: null };
  const { w, h, hf, specMask } = img;
  const repeat = opts.repeat !== false;
  const noSpec = Boolean(opts.noSpec);
  const bumpImg = newImg(w, h);
  const specImg = noSpec ? null : newImg(w, h);
  const sBase = opts.specBase != null ? opts.specBase : 0.25;
  const sGain = opts.specGain != null ? opts.specGain : 0.55;
  for (let i = 0; i < w * h; i++) {
    const bv = Math.max(0, Math.min(255, Math.round(hf[i] * 255)));
    const p = i * 4;
    bumpImg.data[p] = bv; bumpImg.data[p + 1] = bv; bumpImg.data[p + 2] = bv; bumpImg.data[p + 3] = 255;
    if (specImg) {
      const sv = specMask
        ? Math.max(0, Math.min(255, Math.round(specMask[i] * 255)))
        : Math.max(0, Math.min(255, Math.round((sBase + (1.0 - hf[i]) * sGain) * 255)));
      specImg.data[p] = sv; specImg.data[p + 1] = sv; specImg.data[p + 2] = sv; specImg.data[p + 3] = 255;
    }
  }
  const bumpMap = texFromImg(bumpImg, repeat);
  if (bumpMap) {
    bumpMap.magFilter = THREE.LinearFilter;
    bumpMap.minFilter = THREE.LinearMipmapLinearFilter;
    bumpMap.generateMipmaps = true;
    bumpMap.needsUpdate = true;
  }
  const specularMap = specImg ? texFromImg(specImg, repeat) : null;
  if (specularMap) {
    specularMap.magFilter = THREE.LinearFilter;
    specularMap.minFilter = THREE.LinearMipmapLinearFilter;
    specularMap.generateMipmaps = true;
    specularMap.needsUpdate = true;
  }
  return { bumpMap, specularMap };
}

/** B23: Shared 1x1 white dummy DataTexture so shader-splatted materials keep USE_MAP without wasting a 256x256 diffuse map. */
function makeDummyWhiteTex() {
  if (typeof document === 'undefined') return null;
  const t = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, THREE.RGBAFormat);
  t.magFilter = THREE.NearestFilter;
  t.minFilter = THREE.NearestFilter;
  t.generateMipmaps = false;
  t.needsUpdate = true;
  own.add(t);
  return t;
}

/** B21: 64x64 warm sodium radial streetlight ground-pool texture with soft 4x4 Bayer dithering. */
function makeLampPoolTex() {
  if (typeof document === 'undefined') return null;
  const S = 64;
  const c = document.createElement('canvas');
  c.width = S; c.height = S;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(S, S);
  const d = img.data;
  const bayer4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
  const half = (S - 1) * 0.5;
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const dx = (x - half) / half;
      const dy = (y - half) / half;
      const r = hypot2(dx, dy);
      const falloff = r >= 1.0 ? 0.0 : Math.pow(1.0 - r, 1.45);
      const b = (bayer4[((y & 3) << 2) | (x & 3)] + 0.5) / 16.0 - 0.5;
      const a = Math.max(0, Math.min(1, falloff + b * 0.045));
      const p = (y * S + x) * 4;
      d[p] = 255;
      d[p + 1] = 255;
      d[p + 2] = 255;
      d[p + 3] = Math.round(a * 255);
    }
  }
  ctx.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearFilter;
  t.generateMipmaps = false;
  t.wrapS = THREE.ClampToEdgeWrapping;
  t.wrapT = THREE.ClampToEdgeWrapping;
  t.needsUpdate = true;
  own.add(t);
  return t;
}

/** A36: Dedicated cast-iron manhole/drain cover texture with concentric grip rings & waffle lugs. */
function paintManhole(sz = 128) {
  const img = newImg(sz, sz);
  const hf = new Float32Array(sz * sz);
  img.hf = hf;
  const { data } = img;
  const cx = sz * 0.5, cy = sz * 0.5, rad = sz * 0.46;
  for (let y = 0; y < sz; y++) {
    for (let x = 0; x < sz; x++) {
      const dx = x - cx, dy = y - cy;
      const r = hypot2(dx, dy) / rad;
      const ang = Math.atan2(dy, dx);
      const n = pnoise(x * 0.25, y * 0.25, sz, 913);
      let lum = 0.26 + (n - 0.5) * 0.08;
      let h = 0.5;
      if (r > 1.0) {
        // Outer asphalt/iron collar ring
        lum = 0.16 + (n - 0.5) * 0.05;
        h = 0.25;
      } else if (r > 0.88) {
        // Raised cast-iron rim flange with drain notch slots
        const slot = Math.sin(ang * 12) > 0.65;
        lum = slot ? 0.10 : 0.34;
        h = slot ? 0.15 : 0.82;
      } else {
        // Concentric grip rings + waffle cross-hatch lugs
        const ring = Math.abs(Math.sin(r * Math.PI * 5.0)) > 0.82;
        const waffle = ((Math.floor(x / 6) + Math.floor(y / 6)) & 1) === 0 && (x % 6 > 1) && (y % 6 > 1);
        const centerBolt = r < 0.14;
        if (centerBolt || ring) { lum = 0.36; h = 0.86; }
        else if (waffle) { lum = 0.30; h = 0.72; }
        else { lum = 0.17; h = 0.32; }
      }
      // Subtle iron-oxide rust patina
      const rust = pnoise(x * 0.09, y * 0.09, sz, 419);
      const rr = Math.min(1, lum * (1.05 + rust * 0.22));
      const rg = Math.min(1, lum * (0.98 + rust * 0.08));
      const rb = Math.min(1, lum * 0.94);
      const idx = y * sz + x;
      const p = idx * 4;
      data[p] = Math.round(rr * 255);
      data[p + 1] = Math.round(rg * 255);
      data[p + 2] = Math.round(rb * 255);
      data[p + 3] = 255;
      hf[idx] = h;
    }
  }
  return img;
}

/** A30: Derive bumpMap & specularMap directly from the exact active diffuse canvas/image. */
function buildCoupledMaps(diffuseTex, fallbackImg, opts = {}) {
  if (typeof document !== 'undefined' && diffuseTex && diffuseTex.image) {
    const srcImg = diffuseTex.image;
    const w = srcImg.width || 0;
    const h = srcImg.height || 0;
    if (w > 0 && h > 0) {
      let pixels = null;
      if (srcImg.data && srcImg.data.length >= w * h * 4) {
        pixels = srcImg.data;
      } else if (typeof srcImg.getContext === 'function') {
        const g = srcImg.getContext('2d');
        if (g) pixels = g.getImageData(0, 0, w, h).data;
      } else {
        const cv = document.createElement('canvas');
        cv.width = w; cv.height = h;
        const g = cv.getContext('2d');
        if (g) {
          g.drawImage(srcImg, 0, 0, w, h);
          pixels = g.getImageData(0, 0, w, h).data;
        }
      }
      if (pixels) {
        const hf = new Float32Array(w * h);
        for (let i = 0; i < w * h; i++) {
          const p = i * 4;
          hf[i] = (0.299 * pixels[p] + 0.587 * pixels[p + 1] + 0.114 * pixels[p + 2]) / 255;
        }
        const maps = mapsFromHeightfield({ w, h, hf }, opts);
        if (diffuseTex.repeat) {
          if (maps.bumpMap) maps.bumpMap.repeat.copy(diffuseTex.repeat);
          if (maps.specularMap) maps.specularMap.repeat.copy(diffuseTex.repeat);
        }
        return maps;
      }
    }
  }
  return mapsFromHeightfield(fallbackImg, opts);
}

/** PROP-056: 256×512 2×2 door atlas (128×256 native-aspect cells with 2 px edge-extruded gutter for clean mipmaps). */
export function paintDoorAtlas() {
  const CW = 128, CH = 256, PAD = 2;
  const IW = CW - PAD * 2, IH = CH - PAD * 2;
  const AW = CW * 2, AH = CH * 2;
  const img = newImg(AW, AH);
  const cells = [
    [paintDoor('shop', IW, IH), 0, 0],
    [paintDoor('house', IW, IH), CW, 0],
    [paintDoor('lobby', IW, IH), 0, CH],
    [paintDoor('garage', IW, IH), CW, CH],
  ];
  for (const [sub, ox, oy] of cells) {
    for (let cy = 0; cy < CH; cy++) {
      const sy = Math.max(0, Math.min(IH - 1, cy - PAD));
      for (let cx = 0; cx < CW; cx++) {
        const sx = Math.max(0, Math.min(IW - 1, cx - PAD));
        const srcOff = (sy * IW + sx) * 4;
        const dstOff = ((oy + cy) * AW + (ox + cx)) * 4;
        img.data[dstOff] = sub.data[srcOff];
        img.data[dstOff + 1] = sub.data[srcOff + 1];
        img.data[dstOff + 2] = sub.data[srcOff + 2];
        img.data[dstOff + 3] = 255;
      }
    }
  }
  return img;
}

/**
 * A21 / P44: Returns single-quadrant UV bounds { u0, v0, u1, v1, col, row } into the 2×2 door atlas
 * (selecting 1 single door based on archetype/kind or lot seed instead of mapping 0..1 showing 4 mini-doors).
 * Atlas layout (flipY=true):
 *   col=0, row=0 (top-left)     -> shop double glass door
 *   col=1, row=0 (top-right)    -> house panelled wood door
 *   col=0, row=1 (bottom-left)  -> lobby / office door
 *   col=1, row=1 (bottom-right) -> garage / warehouse / barn door
 */
export function doorAtlasUV(kind = 'shop', seed = 0) {
  let col = 0, row = 0;
  const k = String(kind || '').toLowerCase();
  if (k === 'house' || k === 'home' || k === 'residential') {
    col = 1; row = 0;
  } else if (k === 'lobby' || k === 'office' || k === 'offices' || k === 'panoramic_office' || k === 'apartments') {
    col = 0; row = 1;
  } else if (k === 'garage' || k === 'warehouse' || k === 'barn' || k === 'shed' || k === 'industrial') {
    col = 1; row = 1;
  } else if (k === 'shop' || k === 'station' || k === 'diner' || k === 'cafe' || k === 'bar' || k === 'pharmacy' || k === 'grocery' || k === 'market') {
    col = 0; row = 0;
  } else {
    const idx = Math.abs(Math.floor(seed || 0)) & 3;
    col = idx & 1;
    row = (idx >> 1) & 1;
  }
  const epsU = 0.009, epsV = 0.005;
  const u0 = col * 0.5 + epsU;
  const u1 = (col + 1) * 0.5 - epsU;
  const v0 = (1 - row) * 0.5 + epsV;
  const v1 = (2 - row) * 0.5 - epsV;
  return { u0, v0, u1, v1, col, row };
}

/** @param {any} tf texture factory from psx_pipeline, or null in headless tests */
export function createOpenMaterials(tf) {
  const vc = { vertexColors: true };
  const glassImg = paintFacade('glass');
  const officeImg = paintFacade('office');
  const houseImg = paintFacade('house');
  const sidingImg = paintFacade('siding');
  const metalImg = paintFacade('metal');
  const woodImg = paintFacade('wood');
  const groundImg = paintGround(256);
  const biomeAtlasImg = paintTerrainBiomeAtlas(512);
  const localRoadImg = (tf && tf.asphalt) ? null : paintLocalRoad(256);
  const dirtRoadImg = (tf && tf.dirt) ? null : paintDirtRoad(256);
  const concreteImg = paintConcrete(128);
  const roofImg = paintRoof(128);
  const shinglesImg = paintShingles(128);
  const sidewalkImg = paintSidewalk(256);
  const avenueImg = paintMultiLaneAsphalt('avenue', 256);
  const highwayImg = paintMultiLaneAsphalt('highway', 512);
  const junctionImg = paintPlainAsphalt(256);
  const waterImg = paintWater(256);
  const barkImg = paintBark(128);
  const parkedImg = (tf && tf.metalBody) ? null : paintParkedCar(128);
  const propsImg = paintProps(128);
  const grimeImg = paintGrime(128);
  const floorTileImg = paintFloor('tile', 128);
  const floorWoodImg = paintFloor('wood', 128);
  const floorCarpetImg = paintFloor('carpet', 128);
  const wallImg = paintWall(128);

  const groundMaps = mapsFromHeightfield(groundImg, { specBase: 0.05, specGain: 0.08 });
  const glassMaps = mapsFromHeightfield(glassImg);
  const officeMaps = mapsFromHeightfield(officeImg);
  const houseMaps = mapsFromHeightfield(houseImg);
  const sidingMaps = mapsFromHeightfield(sidingImg, { specBase: 0.08, specGain: 0.14 });
  const woodMaps = mapsFromHeightfield(woodImg, { specBase: 0.06, specGain: 0.12 });
  const metalMaps = mapsFromHeightfield(metalImg, { specBase: 0.32, specGain: 0.45 });
  const concreteMaps = mapsFromHeightfield(concreteImg, { specBase: 0.12, specGain: 0.18 });
  const roofMaps = mapsFromHeightfield(roofImg, { specBase: 0.10, specGain: 0.18 });
  const shinglesMaps = mapsFromHeightfield(shinglesImg, { specBase: 0.12, specGain: 0.22 });
  const sidewalkMaps = mapsFromHeightfield(sidewalkImg, { specBase: 0.14, specGain: 0.22 });
  const avenueMaps = mapsFromHeightfield(avenueImg);
  const highwayMaps = mapsFromHeightfield(highwayImg);
  const junctionMaps = mapsFromHeightfield(junctionImg, { specBase: 0.20, specGain: 0.24 });
  const waterMaps = mapsFromHeightfield(waterImg, { specBase: 0.65, specGain: 0.35 });
  const barkMaps = mapsFromHeightfield(barkImg, { specBase: 0.04, specGain: 0.08 });
  const propsMaps = mapsFromHeightfield(propsImg, { specBase: 0.22, specGain: 0.30 });
  const grimeMaps = mapsFromHeightfield(grimeImg, { specBase: 0.20, specGain: 0.28 });
  const floorTileMaps = mapsFromHeightfield(floorTileImg);
  const floorWoodMaps = mapsFromHeightfield(floorWoodImg);
  const floorCarpetMaps = mapsFromHeightfield(floorCarpetImg, { specBase: 0.04, specGain: 0.06 });
  const wallMaps = mapsFromHeightfield(wallImg, { specBase: 0.06, specGain: 0.10 });

  const propsTex = texFromImg(propsImg, true);
  const biomeAtlasTex = texFromImg(biomeAtlasImg, false);
  if (biomeAtlasTex) {
    const pPipe = registry.PSXPipeline;
    const maxAniso = (pPipe && typeof pPipe.getMaxAnisotropy === 'function') ? pPipe.getMaxAnisotropy() : 4;
    biomeAtlasTex.generateMipmaps = true;
    biomeAtlasTex.minFilter = THREE.LinearMipmapLinearFilter;
    biomeAtlasTex.magFilter = THREE.NearestFilter;
    biomeAtlasTex.anisotropy = Math.min(8, maxAniso);
  }
  const waterTex = texFromImg(waterImg, true);
  if (waterTex) waterTex.repeat.set(70, 70);
  if (waterMaps.bumpMap) waterMaps.bumpMap.repeat.set(70, 70);
  if (waterMaps.specularMap) waterMaps.specularMap.repeat.set(70, 70);

  const dummyWhiteTex = biomeAtlasTex ? makeDummyWhiteTex() : null;
  const terrainMat = makeMat({
    map: dummyWhiteTex || texFromImg(groundImg, true),
    usePhong: true, shininess: 10, specular: 0x262824,
    bumpMap: groundMaps.bumpMap, bumpScale: 0.06, specularMap: groundMaps.specularMap,
    macroNoise: true, ...vc
  });
  // PROP-060 & B27: 4-biome terrain splatting shader (reuses pipeline macroNoise; WebGL2-safe explicit textureGrad culling).
  // Unbound aBiome on distant-terrain-ring defaults to (0,0,0,1) -> neutral rural quadrant.
  if (biomeAtlasTex) {
    const prevKey = typeof terrainMat.customProgramCacheKey === 'function' ? terrainMat.customProgramCacheKey.bind(terrainMat) : null;
    const prevCompile = typeof terrainMat.onBeforeCompile === 'function' ? terrainMat.onBeforeCompile.bind(terrainMat) : null;
    terrainMat.userData.uBiomeAtlas = biomeAtlasTex;
    terrainMat.customProgramCacheKey = function () {
      return (prevKey ? prevKey() : '') + '_psx_biome4';
    };
    terrainMat.onBeforeCompile = function (shader, renderer) {
      if (prevCompile) prevCompile(shader, renderer);
      shader.uniforms.uBiomeAtlas = { value: biomeAtlasTex };
      shader.vertexShader = 'attribute vec4 aBiome;\nvarying vec4 vBiome;\n' + shader.vertexShader;
      shader.vertexShader = shader.vertexShader.replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\n  vBiome = aBiome;'
      );
      shader.fragmentShader = 'uniform sampler2D uBiomeAtlas;\nvarying vec4 vBiome;\n' + shader.fragmentShader;
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <map_fragment>',
        `#ifdef USE_MAP
          vec2 bCell = fract(vUv) * 0.46875 + 0.015625;
          vec4 bw = max(vBiome, vec4(0.0));
          float bSum = dot(bw, vec4(1.0));
          bw = bSum > 0.001 ? (bw / bSum) : vec4(0.0, 0.0, 0.0, 1.0);
          #if __VERSION__ >= 300
            vec2 bDx = dFdx(vUv) * 0.46875;
            vec2 bDy = dFdy(vUv) * 0.46875;
            vec4 sampledDiffuseColor = vec4(0.0);
            if (bw.x > 0.001) sampledDiffuseColor += textureGrad(uBiomeAtlas, bCell + vec2(0.0, 0.5), bDx, bDy) * bw.x;
            if (bw.y > 0.001) sampledDiffuseColor += textureGrad(uBiomeAtlas, bCell + vec2(0.5, 0.5), bDx, bDy) * bw.y;
            if (bw.z > 0.001) sampledDiffuseColor += textureGrad(uBiomeAtlas, bCell + vec2(0.0, 0.0), bDx, bDy) * bw.z;
            if (bw.w > 0.001) sampledDiffuseColor += textureGrad(uBiomeAtlas, bCell + vec2(0.5, 0.0), bDx, bDy) * bw.w;
          #else
            vec4 cUrban = texture2D(uBiomeAtlas, bCell + vec2(0.0, 0.5));
            vec4 cSub   = texture2D(uBiomeAtlas, bCell + vec2(0.5, 0.5));
            vec4 cCoast = texture2D(uBiomeAtlas, bCell + vec2(0.0, 0.0));
            vec4 cRural = texture2D(uBiomeAtlas, bCell + vec2(0.5, 0.0));
            vec4 sampledDiffuseColor = cUrban * bw.x + cSub * bw.y + cCoast * bw.z + cRural * bw.w;
          #endif
          diffuseColor *= sampledDiffuseColor;
        #endif`
      );
    };
  }

  const mats = {
    terrain: terrainMat,
    road: (() => {
      const roadMap = (tf && tf.asphalt) ? tf.asphalt : texFromImg(localRoadImg, true);
      const coupled = buildCoupledMaps(roadMap, localRoadImg, { specBase: 0.22, specGain: 0.30 });
      return makeMat({
        map: roadMap,
        color: 0xffffff,
        usePhong: true, shininess: 24, specular: 0x3a4048,
        bumpMap: coupled.bumpMap, bumpScale: 0.05, specularMap: coupled.specularMap,
        wetResponsive: true, envReflect: 0.05, macroNoise: true, ...vc,
        polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1
      });
    })(),
    avenueRoad: makeMat({
      map: texFromImg(avenueImg, true), color: 0xffffff,
      usePhong: true, shininess: 24, specular: 0x3a4048,
      bumpMap: avenueMaps.bumpMap, bumpScale: 0.05, specularMap: avenueMaps.specularMap,
      wetResponsive: true, envReflect: 0.05, macroNoise: true, ...vc,
      polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1
    }),
    highwayRoad: makeMat({
      map: texFromImg(highwayImg, true), color: 0xffffff,
      usePhong: true, shininess: 24, specular: 0x3a4048,
      bumpMap: highwayMaps.bumpMap, bumpScale: 0.05, specularMap: highwayMaps.specularMap,
      wetResponsive: true, envReflect: 0.05, macroNoise: true, ...vc,
      polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1
    }),
    junction: makeMat({
      map: texFromImg(junctionImg, true), color: 0xffffff,
      usePhong: true, shininess: 24, specular: 0x3a4048,
      bumpMap: junctionMaps.bumpMap, bumpScale: 0.05, specularMap: junctionMaps.specularMap,
      wetResponsive: true, envReflect: 0.05, macroNoise: true, ...vc,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2
    }),
    dirtRoad: (() => {
      const dirtMap = (tf && tf.dirt) ? tf.dirt : texFromImg(dirtRoadImg, true);
      const coupled = buildCoupledMaps(dirtMap, dirtRoadImg, { specBase: 0.06, specGain: 0.10 });
      return makeMat({
        map: dirtMap, color: 0xffffff,
        usePhong: true, shininess: 8, specular: 0x262018,
        bumpMap: coupled.bumpMap, bumpScale: 0.07, specularMap: coupled.specularMap,
        wetResponsive: true, envReflect: 0.01, macroNoise: true, ...vc,
        polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1
      });
    })(),
    glass: makeMat({
      map: texFromImg(glassImg, true),
      emissiveMap: texFromImg(paintFacadeEmissive('glass'), true),
      emissive: 0x000000,
      usePhong: true, shininess: 88, specular: 0xb8d4e8,
      bumpMap: glassMaps.bumpMap, bumpScale: 0.03, specularMap: glassMaps.specularMap,
      envReflect: 0.56, facadeWindowHash: 'glass', ...vc
    }),
    office: makeMat({
      map: texFromImg(officeImg, true),
      emissiveMap: texFromImg(paintFacadeEmissive('office'), true),
      emissive: 0x000000,
      usePhong: true, shininess: 48, specular: 0x7c8e9e,
      bumpMap: officeMaps.bumpMap, bumpScale: 0.05, specularMap: officeMaps.specularMap,
      envReflect: 0.24, facadeWindowHash: 'office', ...vc
    }),
    house: makeMat({
      map: texFromImg(houseImg, true),
      emissiveMap: texFromImg(paintFacadeEmissive('house'), true),
      emissive: 0x000000,
      usePhong: true, shininess: 36, specular: 0x6a7886,
      bumpMap: houseMaps.bumpMap, bumpScale: 0.05, specularMap: houseMaps.specularMap,
      envReflect: 0.16, facadeWindowHash: 'house', ...vc
    }),
    siding: makeMat({
      map: texFromImg(sidingImg, true),
      usePhong: true, shininess: 14, specular: 0x2c2e30,
      bumpMap: sidingMaps.bumpMap, bumpScale: 0.06, specularMap: sidingMaps.specularMap,
      ...vc
    }),
    metal: makeMat({
      map: texFromImg(metalImg, true),
      usePhong: true, shininess: 46, specular: 0x777e86,
      bumpMap: metalMaps.bumpMap, bumpScale: 0.07, specularMap: metalMaps.specularMap,
      envReflect: 0.22, ...vc
    }),
    wood: makeMat({
      map: texFromImg(woodImg, true),
      usePhong: true, shininess: 12, specular: 0x282420,
      bumpMap: woodMaps.bumpMap, bumpScale: 0.08, specularMap: woodMaps.specularMap,
      ...vc
    }),
    concrete: makeMat({
      map: texFromImg(concreteImg, true),
      usePhong: true, shininess: 14, specular: 0x333538,
      bumpMap: concreteMaps.bumpMap, bumpScale: 0.06, specularMap: concreteMaps.specularMap,
      ...vc
    }),
    roof: makeMat({
      map: texFromImg(roofImg, true),
      usePhong: true, shininess: 16, specular: 0x323438,
      bumpMap: roofMaps.bumpMap, bumpScale: 0.07, specularMap: roofMaps.specularMap,
      wetResponsive: true, envReflect: 0.03, ...vc, side: THREE.DoubleSide
    }),
    shingles: makeMat({
      map: texFromImg(shinglesImg, true),
      usePhong: true, shininess: 18, specular: 0x383a3e,
      bumpMap: shinglesMaps.bumpMap, bumpScale: 0.08, specularMap: shinglesMaps.specularMap,
      wetResponsive: true, envReflect: 0.04, ...vc, side: THREE.DoubleSide
    }),
    props: makeMat({
      map: propsTex,
      usePhong: true, shininess: 26, specular: 0x4a4e54,
      bumpMap: propsMaps.bumpMap, bumpScale: 0.05, specularMap: propsMaps.specularMap,
      ...vc
    }),
    bark: makeMat({
      map: texFromImg(barkImg, true),
      usePhong: true, shininess: 8, specular: 0x22201c,
      bumpMap: barkMaps.bumpMap, bumpScale: 0.12, specularMap: barkMaps.specularMap, ...vc
    }),
    foliage: makeMat({
      map: texFromFoliageAlphaMip(paintFoliage(128)),
      ...vc, alphaTest: 0.45, side: THREE.DoubleSide
    }),
    lamp: makeMat({ map: propsTex, ...vc, emissive: 0xffd27a, emissiveIntensity: 0.85, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
    water: makeMat({
      map: waterTex, color: 0xffffff,
      usePhong: true, shininess: 96, specular: 0xc8e4f4,
      bumpMap: waterMaps.bumpMap, bumpScale: 0.10, specularMap: waterMaps.specularMap,
      envReflect: 0.62, transparent: true, opacity: 0.86, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1
    }),
  };
  mats.sidewalk = makeMat({
    map: texFromImg(sidewalkImg, true),
    usePhong: true, shininess: 16, specular: 0x36383c,
    bumpMap: sidewalkMaps.bumpMap, bumpScale: 0.05, specularMap: sidewalkMaps.specularMap,
    wetResponsive: true, envReflect: 0.04, macroNoise: true, ...vc,
    polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1
  });
  const STREET_FADE = [280, 320];
  mats.paint = makeMat({ map: texFromImg(paintPaint(128), true), ...vc, fadeDist: STREET_FADE, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 });
  mats.street = makeMat({
    map: texFromImg(grimeImg, true),
    usePhong: true, shininess: 24, specular: 0x44484e,
    bumpMap: grimeMaps.bumpMap, bumpScale: 0.05, specularMap: grimeMaps.specularMap,
    ...vc, fadeDist: STREET_FADE
  });
  const parkedMap = (tf && tf.metalBody) ? tf.metalBody : texFromImg(parkedImg, true);
  const coupledParked = buildCoupledMaps(parkedMap, parkedImg, { specBase: 0.55, specGain: 0.35 });
  mats.parkedCar = makeMat({
    map: parkedMap,
    usePhong: true, shininess: 76, specular: 0xaab4c0,
    bumpMap: coupledParked.bumpMap, bumpScale: 0.02, specularMap: coupledParked.specularMap,
    envReflect: 0.38, fadeDist: STREET_FADE, ...vc
  });
  // C13 / C15: Alias consolidated parked-car & manhole materials to unified shared programs
  mats.parkedCarGlass = mats.parkedCar;
  mats.parkedCarTrim = mats.street;
  mats.manhole = mats.street;
  const shopTex = texFromImg(paintStorefrontAtlas(), true);
  if (shopTex) {
    const p = registry.PSXPipeline;
    const maxAniso = (p && typeof p.getMaxAnisotropy === 'function') ? p.getMaxAnisotropy() : 4;
    shopTex.wrapT = THREE.ClampToEdgeWrapping;
    shopTex.generateMipmaps = true;
    shopTex.minFilter = THREE.LinearMipmapLinearFilter;
    shopTex.anisotropy = Math.min(4, maxAniso);
  }
  const facadeOverlayOffset = { polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 };
  const sharedNightUniform = { value: 0.0 };
  mats.uNightFactor = sharedNightUniform;
  mats.lampPool = new THREE.MeshBasicMaterial({
    map: makeLampPoolTex(),
    color: 0xffc46b,
    transparent: true,
    opacity: 0.0,
    fog: false,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -4
  });
  mats.lampPool.visible = false;
  mats.lampPool.renderOrder = 2;
  mats.lampPool.customProgramCacheKey = function () { return 'psx_lamp_pool'; };
  mats.setNightFactor = (n) => {
    const v = Math.max(0, Math.min(1, Number(n) || 0));
    sharedNightUniform.value = v;
    if (mats.lamp) mats.lamp.emissiveIntensity = 0.18 + v * 0.92;
    if (mats.storefront) mats.storefront.emissiveIntensity = 0.12 + v * 0.88;
    if (mats.lampPool) {
      const showPools = v > 0.02;
      mats.lampPool.visible = showPools;
      mats.lampPool.opacity = showPools ? v * 0.92 : 0;
    }
  };
  const neutralMapTex = dummyWhiteTex || makeDummyWhiteTex();
  mats.storefront = makeMat({
    map: shopTex, usePhong: true, shininess: 60, specular: 0x8899aa, envReflect: 0.32,
    bumpMap: neutralMapTex, bumpScale: 0, specularMap: neutralMapTex,
    fadeDist: STREET_FADE, ...vc, emissive: 0x3a2c16, emissiveIntensity: 0.12, ...facadeOverlayOffset
  });
  // A37: Dual-scroll animated water waves via uTime uniform
  const sharedWaterTime = { value: 0.0 };
  mats.uWaterTime = sharedWaterTime;
  mats.updateWater = (tOrDt, isDelta = false) => {
    if (isDelta) sharedWaterTime.value += (tOrDt || 0);
    else if (typeof tOrDt === 'number') sharedWaterTime.value = tOrDt;
  };
  if (mats.water) {
    const wMat = mats.water;
    const prevKey = typeof wMat.customProgramCacheKey === 'function' ? wMat.customProgramCacheKey.bind(wMat) : null;
    const prevCompile = typeof wMat.onBeforeCompile === 'function' ? wMat.onBeforeCompile.bind(wMat) : null;
    wMat.customProgramCacheKey = function () { return (prevKey ? prevKey() : '') + '_water_dualscroll'; };
    wMat.onBeforeCompile = function (shader, renderer) {
      if (prevCompile) prevCompile(shader, renderer);
      shader.uniforms.uTime = sharedWaterTime;
      shader.fragmentShader = 'uniform float uTime;\n' + shader.fragmentShader;
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <map_fragment>',
        `#ifdef USE_MAP
          vec2 wUvA = vUv + vec2(uTime * 0.018, uTime * 0.011);
          vec2 wUvB = vUv * 1.37 + vec2(-uTime * 0.014, uTime * 0.016);
          vec4 wTexA = texture2D(map, wUvA);
          vec4 wTexB = texture2D(map, wUvB);
          diffuseColor *= mix(wTexA, wTexB, 0.45);
        #endif`
      );
    };
  }
  const doorAtlasTex = texFromImg(paintDoorAtlas(), false);
  if (doorAtlasTex) {
    const p = registry.PSXPipeline;
    const maxAniso = (p && typeof p.getMaxAnisotropy === 'function') ? p.getMaxAnisotropy() : 4;
    doorAtlasTex.generateMipmaps = true;
    doorAtlasTex.minFilter = THREE.LinearMipmapLinearFilter;
    doorAtlasTex.magFilter = THREE.NearestFilter;
    doorAtlasTex.anisotropy = Math.min(4, maxAniso);
  }
  mats.doors = makeMat({
    map: doorAtlasTex,
    usePhong: true, shininess: 28, specular: 0x4c4e52,
    bumpMap: grimeMaps.bumpMap, bumpScale: 0.02, specularMap: grimeMaps.specularMap,
    fadeDist: STREET_FADE, ...vc, emissive: 0x14100a,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2
  });
  mats.doorShop = mats.doors;
  mats.doorHouse = mats.doors;
  mats.doorGarage = mats.doors;
  mats.doorLobby = mats.doors;
  // PROP-47/57: Textured LOD2 urban massing material (zero flat grey silhouettes, 1 draw call per LOD2 chunk)
  mats.urbanMassing = makeMat({
    map: mats.office.map,
    emissiveMap: mats.office.emissiveMap,
    emissive: 0x000000,
    usePhong: true, shininess: 36, specular: 0x6a7886,
    bumpMap: officeMaps.bumpMap, bumpScale: 0.04, specularMap: officeMaps.specularMap,
    envReflect: 0.12, facadeWindowHash: 'office',
    ...vc
  });
  mats.floorTile = makeMat({
    map: texFromImg(floorTileImg, true),
    usePhong: true, shininess: 42, specular: 0x6c7076,
    bumpMap: floorTileMaps.bumpMap, bumpScale: 0.04, specularMap: floorTileMaps.specularMap,
    ...vc, fog: false, side: THREE.DoubleSide
  });
  mats.floorWood = makeMat({
    map: texFromImg(floorWoodImg, true),
    usePhong: true, shininess: 28, specular: 0x4c443a,
    bumpMap: floorWoodMaps.bumpMap, bumpScale: 0.05, specularMap: floorWoodMaps.specularMap,
    ...vc, fog: false, side: THREE.DoubleSide
  });
  mats.floorCarpet = makeMat({
    map: texFromImg(floorCarpetImg, true),
    usePhong: true, shininess: 6, specular: 0x1c1a20,
    bumpMap: floorCarpetMaps.bumpMap, bumpScale: 0.06, specularMap: floorCarpetMaps.specularMap,
    ...vc, fog: false, side: THREE.DoubleSide
  });
  mats.wall = makeMat({
    map: texFromImg(wallImg, true),
    usePhong: true, shininess: 12, specular: 0x2c2a28,
    bumpMap: wallMaps.bumpMap, bumpScale: 0.05, specularMap: wallMaps.specularMap,
    ...vc, fog: false, side: THREE.DoubleSide
  });
  mats.interiorProps = makeMat({ map: propsTex, ...vc, fog: false });
  mats.glow = makeMat({ ...vc, emissive: 0x9aa4a8, fog: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  mats.awning = makeMat({
    map: texFromImg(paintAwning(128), true), fadeDist: STREET_FADE, ...vc, side: THREE.DoubleSide,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2
  });
  // A22 / P34: Transparent shopfront & residential window glass material for carved walk-in facades
  mats.windowGlass = makeMat({
    color: 0xaad4ec,
    usePhong: true, shininess: 96, specular: 0xd8f0ff,
    envReflect: 0.65,
    transparent: true, opacity: 0.30, depthWrite: false,
    side: THREE.DoubleSide,
    polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1
  });
  // A20 / P36: Lightweight backlit interior-mapping window backdrop for Tier 1 (> 38 m)
  mats.interiorBackdrop = makeMat({
    color: 0xffd8a4,
    emissive: 0x8a5e2c, emissiveIntensity: 0.55,
    ...vc, side: THREE.DoubleSide
  });
  /** A material owned by one chunk (it disposes it with the chunk), e.g. that chunk's sign sheet. */
  mats.makeLocal = (opts) => {
    const localOpts = Object.assign({ vertexColors: true, usePhong: false }, opts);
    const m = makeMat(localOpts);
    if (typeof mats._ensureChunkFade === 'function') mats._ensureChunkFade(m, false);
    return m;
  };
  const signs = new Map();
  mats.sign = (label) => {
    if (!signs.has(label)) {
      const map = tf && typeof tf.makeSignTexture === 'function' ? tf.makeSignTexture(label, '#1f5a34', '#f2f2ea', '#f2f2ea') : null;
      signs.set(label, makeMat({ map, color: map ? 0xffffff : 0x2a6a3c, side: THREE.DoubleSide }));
    }
    return signs.get(label);
  };
  mats.dispose = () => {
    const seen = new Set();
    for (const m of Object.values(mats)) if (m && m.isMaterial && !seen.has(m)) {
      seen.add(m);
      if (m.map && own.has(m.map)) { own.delete(m.map); m.map.dispose(); }
      if (m.emissiveMap && own.has(m.emissiveMap)) { own.delete(m.emissiveMap); m.emissiveMap.dispose(); }
      if (m.bumpMap && own.has(m.bumpMap)) { own.delete(m.bumpMap); m.bumpMap.dispose(); }
      if (m.specularMap && own.has(m.specularMap)) { own.delete(m.specularMap); m.specularMap.dispose(); }
      if (m.userData && m.userData.uBiomeAtlas && own.has(m.userData.uBiomeAtlas)) { own.delete(m.userData.uBiomeAtlas); m.userData.uBiomeAtlas.dispose(); }
      m.dispose();
    }
    for (const m of signs.values()) { if (m.map) m.map.dispose(); m.dispose(); }
    for (const t of own) t.dispose();
    own.clear();
  };
  return mats;
}
