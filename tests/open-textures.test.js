import { describe, it, expect } from 'vitest';
import { generateRegion } from '../src/world/open/region.js';
import { createOpenMaterials, paintGround, paintPlainAsphalt, paintFacade, paintRoof } from '../src/world/open/materials.js';
import { buildChunk } from '../src/world/open/chunk_mesh.js';

// Owner report: the open region looked blurry and blocky up close next to the other maps.
// The other maps use 256 px tiles (~6 cm per texel); the open region must match that density.

const lum = (img, x, y) => { const i = (y * img.w + x) * 4; return img.data[i] * 0.3 + img.data[i + 1] * 0.59 + img.data[i + 2] * 0.11; };

function seamAndDetail(img) {
  let inner = 0, seamX = 0, seamY = 0, sum = 0, sum2 = 0, n = 0;
  const col = new Array(img.w - 1).fill(0);
  for (let y = 0; y < img.h; y++) {
    for (let x = 0; x < img.w - 1; x++) { const d = Math.abs(lum(img, x, y) - lum(img, x + 1, y)); inner += d; col[x] += d; }
    seamX += Math.abs(lum(img, img.w - 1, y) - lum(img, 0, y));
  }
  for (let x = 0; x < img.w; x++) seamY += Math.abs(lum(img, x, img.h - 1) - lum(img, x, 0));
  for (let y = 0; y < img.h; y++) for (let x = 0; x < img.w; x++) { const v = lum(img, x, y); sum += v; sum2 += v * v; n++; }
  const avgInner = inner / (img.h * (img.w - 1));
  // strongest internal column edge: a facade seam may match a plank gap or mullion, never exceed it
  return { seamCol: seamX / Math.max(...col), seamX: seamX / img.h / avgInner, seamY: seamY / img.w / avgInner, std: Math.sqrt(sum2 / n - (sum / n) ** 2) };
}

describe('open-region textures', () => {
  it('paves roads with the same 256 px asphalt as the other maps', () => {
    const asphalt = { isTexture: true, id: 'asphalt' };
    const mats = createOpenMaterials({ asphalt, dirt: { isTexture: true }, gridConcrete: { isTexture: true } });
    expect(mats.road.map).toBe(asphalt);
  });
  for (const [name, img] of [['ground', paintGround(256)], ['plain asphalt', paintPlainAsphalt(256)]]) {
    it(`${name}: 256 px, seamless when tiled, not a flat colour`, () => {
      expect(img.w).toBeGreaterThanOrEqual(256);
      const q = seamAndDetail(img);
      expect(q.seamX).toBeLessThan(1.6); // the wrap edge looks like any other neighbouring pixels
      expect(q.seamY).toBeLessThan(1.6);
      expect(q.std).toBeGreaterThan(4);
    });
  }
  it('draws facades and roofs at 64 px or more, tiling across bays', () => {
    for (const kind of ['glass', 'office', 'office-lit', 'house', 'metal', 'wood']) {
      const img = paintFacade(kind, 64);
      expect(img.w, kind).toBeGreaterThanOrEqual(64);
      expect(seamAndDetail(img).seamCol, kind).toBeLessThanOrEqual(1.05);
    }
    expect(paintRoof(64).w).toBeGreaterThanOrEqual(64);
  });
  it('maps paved roads with square texels', () => {
    const region = generateRegion(1234, 'high');
    const g = buildChunk(region, 0, 0, 0, createOpenMaterials(null));
    const geo = g.getObjectByName('roads').geometry;
    const p = geo.attributes.position, uv = geo.attributes.uv, idx = geo.index;
    let worst = 1;
    for (let t = 0; t < idx.count; t += 3) {
      const [a, b, c] = [idx.getX(t), idx.getX(t + 1), idx.getX(t + 2)];
      // gradients of u and v over the triangle in world x/z
      const x1 = p.getX(b) - p.getX(a), z1 = p.getZ(b) - p.getZ(a), x2 = p.getX(c) - p.getX(a), z2 = p.getZ(c) - p.getZ(a);
      const det = x1 * z2 - x2 * z1;
      if (Math.abs(det) < 1e-3) continue;
      const grad = (k) => {
        const f1 = k(b) - k(a), f2 = k(c) - k(a);
        return Math.hypot((f1 * z2 - f2 * z1) / det, (x1 * f2 - x2 * f1) / det);
      };
      const gu = grad((i) => uv.getX(i)), gv = grad((i) => uv.getY(i));
      worst = Math.max(worst, Math.max(gu, gv) / Math.min(gu, gv));
    }
    expect(worst).toBeLessThan(1.3);
  });
});
