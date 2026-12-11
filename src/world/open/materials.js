import * as THREE from 'three';
import { registry } from '../../registry.js';

// Shared materials for open-world chunks. Created once per map build; chunks never dispose them.
// Canvas textures are drawn in code (PS1 look: small, nearest-filtered); without a DOM they are skipped.

function makeMat(opts) {
  const p = registry.PSXPipeline;
  if (p && typeof p.makePSXMaterial === 'function') return p.makePSXMaterial(opts);
  return new THREE.MeshLambertMaterial(opts);
}

const own = new Set(); // textures this module drew; factory textures are shared with other maps

function canvasTex(w, h, draw, repeat) {
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  ctx.imageSmoothingEnabled = false;
  draw(ctx, w, h);
  const t = new THREE.CanvasTexture(c);
  t.magFilter = THREE.NearestFilter;
  t.minFilter = THREE.NearestMipmapNearestFilter;
  if (repeat) { t.wrapS = THREE.RepeatWrapping; t.wrapT = THREE.RepeatWrapping; }
  own.add(t);
  return t;
}

function speckle(ctx, w, h, base, spread, seed) {
  let s = seed;
  const rnd = () => ((s = (s * 1103515245 + 12345) >>> 0) / 4294967296);
  ctx.fillStyle = base; ctx.fillRect(0, 0, w, h);
  for (let i = 0; i < w * h / 3; i++) {
    const v = Math.floor((rnd() - 0.5) * spread);
    ctx.fillStyle = `rgba(${v > 0 ? 255 : 0},${v > 0 ? 255 : 0},${v > 0 ? 255 : 0},${Math.abs(v) / 255})`;
    ctx.fillRect(Math.floor(rnd() * w), Math.floor(rnd() * h), 1, 1);
  }
}

/** Window grid facade: one texture tile = one bay wide, one storey tall. */
function facade(wall, glass, frame, lit, kind) {
  return canvasTex(32, 32, (ctx, w, h) => {
    speckle(ctx, w, h, wall, 40, kind.length * 77);
    if (kind === 'glass') {
      ctx.fillStyle = glass; ctx.fillRect(1, 2, 30, 26);
      ctx.fillStyle = frame; ctx.fillRect(0, 28, 32, 4); ctx.fillRect(15, 2, 2, 26);
      ctx.fillStyle = lit; ctx.fillRect(3, 4, 6, 3);
    } else if (kind === 'house') {
      ctx.fillStyle = frame; ctx.fillRect(9, 9, 14, 14);
      ctx.fillStyle = glass; ctx.fillRect(11, 11, 10, 10);
      ctx.fillStyle = frame; ctx.fillRect(15, 11, 2, 10);
    } else if (kind === 'metal') {
      for (let x = 0; x < w; x += 4) { ctx.fillStyle = 'rgba(0,0,0,0.22)'; ctx.fillRect(x, 0, 1, h); }
    } else if (kind === 'wood') {
      for (let x = 0; x < w; x += 6) { ctx.fillStyle = 'rgba(0,0,0,0.3)'; ctx.fillRect(x, 0, 1, h); }
      ctx.fillStyle = 'rgba(255,255,255,0.5)'; ctx.fillRect(0, 0, w, 2); ctx.fillRect(0, h - 2, w, 2);
    } else {
      ctx.fillStyle = frame; ctx.fillRect(6, 7, 20, 16);
      ctx.fillStyle = glass; ctx.fillRect(8, 9, 16, 12);
      if (kind === 'office-lit') { ctx.fillStyle = lit; ctx.fillRect(8, 9, 7, 12); }
    }
  }, true);
}

/** @param {any} tf texture factory from psx_pipeline, or null in headless tests */
export function createOpenMaterials(tf) {
  const road = canvasTex(32, 64, (ctx, w, h) => {
    speckle(ctx, w, h, '#3d3f43', 50, 3);
    ctx.fillStyle = '#d8d2bc'; ctx.fillRect(1, 0, 1, h); ctx.fillRect(w - 2, 0, 1, h);
    ctx.fillStyle = '#e0b43c'; ctx.fillRect(15, 0, 2, 36);
  }, true);
  const ground = canvasTex(64, 64, (ctx, w, h) => speckle(ctx, w, h, '#c8c8c8', 90, 9), true);
  const roof = canvasTex(16, 16, (ctx, w, h) => speckle(ctx, w, h, '#5a5550', 60, 21), true);
  const vc = { vertexColors: true };
  const mats = {
    terrain: makeMat({ map: ground, ...vc }),
    road: makeMat({ map: road, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
    junction: makeMat({ map: tf && tf.asphalt ? tf.asphalt : null, color: 0xc4c4c8, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }),
    dirtRoad: makeMat({ map: tf && tf.dirt ? tf.dirt : null, color: 0xa89070, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
    glass: makeMat({ map: facade('#2a3440', '#5d7f9c', '#1a1f26', '#f2e4a8', 'glass'), ...vc }),
    office: makeMat({ map: facade('#a89a88', '#34404c', '#6e6458', '#f0d890', 'office-lit'), ...vc }),
    house: makeMat({ map: facade('#d8cdb4', '#3a4652', '#f4f0e6', '#fff', 'house'), ...vc }),
    metal: makeMat({ map: facade('#9aa0a6', '', '', '', 'metal'), ...vc }),
    wood: makeMat({ map: facade('#9a3a2a', '', '', '', 'wood'), ...vc }),
    concrete: makeMat({ map: tf && tf.gridConcrete ? tf.gridConcrete : null, ...vc }),
    roof: makeMat({ map: roof, ...vc }),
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
