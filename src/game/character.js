import * as THREE from 'three';
import { Bucket } from '../world/open/bucket.js';

// Articulated low-poly PSX person (~1.75 m tall) with elbows, knees, contact shadow and a
// procedural 128x128 NearestFilter texture atlas. Shared by the player (separate meshes) and
// open-world crowds (one InstancedMesh per part). People face -Z, like the cars.

const WHITE = [1, 1, 1];
const THIGH_LEN = 0.44;
const UPPER_ARM_LEN = 0.29;

// ---- procedural 128x128 PSX character texture atlas -----------------------------------------
// Quadrants (flipY = true -> v=1 is py=0 top, v=0 is py=127 bottom):
//   TL (0..63, 0..63)   u:0..0.5, v:0.5..1.0 -> face & skin
//   TR (64..127, 0..63) u:0.5..1.0, v:0.5..1.0 -> shirt / jacket fabric
//   BL (0..63, 64..127) u:0..0.5, v:0..0.5   -> pants (top) & shoes (bottom)
//   BR (64..127, 64..127) u:0.5..1.0, v:0..0.5 -> hair strands (top) & contact shadow (bottom)

const hashi = (x, y, s) => {
  let h = (x * 374761393 + y * 668265263 + s * 2246822519) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};
const clamp = (v) => (v < 0 ? 0 : v > 255 ? 255 : v);

export function paintCharacterTexture(size = 128) {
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
    const shade = 242 - Math.min(34, (nx * nx * 24 + Math.max(0, ny) * 18)) + (hashi(x, y, 1) - 0.5) * 10;
    put(x, y, shade, shade * 0.97, shade * 0.94);
  }
  // subtle brow ridge & cheek warmth
  box(S(14), S(18), S(12), S(3), 92, 74, 62, 0.85);
  box(S(38), S(18), S(12), S(3), 92, 74, 62, 0.85);
  // eyes: sclera + dark iris + crisp 1px specular catchlight
  for (const ex of [S(16), S(38)]) {
    box(ex, S(23), S(10), S(6), 246, 244, 240, 0.95);
    box(ex + S(3), S(24), S(4), S(5), 42, 46, 54, 0.98);
    box(ex + S(4), S(24), S(2), S(2), 235, 240, 248, 0.85);
    box(ex, S(22), S(10), S(2), 78, 62, 54, 0.8); // upper lid
  }
  // nose bridge & underside shadow
  box(S(30), S(27), S(4), S(11), 218, 198, 186, 0.55);
  box(S(28), S(37), S(8), S(2), 164, 134, 118, 0.7);
  // mouth with subtle upper/lower lip shading
  box(S(23), S(45), S(18), S(3), 178, 118, 112, 0.82);
  box(S(25), S(48), S(14), S(2), 212, 162, 152, 0.55);

  // 2. TR: Shirt / jacket fabric (neutral light weave + collar, placket, pockets, hem)
  for (let y = 0; y < half; y++) for (let x = half; x < size; x++) {
    const weave = ((x + y) & 1) ? 4 : -4;
    const fold = Math.sin(((x - half) / half) * Math.PI * 3) * 8;
    const v = 228 + weave + fold + (hashi(x, y, 2) - 0.5) * 14;
    put(x, y, v, v, v);
  }
  // collar & V-neck shadow at top
  box(half + S(20), S(2), S(24), S(9), 165, 165, 170, 0.75);
  box(half + S(25), S(2), S(14), S(7), 120, 116, 114, 0.85);
  // centre placket & buttons
  box(half + S(31), S(10), S(2), S(48), 168, 168, 172, 0.65);
  for (let by = S(16); by < S(54); by += S(10)) box(half + S(31), by, S(2), S(2), 92, 92, 96, 0.85);
  // chest pockets & bottom hem
  box(half + S(10), S(22), S(14), S(12), 192, 192, 196, 0.55);
  box(half + S(10), S(22), S(14), S(2), 148, 148, 152, 0.75);
  box(half + S(40), S(22), S(14), S(12), 192, 192, 196, 0.55);
  box(half + S(40), S(22), S(14), S(2), 148, 148, 152, 0.75);
  box(half, S(58), half, S(6), 142, 142, 148, 0.7);

  // 3. BL: Pants (py: 64..108) & Shoes (py: 109..127)
  for (let y = half; y < size; y++) for (let x = 0; x < half; x++) {
    const twill = (((x * 2 + y) % 4) === 0 ? -8 : 4);
    const v = 216 + twill + (hashi(x, y, 3) - 0.5) * 16;
    put(x, y, v, v, v);
  }
  // belt at top of trousers + seam + knee crease
  box(0, half, half, S(6), 72, 66, 62, 0.9);
  box(S(28), half + S(1), S(8), S(4), 196, 184, 140, 0.9); // belt buckle
  box(S(31), half + S(6), S(2), S(38), 150, 150, 156, 0.55); // vertical seam
  box(S(6), half + S(26), S(52), S(3), 165, 165, 170, 0.45); // knee fold
  // shoes region (bottom strip)
  box(0, S(108), half, S(14), 86, 82, 78, 1);
  box(0, S(122), half, S(6), 198, 194, 184, 1); // rubber sole

  // 4. BR: Hair strands (py: 64..95) & Contact shadow blob (py: 96..127)
  for (let y = half; y < half + (half >> 1); y++) for (let x = half; x < size; x++) {
    const strand = Math.sin((x - half) * 0.95 + hashi(x, 0, 4) * 2) * 26;
    const v = 210 + strand + (hashi(x, y, 5) - 0.5) * 18;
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

let cachedAtlas = null;
export function getCharacterTexture() {
  if (cachedAtlas || typeof document === 'undefined') return cachedAtlas;
  const img = paintCharacterTexture(128);
  const c = document.createElement('canvas');
  c.width = img.w; c.height = img.h;
  c.getContext('2d').putImageData(new ImageData(img.data, img.w, img.h), 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.magFilter = THREE.NearestFilter;
  t.minFilter = THREE.NearestFilter;
  t.generateMipmaps = false;
  t.wrapS = THREE.ClampToEdgeWrapping;
  t.wrapT = THREE.ClampToEdgeWrapping;
  cachedAtlas = t;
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
const UV_SHADOW = [0.54, 0.04, 0.96, 0.22];

const PART_DEFS = {
  // pivots: torso at hips, head at neck, upper arms at shoulders, forearms at elbows, thighs at hips, shins at knees
  torso: (B) => {
    taper(B, 0, 0, 0.18, 0.165, 0.105, 0.185, 0.115, WHITE, UV_SHIRT);
    taper(B, 0, 0.18, 0.55, 0.185, 0.115, 0.225, 0.128, WHITE, UV_SHIRT);
  },
  head: (B) => {
    taper(B, 0, 0, 0.065, 0.048, 0.048, 0.05, 0.05, WHITE, UV_SKIN); // neck
    taper(B, 0, 0.065, 0.295, 0.092, 0.105, 0.106, 0.118, WHITE, UV_SKIN, 0, UV_FACE); // sculpted head with textured face
    for (const s of [-1, 1]) taper(B, s * 0.105, 0.15, 0.22, 0.015, 0.024, 0.015, 0.024, WHITE, UV_SKIN, 0.01); // ears
  },
  hair: (B) => {
    taper(B, 0, 0.24, 0.34, 0.112, 0.126, 0.092, 0.102, WHITE, UV_HAIR); // crown
    taper(B, 0, 0.12, 0.25, 0.112, 0.058, 0.112, 0.058, WHITE, UV_HAIR, 0.072); // back hair
    taper(B, 0, 0.245, 0.295, 0.105, 0.022, 0.102, 0.018, WHITE, UV_HAIR, -0.112); // brow fringe
  },
  armUpper: (B) => taper(B, 0, -UPPER_ARM_LEN, 0.02, 0.052, 0.055, 0.068, 0.068, WHITE, UV_SLEEVE),
  armLower: (B) => {
    taper(B, 0, -0.25, 0.01, 0.038, 0.042, 0.048, 0.05, WHITE, UV_SKIN); // forearm
    taper(B, 0, -0.33, -0.25, 0.034, 0.046, 0.04, 0.046, WHITE, UV_SKIN); // hand
  },
  thigh: (B) => taper(B, 0, -THIGH_LEN, 0.02, 0.068, 0.072, 0.092, 0.092, WHITE, UV_PANTS),
  shin: (B) => {
    taper(B, 0, -0.42, 0.01, 0.054, 0.058, 0.068, 0.072, WHITE, UV_PANTS); // calf
    taper(B, 0, -0.50, -0.42, 0.058, 0.12, 0.056, 0.078, WHITE, UV_SHOE, -0.042); // shoe
  },
  shadow: (B) => {
    const rx = 0.42, rz = 0.36, y = 0.055;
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
  { name: 'armUpperL', geo: 'armUpper', tint: 'shirt', joint: [-0.25, 1.44, 0], swing: 'armUpperL' },
  { name: 'armLowerL', geo: 'armLower', tint: 'skin', joint: [-0.25, 1.44, 0], swing: 'armLowerL' },
  { name: 'armUpperR', geo: 'armUpper', tint: 'shirt', joint: [0.25, 1.44, 0], swing: 'armUpperR' },
  { name: 'armLowerR', geo: 'armLower', tint: 'skin', joint: [0.25, 1.44, 0], swing: 'armLowerR' },
  { name: 'thighL', geo: 'thigh', tint: 'pants', joint: [-0.1, 0.94, 0], swing: 'thighL' },
  { name: 'shinL', geo: 'shin', tint: 'pants', joint: [-0.1, 0.94, 0], swing: 'shinL' },
  { name: 'thighR', geo: 'thigh', tint: 'pants', joint: [0.1, 0.94, 0], swing: 'thighR' },
  { name: 'shinR', geo: 'shin', tint: 'pants', joint: [0.1, 0.94, 0], swing: 'shinR' },
  { name: 'shadow', geo: 'shadow', tint: 'shadow', joint: [0, 0, 0], swing: 'shadow' },
];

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

export const SKIN = [0xf0c8a0, 0xd8a47c, 0xb07850, 0x8a5634, 0x5e3a22, 0xe8b894];
export const HAIR = [0x1e1612, 0x3a2618, 0x6a4424, 0xb08850, 0x8c8a86, 0x2a2a2e, 0x5a2a14];
export const SHIRT = [0xb83a30, 0x2e5a9a, 0xd8d4c8, 0x3a6a3e, 0xd8a838, 0x5a3a6e, 0x2a2c30, 0x7a8a96, 0xc86a3a, 0x9ab0c4, 0x4a6a6a, 0xe0b0b8];
export const PANTS = [0x2a3448, 0x3a3a3c, 0x5a4a38, 0x1e1e22, 0x6a6a70, 0x2e4a6a, 0x8a7a5a];

/** A look picked deterministically from a number. */
export function lookFor(n) {
  const h = (k) => { const v = Math.sin((n + 1) * 12.9898 + k * 78.233) * 43758.5453; return v - Math.floor(v); };
  return {
    skin: SKIN[Math.floor(h(1) * SKIN.length)],
    hair: HAIR[Math.floor(h(2) * HAIR.length)],
    shirt: SHIRT[Math.floor(h(3) * SHIRT.length)],
    pants: PANTS[Math.floor(h(4) * PANTS.length)],
    shadow: 0x222428,
    scale: 0.91 + h(5) * 0.16,
  };
}

const _e = new THREE.Euler(0, 0, 0, 'YXZ'), _q = new THREE.Quaternion(), _p = new THREE.Vector3(), _s = new THREE.Vector3(1, 1, 1);

/**
 * Local matrix of every part for an articulated pose with real knees, elbows and optional headYaw.
 * @param {number} phase walk cycle in radians @param {number} amp 0 standing … 1 running
 * @param {THREE.Matrix4[]} out one matrix per entry of PARTS
 * @param {{sit?: number, headYaw?: number, talk?: number, talkT?: number, phone?: number, carry?: number, hail?: number}} [mod]
 */
export function poseParts(phase, amp, out, mod) {
  const sit = (mod && mod.sit) || 0;
  const headYaw = (mod && mod.headYaw) || 0;
  // talking: the right forearm comes up and moves with what they are saying
  const talk = (mod && mod.talk) || 0, tt = (mod && mod.talkT) || 0;
  // on the phone: the right hand up at the ear, the elbow out in front
  const phone = (mod && mod.phone) || 0;
  // carrying a box: both arms out in front, elbows bent round it, barely swinging
  const carry = (mod && mod.carry) || 0;
  // hailing a car: the right arm up high, the hand waving side to side
  const hail = (mod && mod.hail) || 0;
  const sw = Math.sin(phase);
  const bob = Math.abs(Math.cos(phase)) * 0.042 * amp - sit * 0.44;
  const lean = 0.09 * amp * amp;

  // hips & knees (+X swings forward toward -Z; knee bends back with negative angle)
  const hipL = sw * 0.58 * amp + sit * 1.46;
  const hipR = -sw * 0.58 * amp + sit * 1.46;
  const kneeL = Math.max(0, -Math.cos(phase)) * (0.55 * amp + 0.35 * amp * amp) * (1 - sit) + sit * 1.42;
  const kneeR = Math.max(0, Math.cos(phase)) * (0.55 * amp + 0.35 * amp * amp) * (1 - sit) + sit * 1.42;

  // shoulders & elbows (elbow bends forward with positive angle)
  const shL = (-sw * 0.48 * amp + sit * 0.32) * (1 - carry) + carry * (0.62 - sw * 0.05 * amp);
  const shR = ((sw * 0.48 * amp + sit * 0.32 + talk * (0.42 + 0.22 * Math.sin(tt * 3.1))) * (1 - phone) + phone * 0.45) * (1 - carry) + carry * (0.62 + sw * 0.05 * amp);
  const elbL = ((0.18 + 0.36 * amp + 0.42 * amp * amp) * (1 - sit) + sit * 0.65) * (1 - carry) + carry * 0.95;
  const elbR = (((0.18 + 0.36 * amp + 0.42 * amp * amp) * (1 - sit) + sit * 0.65 + talk * (0.75 + 0.3 * Math.sin(tt * 4.7 + 1))) * (1 - phone) + phone * 2.35) * (1 - carry) + carry * 0.95;
  const shRh = shR * (1 - hail) + hail * 2.75, elbRh = elbR * (1 - hail) + hail * 0.35;
  const waveR = hail * (0.3 + 0.24 * Math.sin(tt * 7)); // out to the side, so the hand clears the head

  const hipY = 0.94 + bob;
  const shY = 1.44 + bob;
  const shZ = -Math.sin(-lean) * (shY - hipY);
  const headY = 1.49 + bob;
  const headZ = -Math.sin(-lean) * (headY - hipY);

  const set = (idx, x, y, z, rx, ry, rz) => {
    _e.set(rx, ry, rz, 'YXZ');
    _q.setFromEuler(_e);
    out[idx].compose(_p.set(x, y, z), _q, _s);
  };

  set(0, 0, hipY, 0, -lean, 0, 0); // torso
  set(1, 0, headY, headZ, lean * 0.5, headYaw, 0); // head
  set(2, 0, headY, headZ, lean * 0.5, headYaw, 0); // hair
  set(3, -0.25, shY, shZ, shL, 0, 0.06 + carry * 0.14); // armUpperL
  set(4, -0.25 + carry * UPPER_ARM_LEN * 0.14, shY - UPPER_ARM_LEN * Math.cos(shL), shZ - UPPER_ARM_LEN * Math.sin(shL), shL + elbL, 0, 0.04 + carry * 0.3); // armLowerL
  // where the elbow ends up, with the upper arm also tipped out sideways when waving
  const rzR = -0.06 - carry * 0.14 + waveR, lean5 = hail ? Math.cos(rzR) : 1;
  set(5, 0.25, shY, shZ, shRh, 0, rzR); // armUpperR
  set(6, 0.25 - phone * 0.06 - carry * UPPER_ARM_LEN * 0.14 + hail * UPPER_ARM_LEN * Math.sin(rzR), shY - UPPER_ARM_LEN * Math.cos(shRh) * lean5, shZ - UPPER_ARM_LEN * Math.sin(shRh) * lean5, shRh + elbRh, 0, -0.04 - phone * 0.25 - carry * 0.3 + waveR); // armLowerR
  set(7, -0.1, hipY, 0, hipL, 0, 0); // thighL
  set(8, -0.1, hipY - THIGH_LEN * Math.cos(hipL), -THIGH_LEN * Math.sin(hipL), hipL - kneeL, 0, 0); // shinL
  set(9, 0.1, hipY, 0, hipR, 0, 0); // thighR
  set(10, 0.1, hipY - THIGH_LEN * Math.cos(hipR), -THIGH_LEN * Math.sin(hipR), hipR - kneeR, 0, 0); // shinR
  set(11, 0, 0, 0, 0, 0, 0); // shadow stays grounded at y=0.03 in local mesh
  return out;
}

/** The player's body: one mesh per part in a group that the caller places and turns. */
export function createCharacterMesh(makeMat, look) {
  const root = new THREE.Group();
  root.name = 'walker';
  const atlas = getCharacterTexture();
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
  return {
    root,
    pose(phase, amp, mod) {
      poseParts(phase, amp, local, mod);
      for (let i = 0; i < meshes.length; i++) { meshes[i].matrix.copy(local[i]); meshes[i].matrixWorldNeedsUpdate = true; }
    },
    /** Recolour one tint of the body, e.g. after a visit to the barber. */
    setTint(tint, color) { if (mats[tint] && mats[tint].color) mats[tint].color.setHex(color); },
    dispose() { for (const k in mats) mats[k].dispose(); },
  };
}
