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
  weathered(img, [74, 76, 80], 0.3, 0.22, 21);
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
  weathered(img, wall, kind === 'glass' ? 0.12 : 0.18, 0.1, kind.length * 31);
  const S = (v) => Math.round(v * s);
  if (kind === 'glass') { // curtain wall: tall panes, mullions, a dark spandrel at the floor line
    for (let j = 0; j < S(50); j++) rect(img, 0, S(2) + j, size, 1, shade(rgb(c.glass), 1.2 - 0.4 * (j / S(50))));
    rect(img, 0, S(52), size, S(12), shade(wall, 0.9));
    rect(img, 0, S(52), size, 1, shade(wall, 1.3));
    for (const mx of [S(15), S(47)]) { rect(img, mx, 0, S(2), size, rgb(c.frame)); rect(img, mx + S(2), 0, 1, size, shade(rgb(c.frame), 1.6)); }
    for (let j = 0; j < S(50); j++) { const rx = S(8) + Math.floor(j * 0.7); setPx(img, rx, S(2) + j, [230, 238, 245], 0.3); setPx(img, rx + S(32), S(2) + j, [230, 238, 245], 0.3); }
    if (hashi(1, 1, 5) > 0) rect(img, S(36), S(30), S(10), S(6), rgb(c.lit), 0.85); // one lit office
  } else if (kind === 'office' || kind === 'office-lit') {
    rect(img, 0, S(58), size, S(6), shade(wall, 0.85)); // floor band
    rect(img, 0, S(58), size, 1, shade(wall, 1.15));
    windowAt(img, S(12), S(14), S(40), S(30), c, kind === 'office-lit', false);
    rect(img, S(31), S(14), S(2), S(30), rgb(c.frame));
  } else if (kind === 'house') {
    for (let j = 0; j < size; j += S(6)) rect(img, 0, j, size, 1, shade(wall, 0.9)); // siding boards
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
  for (let k = 0; k < size * size / 10; k++) {
    const x = Math.floor(hashi(k, 1, 32) * size), y = Math.floor(hashi(k, 2, 32) * size);
    setPx(img, x, y, hashi(k, 3, 32) > 0.5 ? [140, 134, 126] : [56, 54, 52], 0.5);
  }
  for (let y = 0; y < size; y += size / 2) rect(img, 0, y, size, 1, [60, 58, 56], 0.7);
  return img;
}

function texFromImg(img, repeat) {
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = img.w; c.height = img.h;
  c.getContext('2d').putImageData(new ImageData(img.data, img.w, img.h), 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.magFilter = THREE.NearestFilter;
  t.minFilter = THREE.NearestMipmapNearestFilter;
  if (repeat) { t.wrapS = THREE.RepeatWrapping; t.wrapT = THREE.RepeatWrapping; }
  own.add(t);
  return t;
}

/** @param {any} tf texture factory from psx_pipeline, or null in headless tests */
export function createOpenMaterials(tf) {
  const vc = { vertexColors: true };
  const facade = (kind) => texFromImg(paintFacade(kind, 64), true);
  const mats = {
    terrain: makeMat({ map: texFromImg(paintGround(256), true), ...vc }),
    // the same asphalt (lanes, edge lines, wear) as the other maps' roads
    road: makeMat({ map: tf && tf.asphalt ? tf.asphalt : null, color: tf && tf.asphalt ? 0xffffff : 0x46484c, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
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
    props: makeMat({ ...vc }),
    foliage: makeMat({ ...vc, side: THREE.DoubleSide }),
    lamp: makeMat({ ...vc, emissive: 0x221a08 }),
  };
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
