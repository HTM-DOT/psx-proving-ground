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
  const lineW = S(4);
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
  // Paint seamless leafy RGB across the full tile so mipmaps never bleed black into cutout edges
  weathered(img, [168, 184, 152], 0.28, 0.14, 131);
  applyDirectionalRelief(img, 1.1, 4, 3, 132);
  for (let k = 0; k < size * size / 20; k++) {
    const cx = Math.floor(hashi(k, 1, 133) * size), cy = Math.floor(hashi(k, 2, 133) * size);
    const r = 1 + Math.floor(hashi(k, 3, 133) * 2.5);
    const lit = hashi(k, 4, 133) > 0.45;
    const col = lit ? [224, 236, 200] : [92, 112, 82];
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      if (dx * dx + dy * dy <= r * r) setPx(img, cx + dx, cy + dy, col, 0.48);
    }
  }
  // Carve an organic leafy tree-crown alpha silhouette (transparent corners & edges for LOD1 quads)
  const d = img.data;
  for (let y = 0; y < size; y++) {
    const ny = (y + 0.5) / size; // 0 = top of crown (v=1), 1 = base (v=0)
    // Tapered organic multi-tiered canopy width + narrow trunk stub at the base
    let halfW;
    if (ny < 0.06) {
      halfW = 0;
    } else if (ny < 0.84) {
      const t = (ny - 0.06) / 0.78;
      // Wide leafy dome peaking around mid-lower crown with organic bough lobes
      const dome = Math.sin(Math.pow(t, 0.72) * Math.PI);
      const bough = 0.09 * Math.sin(ny * Math.PI * 7.0);
      halfW = Math.max(0.08, 0.44 * dome + bough + 0.05);
    } else {
      // Narrow trunk base at bottom of quad
      halfW = 0.09;
    }
    for (let x = 0; x < size; x++) {
      const nx = Math.abs((x + 0.5) / size - 0.5);
      const jitter = (tileFbm(x, y, size, 8, 2, 137) - 0.5) * 0.14;
      const inside = nx <= (halfW + (ny < 0.84 ? jitter : 0));
      const idx = (y * size + x) * 4;
      d[idx + 3] = inside ? 255 : 0;
    }
  }
  return img;
}

/** Seamless coastal water with multi-frequency cross-swell and organic PSX glints (no wallpaper grid). */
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
      // Three non-axis-aligned periodic swell directions eliminate visible tiling bands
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
  applyDirectionalRelief(img, 0.42, 6, 3, 142);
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

/** One building bay (1 storey = 3.2 m tall, 128x128 crisp PSX architectural detail). */
export function paintFacade(kind, size = 128) {
  const c = FACADE[kind] || FACADE.office;
  const img = newImg(size, size), s = size / 128, wall = rgb(c.wall);
  weathered(img, wall, kind === 'glass' ? 0.08 : 0.16, 0.09, kind.length * 31);
  if (kind !== 'glass') applyDirectionalRelief(img, 0.5, 4, 3, kind.length * 47 + 3);
  const S = (v) => Math.max(1, Math.round(v * s));
  if (kind === 'glass') {
    // Modern PSX curtain wall (1 storey tall, 2 wide glazing bays, anodized mullions, interior depth)
    const glassC = rgb(c.glass);
    const frameC = rgb(c.frame);
    const spandrelTop = S(98);
    for (let j = S(4); j < spandrelTop; j++) {
      const t = (j - S(4)) / Math.max(1, spandrelTop - S(4));
      const sky = 1.24 - 0.50 * t + 0.12 * Math.exp(-Math.pow((t - 0.35) / 0.18, 2));
      for (let x = 0; x < size; x++) {
        const bayShift = (x < size / 2) ? 0.03 : -0.02;
        const n = (tileFbm(x, j, size, 6, 2, 71) - 0.5) * 0.08;
        setPx(img, x, j, shade(glassC, sky + bayShift + n));
      }
    }
    // Subtle recessed ceiling grid & blind bands behind glass
    for (let j = S(10); j < S(36); j += S(6)) rect(img, 0, j, size, 1, shade(glassC, 0.72), 0.38);
    rect(img, 0, S(44), size, S(2), shade(frameC, 1.15), 0.85); // transom bar
    rect(img, 0, S(46), size, 1, shade(frameC, 1.55), 0.65);
    // Diagonal sky/cloud specular reflection streaks
    for (let j = S(4); j < spandrelTop; j++) {
      const rx1 = (S(14) + Math.floor(j * 0.65)) % size;
      const rx2 = (S(76) + Math.floor(j * 0.65)) % size;
      setPx(img, rx1, j, [224, 238, 248], 0.30);
      setPx(img, rx1 + 1, j, [224, 238, 248], 0.18);
      setPx(img, rx1 + 2, j, [224, 238, 248], 0.10);
      setPx(img, rx2, j, [224, 238, 248], 0.24);
      setPx(img, rx2 + 1, j, [224, 238, 248], 0.12);
    }
    // Brushed metallic spandrel panel between floors
    rect(img, 0, spandrelTop, size, size - spandrelTop, shade(wall, 0.86));
    for (let j = spandrelTop + S(4); j < size - S(2); j += S(4)) rect(img, 0, j, size, 1, shade(wall, 0.74), 0.45);
    rect(img, 0, spandrelTop, size, S(2), shade(wall, 1.38));
    rect(img, 0, size - S(2), size, S(2), shade(wall, 0.58));
    rect(img, 0, 0, size, S(4), frameC);
    // Vertical anodized aluminum mullions
    for (const mx of [0, S(62), size - S(3)]) {
      rect(img, mx, 0, S(3), size, frameC);
      rect(img, mx + S(3), 0, 1, size, shade(frameC, 1.75), 0.8);
    }
    for (const mx of [S(31), S(94)]) {
      rect(img, mx, S(4), S(2), spandrelTop - S(4), shade(frameC, 1.1));
    }
  } else if (kind === 'office' || kind === 'office-lit') {
    // 1 storey vertically (3.2 m) x 2 architectural window bays horizontally; daytime glass is realistic dark reflective (no noon checkerboard)
    const half = size >> 1;
    // Masonry course lines & subtle pilasters
    for (let j = 0; j < size; j += S(12)) rect(img, 0, j, size, 1, shade(wall, 0.90), 0.32);
    // Upper lintel & lower floor spandrel cornice
    rect(img, 0, 0, size, S(12), shade(wall, 0.88));
    rect(img, 0, S(12), size, S(2), shade(wall, 0.68));
    rect(img, 0, size - S(16), size, S(16), shade(wall, 0.82));
    rect(img, 0, size - S(16), size, S(2), shade(wall, 1.22));
    rect(img, 0, size - S(2), size, S(2), shade(wall, 0.64));
    // Two tall 1-storey windows (~1.95 m tall) with frames, vertical mullions, sills & subtle reflections
    const winY = S(22), winH = S(76), winW = half - S(16);
    for (let col = 0; col < 2; col++) {
      const x0 = col * half + S(8);
      windowAt(img, x0, winY, winW, winH, c, false, false);
      // Center vertical mullion + upper transom bar
      rect(img, x0 + (winW >> 1), winY, S(2), winH, rgb(c.frame));
      rect(img, x0, winY + S(22), winW, S(2), rgb(c.frame));
      // Subtle interior venetian blind hint in upper third of pane
      for (let bj = winY + S(4); bj < winY + S(20); bj += S(4)) {
        rect(img, x0 + S(2), bj, winW - S(4), 1, shade(rgb(c.glass), 1.32), 0.28);
      }
    }
  } else if (kind === 'house' || kind === 'siding') {
    // Crisp clapboard siding boards
    const boardH = S(10);
    for (let j = 0; j < size; j += boardH) {
      rect(img, 0, j, size, S(2), shade(wall, 0.82));
      rect(img, 0, j + S(2), size, 1, shade(wall, 1.10), 0.55);
    }
    if (kind === 'siding') return img; // plain clapboard (garages & gables)
    // 1-storey residential window with neutral slate louvered shutters (immune to SIDING vertexColor tint corruption)
    const wx = S(38), wy = S(26), ww = S(52), wh = S(62);
    windowAt(img, wx, wy, ww, wh, c, false, true);
    const shCol = [68, 72, 76]; // neutral charcoal-slate so vertexColors siding never turns shutters neon
    for (const sx of [wx - S(14), wx + ww + S(4)]) {
      rect(img, sx, wy - S(2), S(10), wh + S(4), shCol);
      rect(img, sx, wy - S(2), S(10), 1, shade(shCol, 1.25));
      rect(img, sx, wy + wh + S(1), S(10), 1, shade(shCol, 0.65));
      for (let lj = wy + S(2); lj < wy + wh - S(2); lj += S(5)) {
        rect(img, sx + S(2), lj, S(6), S(2), shade(shCol, 0.72));
        rect(img, sx + S(2), lj + S(2), S(6), 1, shade(shCol, 1.18), 0.5);
      }
    }
  } else if (kind === 'metal') { // corrugated sheet: 16 ridges, lit on one side
    for (let x = 0; x < size; x++) {
      const k = 0.82 + 0.3 * Math.sin((x / size) * Math.PI * 2 * 16);
      for (let y = 0; y < size; y++) setPx(img, x, y, shade(wall, k), 0.6);
    }
    for (let x = 0; x < size; x += S(32)) for (let y = S(8); y < size; y += S(20)) setPx(img, x + S(4), y, [70, 72, 76], 0.9);
  } else if (kind === 'wood') { // barn planks with gaps and a trim board
    const pw = S(16);
    for (let x = 0; x < size; x += pw) {
      rect(img, x, 0, S(2), size, shade(wall, 0.55));
      const k = 0.9 + hashi(x, 0, 41) * 0.22;
      for (let y = 0; y < size; y++) for (let i = S(2); i < pw; i++) setPx(img, x + i, y, shade(wall, k * (0.95 + 0.1 * Math.sin((y + x * 7) * 0.25))), 0.5);
    }
    rect(img, 0, 0, size, S(6), [232, 226, 214]); rect(img, 0, S(6), size, S(2), shade(wall, 0.5));
  }
  return img;
}

/** Night-only emissive window mask matching paintFacade(kind, 128); black on walls/frames so only lit windows glow at dusk/night. */
export function paintFacadeEmissive(kind, size = 128) {
  const img = newImg(size, size);
  const s = size / 128;
  const S = (v) => Math.max(1, Math.round(v * s));
  // Fill pure opaque black
  for (let i = 3; i < img.data.length; i += 4) img.data[i] = 255;
  if (kind === 'glass') {
    // Only right bay softly lit with horizontal ceiling/blind stripes
    const x0 = S(66), w = S(56), y0 = S(10), h = S(84);
    for (let j = 0; j < h; j++) {
      const warm = 0.72 + 0.28 * (j / h);
      const blind = (j % S(8) < S(2)) ? 0.65 : 1.0;
      rect(img, x0, y0 + j, w, 1, shade([210, 228, 255], warm * blind));
    }
    rect(img, x0, S(44), w, S(3), [0, 0, 0]);
    rect(img, S(94), y0, S(2), h, [0, 0, 0]);
  } else if (kind === 'office' || kind === 'office-lit') {
    // One of the two bays warmly lit at night (subtle organic blind lines)
    const half = size >> 1;
    const x0 = S(8), winY = S(22), winH = S(76), winW = half - S(16);
    for (let j = 0; j < winH; j++) {
      const grad = 0.78 + 0.22 * (j / winH);
      const blind = (j % S(6) < S(2)) ? 0.78 : 1.0;
      rect(img, x0 + S(2), winY + j, winW - S(4), 1, shade([255, 224, 152], grad * blind));
    }
    rect(img, x0 + (winW >> 1), winY, S(2), winH, [0, 0, 0]);
    rect(img, x0, winY + S(22), winW, S(2), [0, 0, 0]);
  } else if (kind === 'house') {
    const wx = S(38), wy = S(26), ww = S(52), wh = S(62);
    for (let j = 0; j < wh; j++) {
      const grad = 0.76 + 0.24 * (j / wh);
      rect(img, wx + S(2), wy + j, ww - S(4), 1, shade([255, 228, 158], grad));
    }
    rect(img, wx + (ww >> 1), wy, S(2), wh, [0, 0, 0]);
    rect(img, wx, wy + (wh >> 1), ww, S(2), [0, 0, 0]);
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

/** 2x2 grid of weathered sidewalk concrete slabs (3.0 m tile at 128 px): varied per-slab tone, subtle joints & aggregate. */
export function paintSidewalk(size = 128) {
  const img = newImg(size, size);
  const half = size >> 1;
  weathered(img, [176, 174, 168], 0.18, 0.14, 41);
  // Subtle per-slab tonal variation across the 4 slabs so repetition disappears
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
  applyDirectionalRelief(img, 0.55, 5, 3, 45);
  // Expansion joints at 0 and half, with subtle bevelled lip
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const onJoint = (x === 0 || y === 0 || x === half || y === half);
    const onLip = (x === 1 || y === 1 || x === half + 1 || y === half + 1);
    if (onJoint) setPx(img, x, y, [96, 94, 90], 0.80);
    else if (onLip) setPx(img, x, y, [206, 204, 198], 0.42);
  }
  for (let k = 0; k < 64; k++) { // subtle mineral grit & aggregate flecks
    const x = Math.floor(hashi(k, 1, 42) * size), y = Math.floor(hashi(k, 2, 42) * size);
    setPx(img, x, y, hashi(k, 3, 42) > 0.5 ? [96, 94, 90] : [214, 212, 206], 0.42);
  }
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) { // soft organic rainwater staining
    const n = tileFbm(x, y, size, 3, 3, 43);
    if (n > 0.62) setPx(img, x, y, [126, 122, 116], Math.min(0.24, (n - 0.62) * 1.4));
  }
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
  const img = newImg(256, 2048);
  const BACK = {
    diner: [224, 196, 150], grocery: [232, 228, 206], pharmacy: [236, 242, 242], laundry: [222, 234, 240], hardware: [214, 202, 172],
    barber: [218, 208, 188], bar: [78, 50, 38], video: [92, 78, 140], books: [214, 182, 120], cafe: [226, 200, 160],
  };
  const pal = [[180, 60, 50], [60, 110, 170], [220, 200, 90], [80, 150, 90], [230, 230, 220], [200, 120, 60], [140, 70, 140]];
  const FONT3X5 = {
    O: ['111', '101', '101', '101', '111'],
    P: ['111', '101', '111', '100', '100'],
    E: ['111', '100', '110', '100', '111'],
    N: ['101', '111', '111', '101', '101'],
    S: ['111', '100', '111', '001', '111'],
    A: ['010', '101', '111', '101', '101'],
    L: ['100', '100', '100', '100', '111'],
  };
  STOREFRONT_SLOTS.forEach((type, slot) => {
    for (let v = 0; v < 2; v++) {
      const ox = v * 128, oy = slot * 128, seed = slot * 7 + v;
      // Scale logical 64x64 layout cleanly into 128x128 cell with 2x pixel density
      const R = (x, y, w, h, c, a = 1) => rect(img, ox + Math.round(x * 2), oy + Math.round(y * 2), Math.max(1, Math.round(w * 2)), Math.max(1, Math.round(h * 2)), c, a);
      const P = (x, y, c, a = 1) => rect(img, ox + Math.round(x * 2), oy + Math.round(y * 2), 2, 2, c, a);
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
        const cr = r * 2, ccx = ox + Math.round(cx * 2), ccy = oy + Math.round(cy * 2);
        for (let j = -cr; j <= cr; j++) for (let i = -cr; i <= cr; i++) if (i * i + j * j <= cr * cr + cr * 0.5) setPx(img, ccx + i, ccy + j, c, a);
      };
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
          // crisp neon OPEN sign on the glass
          const n = [255, 74, 86];
          R(18, 12, 28, 1, n); R(18, 21, 28, 1, n); R(18, 12, 1, 10, n); R(45, 12, 1, 10, n);
          drawWord('OPEN', 46, 29, [255, 224, 210], 2);
        }
      } else if (type === 'grocery') {
        for (let r = 0; r < 3; r++) { const y = 18 + r * 6; R(3, y, 58, 1, [120, 100, 80]); for (let x = 4; x < 60; x += 2) R(x, y - 4, 2, 4, shade(pal[Math.floor(h(x, r) * 7)], 0.85 + h(r, x) * 0.25)); }
        for (let b = 0; b < 4; b++) { // produce crates
          const x = 4 + b * 14, c = [[200, 40, 36], [240, 140, 40], [110, 170, 60], [236, 210, 70]][(b + v) % 4];
          R(x, 40, 13, 7, [132, 96, 60]); R(x, 40, 13, 1, [170, 130, 90]);
          for (let i = 0; i < 6; i++) disc(x + 2 + i * 2, 38 + (i % 2), 1, shade(c, 0.85 + h(b, i) * 0.3));
        }
        if (v === 1) { R(35, 11, 24, 12, [210, 30, 30]); drawWord('SALE', 78, 28, [250, 246, 236], 2); } // SALE poster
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

/** Smooth weathered urban architectural concrete (no proving-ground crash-test crosshairs). */
export function paintConcrete(size = 128) {
  const img = newImg(size, size);
  weathered(img, [154, 152, 146], 0.12, 0.07, 131);
  // Subtle poured-concrete panel seams and form-tie dots
  for (let y = 0; y < size; y += 32) {
    rect(img, 0, y, size, 1, [112, 110, 106], 0.55);
    rect(img, 0, y + 1, size, 1, [176, 174, 168], 0.28);
  }
  for (let x = 0; x < size; x += 64) {
    rect(img, x, 0, 1, size, [114, 112, 108], 0.42);
  }
  for (let y = 16; y < size; y += 32) {
    for (let x = 16; x < size; x += 32) {
      rect(img, x, y, 2, 2, [104, 102, 98], 0.45);
    }
  }
  applyDirectionalRelief(img, 0.22, 6, 3, 137);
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

/** @param {any} tf texture factory from psx_pipeline, or null in headless tests */
export function createOpenMaterials(tf) {
  const vc = { vertexColors: true };
  const facade = (kind) => texFromImg(paintFacade(kind, 128), true);
  const facadeEmissive = (kind) => texFromImg(paintFacadeEmissive(kind, 128), true);
  const propsTex = texFromImg(paintProps(64), true);
  const waterTex = texFromImg(paintWater(256), true);
  if (waterTex) waterTex.repeat.set(70, 70);
  const mats = {
    terrain: makeMat({ map: texFromImg(paintGround(256), true), ...vc }),
    // the same asphalt (lanes, edge lines, wear) as the other maps' roads
    road: makeMat({ map: tf && tf.asphalt ? tf.asphalt : null, color: tf && tf.asphalt ? 0xffffff : 0x46484c, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
    avenueRoad: makeMat({ map: texFromImg(paintMultiLaneAsphalt('avenue', 256), true), color: 0xffffff, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
    highwayRoad: makeMat({ map: texFromImg(paintMultiLaneAsphalt('highway', 256), true), color: 0xffffff, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
    // tinted to the road asphalt's average tone (~59 grey); 0x909094 left every crossing a dark patch
    junction: makeMat({ map: texFromImg(paintPlainAsphalt(256), true), color: 0xc0c0c2, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 }),
    dirtRoad: makeMat({ map: tf && tf.dirt ? tf.dirt : null, color: 0xa89070, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
    glass: makeMat({ map: facade('glass'), emissiveMap: facadeEmissive('glass'), emissive: 0x000000, ...vc }),
    office: makeMat({ map: facade('office'), emissiveMap: facadeEmissive('office'), emissive: 0x000000, ...vc }),
    house: makeMat({ map: facade('house'), emissiveMap: facadeEmissive('house'), emissive: 0x000000, ...vc }),
    siding: makeMat({ map: facade('siding'), ...vc }),
    metal: makeMat({ map: facade('metal'), ...vc }),
    wood: makeMat({ map: facade('wood'), ...vc }),
    concrete: makeMat({ map: texFromImg(paintConcrete(128), true), ...vc }),
    roof: makeMat({ map: texFromImg(paintRoof(128), true), ...vc, side: THREE.DoubleSide }),
    props: makeMat({ map: propsTex, ...vc }),
    foliage: makeMat({ map: texFromImg(paintFoliage(64), false), ...vc, alphaTest: 0.5, side: THREE.DoubleSide }),
    lamp: makeMat({ map: propsTex, ...vc, emissive: 0x221a08 }),
    water: makeMat({ map: waterTex, color: 0xffffff, transparent: true, opacity: 0.86, depthWrite: false }),
  };
  mats.sidewalk = makeMat({ map: texFromImg(paintSidewalk(128), true), ...vc, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });
  mats.paint = makeMat({ map: texFromImg(paintPaint(32), true), ...vc, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
  mats.street = makeMat({ map: texFromImg(paintGrime(32), true), ...vc });
  mats.parkedCar = makeMat({ map: (tf && tf.metalBody) ? tf.metalBody : texFromImg(paintParkedCar(128), true), ...vc });
  mats.manhole = makeMat({ map: propsTex, ...vc, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
  // 128x128 per-cell storefront atlas with mipmaps + anisotropy: 4 so grazing views stay crisp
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
  mats.storefront = makeMat({ map: shopTex, ...vc, emissive: 0x2a2010, ...facadeOverlayOffset });
  mats.doorShop = makeMat({ map: texFromImg(paintDoor('shop'), false), ...vc, emissive: 0x1a140a, ...facadeOverlayOffset });
  mats.doorHouse = makeMat({ map: texFromImg(paintDoor('house'), false), ...vc, ...facadeOverlayOffset });
  mats.doorGarage = makeMat({ map: texFromImg(paintDoor('garage', 64, 64), false), ...vc, ...facadeOverlayOffset });
  mats.doorLobby = makeMat({ map: texFromImg(paintDoor('lobby'), false), ...vc, emissive: 0x14100a, ...facadeOverlayOffset });
  mats.floorTile = makeMat({ map: texFromImg(paintFloor('tile'), true), ...vc, fog: false, side: THREE.DoubleSide });
  mats.floorWood = makeMat({ map: texFromImg(paintFloor('wood'), true), ...vc, fog: false, side: THREE.DoubleSide });
  mats.floorCarpet = makeMat({ map: texFromImg(paintFloor('carpet'), true), ...vc, fog: false, side: THREE.DoubleSide });
  mats.wall = makeMat({ map: texFromImg(paintWall(64), true), ...vc, fog: false, side: THREE.DoubleSide });
  mats.interiorProps = makeMat({ map: propsTex, ...vc, fog: false });
  mats.glow = makeMat({ ...vc, emissive: 0x9aa4a8, fog: false, side: THREE.DoubleSide });
  mats.awning = makeMat({ map: texFromImg(paintAwning(32), true), ...vc, side: THREE.DoubleSide });
  /** A material owned by one chunk (it disposes it with the chunk), e.g. that chunk's sign sheet. */
  mats.makeLocal = (opts) => makeMat(opts);
  const signs = new Map();
  mats.sign = (label) => {
    if (!signs.has(label)) {
      const map = tf && typeof tf.makeSignTexture === 'function' ? tf.makeSignTexture(label, '#1f5a34', '#f2f2ea', '#f2f2ea') : null;
      signs.set(label, makeMat({ map, color: map ? 0xffffff : 0x2a6a3c, side: THREE.DoubleSide }));
    }
    return signs.get(label);
  };
  mats.dispose = () => {
    for (const m of Object.values(mats)) if (m && m.isMaterial) {
      if (m.map && own.has(m.map)) { own.delete(m.map); m.map.dispose(); }
      if (m.emissiveMap && own.has(m.emissiveMap)) { own.delete(m.emissiveMap); m.emissiveMap.dispose(); }
      m.dispose();
    }
    for (const m of signs.values()) { if (m.map) m.map.dispose(); m.dispose(); }
  };
  return mats;
}
