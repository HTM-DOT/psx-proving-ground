import * as THREE from 'three';
import { registry } from '../../registry.js';
import { valueNoise2 } from './rng.js';
import { Bucket, ROAD_LIFT } from './bucket.js';
import { ROAD_LAYER_LIFT } from './ground.js';
import { buildStreetLevel } from './street_mesh.js';
import { junctionTrimRadius, dirtRoadWeightAt } from './roads.js';
import { isEnterableBuilding, getDoorOpeningSpec } from './lots.js';
import { doorAtlasUV } from './materials.js';
import { streetscape } from './streetscape.js';
import { hypot2 } from '../../shared/math.js';

const BAYER_FALLBACK_GLSL = 'float psxBayer4x4(vec2 p){vec2 c=floor(mod(p,4.0));vec2 b0=mod(c,2.0);vec2 b1=floor(c*0.5);return (abs(b0.x-b0.y)*8.0+b0.y*4.0+abs(b1.x-b1.y)*2.0+b1.y)/16.0;}';
const NOOP_RENDER = function () {};

/**
 * PROP-079: Samples the 4 rotated footprint corners of a wide building or prop and returns
 * the required downward foundationDrop so no corner ever floats on sloped terrain.
 */
function sampleFoundationDrop(H, x, z, hx, hz, yaw, minDrop = 0.5, extra = 0.35) {
  const centerH = H(x, z);
  const c = Math.cos(yaw || 0), sn = Math.sin(yaw || 0);
  const h00 = H(x + c * hx - sn * hz, z + sn * hx + c * hz);
  const h01 = H(x + c * hx + sn * hz, z + sn * hx - c * hz);
  const h10 = H(x - c * hx - sn * hz, z - sn * hx + c * hz);
  const h11 = H(x - c * hx + sn * hz, z - sn * hx - c * hz);
  const minH = Math.min(centerH, h00, h01, h10, h11);
  return Math.max(minDrop, (centerH - minH) + extra);
}

/** A39: Patch a material once with uChunkFade 4x4 Bayer ordered dither discard.
 *  Never sets mat.needsUpdate = true mid-drive (only when prewarm = true at map init).
 */
export function ensureChunkFadeShader(mat, prewarm = false) {
  if (!mat || !mat.userData || mat.userData._chunkFadePatched) return;
  mat.userData._chunkFadePatched = true;
  if (!mat.userData.uChunkFade) mat.userData.uChunkFade = { value: 1.0 };
  const hasOwnKey = typeof mat.customProgramCacheKey === 'function'
    && mat.customProgramCacheKey !== THREE.Material.prototype.customProgramCacheKey;
  const prevKey = hasOwnKey ? mat.customProgramCacheKey.bind(mat) : null;
  const prevCompile = (typeof mat.onBeforeCompile === 'function'
    && mat.onBeforeCompile !== THREE.Material.prototype.onBeforeCompile)
    ? mat.onBeforeCompile.bind(mat) : null;
  mat.customProgramCacheKey = function () {
    return (prevKey ? prevKey() : 'mat_base') + '_psx_chunk_fade';
  };
  mat.onBeforeCompile = function (shader, renderer) {
    if (prevCompile) prevCompile(shader, renderer);
    const activeMat = this || mat;
    const uFade = (activeMat.userData && activeMat.userData.uChunkFade)
      ? activeMat.userData.uChunkFade
      : (mat.userData.uChunkFade || { value: 1.0 });
    shader.uniforms.uChunkFade = uFade;
    const bayer = (registry && registry.PSXPipeline && registry.PSXPipeline.BAYER_GLSL)
      ? registry.PSXPipeline.BAYER_GLSL
      : BAYER_FALLBACK_GLSL;
    if (shader.fragmentShader.indexOf('psxBayer4x4') < 0) {
      shader.fragmentShader = bayer + '\n' + shader.fragmentShader;
    }
    if (shader.fragmentShader.indexOf('uniform float uChunkFade;') < 0) {
      shader.fragmentShader = 'uniform float uChunkFade;\n' + shader.fragmentShader;
    }
    shader.fragmentShader = shader.fragmentShader.replace(
      'void main() {',
      'void main() {\n  if (uChunkFade < 0.999 && psxBayer4x4(gl_FragCoord.xy) >= uChunkFade) discard;'
    );
  };
  if (prewarm) mat.needsUpdate = true;
}

/** A39: Pre-patch all shared map materials before frame 0 so zero shaders ever recompile mid-drive. */
export function prewarmChunkFadeMaterials(mats) {
  if (!mats) return;
  const vals = Object.values(mats);
  for (let i = 0; i < vals.length; i++) {
    const m = vals[i];
    if (m && m.isMaterial) ensureChunkFadeShader(m, true);
  }
  mats._ensureChunkFade = ensureChunkFadeShader;
}

function _applyFadeUniform(renderer, material, val) {
  if (!material || !material.userData || !material.userData.uChunkFade) return;
  material.userData.uChunkFade.value = val;
  if (renderer && renderer.properties && renderer.state) {
    const props = renderer.properties.get(material);
    const prog = props && (props.program || props.currentProgram);
    if (prog && prog.program && typeof prog.getUniforms === 'function') {
      renderer.state.useProgram(prog.program);
      prog.getUniforms().setValue(renderer.getContext(), 'uChunkFade', val);
    }
  }
}

function _chunkFadeBeforeRender(renderer, scene, camera, geometry, material, grp) {
  const ud = this.userData;
  const prev = ud && ud._prevBeforeRender;
  if (prev && prev !== NOOP_RENDER && prev !== _chunkFadeBeforeRender) {
    prev.call(this, renderer, scene, camera, geometry, material, grp);
  }
  const st = ud && ud._chunkFadeState;
  if (st) _applyFadeUniform(renderer, material, st.value);
}

function _chunkFadeAfterRender(renderer, scene, camera, geometry, material, grp) {
  _applyFadeUniform(renderer, material, 1.0);
  const ud = this.userData;
  const prev = ud && ud._prevAfterRender;
  if (prev && prev !== NOOP_RENDER && prev !== _chunkFadeAfterRender) {
    prev.call(this, renderer, scene, camera, geometry, material, grp);
  }
}

/** A39 / C16: Zero-clone, zero-closure chunk fade using shared module-level render callbacks. */
export function beginChunkFade(group, initialFade = 0.0) {
  if (!group) return;
  if (group.userData && group.userData._chunkFade) {
    group.userData._chunkFade.value = Math.max(0, Math.min(1, initialFade));
    return;
  }
  const fadeState = { value: Math.max(0, Math.min(1, initialFade)), meshes: [] };
  group.traverse((o) => {
    if (!o.isMesh || !o.material || Array.isArray(o.material)) return;
    const mat = o.material;
    if (mat.userData && !mat.userData._chunkFadePatched) {
      // Chunk-local uncompiled materials (e.g. sign atlas) can safely patch without mid-drive needsUpdate
      ensureChunkFadeShader(mat, false);
    }
    const prevBefore = o.onBeforeRender;
    const prevAfter = o.onAfterRender;
    if (prevBefore !== _chunkFadeBeforeRender) o.userData._prevBeforeRender = prevBefore;
    if (prevAfter !== _chunkFadeAfterRender) o.userData._prevAfterRender = prevAfter;
    o.userData._chunkFadeState = fadeState;
    o.onBeforeRender = _chunkFadeBeforeRender;
    o.onAfterRender = _chunkFadeAfterRender;
    fadeState.meshes.push(o);
  });
  group.userData._chunkFade = fadeState;
}

/** PROP-101 / A39: Update chunk Bayer dither opacity [0..1]. */
export function setChunkFade(group, fadeValue) {
  if (!group || !group.userData || !group.userData._chunkFade) return;
  group.userData._chunkFade.value = Math.max(0, Math.min(1, fadeValue));
}

/** A39 / C16: Restore original mesh render callbacks once transition finishes (zero material disposal churn). */
export function finishChunkFade(group) {
  if (!group || !group.userData || !group.userData._chunkFade) return;
  const cf = group.userData._chunkFade;
  const meshes = cf.meshes;
  for (let i = 0; i < meshes.length; i++) {
    const o = meshes[i];
    if (!o || !o.userData) continue;
    o.onBeforeRender = o.userData._prevBeforeRender || NOOP_RENDER;
    o.onAfterRender = o.userData._prevAfterRender || NOOP_RENDER;
    delete o.userData._chunkFadeState;
    delete o.userData._prevBeforeRender;
    delete o.userData._prevAfterRender;
  }
  group.userData._chunkFade = null;
}

// Builds the meshes of one 256 m chunk of the open world at three levels of detail.
// Geometry is in world coordinates; materials are shared and never disposed here (except chunk-owned atlases).

const SIZE = 256;

export { Bucket, ROAD_LIFT, ROAD_LAYER_LIFT };

const tint = (col, k) => [col[0] * k, col[1] * k, col[2] * k];
// PROP-31: Base contact AO darkening (0.68..1.0 over 0..2.5 m above ground)
function aoScale(y, ground) {
  const h = y - ground;
  if (h <= 0) return 0.68;
  if (h >= 2.5) return 1.0;
  const t = h / 2.5;
  return 0.68 + 0.32 * (t * t * (3 - 2 * t));
}
const hash01 = (x, z) => { const s = Math.sin(x * 12.9898 + z * 78.233) * 43758.5453; return s - Math.floor(s); };
const WHITE = [1, 1, 1];
const CROPS = [[0.78, 0.68, 0.36], [0.42, 0.58, 0.26], [0.45, 0.34, 0.24]];
const CONTAINER = [[0.7, 0.2, 0.15], [0.18, 0.32, 0.62], [0.2, 0.5, 0.3], [0.85, 0.5, 0.15]];

const smooth01 = (e0, e1, v) => {
  const t = Math.max(0, Math.min(1, (v - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

// A32: Scratch vector for zero-alloc terrain-gradient normals on roads & junctions
const _tmpNorm = new Float32Array(3);
function sampleTerrainNormal(H, x, z, out) {
  const nx = H(x - 1, z) - H(x + 1, z);
  const nz = H(x, z - 1) - H(x, z + 1);
  const ny = 2.0;
  const invL = 1 / (Math.hypot(nx, ny, nz) || 1);
  out[0] = nx * invL;
  out[1] = ny * invL;
  out[2] = nz * invL;
  return out;
}

// B38: Module-level reusable typed scratch buffers (zero per-vertex array allocations)
const _bwOut = new Float32Array(5);
const _colOut = new Float32Array(3);

/**
 * PROP-060 / B38: Smooth 4-biome splat weights [wUrban, wSuburban, wCoastal, wRural] summing to 1.0.
 * Order matches uBiomeAtlas quadrants; wRural in .w ensures unbound aBiome (0,0,0,1) defaults safely to rural.
 */
function terrainBiomeWeights(region, x, z) {
  const base = region.terrain.sample(x, z);
  const macro = (valueNoise2(x / 64, z / 64, region.seed + 19) - 0.5) * 42;
  let wUrban = 0, wSuburban = 0;
  const settlements = region.roads.settlements;
  for (let i = 0; i < settlements.length; i++) {
    const s = settlements[i];
    const d = hypot2(x - s.x, z - s.z) + macro;
    if (s.kind === 'metro') {
      wUrban = Math.max(wUrban, 1 - smooth01(980, 1080, d));
      const inSub = smooth01(980, 1080, d) * (1 - smooth01(s.radius - 70, s.radius + 70, d));
      wSuburban = Math.max(wSuburban, inSub);
    } else if (s.kind === 'port' || s.kind === 'industry') {
      wUrban = Math.max(wUrban, 1 - smooth01(s.radius - 50, s.radius + 50, d));
    } else if (s.kind === 'village') {
      wSuburban = Math.max(wSuburban, 1 - smooth01(s.radius - 45, s.radius + 45, d));
    }
  }
  const wCoastLow = 1 - smooth01(1.8, 5.2, base + macro * 0.03);
  const wRockHigh = smooth01(105, 165, base + macro * 0.15) * 0.85;
  const wCoastal = Math.max(wCoastLow, wRockHigh);
  const rem = Math.max(0, 1 - wCoastal);
  const u = wUrban * rem;
  const sub = wSuburban * rem;
  const rural = Math.max(0, 1 - (u + sub + wCoastal));
  const invSum = 1 / (u + sub + wCoastal + rural || 1);
  _bwOut[0] = u * invSum;
  _bwOut[1] = sub * invSum;
  _bwOut[2] = wCoastal * invSum;
  _bwOut[3] = rural * invSum;
  _bwOut[4] = base;
  return _bwOut;
}

function terrainColor(region, fields, x, z) {
  const base = region.terrain.sample(x, z);
  const n = valueNoise2(x / 37, z / 37, region.seed);
  // PROP-81: Wet sand darkening band (-0.4..+0.6 m) + subtle shoreline foam edge
  if (base < -0.4) {
    const k = Math.min(1, -base / 20);
    _colOut[0] = 0.54 - 0.36 * k;
    _colOut[1] = 0.54 - 0.28 * k;
    _colOut[2] = 0.44 - 0.14 * k;
    return _colOut;
  }
  if (base < 0.6) {
    const t = (base + 0.4) / 1.0; // 0 at -0.4 m, 1 at +0.6 m
    const foam = Math.exp(-Math.pow((base - 0.04) / 0.14, 2)) * 0.22;
    _colOut[0] = 0.48 + 0.32 * t + foam;
    _colOut[1] = 0.44 + 0.30 * t + foam;
    _colOut[2] = 0.34 + 0.22 * t + foam;
    return _colOut;
  }
  if (base < 3) {
    _colOut[0] = 0.8;
    _colOut[1] = 0.74;
    _colOut[2] = 0.56;
    return _colOut;
  }
  const settlements = region.roads.settlements;
  for (let i = 0; i < settlements.length; i++) {
    const s = settlements[i];
    if (s.kind === 'metro') {
      const d = hypot2(x - s.x, z - s.z);
      if (d < 1030) {
        const g = 0.36 + 0.06 * n;
        _colOut[0] = g; _colOut[1] = g; _colOut[2] = g * 1.02;
        return _colOut;
      }
      // PROP-80: Suburban residential belt (1030..1480 m) gets lush green lawns instead of barren concrete
      if (d < s.radius) {
        const lawn = 0.88 + 0.18 * n;
        _colOut[0] = 0.27 * lawn; _colOut[1] = 0.47 * lawn; _colOut[2] = 0.21 * lawn;
        return _colOut;
      }
    } else if ((s.kind === 'port' || s.kind === 'industry') && hypot2(x - s.x, z - s.z) < s.radius) {
      const g = 0.36 + 0.06 * n;
      _colOut[0] = g; _colOut[1] = g; _colOut[2] = g * 1.02;
      return _colOut;
    } else if (s.kind === 'village' && hypot2(x - s.x, z - s.z) < s.radius) {
      const lawn = 0.90 + 0.16 * n;
      _colOut[0] = 0.29 * lawn; _colOut[1] = 0.48 * lawn; _colOut[2] = 0.22 * lawn;
      return _colOut;
    }
  }
  for (let i = 0; i < fields.length; i++) {
    const f = fields[i];
    const co = Math.cos(-f.yaw), si = Math.sin(-f.yaw), dx = x - f.x, dz = z - f.z;
    if (Math.abs(co * dx - si * dz) <= f.hx && Math.abs(si * dx + co * dz) <= f.hz) {
      const crop = CROPS[f.crop];
      const sc = 0.92 + 0.16 * n;
      _colOut[0] = crop[0] * sc;
      _colOut[1] = crop[1] * sc;
      _colOut[2] = crop[2] * sc;
      return _colOut;
    }
  }
  const dry = Math.min(1, Math.max(0, (valueNoise2(x / 150, z / 150, region.seed + 7) - 0.35) / 0.4));
  const b = 0.88 + 0.24 * n;
  let r = (0.3 + 0.2 * dry) * b;
  let g = (0.39 + 0.08 * dry) * b;
  let bl = (0.2 + 0.08 * dry) * b;
  if (base > 110) {
    const k = Math.min(1, (base - 110) / 80);
    r += (0.5 - r) * k;
    g += (0.48 - g) * k;
    bl += (0.44 - bl) * k;
  }
  if (base > 240) {
    const k = Math.min(1, (base - 240) / 40);
    r += (0.82 - r) * k;
    g += (0.82 - g) * k;
    bl += (0.82 - bl) * k;
  }
  _colOut[0] = r;
  _colOut[1] = g;
  _colOut[2] = bl;
  return _colOut;
}

function buildTerrain(region, cx, cz, lod, mats, group) {
  // PROP-47: 3-tier terrain resolution (LOD0=48x48, LOD1=32x32, LOD2=16x16)
  // PROP-57: Border skirt merged into the single terrain geometry (1 draw call/chunk)
  const n = lod === 0 ? 48 : (lod === 1 ? 32 : 16);
  const step = SIZE / n;
  const x0 = cx * SIZE, z0 = cz * SIZE;
  const H = region.ground.sampleHeight;
  const fields = [];
  for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) { const c = region.lots.get(cx + a, cz + b); if (c) fields.push(...c.fields); }
  const vn = n + 1;
  const gridVerts = vn * vn;
  const skirtVerts = n * 4 * 2;
  const totalVerts = gridVerts + skirtVerts;
  const pos = new Float32Array(totalVerts * 3);
  const nor = new Float32Array(totalVerts * 3);
  const uv = new Float32Array(totalVerts * 2);
  const col = new Float32Array(totalVerts * 3);
  const biome = new Float32Array(totalVerts * 4);
  const pn = vn + 2;
  const hp = new Float32Array(pn * pn);
  const rwFn = region.ground.roadWeightAt ? region.ground.roadWeightAt : null;
  const rwDrop = lod === 0 ? 0.06 : 0.08;
  for (let j = 0; j < pn; j++) for (let i = 0; i < pn; i++) {
    const gx = x0 + (i - 1) * step, gz = z0 + (j - 1) * step;
    let gh = H(gx, gz);
    const pw = rwFn ? rwFn(gx, gz) : 0;
    const dw = dirtRoadWeightAt(region.roads, gx, gz);
    if (pw > 0.5 || dw > 0.35) {
      gh -= (pw > 0.5 ? rwDrop : rwDrop * Math.min(1, dw));
    }
    hp[j * pn + i] = gh;
  }
  for (let j = 0; j < vn; j++) for (let i = 0; i < vn; i++) {
    const k = j * vn + i, x = x0 + i * step, z = z0 + j * step;
    const q = (j + 1) * pn + (i + 1);
    pos[k * 3] = x; pos[k * 3 + 1] = hp[q]; pos[k * 3 + 2] = z;
    const nx = hp[q - 1] - hp[q + 1], nz = hp[q - pn] - hp[q + pn], ny = 2 * step;
    const l = Math.hypot(nx, ny, nz);
    nor[k * 3] = nx / l; nor[k * 3 + 1] = ny / l; nor[k * 3 + 2] = nz / l;
    uv[k * 2] = x / 8; uv[k * 2 + 1] = z / 8;
    const c = terrainColor(region, fields, x, z);
    col[k * 3] = c[0]; col[k * 3 + 1] = c[1]; col[k * 3 + 2] = c[2];
    const bw = terrainBiomeWeights(region, x, z);
    biome[k * 4] = bw[0]; biome[k * 4 + 1] = bw[1]; biome[k * 4 + 2] = bw[2]; biome[k * 4 + 3] = bw[3];
  }
  const gridTris = n * n * 6;
  const skirtTris = n * 4 * 6;
  const idx = totalVerts <= 65535 ? new Uint16Array(gridTris + skirtTris) : new Uint32Array(gridTris + skirtTris);
  let iPtr = 0;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const a = j * vn + i, b = a + 1, c = a + vn, d = c + 1;
    idx[iPtr++] = a; idx[iPtr++] = c; idx[iPtr++] = b;
    idx[iPtr++] = b; idx[iPtr++] = c; idx[iPtr++] = d;
  }
  const skirtDrop = Math.max(6, step * 1.25);
  let vPtr = gridVerts;
  const ox = x0 + SIZE * 0.5, oz = z0 + SIZE * 0.5;
  const edges = [[0, 0, 1, 0], [n, 0, 0, 1], [n, n, -1, 0], [0, n, 0, -1]];
  for (let ei = 0; ei < 4; ei++) {
    const [si, sj, di, dj] = edges[ei];
    for (let t = 0; t < n; t++) {
      const i = si + di * t, j = sj + dj * t, i2 = i + di, j2 = j + dj;
      const va = j * vn + i, vb = j2 * vn + i2;
      const ka = va * 3, kb = vb * 3;
      const vc = vPtr++, vd = vPtr++;
      const kc = vc * 3, kd = vd * 3;
      pos[kc] = pos[kb]; pos[kc + 1] = pos[kb + 1] - skirtDrop; pos[kc + 2] = pos[kb + 2];
      pos[kd] = pos[ka]; pos[kd + 1] = pos[ka + 1] - skirtDrop; pos[kd + 2] = pos[ka + 2];
      nor[kc] = nor[kb]; nor[kc + 1] = nor[kb + 1]; nor[kc + 2] = nor[kb + 2];
      nor[kd] = nor[ka]; nor[kd + 1] = nor[ka + 1]; nor[kd + 2] = nor[ka + 2];
      uv[vc * 2] = uv[vb * 2]; uv[vc * 2 + 1] = uv[vb * 2 + 1];
      uv[vd * 2] = uv[va * 2]; uv[vd * 2 + 1] = uv[va * 2 + 1];
      col[kc] = col[kb]; col[kc + 1] = col[kb + 1]; col[kc + 2] = col[kb + 2];
      col[kd] = col[ka]; col[kd + 1] = col[ka + 1]; col[kd + 2] = col[ka + 2];
      const ba4 = va * 4, bb4 = vb * 4, bc4 = vc * 4, bd4 = vd * 4;
      biome[bc4] = biome[bb4]; biome[bc4 + 1] = biome[bb4 + 1]; biome[bc4 + 2] = biome[bb4 + 2]; biome[bc4 + 3] = biome[bb4 + 3];
      biome[bd4] = biome[ba4]; biome[bd4 + 1] = biome[ba4 + 1]; biome[bd4 + 2] = biome[ba4 + 2]; biome[bd4 + 3] = biome[ba4 + 3];
      const ux = pos[kb] - pos[ka], uy = pos[kb + 1] - pos[ka + 1], uz = pos[kb + 2] - pos[ka + 2];
      const vx = pos[kc] - pos[ka], vy = pos[kc + 1] - pos[ka + 1], vz = pos[kc + 2] - pos[ka + 2];
      const fnx = uy * vz - uz * vy, fnz = ux * vy - uy * vx;
      if (fnx * (pos[ka] - ox) + fnz * (pos[ka + 2] - oz) >= 0) {
        idx[iPtr++] = va; idx[iPtr++] = vb; idx[iPtr++] = vc;
        idx[iPtr++] = va; idx[iPtr++] = vc; idx[iPtr++] = vd;
      } else {
        idx[iPtr++] = va; idx[iPtr++] = vc; idx[iPtr++] = vb;
        idx[iPtr++] = va; idx[iPtr++] = vd; idx[iPtr++] = vc;
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setAttribute('aBiome', new THREE.BufferAttribute(biome, 4));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  g.computeBoundingSphere();
  const mesh = new THREE.Mesh(g, mats.terrain);
  mesh.name = 'terrain';
  mesh.receiveShadow = true;
  group.add(mesh);
}

function inChunk(x, z, cx, cz) { return Math.floor(x / SIZE) === cx && Math.floor(z / SIZE) === cz; }

function getRoadMeshCache(roads) {
  if (roads._meshCache) return roads._meshCache;
  const byChunk = new Map();
  const deg = new Map(), wid = new Map();
  for (let ei = 0; ei < roads.edges.length; ei++) {
    const e = roads.edges[ei];
    for (const id of [e.a, e.b]) {
      deg.set(id, (deg.get(id) || 0) + 1);
      wid.set(id, Math.max(wid.get(id) || 0, e.kind === 'dirt' ? 0 : e.width));
    }
    const pts = e.pts;
    const plen = pts.length;
    const nrmX = new Float32Array(plen);
    const nrmZ = new Float32Array(plen);
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (let i = 0; i < plen; i++) {
      const p = pts[i];
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.z < minZ) minZ = p.z;
      if (p.z > maxZ) maxZ = p.z;
      const a = pts[i > 0 ? i - 1 : 0], b = pts[i < plen - 1 ? i + 1 : plen - 1];
      const dx = b.x - a.x, dz = b.z - a.z, l = hypot2(dx, dz) || 1;
      nrmX[i] = -dz / l;
      nrmZ[i] = dx / l;
    }
    const pad = e.width * 0.5 + 2;
    const entry = { e, nrmX, nrmZ, minX: minX - pad, maxX: maxX + pad, minZ: minZ - pad, maxZ: maxZ + pad };
    const seen = new Set();
    for (let i = 1; i < plen; i++) {
      const mx = (pts[i - 1].x + pts[i].x) * 0.5, mz = (pts[i - 1].z + pts[i].z) * 0.5;
      const ck = Math.floor(mx / SIZE) + ',' + Math.floor(mz / SIZE);
      if (seen.has(ck)) continue;
      seen.add(ck);
      let arr = byChunk.get(ck);
      if (!arr) { arr = []; byChunk.set(ck, arr); }
      arr.push(entry);
    }
  }
  const junctionsByChunk = new Map();
  for (let ni = 0; ni < roads.nodes.length; ni++) {
    const nd = roads.nodes[ni];
    const d = deg.get(nd.id) || 0;
    const w = wid.get(nd.id) || 0;
    if (d < 3 || !w) continue;
    const ck = Math.floor(nd.x / SIZE) + ',' + Math.floor(nd.z / SIZE);
    let arr = junctionsByChunk.get(ck);
    if (!arr) { arr = []; junctionsByChunk.set(ck, arr); }
    arr.push({ nd, w });
  }
  const cache = { byChunk, junctionsByChunk, deg, wid };
  roads._meshCache = cache;
  return cache;
}

const _roadRowPrev = new Uint32Array(3);
const _roadRowCur = new Uint32Array(3);
const _jRing = new Uint32Array(16);

function buildRoads(region, cx, cz, lod, mats, group) {
  const H = region.ground.sampleHeight;
  const paved = Bucket.forLod(lod);
  const avenue = lod === 0 ? Bucket.forLod(lod) : null;
  const highway = lod === 0 ? Bucket.forLod(lod) : null;
  const dirt = lod < 2 ? Bucket.forLod(lod) : null;
  const junction = lod === 0 ? Bucket.forLod(lod) : null;
  // A32: Preserve analytical terrain-gradient normals on road ribbons & junction caps
  paved.setPreserveExplicitNormals(true);
  if (avenue) avenue.setPreserveExplicitNormals(true);
  if (highway) highway.setPreserveExplicitNormals(true);
  if (dirt) dirt.setPreserveExplicitNormals(true);
  if (junction) junction.setPreserveExplicitNormals(true);

  const cache = getRoadMeshCache(region.roads);
  const ck = cx + ',' + cz;
  const chunkEdges = cache.byChunk.get(ck);
  const x0 = cx * SIZE, x1 = x0 + SIZE, z0 = cz * SIZE, z1 = z0 + SIZE;
  if (chunkEdges) {
    for (let ei = 0; ei < chunkEdges.length; ei++) {
      const ce = chunkEdges[ei];
      if (ce.maxX < x0 || ce.minX > x1 || ce.maxZ < z0 || ce.minZ > z1) continue;
      const e = ce.e;
      const pts = e.pts;
      const nrmX = ce.nrmX, nrmZ = ce.nrmZ;
      const hw = e.width / 2;
      if (lod >= 2 && e.kind !== 'highway' && e.kind !== 'ring' && e.kind !== 'avenue') continue;
      const B = e.kind === 'dirt' ? dirt
        : lod >= 1 ? paved
        : (e.kind === 'highway' || e.kind === 'ring') ? highway
        : e.kind === 'avenue' ? avenue
        : paved;
      const layerLift = ROAD_LAYER_LIFT[e.kind] != null ? ROAD_LAYER_LIFT[e.kind] : ROAD_LIFT;
      let totalLen = 0;
      for (let i = 1; i < pts.length; i++) totalLen += hypot2(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
      const degA = cache.deg.get(e.a) || 0, degB = cache.deg.get(e.b) || 0;
      const trimA = (e.kind !== 'dirt' && degA >= 3) ? Math.min(totalLen * 0.45, junctionTrimRadius(cache.wid.get(e.a), e.width)) : 0;
      const trimB = (e.kind !== 'dirt' && degB >= 3) ? Math.min(totalLen * 0.45, junctionTrimRadius(cache.wid.get(e.b), e.width)) : 0;
      let dist = 0;
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1], b = pts[i];
        const len = hypot2(b.x - a.x, b.z - a.z);
        const segStart = dist, segEnd = dist + len;
        dist = segEnd;
        if (!inChunk((a.x + b.x) / 2, (a.z + b.z) / 2, cx, cz) || len < 0.01) continue;
        const d0 = Math.max(segStart, trimA);
        const d1 = Math.min(segEnd, totalLen - trimB);
        if (d1 - d0 < 0.05) continue;
        const tStart = (d0 - segStart) / len;
        const tEnd = (d1 - segStart) / len;
        const rows = lod === 0 ? Math.max(1, Math.ceil((d1 - d0) / 8)) : Math.max(4, Math.ceil((d1 - d0) / 12));
        let hasPrev = false;
        for (let r = 0; r <= rows; r++) {
          const t = tStart + (tEnd - tStart) * (r / rows);
          const x = a.x + (b.x - a.x) * t, z = a.z + (b.z - a.z) * t;
          let nx = nrmX[i - 1] + (nrmX[i] - nrmX[i - 1]) * t, nz = nrmZ[i - 1] + (nrmZ[i] - nrmZ[i - 1]) * t;
          const nl = hypot2(nx, nz) || 1; nx /= nl; nz /= nl;
          const v = (segStart + len * t) / (e.kind === 'dirt' ? 8 : e.width);
          const wu = e.kind === 'dirt' ? hw / 4 : 1;
          const lx = x + nx * hw, lz = z + nz * hw, rx = x - nx * hw, rz = z - nz * hw;

          sampleTerrainNormal(H, lx, lz, _tmpNorm);
          _roadRowCur[0] = B.v(lx, H(lx, lz) + layerLift, lz, 0, v, WHITE, _tmpNorm[0], _tmpNorm[1], _tmpNorm[2]);
          sampleTerrainNormal(H, x, z, _tmpNorm);
          _roadRowCur[1] = B.v(x, H(x, z) + layerLift, z, wu * 0.5, v, WHITE, _tmpNorm[0], _tmpNorm[1], _tmpNorm[2]);
          sampleTerrainNormal(H, rx, rz, _tmpNorm);
          _roadRowCur[2] = B.v(rx, H(rx, rz) + layerLift, rz, wu, v, WHITE, _tmpNorm[0], _tmpNorm[1], _tmpNorm[2]);

          if (hasPrev) {
            B.quad(_roadRowPrev[0], _roadRowPrev[1], _roadRowCur[1], _roadRowCur[0], 0, 1, 0);
            B.quad(_roadRowPrev[1], _roadRowPrev[2], _roadRowCur[2], _roadRowCur[1], 0, 1, 0);
          }
          _roadRowPrev[0] = _roadRowCur[0];
          _roadRowPrev[1] = _roadRowCur[1];
          _roadRowPrev[2] = _roadRowCur[2];
          hasPrev = true;
        }
      }
    }
  }
  // A32 & E17: Keep simplified junction caps at LOD1/LOD2, folding them into `paved` at distance (-1 draw call/chunk)
  const segs = lod === 0 ? 12 : (lod === 1 ? 8 : 6);
  const jBucket = lod >= 1 ? paved : junction;
  const jList = cache.junctionsByChunk.get(ck);
  if (jList) {
    for (let ji = 0; ji < jList.length; ji++) {
      const { nd, w } = jList[ji];
      if (lod >= 2 && w < 8) continue;
      const r = w * 0.68 + 1.4, y = H(nd.x, nd.z) + ROAD_LAYER_LIFT.junction;
      sampleTerrainNormal(H, nd.x, nd.z, _tmpNorm);
      // At LOD1/LOD2 (mats.road), use clean asphalt lane strip u=0.25 so road stripes don't cross junction discs
      const cu = lod >= 1 ? 0.25 : nd.x / 8;
      const c = jBucket.v(nd.x, y, nd.z, cu, nd.z / 8, WHITE, _tmpNorm[0], _tmpNorm[1], _tmpNorm[2]);
      for (let k = 0; k < segs; k++) {
        const ang = (k / segs) * Math.PI * 2, px = nd.x + Math.cos(ang) * r, pz = nd.z + Math.sin(ang) * r;
        sampleTerrainNormal(H, px, pz, _tmpNorm);
        const pu = lod >= 1 ? 0.25 : px / 8;
        _jRing[k] = jBucket.v(px, H(px, pz) + ROAD_LAYER_LIFT.junction, pz, pu, pz / 8, WHITE, _tmpNorm[0], _tmpNorm[1], _tmpNorm[2]);
      }
      for (let k = 0; k < segs; k++) jBucket.tri(c, _jRing[k], _jRing[(k + 1) % segs], 0, 1, 0);
    }
  }
  const roadLayers = lod >= 1
    ? [
      [paved, mats.road, 'roads'],
      [dirt, mats.dirtRoad, 'dirt-roads'],
    ]
    : [
      [paved, mats.road, 'roads'],
      [avenue, mats.avenueRoad || mats.road, 'avenue-roads'],
      [highway, mats.highwayRoad || mats.road, 'highway-roads'],
      [dirt, mats.dirtRoad, 'dirt-roads'],
      [junction, mats.junction, 'junctions'],
    ];
  for (let i = 0; i < roadLayers.length; i++) {
    const [B, mat, name] = roadLayers[i];
    if (!B || B.empty()) continue;
    const geo = B.geometry();
    geo.computeBoundingSphere();
    const m = new THREE.Mesh(geo, mat);
    m.name = name;
    m.receiveShadow = true;
    group.add(m);
  }
}

// family houses: siding colours (over a pale clapboard texture) and roof colours
const SIDING = [[0.97, 0.93, 0.82], [0.78, 0.87, 0.94], [0.8, 0.87, 0.72], [1.0, 1.0, 0.98], [1.0, 0.9, 0.62], [0.82, 0.82, 0.84], [0.9, 0.66, 0.56], [0.7, 0.8, 0.74]];
const ROOFS = [[0.42, 0.42, 0.47], [0.62, 0.34, 0.25], [0.38, 0.29, 0.23], [0.3, 0.35, 0.42], [0.32, 0.37, 0.28]];
const FOUNDATION = 0.35;

const KIND = {
  tower: { storey: 3.4, bay: 4 }, midrise: { storey: 3.2, bay: 4 }, house: { storey: 2.8, bay: 4 }, garage: { storey: 2.8, bay: 3.5 },
  warehouse: { storey: 4, bay: 4 }, barn: { storey: 3, bay: 3 }, shed: { storey: 3, bay: 3 }, station: { storey: 3, bay: 4 },
};

// B34: Never merge heterogeneous material keys into a single concrete mesh;
// emit 1 mesh per real material key k when totalV <= QUAD_SPLIT_VERT_THRESHOLD.
const QUAD_SPLIT_VERT_THRESHOLD = 8000;
const TREE_QUAD_SPLIT_THRESHOLD = 48;

/** A41: Pack all street signs in a chunk into ONE shared chunk-local atlas texture + ONE Bucket mesh (1 draw call). */
function buildChunkSignsAtlas(signList, H, mats, group) {
  if (!signList || signList.length === 0) return;
  const labelToIdx = new Map();
  const labels = [];
  for (let i = 0; i < signList.length; i++) {
    const lbl = String(signList[i].label || '');
    if (!labelToIdx.has(lbl)) {
      labelToIdx.set(lbl, labels.length);
      labels.push(lbl);
    }
  }
  const nLabels = labels.length;
  const cols = nLabels <= 4 ? 1 : 2;
  const rows = Math.ceil(nLabels / cols);
  const cellW = 256;
  const cellH = 64;
  const atlasW = cols * cellW;
  let atlasH = 64;
  while (atlasH < rows * cellH) atlasH <<= 1;

  let map = null;
  if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    const canvas = document.createElement('canvas');
    canvas.width = atlasW;
    canvas.height = atlasH;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = '#1f5a34';
      ctx.fillRect(0, 0, atlasW, atlasH);
      for (let i = 0; i < nLabels; i++) {
        const colIdx = i % cols;
        const rowIdx = Math.floor(i / cols);
        const ox = colIdx * cellW;
        const oy = rowIdx * cellH;
        ctx.fillStyle = '#1f5a34';
        ctx.fillRect(ox, oy, cellW, cellH);
        ctx.strokeStyle = '#f2f2ea';
        ctx.lineWidth = 4;
        ctx.strokeRect(ox + 4, oy + 4, cellW - 8, cellH - 8);
        ctx.fillStyle = '#f2f2ea';
        ctx.font = 'bold 24px "Courier New", Consolas, monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(labels[i].slice(0, 18), ox + cellW * 0.5, oy + cellH * 0.52);
      }
      map = new THREE.CanvasTexture(canvas);
      map.flipY = true;
      map.needsUpdate = true;
      map.magFilter = THREE.NearestFilter;
      map.minFilter = THREE.LinearMipmapLinearFilter;
      map.generateMipmaps = true;
    }
  }

  // E16: Use FrontSide with double-faced quads to avoid a separate DoubleSide WebGL shader program
  const matOpts = { map, color: map ? 0xffffff : 0x2a6a3c, vertexColors: true, usePhong: false, side: THREE.FrontSide };
  const signMat = (mats && typeof mats.makeLocal === 'function')
    ? mats.makeLocal(matOpts)
    : new THREE.MeshLambertMaterial({ map, color: map ? 0xffffff : 0x2a6a3c, vertexColors: true, side: THREE.FrontSide });
  ensureChunkFadeShader(signMat, false);

  const B = new Bucket(signList.length * 8, signList.length * 12);
  const hw = 3.5; // 7.0 m wide
  const hh = 0.9; // 1.8 m tall
  for (let i = 0; i < signList.length; i++) {
    const p = signList[i];
    const lblIdx = labelToIdx.get(String(p.label || '')) || 0;
    const colIdx = lblIdx % cols;
    const rowIdx = Math.floor(lblIdx / cols);
    const u0 = (colIdx * cellW + 1) / atlasW;
    const u1 = ((colIdx + 1) * cellW - 1) / atlasW;
    // flipY = true: canvas top (oy=0) maps to v=1
    const vTop = 1.0 - (rowIdx * cellH + 1) / atlasH;
    const vBot = 1.0 - ((rowIdx + 1) * cellH - 1) / atlasH;

    const y = H(p.x, p.z) + 5.2;
    const rotY = Math.atan2(-Math.cos(p.yaw), -Math.sin(p.yaw));
    // Local plane right axis (+X rotated by rotY around Y) and front normal (+Z rotated by rotY)
    const rx = Math.cos(rotY) * hw;
    const rz = -Math.sin(rotY) * hw;
    const fnx = Math.sin(rotY);
    const fnz = Math.cos(rotY);

    const v0 = B.v(p.x - rx, y - hh, p.z - rz, u0, vBot, WHITE);
    const v1 = B.v(p.x + rx, y - hh, p.z + rz, u1, vBot, WHITE);
    const v2 = B.v(p.x + rx, y + hh, p.z + rz, u1, vTop, WHITE);
    const v3 = B.v(p.x - rx, y + hh, p.z + rz, u0, vTop, WHITE);
    B.quad(v0, v1, v2, v3, fnx, 0, fnz);
    // Reversed back face for FrontSide double-faced sign panel
    const b0 = B.v(p.x + rx, y - hh, p.z + rz, u0, vBot, WHITE);
    const b1 = B.v(p.x - rx, y - hh, p.z - rz, u1, vBot, WHITE);
    const b2 = B.v(p.x - rx, y + hh, p.z - rz, u1, vTop, WHITE);
    const b3 = B.v(p.x + rx, y + hh, p.z + rz, u0, vTop, WHITE);
    B.quad(b0, b1, b2, b3, -fnx, 0, -fnz);
  }
  const mesh = new THREE.Mesh(B.geometry(), signMat);
  mesh.name = 'b-signs-atlas';
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.userData.ownMaterial = true;
  group.add(mesh);
}

function buildStructures(region, cx, cz, lod, mats, group) {
  const chunk = region.lots.get(cx, cz);
  if (!chunk) return;
  const H = region.ground.sampleHeight;

  // A32: Silhouette-preserving LOD2 proxies with aBldgSeed, pitched houses, stepped tower crowns/spires,
  // 4-leg X-strut pyramidal-cap watertowers, and jib + counterweight cranes.
  if (lod >= 2) {
    const massGlass = Bucket.forLod(2, true);
    const massOffice = Bucket.forLod(2, true);
    const massHouse = Bucket.forLod(2, true);
    const massRoof = Bucket.forLod(2, true);
    for (let bi = 0; bi < chunk.buildings.length; bi++) {
      const b = chunk.buildings[bi];
      if (b.h < 2.8 && b.kind !== 'tower' && b.kind !== 'midrise' && b.kind !== 'warehouse' && b.kind !== 'house') continue;
      const ground = H(b.x, b.z);
      const foundationDrop = sampleFoundationDrop(H, b.x, b.z, b.hx, b.hz, b.yaw, 2.0, 0.5);
      const y0 = ground - foundationDrop, y1 = ground + b.h;
      const k = hash01(b.x, b.z);
      const bSeed = hash01(b.x * 0.37, b.z * 0.73);
      const col = [0.85 + 0.15 * k, 0.85 + 0.15 * hash01(b.z, b.x), 0.85 + 0.15 * k];
      if (b.kind === 'tower') {
        const tb = k < 0.6 ? massGlass : massOffice;
        tb.setSeed(bSeed);
        tb.box(b.x, b.z, y0, y1, b.hx, b.hz, b.yaw, col, 14);
        // A32: Stepped crown + spire for tall towers (h > 42 m)
        if (b.h > 42) {
          const crownHx = b.hx * 0.72, crownHz = b.hz * 0.72;
          const crownH = Math.min(18, b.h * 0.22);
          const crownTop = y1 + crownH;
          tb.box(b.x, b.z, y1 - 0.2, crownTop, crownHx, crownHz, b.yaw, col, 14);
          if (k > 0.3) {
            massOffice.setSeed(bSeed);
            massOffice.box(b.x, b.z, crownTop, crownTop + 9.5, 0.28, 0.28, b.yaw, [0.76, 0.78, 0.80], 4);
          }
        }
      } else if (b.kind === 'house' || b.kind === 'garage') {
        const sCol = SIDING[b.pal || 0];
        const rCol = ROOFS[b.roof || 0];
        massHouse.setSeed(bSeed);
        massRoof.setSeed(bSeed);
        massHouse.box(b.x, b.z, y0, y1, b.hx, b.hz, b.yaw, sCol, 10);
        // A32: 2-slope pitched ridge prism + gable ends preserving facade/roof tint continuity
        const rise = Math.min(b.hx, b.hz) * (b.kind === 'garage' ? 0.45 : 0.62);
        const c = Math.cos(b.yaw), s = Math.sin(b.yaw);
        const rx = c * (b.hx + 0.35), rz = s * (b.hx + 0.35);
        const ox = -s * (b.hz + 0.35), oz = c * (b.hz + 0.35);
        const r0x = b.x - rx, r0z = b.z - rz, r1x = b.x + rx, r1z = b.z + rz;
        const ry = y1 + rise;
        for (let si = 0; si < 2; si++) {
          const side = si === 0 ? 1 : -1;
          const e0 = massRoof.v(r0x + ox * side, y1 - 0.15, r0z + oz * side, 0, 0, rCol);
          const e1 = massRoof.v(r1x + ox * side, y1 - 0.15, r1z + oz * side, 2, 0, rCol);
          const t1 = massRoof.v(r1x, ry, r1z, 2, 1.5, rCol);
          const t0 = massRoof.v(r0x, ry, r0z, 0, 1.5, rCol);
          massRoof.quad(e0, e1, t1, t0, ox * side, 1, oz * side);
        }
        for (let ei = 0; ei < 2; ei++) {
          const end = ei === 0 ? 1 : -1;
          const ex = c * b.hx * end, ez = s * b.hx * end;
          const g0 = massHouse.v(b.x + ex - s * b.hz, y1, b.z + ez + c * b.hz, 0, 0, sCol);
          const g1 = massHouse.v(b.x + ex + s * b.hz, y1, b.z + ez - c * b.hz, 1, 0, sCol);
          const g2 = massHouse.v(b.x + ex, ry, b.z + ez, 0.5, 0.5, sCol);
          massHouse.tri(g0, g1, g2, ex, 0, ez);
        }
      } else if (b.kind === 'warehouse') {
        massOffice.setSeed(bSeed);
        massOffice.box(b.x, b.z, y0, y1, b.hx, b.hz, b.yaw, [0.66, 0.68, 0.72], 14);
      } else {
        massOffice.setSeed(bSeed);
        massOffice.box(b.x, b.z, y0, y1, b.hx, b.hz, b.yaw, col, 14);
      }
    }
    for (let pi = 0; pi < chunk.props.length; pi++) {
      const p = chunk.props[pi];
      if (p.kind !== 'crane' && p.kind !== 'watertower' && p.kind !== 'chimney') continue;
      const y = H(p.x, p.z);
      massOffice.setSeed(hash01(p.x * 0.37, p.z * 0.73));
      if (p.kind === 'crane') {
        // A32: Crane mast + horizontal jib + counterweight house
        const drop = sampleFoundationDrop(H, p.x, p.z, 4, 4, 0, 0.6, 0.35);
        const craneCol = [0.95, 0.82, 0.25];
        massOffice.box(p.x, p.z, y - drop, y + 26, 2.0, 2.0, 0, craneCol, 8);
        massOffice.box(p.x + 6, p.z, y + 25.8, y + 28.0, 22, 1.15, 0, craneCol, 8);
        massOffice.box(p.x - 10, p.z, y + 28.0, y + 30.6, 3.8, 1.4, 0, [0.85, 0.72, 0.20], 6);
      } else if (p.kind === 'watertower') {
        // A32: 4 tapered legs + X-struts + tank + pyramidal roof cap
        const steel = [0.58, 0.62, 0.68];
        for (let li = 0; li < 4; li++) {
          const ox = (li & 1) ? 2.2 : -2.2, oz = (li & 2) ? 2.2 : -2.2;
          const lx = p.x + ox, lz = p.z + oz;
          const ly = Math.min(y, H(lx, lz)) - 0.6;
          massOffice.prism(lx, lz, ly, y + 14.5, 0.42, 4, steel, { r1: 0.26, cap: false, uv: 4.0 });
        }
        // X-struts on front & back faces
        for (let si = 0; si < 2; si++) {
          const oz = si === 0 ? -2.2 : 2.2;
          const fnz = si === 0 ? -1 : 1;
          massOffice.face([p.x - 2.1, y + 2.5, p.z + oz], [p.x - 1.75, y + 2.5, p.z + oz], [p.x + 2.1, y + 13.5, p.z + oz], [p.x + 1.75, y + 13.5, p.z + oz], [0, 0, fnz], steel, 1, 3);
          massOffice.face([p.x + 1.75, y + 2.5, p.z + oz], [p.x + 2.1, y + 2.5, p.z + oz], [p.x - 1.75, y + 13.5, p.z + oz], [p.x - 2.1, y + 13.5, p.z + oz], [0, 0, fnz], steel, 1, 3);
        }
        massOffice.box(p.x, p.z, y + 14.2, y + 20.5, 3.6, 3.6, p.yaw || 0, [0.74, 0.78, 0.82], 8);
        massRoof.setSeed(hash01(p.x * 0.37, p.z * 0.73));
        massRoof.prism(p.x, p.z, y + 20.5, y + 23.0, 5.2, 4, [0.42, 0.45, 0.50], { r1: 0.08, rot: (p.yaw || 0) + Math.PI * 0.25, uv: 4.0 });
      } else if (p.kind === 'chimney') {
        const drop = sampleFoundationDrop(H, p.x, p.z, 1.4, 1.4, p.yaw || 0, 0.8, 0.35);
        massOffice.box(p.x, p.z, y - drop, y + 24, 1.4, 1.4, p.yaw || 0, [0.68, 0.36, 0.28], 8);
      }
    }
    const lod2Layers = [
      [massGlass, mats.glass || mats.urbanMassing || mats.office, 'b-massing-glass'],
      [massOffice, mats.urbanMassing || mats.office, 'b-massing-office'],
      [massHouse, mats.house || mats.siding || mats.urbanMassing || mats.office, 'b-massing-house'],
      [massRoof, mats.shingles || mats.roof || mats.urbanMassing || mats.office, 'b-massing-roof'],
    ];
    for (let li = 0; li < lod2Layers.length; li++) {
      const [B, mat, name] = lod2Layers[li];
      if (B.empty()) continue;
      const m = new THREE.Mesh(B.geometry(), mat);
      m.name = name;
      m.receiveShadow = false;
      m.castShadow = false;
      group.add(m);
    }
    return;
  }

  // A41: Collect into 4 quadrants at LOD0 (1 at LOD1), then only split into 4 meshes when vCount > 1500
  // and merge all sparse secondary material buckets into 1 mesh per chunk!
  const midX = cx * SIZE + SIZE * 0.5;
  const midZ = cz * SIZE + SIZE * 0.5;
  const makeBucketSet = () => ({
    glass: Bucket.forLod(lod, true),
    office: Bucket.forLod(lod, true),
    house: Bucket.forLod(lod, true),
    siding: Bucket.forLod(lod, true),
    metal: Bucket.forLod(lod, true),
    wood: Bucket.forLod(lod, true),
    concrete: Bucket.forLod(lod, true),
    roof: Bucket.forLod(lod, true),
    shingles: Bucket.forLod(lod, true),
    props: Bucket.forLod(lod, true),
    gdoor: Bucket.forLod(lod, true),
    drive: Bucket.forLod(lod, true),
    winGlass: Bucket.forLod(lod, true),
  });
  const quads = lod === 0 ? [makeBucketSet(), makeBucketSet(), makeBucketSet(), makeBucketSet()] : [makeBucketSet()];
  const quadOf = lod === 0 ? (x, z) => (x >= midX ? 1 : 0) | (z >= midZ ? 2 : 0) : () => 0;
  const signList = [];
  // A22 / P34 / B07: Map building -> streetscape door via doorByBuilding so cross-chunk border buildings never misalign
  let streetscapeCache = null;
  let doorsByBuilding = null;
  if (lod === 0) {
    streetscapeCache = streetscape(region);
    if (!streetscapeCache?.doorByBuilding) {
      const sc = streetscapeCache && typeof streetscapeCache.chunk === 'function' ? streetscapeCache.chunk(cx, cz) : null;
      if (sc && sc.doors && sc.doors.length) {
        doorsByBuilding = new Map();
        for (let di = 0; di < sc.doors.length; di++) {
          const d = sc.doors[di];
          if (d.building) doorsByBuilding.set(d.building, d);
        }
      }
    }
  }

  for (let bi = 0; bi < chunk.buildings.length; bi++) {
    const b = chunk.buildings[bi];
    const B = quads[quadOf(b.x, b.z)];
    const c = Math.cos(b.yaw), s = Math.sin(b.yaw);
    const ground = H(b.x, b.z);
    const foundationDrop = sampleFoundationDrop(H, b.x, b.z, b.hx, b.hz, b.yaw, 2.0, 0.5);
    const y0 = ground - foundationDrop, y1 = ground + b.h;
    const k = hash01(b.x, b.z);
    const bSeed = hash01(b.x * 0.37, b.z * 0.73);
    const col = [0.85 + 0.15 * k, 0.85 + 0.15 * hash01(b.z, b.x), 0.85 + 0.15 * k];

    // A32: Stamp per-building seed onto all buckets touched by this building
    B.glass.setSeed(bSeed); B.office.setSeed(bSeed); B.house.setSeed(bSeed); B.siding.setSeed(bSeed);
    B.metal.setSeed(bSeed); B.wood.setSeed(bSeed); B.concrete.setSeed(bSeed); B.roof.setSeed(bSeed);
    B.shingles.setSeed(bSeed); B.props.setSeed(bSeed); B.gdoor.setSeed(bSeed); B.drive.setSeed(bSeed); B.winGlass.setSeed(bSeed);

    if (b.kind === 'silo') {
      const seg = lod === 0 ? 8 : 5;
      const baseCol = tint(col, 0.68);
      const yAo = Math.min(y1, ground + 2.5);
      for (let q = 0; q < seg; q++) {
        const a0 = (q / seg) * Math.PI * 2, a1 = ((q + 1) / seg) * Math.PI * 2;
        const p0x = b.x + Math.cos(a0) * b.hx, p0z = b.z + Math.sin(a0) * b.hx;
        const p1x = b.x + Math.cos(a1) * b.hx, p1z = b.z + Math.sin(a1) * b.hx;
        const m = B.metal;
        const nx = Math.cos((a0 + a1) / 2), nz = Math.sin((a0 + a1) / 2);
        const i0 = m.v(p0x, y0, p0z, q, 0, baseCol), i1 = m.v(p1x, y0, p1z, q + 1, 0, baseCol);
        const m0 = m.v(p0x, yAo, p0z, q, (yAo - y0) / 4, col), m1 = m.v(p1x, yAo, p1z, q + 1, (yAo - y0) / 4, col);
        const i2 = m.v(p1x, y1, p1z, q + 1, (y1 - y0) / 4, col), i3 = m.v(p0x, y1, p0z, q, (y1 - y0) / 4, col);
        m.quad(i0, i1, m1, m0, nx, 0, nz);
        m.quad(m0, m1, i2, i3, nx, 0, nz);
        const top = m.v(b.x, y1 + 3, b.z, 0.5, 1, col);
        m.tri(i3, i2, top, nx, 1, nz);
      }
      continue;
    }
    const spec = KIND[b.kind] || KIND.midrise;
    const family = b.kind === 'house' || b.kind === 'garage';
    let base = ground;
    if (family) {
      if (lod === 0 || ground - y0 > 0.15) {
        const fc = [0.46, 0.45, 0.43];
        B.concrete.box(b.x, b.z, y0, ground + FOUNDATION, b.hx + 0.06, b.hz + 0.06, b.yaw, fc, 1);
        base = ground + FOUNDATION;
      }
      col[0] = SIDING[b.pal || 0][0]; col[1] = SIDING[b.pal || 0][1]; col[2] = SIDING[b.pal || 0][2];
    } else if (ground - y0 > 0.05) {
      const pc = tint([0.62, 0.61, 0.59], 0.72);
      B.concrete.box(b.x, b.z, y0, ground, b.hx + 0.04, b.hz + 0.04, b.yaw, pc, 1);
    }
    const top = family ? ground + FOUNDATION + b.h : y1;
    let bucket = B.office;
    if (b.kind === 'tower') bucket = k < 0.6 ? B.glass : B.office;
    else if (b.kind === 'house') bucket = B.house;
    else if (b.kind === 'garage') bucket = B.siding;
    else if (b.kind === 'warehouse') bucket = B.metal;
    else if (b.kind === 'barn' || b.kind === 'shed') bucket = B.wood;
    else if (b.kind === 'station') bucket = B.concrete;
    const isAtlas = (bucket === B.glass || bucket === B.office || bucket === B.house);
    const uvScale = isAtlas ? 0.25 : 1.0;
    const vrWhole = Math.max(1, Math.round((top - base) / spec.storey));
    const baseAoCol = tint(col, aoScale(base, ground));
    const yAo = Math.min(top, ground + 2.5);
    const splitAo = (yAo > base + 0.25 && yAo < top - 0.5);
    const corners = [[1, 1], [1, -1], [-1, -1], [-1, 1]].map(([u, v]) => [b.x + c * u * b.hx - s * v * b.hz, b.z + s * u * b.hx + c * v * b.hz]);
    const carveFront = (lod === 0 && isEnterableBuilding(b));
    const frontNx = -s * (b.f || 1), frontNz = c * (b.f || 1);
    const doorRec = carveFront ? (streetscapeCache?.doorByBuilding?.get(b) ?? (doorsByBuilding ? doorsByBuilding.get(b) : null)) : null;
    const doorSpec = carveFront ? getDoorOpeningSpec(b, doorRec ? doorRec.u : 0) : null;
    for (let q = 0; q < 4; q++) {
      const [ax, az] = corners[q], [bx, bz] = corners[(q + 1) % 4];
      const faceLen = hypot2(bx - ax, bz - az) || 1;
      const ur = Math.max(1, Math.round(faceLen / spec.bay)) * uvScale;
      const vr = vrWhole * uvScale;
      const nx = (ax + bx) / 2 - b.x, nz = (az + bz) / 2 - b.z;
      const nLen = hypot2(nx, nz) || 1;
      const isFrontFace = carveFront && ((nx / nLen) * frontNx + (nz / nLen) * frontNz > 0.72);
      if (isFrontFace && doorSpec) {
        // Split front facade around real walk-in doorway + transparent glass shopfront/house windows
        const tx = (bx - ax) / faceLen, tz = (bz - az) / faceLen;
        const fnx = nx / nLen, fnz = nz / nLen;
        // Project building-local doorSpec.u (along (c, s)) onto face tangent (tx, tz)
        const dirSign = (tx * c + tz * s) >= 0 ? 1 : -1;
        const centerS = faceLen * 0.5 + doorSpec.u * dirSign;
        const dL = Math.max(0.22, centerS - doorSpec.halfW);
        const dR = Math.min(faceLen - 0.22, centerS + doorSpec.halfW);
        const yDoorTop = Math.min(top - 0.12, base + doorSpec.height);
        const sillH = doorSpec.isGarage ? 0.0 : (doorSpec.isHouse ? 0.92 : 0.70);
        const ySill = Math.min(yDoorTop - 0.35, base + sillH);
        const yWinTop = Math.min(yDoorTop, base + (doorSpec.isHouse ? 2.15 : 2.38));
        const totalH = Math.max(0.01, top - base);
        const emitPanel = (s0, s1, ya, yb, target = bucket, outOff = 0, pCol = null) => {
          if (s1 - s0 < 0.04 || yb - ya < 0.04) return;
          const x0p = ax + tx * s0 + fnx * outOff, z0p = az + tz * s0 + fnz * outOff;
          const x1p = ax + tx * s1 + fnx * outOff, z1p = az + tz * s1 + fnz * outOff;
          const u0p = (s0 / faceLen) * ur, u1p = (s1 / faceLen) * ur;
          const v0p = ((ya - base) / totalH) * vr, v1p = ((yb - base) / totalH) * vr;
          const cBot = pCol || tint(col, aoScale(ya, ground));
          const cTop = pCol || tint(col, aoScale(yb, ground));
          const i0 = target.v(x0p, ya, z0p, u0p, v0p, cBot);
          const i1 = target.v(x1p, ya, z1p, u1p, v0p, cBot);
          const i2 = target.v(x1p, yb, z1p, u1p, v1p, cTop);
          const i3 = target.v(x0p, yb, z0p, u0p, v1p, cTop);
          target.quad(i0, i1, i2, i3, nx, 0, nz);
        };
        const emitFlank = (sA, sB) => {
          const span = sB - sA;
          if (span < 0.04) return;
          if (!doorSpec.isGarage && span > 1.1) {
            const pier = Math.min(0.42, span * 0.2);
            const w0 = sA + pier, w1 = sB - pier;
            emitPanel(sA, w0, base, yDoorTop);
            emitPanel(w1, sB, base, yDoorTop);
            emitPanel(w0, w1, base, ySill);
            emitPanel(w0, w1, yWinTop, yDoorTop);
            // Transparent glass pane inset -0.025 m so zero Z-fighting with facade
            emitPanel(w0, w1, ySill, yWinTop, B.winGlass, -0.025, [0.82, 0.90, 0.96]);
          } else {
            emitPanel(sA, sB, base, yDoorTop);
          }
        };
        emitFlank(0, dL);
        emitFlank(dR, faceLen);
        // Lintel + upper storeys spanning full width above doorway
        emitPanel(0, faceLen, yDoorTop, top);
        // A31 / P58: Door jamb trim at distinct +0.025 m offset
        const trimCol = [0.22, 0.20, 0.19];
        emitPanel(Math.max(0, dL - 0.10), dL, base, yDoorTop, B.props, 0.025, trimCol);
        emitPanel(dR, Math.min(faceLen, dR + 0.10), base, yDoorTop, B.props, 0.025, trimCol);
        emitPanel(Math.max(0, dL - 0.10), Math.min(faceLen, dR + 0.10), yDoorTop, Math.min(top, yDoorTop + 0.14), B.props, 0.025, trimCol);
      } else if (splitAo) {
        const vMid = vr * ((yAo - base) / Math.max(0.01, top - base));
        const i0 = bucket.v(ax, base, az, 0, 0, baseAoCol), i1 = bucket.v(bx, base, bz, ur, 0, baseAoCol);
        const m1 = bucket.v(bx, yAo, bz, ur, vMid, col), m0 = bucket.v(ax, yAo, az, 0, vMid, col);
        const i2 = bucket.v(bx, top, bz, ur, vr, col), i3 = bucket.v(ax, top, az, 0, vr, col);
        bucket.quad(i0, i1, m1, m0, nx, 0, nz);
        bucket.quad(m0, m1, i2, i3, nx, 0, nz);
      } else {
        const topCol = tint(col, aoScale(top, ground));
        const i0 = bucket.v(ax, base, az, 0, 0, baseAoCol), i1 = bucket.v(bx, base, bz, ur, 0, baseAoCol);
        const i2 = bucket.v(bx, top, bz, ur, vr, topCol), i3 = bucket.v(ax, top, az, 0, vr, topCol);
        bucket.quad(i0, i1, i2, i3, nx, 0, nz);
      }
    }
    const pitched = family || b.kind === 'barn' || b.kind === 'shed';
    const roofCol = b.kind === 'barn' ? [0.75, 0.3, 0.25] : family ? ROOFS[b.roof || 0] : [0.9, 0.9, 0.9];
    if (pitched) {
      const rise = Math.min(b.hx, b.hz) * (b.kind === 'garage' ? 0.45 : 0.62);
      const y1p = top;
      const rx = c * (b.hx + 0.4), rz = s * (b.hx + 0.4);
      const ox = -s * (b.hz + 0.4), oz = c * (b.hz + 0.4);
      const r0 = [b.x - rx, y1p + rise, b.z - rz], r1 = [b.x + rx, y1p + rise, b.z + rz];
      const R = B.shingles;
      const uRoof = (2 * (b.hx + 0.4)) / 3.0;
      const vRoof = hypot2(b.hz + 0.4, rise) / 3.0;
      for (const side of [1, -1]) {
        const e0 = R.v(b.x - rx + ox * side, y1p - 0.2, b.z - rz + oz * side, 0, 0, roofCol);
        const e1 = R.v(b.x + rx + ox * side, y1p - 0.2, b.z + rz + oz * side, uRoof, 0, roofCol);
        const t1 = R.v(r1[0], r1[1], r1[2], uRoof, vRoof, roofCol);
        const t0 = R.v(r0[0], r0[1], r0[2], 0, vRoof, roofCol);
        R.quad(e0, e1, t1, t0, ox * side, 1, oz * side);
      }
      const gBucket = b.kind === 'house' ? B.siding : bucket;
      const uGable = (2 * b.hz) / spec.bay;
      const vGable = rise / spec.storey;
      for (const end of [1, -1]) {
        const ex = c * b.hx * end, ez = s * b.hx * end;
        const g0 = gBucket.v(b.x + ex + -s * b.hz, y1p, b.z + ez + c * b.hz, 0, 0, col);
        const g1 = gBucket.v(b.x + ex + s * b.hz, y1p, b.z + ez - c * b.hz, uGable, 0, col);
        const g2 = gBucket.v(b.x + ex, y1p + rise, b.z + ez, uGable * 0.5, vGable, col);
        gBucket.tri(g0, g1, g2, ex, 0, ez);
      }
      if (lod === 0 && b.kind === 'house' && b.chimney) {
        const cu = b.hx * 0.62 * (k < 0.5 ? -1 : 1), cv = b.hz * 0.3;
        B.props.box(b.x + c * cu - s * cv, b.z + s * cu + c * cv, top + rise * 0.4, top + rise + 0.9, 0.32, 0.4, b.yaw, [0.62, 0.32, 0.24], 0.5);
      }
      if (lod === 0 && b.kind === 'garage') {
        const nx = -s * b.f, nz = c * b.f, fx = b.x + nx * (b.hz + 0.045), fz = b.z + nz * (b.hz + 0.045);
        const P = (u, out, y) => [fx + c * u + nx * out, y, fz + s * u + nz * out];
        if (!carveFront) {
          const uv = doorAtlasUV('garage', Math.floor(bSeed * 997));
          const p0 = P(-1.35, 0, ground), p1 = P(1.35, 0, ground), p2 = P(1.35, 0, ground + 2.2), p3 = P(-1.35, 0, ground + 2.2);
          const v0 = B.gdoor.v(p0[0], p0[1], p0[2], uv.u0, uv.v0, WHITE);
          const v1 = B.gdoor.v(p1[0], p1[1], p1[2], uv.u1, uv.v0, WHITE);
          const v2 = B.gdoor.v(p2[0], p2[1], p2[2], uv.u1, uv.v1, WHITE);
          const v3 = B.gdoor.v(p3[0], p3[1], p3[2], uv.u0, uv.v1, WHITE);
          B.gdoor.quad(v0, v1, v2, v3, nx, 0, nz);
        }
        const dSegs = 6;
        const dCol = [0.8, 0.79, 0.76], dEdge = [0.64, 0.63, 0.60];
        // A29 / P51: Align driveway span to actual setback minus sidewalk width and use ROAD_LAYER_LIFT.DRIVEWAY
        const driveLen = Math.max(2.2, (b.setback != null ? b.setback : 7.5) - 2.35);
        let prevDL = null, prevDR = null, prevSL = null, prevSR = null;
        for (let ds = 0; ds <= dSegs; ds++) {
          const t = ds / dSegs;
          const out = driveLen * t;
          const lift = ROAD_LAYER_LIFT.DRIVEWAY + 0.025 * (1 - t);
          const qL = P(-1.5, out, 0), qR = P(1.5, out, 0);
          const yL = H(qL[0], qL[2]) + lift, yR = H(qR[0], qR[2]) + lift;
          const vL = B.drive.v(qL[0], yL, qL[2], 0, out / 2.0, dCol);
          const vR = B.drive.v(qR[0], yR, qR[2], 1.5, out / 2.0, dCol);
          const sL = B.drive.v(qL[0] - c * 0.08, yL - 0.06, qL[2] - s * 0.08, 0, out / 2.0, dEdge);
          const sR = B.drive.v(qR[0] + c * 0.08, yR - 0.06, qR[2] + s * 0.08, 1.5, out / 2.0, dEdge);
          if (prevDL !== null) {
            B.drive.quad(prevDL, prevDR, vR, vL, 0, 1, 0);
            B.drive.quad(prevSL, prevDL, vL, sL, -c, 0.35, -s);
            B.drive.quad(prevDR, prevSR, sR, vR, c, 0.35, s);
          }
          prevDL = vL; prevDR = vR; prevSL = sL; prevSR = sR;
        }
      }
    } else {
      const t = corners.map(([px, pz]) => B.concrete.v(px, top, pz, px / 8, pz / 8, roofCol));
      B.concrete.quad(t[0], t[1], t[2], t[3], 0, 1, 0);
      if (b.kind === 'tower' && b.h > 55) {
        const crownHx = b.hx * 0.72, crownHz = b.hz * 0.72;
        const crownH = Math.min(18, b.h * 0.22);
        const crownTop = top + crownH;
        bucket.box(b.x, b.z, top - 0.2, crownTop, crownHx, crownHz, b.yaw, col, spec.bay / uvScale);
        const pCol = [0.68, 0.67, 0.65];
        B.concrete.box(b.x, b.z, crownTop, crownTop + 0.7, crownHx + 0.15, crownHz + 0.15, b.yaw, pCol, 4);
        const mh = 3.2 + k * 2.4;
        B.concrete.box(b.x + c * (crownHx * 0.18), b.z + s * (crownHx * 0.18), crownTop, crownTop + mh, crownHx * 0.42, crownHz * 0.38, b.yaw, [0.58, 0.59, 0.61], 3);
        B.metal.prism(b.x - c * (crownHx * 0.32), b.z - s * (crownHx * 0.32), crownTop, crownTop + 3.4, Math.min(1.6, crownHx * 0.18), 6, [0.64, 0.66, 0.68], { dome: 0.4 });
        if (k > 0.35) B.metal.box(b.x, b.z, crownTop + mh, crownTop + mh + 9.5, 0.16, 0.16, b.yaw, [0.76, 0.78, 0.80]);
      } else if (b.kind === 'warehouse') {
        B.metal.box(b.x, b.z, top, top + 1.8, b.hx * 0.78, Math.max(1.4, b.hz * 0.26), b.yaw, [0.56, 0.58, 0.62], 3);
      } else if (lod === 0 && (b.kind === 'shop' || b.kind === 'midrise' || b.kind === 'tower')) {
        B.concrete.box(b.x, b.z, top, top + 0.55, b.hx + 0.08, b.hz + 0.08, b.yaw, [0.66, 0.64, 0.60], 4);
        if (b.hx >= 4.5 && b.hz >= 4.5) {
          B.metal.box(b.x + c * (b.hx * 0.25), b.z + s * (b.hx * 0.25), top + 0.55, top + 1.75, Math.min(1.8, b.hx * 0.22), Math.min(1.4, b.hz * 0.2), b.yaw, [0.62, 0.64, 0.66], 2);
        }
      }
      if (b.kind === 'station') {
        const cxS = b.x + c * (b.hx + 5), czS = b.z + s * (b.hx + 5);
        B.props.box(cxS, czS, ground + 4.2, ground + 4.6, 5, b.hz + 2, b.yaw, [0.9, 0.3, 0.2]);
        const pu = 3.8, pv = b.hz + 0.8;
        for (const [su, sv] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
          const px = cxS + c * (su * pu) - s * (sv * pv), pz = czS + s * (su * pu) + c * (sv * pv);
          const py0 = Math.min(ground, H(px, pz)) - 0.5;
          B.concrete.box(px, pz, py0, ground + 4.2, 0.25, 0.25, b.yaw, [0.85, 0.85, 0.85], 0.5);
        }
      }
    }
  }

  for (let pi = 0; pi < chunk.props.length; pi++) {
    const p = chunk.props[pi];
    const B = quads[quadOf(p.x, p.z)];
    const isLandmark = p.kind === 'crane' || p.kind === 'watertower' || p.kind === 'silo' || p.kind === 'chimney' || p.kind === 'tank';
    if (lod !== 0 && !isLandmark) continue;
    const y = H(p.x, p.z);
    const k = hash01(p.x, p.z);
    const pSeed = hash01(p.x * 0.37, p.z * 0.73);
    B.metal.setSeed(pSeed); B.glass.setSeed(pSeed); B.roof.setSeed(pSeed); B.concrete.setSeed(pSeed); B.props.setSeed(pSeed);

    if (p.kind === 'container') {
      const cDrop = sampleFoundationDrop(H, p.x, p.z, 6, 1.3, p.yaw, 0.25, 0.2);
      B.metal.box(p.x, p.z, y - cDrop, y + 2.6, 6, 1.3, p.yaw, CONTAINER[Math.floor(k * 4)], 2.6);
    } else if (p.kind === 'crane') {
      const col = [1.15, 0.96, 0.24], darkSteel = [0.28, 0.30, 0.34];
      for (const [ox, oz] of [[-4, -4], [4, -4], [-4, 4], [4, 4]]) {
        const lx = p.x + ox, lz = p.z + oz;
        const ly = Math.min(y, H(lx, lz)) - 0.5;
        B.metal.box(lx, lz, ly, y + 26, 0.45, 0.45, 0, col, 2.0);
      }
      for (const [by0, by1] of [[7.0, 7.8], [16.0, 16.8], [25.2, 26.0]]) {
        for (const oz of [-4, 4]) B.metal.box(p.x, p.z + oz, y + by0, y + by1, 4.0, 0.32, 0, col, 2.0);
        for (const ox of [-4, 4]) B.metal.box(p.x + ox, p.z, y + by0, y + by1, 0.32, 4.0, 0, col, 2.0);
      }
      for (const oz of [-4, 4]) {
        const fnz = oz > 0 ? 1 : -1;
        B.metal.face([p.x - 3.8, y + 7.8, p.z + oz], [p.x - 3.3, y + 7.8, p.z + oz], [p.x + 3.8, y + 16.0, p.z + oz], [p.x + 3.3, y + 16.0, p.z + oz], [0, 0, fnz], col, 1, 4);
        B.metal.face([p.x + 3.3, y + 7.8, p.z + oz], [p.x + 3.8, y + 7.8, p.z + oz], [p.x - 3.3, y + 16.0, p.z + oz], [p.x - 3.8, y + 16.0, p.z + oz], [0, 0, fnz], col, 1, 4);
        B.metal.face([p.x - 3.8, y + 16.8, p.z + oz], [p.x - 3.3, y + 16.8, p.z + oz], [p.x + 3.8, y + 25.2, p.z + oz], [p.x + 3.3, y + 25.2, p.z + oz], [0, 0, fnz], col, 1, 4);
      }
      B.metal.box(p.x + 6, p.z, y + 25.6, y + 26.2, 22, 1.15, 0, col, 4.0);
      B.metal.box(p.x + 6, p.z, y + 27.7, y + 28.2, 22, 0.95, 0, col, 4.0);
      for (let bx = -14; bx <= 26; bx += 5) {
        for (const sz of [-0.95, 0.95]) B.metal.box(p.x + bx, p.z + sz, y + 26.2, y + 27.7, 0.16, 0.16, 0, col, 1.5);
      }
      B.metal.box(p.x - 10, p.z, y + 28.2, y + 30.6, 3.8, 1.4, 0, [0.95, 0.82, 0.22], 2.5);
      B.glass.box(p.x + 5.5, p.z + 1.5, y + 22.8, y + 25.0, 1.25, 0.95, 0, [0.75, 0.85, 0.92], 2.0);
      B.metal.box(p.x + 5.5, p.z + 1.5, y + 25.0, y + 25.4, 1.35, 1.05, 0, darkSteel, 2.0);
      for (const dx of [-1.4, 1.4]) B.metal.box(p.x + 15 + dx, p.z, y + 16.0, y + 25.6, 0.06, 0.06, 0, darkSteel, 2.0);
      B.metal.box(p.x + 15, p.z, y + 15.2, y + 16.0, 2.2, 0.9, 0, [0.95, 0.35, 0.14], 2.0);
    } else if (p.kind === 'watertower') {
      const steel = [0.58, 0.62, 0.68], tankCol = [0.78, 0.82, 0.86];
      for (const [ox, oz] of [[-2.2, -2.2], [2.2, -2.2], [-2.2, 2.2], [2.2, 2.2]]) {
        const lx = p.x + ox, lz = p.z + oz;
        const ly = Math.min(y, H(lx, lz)) - 0.6;
        B.metal.box(lx, lz, ly, y + 14.5, 0.35, 0.35, 0, steel, 2.0);
      }
      B.metal.box(p.x, p.z, y + 14.2, y + 20.5, 3.6, 3.6, p.yaw || 0, tankCol, 3.0);
      B.roof.box(p.x, p.z, y + 20.5, y + 21.8, 3.9, 3.9, p.yaw || 0, [0.42, 0.45, 0.5], 2.0);
    } else if (p.kind === 'silo' || p.kind === 'tank') {
      const rad = p.kind === 'tank' ? 4.5 : 3.2;
      const h = p.kind === 'tank' ? 7.5 : 16.0;
      const seg = lod === 0 ? 8 : 6;
      const col = p.kind === 'tank' ? [0.84, 0.86, 0.88] : [0.76, 0.78, 0.80];
      const y0 = y - sampleFoundationDrop(H, p.x, p.z, rad, rad, 0, 0.8, 0.25);
      for (let q = 0; q < seg; q++) {
        const a0 = (q / seg) * Math.PI * 2, a1 = ((q + 1) / seg) * Math.PI * 2;
        const p0x = p.x + Math.cos(a0) * rad, p0z = p.z + Math.sin(a0) * rad;
        const p1x = p.x + Math.cos(a1) * rad, p1z = p.z + Math.sin(a1) * rad;
        const bCol = tint(col, 0.68);
        const i0 = B.metal.v(p0x, y0, p0z, q, 0, bCol), i1 = B.metal.v(p1x, y0, p1z, q + 1, 0, bCol);
        const m0 = B.metal.v(p0x, y + 2.5, p0z, q, 2.5 / 4, col), m1 = B.metal.v(p1x, y + 2.5, p1z, q + 1, 2.5 / 4, col);
        const i2 = B.metal.v(p1x, y + h, p1z, q + 1, h / 4, col), i3 = B.metal.v(p0x, y + h, p0z, q, h / 4, col);
        B.metal.quad(i0, i1, m1, m0, Math.cos((a0 + a1) / 2), 0, Math.sin((a0 + a1) / 2));
        B.metal.quad(m0, m1, i2, i3, Math.cos((a0 + a1) / 2), 0, Math.sin((a0 + a1) / 2));
        const topV = B.metal.v(p.x, y + h + (p.kind === 'tank' ? 0.6 : 2.2), p.z, 0.5, 1, col);
        B.metal.tri(i3, i2, topV, Math.cos((a0 + a1) / 2), 1, Math.sin((a0 + a1) / 2));
      }
    } else if (p.kind === 'chimney') {
      const col = [0.68, 0.36, 0.28];
      const chDrop = sampleFoundationDrop(H, p.x, p.z, 1.35, 1.35, p.yaw || 0, 0.8, 0.25);
      B.concrete.box(p.x, p.z, y - chDrop, y + 24, 1.35, 1.35, p.yaw || 0, col, 3.0);
      B.concrete.box(p.x, p.z, y + 23.2, y + 24.4, 1.55, 1.55, p.yaw || 0, [0.46, 0.44, 0.44], 1.0);
    } else if (p.kind === 'cone') {
      B.props.box(p.x, p.z, y - 0.04, y + 0.05, 0.22, 0.22, p.yaw || 0, [0.16, 0.16, 0.18], 0.5);
      B.props.prism(p.x, p.z, y + 0.05, y + 0.72, 0.16, 6, [1.0, 0.42, 0.08], { r1: 0.035, cap: true, uv: 0.5 });
      B.props.prism(p.x, p.z, y + 0.36, y + 0.50, 0.108, 6, [0.95, 0.95, 0.92], { r1: 0.084, cap: false, uv: 0.5 });
    } else if (p.kind === 'barrel') {
      B.props.prism(p.x, p.z, y - 0.04, y + 1.0, 0.33, 8, [0.22, 0.38, 0.64], { r1: 0.33, cap: true, uv: 0.6, top: [0.18, 0.32, 0.54] });
      B.props.prism(p.x, p.z, y + 0.30, y + 0.36, 0.345, 8, [0.34, 0.48, 0.72], { r1: 0.345, cap: false, uv: 0.5 });
      B.props.prism(p.x, p.z, y + 0.66, y + 0.72, 0.345, 8, [0.34, 0.48, 0.72], { r1: 0.345, cap: false, uv: 0.5 });
    } else if (p.kind === 'sign') {
      const poleX = p.x + Math.cos(p.yaw) * 0.22, poleZ = p.z + Math.sin(p.yaw) * 0.22;
      const poleY = Math.min(y, H(poleX, poleZ)) - 0.5;
      B.props.box(poleX, poleZ, poleY, y + 5.1, 0.12, 0.12, p.yaw, [0.6, 0.6, 0.62]);
      signList.push(p);
    }
  }

  // A41: Pack all chunk street signs into 1 shared atlas texture + 1 Bucket mesh
  if (signList.length > 0) {
    buildChunkSignsAtlas(signList, H, mats, group);
  }

  const names = {
    glass: mats.glass, office: mats.office, house: mats.house, siding: mats.siding,
    metal: mats.metal, wood: mats.wood, concrete: mats.concrete, roof: mats.roof,
    shingles: mats.shingles || mats.roof, props: mats.props, gdoor: mats.doors || mats.doorGarage, drive: mats.sidewalk,
    winGlass: mats.windowGlass || mats.glass,
  };
  const bgroup = new THREE.Group();
  bgroup.name = 'buildings';
  const matKeys = Object.keys(names);

  for (let ki = 0; ki < matKeys.length; ki++) {
    const k = matKeys[ki];
    let totalV = 0;
    for (let qi = 0; qi < quads.length; qi++) totalV += quads[qi][k].vCount;
    if (totalV === 0) continue;

    // A41 / B34: Split into 4 quadrants ONLY when LOD0 vertex count > 1500
    if (lod === 0 && totalV > QUAD_SPLIT_VERT_THRESHOLD) {
      for (let qi = 0; qi < quads.length; qi++) {
        const bucket = quads[qi][k];
        if (bucket.empty()) continue;
        const geo = bucket.geometry();
        geo.computeBoundingSphere();
        const m = new THREE.Mesh(geo, names[k]);
        m.name = 'b-' + k + '-q' + qi;
        m.castShadow = (k !== 'drive' && k !== 'winGlass');
        m.receiveShadow = (k !== 'winGlass');
        bgroup.add(m);
      }
      continue;
    }

    // B34: Preserve original material texture per key k in a single merged chunk mesh (LOD0 <= 1500 verts & LOD1)
    let merged = null;
    for (let qi = 0; qi < quads.length; qi++) {
      const qb = quads[qi][k];
      if (qb.empty()) continue;
      if (!merged) merged = qb;
      else merged.appendBucket(qb);
    }
    if (merged && !merged.empty()) {
      const geo = merged.geometry();
      geo.computeBoundingSphere();
      const m = new THREE.Mesh(geo, names[k]);
      m.name = 'b-' + k;
      m.castShadow = (k !== 'drive' && k !== 'winGlass');
      m.receiveShadow = (k !== 'winGlass');
      bgroup.add(m);
    }
  }

  if (bgroup.children.length) group.add(bgroup);
}

const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(), _p = new THREE.Vector3(), _up = new THREE.Vector3(0, 1, 0);
function instanced(geo, mat, list, H, name, scaleOf, colorOf) {
  const mesh = new THREE.InstancedMesh(geo, mat, list.length);
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  let maxSc = 1;
  const ys = new Float32Array(list.length);
  for (let i = 0; i < list.length; i++) {
    const p = list[i];
    const sc = scaleOf ? scaleOf(p) : 1;
    if (sc > maxSc) maxSc = sc;
    const py = H(p.x, p.z) - 0.1;
    ys[i] = py;
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (py < minY) minY = py;
    if (py > maxY) maxY = py;
    if (p.z < minZ) minZ = p.z;
    if (p.z > maxZ) maxZ = p.z;
  }
  const cx = list.length ? (minX + maxX) * 0.5 : 0;
  const cy = list.length ? (minY + maxY) * 0.5 : 0;
  const cz = list.length ? (minZ + maxZ) * 0.5 : 0;
  mesh.position.set(cx, cy, cz);
  for (let i = 0; i < list.length; i++) {
    const p = list[i];
    const sc = scaleOf ? scaleOf(p) : 1;
    _q.setFromAxisAngle(_up, -(p.yaw || 0));
    _m.compose(_p.set(p.x - cx, ys[i] - cy, p.z - cz), _q, _s.set(sc, sc, sc));
    mesh.setMatrixAt(i, _m);
    if (colorOf) mesh.setColorAt(i, colorOf(p));
  }
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  const pad = maxSc * 10;
  const rad = list.length
    ? Math.hypot((maxX - minX) * 0.5 + pad, (maxY - minY) * 0.5 + pad, (maxZ - minZ) * 0.5 + pad)
    : 1;
  mesh.boundingSphere = new THREE.Sphere(new THREE.Vector3(cx, cy, cz), rad);
  mesh.frustumCulled = true;
  mesh.name = name;
  return mesh;
}

const _treeGeoCache = [null, null];
let _treeTrunkGeoCache = null;
const TREE_GREENS = [new THREE.Color(0.28, 0.45, 0.2), new THREE.Color(0.22, 0.38, 0.18), new THREE.Color(0.36, 0.48, 0.22)];
const TRUNK_BARKS = [new THREE.Color(0.92, 0.88, 0.82), new THREE.Color(0.84, 0.80, 0.75), new THREE.Color(0.98, 0.94, 0.88)];

function treeTrunkGeometry() {
  if (_treeTrunkGeoCache) return _treeTrunkGeoCache;
  const b = new Bucket();
  const baseCol = [0.70, 0.68, 0.66];
  const topCol = [1.0, 1.0, 1.0];
  b.prism(0, 0, -0.15, 0.55, 0.26, 6, baseCol, { r1: 0.18, uv: 1.0, cap: false, top: [0.88, 0.86, 0.84] });
  b.prism(0, 0, 0.55, 2.9, 0.18, 6, [0.88, 0.86, 0.84], { r1: 0.12, uv: 1.4, cap: false, top: topCol });
  const g = b.geometry();
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 115);
  g.userData.shared = true;
  _treeTrunkGeoCache = g;
  return g;
}

function treeGeometry(lod) {
  const idx = lod === 0 ? 0 : 1;
  if (_treeGeoCache[idx]) return _treeGeoCache[idx];
  const b = new Bucket();
  if (lod === 0) {
    const startUv = b.vCount;
    b.blob(0, 4.1, 0, 2.05, 1.65, 1.95, [0.74, 0.90, 0.64], 0.36, 11);
    b.blob(0.55, 5.7, -0.35, 1.55, 1.35, 1.50, [0.86, 1.02, 0.74], 0.38, 12);
    b.blob(-0.48, 5.2, 0.42, 1.45, 1.25, 1.42, [0.78, 0.94, 0.68], 0.35, 13);
    for (let vi = startUv; vi < b.vCount; vi++) {
      const ui = vi * 2;
      b._uv[ui] = 0.26 + (((b._uv[ui] % 1) + 1) % 1) * 0.48;
      b._uv[ui + 1] = 0.26 + (((b._uv[ui + 1] % 1) + 1) % 1) * 0.48;
    }
    for (let k = 0; k < 3; k++) {
      const yaw = (k / 3) * Math.PI + 0.15;
      const c = Math.cos(yaw) * 2.55, s = Math.sin(yaw) * 2.55;
      const v0 = b.v(-c, 1.9, -s, 0, 0, [0.68, 0.84, 0.58]);
      const v1 = b.v(c, 1.9, s, 1, 0, [0.68, 0.84, 0.58]);
      const v2 = b.v(c, 8.3, s, 1, 1, [0.96, 1.12, 0.84]);
      const v3 = b.v(-c, 8.3, -s, 0, 1, [0.96, 1.12, 0.84]);
      b.quad(v0, v1, v2, v3, -s, 0.15, c);
    }
  } else {
    for (const yaw of [0, Math.PI / 2]) {
      const c = Math.cos(yaw) * 2.4, s = Math.sin(yaw) * 2.4;
      const a = b.v(-c, 0, -s, 0, 0, [0.6, 0.75, 0.5]), d = b.v(c, 0, s, 1, 0, [0.6, 0.75, 0.5]);
      const e = b.v(c, 8.2, s, 1, 1, [0.8, 1, 0.7]), f = b.v(-c, 8.2, -s, 0, 1, [0.8, 1, 0.7]);
      b.quad(a, d, e, f, -s, 0, c);
    }
  }
  const g = b.geometry();
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), lod === 0 ? 115 : 195);
  g.userData.shared = true;
  _treeGeoCache[idx] = g;
  return g;
}

function buildTrees(region, cx, cz, lod, mats, group) {
  const chunk = region.lots.get(cx, cz);
  if (!chunk || !chunk.trees.length) return;
  const baseGeo = treeGeometry(lod);
  const scaleOf = (t) => t.s;
  const colorOf = (t) => TREE_GREENS[Math.floor(hash01(t.x, t.z) * 3)];
  const barkColorOf = (t) => TRUNK_BARKS[Math.floor(hash01(t.z, t.x) * 3)];
  if (lod === 0) {
    const trunkGeo = treeTrunkGeometry();
    // B36: Only split LOD0 trees into 4 quadrants when count > 48; otherwise emit 2 InstancedMeshes (trees + trees-trunk)
    if (chunk.trees.length <= TREE_QUAD_SPLIT_THRESHOLD) {
      const mesh = instanced(baseGeo, mats.foliage, chunk.trees, region.ground.sampleHeight, 'trees', scaleOf, colorOf);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      group.add(mesh);
      const trunkMesh = instanced(trunkGeo, mats.bark || mats.wood, chunk.trees, region.ground.sampleHeight, 'trees-trunk', scaleOf, barkColorOf);
      trunkMesh.castShadow = true;
      trunkMesh.receiveShadow = true;
      group.add(trunkMesh);
    } else {
      const midX = cx * SIZE + SIZE * 0.5;
      const midZ = cz * SIZE + SIZE * 0.5;
      const buckets = [[], [], [], []];
      for (let i = 0; i < chunk.trees.length; i++) {
        const t = chunk.trees[i];
        buckets[(t.x >= midX ? 1 : 0) | (t.z >= midZ ? 2 : 0)].push(t);
      }
      for (let q = 0; q < 4; q++) {
        if (!buckets[q].length) continue;
        const mesh = instanced(baseGeo, mats.foliage, buckets[q], region.ground.sampleHeight, 'trees-q' + q, scaleOf, colorOf);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        group.add(mesh);
        const trunkMesh = instanced(trunkGeo, mats.bark || mats.wood, buckets[q], region.ground.sampleHeight, 'trees-trunk-q' + q, scaleOf, barkColorOf);
        trunkMesh.castShadow = true;
        trunkMesh.receiveShadow = true;
        group.add(trunkMesh);
      }
    }
  } else if (lod === 1) {
    const mesh = instanced(baseGeo, mats.foliage, chunk.trees, region.ground.sampleHeight, 'trees', scaleOf, colorOf);
    group.add(mesh);
  } else {
    const list = chunk.trees.filter((_, i) => (i & 1) === 0);
    if (!list.length) return;
    const mesh = instanced(baseGeo, mats.foliage, list, region.ground.sampleHeight, 'trees', scaleOf, colorOf);
    group.add(mesh);
  }
}

/**
 * @param {any} region from generateRegion/loadRegion
 * @param {number} cx @param {number} cz chunk coordinates (256 m)
 * @param {0|1|2} lod @param {any} mats from createOpenMaterials
 */
export function buildChunk(region, cx, cz, lod, mats) {
  const group = new THREE.Group();
  group.name = `chunk ${cx},${cz} lod${lod}`;
  buildTerrain(region, cx, cz, lod, mats, group);
  buildRoads(region, cx, cz, lod, mats, group);
  buildStructures(region, cx, cz, lod, mats, group);
  buildTrees(region, cx, cz, lod, mats, group);
  buildStreetLevel(region, cx, cz, lod, mats, group);
  return group;
}

/** PROP-54: Frees all non-shared geometries, InstancedMesh buffers, and chunk-owned materials/textures. */
export function disposeChunk(group) {
  if (!group) return;
  finishChunkFade(group);
  group.traverse((o) => {
    if (o.geometry && !(o.geometry.userData && o.geometry.userData.shared)) {
      o.geometry.dispose();
    }
    if (o.isInstancedMesh && typeof o.dispose === 'function') {
      o.dispose();
    }
    if (o.userData && o.userData.ownMaterial && o.material) {
      if (o.material.map) o.material.map.dispose();
      if (o.material.emissiveMap) o.material.emissiveMap.dispose();
      if (o.material.bumpMap) o.material.bumpMap.dispose();
      if (o.material.specularMap) o.material.specularMap.dispose();
      o.material.dispose();
    }
  });
}
