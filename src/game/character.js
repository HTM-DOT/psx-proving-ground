import * as THREE from 'three';
import { Bucket } from '../world/open/bucket.js';

// Articulated low-poly PSX person (~1.75 m tall) with true hierarchical FK (pelvis -> torso ->
// head/hair/hat/shoulders -> upperArm -> lowerArm; pelvis -> thigh -> shin -> foot), varied
// hair/hats, ragdoll/limp/startle/crouch/crawl/rain/jump/idle poses, and 4 procedural 256x256
// NearestFilter texture atlases with 4 facial expressions and a clean vignette-free skin swatch.
// Shared by the player (separate meshes) and open-world crowds (InstancedMesh per part).
// People face -Z, like the cars.

const WHITE = [1, 1, 1];
export const THIGH_LEN = 0.44;
export const SHIN_LEN = 0.42;
export const UPPER_ARM_LEN = 0.29;

export const VARIANT_COUNT = 4;

/** PROP-19: 4 facial expressions packed into the TL 128x128 quadrant (2x2 grid of 64x64 cells). */
export const FACE_EXPR = { NEUTRAL: 0, SMILE: 1, SCARED: 2, CLOSED: 3 };
export const FACE_UV_OFFSETS = [
  [0, 0],        // 0: neutral (TL cell)
  [0.25, 0],     // 1: smiling (TR cell)
  [0, -0.25],    // 2: scared / open mouth (BL cell)
  [0.25, -0.25], // 3: eyes closed / unconscious (BR cell)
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
  const cell = half >> 1; // 64px at size=256

  // 1. TL: 2x2 Facial expression atlas (neutral, smile, scared, closed) with gentle edge shading
  const paintFaceCell = (ox, oy, expr) => {
    const F = (v) => Math.round((v * cell) / 64);
    for (let ly = 0; ly < cell; ly++) for (let lx = 0; lx < cell; lx++) {
      const nx = (lx / cell - 0.5) * 2, ny = (ly / cell - 0.5) * 2;
      // Soft shading (max -8 instead of -34) so face edges blend seamlessly with neutral UV_SKIN
      const shade = 242 - Math.min(8, (nx * nx * 5 + Math.max(0, ny) * 4)) + (hashi(ox + lx, oy + ly, 1 + vId * 17) - 0.5) * 6;
      put(ox + lx, oy + ly, shade, shade * 0.97, shade * 0.94);
    }
    // cheek warmth on variants 1 and 3 (and extra warmth when smiling)
    if (vId === 1 || vId === 3 || expr === 1) {
      const alpha = expr === 1 ? 0.36 : 0.28;
      box(ox + F(10), oy + F(34), F(11), F(6), 232, 168, 160, alpha);
      box(ox + F(43), oy + F(34), F(11), F(6), 232, 168, 160, alpha);
    }
    // eyebrows
    const browBase = vId === 2 ? 19 : vId === 1 ? 17 : 18;
    const browY = F(expr === 2 ? browBase - 3 : expr === 1 ? browBase - 1 : browBase);
    const browH = F(vId === 2 ? 4 : 3);
    box(ox + F(14), oy + browY, F(12), browH, 86, 68, 56, 0.88);
    box(ox + F(38), oy + browY, F(12), browH, 86, 68, 56, 0.88);

    // eyes
    const irisCol = vId === 1 ? [48, 84, 110] : vId === 3 ? [56, 78, 52] : [42, 46, 54];
    if (expr === 3) {
      // Closed eyes (unconscious / deceased)
      for (const ex of [F(16), F(38)]) {
        box(ox + ex, oy + F(26), F(10), F(2), 74, 58, 50, 0.90);
        box(ox + ex + F(1), oy + F(28), F(8), F(1), 146, 118, 108, 0.55);
      }
    } else {
      const eyeH = F(expr === 2 ? 8 : (vId === 3 ? 7 : 6));
      const eyeY = F(expr === 2 ? 22 : 23);
      for (const ex of [F(16), F(38)]) {
        box(ox + ex, oy + eyeY, F(10), eyeH, 246, 244, 240, 0.96);
        box(ox + ex + F(3), oy + eyeY + F(1), F(4), Math.max(1, eyeH - F(2)), irisCol[0], irisCol[1], irisCol[2], 0.98);
        box(ox + ex + F(4), oy + eyeY + F(1), F(2), F(2), 238, 242, 250, 0.88);
        box(ox + ex, oy + eyeY - F(1), F(10), F(2), 74, 58, 50, 0.82);
      }
    }

    // glasses on variant 2 (classic dark PSX frames)
    if (vId === 2) {
      for (const gx of [F(13), F(35)]) {
        box(ox + gx, oy + F(21), F(16), F(2), 46, 48, 54, 0.92);
        box(ox + gx, oy + F(29), F(16), F(2), 46, 48, 54, 0.92);
        box(ox + gx, oy + F(21), F(2), F(10), 46, 48, 54, 0.92);
        box(ox + gx + F(14), oy + F(21), F(2), F(10), 46, 48, 54, 0.92);
      }
      box(ox + F(29), oy + F(24), F(6), F(2), 46, 48, 54, 0.92);
    }

    // nose bridge & underside shadow
    box(ox + F(30), oy + F(27), F(4), F(11), 218, 198, 186, 0.55);
    box(ox + F(28), oy + F(37), F(8), F(2), 164, 134, 118, 0.72);

    // subtle stubble / mustache on variant 2
    if (vId === 2) {
      box(ox + F(21), oy + F(41), F(22), F(3), 94, 78, 68, 0.78);
      box(ox + F(18), oy + F(48), F(28), F(9), 148, 128, 118, 0.25);
    }

    // mouth per expression
    if (expr === 1) {
      // Friendly smile (chatting / happy)
      box(ox + F(20), oy + F(45), F(24), F(3), 182, 112, 108, 0.88);
      box(ox + F(18), oy + F(43), F(3), F(3), 168, 104, 100, 0.75);
      box(ox + F(43), oy + F(43), F(3), F(3), 168, 104, 100, 0.75);
      box(ox + F(24), oy + F(47), F(16), F(3), 240, 236, 228, 0.85);
    } else if (expr === 2) {
      // Scared / open mouth (panic / startle)
      box(ox + F(24), oy + F(43), F(16), F(9), 84, 42, 46, 0.95);
      box(ox + F(26), oy + F(44), F(12), F(2), 232, 226, 220, 0.75);
      box(ox + F(26), oy + F(50), F(12), F(2), 164, 92, 94, 0.80);
    } else if (expr === 3) {
      // Slack mouth (unconscious / deceased)
      box(ox + F(24), oy + F(46), F(16), F(2), 156, 108, 104, 0.75);
    } else if (vId === 1) {
      box(ox + F(22), oy + F(45), F(20), F(3), 182, 116, 110, 0.85);
      box(ox + F(20), oy + F(44), F(3), F(2), 168, 108, 102, 0.7);
      box(ox + F(41), oy + F(44), F(3), F(2), 168, 108, 102, 0.7);
      box(ox + F(25), oy + F(48), F(14), F(2), 232, 224, 218, 0.65);
    } else if (vId === 3) {
      box(ox + F(24), oy + F(44), F(16), F(4), 192, 114, 118, 0.88);
      box(ox + F(26), oy + F(48), F(12), F(2), 218, 152, 148, 0.65);
    } else {
      box(ox + F(23), oy + F(45), F(18), F(3), 178, 118, 112, 0.82);
      box(ox + F(25), oy + F(48), F(14), F(2), 212, 162, 152, 0.55);
    }
  };
  paintFaceCell(0, 0, 0);
  paintFaceCell(cell, 0, 1);
  paintFaceCell(0, cell, 2);
  paintFaceCell(cell, cell, 3);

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
    const d = Math.hypot(x - scx, y - scy) / sr;
    const v = d < 0.7 ? 24 : d < 1.0 ? 24 + (d - 0.7) * 220 : 110;
    put(x, y, v, v, v);
  }
  // PROP-19: Dedicated vignette-free 20x20 neutral skin swatch in BR clear area (u: 0.508..0.586, v: 0.164..0.242)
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

// PROP-19: UV_FACE maps to the neutral cell (TL 64x64); UV_SKIN maps to the clean vignette-free BR swatch
export const UV_FACE = [0.01, 0.76, 0.24, 0.99];
export const UV_SKIN = [0.515, 0.175, 0.575, 0.235];
const UV_SHIRT = [0.52, 0.52, 0.98, 0.98];
const UV_SLEEVE = [0.54, 0.62, 0.72, 0.88];
const UV_PANTS = [0.02, 0.16, 0.48, 0.48];
const UV_SHOE = [0.02, 0.02, 0.48, 0.14];
const UV_HAIR = [0.52, 0.26, 0.98, 0.48];

const PART_DEFS = {
  // pivots: torso at hips, head at neck, upper arms at shoulders, forearms at elbows, thighs at hips, shins at knees, shoes at ankles
  torso: (B) => {
    taper(B, 0, -0.04, 0.18, 0.172, 0.112, 0.188, 0.118, WHITE, UV_SHIRT); // pelvis/waist overlap
    taper(B, 0, 0.18, 0.55, 0.188, 0.118, 0.228, 0.130, WHITE, UV_SHIRT); // chest/shoulders
    // rounded shoulder socket caps so upper arms never show hollow gaps
    for (const s of [-1, 1]) {
      taper(B, s * 0.222, 0.44, 0.54, 0.056, 0.072, 0.046, 0.060, WHITE, UV_SLEEVE);
    }
  },
  head: (B) => {
    taper(B, 0, -0.025, 0.068, 0.054, 0.054, 0.050, 0.050, WHITE, UV_SKIN); // neck with collar overlap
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
    taper(B, 0, -UPPER_ARM_LEN, 0.040, 0.054, 0.056, 0.068, 0.068, WHITE, UV_SLEEVE);
    // rounded shoulder & elbow joint capsule caps (eliminates rotation gaps)
    taper(B, 0, 0.040, 0.066, 0.064, 0.064, 0.042, 0.042, WHITE, UV_SLEEVE);
    taper(B, 0, -UPPER_ARM_LEN - 0.032, -UPPER_ARM_LEN + 0.008, 0.044, 0.046, 0.054, 0.056, WHITE, UV_SLEEVE);
  },
  armLower: (B) => {
    taper(B, 0, 0.004, 0.040, 0.052, 0.054, 0.036, 0.038, WHITE, UV_SKIN); // elbow overlap cap
    taper(B, 0, -0.24, 0.016, 0.038, 0.042, 0.052, 0.054, WHITE, UV_SKIN); // forearm
    taper(B, 0, -0.33, -0.24, 0.034, 0.048, 0.040, 0.046, WHITE, UV_SKIN); // hand
  },
  thigh: (B) => {
    taper(B, 0, 0.042, 0.064, 0.090, 0.090, 0.066, 0.066, WHITE, UV_PANTS); // hip socket overlap cap
    taper(B, 0, -THIGH_LEN, 0.042, 0.070, 0.074, 0.096, 0.096, WHITE, UV_PANTS);
    taper(B, 0, -THIGH_LEN - 0.034, -THIGH_LEN + 0.008, 0.056, 0.060, 0.070, 0.074, WHITE, UV_PANTS); // knee cap overlap
  },
  shin: (B) => {
    taper(B, 0, 0.004, 0.044, 0.070, 0.074, 0.054, 0.058, WHITE, UV_PANTS); // knee overlap cap
    taper(B, 0, -SHIN_LEN - 0.016, 0.016, 0.054, 0.058, 0.070, 0.074, WHITE, UV_PANTS); // calf + ankle overlap
  },
  shoe: (B) => {
    taper(B, 0, -0.085, 0.022, 0.060, 0.125, 0.056, 0.080, WHITE, UV_SHOE, -0.042); // independent shoe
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
  // Simple PSX hand props anchored at local hand origin (0, -0.28, 0)
  propCoffee: (B) => {
    taper(B, 0, -0.055, 0.055, 0.030, 0.030, 0.038, 0.038, [0.95, 0.92, 0.86], UV_SLEEVE); // paper cup
    taper(B, 0, 0.055, 0.072, 0.041, 0.041, 0.039, 0.039, [0.22, 0.20, 0.19], UV_SLEEVE); // lid
    taper(B, 0, -0.015, 0.028, 0.035, 0.035, 0.037, 0.037, [0.68, 0.48, 0.30], UV_SLEEVE); // sleeve
  },
  propBag: (B) => {
    taper(B, 0, -0.34, -0.06, 0.055, 0.145, 0.048, 0.135, WHITE, UV_SLEEVE); // shopping tote / briefcase
    taper(B, 0, -0.06, 0.01, 0.014, 0.085, 0.014, 0.065, [0.28, 0.25, 0.22], UV_SLEEVE); // handle
  },
  propPhone: (B) => {
    taper(B, 0, -0.01, 0.115, 0.034, 0.008, 0.034, 0.008, [0.16, 0.18, 0.22], UV_SLEEVE); // phone body
    taper(B, 0, 0.004, 0.102, 0.028, 0.004, 0.028, 0.004, [0.72, 0.86, 1.0], UV_SLEEVE, -0.006); // lit screen
  },
  propUmbrella: (B) => {
    taper(B, 0, -0.04, 0.72, 0.012, 0.012, 0.010, 0.010, [0.25, 0.24, 0.26], UV_SLEEVE); // shaft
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
export const SHIRT = [0xb83a30, 0x2e5a9a, 0xd8d4c8, 0x3a6a3e, 0xd8a838, 0x5a3a6e, 0x2a2c30, 0x7a8a96, 0xc86a3a, 0x9ab0c4, 0x4a6a6a, 0xe0b0b8, 0x6c7c4a, 0x8e3a52, 0x3e4c5e, 0x2c4e48, 0x9e5e40, 0x56647a, 0xc8be9e, 0x78323e];
export const PANTS = [0x2a3448, 0x3a3a3c, 0x5a4a38, 0x1e1e22, 0x6a6a70, 0x2e4a6a, 0x8a7a5a, 0x463a30, 0x364438, 0x4c4048, 0x283842, 0x786c58];
export const SHOE = [0x1e1c1a, 0x3e281a, 0x6a482c, 0xd8d6ce, 0x646870, 0x242c38, 0x52261e, 0x8c8478, 0x2e3e34, 0x784434];
export const HAT = [0x24344c, 0x9a2c24, 0x2c2e32, 0x4a5e3c, 0xc89a32, 0x5c4636, 0x848a94, 0x5c2e48, 0x38586a];
export const UMBRELLA = [0x243048, 0x8e2c28, 0x2e5842, 0x32343a, 0xb88628, 0x523664, 0x346478, 0x964832];

/** A look picked deterministically from a number, with varied body build, hair, hat, shoes and texture variant. */
export function lookFor(n) {
  const h = (k) => { const v = Math.sin((n + 1) * 12.9898 + k * 78.233) * 43758.5453; return v - Math.floor(v); };
  const hairR = h(7);
  // 0 = short, 1 = long, 2 = buzz/cropped, 3 = bald
  const hairStyle = hairR < 0.42 ? 0 : hairR < 0.72 ? 1 : hairR < 0.88 ? 2 : 3;
  // ~26% wear a cap or beanie
  const hatStyle = h(8) < 0.16 ? 1 : h(8) < 0.26 ? 2 : 0;
  return {
    skin: SKIN[Math.floor(h(1) * SKIN.length)],
    hair: HAIR[Math.floor(h(2) * HAIR.length)],
    shirt: SHIRT[Math.floor(h(3) * SHIRT.length)],
    pants: PANTS[Math.floor(h(4) * PANTS.length)],
    shoe: SHOE[Math.floor(h(6) * SHOE.length)],
    hat: HAT[Math.floor(h(9) * HAT.length)],
    umbrella: UMBRELLA[Math.floor(h(12) * UMBRELLA.length)],
    bag: HAT[Math.floor(h(13) * HAT.length)],
    shadow: 0x222428,
    scale: 0.86 + h(5) * 0.26,
    widthScale: 0.85 + h(10) * 0.28,
    hairStyle,
    hatStyle,
    variant: Math.floor(h(11) * VARIANT_COUNT),
  };
}

// PROP-17: Pre-allocated zero-allocation FK Matrix4 pool (14 skeleton joints + scratch helpers)
const _e = new THREE.Euler(0, 0, 0, 'YXZ');
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);
const _vCheck = new THREE.Vector3();
const _mLocal = new THREE.Matrix4();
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
 * PROP-17 & PROP-18: Local matrix of every part computed by true hierarchical Forward Kinematics
 * (pelvis -> torso -> head/hair/hat/shoulders -> upperArm -> lowerArm; pelvis -> thigh -> shin -> foot).
 * Guarantees zero joint disconnection in any walk, run, limp, stagger, startle, crouch, or ragdoll pose.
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
  const talk = (mod && mod.talk) || 0;
  const talkPhase = (mod && mod.talkPhase) || 0;
  const phone = (mod && mod.phone) || 0;
  const umbrella = (mod && mod.umbrella) || 0;
  const coffee = (mod && mod.coffee) || 0;
  const bag = (mod && mod.bag) || 0;
  const ragdoll = (mod && mod.ragdoll) || 0;
  const ragSeed = (mod && mod.ragdollSeed) || 0;
  const ragTime = (mod && mod.ragdollTime) || 0;
  const airborne = !!(mod && mod.airborne);
  const counterIdle = !!(mod && mod.counterIdle);
  const idleTime = (mod && mod.idleTime != null) ? mod.idleTime : (amp < 0.05 ? phase : 0);
  const look = mod && mod.look;
  const wScale = look && look.widthScale ? look.widthScale : 1;
  const hairStyle = look && look.hairStyle != null ? look.hairStyle : 0;
  const hatStyle = look && look.hatStyle != null ? look.hatStyle : 0;

  // Hair & hat scale per style (zero-scale hides unused part cleanly on InstancedMesh)
  // PROP-18: Mask hair under hats (hairSy <= 0.84, hairSz <= 0.92) to eliminate cap/beanie clipping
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

  const shX = 0.245 * wScale;
  const NECK_DY = 0.55; // 1.49 - 0.94
  const SH_DY = 0.50;   // 1.44 - 0.94

  if (ragdoll > 0.01) {
    // PROP-17 & PROP-18: True hierarchical FK ragdoll with zero per-segment Z clamps;
    // ground clearance is solved by lifting the intact root by Math.max(0, -minZ).
    const r = Math.min(1, ragdoll);
    const s1 = Math.sin(ragSeed * 3.17 + 1.1);
    const s2 = Math.cos(ragSeed * 5.23 + 0.4);
    const s3 = Math.sin(ragSeed * 7.89 + 2.3);
    const settleDecay = ragTime > 0 ? Math.exp(-ragTime * 1.25) : 0;
    const twitch = ragTime > 0 ? Math.sin(ragTime * 6.8 + ragSeed * 2.3) * 0.075 * settleDecay * r : 0;

    const torsoRoll = (s1 * 0.16 + twitch * 0.35) * r;
    const torsoYaw = s2 * 0.11 * r;
    const hipY = 0.94;

    const shL = (-0.22 + s1 * 0.14 + twitch) * r;
    const shR = (-0.20 + s2 * 0.14 - twitch) * r;
    const shRzL = (0.78 + Math.abs(s2) * 0.62) * r;
    const shRzR = -(0.72 + Math.abs(s3) * 0.65) * r;
    const elbL = (0.18 + Math.abs(s1) * 0.24) * r;
    const elbR = (0.16 + Math.abs(s3) * 0.26) * r;

    const hipL = (-0.14 + s2 * 0.10 + twitch * 0.5) * r;
    const hipR = (-0.12 + s3 * 0.10 - twitch * 0.5) * r;
    const hipRzL = (0.18 + Math.abs(s1) * 0.24) * r;
    const hipRzR = -(0.16 + Math.abs(s2) * 0.26) * r;
    const kneeL = (0.28 + Math.abs(s3) * 0.48) * r;
    const kneeR = (0.22 + Math.abs(s1) * 0.52) * r;

    _mPelvis.makeTranslation(0, hipY, 0);
    fkChild(_mTorsoJoint, _mPelvis, 0, 0, 0, 0, torsoYaw, torsoRoll);
    fkChild(out[0], _mTorsoJoint, 0, 0, 0, 0, 0, 0, wScale, 1, 1);

    const headRx = 0.16 * r;
    const headRy = s3 * 0.44 * r;
    const headRz = s1 * 0.16 * r;
    fkChild(_mHead, _mTorsoJoint, 0, NECK_DY, 0, headRx, headRy, headRz);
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

    // PROP-18: Compute lowest local Z across all FK terminal points and lift root cleanly
    let minZ = 0;
    const sampleZ = (mat, lx, ly, lz) => {
      _vCheck.set(lx, ly, lz).applyMatrix4(mat);
      if (_vCheck.z < minZ) minZ = _vCheck.z;
    };
    sampleZ(out[0], 0, 0.25, -0.11);
    sampleZ(out[1], 0, 0.28, -0.10);
    sampleZ(out[5], 0, -0.33, 0);
    sampleZ(out[7], 0, -0.33, 0);
    sampleZ(out[9], 0, 0, -0.06);
    sampleZ(out[12], 0, 0, -0.06);
    sampleZ(out[10], 0, -0.08, -0.10);
    sampleZ(out[13], 0, -0.08, -0.10);
    const lift = Math.max(0, -minZ);
    if (lift > 1e-4) {
      for (let i = 0; i < SHADOW_PART_INDEX; i++) out[i].elements[14] += lift;
    }
    out.ragdollLift = lift;
    out[14].identity();
    return out;
  }

  out.ragdollLift = 0;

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
    if (hasIdleT && Math.abs(headYaw) < 0.02) {
      effectiveHeadYaw = Math.sin(idleTime * 0.42) * Math.pow(Math.max(0, Math.sin(idleTime * 0.21)), 2) * 0.28 * idleBlend;
    }

    const sw = Math.sin(phase);
    const cw = Math.cos(phase);
    const limpDip = limp > 0 ? Math.max(0, sw) * 0.08 * limp : 0;
    bob = (-0.02 + Math.abs(cw) * 0.036) * walkAmp - sit * 0.44 - limpDip + breath - stagger * 0.06 - startle * 0.08 - crouch * 0.34 - crawl * 0.56;
    lean = 0.09 * walkAmp * walkAmp + limp * 0.14 + rain * 0.08 * walkAmp + tired * 0.10 - stagger * 0.24 + startle * 0.14 + crouch * 0.36 + crawl * 0.95;
    torsoRoll = (limp > 0 ? (0.09 + sw * 0.06) * limp : 0) + idleRoll + sw * 0.032 * walkAmp * (1 - sit) + stagger * Math.sin(idleTime * 9) * 0.22;
    torsoYaw = -sw * 0.085 * walkAmp * (1 - sit);

    hipL = sw * 0.58 * walkAmp * (1 - limp * 0.45) + sit * 1.46 + stagger * 0.22 + startle * 0.22 + crouch * 1.15 + crawl * (1.2 + sw * 0.25);
    hipR = -sw * 0.58 * walkAmp + sit * 1.46 - stagger * 0.18 + startle * 0.22 + crouch * 1.15 + crawl * (1.2 - sw * 0.25);
    kneeL = Math.max(0, -cw) * (0.58 * walkAmp + 0.36 * walkAmp * walkAmp) * (1 - sit) * (1 - limp * 0.5) + limp * 0.22 * (1 - sit) + sit * 1.42 + stagger * 0.35 + startle * 0.38 + crouch * 1.65 + crawl * 1.75;
    kneeR = Math.max(0, cw) * (0.58 * walkAmp + 0.36 * walkAmp * walkAmp) * (1 - sit) + sit * 1.42 + stagger * 0.22 + startle * 0.38 + crouch * 1.65 + crawl * 1.75;

    ankleL = (Math.max(0, sw) * 0.26 - Math.max(0, -sw) * 0.34) * walkAmp * (1 - sit);
    ankleR = (Math.max(0, -sw) * 0.26 - Math.max(0, sw) * 0.34) * walkAmp * (1 - sit);

    const bagDamp = bag > 0 ? 0.35 : 1;
    const tiredDamp = 1 - tired * 0.35;
    shL = (-sw * 0.48 * walkAmp * bagDamp * tiredDamp + sit * 0.32) * (1 - limp * 0.6) + limp * 0.42 + armIdleL;
    shR = sw * 0.48 * walkAmp * tiredDamp + sit * 0.32 + armIdleR;
    elbL = (0.18 + 0.36 * walkAmp + 0.42 * walkAmp * walkAmp) * (1 - sit) * bagDamp + sit * 0.65 + limp * 0.92 + bag * 0.14;
    elbR = (0.18 + 0.36 * walkAmp + 0.42 * walkAmp * walkAmp) * (1 - sit) + sit * 0.65;

    rzL = 0.06 + bag * 0.08 + stagger * 0.45 + startle * 0.22;
    rzR = -0.06 - stagger * 0.45 - startle * 0.22;
    if (limp > 0.1) {
      // Hand guarding injured torso/shoulder
      rzL -= 0.18 * limp;
      elbRzL = -0.22 * limp;
    }

    if (crawl > 0.1) {
      shL = 0.85 + sw * 0.35;
      shR = 0.85 - sw * 0.35;
      elbL = 0.45;
      elbR = 0.45;
    } else if (startle > 0.05) {
      // PROP-05: Defensive crouch + hands raised in startle anticipation
      shL = shL * (1 - startle) + 0.92 * startle;
      shR = shR * (1 - startle) + 0.92 * startle;
      elbL = elbL * (1 - startle) + 1.08 * startle;
      elbR = elbR * (1 - startle) + 1.08 * startle;
    } else if (crouch > 0.05) {
      // PROP-08: Witness kneeling/checking on fallen victim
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
  }

  const hipY = 0.94 + bob;
  const headPitch = lean * 0.5 - rainShield * 0.14 + extraHeadPitch;

  // PROP-17: True hierarchical FK composition (pelvis -> torso -> head/hair/hat/arms; pelvis -> legs)
  _mPelvis.makeTranslation(shiftX * 0.5, hipY, 0);
  fkChild(_mTorsoJoint, _mPelvis, 0, 0, 0, -lean, torsoYaw, torsoRoll);
  fkChild(out[0], _mTorsoJoint, 0, 0, 0, 0, 0, 0, wScale, 1, 1); // torso

  // Head attached to torso neck socket; compensate torso lean/yaw/roll for natural vestibular gaze
  const headLocalPitch = headPitch + lean;
  const headLocalYaw = effectiveHeadYaw - torsoYaw;
  const headLocalRoll = -torsoRoll * 0.6;
  fkChild(_mHead, _mTorsoJoint, 0, NECK_DY, 0, headLocalPitch, headLocalYaw, headLocalRoll);
  out[1].copy(_mHead); // head
  fkChild(out[2], _mHead, 0, hairYOff, 0, 0, 0, 0, hairSx, hairSy, hairSz); // hair
  fkChild(out[3], _mHead, 0, hatYOff, 0, 0, 0, 0, hatSx, hatSy, hatSz); // hat

  // Left arm: shoulder attached to torso -> upper arm -> forearm at exact (0, -UPPER_ARM_LEN, 0)
  fkChild(_mUpperL, _mTorsoJoint, -shX, SH_DY, 0, shL + lean * 0.65, 0, rzL);
  out[4].copy(_mUpperL);
  fkChild(_mLowerL, _mUpperL, 0, -UPPER_ARM_LEN, 0, elbL, 0, elbRzL);
  out[5].copy(_mLowerL);

  // Right arm: shoulder attached to torso -> upper arm -> forearm at exact (0, -UPPER_ARM_LEN, 0)
  fkChild(_mUpperR, _mTorsoJoint, shX, SH_DY, 0, shR + lean * 0.65, 0, rzR);
  out[6].copy(_mUpperR);
  fkChild(_mLowerR, _mUpperR, 0, -UPPER_ARM_LEN, 0, elbR, 0, elbRzR);
  out[7].copy(_mLowerR);

  // Left leg: hip -> thigh -> shin at (0, -THIGH_LEN, 0) -> foot at (0, -SHIN_LEN, 0)
  const sL = hipL - kneeL;
  const fPitchL = airborne ? (sL * 0.5 - 0.35) : ((sL * 0.28 + ankleL) * (1 - sit));
  fkChild(_mThighL, _mPelvis, -0.1, 0, 0, hipL, 0, 0);
  out[8].copy(_mThighL);
  fkChild(_mShinL, _mThighL, 0, -THIGH_LEN, 0, -kneeL, 0, 0);
  out[9].copy(_mShinL);
  fkChild(_mFootL, _mShinL, 0, -SHIN_LEN, 0, fPitchL - sL, 0, 0);
  out[10].copy(_mFootL);

  // Right leg: hip -> thigh -> shin at (0, -THIGH_LEN, 0) -> foot at (0, -SHIN_LEN, 0)
  const sR = hipR - kneeR;
  const fPitchR = airborne ? (sR * 0.5 - 0.25) : ((sR * 0.28 + ankleR) * (1 - sit));
  fkChild(_mThighR, _mPelvis, 0.1, 0, 0, hipR, 0, 0);
  out[11].copy(_mThighR);
  fkChild(_mShinR, _mThighR, 0, -THIGH_LEN, 0, -kneeR, 0, 0);
  out[12].copy(_mShinR);
  fkChild(_mFootR, _mShinR, 0, -SHIN_LEN, 0, fPitchR - sR, 0, 0);
  out[13].copy(_mFootR);

  out[14].identity(); // shadow stays grounded at y=0.04 in local mesh
  return out;
}

/** The player's body: bodyGroup holds articulated limbs, shadow sits directly on root so pitching the body never tilts the shadow. */
export function createCharacterMesh(makeMat, look) {
  const root = new THREE.Group();
  root.name = 'walker';
  const bodyGroup = new THREE.Group();
  bodyGroup.name = 'walker-body';
  // PROP-20: Apply look.scale to player/keeper character mesh for parity with crowd NPCs
  bodyGroup.scale.setScalar((look && look.scale) ? look.scale : 1);
  root.add(bodyGroup);
  const atlas = getCharacterTexture(look && look.variant != null ? look.variant : 0);
  const mats = {};
  const meshes = PARTS.map((P, idx) => {
    if (!mats[P.tint]) {
      const opts = { vertexColors: true, color: look[P.tint] != null ? look[P.tint] : 0xffffff };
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
  const local = PARTS.map(() => new THREE.Matrix4());
  const poseMod = {
    sit: 0, headYaw: 0, ragdoll: 0, ragdollSeed: 0, ragdollTime: 0,
    limp: 0, stagger: 0, startle: 0, crouch: 0, crawl: 0, tired: 0,
    talk: 0, talkPhase: 0, phone: 0, umbrella: 0, coffee: 0, bag: 0,
    rain: 0, airborne: false, idleTime: undefined, counterIdle: false, look,
  };
  return {
    root,
    bodyGroup,
    /** Pitch only the articulated bodyGroup (e.g. during knockdown) while keeping the contact shadow flat on the ground. */
    setFallPitch(rad = 0, yOffset = 0) {
      bodyGroup.rotation.set(rad, 0, 0);
      bodyGroup.position.y = yOffset;
    },
    pose(phase, amp, mod) {
      // PROP-20: Forward all pose modifiers (stagger, umbrella, rainPose, tired, lookYaw, social poses)
      poseMod.sit = (mod && mod.sit) || 0;
      poseMod.headYaw = (mod && (mod.headYaw != null ? mod.headYaw : mod.lookYaw)) || 0;
      poseMod.ragdoll = (mod && mod.ragdoll) || 0;
      poseMod.ragdollSeed = (mod && mod.ragdollSeed) || 0;
      poseMod.ragdollTime = (mod && mod.ragdollTime) || 0;
      poseMod.limp = (mod && mod.limp) || 0;
      poseMod.stagger = (mod && mod.stagger) || 0;
      poseMod.startle = (mod && mod.startle) || 0;
      poseMod.crouch = (mod && mod.crouch) || 0;
      poseMod.crawl = (mod && mod.crawl) || 0;
      poseMod.tired = (mod && mod.tired) || 0;
      poseMod.talk = (mod && mod.talk) || 0;
      poseMod.talkPhase = (mod && mod.talkPhase) || 0;
      poseMod.phone = (mod && mod.phone) || 0;
      poseMod.umbrella = (mod && mod.umbrella) || 0;
      poseMod.coffee = (mod && mod.coffee) || 0;
      poseMod.bag = (mod && mod.bag) || 0;
      poseMod.rain = (mod && (mod.rain != null ? mod.rain : mod.rainPose)) || 0;
      poseMod.airborne = !!(mod && mod.airborne);
      poseMod.idleTime = mod && mod.idleTime != null ? mod.idleTime : undefined;
      poseMod.counterIdle = !!(mod && mod.counterIdle);
      poseParts(phase, amp, local, poseMod);
      for (let i = 0; i < meshes.length; i++) { meshes[i].matrix.copy(local[i]); meshes[i].matrixWorldNeedsUpdate = true; }
    },
    dispose() { for (const k in mats) mats[k].dispose(); },
  };
}
