import * as THREE from 'three';
import { Bucket } from '../world/open/bucket.js';

// Articulated low-poly PSX person (~1.75 m tall) with connected shoulders, elbows, knees,
// independent shoes, varied hair/hats, ragdoll/limp/rain poses, and 4 procedural 256x256
// NearestFilter texture atlases. Shared by the player (separate meshes) and open-world crowds
// (InstancedMesh per part). People face -Z, like the cars.

const WHITE = [1, 1, 1];
const THIGH_LEN = 0.44;
const SHIN_LEN = 0.42;
const UPPER_ARM_LEN = 0.29;

export const VARIANT_COUNT = 4;

// ---- procedural 256x256 PSX character texture atlas (4 distinct variants) -------------------
// Quadrants (flipY = true -> v=1 is py=0 top, v=0 is py=size-1 bottom):
//   TL (0..half-1, 0..half-1)       u:0..0.5, v:0.5..1.0 -> face & skin
//   TR (half..size-1, 0..half-1)    u:0.5..1.0, v:0.5..1.0 -> shirt / jacket / hoodie fabric
//   BL (0..half-1, half..size-1)    u:0..0.5, v:0..0.5   -> pants (top) & shoes (bottom)
//   BR (half..size-1, half..size-1) u:0.5..1.0, v:0..0.5 -> hair strands (top) & contact shadow (bottom)

const hashi = (x, y, s) => {
  let h = (x * 374761393 + y * 668265263 + s * 2246822519) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};
const clamp = (v) => (v < 0 ? 0 : v > 255 ? 255 : v);

export function paintCharacterTexture(size = 256, variant = 0) {
  const vId = ((variant | 0) % VARIANT_COUNT + VARIANT_COUNT) % VARIANT_COUNT;
  const data = new Uint8ClampedArray(size * size * 4);
  const S = (v) => Math.round((v * size) / 128);
  const put = (x, y, r, g, b, a = 1) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    const i = (y * size + x) * 4;
    data[i] = clamp(data[i] * (1 - a) + r * a);
    data[i + 1] = clamp(data[i + 1] * (1 - a) + g * a);
    data[i + 2] = clamp(data[i + 2] * (1 - a) + b * a);
    data[i + 3] = 255;
  };
  const box = (x, y, w, h, r, g, b, a = 1) => {
    for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) put(i, j, r, g, b, a);
  };
  const half = size >> 1;

  // 1. TL: Face & skin (neutral bright base so instance skin tint multiplies cleanly)
  for (let y = 0; y < half; y++) for (let x = 0; x < half; x++) {
    const nx = (x / half - 0.5) * 2, ny = (y / half - 0.5) * 2;
    const shade = 242 - Math.min(34, (nx * nx * 24 + Math.max(0, ny) * 18)) + (hashi(x, y, 1 + vId * 17) - 0.5) * 10;
    put(x, y, shade, shade * 0.97, shade * 0.94);
  }
  // cheek warmth / subtle blush on variants 1 and 3
  if (vId === 1 || vId === 3) {
    box(S(11), S(33), S(11), S(6), 232, 168, 160, 0.34);
    box(S(42), S(33), S(11), S(6), 232, 168, 160, 0.34);
  }
  // eyebrows (varied thickness & angle per variant)
  const browY = vId === 2 ? S(19) : vId === 1 ? S(17) : S(18);
  const browH = vId === 2 ? S(4) : S(3);
  box(S(14), browY, S(12), browH, 86, 68, 56, 0.88);
  box(S(38), browY, S(12), browH, 86, 68, 56, 0.88);
  // eyes: sclera + iris (varied shade) + crisp specular catchlight
  const eyeH = vId === 3 ? S(7) : S(6);
  const irisCol = vId === 1 ? [48, 84, 110] : vId === 3 ? [56, 78, 52] : [42, 46, 54];
  for (const ex of [S(16), S(38)]) {
    box(ex, S(23), S(10), eyeH, 246, 244, 240, 0.96);
    box(ex + S(3), S(24), S(4), eyeH - S(1), irisCol[0], irisCol[1], irisCol[2], 0.98);
    box(ex + S(4), S(24), S(2), S(2), 238, 242, 250, 0.88);
    box(ex, S(22), S(10), S(2), 74, 58, 50, 0.82); // upper lid
  }
  // glasses on variant 2 (classic dark PSX frames)
  if (vId === 2) {
    for (const gx of [S(13), S(35)]) {
      box(gx, S(21), S(16), S(2), 46, 48, 54, 0.92);
      box(gx, S(29), S(16), S(2), 46, 48, 54, 0.92);
      box(gx, S(21), S(2), S(10), 46, 48, 54, 0.92);
      box(gx + S(14), S(21), S(2), S(10), 46, 48, 54, 0.92);
    }
    box(S(29), S(24), S(6), S(2), 46, 48, 54, 0.92); // bridge
  }
  // nose bridge & underside shadow
  box(S(30), S(27), S(4), S(11), 218, 198, 186, 0.55);
  box(S(28), S(37), S(8), S(2), 164, 134, 118, 0.72);
  // subtle stubble / mustache on variant 2
  if (vId === 2) {
    box(S(21), S(41), S(22), S(3), 94, 78, 68, 0.78);
    box(S(18), S(48), S(28), S(9), 148, 128, 118, 0.25);
  }
  // mouth (varied expression per variant)
  if (vId === 1) {
    // friendly smile
    box(S(22), S(45), S(20), S(3), 182, 116, 110, 0.85);
    box(S(20), S(44), S(3), S(2), 168, 108, 102, 0.7);
    box(S(41), S(44), S(3), S(2), 168, 108, 102, 0.7);
    box(S(25), S(48), S(14), S(2), 232, 224, 218, 0.65);
  } else if (vId === 3) {
    // fuller lips
    box(S(24), S(44), S(16), S(4), 192, 114, 118, 0.88);
    box(S(26), S(48), S(12), S(2), 218, 152, 148, 0.65);
  } else {
    box(S(23), S(45), S(18), S(3), 178, 118, 112, 0.82);
    box(S(25), S(48), S(14), S(2), 212, 162, 152, 0.55);
  }

  // 2. TR: Shirt / jacket / sweater / hoodie fabric (4 distinct silhouettes!)
  for (let y = 0; y < half; y++) for (let x = half; x < size; x++) {
    const weave = ((x + y) & 1) ? 4 : -4;
    const fold = Math.sin(((x - half) / half) * Math.PI * (vId === 2 ? 5 : 3)) * 8;
    const v = 228 + weave + fold + (hashi(x, y, 2 + vId * 13) - 0.5) * 14;
    put(x, y, v, v, v);
  }
  if (vId === 0) {
    // Variant 0: Classic button-up work shirt (collar, placket, buttons, twin pockets)
    box(half + S(20), S(2), S(24), S(9), 165, 165, 170, 0.75);
    box(half + S(25), S(2), S(14), S(7), 120, 116, 114, 0.85);
    box(half + S(31), S(10), S(2), S(48), 168, 168, 172, 0.65);
    for (let by = S(16); by < S(54); by += S(10)) box(half + S(31), by, S(2), S(2), 92, 92, 96, 0.85);
    box(half + S(10), S(22), S(14), S(12), 192, 192, 196, 0.55);
    box(half + S(10), S(22), S(14), S(2), 148, 148, 152, 0.75);
    box(half + S(40), S(22), S(14), S(12), 192, 192, 196, 0.55);
    box(half + S(40), S(22), S(14), S(2), 148, 148, 152, 0.75);
    box(half, S(58), half, S(6), 142, 142, 148, 0.7);
  } else if (vId === 1) {
    // Variant 1: Open zip-up jacket over lighter inner tee + lapels
    box(half + S(22), S(4), S(20), S(54), 244, 242, 236, 0.78); // inner tee
    box(half + S(19), S(4), S(3), S(54), 124, 126, 132, 0.88); // left lapel/zip
    box(half + S(42), S(4), S(3), S(54), 124, 126, 132, 0.88); // right lapel/zip
    box(half + S(16), S(2), S(32), S(6), 144, 144, 150, 0.82); // jacket collar
    box(half + S(6), S(38), S(12), S(14), 156, 156, 164, 0.6); // side pockets
    box(half + S(46), S(38), S(12), S(14), 156, 156, 164, 0.6);
    box(half, S(56), half, S(8), 118, 118, 124, 0.78); // jacket waist cuff
  } else if (vId === 2) {
    // Variant 2: Crew-neck retro striped tee / sweater
    box(half + S(20), S(2), S(24), S(6), 150, 150, 156, 0.85); // crew rib collar
    box(half, S(18), half, S(8), 162, 162, 168, 0.65); // upper chest band
    box(half, S(30), half, S(4), 246, 246, 248, 0.55); // accent stripe
    box(half, S(38), half, S(7), 152, 152, 158, 0.6); // lower band
    box(half, S(56), half, S(8), 136, 136, 142, 0.75); // ribbed hem
  } else {
    // Variant 3: Casual hoodie / pullover with drawstrings & kangaroo pocket
    box(half + S(18), S(2), S(28), S(10), 154, 154, 162, 0.82); // hood collar fold
    box(half + S(27), S(12), S(2), S(14), 238, 236, 232, 0.9); // left drawstring
    box(half + S(35), S(12), S(2), S(14), 238, 236, 232, 0.9); // right drawstring
    box(half + S(16), S(36), S(32), S(16), 178, 178, 184, 0.62); // kangaroo pocket
    box(half + S(16), S(36), S(32), S(2), 136, 136, 144, 0.8);
    box(half, S(56), half, S(8), 132, 132, 138, 0.78); // elastic waist
  }

  // 3. BL: Pants (py: 64..107) & Shoes (py: 108..127, neutral bright so shoe tint multiplies cleanly!)
  for (let y = half; y < size; y++) for (let x = 0; x < half; x++) {
    const twill = (((x * 2 + y) % 4) === 0 ? -8 : 4);
    const v = 218 + twill + (hashi(x, y, 3 + vId * 11) - 0.5) * 16;
    put(x, y, v, v, v);
  }
  // belt at top of trousers + seam + knee crease
  box(0, half, half, S(6), 72, 66, 62, 0.9);
  box(S(28), half + S(1), S(8), S(4), 196, 184, 140, 0.9); // belt buckle
  box(S(31), half + S(6), S(2), S(38), 150, 150, 156, 0.55); // vertical seam
  box(S(6), half + S(26), S(52), S(3), 165, 165, 170, 0.45); // knee fold
  // shoes region (neutral bright upper + lace detail + bright sole so per-instance shoe tint works!)
  box(0, S(108), half, S(14), 224, 222, 218, 1);
  box(S(20), S(110), S(24), S(6), 178, 176, 172, 0.8); // shoe vamp/laces
  box(0, S(122), half, S(6), 240, 238, 232, 1); // rubber sole

  // 4. BR: Hair strands (py: 64..95) & Contact shadow blob (py: 96..127)
  for (let y = half; y < half + (half >> 1); y++) for (let x = half; x < size; x++) {
    const strand = Math.sin((x - half) * (vId === 1 ? 0.55 : 0.95) + hashi(x, 0, 4 + vId) * 2) * 26;
    const v = 212 + strand + (hashi(x, y, 5 + vId) - 0.5) * 18;
    put(x, y, v, v, v);
  }
  const scx = half + (half >> 1), scy = half + (half * 3 >> 2), sr = half * 0.24;
  for (let y = half + (half >> 1); y < size; y++) for (let x = half; x < size; x++) {
    const d = Math.hypot(x - scx, y - scy) / sr;
    const v = d < 0.7 ? 24 : d < 1.0 ? 24 + (d - 0.7) * 220 : 110;
    put(x, y, v, v, v);
  }
  return { w: size, h: size, data };
}

const cachedAtlases = [];
export function getCharacterTexture(variant = 0) {
  const vId = ((variant | 0) % VARIANT_COUNT + VARIANT_COUNT) % VARIANT_COUNT;
  if (cachedAtlases[vId] || typeof document === 'undefined') return cachedAtlases[vId] || null;
  const img = paintCharacterTexture(256, vId);
  const c = document.createElement('canvas');
  c.width = img.w; c.height = img.h;
  c.getContext('2d').putImageData(new ImageData(img.data, img.w, img.h), 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.magFilter = THREE.NearestFilter;
  t.minFilter = THREE.NearestFilter;
  t.generateMipmaps = false;
  t.wrapS = THREE.ClampToEdgeWrapping;
  t.wrapT = THREE.ClampToEdgeWrapping;
  cachedAtlases[vId] = t;
  return t;
}

// ---- UV-mapped tapered limb/body primitives -------------------------------------------------

function faceUV(B, p0, p1, p2, p3, f, col, u0, v0, u1, v1) {
  const a = B.v(p0[0], p0[1], p0[2], u0, v0, col);
  const b = B.v(p1[0], p1[1], p1[2], u1, v0, col);
  const c = B.v(p2[0], p2[1], p2[2], u1, v1, col);
  const d = B.v(p3[0], p3[1], p3[2], u0, v1, col);
  B.quad(a, b, c, d, f[0], f[1], f[2]);
}

/** Tapered box mapped to an atlas sub-rect [u0,v0..u1,v1], optional front-face override. */
function taper(B, x, y0, y1, bx, bz, tx, tz, col, uv, oz = 0, frontUV = null) {
  const lo = [[-bx, -bz], [bx, -bz], [bx, bz], [-bx, bz]].map(([u, v]) => [x + u, y0, v + oz]);
  const hi = [[-tx, -tz], [tx, -tz], [tx, tz], [-tx, tz]].map(([u, v]) => [x + u, y1, v + oz]);
  for (let k = 0; k < 4; k++) {
    const n = (k + 1) % 4;
    const mx = (lo[k][0] + lo[n][0]) / 2 - x, mz = (lo[k][2] + lo[n][2]) / 2 - oz;
    // k === 0 is the -Z front face
    const r = (k === 0 && frontUV) ? frontUV : uv;
    faceUV(B, lo[k], lo[n], hi[n], hi[k], [mx, 0, mz], col, r[0], r[1], r[2], r[3]);
  }
  const [u0, v0, u1, v1] = uv;
  faceUV(B, hi[0], hi[1], hi[2], hi[3], [0, 1, 0], col.map((c) => c * 1.06), u0, v0, u1, v1);
  faceUV(B, lo[0], lo[1], lo[2], lo[3], [0, -1, 0], col.map((c) => c * 0.72), u0, v0, u1, v1);
}

const UV_FACE = [0.02, 0.52, 0.48, 0.98];
const UV_SKIN = [0.02, 0.52, 0.12, 0.62];
const UV_SHIRT = [0.52, 0.52, 0.98, 0.98];
const UV_SLEEVE = [0.54, 0.62, 0.72, 0.88];
const UV_PANTS = [0.02, 0.16, 0.48, 0.48];
const UV_SHOE = [0.02, 0.02, 0.48, 0.14];
const UV_HAIR = [0.52, 0.26, 0.98, 0.48];

const PART_DEFS = {
  // pivots: torso at hips, head at neck, upper arms at shoulders, forearms at elbows, thighs at hips, shins at knees, shoes at ankles
  torso: (B) => {
    taper(B, 0, -0.02, 0.18, 0.168, 0.108, 0.188, 0.118, WHITE, UV_SHIRT); // pelvis/waist overlap
    taper(B, 0, 0.18, 0.55, 0.188, 0.118, 0.228, 0.130, WHITE, UV_SHIRT); // chest/shoulders
    // rounded shoulder socket caps so upper arms never show hollow gaps
    for (const s of [-1, 1]) {
      taper(B, s * 0.225, 0.45, 0.535, 0.052, 0.068, 0.044, 0.058, WHITE, UV_SLEEVE);
    }
  },
  head: (B) => {
    taper(B, 0, -0.015, 0.068, 0.052, 0.052, 0.050, 0.050, WHITE, UV_SKIN); // neck with collar overlap
    taper(B, 0, 0.065, 0.295, 0.092, 0.105, 0.106, 0.118, WHITE, UV_SKIN, 0, UV_FACE); // sculpted head with textured face
    for (const s of [-1, 1]) taper(B, s * 0.105, 0.15, 0.22, 0.015, 0.024, 0.015, 0.024, WHITE, UV_SKIN, 0.01); // ears
  },
  hair: (B) => {
    taper(B, 0, 0.24, 0.34, 0.114, 0.128, 0.094, 0.104, WHITE, UV_HAIR); // crown
    taper(B, 0, 0.11, 0.25, 0.114, 0.060, 0.114, 0.060, WHITE, UV_HAIR, 0.072); // back hair
    taper(B, 0, 0.245, 0.295, 0.106, 0.024, 0.102, 0.018, WHITE, UV_HAIR, -0.112); // brow fringe
  },
  hat: (B) => {
    // PSX cap / beanie crown + forward visor
    taper(B, 0, 0.255, 0.365, 0.118, 0.130, 0.095, 0.105, WHITE, UV_SLEEVE);
    taper(B, 0, 0.252, 0.275, 0.108, 0.068, 0.098, 0.056, WHITE, UV_SLEEVE, -0.145); // cap visor
  },
  armUpper: (B) => {
    taper(B, 0, -UPPER_ARM_LEN, 0.032, 0.052, 0.055, 0.068, 0.068, WHITE, UV_SLEEVE);
    // rounded shoulder & elbow joint caps (eliminates rotation gaps)
    taper(B, 0, 0.032, 0.056, 0.064, 0.064, 0.042, 0.042, WHITE, UV_SLEEVE);
    taper(B, 0, -UPPER_ARM_LEN - 0.024, -UPPER_ARM_LEN, 0.042, 0.044, 0.052, 0.054, WHITE, UV_SLEEVE);
  },
  armLower: (B) => {
    taper(B, 0, 0.008, 0.034, 0.050, 0.052, 0.036, 0.038, WHITE, UV_SKIN); // elbow overlap cap
    taper(B, 0, -0.24, 0.012, 0.038, 0.042, 0.050, 0.052, WHITE, UV_SKIN); // forearm
    taper(B, 0, -0.33, -0.24, 0.034, 0.048, 0.040, 0.046, WHITE, UV_SKIN); // hand
  },
  thigh: (B) => {
    taper(B, 0, -THIGH_LEN, 0.032, 0.068, 0.072, 0.094, 0.094, WHITE, UV_PANTS);
    taper(B, 0, -THIGH_LEN - 0.026, -THIGH_LEN, 0.054, 0.058, 0.068, 0.072, WHITE, UV_PANTS); // knee cap overlap
  },
  shin: (B) => {
    taper(B, 0, 0.008, 0.036, 0.068, 0.072, 0.052, 0.056, WHITE, UV_PANTS); // knee overlap cap
    taper(B, 0, -SHIN_LEN, 0.012, 0.052, 0.056, 0.068, 0.072, WHITE, UV_PANTS); // calf
  },
  shoe: (B) => {
    taper(B, 0, -0.085, 0.015, 0.060, 0.125, 0.056, 0.078, WHITE, UV_SHOE, -0.042); // independent shoe
  },
  shadow: (B) => {
    const rx = 0.42, rz = 0.36, y = 0.04;
    const c = B.v(0, y, 0, 0.75, 0.13, [0.06, 0.07, 0.09]);
    const ring = [];
    for (let k = 0; k <= 10; k++) {
      const a = (k / 10) * Math.PI * 2;
      ring.push(B.v(Math.cos(a) * rx, y, Math.sin(a) * rz, 0.75 + Math.cos(a) * 0.18, 0.13 + Math.sin(a) * 0.08, [0.14, 0.16, 0.2]));
    }
    for (let k = 0; k < 10; k++) B.tri(c, ring[k], ring[k + 1], 0, 1, 0);
  },
};

/** Parts in draw order: tint picks the per-person colour, swing the joint that animates it. */
export const PARTS = [
  { name: 'torso', geo: 'torso', tint: 'shirt', joint: [0, 0.94, 0], swing: 'torso' },
  { name: 'head', geo: 'head', tint: 'skin', joint: [0, 1.49, 0], swing: 'head' },
  { name: 'hair', geo: 'hair', tint: 'hair', joint: [0, 1.49, 0], swing: 'head' },
  { name: 'hat', geo: 'hat', tint: 'hat', joint: [0, 1.49, 0], swing: 'head' },
  { name: 'armUpperL', geo: 'armUpper', tint: 'shirt', joint: [-0.25, 1.44, 0], swing: 'armUpperL' },
  { name: 'armLowerL', geo: 'armLower', tint: 'skin', joint: [-0.25, 1.44, 0], swing: 'armLowerL' },
  { name: 'armUpperR', geo: 'armUpper', tint: 'shirt', joint: [0.25, 1.44, 0], swing: 'armUpperR' },
  { name: 'armLowerR', geo: 'armLower', tint: 'skin', joint: [0.25, 1.44, 0], swing: 'armLowerR' },
  { name: 'thighL', geo: 'thigh', tint: 'pants', joint: [-0.1, 0.94, 0], swing: 'thighL' },
  { name: 'shinL', geo: 'shin', tint: 'pants', joint: [-0.1, 0.94, 0], swing: 'shinL' },
  { name: 'footL', geo: 'shoe', tint: 'shoe', joint: [-0.1, 0.94, 0], swing: 'footL' },
  { name: 'thighR', geo: 'thigh', tint: 'pants', joint: [0.1, 0.94, 0], swing: 'thighR' },
  { name: 'shinR', geo: 'shin', tint: 'pants', joint: [0.1, 0.94, 0], swing: 'shinR' },
  { name: 'footR', geo: 'shoe', tint: 'shoe', joint: [0.1, 0.94, 0], swing: 'footR' },
  { name: 'shadow', geo: 'shadow', tint: 'shadow', joint: [0, 0, 0], swing: 'shadow' },
];

export const SHADOW_PART_INDEX = PARTS.length - 1;

const geoCache = new Map();
/** Shared geometry of one part (never disposed by its users). */
export function partGeometry(key) {
  if (!geoCache.has(key)) {
    const B = new Bucket();
    PART_DEFS[key](B);
    const g = B.geometry();
    g.userData.shared = true;
    geoCache.set(key, g);
  }
  return geoCache.get(key);
}

export const SKIN = [0xf2ccb0, 0xe4b692, 0xd49c74, 0xb47a52, 0x8a5634, 0x5c3820, 0xebbfa0, 0xc68e66];
export const HAIR = [0x1c1512, 0x3a2618, 0x6a4424, 0xb88e52, 0x94928e, 0x26282e, 0x7a3418, 0xd2c49e];
export const SHIRT = [0xb83a30, 0x2e5a9a, 0xd8d4c8, 0x3a6a3e, 0xd8a838, 0x5a3a6e, 0x2a2c30, 0x7a8a96, 0xc86a3a, 0x9ab0c4, 0x4a6a6a, 0xe0b0b8, 0x6c7c4a, 0x8e3a52, 0x3e4c5e];
export const PANTS = [0x2a3448, 0x3a3a3c, 0x5a4a38, 0x1e1e22, 0x6a6a70, 0x2e4a6a, 0x8a7a5a, 0x463a30, 0x364438];
export const SHOE = [0x1e1c1a, 0x3e281a, 0x6a482c, 0xd8d6ce, 0x646870, 0x242c38, 0x52261e, 0x8c8478];
export const HAT = [0x24344c, 0x9a2c24, 0x2c2e32, 0x4a5e3c, 0xc89a32, 0x5c4636, 0x848a94];

/** A look picked deterministically from a number, with varied body build, hair, hat, shoes and texture variant. */
export function lookFor(n) {
  const h = (k) => { const v = Math.sin((n + 1) * 12.9898 + k * 78.233) * 43758.5453; return v - Math.floor(v); };
  const hairR = h(7);
  // 0 = short, 1 = long, 2 = buzz/cropped, 3 = bald
  const hairStyle = hairR < 0.42 ? 0 : hairR < 0.72 ? 1 : hairR < 0.88 ? 2 : 3;
  // ~24% wear a cap or beanie
  const hatStyle = h(8) < 0.16 ? 1 : h(8) < 0.24 ? 2 : 0;
  return {
    skin: SKIN[Math.floor(h(1) * SKIN.length)],
    hair: HAIR[Math.floor(h(2) * HAIR.length)],
    shirt: SHIRT[Math.floor(h(3) * SHIRT.length)],
    pants: PANTS[Math.floor(h(4) * PANTS.length)],
    shoe: SHOE[Math.floor(h(6) * SHOE.length)],
    hat: HAT[Math.floor(h(9) * HAT.length)],
    shadow: 0x222428,
    scale: 0.89 + h(5) * 0.20,
    widthScale: 0.88 + h(10) * 0.24,
    hairStyle,
    hatStyle,
    variant: Math.floor(h(11) * VARIANT_COUNT),
  };
}

const _e = new THREE.Euler(0, 0, 0, 'YXZ'), _q = new THREE.Quaternion(), _p = new THREE.Vector3(), _s = new THREE.Vector3(1, 1, 1);

/**
 * Local matrix of every part for an articulated pose with connected elbows, knees, ankles,
 * optional headYaw, sit, rain shield, injury limp, multi-joint ragdoll, and body/hair/hat look variation.
 * @param {number} phase walk cycle in radians @param {number} amp 0 standing … 1 running
 * @param {THREE.Matrix4[]} out one matrix per entry of PARTS
 * @param {{sit?: number, headYaw?: number, rain?: number, limp?: number, ragdoll?: number, ragdollSeed?: number, look?: any}} [mod]
 */
export function poseParts(phase, amp, out, mod) {
  const sit = (mod && mod.sit) || 0;
  const headYaw = (mod && mod.headYaw) || 0;
  const rain = (mod && mod.rain) || 0;
  const limp = (mod && mod.limp) || 0;
  const ragdoll = (mod && mod.ragdoll) || 0;
  const ragSeed = (mod && mod.ragdollSeed) || 0;
  const look = mod && mod.look;
  const wScale = look && look.widthScale ? look.widthScale : 1;
  const hairStyle = look && look.hairStyle != null ? look.hairStyle : 0;
  const hatStyle = look && look.hatStyle != null ? look.hatStyle : 0;

  const set = (idx, x, y, z, rx, ry, rz, sx = 1, sy = 1, sz = 1) => {
    _e.set(rx, ry, rz, 'YXZ');
    _q.setFromEuler(_e);
    out[idx].compose(_p.set(x, y, z), _q, _s.set(sx, sy, sz));
  };

  // Hair & hat scale per style (zero-scale hides unused part cleanly on InstancedMesh)
  const hairSx = hairStyle === 3 ? 0 : 1;
  const hairSy = hairStyle === 3 ? 0 : hairStyle === 1 ? 1.42 : hairStyle === 2 ? 0.58 : 1.0;
  const hairSz = hairStyle === 3 ? 0 : hairStyle === 1 ? 1.18 : 1.0;
  const hairYOff = hairStyle === 1 ? -0.10 : hairStyle === 2 ? 0.11 : 0;
  const hatSx = hatStyle === 0 ? 0 : 1.02;
  const hatSy = hatStyle === 0 ? 0 : hatStyle === 2 ? 0.85 : 1.0;
  const hatSz = hatStyle === 0 ? 0 : hatStyle === 2 ? 0.82 : 1.0;

  const shX = 0.245 * wScale;

  if (ragdoll > 0.01) {
    // Multi-joint articulated ragdoll pose on the ground (legs splayed/bent, arms flung out, torso twisted)
    const r = Math.min(1, ragdoll);
    const s1 = Math.sin(ragSeed * 3.17 + 1.1);
    const s2 = Math.cos(ragSeed * 5.23 + 0.4);
    const s3 = Math.sin(ragSeed * 7.89 + 2.3);
    const torsoRoll = s1 * 0.22 * r;
    const torsoYaw = s2 * 0.18 * r;
    const hipY = 0.94;
    const shY = 1.44;
    const headY = 1.49;

    const shL = (0.35 + s1 * 0.65) * r;
    const shR = (-0.25 + s2 * 0.75) * r;
    const shRzL = (0.65 + Math.abs(s2) * 0.75) * r;
    const shRzR = -(0.55 + Math.abs(s3) * 0.85) * r;
    const elbL = (0.45 + Math.abs(s1) * 0.75) * r;
    const elbR = (0.35 + Math.abs(s3) * 0.85) * r;

    const hipL = (0.22 + s2 * 0.28) * r;
    const hipR = (-0.12 + s3 * 0.35) * r;
    const hipRzL = (0.22 + Math.abs(s1) * 0.22) * r;
    const hipRzR = -(0.18 + Math.abs(s2) * 0.26) * r;
    const kneeL = (0.35 + Math.abs(s3) * 0.75) * r;
    const kneeR = (0.25 + Math.abs(s1) * 0.85) * r;

    set(0, 0, hipY, 0, 0, torsoYaw, torsoRoll, wScale, 1, 1);
    set(1, 0, headY, 0, 0.18 * r, s3 * 0.55 * r, s1 * 0.25 * r);
    set(2, 0, headY + hairYOff, 0, 0.18 * r, s3 * 0.55 * r, s1 * 0.25 * r, hairSx, hairSy, hairSz);
    set(3, 0, headY, 0, 0.18 * r, s3 * 0.55 * r, s1 * 0.25 * r, hatSx, hatSy, hatSz);

    // Exact elbow positions accounting for both rx and rz
    const eLx = -shX + UPPER_ARM_LEN * Math.sin(shRzL);
    const eLy = shY - UPPER_ARM_LEN * Math.cos(shRzL) * Math.cos(shL);
    const eLz = -UPPER_ARM_LEN * Math.cos(shRzL) * Math.sin(shL);
    set(4, -shX, shY, 0, shL, 0, shRzL);
    set(5, eLx, eLy, eLz, shL + elbL, 0, shRzL * 0.85);

    const eRx = shX + UPPER_ARM_LEN * Math.sin(shRzR);
    const eRy = shY - UPPER_ARM_LEN * Math.cos(shRzR) * Math.cos(shR);
    const eRz = -UPPER_ARM_LEN * Math.cos(shRzR) * Math.sin(shR);
    set(6, shX, shY, 0, shR, 0, shRzR);
    set(7, eRx, eRy, eRz, shR + elbR, 0, shRzR * 0.85);

    // Exact knee & ankle positions accounting for hip rz
    const kLx = -0.1 + THIGH_LEN * Math.sin(hipRzL);
    const kLy = hipY - THIGH_LEN * Math.cos(hipRzL) * Math.cos(hipL);
    const kLz = -THIGH_LEN * Math.cos(hipRzL) * Math.sin(hipL);
    const sL = hipL - kneeL;
    set(8, -0.1, hipY, 0, hipL, 0, hipRzL);
    set(9, kLx, kLy, kLz, sL, 0, hipRzL * 0.7);
    set(10, kLx + SHIN_LEN * Math.sin(hipRzL * 0.7), kLy - SHIN_LEN * Math.cos(hipRzL * 0.7) * Math.cos(sL), kLz - SHIN_LEN * Math.cos(hipRzL * 0.7) * Math.sin(sL), sL - 0.25 * r, 0, hipRzL * 0.5);

    const kRx = 0.1 + THIGH_LEN * Math.sin(hipRzR);
    const kRy = hipY - THIGH_LEN * Math.cos(hipRzR) * Math.cos(hipR);
    const kRz = -THIGH_LEN * Math.cos(hipRzR) * Math.sin(hipR);
    const sR = hipR - kneeR;
    set(11, 0.1, hipY, 0, hipR, 0, hipRzR);
    set(12, kRx, kRy, kRz, sR, 0, hipRzR * 0.7);
    set(13, kRx + SHIN_LEN * Math.sin(hipRzR * 0.7), kRy - SHIN_LEN * Math.cos(hipRzR * 0.7) * Math.cos(sR), kRz - SHIN_LEN * Math.cos(hipRzR * 0.7) * Math.sin(sR), sR - 0.25 * r, 0, hipRzR * 0.5);

    set(14, 0, 0, 0, 0, 0, 0);
    return out;
  }

  const sw = Math.sin(phase);
  const limpDip = limp > 0 ? Math.max(0, Math.sin(phase)) * 0.08 * limp : 0;
  const bob = Math.abs(Math.cos(phase)) * 0.042 * amp - sit * 0.44 - limpDip;
  const lean = 0.09 * amp * amp + limp * 0.12 + rain * 0.08 * amp;
  const torsoRoll = limp > 0 ? (0.09 + Math.sin(phase) * 0.06) * limp : 0;

  // hips & knees (+X swings forward toward -Z; knee bends back with negative angle)
  const hipL = sw * 0.58 * amp * (1 - limp * 0.45) + sit * 1.46;
  const hipR = -sw * 0.58 * amp + sit * 1.46;
  const kneeL = Math.max(0, -Math.cos(phase)) * (0.55 * amp + 0.35 * amp * amp) * (1 - sit) * (1 - limp * 0.5) + limp * 0.22 * (1 - sit) + sit * 1.42;
  const kneeR = Math.max(0, Math.cos(phase)) * (0.55 * amp + 0.35 * amp * amp) * (1 - sit) + sit * 1.42;

  // shoulders & elbows (elbow bends forward with positive angle)
  const rainShield = rain > 0 && sit < 0.3 ? rain : 0;
  const shL = (-sw * 0.48 * amp + sit * 0.32) * (1 - limp * 0.6) + limp * 0.35;
  const shR = rainShield > 0
    ? (1.55 * rainShield + (sw * 0.48 * amp) * (1 - rainShield))
    : (sw * 0.48 * amp + sit * 0.32);
  const elbL = (0.18 + 0.36 * amp + 0.42 * amp * amp) * (1 - sit) + sit * 0.65 + limp * 0.75;
  const elbR = rainShield > 0
    ? (1.35 * rainShield + (0.18 + 0.36 * amp) * (1 - rainShield))
    : ((0.18 + 0.36 * amp + 0.42 * amp * amp) * (1 - sit) + sit * 0.65);

  const rzL = 0.06;
  const rzR = rainShield > 0 ? -0.22 * rainShield - 0.06 * (1 - rainShield) : -0.06;

  const hipY = 0.94 + bob;
  const shY = 1.44 + bob;
  const shZ = -Math.sin(-lean) * (shY - hipY);
  const headY = 1.49 + bob;
  const headZ = -Math.sin(-lean) * (headY - hipY);

  set(0, 0, hipY, 0, -lean, 0, torsoRoll, wScale, 1, 1); // torso
  set(1, 0, headY, headZ, lean * 0.5 - rainShield * 0.14, headYaw, 0); // head
  set(2, 0, headY + hairYOff, headZ, lean * 0.5 - rainShield * 0.14, headYaw, 0, hairSx, hairSy, hairSz); // hair
  set(3, 0, headY, headZ, lean * 0.5 - rainShield * 0.14, headYaw, 0, hatSx, hatSy, hatSz); // hat

  // Arms: compensate exact rz displacement so elbow is always seamlessly connected
  const elbLx = -shX + UPPER_ARM_LEN * Math.sin(rzL);
  const elbLy = shY - UPPER_ARM_LEN * Math.cos(rzL) * Math.cos(shL);
  const elbLz = shZ - UPPER_ARM_LEN * Math.cos(rzL) * Math.sin(shL);
  set(4, -shX, shY, shZ, shL, 0, rzL); // armUpperL
  set(5, elbLx, elbLy, elbLz, shL + elbL, 0, 0.04); // armLowerL

  const elbRx = shX + UPPER_ARM_LEN * Math.sin(rzR);
  const elbRy = shY - UPPER_ARM_LEN * Math.cos(rzR) * Math.cos(shR);
  const elbRz = shZ - UPPER_ARM_LEN * Math.cos(rzR) * Math.sin(shR);
  set(6, shX, shY, shZ, shR, 0, rzR); // armUpperR
  set(7, elbRx, elbRy, elbRz, shR + elbR, 0, rainShield > 0 ? 0.35 * rainShield : -0.04); // armLowerR

  // Legs & independent shoes (ankles at bottom of shins)
  const kLy = hipY - THIGH_LEN * Math.cos(hipL);
  const kLz = -THIGH_LEN * Math.sin(hipL);
  const sL = hipL - kneeL;
  set(8, -0.1, hipY, 0, hipL, 0, 0); // thighL
  set(9, -0.1, kLy, kLz, sL, 0, 0); // shinL
  set(10, -0.1, kLy - SHIN_LEN * Math.cos(sL), kLz - SHIN_LEN * Math.sin(sL), sL, 0, 0); // footL

  const kRy = hipY - THIGH_LEN * Math.cos(hipR);
  const kRz = -THIGH_LEN * Math.sin(hipR);
  const sR = hipR - kneeR;
  set(11, 0.1, hipY, 0, hipR, 0, 0); // thighR
  set(12, 0.1, kRy, kRz, sR, 0, 0); // shinR
  set(13, 0.1, kRy - SHIN_LEN * Math.cos(sR), kRz - SHIN_LEN * Math.sin(sR), sR, 0, 0); // footR

  set(14, 0, 0, 0, 0, 0, 0); // shadow stays grounded at y=0.04 in local mesh
  return out;
}

/** The player's body: one mesh per part in a group that the caller places and turns. */
export function createCharacterMesh(makeMat, look) {
  const root = new THREE.Group();
  root.name = 'walker';
  const atlas = getCharacterTexture(look && look.variant != null ? look.variant : 0);
  const mats = {};
  const meshes = PARTS.map((P) => {
    if (!mats[P.tint]) {
      const opts = { vertexColors: true, color: look[P.tint] != null ? look[P.tint] : 0xffffff };
      if (atlas) opts.map = atlas;
      if (P.tint === 'shadow') { delete opts.map; opts.transparent = true; opts.opacity = 0.56; opts.depthWrite = false; opts.polygonOffset = true; opts.polygonOffsetFactor = -4; opts.polygonOffsetUnits = -4; }
      mats[P.tint] = makeMat(opts);
    }
    const m = new THREE.Mesh(partGeometry(P.geo), mats[P.tint]);
    m.matrixAutoUpdate = false;
    m.name = P.name;
    root.add(m);
    return m;
  });
  const local = PARTS.map(() => new THREE.Matrix4());
  const poseMod = { sit: 0, headYaw: 0, look };
  return {
    root,
    pose(phase, amp, mod) {
      poseMod.sit = (mod && mod.sit) || 0;
      poseMod.headYaw = (mod && mod.headYaw) || 0;
      poseMod.ragdoll = (mod && mod.ragdoll) || 0;
      poseMod.ragdollSeed = (mod && mod.ragdollSeed) || 0;
      poseMod.limp = (mod && mod.limp) || 0;
      poseMod.rain = (mod && mod.rain) || 0;
      poseParts(phase, amp, local, poseMod);
      for (let i = 0; i < meshes.length; i++) { meshes[i].matrix.copy(local[i]); meshes[i].matrixWorldNeedsUpdate = true; }
    },
    dispose() { for (const k in mats) mats[k].dispose(); },
  };
}
