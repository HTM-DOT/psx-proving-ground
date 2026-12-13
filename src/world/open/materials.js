import * as THREE from 'three';
import { registry } from '../../registry.js';

// Shared materials for open-world chunks. Created once per map build; chunks never dispose them.
// Textures are painted in code into pixel arrays (testable without a DOM), then uploaded as
// nearest-filtered canvas textures. Texel density matches the other maps: about 6 cm per texel.

function makeMat(opts) {
  const p = registry.PSXPipeline;
  if (p && typeof p.makePSXMaterial === 'function') return p.makePSXMaterial(opts);
  return new THREE.MeshLambertMaterial(opts);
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
/** Value noise that wraps every `period` cells, so tiles have no seam. */
function pnoise(x, y, period, seed) {
  const xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi;
  const w = (v) => ((v % period) + period) % period;
  const g = (a, b) => hashi(w(a), w(b), seed);
  const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
  const top = g(xi, yi) + (g(xi + 1, yi) - g(xi, yi)) * sx;
  const bot = g(xi, yi + 1) + (g(xi + 1, yi + 1) - g(xi, yi + 1)) * sx;
  return top + (bot - top) * sy;
}
/** Seamless fBm over a size×size tile, roughly 0..1. `base` = cells across the tile at octave 0. */
function tileFbm(x, y, size, base, octaves, seed) {
  let sum = 0, amp = 0.5, norm = 0;
  for (let o = 0; o < octaves; o++) {
    const cells = base << o;
    sum += pnoise((x / size) * cells, (y / size) * cells, cells, seed + o * 101) * amp;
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
 * Seamless heightfield + directional top-left gradient relief (matches psx_pipeline.js craft).
 * Modulates existing pixel luminance in place so tiling stays seamless while surfaces feel tactile.
 */
export function applyDirectionalRelief(img, strength, base, octaves, seed) {
  const { w, h, data } = img;
  const hf = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) hf[y * w + x] = tileFbm(x, y, w, base, octaves, seed);
  for (let y = 0; y < h; y++) {
    const yn = (y + 1) % h;
    for (let x = 0; x < w; x++) {
      const xn = (x + 1) % w;
      const h0 = hf[y * w + x];
      const gx = hf[y * w + xn] - h0;
      const gy = hf[yn * w + x] - h0;
      // light from top-left (-1, -1): rising slope toward +x/+y catches shadow, falling catches light
      const k = 1 - (gx + gy) * strength;
      const i = (y * w + x) * 4;
      data[i] = Math.max(0, Math.min(255, data[i] * k));
      data[i + 1] = Math.max(0, Math.min(255, data[i + 1] * k));
      data[i + 2] = Math.max(0, Math.min(255, data[i + 2] * k));
    }
  }
}

/** Fill with a colour broken up by seamless low-frequency blotches and per-pixel grain. */
function weathered(img, c, blotch, grain, seed) {
  for (let y = 0; y < img.h; y++) for (let x = 0; x < img.w; x++) {
    const n = tileFbm(x, y, img.w, 4, 4, seed) - 0.5;
    const k = 1 + n * blotch + (hashi(x, y, seed + 7) - 0.5) * grain;
    setPx(img, x, y, shade(c, k));
  }
}

/** Neutral ground detail; vertex colours tint it to grass, sand, rock or pavement. */
export function paintGround(size = 256) {
  const img = newImg(size, size);
  weathered(img, [206, 206, 206], 0.24, 0.16, 11);
  applyDirectionalRelief(img, 0.85, 6, 4, 15);
  // grass tufts: short upright strokes, a dark stem under a lit tip, so meadows read as grass
  // and not as a dyed sheet; subtle enough to pass as grit where the tint is pavement grey
  for (let k = 0; k < size * size / 40; k++) {
    const x = Math.floor(hashi(k, 5, 13) * size), y = Math.floor(hashi(k, 6, 13) * size);
    const len = 2 + Math.floor(hashi(k, 7, 13) * 2);
    for (let j = 0; j < len; j++) setPx(img, x, y - j, j === len - 1 ? [236, 236, 228] : [140, 140, 136], 0.35);
  }
  // small stones and clods: 1-2 px dots, light and dark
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
  for (let k = 0; k < size * size / 14; k++) { // mineral aggregate
    const x = Math.floor(hashi(k, 1, 22) * size), y = Math.floor(hashi(k, 2, 22) * size);
    setPx(img, x, y, hashi(k, 3, 22) > 0.35 ? [128, 128, 126] : [40, 41, 44], 0.55);
  }
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) { // oil and tyre polish, seamless
    const n = tileFbm(x, y, size, 2, 3, 23);
    if (n > 0.62) setPx(img, x, y, [30, 31, 34], Math.min(0.35, (n - 0.62) * 2.2));
  }
  return img;
}

/**
 * Multi-lane asphalt for wide avenues (16 m) and highways/rings (18-22 m) with proportional
 * ~12-15 cm lane markings (2 px at 256 px) so stripes never look 50 cm wide when mapped across u=0..1.
 */
export function paintMultiLaneAsphalt(kind = 'avenue', size = 256) {
  const img = newImg(size, size);
  const seed = kind === 'highway' ? 25 : 24;
  weathered(img, [68, 70, 75], 0.24, 0.2, seed);
  applyDirectionalRelief(img, 0.7, 8, 4, seed + 17);
  // mineral aggregate
  for (let k = 0; k < size * size / 14; k++) {
    const x = Math.floor(hashi(k, 1, seed + 1) * size), y = Math.floor(hashi(k, 2, seed + 1) * size);
    setPx(img, x, y, hashi(k, 3, seed + 1) > 0.35 ? [122, 122, 120] : [36, 38, 41], 0.52);
  }
  // subtle tyre-wear tracks in the travel lanes (seamless along Y)
  const tracks = kind === 'highway' ? [0.18, 0.35, 0.65, 0.82] : [0.28, 0.36, 0.64, 0.72];
  for (let y = 0; y < size; y++) {
    for (const tr of tracks) {
      const cx = Math.round(tr * size);
      for (let dx = -5; dx <= 5; dx++) {
        const fall = 1 - Math.abs(dx) / 6;
        setPx(img, cx + dx, y, [42, 44, 48], 0.14 * fall);
      }
    }
  }
  const S = (v) => Math.max(1, Math.round((v * size) / 256));
  const lineW = S(2);
  const white = [226, 224, 214];
  const yellow = [222, 182, 58];
  const paintLine = (x0, y0, w, h, col) => {
    for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) {
      const wear = 0.72 + 0.22 * hashi(x, y, seed + 9);
      setPx(img, x, y, col, wear);
    }
  };
  // outer edge lines (shoulder / parking boundary)
  const edgeOff = kind === 'highway' ? S(14) : S(26);
  paintLine(edgeOff, 0, lineW, size, white);
  paintLine(size - edgeOff - lineW, 0, lineW, size, white);
  // double yellow centre divider
  const mid = Math.floor(size / 2);
  paintLine(mid - lineW - 1, 0, lineW, size, yellow);
  paintLine(mid + 2, 0, lineW, size, yellow);
  // dashed white lane dividers on highways / rings
  if (kind === 'highway') {
    const laneXs = [Math.round(size * 0.28), Math.round(size * 0.72)];
    const dashPeriod = Math.floor(size / 4);
    const dashLen = Math.floor(dashPeriod * 0.42);
    for (const lx of laneXs) {
      for (let y = 0; y < size; y += dashPeriod) paintLine(lx, y, lineW, dashLen, white);
    }
  }
  return img;
}

/** Leaf-cluster foliage texture for rural trees and hedges (tinted by vertex/instance color). */
export function paintFoliage(size = 64) {
  const img = newImg(size, size);
  weathered(img, [168, 184, 152], 0.28, 0.14, 131);
  applyDirectionalRelief(img, 1.1, 4, 3, 132);
  for (let k = 0; k < size * size / 24; k++) {
    const cx = Math.floor(hashi(k, 1, 133) * size), cy = Math.floor(hashi(k, 2, 133) * size);
    const r = 1 + Math.floor(hashi(k, 3, 133) * 2.5);
    const lit = hashi(k, 4, 133) > 0.45;
    const col = lit ? [220, 232, 198] : [96, 114, 86];
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      if (dx * dx + dy * dy <= r * r) setPx(img, cx + dx, cy + dy, col, 0.45);
    }
  }
  return img;
}

/** Seamless coastal water ripples with PSX specular glints. */
export function paintWater(size = 128) {
  const img = newImg(size, size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const n1 = tileFbm(x, y, size, 4, 3, 141);
    const wave = Math.sin((y / size) * Math.PI * 2 * 6 + n1 * 5.2) * 0.5 + 0.5;
    const k = 0.76 + 0.34 * wave + (n1 - 0.5) * 0.2;
    setPx(img, x, y, shade([54, 108, 136], k));
    if (wave > 0.88 && n1 > 0.54) setPx(img, x, y, [176, 212, 224], 0.45);
  }
  applyDirectionalRelief(img, 0.65, 6, 3, 142);
  return img;
}

/** Brushed painted metal / weathered surface for generic props and lamps (tinted by vertex color). */
export function paintProps(size = 64) {
  const img = newImg(size, size);
  weathered(img, [224, 224, 222], 0.16, 0.12, 151);
  applyDirectionalRelief(img, 0.6, 4, 3, 152);
  for (let k = 0; k < size * 2; k++) {
    const x = Math.floor(hashi(k, 1, 153) * size), y = Math.floor(hashi(k, 2, 153) * size);
    const len = 3 + Math.floor(hashi(k, 3, 153) * 6);
    const c = hashi(k, 4, 153) > 0.5 ? [246, 246, 244] : [168, 168, 166];
    for (let i = 0; i < len; i++) setPx(img, x + i, y, c, 0.25);
  }
  return img;
}

const FACADE = {
  glass: { wall: '#2a3440', glass: '#5d7f9c', frame: '#1a1f26', lit: '#f2e4a8' },
  office: { wall: '#a89a88', glass: '#34404c', frame: '#6e6458', lit: '#f0d890' },
  'office-lit': { wall: '#a89a88', glass: '#34404c', frame: '#6e6458', lit: '#f0d890' },
  house: { wall: '#d8cdb4', glass: '#3a4652', frame: '#f4f0e6', lit: '#fff4d0' },
  metal: { wall: '#9aa0a6' },
  wood: { wall: '#9a3a2a' },
};

/** A bevelled window: light top-left edge, dark bottom-right edge, sill with a shadow under it. */
function windowAt(img, x, y, w, h, c, lit, panes) {
  const frame = rgb(c.frame), glass = rgb(c.glass);
  rect(img, x - 1, y - 1, w + 2, h + 2, frame);
  rect(img, x - 1, y - 1, w + 2, 1, shade(frame, 1.25)); rect(img, x - 1, y - 1, 1, h + 2, shade(frame, 1.15));
  rect(img, x - 1, y + h, w + 2, 1, shade(frame, 0.7)); rect(img, x + w, y - 1, 1, h + 2, shade(frame, 0.75));
  const inner = lit ? rgb(c.lit) : glass;
  for (let j = 0; j < h; j++) { // glass: lighter sky at the top; lit rooms warmer at the bottom
    const k = lit ? 0.8 + 0.25 * (j / h) : 1.25 - 0.45 * (j / h);
    rect(img, x, y + j, w, 1, shade(inner, k));
  }
  if (!lit) for (let j = 0; j < h; j++) { const rx = x + Math.floor((j / h) * w * 0.8) + 2; if (rx < x + w - 1) setPx(img, rx, y + j, [220, 230, 240], 0.35); }
  else for (let j = 2; j < h; j += 3) rect(img, x, y + j, w, 1, shade(inner, 0.86)); // blinds
  if (panes) { rect(img, x + Math.floor(w / 2), y, 1, h, frame); rect(img, x, y + Math.floor(h / 2), w, 1, frame); }
  rect(img, x - 2, y + h + 1, w + 4, 2, shade(rgb(c.wall), 1.2)); // sill
  rect(img, x - 2, y + h + 3, w + 4, 1, shade(rgb(c.wall), 0.72));
}

/** One building bay (one storey tall, one window wide). Tiles left-right and up-down. */
export function paintFacade(kind, size = 64) {
  const c = FACADE[kind] || FACADE.office;
  const img = newImg(size, size), s = size / 64, wall = rgb(c.wall);
  weathered(img, wall, kind === 'glass' ? 0.1 : 0.18, 0.1, kind.length * 31);
  if (kind !== 'glass') applyDirectionalRelief(img, 0.55, 4, 3, kind.length * 47 + 3);
  const S = (v) => Math.round(v * s);
  if (kind === 'glass') { // curtain wall: tall tinted panes, bevelled mullions, architectural spandrel
    for (let j = 0; j < S(50); j++) {
      const sky = 1.22 - 0.44 * (j / S(50));
      rect(img, 0, S(2) + j, size, 1, shade(rgb(c.glass), sky));
    }
    // subtle interior ceiling/blind depth bands without a repetitive lit rectangle
    for (let j = S(6); j < S(46); j += S(8)) rect(img, 0, j, size, 1, shade(rgb(c.glass), 0.82), 0.45);
    rect(img, 0, S(52), size, S(12), shade(wall, 0.88));
    rect(img, 0, S(52), size, 1, shade(wall, 1.35));
    rect(img, 0, S(57), size, 1, shade(wall, 0.65));
    for (const mx of [S(15), S(47)]) {
      rect(img, mx, 0, S(2), size, rgb(c.frame));
      rect(img, mx + S(2), 0, 1, size, shade(rgb(c.frame), 1.65));
    }
    for (let j = 0; j < S(50); j++) {
      const rx = S(6) + Math.floor(j * 0.65);
      setPx(img, rx, S(2) + j, [230, 238, 245], 0.28);
      setPx(img, rx + 1, S(2) + j, [230, 238, 245], 0.14);
      setPx(img, rx + S(32), S(2) + j, [230, 238, 245], 0.28);
    }
  } else if (kind === 'office' || kind === 'office-lit') {
    // 2x2 architectural bay grid with varied lit/dark windows and spandrel ledges
    const half = size >> 1;
    for (let row = 0; row < 2; row++) {
      const y0 = row * half;
      rect(img, 0, y0 + half - S(4), size, S(4), shade(wall, 0.82)); // floor spandrel
      rect(img, 0, y0 + half - S(4), size, 1, shade(wall, 1.2));
      rect(img, 0, y0 + half - 1, size, 1, shade(wall, 0.65));
      for (let col = 0; col < 2; col++) {
        const x0 = col * half;
        const isLit = kind === 'office-lit' && ((row + col) % 2 === 0 || hashi(col + 3, row + 7, 19) > 0.62);
        windowAt(img, x0 + S(5), y0 + S(6), half - S(10), half - S(15), c, isLit, false);
        rect(img, x0 + (half >> 1), y0 + S(6), 1, half - S(15), rgb(c.frame));
      }
    }
  } else if (kind === 'house') {
    for (let j = 0; j < size; j += S(6)) {
      rect(img, 0, j, size, 1, shade(wall, 0.84)); // siding board shadow
      rect(img, 0, j + 1, size, 1, shade(wall, 1.08), 0.5); // lit lip
    }
    windowAt(img, S(20), S(16), S(24), S(26), c, false, true);
    rect(img, S(14), S(15), S(4), S(28), shade(rgb('#5a6e5a'), 1)); rect(img, S(46), S(15), S(4), S(28), shade(rgb('#5a6e5a'), 1)); // shutters
  } else if (kind === 'metal') { // corrugated sheet: 16 ridges, lit on one side
    for (let x = 0; x < size; x++) {
      const k = 0.82 + 0.3 * Math.sin((x / size) * Math.PI * 2 * 16);
      for (let y = 0; y < size; y++) setPx(img, x, y, shade(wall, k), 0.6);
    }
    for (let x = 0; x < size; x += S(16)) for (let y = S(4); y < size; y += S(10)) setPx(img, x + S(2), y, [70, 72, 76], 0.9); // rivets
  } else if (kind === 'wood') { // barn planks with gaps and a trim board
    const pw = S(8);
    for (let x = 0; x < size; x += pw) {
      rect(img, x, 0, 1, size, shade(wall, 0.55));
      const k = 0.9 + hashi(x, 0, 41) * 0.22;
      for (let y = 0; y < size; y++) for (let i = 1; i < pw; i++) setPx(img, x + i, y, shade(wall, k * (0.95 + 0.1 * Math.sin((y + x * 7) * 0.35))), 0.5);
    }
    rect(img, 0, 0, size, S(3), [232, 226, 214]); rect(img, 0, S(3), size, 1, shade(wall, 0.5));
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

/** Sidewalk slabs, 1.5 m square at 64 px: joints, chips, gum and stains, seamless. */
export function paintSidewalk(size = 64) {
  const img = newImg(size, size);
  weathered(img, [176, 174, 168], 0.22, 0.16, 41);
  applyDirectionalRelief(img, 0.65, 4, 3, 45);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) { // darker slab edges, a lit top-left lip
    if (x === 0 || y === 0) setPx(img, x, y, [92, 90, 86], 0.85);
    else if (x === 1 || y === 1) setPx(img, x, y, [206, 204, 198], 0.5);
  }
  for (let k = 0; k < 26; k++) { // gum spots and grit
    const x = Math.floor(hashi(k, 1, 42) * size), y = Math.floor(hashi(k, 2, 42) * size);
    setPx(img, x, y, hashi(k, 3, 42) > 0.5 ? [70, 68, 66] : [214, 212, 206], 0.6);
  }
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) { // water stains
    const n = tileFbm(x, y, size, 2, 3, 43);
    if (n > 0.6) setPx(img, x, y, [120, 116, 110], Math.min(0.3, (n - 0.6) * 1.8));
  }
  for (let j = 0; j < 9; j++) setPx(img, 20 + j, 30 + Math.round(Math.sin(j) * 1.5), [100, 98, 94], 0.7); // a crack
  return img;
}

/** Faded road paint for crossings. */
export function paintPaint(size = 32) {
  const img = newImg(size, size);
  weathered(img, [232, 230, 222], 0.28, 0.2, 51);
  for (let k = 0; k < size * size / 6; k++) setPx(img, Math.floor(hashi(k, 1, 52) * size), Math.floor(hashi(k, 2, 52) * size), [120, 120, 118], 0.55);
  return img;
}

/** Light dirt for street furniture; vertex colours carry the actual colour. */
export function paintGrime(size = 32) {
  const img = newImg(size, size);
  weathered(img, [236, 236, 236], 0.18, 0.14, 61);
  for (let k = 0; k < 40; k++) setPx(img, Math.floor(hashi(k, 1, 62) * size), Math.floor(hashi(k, 2, 62) * size), [190, 190, 188], 0.6);
  return img;
}

/** Ground-floor shop window bay, 2.4 m × 3.6 m: lit interior with shelves, kick plate, transom. */
export function paintStorefront(size = 64) {
  const img = newImg(size, size), S = (v) => Math.round((v * size) / 64);
  const frame = [52, 50, 48];
  rect(img, 0, 0, size, size, frame);
  for (let j = S(10); j < S(52); j++) { // interior seen through glass: warm light, darker at the floor
    const k = 0.75 + 0.35 * (1 - (j - S(10)) / S(42));
    rect(img, S(3), j, S(58), 1, shade([214, 182, 120], k));
  }
  for (let r = 0; r < 3; r++) { // shelves with goods
    const y = S(22 + r * 10);
    rect(img, S(3), y, S(58), S(2), [92, 70, 48]);
    for (let x = S(5); x < S(59); x += S(3)) {
      const c = [[180, 60, 50], [60, 110, 170], [220, 200, 90], [80, 150, 90], [230, 230, 220]][Math.floor(hashi(x, r, 71) * 5)];
      rect(img, x, y - S(4), S(2), S(4), shade(c, 0.8 + hashi(x, r, 72) * 0.3));
    }
  }
  for (let j = S(10); j < S(52); j++) { const rx = S(8) + Math.floor((j - S(10)) * 0.9); if (rx < S(60)) setPx(img, rx, j, [255, 250, 235], 0.25); } // reflection
  rect(img, 0, S(52), size, S(12), [70, 66, 62]); rect(img, 0, S(52), size, 1, [120, 116, 110]); // kick plate
  rect(img, S(3), S(2), S(58), S(6), [70, 86, 100]); // transom glass
  rect(img, 0, 0, 1, size, [90, 88, 84]); rect(img, size - 1, 0, 1, size, [30, 30, 30]);
  return img;
}

/** Doors at 32×64: glass shop door, wooden house door, apartment lobby door. */
export function paintDoor(kind, w = 32, h = 64) {
  const img = newImg(w, h);
  if (kind === 'house') {
    weathered(img, [120, 70, 44], 0.15, 0.12, 81);
    for (const [y0, y1] of [[6, 26], [32, 58]]) { rect(img, 5, y0, 22, 1, [70, 40, 26]); rect(img, 5, y1, 22, 1, [160, 104, 70]); rect(img, 5, y0, 1, y1 - y0, [70, 40, 26]); rect(img, 26, y0, 1, y1 - y0, [160, 104, 70]); }
    rect(img, 10, 10, 12, 10, [60, 74, 86]); rect(img, 15, 10, 1, 10, [120, 70, 44]);
    rect(img, 24, 36, 3, 3, [220, 190, 90]);
  } else {
    const glass = kind === 'shop' ? [200, 170, 110] : [150, 140, 110];
    rect(img, 0, 0, w, h, [44, 42, 40]);
    for (const x0 of [2, 17]) {
      for (let j = 3; j < h - 8; j++) rect(img, x0, j, 13, 1, shade(glass, 0.75 + 0.35 * (1 - j / h)));
      rect(img, x0 + 2, 30, 9, 2, [180, 180, 176]); // push bar
    }
    rect(img, 0, h - 6, w, 6, [70, 66, 60]);
    for (let j = 3; j < h - 8; j++) setPx(img, 5 + Math.floor(j / 6), j, [255, 255, 240], 0.25);
    if (kind === 'shop') { rect(img, 4, 14, 9, 5, [200, 40, 30]); rect(img, 5, 15, 7, 3, [240, 230, 220]); } // OPEN sign
  }
  return img;
}

/** Striped awning canvas (white stripes; vertex colour paints the dark stripes). */
export function paintAwning(size = 32) {
  const img = newImg(size, size);
  for (let x = 0; x < size; x++) {
    const stripe = Math.floor(x / (size / 4)) % 2 === 0;
    for (let y = 0; y < size; y++) setPx(img, x, y, stripe ? [230, 230, 230] : [130, 130, 130]);
  }
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) { const n = tileFbm(x, y, size, 2, 3, 91); setPx(img, x, y, [60, 60, 60], Math.max(0, (n - 0.55)) * 0.6); }
  return img;
}

/** Interior floors: checker tiles (shops, diners), planks (homes), carpet (lobbies, offices). */
export function paintFloor(kind, size = 64) {
  const img = newImg(size, size);
  if (kind === 'tile') {
    const t = size / 4;
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const dark = (Math.floor(x / t) + Math.floor(y / t)) % 2 === 1;
      const g = (hashi(x, y, 101) - 0.5) * 0.08;
      setPx(img, x, y, shade(dark ? [66, 70, 74] : [214, 210, 198], 1 + g));
      if (x % t === 0 || y % t === 0) setPx(img, x, y, [112, 110, 104], 0.75);
      else if (x % t === 1 || y % t === 1) setPx(img, x, y, [232, 228, 218], 0.25);
    }
  } else if (kind === 'wood') {
    weathered(img, [150, 104, 64], 0.12, 0.1, 103);
    const pw = size / 8;
    for (let x = 0; x < size; x++) {
      const row = Math.floor(x / pw);
      for (let y = 0; y < size; y++) {
        const g = Math.sin((y + row * 13) * 0.4 + Math.sin(y * 0.11 + row) * 2) * 0.08;
        setPx(img, x, y, shade([150, 104, 64], 0.9 + g + (row % 3) * 0.05));
        if (x % pw === 0 || (y + row * 23) % size === 0) setPx(img, x, y, [70, 46, 28], 0.8);
      }
    }
  } else {
    weathered(img, [92, 82, 104], 0.15, 0.25, 105);
    for (let y = 0; y < size; y += 4) for (let x = (y / 4) % 2 * 2; x < size; x += 4) setPx(img, x, y, [120, 108, 134], 0.5);
  }
  return img;
}

/** Interior walls: plaster with a dado rail and skirting; vertex colour tints the paint. */
export function paintWall(size = 64) {
  const img = newImg(size, size);
  weathered(img, [222, 218, 206], 0.1, 0.06, 107);
  rect(img, 0, size - 4, size, 4, [110, 96, 80]); // skirting (v=0 is the bottom row after the flip)
  rect(img, 0, size - 26, size, 2, [190, 184, 170]);
  for (let y = 0; y < size - 26; y++) for (let x = 0; x < size; x++) { const n = tileFbm(x, y, size, 2, 3, 109); if (n > 0.62) setPx(img, x, y, [180, 170, 150], (n - 0.62) * 0.8); }
  return img;
}

function texFromImg(img, repeat) {
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = img.w; c.height = img.h;
  c.getContext('2d').putImageData(new ImageData(img.data, img.w, img.h), 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.magFilter = THREE.NearestFilter;
  t.minFilter = repeat ? THREE.NearestMipmapNearestFilter : THREE.NearestFilter;
  t.generateMipmaps = !!repeat;
  if (repeat) { t.wrapS = THREE.RepeatWrapping; t.wrapT = THREE.RepeatWrapping; }
  else { t.wrapS = THREE.ClampToEdgeWrapping; t.wrapT = THREE.ClampToEdgeWrapping; }
  own.add(t);
  return t;
}

/** @param {any} tf texture factory from psx_pipeline, or null in headless tests */
export function createOpenMaterials(tf) {
  const vc = { vertexColors: true };
  const facade = (kind) => texFromImg(paintFacade(kind, 64), true);
  const propsTex = texFromImg(paintProps(64), true);
  const waterTex = texFromImg(paintWater(128), true);
  if (waterTex) waterTex.repeat.set(48, 48);
  const mats = {
    terrain: makeMat({ map: texFromImg(paintGround(256), true), ...vc }),
    // the same asphalt (lanes, edge lines, wear) as the other maps' roads
    road: makeMat({ map: tf && tf.asphalt ? tf.asphalt : null, color: tf && tf.asphalt ? 0xffffff : 0x46484c, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
    avenueRoad: makeMat({ map: texFromImg(paintMultiLaneAsphalt('avenue', 256), true), color: 0xffffff, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
    highwayRoad: makeMat({ map: texFromImg(paintMultiLaneAsphalt('highway', 256), true), color: 0xffffff, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
    // tinted to the road asphalt's average tone (~59 grey); 0x909094 left every crossing a dark patch
    junction: makeMat({ map: texFromImg(paintPlainAsphalt(256), true), color: 0xc0c0c2, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }),
    dirtRoad: makeMat({ map: tf && tf.dirt ? tf.dirt : null, color: 0xa89070, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
    glass: makeMat({ map: facade('glass'), ...vc }),
    office: makeMat({ map: facade('office-lit'), ...vc }),
    house: makeMat({ map: facade('house'), ...vc }),
    metal: makeMat({ map: facade('metal'), ...vc }),
    wood: makeMat({ map: facade('wood'), ...vc }),
    concrete: makeMat({ map: tf && tf.gridConcrete ? tf.gridConcrete : null, ...vc }),
    roof: makeMat({ map: texFromImg(paintRoof(128), true), ...vc }),
    props: makeMat({ map: propsTex, ...vc }),
    foliage: makeMat({ map: texFromImg(paintFoliage(64), true), ...vc, side: THREE.DoubleSide }),
    lamp: makeMat({ map: propsTex, ...vc, emissive: 0x221a08 }),
    water: makeMat({ map: waterTex, color: 0xffffff, transparent: true, opacity: 0.86, depthWrite: false }),
  };
  mats.sidewalk = makeMat({ map: texFromImg(paintSidewalk(64), true), ...vc, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });
  mats.paint = makeMat({ map: texFromImg(paintPaint(32), true), ...vc, polygonOffset: true, polygonOffsetFactor: -8, polygonOffsetUnits: -8 });
  mats.street = makeMat({ map: texFromImg(paintGrime(32), true), ...vc });
  mats.storefront = makeMat({ map: texFromImg(paintStorefront(64), true), ...vc, emissive: 0x2a2010 });
  mats.doorShop = makeMat({ map: texFromImg(paintDoor('shop'), false), ...vc, emissive: 0x1a140a });
  mats.doorHouse = makeMat({ map: texFromImg(paintDoor('house'), false), ...vc });
  mats.doorLobby = makeMat({ map: texFromImg(paintDoor('lobby'), false), ...vc, emissive: 0x14100a });
  mats.floorTile = makeMat({ map: texFromImg(paintFloor('tile'), true), ...vc });
  mats.floorWood = makeMat({ map: texFromImg(paintFloor('wood'), true), ...vc });
  mats.floorCarpet = makeMat({ map: texFromImg(paintFloor('carpet'), true), ...vc });
  mats.wall = makeMat({ map: texFromImg(paintWall(64), true), ...vc });
  mats.glow = makeMat({ ...vc, emissive: 0x9aa4a8 });
  mats.awning = makeMat({ map: texFromImg(paintAwning(32), true), ...vc, side: THREE.DoubleSide });
  /** A material owned by one chunk (it disposes it with the chunk), e.g. that chunk's sign sheet. */
  mats.makeLocal = (opts) => makeMat(opts);
  const signs = new Map();
  mats.sign = (label) => {
    if (!signs.has(label)) {
      const map = tf && typeof tf.makeSignTexture === 'function' ? tf.makeSignTexture(label, '#1f5a34', '#f2f2ea', '#f2f2ea') : null;
      signs.set(label, makeMat({ map, color: map ? 0xffffff : 0x2a6a3c }));
    }
    return signs.get(label);
  };
  mats.dispose = () => {
    for (const m of Object.values(mats)) if (m && m.isMaterial) { if (m.map && own.has(m.map)) { own.delete(m.map); m.map.dispose(); } m.dispose(); }
    for (const m of signs.values()) { if (m.map) m.map.dispose(); m.dispose(); }
  };
  return mats;
}
