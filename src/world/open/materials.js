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
  house: { wall: '#e4ded2', glass: '#3a4652', frame: '#f4f0e6', lit: '#fff4d0' },
  siding: { wall: '#e4ded2' },
  brick: { wall: '#d2a284', glass: '#34404a', frame: '#efe8da', lit: '#ffeec0' },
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
  } else if (kind === 'house' || kind === 'siding') {
    for (let j = 0; j < size; j += S(6)) {
      rect(img, 0, j, size, 1, shade(wall, 0.84)); // siding board shadow
      rect(img, 0, j + 1, size, 1, shade(wall, 1.08), 0.5); // lit lip
    }
    if (kind === 'siding') return img; // plain clapboard (garages)
    windowAt(img, S(20), S(16), S(24), S(26), c, false, true);
    rect(img, S(14), S(15), S(4), S(28), shade(rgb('#5a6e5a'), 1)); rect(img, S(46), S(15), S(4), S(28), shade(rgb('#5a6e5a'), 1)); // shutters
  } else if (kind === 'brick') { // main-street brick: running bond, a tall sash window with a stone lintel
    const mortar = shade(wall, 1.32);
    for (let j = 0; j < size; j += S(4)) {
      rect(img, 0, j, size, 1, mortar, 0.7);
      const off = (j / S(4)) % 2 ? S(4) : 0;
      for (let x = off; x < size; x += S(8)) rect(img, x, j, 1, S(4), mortar, 0.6);
      for (let x = off + 1; x < size; x += S(8)) { // brick-to-brick colour drift
        const k = 0.88 + hashi(x, j, 53) * 0.22;
        for (let y = j + 1; y < j + S(4) && y < size; y++) for (let i = 0; i < S(8) - 1 && x + i < size; i++) setPx(img, x + i, y, shade(wall, k), 0.35);
      }
    }
    const wx = S(21), wy = S(14), ww = S(22), wh = S(30);
    rect(img, wx - S(3), wy - S(5), ww + S(6), S(4), [222, 214, 196]); // lintel
    rect(img, wx - S(3), wy - S(1), ww + S(6), 1, shade(wall, 0.6));
    windowAt(img, wx, wy, ww, wh, c, false, false);
    rect(img, wx, wy + (wh >> 1), ww, 1, rgb(c.frame)); // sash rail
    rect(img, wx + (ww >> 1), wy, 1, wh, rgb(c.frame));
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

// ---- night windows ------------------------------------------------------------------------
// A facade texture covers one bay (one window wide, one storey tall) and repeats. At night only
// some rooms have the light on, so the facades are painted as a sheet of SHEET_X x SHEET_Y bays
// and an emissive map lights a different set of windows in each bay. Walls stay unlit.

export const SHEET_X = 8, SHEET_Y = 4;
/** Window glass rectangles of one 64-texel bay, per facade kind. */
const WINDOWS = {
  office: [[5, 6, 22, 17], [37, 6, 22, 17], [5, 38, 22, 17], [37, 38, 22, 17]],
  'office-lit': [[5, 6, 22, 17], [37, 6, 22, 17], [5, 38, 22, 17], [37, 38, 22, 17]],
  house: [[20, 16, 24, 26]],
  brick: [[21, 14, 22, 30]],
  glass: [[0, 2, 15, 50], [17, 2, 30, 50], [49, 2, 15, 50]],
};
const LIT_SHARE = { office: 0.42, 'office-lit': 0.42, house: 0.55, brick: 0.5, glass: 0.3 };

/** The day facade repeated into a sheet of bays, so it lines up with paintFacadeNight. */
export function paintFacadeSheet(kind) {
  const bay = paintFacade(kind, 64), img = newImg(64 * SHEET_X, 64 * SHEET_Y);
  for (let by = 0; by < SHEET_Y; by++) for (let bx = 0; bx < SHEET_X; bx++) {
    for (let y = 0; y < 64; y++) {
      const src = y * 64 * 4, dst = ((by * 64 + y) * img.w + bx * 64) * 4;
      img.data.set(bay.data.subarray(src, src + 64 * 4), dst);
    }
  }
  return img;
}

/** Black except for the windows of rooms with the light on: warm lamps, a few cool lights and TVs. */
export function paintFacadeNight(kind) {
  const img = newImg(64 * SHEET_X, 64 * SHEET_Y), wins = WINDOWS[kind] || [], seed = kind.length * 97 + 11;
  for (let i = 3; i < img.data.length; i += 4) img.data[i] = 255;
  for (let by = 0; by < SHEET_Y; by++) for (let bx = 0; bx < SHEET_X; bx++) {
    wins.forEach(([x, y, w, h], k) => {
      const r = hashi(bx * 5 + k, by * 3 + k * 7, seed);
      if (r >= (LIT_SHARE[kind] || 0.4)) return;
      const t = hashi(bx + 31, by * 11 + k, seed + 5);
      const base = t < 0.08 ? [110, 140, 235] : t < 0.2 ? [205, 215, 235] : [255, 205 + Math.floor(t * 30), 130 + Math.floor(t * 40)];
      const dim = 0.7 + 0.3 * hashi(bx, by, seed + k);
      const x0 = bx * 64 + x, y0 = by * 64 + y;
      for (let j = 0; j < h; j++) {
        // a lamp low in the room: brighter at the sill; blinds or curtains break the glass up
        let kk = dim * (0.62 + 0.38 * (j / h));
        if (kind !== 'glass' && kind !== 'house' && j % 3 === 2) kk *= 0.7;
        rect(img, x0, y0 + j, w, 1, shade(base, kk));
      }
      if (kind === 'house' || kind === 'brick') { // curtains drawn to the sides
        const cw = Math.max(2, Math.floor(w * 0.22));
        rect(img, x0, y0, cw, h, shade(base, dim * 0.35)); rect(img, x0 + w - cw, y0, cw, h, shade(base, dim * 0.35));
      }
    });
  }
  return img;
}

/** The pool of light a street lamp throws on the ground: a soft dithered disc, white on black. */
export function paintLightPool(size = 64) {
  const img = newImg(size, size), B = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const r = Math.hypot(x + 0.5 - size / 2, y + 0.5 - size / 2) / (size / 2);
    const a = Math.max(0, 1 - r) ** 1.6;
    const k = Math.floor(Math.min(8, a * 8 + B[(y % 4) * 4 + (x % 4)] / 16)) / 8; // 8 dithered steps
    setPx(img, x, y, [255 * k, 255 * k, 255 * k]);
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

/** Shop types in storefront-atlas order: slot k holds two window bays for that kind of shop. */
export const STOREFRONT_SLOTS = ['diner', 'grocery', 'pharmacy', 'laundry', 'hardware', 'barber', 'bar', 'video', 'books', 'cafe'];

/**
 * Storefront atlas, 128 × 1024: one 64 px row per shop type (STOREFRONT_SLOTS), each with two
 * different window bays (2.4 m × 3.7 m) side by side, so a shop's front shows what it sells and
 * neighbouring bays never repeat one picture.
 */
export function paintStorefrontAtlas() {
  const img = newImg(128, 1024);
  const BACK = {
    diner: [224, 196, 150], grocery: [232, 228, 206], pharmacy: [236, 242, 242], laundry: [222, 234, 240], hardware: [214, 202, 172],
    barber: [218, 208, 188], bar: [78, 50, 38], video: [92, 78, 140], books: [214, 182, 120], cafe: [226, 200, 160],
  };
  const pal = [[180, 60, 50], [60, 110, 170], [220, 200, 90], [80, 150, 90], [230, 230, 220], [200, 120, 60], [140, 70, 140]];
  STOREFRONT_SLOTS.forEach((type, slot) => {
    for (let v = 0; v < 2; v++) {
      const ox = v * 64, oy = slot * 64, seed = slot * 7 + v;
      const R = (x, y, w, h, c, a = 1) => rect(img, ox + x, oy + y, w, h, c, a);
      const P = (x, y, c, a = 1) => setPx(img, ox + x, oy + y, c, a);
      const disc = (cx, cy, r, c, a = 1) => { for (let j = -r; j <= r; j++) for (let i = -r; i <= r; i++) if (i * i + j * j <= r * r + r * 0.6) P(cx + i, cy + j, c, a); };
      const h = (a, b) => hashi(a, b, 900 + seed);
      R(0, 0, 64, 64, [52, 50, 48]);
      const back = BACK[type];
      for (let j = 10; j < 52; j++) R(3, j, 58, 1, shade(back, 0.72 + 0.4 * (1 - (j - 10) / 42))); // lit room, darker to the floor
      R(3, 47, 58, 5, shade(back, 0.55)); // floor
      if (type === 'diner') {
        if (v === 0) {
          R(8, 13, 48, 7, [40, 34, 30]); for (let x = 10; x < 54; x += 2) if (h(x, 1) > 0.35) P(x, 15 + (x % 4 ? 0 : 2), [240, 230, 200]); // menu board
          R(3, 33, 58, 3, [176, 44, 40]); R(3, 36, 58, 7, [214, 210, 198]); // counter
          for (let x = 8; x < 60; x += 9) { R(x, 43, 1, 4, [150, 150, 150]); R(x - 2, 41, 5, 2, [190, 40, 36]); } // stools
          for (let x = 12; x < 60; x += 16) { R(x, 22, 1, 4, [60, 60, 60]); R(x - 2, 26, 5, 2, [250, 220, 140]); }
        } else {
          for (const x of [5, 34]) { R(x, 28, 4, 18, [168, 38, 34]); R(x + 19, 28, 4, 18, [168, 38, 34]); R(x + 6, 34, 11, 2, [236, 236, 228]); R(x + 10, 36, 2, 10, [120, 120, 120]); R(x + 9, 32, 2, 2, [230, 200, 80]); R(x + 13, 32, 2, 2, [200, 80, 60]); }
          for (let x = 3; x < 61; x++) if (((x >> 2) + (x > 30 ? 1 : 0)) % 2) R(x, 47, 1, 5, [238, 236, 226]); else R(x, 47, 1, 5, [40, 40, 44]); // checker floor
          // neon OPEN on the glass
          const n = [255, 70, 80];
          R(18, 13, 28, 1, n); R(18, 20, 28, 1, n); R(18, 13, 1, 8, n); R(45, 13, 1, 8, n);
          for (const x of [21, 27, 33, 39]) R(x, 15, 4, 4, n, 0.85);
        }
      } else if (type === 'grocery') {
        for (let r = 0; r < 3; r++) { const y = 18 + r * 6; R(3, y, 58, 1, [120, 100, 80]); for (let x = 4; x < 60; x += 2) R(x, y - 4, 2, 4, shade(pal[Math.floor(h(x, r) * 7)], 0.85 + h(r, x) * 0.25)); }
        for (let b = 0; b < 4; b++) { // produce crates
          const x = 4 + b * 14, c = [[200, 40, 36], [240, 140, 40], [110, 170, 60], [236, 210, 70]][(b + v) % 4];
          R(x, 40, 13, 7, [132, 96, 60]); R(x, 40, 13, 1, [170, 130, 90]);
          for (let i = 0; i < 6; i++) disc(x + 2 + i * 2, 38 + (i % 2), 1, shade(c, 0.85 + h(b, i) * 0.3));
        }
        if (v === 1) { R(36, 12, 22, 11, [210, 30, 30]); for (const x of [39, 44, 49, 53]) R(x, 15, 3, 5, [250, 246, 236]); } // SALE poster
      } else if (type === 'pharmacy') {
        for (let r = 0; r < 4; r++) { const y = 17 + r * 7; R(3, y, 58, 1, [200, 204, 206]); for (let x = 4; x < 60; x += 3) R(x, y - 5, 2, 5, shade([[180, 210, 230], [240, 200, 210], [250, 250, 250], [190, 230, 190]][Math.floor(h(x, r) * 4)], 0.9 + h(r, x) * 0.15)); }
        R(3, 44, 58, 3, [220, 226, 230]);
        if (v === 0) { const g = [40, 168, 84]; R(26, 20, 12, 4, g); R(30, 16, 4, 12, g); } // green cross on the glass
        else { R(10, 30, 44, 4, [40, 90, 160]); for (let x = 13; x < 52; x += 3) R(x, 31, 2, 2, [240, 240, 240]); }
      } else if (type === 'laundry') {
        const rows = v === 0 ? [32] : [20, 33];
        for (const y of rows) for (let x = 6; x < 50; x += 13) {
          R(x, y, 12, 12, [226, 228, 224]); R(x, y, 12, 1, [250, 250, 250]); R(x + 11, y, 1, 12, [150, 152, 150]);
          disc(x + 6, y + 7, 4, [90, 96, 104]); disc(x + 6, y + 7, 3, [120, 170, 200]); P(x + 4, y + 5, [230, 245, 250]);
          R(x + 2, y + 1, 3, 1, [60, 60, 60]);
        }
        if (v === 0) R(3, 14, 58, 2, [250, 252, 255]); // fluorescent tubes
      } else if (type === 'hardware') {
        R(3, 12, 58, 22, [176, 146, 104]);
        for (let j = 13; j < 34; j += 3) for (let i = 5; i < 60; i += 3) P(i, j, [120, 96, 66]);
        for (let t = 0; t < 7; t++) { const x = 6 + t * 8, c = [[70, 70, 76], [200, 70, 40], [60, 60, 66], [230, 190, 40]][t % 4]; R(x, 15, 1, 10, c); R(x - 1, 15, 3, 2, c); }
        for (let x = 4; x < 60; x += 5) { R(x, 39, 4, 7, shade(pal[Math.floor(h(x, 3) * 7)], 0.9)); R(x, 39, 4, 1, [200, 200, 200]); }
        if (v === 1) { const o = [236, 140, 30]; R(44, 14, 1, 33, o); R(52, 14, 1, 33, o); for (let y = 17; y < 46; y += 5) R(44, y, 9, 1, o); }
      } else if (type === 'barber') {
        if (v === 0) {
          R(8, 13, 48, 15, [100, 96, 88]); R(9, 14, 46, 13, [170, 196, 210]); P(14, 16, [236, 246, 250]); P(15, 17, [236, 246, 250]); // mirror
          for (const x of [14, 38]) { R(x, 33, 12, 7, [30, 28, 28]); R(x + 1, 28, 10, 6, [140, 26, 26]); R(x + 5, 40, 2, 6, [190, 190, 196]); R(x + 2, 45, 8, 1, [190, 190, 196]); }
        } else {
          for (let j = 12; j < 47; j++) for (let i = 6; i < 11; i++) P(i, j, [[220, 40, 40], [250, 250, 250], [40, 70, 170], [250, 250, 250]][((i + j) >> 1) % 4]); // pole
          R(22, 14, 16, 20, [236, 228, 200]); R(24, 16, 12, 10, [80, 60, 50]); R(24, 28, 12, 1, [60, 60, 60]); R(24, 30, 9, 1, [60, 60, 60]); // style poster
          R(44, 33, 12, 7, [30, 28, 28]); R(45, 28, 10, 6, [140, 26, 26]);
        }
      } else if (type === 'bar') {
        R(3, 16, 58, 1, [110, 80, 50]); R(3, 25, 58, 1, [110, 80, 50]);
        for (let r = 0; r < 2; r++) for (let x = 5; x < 60; x += 3) { const c = [[230, 160, 60], [120, 190, 90], [200, 210, 220], [170, 70, 40]][Math.floor(h(x, r) * 4)]; R(x, 11 + r * 9, 2, 5, c); P(x, 10 + r * 9, shade(c, 0.6)); }
        R(3, 35, 58, 3, [92, 52, 30]); R(3, 38, 58, 9, [60, 34, 22]);
        const n = v === 0 ? [80, 200, 255] : [255, 80, 140];
        disc(32, 29, 5, n, 0.5); disc(32, 29, 3, back, 0.9); R(26, 28, 13, 1, n); // neon ring sign
      } else if (type === 'video') {
        for (let k = 0; k < 4; k++) {
          const x = 4 + k * 14, c = [[230, 60, 50], [40, 160, 220], [240, 200, 40], [140, 230, 120]][(k + v) % 4];
          R(x, 12, 12, 17, [20, 20, 24]); R(x + 1, 13, 10, 15, c); disc(x + 6, 19, 3, shade(c, 0.45)); R(x + 2, 25, 8, 2, [250, 250, 240]);
        }
        for (let r = 0; r < 2; r++) { const y = 37 + r * 5; R(3, y, 58, 1, [60, 50, 80]); for (let x = 4; x < 60; x += 2) R(x, y - 4, 1, 4, shade(pal[Math.floor(h(x, r + 5) * 7)], 1.1)); }
        if (v === 1) { const y = [255, 220, 40]; disc(52, 20, 6, y); R(48, 19, 9, 2, [200, 30, 30]); }
      } else if (type === 'books') {
        for (let r = 0; r < 3; r++) { const y = 22 + r * 9; R(3, y, 58, 2, [92, 70, 48]); for (let x = 4; x < 60; x += 2) R(x, y - 6 + Math.floor(h(x, r) * 2), 2, 6 - Math.floor(h(x, r) * 2), shade(pal[Math.floor(h(r, x) * 7)], 0.7 + h(x, r + 9) * 0.35)); }
        if (v === 1) { R(14, 40, 36, 3, [120, 84, 52]); for (let k = 0; k < 5; k++) R(16 + k * 7, 36, 5, 4, pal[k]); } // display table
      } else if (type === 'cafe') {
        R(8, 13, 22, 12, [34, 40, 36]); for (let i = 10; i < 28; i++) if (h(i, 2) > 0.45) P(i, 15 + Math.floor(h(i, 3) * 8), [230, 230, 220]); // chalkboard
        if (v === 0) {
          R(3, 34, 58, 2, [110, 70, 44]); R(3, 36, 58, 10, [200, 220, 224]); for (let x = 6; x < 58; x += 4) disc(x, 41, 1, [[150, 90, 50], [230, 160, 170], [220, 180, 90]][x % 3]);
          R(40, 14, 14, 12, [86, 58, 40]); disc(47, 20, 3, [230, 220, 200]);
        } else {
          for (const x of [14, 42]) { R(x - 6, 36, 12, 2, [120, 80, 50]); R(x - 1, 38, 2, 8, [60, 60, 60]); R(x - 10, 34, 2, 12, [80, 60, 50]); R(x + 8, 34, 2, 12, [80, 60, 50]); }
          disc(56, 40, 4, [60, 130, 60]); R(54, 43, 5, 4, [150, 90, 60]);
        }
      }
      for (let j = 10; j < 52; j++) { const rx = 8 + Math.floor((j - 10) * 0.9); if (rx < 60) { P(rx, j, [255, 250, 235], 0.22); P(rx + 1, j, [255, 250, 235], 0.12); } } // glass glare
      R(0, 52, 64, 12, [70, 66, 62]); R(0, 52, 64, 1, [120, 116, 110]); // kick plate
      R(3, 2, 58, 6, [70, 86, 100]); // transom
      R(0, 0, 1, 64, [90, 88, 84]); R(63, 0, 1, 64, [30, 30, 30]);
    }
  });
  return img;
}

/** Doors at 32×64: glass shop door, wooden house door, apartment lobby door. */
export function paintDoor(kind, w = 32, h = 64) {
  const img = newImg(w, h);
  if (kind === 'garage') { // sectional roll-up door: four ribbed panels and a row of small windows
    weathered(img, [226, 224, 216], 0.1, 0.08, 83);
    for (let p = 0; p < 4; p++) {
      const y0 = Math.floor((p * h) / 4);
      rect(img, 0, y0, w, 1, [150, 148, 142]); rect(img, 0, y0 + 1, w, 1, [248, 246, 240]);
      for (let x = 2; x < w; x += 8) { rect(img, x, y0 + 3, 6, Math.floor(h / 4) - 6, [236, 234, 228]); rect(img, x, y0 + 3, 6, 1, [200, 198, 190]); }
    }
    for (let x = 3; x < w - 2; x += 7) rect(img, x, Math.floor(h * 0.3), 5, 4, [70, 82, 92]);
    rect(img, 0, h - 2, w, 2, [60, 58, 54]);
    return img;
  }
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

/**
 * The city seen from a window high up: a strip that wraps round in x (so one view runs on round a
 * room from pane to pane) with the sky at the top and roofs at the bottom. The night sheet has the
 * same towers, black, with some of their windows lit; it is the glow over the day one.
 */
export function paintSkyline(night, w = 256, h = 128) {
  const img = newImg(w, h);
  const sky0 = night ? rgb('#0c1226') : rgb('#8fb3cf'), sky1 = night ? rgb('#3a2f3e') : rgb('#d6dcd8');
  for (let y = 0; y < h; y++) {
    const t = Math.min(1, y / 70);
    const c = sky0.map((v, k) => v + (sky1[k] - v) * t * t);
    for (let x = 0; x < w; x++) setPx(img, x, y, c);
  }
  if (!night) for (let y = 4; y < 40; y++) for (let x = 0; x < w; x++) { // thin high cloud
    const n = tileFbm(x, y * 3, w, 4, 3, 41);
    if (n > 0.58) setPx(img, x, y, [236, 238, 236], Math.min(0.55, (n - 0.58) * 3));
  }
  // three rows of towers, far (hazy, tall) to near (dark, low); each tower a column of window bays
  const rows = [
    { top: [34, 66], base: 96, wid: [6, 16], day: ['#9aa7b2', '#a9b0b4', '#8f9ca8'], haze: 0.45, seed: 3 },
    { top: [58, 88], base: 112, wid: [9, 22], day: ['#7d8288', '#8c7a6a', '#6f7a84', '#9a8f80'], haze: 0.2, seed: 7 },
    { top: [92, 110], base: h, wid: [14, 30], day: ['#5f5c58', '#6e5f52', '#575d63'], haze: 0, seed: 11 },
  ];
  for (const r of rows) {
    let x = Math.floor(hashi(r.seed, 0, 5) * 10);
    for (let k = 0; x < w + r.wid[1]; k++) {
      const bw = r.wid[0] + Math.floor(hashi(k, r.seed, 1) * (r.wid[1] - r.wid[0]));
      const top = r.top[0] + Math.floor(hashi(k, r.seed, 2) * (r.top[1] - r.top[0]));
      const gap = hashi(k, r.seed, 3) < 0.3 ? 2 + Math.floor(hashi(k, r.seed, 4) * 4) : 0;
      const pick = r.day[Math.floor(hashi(k, r.seed, 6) * r.day.length)];
      const body = night ? shade(rgb('#12141c'), 1 + r.haze * 0.8) : rgb(pick).map((v, j) => v + (sky1[j] - v) * r.haze);
      rect(img, x, top, bw, r.base - top, body);
      if (!night) rect(img, x, top, 1, r.base - top, shade(body, 1.12)); // the sunny edge
      rect(img, x, top, bw, 1, night ? shade(body, 1.4) : shade(body, 0.82)); // the parapet
      if (hashi(k, r.seed, 8) < 0.25) rect(img, x + (bw >> 1), top - 4, 1, 4, body); // an aerial
      if (night && hashi(k, r.seed, 8) < 0.25) setPx(img, x + (bw >> 1), top - 4, [255, 60, 40]);
      // window bays: 2 px wide every 3, one row every 3 (the far row only hints at them)
      const step = r.haze > 0.3 ? 4 : 3;
      for (let wy = top + 3; wy < r.base - 1; wy += step) for (let wx = x + 2; wx < x + bw - 2; wx += step) {
        const on = hashi(wx, wy, r.seed + 17);
        if (night) {
          if (on < 0.32) rect(img, wx, wy, 2, 1, on < 0.06 ? [170, 200, 255] : [255, 206, 128], 0.85 - r.haze);
        } else rect(img, wx, wy, 2, 1, on < 0.5 ? shade(body, 0.72) : [178, 196, 206], r.haze > 0.3 ? 0.4 : 0.8);
      }
      x += bw + gap;
    }
  }
  // the street glow and the near roofs: tanks, vents
  for (let x = 0; x < w; x += 9 + Math.floor(hashi(x, 1, 21) * 14)) {
    const y = h - 6 - Math.floor(hashi(x, 2, 21) * 8);
    rect(img, x, y, 3, 4, night ? [20, 20, 24] : [74, 70, 64]);
  }
  if (night) for (let y = h - 10; y < h; y++) for (let x = 0; x < w; x++) setPx(img, x, y, [255, 150, 70], ((y - (h - 10)) / 10) * 0.25);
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
  // facades with windows: a sheet of bays plus the night map of which rooms are lit
  const sheet = (kind) => {
    const map = texFromImg(paintFacadeSheet(kind), true), emissiveMap = texFromImg(paintFacadeNight(kind), true);
    if (map) { map.repeat.set(1 / SHEET_X, 1 / SHEET_Y); emissiveMap.repeat.set(1 / SHEET_X, 1 / SHEET_Y); }
    return { map, emissiveMap, emissive: 0x000000 };
  };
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
    glass: makeMat({ ...sheet('glass'), ...vc }),
    office: makeMat({ ...sheet('office-lit'), ...vc }),
    house: makeMat({ ...sheet('house'), ...vc }),
    siding: makeMat({ map: facade('siding'), ...vc }),
    brick: makeMat({ ...sheet('brick'), ...vc }),
    metal: makeMat({ map: facade('metal'), ...vc }),
    wood: makeMat({ map: facade('wood'), ...vc }),
    concrete: makeMat({ map: tf && tf.gridConcrete ? tf.gridConcrete : null, ...vc }),
    roof: makeMat({ map: texFromImg(paintRoof(128), true), ...vc }),
    props: makeMat({ map: propsTex, ...vc }),
    foliage: makeMat({ map: texFromImg(paintFoliage(64), true), ...vc, side: THREE.DoubleSide }),
    lamp: makeMat({ map: propsTex, ...vc, emissive: 0x000000 }),
    water: makeMat({ map: waterTex, color: 0xffffff, transparent: true, opacity: 0.86, depthWrite: false }),
  };
  // only the lenses glow, not the poles: lens vertex colours are painted above 1
  const lamp = mats.lamp, baseCompile = lamp.onBeforeCompile, baseKey = lamp.customProgramCacheKey;
  lamp.onBeforeCompile = function (shader, renderer) {
    if (baseCompile) baseCompile.call(this, shader, renderer);
    shader.fragmentShader = shader.fragmentShader.replace('#include <emissivemap_fragment>',
      '#include <emissivemap_fragment>\n#ifdef USE_COLOR\ntotalEmissiveRadiance *= clamp((vColor.r - 1.0) * 3.0, 0.0, 1.0);\n#endif');
  };
  lamp.customProgramCacheKey = function () { return (baseKey ? baseKey.call(this) : '') + '_lens'; };
  const poolTex = texFromImg(paintLightPool(128), false);
  mats.lampPool = new THREE.MeshBasicMaterial({ map: poolTex, color: 0x000000, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false });
  mats.lampPool.visible = false;
  mats.sidewalk = makeMat({ map: texFromImg(paintSidewalk(64), true), ...vc, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });
  mats.paint = makeMat({ map: texFromImg(paintPaint(32), true), ...vc, polygonOffset: true, polygonOffsetFactor: -8, polygonOffsetUnits: -8 });
  mats.street = makeMat({ map: texFromImg(paintGrime(32), true), ...vc });
  // atlas: repeats across (u) inside one shop type's row; rows never bleed into each other (no mipmaps)
  const shopTex = texFromImg(paintStorefrontAtlas(), true);
  if (shopTex) { shopTex.wrapT = THREE.ClampToEdgeWrapping; shopTex.generateMipmaps = false; shopTex.minFilter = THREE.NearestFilter; }
  mats.storefront = makeMat({ map: shopTex, ...vc, emissive: 0x2a2010 });
  // a shop's windows glow at night only while it is open: each storefront carries its hours
  // (from midnight, past 24 runs on after midnight) and the material knows the time of day
  const sf = mats.storefront, sfCompile = sf.onBeforeCompile, sfKey = sf.customProgramCacheKey;
  const hourU = { value: 12 };
  sf.userData.hour = hourU;
  sf.onBeforeCompile = function (shader, renderer) {
    if (sfCompile) sfCompile.call(this, shader, renderer);
    shader.uniforms.uShopHour = hourU;
    shader.vertexShader = 'attribute vec2 hours;\nuniform float uShopHour;\nvarying float vShopOpen;\n' + shader.vertexShader.replace('#include <begin_vertex>',
      '#include <begin_vertex>\nvShopOpen = ((uShopHour >= hours.x && uShopHour < hours.y) || uShopHour + 24.0 < hours.y) ? 1.0 : 0.0;');
    // a shut shop's window goes dark as night falls (the emissive colour rises with the night)
    shader.fragmentShader = 'varying float vShopOpen;\n' + shader.fragmentShader.replace('#include <map_fragment>',
      '#include <map_fragment>\ndiffuseColor.rgb *= 1.0 - (1.0 - vShopOpen) * clamp(emissive.r * 3.0, 0.0, 1.0) * 0.7;').replace('#include <emissivemap_fragment>',
      '#include <emissivemap_fragment>\ntotalEmissiveRadiance *= mix(0.08, 1.6, vShopOpen);');
  };
  sf.customProgramCacheKey = function () { return (sfKey ? sfKey.call(this) : '') + '_hours'; };
  mats.doorShop = makeMat({ map: texFromImg(paintDoor('shop'), false), ...vc, emissive: 0x1a140a });
  mats.doorHouse = makeMat({ map: texFromImg(paintDoor('house'), false), ...vc });
  mats.doorGarage = makeMat({ map: texFromImg(paintDoor('garage', 64, 64), false), ...vc });
  mats.doorLobby = makeMat({ map: texFromImg(paintDoor('lobby'), false), ...vc, emissive: 0x14100a });
  mats.floorTile = makeMat({ map: texFromImg(paintFloor('tile'), true), ...vc });
  mats.floorWood = makeMat({ map: texFromImg(paintFloor('wood'), true), ...vc });
  mats.floorCarpet = makeMat({ map: texFromImg(paintFloor('carpet'), true), ...vc });
  // rooms below the map: a warm self-light so the walls turned from the sun don't go cold blue
  mats.wall = makeMat({ map: texFromImg(paintWall(64), true), ...vc, emissive: 0x2c241a });
  mats.ceiling = makeMat({ ...vc, emissive: 0x4a453c });
  mats.glow = makeMat({ ...vc, emissive: 0x9aa4a8 });
  mats.pane = makeMat({ ...vc, emissive: 0x9aa4a8 }); // windows seen from inside: follow the sky
  // windows high up show the city: the day sheet by day, the lit-window sheet glowing at night
  const cityDay = texFromImg(paintSkyline(false), true), cityNight = texFromImg(paintSkyline(true), true);
  mats.paneCity = makeMat({ map: cityDay, emissiveMap: cityDay, ...vc, emissive: 0x9e9e9e });
  mats.paneCity.userData.sheets = { day: cityDay, night: cityNight };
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
    for (const m of Object.values(mats)) if (m && m.isMaterial) {
      for (const t of [m.map, m.emissiveMap]) if (t && own.has(t)) { own.delete(t); t.dispose(); }
      m.dispose();
    }
    for (const m of signs.values()) { if (m.map) m.map.dispose(); m.dispose(); }
  };
  return mats;
}
