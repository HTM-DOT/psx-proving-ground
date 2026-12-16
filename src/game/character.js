import * as THREE from 'three';
import { Bucket } from '../world/open/bucket.js';
import { hypot2 } from '../shared/math.js';

// Articulated low-poly PSX person (~1.75 m tall) with true hierarchical FK (pelvis -> torso ->
// head/hair/hat/shoulders -> upperArm -> lowerArm; pelvis -> thigh -> shin -> foot), varied
// hair/hats, rounded 6/8-sided PSX primitives, long-sleeve jacket/hoodie overlays, analytical
// crawl/ragdoll ground solvers, role-coupled lookFor(id, role), LOD1/LOD2 meshes, and 4
// procedural 256x256 NearestFilter texture atlases with 4 facial expressions.
// Shared by the player (separate meshes) and open-world crowds (InstancedMesh per part).
// People face -Z, like the cars.

const WHITE = [1, 1, 1];
export const THIGH_LEN = 0.44;
export const SHIN_LEN = 0.42;
export const UPPER_ARM_LEN = 0.29;
export const TORSO_HALF_W = 0.236;
export const SHOULDER_OVERLAP_RATIO = 0.88;

export const VARIANT_COUNT = 4;

/** A07 / PROP-19: 6 facial expressions packed into the TL 128x128 quadrant (3x2 grid). */
export const FACE_EXPR = {
  NEUTRAL: 0,
  EFFORT: 1,
  PAIN: 2,
  SURPRISE: 3,
  TALK: 4,
  BLINK: 5,
  // Backward-compatible aliases
  SMILE: 4,
  SCARED: 3,
  CLOSED: 5,
};
export const FACE_UV_OFFSETS = [
  [0, 0],            // 0: neutral (col 0, row 0)
  [42 / 256, 0],     // 1: effort (col 1, row 0)
  [84 / 256, 0],     // 2: pain / grimace (col 2, row 0)
  [0, -0.25],        // 3: surprise / scared (col 0, row 1)
  [42 / 256, -0.25], // 4: talk / smile (col 1, row 1)
  [84 / 256, -0.25], // 5: blink / eyes closed / unconscious (col 2, row 1)
];

// ---- procedural 256x256 PSX character texture atlas (4 distinct variants) -------------------
// Quadrants (flipY = true -> v=1 is py=0 top, v=0 is py=size-1 bottom):
//   TL (0..half-1, 0..half-1)       u:0..0.5, v:0.5..1.0 -> 2x2 facial expression grid (4x 64x64)
//   TR (half..size-1, 0..half-1)    u:0.5..1.0, v:0.5..1.0 -> shirt / jacket / hoodie fabric
//   BL (0..half-1, half..size-1)    u:0..0.5, v:0..0.5   -> pants (top) & shoes (bottom)
//   BR (half..size-1, half..size-1) u:0.5..1.0, v:0..0.5 -> hair strands (top), clean skin swatch
//                                                           (mid-left) & contact shadow (bottom-right)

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
  const cellH = half >> 1; // 64px at size=256
  const cellW = Math.floor(half / 3); // 42px at size=256 (3x2 = 6 expressions in TL quadrant)

  // 1. TL: 3x2 Facial expression atlas (0:neutral, 1:effort, 2:pain, 3:surprise, 4:talk, 5:blink)
  const paintFaceCell = (ox, oy, cw, ch, expr) => {
    const FX = (v) => Math.round((v * cw) / 64);
    const FY = (v) => Math.round((v * ch) / 64);
    for (let ly = 0; ly < ch; ly++) for (let lx = 0; lx < cw; lx++) {
      const nx = (lx / cw - 0.5) * 2, ny = (ly / ch - 0.5) * 2;
      const shade = 242 - Math.min(8, (nx * nx * 5 + Math.max(0, ny) * 4)) + (hashi(ox + lx, oy + ly, 1 + vId * 17) - 0.5) * 6;
      put(ox + lx, oy + ly, shade, shade * 0.97, shade * 0.94);
    }
    if (vId === 1 || vId === 3 || expr === 4 || expr === 1) {
      const alpha = expr === 1 ? 0.40 : (expr === 4 ? 0.34 : 0.26);
      box(ox + FX(10), oy + FY(34), Math.max(1, FX(11)), Math.max(1, FY(6)), 232, 164, 156, alpha);
      box(ox + FX(43), oy + FY(34), Math.max(1, FX(11)), Math.max(1, FY(6)), 232, 164, 156, alpha);
    }
    const browBase = vId === 2 ? 19 : vId === 1 ? 17 : 18;
    const browShift = expr === 3 ? -3 : (expr === 1 || expr === 2) ? 2 : expr === 4 ? -1 : 0;
    const browY = FY(browBase + browShift);
    const browH = Math.max(1, FY(vId === 2 || expr === 1 ? 4 : 3));
    box(ox + FX(14), oy + browY, Math.max(1, FX(12)), browH, 86, 68, 56, 0.90);
    box(ox + FX(38), oy + browY, Math.max(1, FX(12)), browH, 86, 68, 56, 0.90);

    const irisCol = vId === 1 ? [48, 84, 110] : vId === 3 ? [56, 78, 52] : [42, 46, 54];
    if (expr === 5) {
      // Blink / eyes closed / unconscious
      for (const ex of [FX(16), FX(38)]) {
        box(ox + ex, oy + FY(26), Math.max(1, FX(10)), Math.max(1, FY(2)), 74, 58, 50, 0.92);
        box(ox + ex + FX(1), oy + FY(28), Math.max(1, FX(8)), Math.max(1, FY(1)), 146, 118, 108, 0.55);
      }
    } else if (expr === 2) {
      // Pain: squinted wincing eyes
      for (const ex of [FX(16), FX(38)]) {
        box(ox + ex, oy + FY(25), Math.max(1, FX(10)), Math.max(1, FY(3)), 74, 58, 50, 0.92);
        box(ox + ex + FX(2), oy + FY(26), Math.max(1, FX(6)), Math.max(1, FY(1)), 238, 234, 228, 0.72);
      }
    } else {
      const eyeH = Math.max(2, FY(expr === 3 ? 8 : (expr === 1 ? 4 : (vId === 3 ? 7 : 6))));
      const eyeY = FY(expr === 3 ? 22 : (expr === 1 ? 24 : 23));
      for (const ex of [FX(16), FX(38)]) {
        box(ox + ex, oy + eyeY, Math.max(2, FX(10)), eyeH, 246, 244, 240, 0.96);
        box(ox + ex + FX(3), oy + eyeY + FY(1), Math.max(1, FX(4)), Math.max(1, eyeH - FY(2)), irisCol[0], irisCol[1], irisCol[2], 0.98);
        box(ox + ex + FX(4), oy + eyeY + FY(1), Math.max(1, FX(2)), Math.max(1, FY(2)), 238, 242, 250, 0.88);
        box(ox + ex, oy + eyeY - FY(1), Math.max(2, FX(10)), Math.max(1, FY(2)), 74, 58, 50, 0.82);
      }
    }

    if (vId === 2) {
      for (const gx of [FX(13), FX(35)]) {
        box(ox + gx, oy + FY(21), Math.max(1, FX(16)), Math.max(1, FY(2)), 46, 48, 54, 0.92);
        box(ox + gx, oy + FY(29), Math.max(1, FX(16)), Math.max(1, FY(2)), 46, 48, 54, 0.92);
        box(ox + gx, oy + FY(21), Math.max(1, FX(2)), Math.max(1, FY(10)), 46, 48, 54, 0.92);
        box(ox + gx + FX(14), oy + FY(21), Math.max(1, FX(2)), Math.max(1, FY(10)), 46, 48, 54, 0.92);
      }
      box(ox + FX(29), oy + FY(24), Math.max(1, FX(6)), Math.max(1, FY(2)), 46, 48, 54, 0.92);
    }

    box(ox + FX(30), oy + FY(27), Math.max(1, FX(4)), Math.max(1, FY(11)), 218, 198, 186, 0.55);
    box(ox + FX(28), oy + FY(37), Math.max(1, FX(8)), Math.max(1, FY(2)), 164, 134, 118, 0.72);

    if (vId === 2) {
      box(ox + FX(21), oy + FY(41), Math.max(1, FX(22)), Math.max(1, FY(3)), 94, 78, 68, 0.78);
      box(ox + FX(18), oy + FY(48), Math.max(1, FX(28)), Math.max(1, FY(9)), 148, 128, 118, 0.25);
    }

    if (expr === 1) {
      // Effort: tight clenched grit mouth
      box(ox + FX(20), oy + FY(45), Math.max(1, FX(24)), Math.max(1, FY(4)), 156, 98, 96, 0.90);
      box(ox + FX(23), oy + FY(46), Math.max(1, FX(18)), Math.max(1, FY(2)), 236, 232, 224, 0.88);
    } else if (expr === 2) {
      // Pain: tense open grimace
      box(ox + FX(20), oy + FY(44), Math.max(1, FX(24)), Math.max(1, FY(7)), 92, 46, 48, 0.95);
      box(ox + FX(22), oy + FY(45), Math.max(1, FX(20)), Math.max(1, FY(2)), 234, 228, 220, 0.82);
    } else if (expr === 3) {
      // Surprise / scared: tall open O mouth
      box(ox + FX(24), oy + FY(43), Math.max(1, FX(16)), Math.max(1, FY(9)), 84, 42, 46, 0.95);
      box(ox + FX(26), oy + FY(44), Math.max(1, FX(12)), Math.max(1, FY(2)), 232, 226, 220, 0.75);
      box(ox + FX(26), oy + FY(50), Math.max(1, FX(12)), Math.max(1, FY(2)), 164, 92, 94, 0.80);
    } else if (expr === 4) {
      // Talk / smile: friendly open speaking/smiling mouth
      box(ox + FX(20), oy + FY(45), Math.max(1, FX(24)), Math.max(1, FY(4)), 182, 110, 108, 0.90);
      box(ox + FX(18), oy + FY(43), Math.max(1, FX(3)), Math.max(1, FY(3)), 168, 104, 100, 0.75);
      box(ox + FX(43), oy + FY(43), Math.max(1, FX(3)), Math.max(1, FY(3)), 168, 104, 100, 0.75);
      box(ox + FX(24), oy + FY(47), Math.max(1, FX(16)), Math.max(1, FY(3)), 240, 236, 228, 0.86);
    } else if (expr === 5) {
      // Blink / closed: relaxed neutral mouth
      box(ox + FX(24), oy + FY(46), Math.max(1, FX(16)), Math.max(1, FY(2)), 156, 108, 104, 0.78);
    } else if (vId === 1) {
      box(ox + FX(22), oy + FY(45), Math.max(1, FX(20)), Math.max(1, FY(3)), 182, 116, 110, 0.85);
      box(ox + FX(20), oy + FY(44), Math.max(1, FX(3)), Math.max(1, FY(2)), 168, 108, 102, 0.7);
      box(ox + FX(41), oy + FY(44), Math.max(1, FX(3)), Math.max(1, FY(2)), 168, 108, 102, 0.7);
      box(ox + FX(25), oy + FY(48), Math.max(1, FX(14)), Math.max(1, FY(2)), 232, 224, 218, 0.65);
    } else if (vId === 3) {
      box(ox + FX(24), oy + FY(44), Math.max(1, FX(16)), Math.max(1, FY(4)), 192, 114, 118, 0.88);
      box(ox + FX(26), oy + FY(48), Math.max(1, FX(12)), Math.max(1, FY(2)), 218, 152, 148, 0.65);
    } else {
      box(ox + FX(23), oy + FY(45), Math.max(1, FX(18)), Math.max(1, FY(3)), 178, 118, 112, 0.82);
      box(ox + FX(25), oy + FY(48), Math.max(1, FX(14)), Math.max(1, FY(2)), 212, 162, 152, 0.55);
    }
  };
  const cwLast = cellW;
  paintFaceCell(0, 0, cellW, cellH, 0);
  paintFaceCell(cellW, 0, cellW, cellH, 1);
  paintFaceCell(cellW * 2, 0, cwLast, cellH, 2);
  paintFaceCell(0, cellH, cellW, cellH, 3);
  paintFaceCell(cellW, cellH, cellW, cellH, 4);
  paintFaceCell(cellW * 2, cellH, cwLast, cellH, 5);

  // 2. TR: Shirt / jacket / sweater / hoodie fabric (4 distinct silhouettes!)
  for (let y = 0; y < half; y++) for (let x = half; x < size; x++) {
    const weave = ((x + y) & 1) ? 4 : -4;
    const fold = Math.sin(((x - half) / half) * Math.PI * (vId === 2 ? 5 : 3)) * 8;
    const v = 228 + weave + fold + (hashi(x, y, 2 + vId * 13) - 0.5) * 14;
    put(x, y, v, v, v);
  }
  if (vId === 0) {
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
    box(half + S(22), S(4), S(20), S(54), 244, 242, 236, 0.78);
    box(half + S(19), S(4), S(3), S(54), 124, 126, 132, 0.88);
    box(half + S(42), S(4), S(3), S(54), 124, 126, 132, 0.88);
    box(half + S(16), S(2), S(32), S(6), 144, 144, 150, 0.82);
    box(half + S(6), S(38), S(12), S(14), 156, 156, 164, 0.6);
    box(half + S(46), S(38), S(12), S(14), 156, 156, 164, 0.6);
    box(half, S(56), half, S(8), 118, 118, 124, 0.78);
  } else if (vId === 2) {
    box(half + S(20), S(2), S(24), S(6), 150, 150, 156, 0.85);
    box(half, S(18), half, S(8), 162, 162, 168, 0.65);
    box(half, S(30), half, S(4), 246, 246, 248, 0.55);
    box(half, S(38), half, S(7), 152, 152, 158, 0.6);
    box(half, S(56), half, S(8), 136, 136, 142, 0.75);
  } else {
    box(half + S(18), S(2), S(28), S(10), 154, 154, 162, 0.82);
    box(half + S(27), S(12), S(2), S(14), 238, 236, 232, 0.9);
    box(half + S(35), S(12), S(2), S(14), 238, 236, 232, 0.9);
    box(half + S(16), S(36), S(32), S(16), 178, 178, 184, 0.62);
    box(half + S(16), S(36), S(32), S(2), 136, 136, 144, 0.8);
    box(half, S(56), half, S(8), 132, 132, 138, 0.78);
  }

  // 3. BL: Pants (py: 64..107) & Shoes (py: 108..127)
  for (let y = half; y < size; y++) for (let x = 0; x < half; x++) {
    const twill = (((x * 2 + y) % 4) === 0 ? -8 : 4);
    const v = 218 + twill + (hashi(x, y, 3 + vId * 11) - 0.5) * 16;
    put(x, y, v, v, v);
  }
  box(0, half, half, S(6), 72, 66, 62, 0.9);
  box(S(28), half + S(1), S(8), S(4), 196, 184, 140, 0.9);
  box(S(31), half + S(6), S(2), S(38), 150, 150, 156, 0.55);
  box(S(6), half + S(26), S(52), S(3), 165, 165, 170, 0.45);
  box(0, S(108), half, S(14), 224, 222, 218, 1);
  box(S(20), S(110), S(24), S(6), 178, 176, 172, 0.8);
  box(0, S(122), half, S(6), 240, 238, 232, 1);

  // 4. BR: Hair strands (top half), clean vignette-free skin swatch (mid-left), Contact shadow (bottom-right)
  for (let y = half; y < half + (half >> 1); y++) for (let x = half; x < size; x++) {
    const strand = Math.sin((x - half) * (vId === 1 ? 0.55 : 0.95) + hashi(x, 0, 4 + vId) * 2) * 26;
    const v = 212 + strand + (hashi(x, y, 5 + vId) - 0.5) * 18;
    put(x, y, v, v, v);
  }
  const scx = half + (half >> 1), scy = half + (half * 3 >> 2), sr = half * 0.24;
  for (let y = half + (half >> 1); y < size; y++) for (let x = half; x < size; x++) {
    const d = hypot2(x - scx, y - scy) / sr;
    const v = d < 0.7 ? 24 : d < 1.0 ? 24 + (d - 0.7) * 220 : 110;
    put(x, y, v, v, v);
  }
  const swX0 = half + S(1), swX1 = half + S(11);
  const swY0 = half + (half >> 1) + S(1), swY1 = half + (half >> 1) + S(11);
  for (let y = swY0; y < swY1; y++) for (let x = swX0; x < swX1; x++) {
    const shade = 241 + (hashi(x, y, 9 + vId * 7) - 0.5) * 4;
    put(x, y, shade, shade * 0.97, shade * 0.94);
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

let cachedStack = null;
/**
 * R10: every variant atlas stacked top to bottom in one texture (variant 0 on top), so crowds can draw all
 * variants of a body part in a single instanced draw. With flipY, variant v sits in uv rows [(N-1-v)/N, (N-v)/N].
 */
export function getCharacterAtlasStack() {
  if (cachedStack || typeof document === 'undefined') return cachedStack;
  const first = paintCharacterTexture(256, 0);
  const c = document.createElement('canvas');
  c.width = first.w; c.height = first.h * VARIANT_COUNT;
  const ctx = c.getContext('2d');
  for (let v = 0; v < VARIANT_COUNT; v++) {
    const img = v === 0 ? first : paintCharacterTexture(256, v);
    ctx.putImageData(new ImageData(img.data, img.w, img.h), 0, v * first.h);
  }
  const t = new THREE.CanvasTexture(c);
  t.magFilter = THREE.NearestFilter;
  t.minFilter = THREE.NearestFilter;
  t.generateMipmaps = false;
  t.wrapS = THREE.ClampToEdgeWrapping;
  t.wrapT = THREE.ClampToEdgeWrapping;
  cachedStack = t;
  return t;
}

// ---- UV-mapped tapered & rounded 6/8-sided PSX limb/body primitives -------------------------

function faceUV(B, p0, p1, p2, p3, f, col, u0, v0, u1, v1) {
  const a = B.v(p0[0], p0[1], p0[2], u0, v0, col);
  const b = B.v(p1[0], p1[1], p1[2], u1, v0, col);
  const c = B.v(p2[0], p2[1], p2[2], u1, v1, col);
  const d = B.v(p3[0], p3[1], p3[2], u0, v1, col);
  B.quad(a, b, c, d, f[0], f[1], f[2]);
}

/** Tapered 4-sided box (used for rectangular props like phone, bag, visor). */
function taper(B, x, y0, y1, bx, bz, tx, tz, col, uv, oz = 0, frontUV = null) {
  const lo = [[-bx, -bz], [bx, -bz], [bx, bz], [-bx, bz]].map(([u, v]) => [x + u, y0, v + oz]);
  const hi = [[-tx, -tz], [tx, -tz], [tx, tz], [-tx, tz]].map(([u, v]) => [x + u, y1, v + oz]);
  for (let k = 0; k < 4; k++) {
    const n = (k + 1) % 4;
    const mx = (lo[k][0] + lo[n][0]) / 2 - x, mz = (lo[k][2] + lo[n][2]) / 2 - oz;
    const r = (k === 0 && frontUV) ? frontUV : uv;
    faceUV(B, lo[k], lo[n], hi[n], hi[k], [mx, 0, mz], col, r[0], r[1], r[2], r[3]);
  }
  const [u0, v0, u1, v1] = uv;
  faceUV(B, hi[0], hi[1], hi[2], hi[3], [0, 1, 0], col.map((c) => c * 1.06), u0, v0, u1, v1);
  faceUV(B, lo[0], lo[1], lo[2], lo[3], [0, -1, 0], col.map((c) => c * 0.72), u0, v0, u1, v1);
}

// PROP-028: Rounded 6-sided (limbs) and 8-sided chamfered (head/torso) PSX prism ring profiles.
// Index 0 -> 1 is always the centered -Z front face so UV_FACE / shirt fronts map cleanly without skew.
const RING_6 = [
  [-0.50, -0.866],
  [0.50, -0.866],
  [1.00, 0.0],
  [0.50, 0.866],
  [-0.50, 0.866],
  [-1.00, 0.0],
];

const RING_8 = [
  [-0.72, -1.00],
  [0.72, -1.00],
  [1.00, -0.56],
  [1.00, 0.56],
  [0.72, 1.00],
  [-0.72, 1.00],
  [-1.00, 0.56],
  [-1.00, -0.56],
];

/**
 * PROP-028: Rounded 6- or 8-sided tapered prism with smooth cap fans and crisp -Z front face UV.
 */
function taperPoly(B, x, y0, y1, bx, bz, tx, tz, col, uv, oz = 0, frontUV = null, sides = 6) {
  const ring = sides >= 8 ? RING_8 : RING_6;
  const N = ring.length;
  const lo = new Array(N);
  const hi = new Array(N);
  for (let k = 0; k < N; k++) {
    lo[k] = [x + ring[k][0] * bx, y0, oz + ring[k][1] * bz];
    hi[k] = [x + ring[k][0] * tx, y1, oz + ring[k][1] * tz];
  }
  const [u0, v0, u1, v1] = uv;
  const uSpan = u1 - u0;
  for (let k = 0; k < N; k++) {
    const n = (k + 1) % N;
    const mx = (lo[k][0] + lo[n][0]) * 0.5 - x;
    const mz = (lo[k][2] + lo[n][2]) * 0.5 - oz;
    if (k === 0 && frontUV) {
      faceUV(B, lo[k], lo[n], hi[n], hi[k], [mx, 0, mz], col, frontUV[0], frontUV[1], frontUV[2], frontUV[3]);
    } else if (k === 0) {
      // Full shirt front mapping on face 0 for 8-sided torso
      faceUV(B, lo[k], lo[n], hi[n], hi[k], [mx, 0, mz], col, u0, v0, u1, v1);
    } else {
      const su0 = u0 + uSpan * ((k / N) * 0.5 + 0.15);
      const su1 = u0 + uSpan * (((k + 1) / N) * 0.5 + 0.15);
      faceUV(B, lo[k], lo[n], hi[n], hi[k], [mx, 0, mz], col, su0, v0, su1, v1);
    }
  }
  const topCol = [col[0] * 1.06, col[1] * 1.06, col[2] * 1.06];
  const botCol = [col[0] * 0.74, col[1] * 0.74, col[2] * 0.74];
  const uc = (u0 + u1) * 0.5, vc = (v0 + v1) * 0.5;
  const cTop = B.v(x, y1, oz, uc, vc, topCol);
  const cBot = B.v(x, y0, oz, uc, vc, botCol);
  const topVerts = new Array(N);
  const botVerts = new Array(N);
  for (let k = 0; k < N; k++) {
    topVerts[k] = B.v(hi[k][0], hi[k][1], hi[k][2], uc, vc, topCol);
    botVerts[k] = B.v(lo[k][0], lo[k][1], lo[k][2], uc, vc, botCol);
  }
  for (let k = 0; k < N; k++) {
    const n = (k + 1) % N;
    B.tri(cTop, topVerts[n], topVerts[k], 0, 1, 0);
    B.tri(cBot, botVerts[k], botVerts[n], 0, -1, 0);
  }
}

// PROP-19: UV_FACE maps to the neutral cell (TL 64x64); UV_SKIN maps to the clean vignette-free BR swatch
export const UV_FACE = [0.008, 0.76, 0.158, 0.99];
export const UV_SKIN = [0.515, 0.175, 0.575, 0.235];
const UV_SHIRT = [0.52, 0.52, 0.98, 0.98];
const UV_SLEEVE = [0.54, 0.62, 0.72, 0.88];
const UV_PANTS = [0.02, 0.16, 0.48, 0.48];
const UV_SHOE = [0.02, 0.02, 0.48, 0.14];
const UV_HAIR = [0.52, 0.26, 0.98, 0.48];

const PART_DEFS = {
  // A09 / PROP-028: 8-sided chamfered torso/head & 6-sided rounded limbs with overlapping joint caps
  torso: (B) => {
    // Pelvis/hip skirt overlap cap so hip flexion never exposes a gap
    taperPoly(B, 0, -0.085, -0.02, 0.172, 0.114, 0.182, 0.118, WHITE, UV_SHIRT, 0, null, 8);
    taperPoly(B, 0, -0.02, 0.18, 0.182, 0.118, 0.196, 0.124, WHITE, UV_SHIRT, 0, null, 8);
    taperPoly(B, 0, 0.18, 0.555, 0.196, 0.124, TORSO_HALF_W, 0.136, WHITE, UV_SHIRT, 0, null, 8);
    // Deep collar / neck base overlap so head/neck never detaches during pitch/lean
    taperPoly(B, 0, 0.525, 0.585, 0.094, 0.086, 0.072, 0.068, WHITE, UV_SHIRT, 0, null, 8);
    // A08 / P12: Welded 8-sided shoulder deltoid cap spheres anchored at TORSO_HALF_W * 0.88
    const shSocketX = TORSO_HALF_W * SHOULDER_OVERLAP_RATIO;
    for (const s of [-1, 1]) {
      taperPoly(B, s * shSocketX, 0.420, 0.495, 0.068, 0.076, 0.080, 0.084, WHITE, UV_SLEEVE, 0, null, 8);
      taperPoly(B, s * shSocketX, 0.495, 0.562, 0.080, 0.084, 0.054, 0.062, WHITE, UV_SLEEVE, 0, null, 8);
    }
  },
  head: (B) => {
    // Deep neck overlap (-0.052..0.080) welded into torso collar
    taperPoly(B, 0, -0.052, 0.080, 0.062, 0.062, 0.056, 0.056, WHITE, UV_SKIN, 0, null, 8);
    taperPoly(B, 0, 0.065, 0.295, 0.095, 0.106, 0.108, 0.118, WHITE, UV_SKIN, 0, UV_FACE, 8);
    for (const s of [-1, 1]) taper(B, s * 0.106, 0.15, 0.22, 0.015, 0.024, 0.015, 0.024, WHITE, UV_SKIN, 0.01);
  },
  hair: (B) => {
    taperPoly(B, 0, 0.24, 0.34, 0.116, 0.130, 0.096, 0.106, WHITE, UV_HAIR, 0, null, 8);
    taperPoly(B, 0, 0.11, 0.25, 0.116, 0.062, 0.116, 0.062, WHITE, UV_HAIR, 0.072, null, 6);
    taper(B, 0, 0.245, 0.295, 0.104, 0.024, 0.098, 0.018, WHITE, UV_HAIR, -0.112);
  },
  hat: (B) => {
    taperPoly(B, 0, 0.255, 0.365, 0.120, 0.132, 0.096, 0.106, WHITE, UV_SLEEVE, 0, null, 8);
    taper(B, 0, 0.252, 0.275, 0.106, 0.068, 0.096, 0.056, WHITE, UV_SLEEVE, -0.145);
  },
  armUpper: (B) => {
    // A08 / P12: Welded 8-sided shoulder cap sphere around pivot so arms never detach at any pose
    taperPoly(B, 0, -0.020, 0.036, 0.074, 0.076, 0.078, 0.078, WHITE, UV_SLEEVE, 0, null, 8);
    taperPoly(B, 0, 0.036, 0.084, 0.078, 0.078, 0.048, 0.048, WHITE, UV_SLEEVE, 0, null, 8);
    taperPoly(B, 0, -UPPER_ARM_LEN, 0.042, 0.060, 0.060, 0.074, 0.074, WHITE, UV_SLEEVE, 0, null, 6);
    // Chamfered overlapping elbow ball cap
    taperPoly(B, 0, -UPPER_ARM_LEN - 0.044, -UPPER_ARM_LEN + 0.018, 0.048, 0.050, 0.063, 0.063, WHITE, UV_SLEEVE, 0, null, 6);
  },
  armLower: (B) => {
    // Chamfered overlapping elbow socket cap
    taperPoly(B, 0, 0.002, 0.048, 0.058, 0.060, 0.040, 0.042, WHITE, UV_SKIN, 0, null, 6);
    taperPoly(B, 0, -0.24, 0.018, 0.041, 0.045, 0.057, 0.059, WHITE, UV_SKIN, 0, null, 6);
    taperPoly(B, 0, -0.33, -0.238, 0.036, 0.048, 0.042, 0.046, WHITE, UV_SKIN, 0, null, 6);
  },
  // PROP-027: Long-sleeve forearm overlay (covers -0.24..+0.048 with UV_SLEEVE & shirt tint, leaving bare hand)
  armLowerLongSleeve: (B) => {
    taperPoly(B, 0, 0.002, 0.050, 0.063, 0.065, 0.045, 0.047, WHITE, UV_SLEEVE, 0, null, 6);
    taperPoly(B, 0, -0.242, 0.018, 0.048, 0.052, 0.062, 0.064, WHITE, UV_SLEEVE, 0, null, 6);
  },
  thigh: (B) => {
    // Chamfered overlapping hip dome cap
    taperPoly(B, 0, 0.040, 0.078, 0.100, 0.100, 0.068, 0.068, WHITE, UV_PANTS, 0, null, 6);
    taperPoly(B, 0, -THIGH_LEN, 0.044, 0.076, 0.080, 0.102, 0.102, WHITE, UV_PANTS, 0, null, 6);
    // Chamfered overlapping knee cap
    taperPoly(B, 0, -THIGH_LEN - 0.046, -THIGH_LEN + 0.016, 0.058, 0.062, 0.078, 0.082, WHITE, UV_PANTS, 0, null, 6);
  },
  shin: (B) => {
    // Chamfered overlapping knee socket cap
    taperPoly(B, 0, 0.002, 0.054, 0.078, 0.082, 0.056, 0.060, WHITE, UV_PANTS, 0, null, 6);
    taperPoly(B, 0, -SHIN_LEN - 0.022, 0.018, 0.056, 0.060, 0.076, 0.080, WHITE, UV_PANTS, 0, null, 6);
  },
  shoe: (B) => {
    taperPoly(B, 0, -0.085, 0.026, 0.062, 0.125, 0.058, 0.082, WHITE, UV_SHOE, -0.042, null, 6);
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
  // A02 / PROP-025: LOD1 & LOD2 geometries with clean per-part palette separation (no shirt-tinted green faces)
  lod1Body: (B) => {
    taper(B, 0, 0.90, 1.49, 0.18, 0.115, 0.22, 0.125, WHITE, UV_SHIRT);
    taper(B, 0, 1.49, 1.79, 0.098, 0.106, 0.106, 0.112, [0.95, 0.88, 0.82], UV_SKIN, 0, UV_FACE);
  },
  lod1Torso: (B) => {
    taperPoly(B, 0, 0.90, 1.495, 0.182, 0.116, TORSO_HALF_W, 0.132, WHITE, UV_SHIRT, 0, null, 8);
    const shSocketX = TORSO_HALF_W * SHOULDER_OVERLAP_RATIO;
    for (const s of [-1, 1]) {
      taperPoly(B, s * shSocketX, 1.37, 1.495, 0.066, 0.074, 0.054, 0.062, WHITE, UV_SLEEVE, 0, null, 6);
    }
  },
  lod1Head: (B) => {
    // Neck-pivoted at y=0 (mounted at y=1.49 in LOD1) so headScale matches LOD0 with zero pop
    taperPoly(B, 0, -0.045, 0.075, 0.058, 0.058, 0.054, 0.054, WHITE, UV_SKIN, 0, null, 6);
    taperPoly(B, 0, 0.065, 0.295, 0.095, 0.106, 0.108, 0.118, WHITE, UV_SKIN, 0, UV_FACE, 8);
  },
  lod1Arm: (B) => {
    taperPoly(B, 0, -0.015, 0.068, 0.070, 0.070, 0.048, 0.048, WHITE, UV_SLEEVE, 0, null, 6);
    taperPoly(B, 0, -0.58, 0.042, 0.046, 0.048, 0.066, 0.066, WHITE, UV_SLEEVE, 0, null, 6);
  },
  lod1Leg: (B) => {
    taper(B, 0, -0.92, 0.04, 0.062, 0.076, 0.092, 0.092, WHITE, UV_PANTS);
  },
  lod2Mono: (B) => {
    // Natural baked pants + neutral shirt + natural warm skin so white instanceColor never tints skin green
    taper(B, 0, 0.0, 0.90, 0.15, 0.10, 0.17, 0.11, [0.24, 0.27, 0.34], UV_PANTS);
    taper(B, 0, 0.90, 1.49, 0.18, 0.115, 0.22, 0.125, [0.76, 0.78, 0.80], UV_SHIRT);
    taper(B, 0, 1.49, 1.78, 0.10, 0.105, 0.10, 0.105, [0.88, 0.72, 0.58], UV_SKIN);
  },
  lod2Torso: (B) => {
    taper(B, 0, 0.90, 1.49, 0.185, 0.118, 0.225, 0.128, WHITE, UV_SHIRT);
  },
  lod2Base: (B) => {
    taper(B, 0, 0.0, 0.90, 0.15, 0.10, 0.17, 0.11, [0.26, 0.29, 0.36], UV_PANTS);
    taper(B, 0, 1.49, 1.78, 0.10, 0.105, 0.10, 0.105, [0.88, 0.72, 0.58], UV_SKIN);
  },
  // Simple PSX hand props anchored at local hand origin (0, -0.28, 0)
  propCoffee: (B) => {
    taper(B, 0, -0.055, 0.055, 0.030, 0.030, 0.038, 0.038, [0.95, 0.92, 0.86], UV_SLEEVE);
    taper(B, 0, 0.055, 0.072, 0.041, 0.041, 0.039, 0.039, [0.22, 0.20, 0.19], UV_SLEEVE);
    taper(B, 0, -0.015, 0.028, 0.035, 0.035, 0.037, 0.037, [0.68, 0.48, 0.30], UV_SLEEVE);
  },
  propBag: (B) => {
    taper(B, 0, -0.34, -0.06, 0.055, 0.145, 0.048, 0.135, WHITE, UV_SLEEVE);
    taper(B, 0, -0.06, 0.01, 0.014, 0.085, 0.014, 0.065, [0.28, 0.25, 0.22], UV_SLEEVE);
  },
  propPhone: (B) => {
    taper(B, 0, -0.01, 0.115, 0.034, 0.008, 0.034, 0.008, [0.16, 0.18, 0.22], UV_SLEEVE);
    taper(B, 0, 0.004, 0.102, 0.028, 0.004, 0.028, 0.004, [0.72, 0.86, 1.0], UV_SLEEVE, -0.006);
  },
  propUmbrella: (B) => {
    taper(B, 0, -0.04, 0.72, 0.012, 0.012, 0.010, 0.010, [0.25, 0.24, 0.26], UV_SLEEVE);
    const topY = 0.78, rimY = 0.62, r = 0.56;
    const topV = B.v(0, topY, 0, 0.65, 0.75, WHITE);
    const ring = [];
    for (let k = 0; k <= 8; k++) {
      const a = (k / 8) * Math.PI * 2;
      const shade = (k & 1) ? [0.88, 0.88, 0.90] : WHITE;
      ring.push(B.v(Math.cos(a) * r, rimY, Math.sin(a) * r, 0.60, 0.65, shade));
    }
    for (let k = 0; k < 8; k++) {
      B.tri(topV, ring[k], ring[k + 1], 0, 1, 0);
      B.tri(topV, ring[k + 1], ring[k], 0, -1, 0);
    }
  },
  // A07: Handheld PSX flashlight (body along -Z when pitched forward)
  propFlashlight: (B) => {
    taper(B, 0, -0.08, 0.12, 0.022, 0.022, 0.024, 0.024, [0.18, 0.20, 0.24], UV_SLEEVE);
    taper(B, 0, 0.12, 0.18, 0.024, 0.024, 0.036, 0.036, [0.28, 0.30, 0.34], UV_SLEEVE);
    taper(B, 0, 0.18, 0.195, 0.032, 0.032, 0.032, 0.032, [1.0, 0.96, 0.82], UV_SLEEVE);
  },
  // B10: Lightweight PSX backpack anchored to torso back (+Z local)
  propBackpack: (B) => {
    taper(B, 0, 0.12, 0.48, 0.145, 0.075, 0.130, 0.065, WHITE, UV_SLEEVE, 0.155);
    taper(B, 0, 0.16, 0.30, 0.115, 0.035, 0.110, 0.030, [0.82, 0.82, 0.84], UV_SLEEVE, 0.225);
  },
};

/** Parts in draw order: tint picks the per-person colour, swing the joint that animates it. */
export const PARTS = [
  { name: 'torso', geo: 'torso', tint: 'shirt', joint: [0, 0.94, 0], swing: 'torso' },
  { name: 'head', geo: 'head', tint: 'skin', joint: [0, 1.49, 0], swing: 'head' },
  { name: 'hair', geo: 'hair', tint: 'hair', joint: [0, 1.49, 0], swing: 'head' },
  { name: 'hat', geo: 'hat', tint: 'hat', joint: [0, 1.49, 0], swing: 'head' },
  { name: 'armUpperL', geo: 'armUpper', tint: 'shirt', joint: [-0.208, 1.44, 0], swing: 'armUpperL' },
  { name: 'armLowerL', geo: 'armLower', tint: 'skin', joint: [-0.208, 1.44, 0], swing: 'armLowerL' },
  { name: 'armUpperR', geo: 'armUpper', tint: 'shirt', joint: [0.208, 1.44, 0], swing: 'armUpperR' },
  { name: 'armLowerR', geo: 'armLower', tint: 'skin', joint: [0.208, 1.44, 0], swing: 'armLowerR' },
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
    // A02: Tag lod1Body and lod2Mono vertices with aPartId (0=pants, 1=shirt, 2=skin)
    if (key === 'lod1Body' || key === 'lod2Mono') {
      const pos = g.getAttribute('position');
      if (pos) {
        const partIds = new Float32Array(pos.count);
        for (let i = 0; i < pos.count; i++) {
          const y = pos.getY(i);
          partIds[i] = y >= 1.485 ? 2 : (y >= 0.895 ? 1 : 0);
        }
        g.setAttribute('aPartId', new THREE.BufferAttribute(partIds, 1));
      }
    }
    g.userData.shared = true;
    geoCache.set(key, g);
  }
  return geoCache.get(key);
}

export const SKIN = [0xf2ccb0, 0xe4b692, 0xd49c74, 0xb47a52, 0x8a5634, 0x5c3820, 0xebbfa0, 0xc68e66];
export const HAIR = [0x1c1512, 0x3a2618, 0x6a4424, 0xb88e52, 0x94928e, 0x26282e, 0x7a3418, 0xd2c49e];
const RETIREE_HAIR = [0x94928e, 0xb8b6b0, 0xd4d2cc, 0x7c7a76, 0xa8a49c];
export const SHIRT = [0xb83a30, 0x2e5a9a, 0xd8d4c8, 0x3a6a3e, 0xd8a838, 0x5a3a6e, 0x2a2c30, 0x7a8a96, 0xc86a3a, 0x9ab0c4, 0x4a6a6a, 0xe0b0b8, 0x6c7c4a, 0x8e3a52, 0x3e4c5e, 0x2c4e48, 0x9e5e40, 0x56647a, 0xc8be9e, 0x78323e];
const WORKER_SHIRT = [0xd8d4c8, 0x9ab0c4, 0x3e4c5e, 0x2e5a9a, 0x56647a, 0x2a2c30, 0x4a6a6a, 0xc8be9e];
const STUDENT_SHIRT = [0xb83a30, 0x2e5a9a, 0x3a6a3e, 0xd8a838, 0xc86a3a, 0x5a3a6e, 0x8e3a52, 0xe0b0b8];
const RUNNER_SHIRT = [0xd8a838, 0xb83a30, 0x2e5a9a, 0x3a6a3e, 0xc86a3a, 0x9ab0c4];
const RETIREE_SHIRT = [0x7a8a96, 0xc8be9e, 0x6c7c4a, 0x4a6a6a, 0x9e5e40, 0x56647a, 0x78323e];
export const PANTS = [0x2a3448, 0x3a3a3c, 0x5a4a38, 0x1e1e22, 0x6a6a70, 0x2e4a6a, 0x8a7a5a, 0x463a30, 0x364438, 0x4c4048, 0x283842, 0x786c58];
const WORKER_PANTS = [0x2a3448, 0x3a3a3c, 0x1e1e22, 0x463a30, 0x283842];
export const SHOE = [0x1e1c1a, 0x3e281a, 0x6a482c, 0xd8d6ce, 0x646870, 0x242c38, 0x52261e, 0x8c8478, 0x2e3e34, 0x784434];
const SNEAKER_SHOE = [0xd8d6ce, 0x646870, 0x242c38, 0x8c8478];
export const HAT = [0x24344c, 0x9a2c24, 0x2c2e32, 0x4a5e3c, 0xc89a32, 0x5c4636, 0x848a94, 0x5c2e48, 0x38586a];
export const UMBRELLA = [0x243048, 0x8e2c28, 0x2e5842, 0x32343a, 0xb88628, 0x523664, 0x346478, 0x964832];

/**
 * PROP-020: A look picked deterministically from an id + optional social role ('worker' |
 * 'retiree' | 'student' | 'runner' | 'shopper' | 'commuter' | 'idle'), coupling wardrobe,
 * hair, hat, build, posture lean, and texture variant (including long-sleeve jackets/hoodies).
 */
export function lookFor(n, role = null) {
  const h = (k) => { const v = Math.sin((n + 1) * 12.9898 + k * 78.233) * 43758.5453; return v - Math.floor(v); };
  const hairR = h(7);
  let hairStyle = hairR < 0.42 ? 0 : hairR < 0.72 ? 1 : hairR < 0.88 ? 2 : 3;
  let hatStyle = h(8) < 0.16 ? 1 : h(8) < 0.26 ? 2 : 0;
  let hair = HAIR[Math.floor(h(2) * HAIR.length)];
  let shirt = SHIRT[Math.floor(h(3) * SHIRT.length)];
  let pants = PANTS[Math.floor(h(4) * PANTS.length)];
  let shoe = SHOE[Math.floor(h(6) * SHOE.length)];
  let scale = 0.86 + h(5) * 0.26;
  let widthScale = 0.85 + h(10) * 0.28;
  let variant = Math.floor(h(11) * VARIANT_COUNT);
  let postureLean = 0;

  if (role === 'retiree') {
    hair = RETIREE_HAIR[Math.floor(h(2) * RETIREE_HAIR.length)];
    shirt = RETIREE_SHIRT[Math.floor(h(3) * RETIREE_SHIRT.length)];
    variant = h(11) < 0.52 ? 2 : (h(11) < 0.85 ? 1 : 0); // glasses sweater or cardigan/jacket
    hairStyle = hairR < 0.35 ? 0 : hairR < 0.55 ? 2 : hairR < 0.78 ? 3 : 1;
    hatStyle = h(8) < 0.34 ? 2 : (h(8) < 0.46 ? 1 : 0);
    scale = 0.83 + h(5) * 0.16;
    postureLean = 0.13 + h(14) * 0.07;
  } else if (role === 'worker' || role === 'commuter') {
    shirt = WORKER_SHIRT[Math.floor(h(3) * WORKER_SHIRT.length)];
    pants = WORKER_PANTS[Math.floor(h(4) * WORKER_PANTS.length)];
    shoe = SHOE[Math.floor(h(6) * 3)]; // dark/brown dress shoes
    variant = h(11) < 0.55 ? 0 : 1; // collared shirt or jacket
    hatStyle = h(8) < 0.08 ? 2 : 0;
    postureLean = 0.0;
  } else if (role === 'student') {
    shirt = STUDENT_SHIRT[Math.floor(h(3) * STUDENT_SHIRT.length)];
    shoe = SNEAKER_SHOE[Math.floor(h(6) * SNEAKER_SHOE.length)];
    variant = h(11) < 0.55 ? 3 : (h(11) < 0.82 ? 2 : 0); // hoodie or casual sweater
    hatStyle = h(8) < 0.28 ? 1 : (h(8) < 0.44 ? 2 : 0); // cap or beanie
    scale = 0.90 + h(5) * 0.18;
    widthScale = 0.84 + h(10) * 0.18;
    postureLean = -0.01;
  } else if (role === 'runner') {
    shirt = RUNNER_SHIRT[Math.floor(h(3) * RUNNER_SHIRT.length)];
    shoe = SNEAKER_SHOE[Math.floor(h(6) * SNEAKER_SHOE.length)];
    variant = h(11) < 0.65 ? 2 : 0;
    hatStyle = h(8) < 0.30 ? 1 : 0;
    widthScale = 0.82 + h(10) * 0.14;
    postureLean = 0.04;
  } else if (role === 'shopper') {
    variant = h(11) < 0.45 ? 1 : (h(11) < 0.75 ? 3 : 0);
    postureLean = 0.01;
  }

  if (role === 'elder') {
    hair = RETIREE_HAIR[Math.floor(h(2) * RETIREE_HAIR.length)];
    shirt = RETIREE_SHIRT[Math.floor(h(3) * RETIREE_SHIRT.length)];
    variant = h(11) < 0.52 ? 2 : (h(11) < 0.85 ? 1 : 0);
    scale = 0.83 + h(5) * 0.16;
    postureLean = 0.13 + h(14) * 0.07;
  } else if (role === 'jogger') {
    shirt = RUNNER_SHIRT[Math.floor(h(3) * RUNNER_SHIRT.length)];
    shoe = SNEAKER_SHOE[Math.floor(h(6) * SNEAKER_SHOE.length)];
    variant = h(11) < 0.65 ? 2 : 0;
    hatStyle = h(8) < 0.30 ? 1 : 0;
    widthScale = 0.82 + h(10) * 0.14;
    postureLean = 0.04;
  } else if (role === 'night_owl') {
    variant = h(11) < 0.6 ? 1 : 3;
    hatStyle = h(8) < 0.25 ? 2 : 0;
  }

  // A08 / P12: Keep shoulderScale locked to widthScale so arms never detach from torso
  const shoulderScale = widthScale;
  const headScale = 0.94 + h(16) * 0.12;
  const accR = h(17);
  const accessory = accR < 0.18 ? 'glasses' : accR < 0.34 ? 'backpack' : accR < 0.44 ? 'scarf' : 'none';

  return {
    skin: SKIN[Math.floor(h(1) * SKIN.length)],
    hair,
    shirt,
    pants,
    shoe,
    hat: HAT[Math.floor(h(9) * HAT.length)],
    umbrella: UMBRELLA[Math.floor(h(12) * UMBRELLA.length)],
    bag: HAT[Math.floor(h(13) * HAT.length)],
    shadow: 0x222428,
    scale,
    widthScale,
    shoulderScale,
    headScale,
    accessory,
    hairStyle,
    hatStyle,
    variant,
    longSleeves: variant === 1 || variant === 3,
    role: role || 'idle',
    postureLean,
  };
}

// PROP-17: Pre-allocated zero-allocation FK Matrix4 pool (14 skeleton joints + scratch helpers)
const _e = new THREE.Euler(0, 0, 0, 'YXZ');
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);
const _vCheck = new THREE.Vector3();
const _mLocal = new THREE.Matrix4();
const _mRagRot = new THREE.Matrix4();
const _mPelvis = new THREE.Matrix4();
const _mTorsoJoint = new THREE.Matrix4();
const _mHead = new THREE.Matrix4();
const _mUpperL = new THREE.Matrix4();
const _mLowerL = new THREE.Matrix4();
const _mUpperR = new THREE.Matrix4();
const _mLowerR = new THREE.Matrix4();
const _mThighL = new THREE.Matrix4();
const _mShinL = new THREE.Matrix4();
const _mFootL = new THREE.Matrix4();
const _mThighR = new THREE.Matrix4();
const _mShinR = new THREE.Matrix4();
const _mFootR = new THREE.Matrix4();

function fkChild(dst, parent, tx, ty, tz, rx, ry, rz, sx = 1, sy = 1, sz = 1) {
  _e.set(rx, ry, rz, 'YXZ');
  _q.setFromEuler(_e);
  _mLocal.compose(_p.set(tx, ty, tz), _q, _s.set(sx, sy, sz));
  dst.multiplyMatrices(parent, _mLocal);
}

/**
 * PROP-17, PROP-18, PROP-005, PROP-012, PROP-020, PROP-021: Local matrix of every part computed
 * by true hierarchical Forward Kinematics. Includes analytical minZ ragdoll lift, analytical
 * minY crawl ground-contact solver, Verlet limb conformation offsets, role postureLean, and
 * active alertness defensive tension.
 * @param {number} phase walk cycle in radians @param {number} amp 0 standing … 1 running
 * @param {THREE.Matrix4[]} out one matrix per entry of PARTS
 * @param {any} [mod]
 */
export function poseParts(phase, amp, out, mod) {
  const sit = (mod && mod.sit) || 0;
  const headYaw = (mod && (mod.headYaw != null ? mod.headYaw : mod.lookYaw)) || 0;
  const rain = (mod && (mod.rain != null ? mod.rain : mod.rainPose)) || 0;
  const limp = (mod && mod.limp) || 0;
  const stagger = (mod && mod.stagger) || 0;
  const startle = (mod && mod.startle) || 0;
  const crouch = (mod && mod.crouch) || 0;
  const crawl = (mod && mod.crawl) || 0;
  const tired = (mod && mod.tired) || 0;
  const alertness = (mod && mod.alertness) || 0;
  const talk = (mod && mod.talk) || 0;
  const talkPhase = (mod && mod.talkPhase) || 0;
  const punch = (mod && mod.punch) || 0; // -0.25 pulled back .. 1 arm fully out
  const punchSide = (mod && mod.punchSide) || -1; // -1 left arm, 1 right arm
  const guard = (mod && mod.guard) || 0; // fists up
  const phone = (mod && mod.phone) || 0;
  const umbrella = (mod && mod.umbrella) || 0;
  const coffee = (mod && mod.coffee) || 0;
  const bag = (mod && mod.bag) || 0;
  const flashlight = (mod && mod.flashlight) || 0;
  const ragdoll = (mod && mod.ragdoll) || 0;
  const ragSeed = (mod && mod.ragdollSeed) || 0;
  const ragTime = (mod && mod.ragdollTime) || 0;
  const verlet = mod && mod.verlet;
  const airborne = !!(mod && mod.airborne);
  const counterIdle = !!(mod && mod.counterIdle);
  const idleTime = (mod && mod.idleTime != null) ? mod.idleTime : (amp < 0.05 ? phase : 0);
  const look = mod && mod.look;
  const wScale = look && look.widthScale ? look.widthScale : 1;
  const hScale = look && look.headScale ? look.headScale : 1;
  const postureLean = look && look.postureLean ? look.postureLean : 0;
  const hairStyle = look && look.hairStyle != null ? look.hairStyle : 0;
  const hatStyle = look && look.hatStyle != null ? look.hatStyle : 0;

  let hairSx = hairStyle === 3 ? 0 : 1;
  let hairSy = hairStyle === 3 ? 0 : hairStyle === 1 ? 1.42 : hairStyle === 2 ? 0.58 : 1.0;
  let hairSz = hairStyle === 3 ? 0 : hairStyle === 1 ? 1.18 : 1.0;
  let hairYOff = hairStyle === 1 ? -0.10 : hairStyle === 2 ? 0.11 : 0;
  if (hatStyle > 0 && hairStyle !== 3) {
    hairSx = Math.min(hairSx, 0.96);
    hairSy = Math.min(hairSy, 0.84);
    hairSz = Math.min(hairSz, 0.92);
    if (hairYOff > 0) hairYOff = 0;
  }
  const hatSx = hatStyle === 0 ? 0 : hatStyle === 2 ? 1.12 : 1.06;
  const hatSy = hatStyle === 0 ? 0 : hatStyle === 2 ? 0.96 : 1.02;
  const hatSz = hatStyle === 0 ? 0 : hatStyle === 2 ? 1.10 : 1.06;
  const hatYOff = hatStyle === 2 ? 0.01 : 0;

  // A08 / P12: Compute shoulder socket X directly from torso half-width minus overlap (0.88)
  const torsoHalfW = TORSO_HALF_W * wScale;
  const shX = torsoHalfW * SHOULDER_OVERLAP_RATIO;
  const NECK_DY = 0.55;
  const SH_DY = 0.50;

  if (ragdoll > 0.01) {
    const r = Math.min(1, ragdoll);
    const s1 = Math.sin(ragSeed * 3.17 + 1.1);
    const s2 = Math.cos(ragSeed * 5.23 + 0.4);
    const s3 = Math.sin(ragSeed * 7.89 + 2.3);
    const settleDecay = ragTime > 0 ? Math.exp(-ragTime * 1.25) : 0;
    const twitch = ragTime > 0 ? Math.sin(ragTime * 6.8 + ragSeed * 2.3) * 0.075 * settleDecay * r : 0;

    // A03 / P05-P06: Articulated free-pelvis Verlet ragdoll conformation (prevents starfish hyper-extension)
    const vHeadPitch = verlet ? (verlet.headPitch || 0) : 0;
    const vHeadYaw = verlet && verlet.headYaw != null ? verlet.headYaw : (s3 * 0.34);
    const vArmLPitch = verlet ? (verlet.armLPitch || 0) : 0;
    const vArmRPitch = verlet ? (verlet.armRPitch || 0) : 0;
    const vArmLRoll = verlet && verlet.armLRoll != null ? verlet.armLRoll : (0.28 + Math.abs(s2) * 0.28);
    const vArmRRoll = verlet && verlet.armRRoll != null ? verlet.armRRoll : -(0.26 + Math.abs(s3) * 0.28);
    const vElbL = verlet && verlet.elbowLBend != null ? verlet.elbowLBend : (0.42 + Math.abs(s1) * 0.36);
    const vElbR = verlet && verlet.elbowRBend != null ? verlet.elbowRBend : (0.38 + Math.abs(s3) * 0.38);
    const vLegLPitch = verlet && verlet.legLPitch != null ? verlet.legLPitch : (verlet ? (verlet.legPitch || 0) : 0);
    const vLegRPitch = verlet && verlet.legRPitch != null ? verlet.legRPitch : (verlet ? (verlet.legPitch || 0) * 0.85 : 0);
    const vKneeL = verlet && verlet.kneeLBend != null ? verlet.kneeLBend : (0.36 + Math.abs(s3) * 0.52);
    const vKneeR = verlet && verlet.kneeRBend != null ? verlet.kneeRBend : (0.28 + Math.abs(s1) * 0.56);

    const torsoRoll = (s1 * 0.12 + twitch * 0.30) * r;
    const torsoYaw = s2 * 0.10 * r;
    const hipY = 0.94;

    const shL = (-0.12 + s1 * 0.14 + twitch + vArmLPitch) * r;
    const shR = (-0.10 + s2 * 0.14 - twitch + vArmRPitch) * r;
    const shRzL = Math.max(0.08, Math.min(0.85, vArmLRoll)) * r;
    const shRzR = -Math.max(0.08, Math.min(0.85, Math.abs(vArmRRoll))) * r;
    const elbL = Math.max(0.12, Math.min(1.45, vElbL + Math.max(0, vArmLPitch * 0.35))) * r;
    const elbR = Math.max(0.12, Math.min(1.45, vElbR + Math.max(0, vArmRPitch * 0.35))) * r;

    const hipL = (-0.08 + s2 * 0.08 + twitch * 0.4 + vLegLPitch) * r;
    const hipR = (-0.06 + s3 * 0.08 - twitch * 0.4 + vLegRPitch) * r;
    const hipRzL = (0.10 + Math.abs(s1) * 0.14) * r;
    const hipRzR = -(0.10 + Math.abs(s2) * 0.14) * r;
    const kneeL = Math.max(0.10, Math.min(1.55, vKneeL + Math.max(0, -vLegLPitch * 0.45))) * r;
    const kneeR = Math.max(0.10, Math.min(1.55, vKneeR + Math.max(0, -vLegRPitch * 0.45))) * r;

    _mPelvis.makeTranslation(0, hipY, 0);
    fkChild(_mTorsoJoint, _mPelvis, 0, 0, 0, 0, torsoYaw, torsoRoll);
    fkChild(out[0], _mTorsoJoint, 0, 0, 0, 0, 0, 0, wScale, 1, 1);

    // A08 / P13: Apply hScale consistently in ragdoll so head never pops in size
    const headRx = Math.max(-0.55, Math.min(0.65, (0.14 + vHeadPitch) * r));
    const headRy = Math.max(-0.65, Math.min(0.65, vHeadYaw * r));
    const headRz = s1 * 0.14 * r;
    fkChild(_mHead, _mTorsoJoint, 0, NECK_DY, 0, headRx, headRy, headRz, hScale, hScale, hScale);
    out[1].copy(_mHead);
    fkChild(out[2], _mHead, 0, hairYOff, 0, 0, 0, 0, hairSx, hairSy, hairSz);
    fkChild(out[3], _mHead, 0, hatYOff, 0, 0, 0, 0, hatSx, hatSy, hatSz);

    fkChild(_mUpperL, _mTorsoJoint, -shX, SH_DY, 0, shL, 0, shRzL);
    out[4].copy(_mUpperL);
    fkChild(_mLowerL, _mUpperL, 0, -UPPER_ARM_LEN, 0, elbL, 0, -0.06 * r);
    out[5].copy(_mLowerL);

    fkChild(_mUpperR, _mTorsoJoint, shX, SH_DY, 0, shR, 0, shRzR);
    out[6].copy(_mUpperR);
    fkChild(_mLowerR, _mUpperR, 0, -UPPER_ARM_LEN, 0, elbR, 0, 0.06 * r);
    out[7].copy(_mLowerR);

    fkChild(_mThighL, _mPelvis, -0.1, 0, 0, hipL, 0, hipRzL);
    out[8].copy(_mThighL);
    fkChild(_mShinL, _mThighL, 0, -THIGH_LEN, 0, -kneeL, 0, -hipRzL * 0.25);
    out[9].copy(_mShinL);
    fkChild(_mFootL, _mShinL, 0, -SHIN_LEN, 0, -0.18 * r, 0, 0);
    out[10].copy(_mFootL);

    fkChild(_mThighR, _mPelvis, 0.1, 0, 0, hipR, 0, hipRzR);
    out[11].copy(_mThighR);
    fkChild(_mShinR, _mThighR, 0, -THIGH_LEN, 0, -kneeR, 0, -hipRzR * 0.25);
    out[12].copy(_mShinR);
    fkChild(_mFootR, _mShinR, 0, -SHIN_LEN, 0, -0.18 * r, 0, 0);
    out[13].copy(_mFootR);

    // A01: World-up +Y clearance computed from lowest world Y across rotated part half-extents
    // so BOTH supine (-PI/2) and prone (+PI/2) ragdolls rest cleanly on the surface with zero burial.
    const ragPitch = (mod && mod.ragdollPitch != null) ? mod.ragdollPitch : -Math.PI / 2;
    const ragRoll = (mod && mod.ragdollRoll != null) ? mod.ragdollRoll : 0;
    _e.set(ragPitch, 0, ragRoll, 'YXZ');
    _mRagRot.makeRotationFromEuler(_e);
    let minWorldY = Infinity;
    const samplePartExtents = (mat, hx, y0, y1, hz) => {
      for (let sx = -1; sx <= 1; sx += 2) {
        for (let sy = 0; sy <= 1; sy++) {
          const ly = sy === 0 ? y0 : y1;
          for (let sz = -1; sz <= 1; sz += 2) {
            _vCheck.set(sx * hx, ly, sz * hz).applyMatrix4(mat).applyMatrix4(_mRagRot);
            if (_vCheck.y < minWorldY) minWorldY = _vCheck.y;
          }
        }
      }
    };
    samplePartExtents(out[0], 0.21, -0.04, 0.55, 0.13);  // torso
    samplePartExtents(out[1], 0.10, 0.06, 0.30, 0.12);   // head
    samplePartExtents(out[4], 0.06, -UPPER_ARM_LEN, 0.05, 0.06); // upper arm L
    samplePartExtents(out[5], 0.05, -0.33, 0.02, 0.05);  // lower arm L
    samplePartExtents(out[6], 0.06, -UPPER_ARM_LEN, 0.05, 0.06); // upper arm R
    samplePartExtents(out[7], 0.05, -0.33, 0.02, 0.05);  // lower arm R
    samplePartExtents(out[8], 0.09, -THIGH_LEN, 0.05, 0.09); // thigh L
    samplePartExtents(out[9], 0.07, -SHIN_LEN, 0.02, 0.07);  // shin L
    samplePartExtents(out[10], 0.06, -0.085, 0.02, 0.12);    // foot L
    samplePartExtents(out[11], 0.09, -THIGH_LEN, 0.05, 0.09); // thigh R
    samplePartExtents(out[12], 0.07, -SHIN_LEN, 0.02, 0.07);  // shin R
    samplePartExtents(out[13], 0.06, -0.085, 0.02, 0.12);     // foot R
    const dy = Number.isFinite(minWorldY) ? Math.max(0, 0.03 - minWorldY) : 0;
    if (dy > 1e-4) {
      // Transform world-up (0, +dy, 0) into body-local space via row 1 of _mRagRot (exact for all pitch/roll)
      const me = _mRagRot.elements;
      const lx = me[1] * dy;
      const ly = me[5] * dy;
      const lz = me[9] * dy;
      for (let i = 0; i < SHADOW_PART_INDEX; i++) {
        out[i].elements[12] += lx;
        out[i].elements[13] += ly;
        out[i].elements[14] += lz;
      }
    }
    out.ragdollLift = dy;
    out.crawlLift = 0;
    out[14].identity();
    return out;
  }

  out.ragdollLift = 0;
  out.crawlLift = 0;

  let bob = 0, lean = 0, torsoRoll = 0, torsoYaw = 0, shiftX = 0;
  let hipL = 0, hipR = 0, kneeL = 0, kneeR = 0, ankleL = 0, ankleR = 0;
  let shL = 0, shR = 0, elbL = 0, elbR = 0, rzL = 0.06, rzR = -0.06;
  let elbRzL = 0.03, elbRzR = -0.03;
  let effectiveHeadYaw = headYaw;
  let extraHeadPitch = 0;
  const rainShield = rain > 0 && umbrella <= 0.1 && sit < 0.3 && !counterIdle ? rain : 0;

  if (airborne) {
    bob = 0.02;
    lean = 0.14;
    torsoRoll = 0;
    hipL = 0.82;
    hipR = 0.38;
    kneeL = 1.12;
    kneeR = 0.92;
    shL = 0.62;
    shR = -0.32;
    elbL = 0.78;
    elbR = 0.68;
    rzL = 0.26;
    rzR = -0.26;
  } else if (counterIdle) {
    const breath = Math.sin(idleTime * 1.8) * 0.009;
    shiftX = Math.sin(idleTime * 0.55) * 0.02;
    torsoRoll = Math.sin(idleTime * 0.55) * 0.022;
    bob = breath;
    lean = 0.04;
    shL = 0.24 + Math.sin(idleTime * 1.1) * 0.03;
    shR = 0.24 - Math.sin(idleTime * 1.1 + 0.8) * 0.03;
    elbL = 0.82;
    elbR = 0.82;
    rzL = 0.10;
    rzR = -0.10;
    if (Math.abs(headYaw) < 0.02) {
      effectiveHeadYaw = Math.sin(idleTime * 0.45) * 0.26;
    }
  } else {
    const walkAmp = amp < 0.05 ? 0 : amp;
    const idleBlend = (1 - sit) * (amp < 0.05 ? 1 : 0);
    const hasIdleT = idleTime !== 0 && idleBlend > 0;
    const breath = hasIdleT ? Math.sin(idleTime * 1.9) * 0.008 * idleBlend : 0;
    shiftX = hasIdleT ? Math.sin(idleTime * 0.65) * 0.018 * idleBlend : 0;
    const idleRoll = hasIdleT ? Math.sin(idleTime * 0.65) * 0.024 * idleBlend : 0;
    const armIdleL = hasIdleT ? Math.sin(idleTime * 1.25 + 0.4) * 0.045 * idleBlend : 0;
    const armIdleR = hasIdleT ? Math.sin(idleTime * 1.25 + 2.1) * 0.045 * idleBlend : 0;
    // A07 / P10: Clamp head yaw to ±55 deg without robotic sinusoidal wag
    effectiveHeadYaw = Math.max(-0.96, Math.min(0.96, effectiveHeadYaw));

    const sw = Math.sin(phase);
    const cw = Math.cos(phase);
    const limpDip = limp > 0 ? Math.max(0, sw) * 0.08 * limp : 0;
    const alertTension = alertness > 0.15 && crawl <= 0.1 && sit < 0.3 ? alertness : 0;

    bob = (-0.02 + Math.abs(cw) * 0.036) * walkAmp - sit * 0.44 - limpDip + breath - stagger * 0.06 - startle * 0.08 - crouch * 0.34 - crawl * 0.56 - alertTension * 0.035;
    lean = 0.09 * walkAmp * walkAmp + postureLean * (1 - sit * 0.5) + limp * 0.14 + rain * 0.08 * walkAmp + tired * 0.10 - stagger * 0.24 + startle * 0.14 + crouch * 0.36 + crawl * 0.95 + alertTension * 0.08;
    torsoRoll = (limp > 0 ? (0.09 + sw * 0.06) * limp : 0) + idleRoll + sw * 0.032 * walkAmp * (1 - sit) + stagger * Math.sin(idleTime * 9) * 0.22;
    torsoYaw = -sw * 0.085 * walkAmp * (1 - sit);

    hipL = sw * 0.58 * walkAmp * (1 - limp * 0.45) + sit * 1.46 + stagger * 0.22 + startle * 0.22 + crouch * 1.15 + crawl * (1.2 + sw * 0.25) + alertTension * 0.08;
    hipR = -sw * 0.58 * walkAmp + sit * 1.46 - stagger * 0.18 + startle * 0.22 + crouch * 1.15 + crawl * (1.2 - sw * 0.25) + alertTension * 0.08;
    kneeL = Math.max(0, -cw) * (0.58 * walkAmp + 0.36 * walkAmp * walkAmp) * (1 - sit) * (1 - limp * 0.5) + limp * 0.22 * (1 - sit) + sit * 1.42 + stagger * 0.35 + startle * 0.38 + crouch * 1.65 + crawl * 1.75 + alertTension * 0.14;
    kneeR = Math.max(0, cw) * (0.58 * walkAmp + 0.36 * walkAmp * walkAmp) * (1 - sit) + sit * 1.42 + stagger * 0.22 + startle * 0.38 + crouch * 1.65 + crawl * 1.75 + alertTension * 0.14;

    ankleL = (Math.max(0, sw) * 0.26 - Math.max(0, -sw) * 0.34) * walkAmp * (1 - sit);
    ankleR = (Math.max(0, -sw) * 0.26 - Math.max(0, sw) * 0.34) * walkAmp * (1 - sit);

    const bagDamp = bag > 0 ? 0.35 : 1;
    const tiredDamp = 1 - tired * 0.35;
    shL = (-sw * 0.48 * walkAmp * bagDamp * tiredDamp + sit * 0.32) * (1 - limp * 0.6) + limp * 0.42 + armIdleL + alertTension * 0.18;
    shR = sw * 0.48 * walkAmp * tiredDamp + sit * 0.32 + armIdleR + alertTension * 0.18;
    elbL = (0.18 + 0.36 * walkAmp + 0.42 * walkAmp * walkAmp) * (1 - sit) * bagDamp + sit * 0.65 + limp * 0.92 + bag * 0.14 + alertTension * 0.28;
    elbR = (0.18 + 0.36 * walkAmp + 0.42 * walkAmp * walkAmp) * (1 - sit) + sit * 0.65 + alertTension * 0.28;

    rzL = 0.06 + bag * 0.08 + stagger * 0.45 + startle * 0.22 + alertTension * 0.08;
    rzR = -0.06 - stagger * 0.45 - startle * 0.22 - alertTension * 0.08;
    if (limp > 0.1) {
      rzL -= 0.18 * limp;
      elbRzL = -0.22 * limp;
    }

    if (crawl > 0.1) {
      shL = 0.85 + sw * 0.35;
      shR = 0.85 - sw * 0.35;
      elbL = 0.45;
      elbR = 0.45;
    } else if (startle > 0.05) {
      shL = shL * (1 - startle) + 0.92 * startle;
      shR = shR * (1 - startle) + 0.92 * startle;
      elbL = elbL * (1 - startle) + 1.08 * startle;
      elbR = elbR * (1 - startle) + 1.08 * startle;
    } else if (crouch > 0.05) {
      shL = shL * (1 - crouch) + 0.65 * crouch;
      shR = shR * (1 - crouch) + 0.55 * crouch;
      elbL = elbL * (1 - crouch) + 0.45 * crouch;
      elbR = elbR * (1 - crouch) + 0.55 * crouch;
      extraHeadPitch -= 0.35 * crouch;
    } else if (stagger > 0) {
      shL += stagger * 0.55;
      shR += stagger * 0.48;
      elbL += stagger * 0.35;
      elbR += stagger * 0.35;
    } else if (umbrella > 0.1) {
      shR = shR * (1 - umbrella) + 0.72 * umbrella;
      elbR = elbR * (1 - umbrella) + 0.92 * umbrella;
      rzR = rzR * (1 - umbrella) - 0.10 * umbrella;
    } else if (rainShield > 0) {
      shR = 1.55 * rainShield + shR * (1 - rainShield);
      elbR = 1.35 * rainShield + elbR * (1 - rainShield);
      rzR = -0.22 * rainShield + rzR * (1 - rainShield);
      elbRzR = 0.35 * rainShield;
    } else if (phone > 0.1) {
      shR = shR * (1 - phone) + 0.46 * phone;
      elbR = elbR * (1 - phone) + 1.18 * phone;
      rzR = rzR * (1 - phone) + 0.12 * phone;
      elbRzR = 0.24 * phone;
      extraHeadPitch -= 0.28 * phone;
    } else if (flashlight > 0.1) {
      shR = shR * (1 - flashlight) + 0.52 * flashlight;
      elbR = elbR * (1 - flashlight) + 0.85 * flashlight;
      rzR = rzR * (1 - flashlight) - 0.06 * flashlight;
    } else if (coffee > 0.1) {
      shR = shR * (1 - coffee) + 0.22 * coffee;
      elbR = elbR * (1 - coffee) + 1.05 * coffee;
    }

    if (talk > 0.05 && stagger <= 0 && startle <= 0.05) {
      const g1 = Math.sin(talkPhase * 2.6);
      const g2 = Math.cos(talkPhase * 1.9 + 0.8);
      shL += (0.28 + g1 * 0.18) * talk;
      elbL += (0.68 + g2 * 0.22) * talk;
      if (umbrella <= 0.1 && phone <= 0.1 && coffee <= 0.1) {
        shR += (0.22 - g2 * 0.16) * talk;
        elbR += (0.58 + g1 * 0.20) * talk;
      }
      extraHeadPitch += Math.sin(talkPhase * 2.1) * 0.09 * talk;
      effectiveHeadYaw += Math.sin(talkPhase * 1.15) * 0.10 * talk;
    }

    if ((guard > 0.02 || punch !== 0) && stagger <= 0 && crawl <= 0.1 && sit < 0.3) {
      // boxing stance: both fists up in front of the face, elbows in
      const g = Math.max(guard, Math.abs(punch) > 0 ? 1 : 0);
      shL = shL * (1 - g) + 1.05 * g;
      shR = shR * (1 - g) + 0.95 * g;
      elbL = elbL * (1 - g) + 1.95 * g;
      elbR = elbR * (1 - g) + 2.05 * g;
      rzL = rzL * (1 - g) + 0.22 * g;
      rzR = rzR * (1 - g) - 0.22 * g;
      lean += 0.08 * g;
      if (punch !== 0) {
        // the punching arm goes straight out at shoulder height, the body turns into it
        const e = Math.max(0, punch), back = Math.max(0, -punch);
        if (punchSide < 0) { shL += 0.5 * e - 0.3 * back; elbL = elbL * (1 - e) + 0.12 * e; rzL = rzL * (1 - e) + 0.05 * e; }
        else { shR += 0.55 * e - 0.3 * back; elbR = elbR * (1 - e) + 0.12 * e; rzR = rzR * (1 - e) - 0.05 * e; }
        torsoYaw += punchSide * (0.34 * e - 0.18 * back);
        lean += 0.1 * e;
      }
    }
  }

  const hipY = 0.94 + bob;
  const headPitch = lean * 0.5 - rainShield * 0.14 + extraHeadPitch;

  _mPelvis.makeTranslation(shiftX * 0.5, hipY, 0);
  fkChild(_mTorsoJoint, _mPelvis, 0, 0, 0, -lean, torsoYaw, torsoRoll);
  fkChild(out[0], _mTorsoJoint, 0, 0, 0, 0, 0, 0, wScale, 1, 1);

  const headLocalPitch = headPitch + lean;
  const headLocalYaw = effectiveHeadYaw - torsoYaw;
  const headLocalRoll = -torsoRoll * 0.6;
  fkChild(_mHead, _mTorsoJoint, 0, NECK_DY, 0, headLocalPitch, headLocalYaw, headLocalRoll, hScale, hScale, hScale);
  out[1].copy(_mHead);
  fkChild(out[2], _mHead, 0, hairYOff, 0, 0, 0, 0, hairSx, hairSy, hairSz);
  fkChild(out[3], _mHead, 0, hatYOff, 0, 0, 0, 0, hatSx, hatSy, hatSz);

  fkChild(_mUpperL, _mTorsoJoint, -shX, SH_DY, 0, shL + lean * 0.65, 0, rzL);
  out[4].copy(_mUpperL);
  fkChild(_mLowerL, _mUpperL, 0, -UPPER_ARM_LEN, 0, elbL, 0, elbRzL);
  out[5].copy(_mLowerL);

  fkChild(_mUpperR, _mTorsoJoint, shX, SH_DY, 0, shR + lean * 0.65, 0, rzR);
  out[6].copy(_mUpperR);
  fkChild(_mLowerR, _mUpperR, 0, -UPPER_ARM_LEN, 0, elbR, 0, elbRzR);
  out[7].copy(_mLowerR);

  const sL = hipL - kneeL;
  const fPitchL = airborne ? (sL * 0.5 - 0.35) : ((sL * 0.28 + ankleL) * (1 - sit));
  fkChild(_mThighL, _mPelvis, -0.1, 0, 0, hipL, 0, 0);
  out[8].copy(_mThighL);
  fkChild(_mShinL, _mThighL, 0, -THIGH_LEN, 0, -kneeL, 0, 0);
  out[9].copy(_mShinL);
  fkChild(_mFootL, _mShinL, 0, -SHIN_LEN, 0, fPitchL - sL, 0, 0);
  out[10].copy(_mFootL);

  const sR = hipR - kneeR;
  const fPitchR = airborne ? (sR * 0.5 - 0.25) : ((sR * 0.28 + ankleR) * (1 - sit));
  fkChild(_mThighR, _mPelvis, 0.1, 0, 0, hipR, 0, 0);
  out[11].copy(_mThighR);
  fkChild(_mShinR, _mThighR, 0, -THIGH_LEN, 0, -kneeR, 0, 0);
  out[12].copy(_mShinR);
  fkChild(_mFootR, _mShinR, 0, -SHIN_LEN, 0, fPitchR - sR, 0, 0);
  out[13].copy(_mFootR);

  // PROP-005: Analytical ground contact solver (minY) for crawl pose so hands/knees/shins/feet
  // never sink below y = 0 regardless of crawl flex angles.
  if (crawl > 0.05) {
    let minY = Infinity;
    const sampleY = (mat, lx, ly, lz) => {
      _vCheck.set(lx, ly, lz).applyMatrix4(mat);
      if (_vCheck.y < minY) minY = _vCheck.y;
    };
    sampleY(out[5], 0, -0.33, 0);
    sampleY(out[7], 0, -0.33, 0);
    sampleY(out[9], 0, 0, 0);
    sampleY(out[12], 0, 0, 0);
    sampleY(out[9], 0, -SHIN_LEN, 0);
    sampleY(out[12], 0, -SHIN_LEN, 0);
    sampleY(out[10], 0, -0.085, -0.12);
    sampleY(out[10], 0, -0.085, 0.08);
    sampleY(out[13], 0, -0.085, -0.12);
    sampleY(out[13], 0, -0.085, 0.08);
    sampleY(out[0], 0, 0.25, -0.11);
    const crawlLift = Math.max(0, -minY + 0.02);
    if (crawlLift > 1e-4) {
      for (let i = 0; i < SHADOW_PART_INDEX; i++) out[i].elements[13] += crawlLift;
    }
    out.crawlLift = crawlLift;
  }

  out[14].identity();
  return out;
}

/** The player's body: bodyGroup holds articulated limbs, shadow sits directly on root so pitching the body never tilts the shadow. */
export function createCharacterMesh(makeMat, look) {
  const root = new THREE.Group();
  root.name = 'walker';
  const bodyGroup = new THREE.Group();
  bodyGroup.name = 'walker-body';
  bodyGroup.scale.setScalar((look && look.scale) ? look.scale : 1);
  root.add(bodyGroup);
  const vId = look && look.variant != null ? look.variant : 0;
  const atlas = getCharacterTexture(vId);
  const hasLongSleeves = !!(look && (look.longSleeves || vId === 1 || vId === 3));
  const mats = {};
  const meshes = PARTS.map((P, idx) => {
    if (!mats[P.tint]) {
      const opts = { vertexColors: true, color: look && look[P.tint] != null ? look[P.tint] : 0xffffff };
      if (atlas) opts.map = atlas;
      if (P.tint === 'shadow') { delete opts.map; opts.transparent = true; opts.opacity = 0.56; opts.depthWrite = false; opts.polygonOffset = true; opts.polygonOffsetFactor = -4; opts.polygonOffsetUnits = -4; }
      mats[P.tint] = makeMat(opts);
    }
    const m = new THREE.Mesh(partGeometry(P.geo), mats[P.tint]);
    m.matrixAutoUpdate = false;
    m.name = P.name;
    if (idx === SHADOW_PART_INDEX) root.add(m);
    else bodyGroup.add(m);
    return m;
  });
  // PROP-027: Long-sleeve forearm overlays for jacket (vId 1) and hoodie (vId 3) variants
  let sleeveL = null, sleeveR = null;
  if (hasLongSleeves && mats.shirt) {
    sleeveL = new THREE.Mesh(partGeometry('armLowerLongSleeve'), mats.shirt);
    sleeveL.matrixAutoUpdate = false;
    sleeveL.name = 'armSleeveL';
    bodyGroup.add(sleeveL);
    sleeveR = new THREE.Mesh(partGeometry('armLowerLongSleeve'), mats.shirt);
    sleeveR.matrixAutoUpdate = false;
    sleeveR.name = 'armSleeveR';
    bodyGroup.add(sleeveR);
  }
  // A07: Clone head geometry for player/unique meshes so 6-state facial expression UVs can shift cleanly
  const headMesh = meshes[1];
  const headGeoClone = headMesh.geometry.clone();
  headMesh.geometry = headGeoClone;
  const headUvAttr = headGeoClone.getAttribute('uv');
  const headBaseUv = headUvAttr ? new Float32Array(headUvAttr.array) : null;
  let currentFaceExpr = FACE_EXPR.NEUTRAL;
  function applyFaceExpr(expr) {
    const idx = (expr >= 0 && expr < FACE_UV_OFFSETS.length) ? (expr | 0) : 0;
    if (idx === currentFaceExpr || !headUvAttr || !headBaseUv) return;
    currentFaceExpr = idx;
    const off = FACE_UV_OFFSETS[idx];
    const arr = headUvAttr.array;
    for (let i = 0; i < arr.length; i += 2) {
      const u = headBaseUv[i], v = headBaseUv[i + 1];
      if (u < 0.25 && v > 0.75) {
        arr[i] = u + off[0];
        arr[i + 1] = v + off[1];
      } else {
        arr[i] = u;
        arr[i + 1] = v;
      }
    }
    headUvAttr.needsUpdate = true;
  }

  // A07: Real visible player hand props — umbrella in rain + flashlight at night
  const umbMat = makeMat(atlas
    ? { vertexColors: true, map: atlas, color: (look && look.umbrella) || 0x243048 }
    : { vertexColors: true, color: (look && look.umbrella) || 0x243048 });
  const umbrellaMesh = new THREE.Mesh(partGeometry('propUmbrella'), umbMat);
  umbrellaMesh.matrixAutoUpdate = false;
  umbrellaMesh.visible = false;
  umbrellaMesh.name = 'playerUmbrella';
  bodyGroup.add(umbrellaMesh);

  const flashMat = makeMat({ vertexColors: true, color: 0xffffff });
  const flashlightMesh = new THREE.Mesh(partGeometry('propFlashlight'), flashMat);
  flashlightMesh.matrixAutoUpdate = false;
  flashlightMesh.visible = false;
  flashlightMesh.name = 'playerFlashlight';
  bodyGroup.add(flashlightMesh);

  const beamGeo = new THREE.ConeGeometry(0.65, 3.6, 8, 1, true);
  beamGeo.translate(0, 1.98, 0);
  const beamMat = new THREE.MeshBasicMaterial({
    color: 0xfff3c8, transparent: true, opacity: 0.14, depthWrite: false, side: THREE.DoubleSide,
  });
  const flashBeam = new THREE.Mesh(beamGeo, beamMat);
  flashBeam.name = 'playerFlashlightBeam';
  flashlightMesh.add(flashBeam);

  const _handPropM = new THREE.Matrix4();
  const _handPropQ = new THREE.Quaternion();
  const _handPropE = new THREE.Euler(0, 0, 0, 'YXZ');
  const _handPropP = new THREE.Vector3();
  const _handPropS = new THREE.Vector3(1, 1, 1);

  const local = PARTS.map(() => new THREE.Matrix4());
  let currentFallPitch = 0;
  const poseMod = {
    sit: 0, headYaw: 0, ragdoll: 0, ragdollSeed: 0, ragdollTime: 0,
    ragdollPitch: -Math.PI / 2, ragdollRoll: 0,
    limp: 0, stagger: 0, startle: 0, crouch: 0, crawl: 0, tired: 0, alertness: 0,
    talk: 0, talkPhase: 0, phone: 0, umbrella: 0, flashlight: 0, coffee: 0, bag: 0,
    rain: 0, airborne: false, idleTime: undefined, counterIdle: false, look,
    punch: 0, punchSide: -1, guard: 0,
  };
  return {
    root,
    bodyGroup,
    umbrellaMesh,
    flashlightMesh,
    setFaceExpr: applyFaceExpr,
    setFallPitch(rad = 0, yOffset = 0) {
      currentFallPitch = rad;
      bodyGroup.rotation.set(rad, 0, 0);
      bodyGroup.position.y = yOffset;
    },
    pose(phase, amp, mod) {
      poseMod.sit = (mod && mod.sit) || 0;
      poseMod.headYaw = (mod && (mod.headYaw != null ? mod.headYaw : mod.lookYaw)) || 0;
      poseMod.ragdoll = (mod && mod.ragdoll) || 0;
      poseMod.ragdollSeed = (mod && mod.ragdollSeed) || 0;
      poseMod.ragdollTime = (mod && mod.ragdollTime) || 0;
      poseMod.ragdollPitch = (mod && mod.ragdollPitch != null) ? mod.ragdollPitch : (currentFallPitch || -Math.PI / 2);
      poseMod.ragdollRoll = (mod && mod.ragdollRoll != null) ? mod.ragdollRoll : 0;
      poseMod.limp = (mod && mod.limp) || 0;
      poseMod.stagger = (mod && mod.stagger) || 0;
      poseMod.startle = (mod && mod.startle) || 0;
      poseMod.crouch = (mod && mod.crouch) || 0;
      poseMod.crawl = (mod && mod.crawl) || 0;
      poseMod.tired = (mod && mod.tired) || 0;
      poseMod.alertness = (mod && mod.alertness) || 0;
      poseMod.talk = (mod && mod.talk) || 0;
      poseMod.talkPhase = (mod && mod.talkPhase) || 0;
      poseMod.phone = (mod && mod.phone) || 0;
      poseMod.punch = (mod && mod.punch) || 0;
      poseMod.punchSide = (mod && mod.punchSide) || -1;
      poseMod.guard = (mod && mod.guard) || 0;
      const rainVal = (mod && (mod.rain != null ? mod.rain : mod.rainPose)) || 0;
      poseMod.rain = rainVal;
      const showUmb = !poseMod.ragdoll && poseMod.sit < 0.5 && (((mod && mod.umbrella) || 0) > 0.1 || rainVal > 0.25);
      const showFlash = !poseMod.ragdoll && !showUmb && poseMod.sit < 0.5 && ((((mod && mod.flashlight) || 0) > 0.1) || !!(mod && mod.night));
      poseMod.umbrella = showUmb ? 1 : 0;
      poseMod.flashlight = showFlash ? 1 : 0;
      poseMod.coffee = (mod && mod.coffee) || 0;
      poseMod.bag = (mod && mod.bag) || 0;
      poseMod.airborne = !!(mod && mod.airborne);
      poseMod.idleTime = mod && mod.idleTime != null ? mod.idleTime : undefined;
      poseMod.counterIdle = !!(mod && mod.counterIdle);
      poseParts(phase, amp, local, poseMod);
      for (let i = 0; i < meshes.length; i++) { meshes[i].matrix.copy(local[i]); meshes[i].matrixWorldNeedsUpdate = true; }
      if (sleeveL) { sleeveL.matrix.copy(local[5]); sleeveL.matrixWorldNeedsUpdate = true; }
      if (sleeveR) { sleeveR.matrix.copy(local[7]); sleeveR.matrixWorldNeedsUpdate = true; }

      // Update player hand props
      umbrellaMesh.visible = showUmb;
      if (showUmb) {
        _handPropE.set(-1.55, 0, 0, 'YXZ'); _handPropQ.setFromEuler(_handPropE);
        _handPropM.compose(_handPropP.set(0, -0.28, -0.02), _handPropQ, _handPropS);
        umbrellaMesh.matrix.multiplyMatrices(local[7], _handPropM);
        umbrellaMesh.matrixWorldNeedsUpdate = true;
      }
      flashlightMesh.visible = showFlash;
      if (showFlash) {
        _handPropE.set(-1.55, 0, 0, 'YXZ'); _handPropQ.setFromEuler(_handPropE);
        _handPropM.compose(_handPropP.set(0, -0.29, -0.02), _handPropQ, _handPropS);
        flashlightMesh.matrix.multiplyMatrices(local[7], _handPropM);
        flashlightMesh.matrixWorldNeedsUpdate = true;
      }

      // Update 6-state facial expression
      if (mod && mod.faceExpr != null) {
        applyFaceExpr(mod.faceExpr);
      } else if (poseMod.ragdoll > 0.2 || poseMod.stagger > 0.2) {
        applyFaceExpr(FACE_EXPR.PAIN);
      } else if (poseMod.startle > 0.15) {
        applyFaceExpr(FACE_EXPR.SURPRISE);
      } else if (poseMod.talk > 0.15) {
        applyFaceExpr(FACE_EXPR.TALK);
      } else if (poseMod.tired > 0.25 || poseMod.airborne) {
        applyFaceExpr(FACE_EXPR.EFFORT);
      } else if (poseMod.idleTime != null && (poseMod.idleTime % 4.3) > 4.16) {
        applyFaceExpr(FACE_EXPR.BLINK);
      } else {
        applyFaceExpr(FACE_EXPR.NEUTRAL);
      }
    },
    dispose() {
      for (const k in mats) mats[k].dispose();
      umbMat.dispose();
      flashMat.dispose();
      beamMat.dispose();
      beamGeo.dispose();
      headGeoClone.dispose();
    },
  };
}
