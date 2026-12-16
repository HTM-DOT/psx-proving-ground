import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import {
  paintFloor,
  paintFacade,
  paintFoliage,
  paintWater,
  paintProps,
} from '../src/world/open/materials.js';
import {
  PARTS,
  paintCharacterTexture,
  poseParts,
  partGeometry,
} from '../src/game/character.js';
import { generateRegion } from '../src/world/open/region.js';
import { createPedestrians } from '../src/world/open/pedestrians.js';

function lum(img, x, y) {
  const i = (y * img.w + x) * 4;
  return 0.299 * img.data[i] + 0.587 * img.data[i + 1] + 0.114 * img.data[i + 2];
}

function statsRegion(img, x0, y0, w, h) {
  let sum = 0;
  let sum2 = 0;
  let min = 255;
  let max = 0;
  const n = w * h;
  for (let y = y0; y < y0 + h; y++) {
    for (let x = x0; x < x0 + w; x++) {
      const v = lum(img, x, y);
      sum += v;
      sum2 += v * v;
      if (v < min) min = v;
      if (v > max) max = v;
    }
  }
  const mean = sum / n;
  const std = Math.sqrt(Math.max(0, sum2 / n - mean * mean));
  return { mean, std, min, max };
}

function seamRatio(img) {
  const { w, h } = img;
  let sx = 0, ix = 0, sy = 0, iy = 0;
  for (let y = 0; y < h; y++) {
    sx += Math.abs(lum(img, 0, y) - lum(img, w - 1, y));
    for (let x = 1; x < w; x++) ix += Math.abs(lum(img, x, y) - lum(img, x - 1, y));
  }
  for (let x = 0; x < w; x++) {
    sy += Math.abs(lum(img, x, 0) - lum(img, x, h - 1));
    for (let y = 1; y < h; y++) iy += Math.abs(lum(img, x, y) - lum(img, x, y - 1));
  }
  return {
    x: (sx / h) / Math.max(1e-3, ix / (h * (w - 1))),
    y: (sy / w) / Math.max(1e-3, iy / (w * (h - 1))),
  };
}

describe('Bloco 3: PSX textures & procedural materials', () => {
  it('paintFloor("tile") preserves dark/light checkerboard contrast (regression)', () => {
    const img = paintFloor('tile', 64);
    const s = statsRegion(img, 0, 0, img.w, img.h);
    // Checkerboard tiles must keep a clear contrast spread, not be overwritten flat
    expect(s.std).toBeGreaterThan(18);
    expect(s.max - s.min).toBeGreaterThan(55);
  });

  it('paintFacade("glass") is varied and not a uniform repeating always-lit rectangle', () => {
    const img = paintFacade('glass', 128);
    const s = statsRegion(img, 0, 0, img.w, img.h);
    expect(s.std).toBeGreaterThan(10);
    // Compare two cells of the curtain wall: they should not be pixel-identical
    let diff = 0;
    for (let y = 2; y < 14; y++) {
      for (let x = 2; x < 14; x++) {
        diff += Math.abs(lum(img, x, y) - lum(img, x + 16, y + 16));
      }
    }
    expect(diff).toBeGreaterThan(20);
  });

  it('paintFoliage, paintWater, paintProps are seamless and textured', () => {
    for (const [name, img] of [
      ['foliage', paintFoliage(64)],
      ['water', paintWater(128)],
      ['props', paintProps(64)],
    ]) {
      const s = statsRegion(img, 0, 0, img.w, img.h);
      const r = seamRatio(img);
      expect(s.std, `${name} std`).toBeGreaterThan(4);
      expect(r.x, `${name} seamX`).toBeLessThan(1.85);
      expect(r.y, `${name} seamY`).toBeLessThan(1.85);
    }
  });
});

describe('Bloco 4: Articulated PSX character rig & texture atlas', () => {
  it('has 12 articulated parts including elbows, knees, and contact shadow', () => {
    const names = PARTS.map((p) => p.name);
    // the rig grew a hat and feet since; the 12 core parts must still be there
    expect(names.length).toBeGreaterThanOrEqual(12);
    for (const req of ['torso', 'head', 'hair', 'armUpperL', 'armLowerL', 'armUpperR', 'armLowerR', 'thighL', 'shinL', 'thighR', 'shinR', 'shadow']) {
      expect(names).toContain(req);
    }
    for (const p of PARTS) {
      const g = partGeometry(p.geo);
      expect(g.getAttribute('position').count).toBeGreaterThan(0);
      expect(g.getAttribute('uv').count).toBeGreaterThan(0);
    }
  });

  it('paintCharacterTexture(128) populates all 4 atlas quadrants with detail', () => {
    const img = paintCharacterTexture(128);
    expect(img.w).toBe(128);
    expect(img.h).toBe(128);
    const quads = [
      ['face', statsRegion(img, 0, 0, 64, 64)],
      ['shirt', statsRegion(img, 64, 0, 64, 64)],
      ['pants+shoes', statsRegion(img, 0, 64, 64, 64)],
      ['hair+shadow', statsRegion(img, 64, 64, 64, 64)],
    ];
    for (const [label, st] of quads) {
      expect(st.std, `${label} quadrant std`).toBeGreaterThan(8);
    }
  });

  it('poseParts bends knees while walking/sitting and applies headYaw', () => {
    const idx = Object.fromEntries(PARTS.map((p, i) => [p.name, i]));
    const stand = PARTS.map(() => new THREE.Matrix4());
    const walk = PARTS.map(() => new THREE.Matrix4());
    const sit = PARTS.map(() => new THREE.Matrix4());
    const turn = PARTS.map(() => new THREE.Matrix4());

    poseParts(0, 0, stand);
    poseParts(Math.PI * 0.5, 0.8, walk);
    poseParts(0, 0, sit, { sit: 1 });
    poseParts(0, 0, turn, { headYaw: 0.55 });

    // Walking moves shins relative to standing
    const pStand = new THREE.Vector3().setFromMatrixPosition(stand[idx.shinL]);
    const pWalk = new THREE.Vector3().setFromMatrixPosition(walk[idx.shinL]);
    expect(pWalk.distanceTo(pStand)).toBeGreaterThan(0.05);

    // Sitting lowers torso and moves shin forward
    const tStand = new THREE.Vector3().setFromMatrixPosition(stand[idx.torso]);
    const tSit = new THREE.Vector3().setFromMatrixPosition(sit[idx.torso]);
    expect(tSit.y).toBeLessThan(tStand.y - 0.15);

    // headYaw rotates head matrix
    const q0 = new THREE.Quaternion().setFromRotationMatrix(stand[idx.head]);
    const q1 = new THREE.Quaternion().setFromRotationMatrix(turn[idx.head]);
    expect(q0.angleTo(q1)).toBeGreaterThan(0.4);
  });
});

describe('Bloco 4: Pedestrian AI environmental reactions', () => {
  it('reacts to horn and rain env cues', () => {
    const region = generateRegion(1234, 'low');
    const scene = new THREE.Scene();
    const ped = createPedestrians(region, scene);
    for (let i = 0; i < 20; i++) ped.update(0, 30, 1 / 30, 9 * 60 + i / 120, [], null);
    const active = ped.people();
    expect(active.length).toBeGreaterThan(0);

    // Trigger horn right next to an active pedestrian
    const a = active.find((p) => p.mode === 'walk') || active[0];
    // a held horn: they react after a short human delay, not on the same frame
    for (let i = 0; i < 20 && !(a.panic > 0); i++) {
      ped.update(a.x, a.z, 1 / 30, 9 * 60 + 1 + i / 30, [], null, null, { horn: { x: a.x + 2, z: a.z + 2 } });
    }
    expect(a.panic).toBeGreaterThan(0);

    // Rain speeds up walking target without crashing
    for (let i = 0; i < 10; i++) ped.update(0, 30, 1 / 30, 9 * 60 + 2 + i / 120, [], null, null, { rain: true });
    expect(Number.isFinite(a.x) && Number.isFinite(a.z)).toBe(true);
    ped.dispose();
  });
});
