import { streetscape, signalPhase, CURB } from './streetscape.js';

/**
 * PROP-081: Canonical shared traffic signal phase query used across traffic AI,
 * pedestrians, and visual traffic light lenses.
 * @param {number | { id: number }} nodeId
 * @param {number} time
 * @param {number} [dx=0]
 * @param {number} [dz=1]
 * @returns {'green'|'yellow'|'red'}
 */
export function signalPhaseAt(nodeId, time, dx = 0, dz = 1) {
  const id = (nodeId && typeof nodeId === 'object') ? nodeId.id : nodeId;
  return signalPhase(id, time, dx, dz);
}
import { ROAD_LIFT } from './bucket.js';
import * as THREE from 'three';
import { registry } from '../../registry.js';
import { makeRng } from './rng.js';
import { createOpenMaterials } from './materials.js';
import { prewarmChunkFadeMaterials } from './chunk_mesh.js';
import { createStreamer, chunkKey } from './streamer.js';
import { createRouter } from './route.js';
import { ROAD_LAYER_LIFT } from './ground.js';
import { dirtRoadWeightAt } from './roads.js';
import { createSeamlessInteriorManager } from './seamless_interiors.js';
import { hypot2 } from '../../shared/math.js';

// The procedural open world as a map for the engine (replaces the old City Crossing map id).
// Same interface as the other maps, plus update / respawnPoint / isOutOfBounds / getStreamStats.

if (registry) registry.signalPhaseAt = signalPhaseAt;

const BOUND = 4400;
const RIDGE = -3900;
const SPAWN_REFRESH = 100;
const CHUNK_SIZE = 256;

/**
 * PROP-52, PROP-077 & PROP-078: Single-draw-call low-resolution terrain shell spanning +-4500 m,
 * with radial inner-radius shader discard (zero overlap/Z-fighting with active streamed chunks)
 * and submarine vertex clamp (y <= -4.0 where terrain.sample < 0.5) so coastal tris never poke through sea.
 */
function buildDistantTerrainRing(region, terrainMat, innerRadius) {
  // A35 / P64, P65: Seamless radial annular distant terrain ring starting cleanly at the LOD2
  // outer boundary (innerRadius -> 4500 m) with a dynamic 36x36 uLoadedChunkMask DataTexture
  // synced from streamer so there are zero void gaps at high speed and zero overlap Z-fighting.
  const ANG_SEGS = 72;
  const RAD_RINGS = 24;
  const half = region.terrain.half || 4500;
  const rInner = Math.max(512, innerRadius || 1024);
  const rOuter = half * 1.15;
  const stride = ANG_SEGS + 1;
  const vCount = (RAD_RINGS + 1) * stride;
  const pos = new Float32Array(vCount * 3);
  const nor = new Float32Array(vCount * 3);
  const uv = new Float32Array(vCount * 2);
  const col = new Float32Array(vCount * 3);
  const biome = new Float32Array(vCount * 4);
  const sampleH = (x, z) => {
    const cx = Math.max(-half, Math.min(half, x));
    const cz = Math.max(-half, Math.min(half, z));
    return region.terrain.sample(cx, cz);
  };
  const eps = 24;
  for (let ri = 0; ri <= RAD_RINGS; ri++) {
    const t = ri / RAD_RINGS;
    const rad = rInner + (rOuter - rInner) * (t * t);
    for (let ai = 0; ai <= ANG_SEGS; ai++) {
      const ang = (ai / ANG_SEGS) * Math.PI * 2;
      const x = Math.cos(ang) * rad;
      const z = Math.sin(ang) * rad;
      const k = ri * stride + ai;
      const h = sampleH(x, z);
      pos[k * 3] = x;
      pos[k * 3 + 1] = h < 0.5 ? Math.min(-4.0, h - 1.2) : (h - 0.85);
      pos[k * 3 + 2] = z;
      const hL = sampleH(x - eps, z), hR = sampleH(x + eps, z);
      const hD = sampleH(x, z - eps), hU = sampleH(x, z + eps);
      const nx = hL - hR, nz = hD - hU, ny = 2 * eps;
      const nl = Math.hypot(nx, ny, nz) || 1;
      nor[k * 3] = nx / nl; nor[k * 3 + 1] = ny / nl; nor[k * 3 + 2] = nz / nl;
      uv[k * 2] = x / 64; uv[k * 2 + 1] = z / 64;
      let r = 0.34, g = 0.41, b = 0.24;
      if (h < 0) { r = 0.32; g = 0.38; b = 0.36; }
      else if (h < 3) { r = 0.76; g = 0.70; b = 0.54; }
      else if (h > 220) { r = 0.80; g = 0.80; b = 0.82; }
      else if (h > 110) { r = 0.48; g = 0.46; b = 0.43; }
      col[k * 3] = r; col[k * 3 + 1] = g; col[k * 3 + 2] = b;
      biome[k * 4] = h < 3 ? 0 : 1;
      biome[k * 4 + 1] = h < 3 ? 1 : 0;
      biome[k * 4 + 2] = h > 110 ? 1 : 0;
      biome[k * 4 + 3] = 0;
    }
  }
  const idx = new Uint16Array(RAD_RINGS * ANG_SEGS * 6);
  let p = 0;
  for (let ri = 0; ri < RAD_RINGS; ri++) {
    for (let ai = 0; ai < ANG_SEGS; ai++) {
      const a = ri * stride + ai;
      const b = a + 1;
      const c = a + stride;
      const d = c + 1;
      idx[p++] = a; idx[p++] = b; idx[p++] = c;
      idx[p++] = b; idx[p++] = d; idx[p++] = c;
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.setAttribute('aBiome', new THREE.BufferAttribute(biome, 4));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  geo.computeBoundingSphere();

  const MASK_DIM = 36; // chunks [-18 .. +17]
  const maskData = new Uint8Array(MASK_DIM * MASK_DIM * 4);
  const maskTex = new THREE.DataTexture(maskData, MASK_DIM, MASK_DIM, THREE.RGBAFormat);
  maskTex.magFilter = THREE.NearestFilter;
  maskTex.minFilter = THREE.NearestFilter;
  maskTex.generateMipmaps = false;
  maskTex.needsUpdate = true;

  const ringUniforms = {
    uCenterXZ: { value: new THREE.Vector2(0, 0) },
    uInnerRadius: { value: rInner },
    uLoadedChunkMask: { value: maskTex },
  };
  const ringMat = terrainMat && typeof terrainMat.clone === 'function' ? terrainMat.clone() : terrainMat;
  if (ringMat) {
    const prevKey = typeof ringMat.customProgramCacheKey === 'function' ? ringMat.customProgramCacheKey.bind(ringMat) : null;
    const prevCompile = typeof ringMat.onBeforeCompile === 'function' ? ringMat.onBeforeCompile.bind(ringMat) : null;
    ringMat.customProgramCacheKey = function () {
      return (prevKey ? prevKey() : '') + '_distant_annular_mask';
    };
    ringMat.onBeforeCompile = function (shader, renderer) {
      if (prevCompile) prevCompile(shader, renderer);
      shader.uniforms.uCenterXZ = ringUniforms.uCenterXZ;
      shader.uniforms.uInnerRadius = ringUniforms.uInnerRadius;
      shader.uniforms.uLoadedChunkMask = ringUniforms.uLoadedChunkMask;
      shader.vertexShader = 'varying vec2 vDistantWorldXZ;\n' + shader.vertexShader;
      shader.vertexShader = shader.vertexShader.replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\nvec4 _dRingWp = modelMatrix * vec4(transformed, 1.0);\nvDistantWorldXZ = _dRingWp.xz;'
      );
      shader.fragmentShader = 'varying vec2 vDistantWorldXZ;\nuniform vec2 uCenterXZ;\nuniform float uInnerRadius;\nuniform sampler2D uLoadedChunkMask;\n' + shader.fragmentShader;
      shader.fragmentShader = shader.fragmentShader.replace(
        'void main() {',
        'void main() {\n  vec2 _cUv = (floor(vDistantWorldXZ / 256.0) + 18.5) / 36.0;\n  if (_cUv.x >= 0.0 && _cUv.x <= 1.0 && _cUv.y >= 0.0 && _cUv.y <= 1.0) {\n    if (texture2D(uLoadedChunkMask, _cUv).r > 0.5) discard;\n  }\n  if (length(vDistantWorldXZ - uCenterXZ) < uInnerRadius) discard;'
      );
    };
    ringMat.needsUpdate = true;
  }
  const mesh = new THREE.Mesh(geo, ringMat);
  mesh.name = 'distant-terrain-ring';
  mesh.receiveShadow = false;
  mesh.castShadow = false;
  mesh.userData.ringUniforms = ringUniforms;
  mesh.userData.maskData = maskData;
  mesh.userData.maskTex = maskTex;
  mesh.userData.ownMaterial = ringMat && ringMat !== terrainMat;
  return mesh;
}

function seaMaterial() {
  const opts = { color: 0x2f5f78, transparent: true, opacity: 0.82, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 };
  const p = registry.PSXPipeline;
  return p && typeof p.makePSXMaterial === 'function' ? p.makePSXMaterial(opts) : new THREE.MeshLambertMaterial(opts);
}

/**
 * @param {any} scene THREE.Scene or null (headless)
 * @param {any} texFactory psx_pipeline texture factory or null
 * @param {{seed: number, detail: 'high'|'low', region: any, renderer?: any}} opts
 */
export function buildOpenWorldMap(scene, texFactory, opts) {
  const { region, detail } = opts;
  const ground = region.ground;
  // A28 / P50: Ensure dirt roads contribute to ground.roadWeightAt(x, z)
  if (ground && typeof ground.roadWeightAt === 'function' && !ground._dirtRoadWeightWrapped) {
    const origRoadWeightAt = ground.roadWeightAt;
    ground.roadWeightAt = (x, z) => Math.max(origRoadWeightAt(x, z), dirtRoadWeightAt(region.roads, x, z));
    ground._dirtRoadWeightWrapped = true;
  }
  const router = createRouter(region.roads, region.lots);
  const group = new THREE.Group();
  group.name = 'Map_OpenWorld';
  const mats = createOpenMaterials(texFactory);
  // A39: Pre-patch all shared map materials with uChunkFade before frame 0 (zero mid-drive shader recompile)
  prewarmChunkFadeMaterials(mats);

  const lod0Radius = detail === 'low' ? 240 : 320;
  const lod1Radius = detail === 'low' ? 520 : 640;
  const lod2Radius = detail === 'low' ? 880 : 1280;
  const guaranteedChunkEdge = lod2Radius - CHUNK_SIZE;
  const safeFogFar = detail === 'low' ? Math.min(580, guaranteedChunkEdge - 32) : Math.min(960, guaranteedChunkEdge - 32);
  const fogConfig = {
    far: detail === 'low' ? 1000 : 1400,
    fogNear: Math.round(safeFogFar * 0.42),
    fogFar: safeFogFar,
    guaranteedChunkEdge,
    lod0Radius,
    lod1Radius,
    lod2Radius,
  };
  // A41 & A42: Forward opts.renderer so renderer.renderLists.dispose() executes cleanly on map dispose
  const streamer = createStreamer(region, group, mats, {
    lod0Radius,
    lod1Radius,
    lod2Radius,
    buildsPerUpdate: detail === 'low' ? 3 : 4,
    budgetMs: 2.5,
    renderer: opts && opts.renderer ? opts.renderer : null,
  });

  // A20: World-space 3-tier seamless walk-in interior manager
  const seamlessInteriors = createSeamlessInteriorManager({
    scene,
    worldGroup: group,
    ground,
    streamer,
    mats,
    region,
  });

  const distantTerrain = buildDistantTerrainRing(region, mats.terrain, Math.max(512, guaranteedChunkEdge));
  const distantRingUniforms = distantTerrain.userData.ringUniforms;
  const distantMaskData = distantTerrain.userData.maskData;
  const distantMaskTex = distantTerrain.userData.maskTex;
  let lastMaskVersion = -1;
  function syncDistantChunkMask() {
    if (!distantMaskData || !distantMaskTex || typeof streamer.getLoadedVersion !== 'function') return;
    const ver = streamer.getLoadedVersion();
    if (ver === lastMaskVersion) return;
    lastMaskVersion = ver;
    distantMaskData.fill(0);
    const loadedMap = streamer.getLoadedChunks();
    for (const v of loadedMap.values()) {
      const mx = v.cx + 18;
      const mz = v.cz + 18;
      if (mx < 0 || mx >= 36 || mz < 0 || mz >= 36) continue;
      const idx4 = (mz * 36 + mx) * 4;
      distantMaskData[idx4] = 255;
      distantMaskData[idx4 + 3] = 255;
    }
    distantMaskTex.needsUpdate = true;
  }
  group.add(distantTerrain);

  const SEA_SIZE = 3600;
  const SEA_REPEAT = 70;
  const sea = new THREE.Mesh(new THREE.PlaneGeometry(SEA_SIZE, SEA_SIZE, 32, 32), mats.water || seaMaterial());
  sea.rotation.x = -Math.PI / 2;
  sea.position.y = 0;
  sea.renderOrder = 1;
  sea.name = 'sea';
  group.add(sea);

  // A41: Circular 3-lens traffic signal indicator discs (red/yellow/green per head, 2 heads per pole)
  const S = streetscape(region);
  const signalLights = (S && S.trafficLights ? S.trafficLights : []).map((tl) => {
    const theta = -(tl.yaw || 0);
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), theta);
    return {
      x: tl.x,
      y: ground.sampleHeight(tl.x, tl.z) + ROAD_LAYER_LIFT.SIDEWALK,
      z: tl.z,
      cx: Math.floor(tl.x / CHUNK_SIZE),
      cz: Math.floor(tl.z / CHUNK_SIZE),
      cosY: Math.cos(theta),
      sinY: Math.sin(theta),
      quat: q,
      nodeId: tl.nodeId,
      adx: tl.adx != null ? tl.adx : -Math.sin(tl.yaw || 0),
      adz: tl.adz != null ? tl.adz : Math.cos(tl.yaw || 0),
    };
  });
  const sigNodes = [];
  if (S && S.signalNodes) {
    for (const id of S.signalNodes) {
      const n = region.roads.nodes[id];
      if (n) sigNodes.push({ id, x: n.x, z: n.z });
    }
  }
  let signalMesh = null;
  if (signalLights.length > 0) {
    const lensGeo = new THREE.CircleGeometry(0.095, 8);
    const lensMat = new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide });
    signalMesh = new THREE.InstancedMesh(lensGeo, lensMat, signalLights.length * 6);
    signalMesh.setColorAt(0, new THREE.Color(1, 1, 1));
    signalMesh.count = 0;
    signalMesh.frustumCulled = false;
    signalMesh.name = 'traffic-signal-lenses';
    group.add(signalMesh);
  }
  const _tlMat = new THREE.Matrix4();
  const _tlPos = new THREE.Vector3();
  const _tlScale = new THREE.Vector3(1, 1, 1);
  const _tlColRedOn = new THREE.Color(1.0, 0.14, 0.10);
  const _tlColRedOff = new THREE.Color(0.18, 0.05, 0.04);
  const _tlColYellowOn = new THREE.Color(1.0, 0.82, 0.12);
  const _tlColYellowOff = new THREE.Color(0.18, 0.14, 0.04);
  const _tlColGreenOn = new THREE.Color(0.14, 1.0, 0.34);
  const _tlColGreenOff = new THREE.Color(0.04, 0.16, 0.07);
  const _tlHeadX = [-2.3, 0];
  const _tlHeadY = [4.35, 3.1];
  // A36 / P66: Match street_kit.js lens Y offsets [0.90, 0.57, 0.24] & sync cull dist + LOD0 chunk check
  const _tlLensY = [0.90, 0.57, 0.24]; // top=red, mid=yellow, bot=green
  let signalTime = 0;
  let signalTimeSynced = false;
  let lastSignalTick = -1;
  let lastSignalChunkVer = -1;
  let lastSigPx = 0;
  let lastSigPz = 0;
  let lastSigUpdateX = Infinity;
  let lastSigUpdateZ = Infinity;

  function updateSignalLights(t, px = lastSigPx, pz = lastSigPz) {
    if (!signalMesh) return;
    const tick = Math.floor(t * 10);
    const chunkVer = typeof streamer.getLoadedVersion === 'function' ? streamer.getLoadedVersion() : 0;
    const mdx = px - lastSigUpdateX, mdz = pz - lastSigUpdateZ;
    if (tick === lastSignalTick && chunkVer === lastSignalChunkVer && mdx * mdx + mdz * mdz < 16) return;
    lastSignalTick = tick;
    lastSignalChunkVer = chunkVer;
    lastSigUpdateX = px;
    lastSigUpdateZ = pz;
    const effLod0 = typeof streamer.getEffectiveLod0Radius === 'function' ? streamer.getEffectiveLod0Radius() : lod0Radius;
    const signalCullDist = Math.max(64, effLod0 - 12);
    const signalCullDistSq = signalCullDist * signalCullDist;
    const hasLod0Check = typeof streamer.isChunkLoadedAtLod === 'function';
    let idx = 0;
    for (let i = 0; i < signalLights.length; i++) {
      const tl = signalLights[i];
      const dx = tl.x - px, dz = tl.z - pz;
      if (dx * dx + dz * dz > signalCullDistSq) continue;
      if (hasLod0Check && !streamer.isChunkLoadedAtLod(tl.cx, tl.cz, 0)) continue;
      const phase = signalPhaseAt(tl.nodeId, t, tl.adx, tl.adz);
      const colR = phase === 'red' ? _tlColRedOn : _tlColRedOff;
      const colY = phase === 'yellow' ? _tlColYellowOn : _tlColYellowOff;
      const colG = phase === 'green' ? _tlColGreenOn : _tlColGreenOff;
      for (let h = 0; h < 2; h++) {
        const lx = _tlHeadX[h];
        const lz = 0.27;
        const wx = tl.x + lx * tl.cosY + lz * tl.sinY;
        const wz = tl.z - lx * tl.sinY + lz * tl.cosY;
        const baseY = tl.y + _tlHeadY[h];

        _tlMat.compose(_tlPos.set(wx, baseY + _tlLensY[0], wz), tl.quat, _tlScale);
        signalMesh.setMatrixAt(idx, _tlMat);
        signalMesh.setColorAt(idx++, colR);

        _tlMat.compose(_tlPos.set(wx, baseY + _tlLensY[1], wz), tl.quat, _tlScale);
        signalMesh.setMatrixAt(idx, _tlMat);
        signalMesh.setColorAt(idx++, colY);

        _tlMat.compose(_tlPos.set(wx, baseY + _tlLensY[2], wz), tl.quat, _tlScale);
        signalMesh.setMatrixAt(idx, _tlMat);
        signalMesh.setColorAt(idx++, colG);
      }
    }
    signalMesh.count = idx;
    signalMesh.instanceMatrix.needsUpdate = true;
    if (signalMesh.instanceColor) signalMesh.instanceColor.needsUpdate = true;
  }

  function setSignalTime(t) {
    signalTime = t;
    signalTimeSynced = true;
    updateSignalLights(signalTime, lastSigPx, lastSigPz);
  }

  const _sigAheadRes = { dist: Infinity, phase: 'green' };
  function signalAhead(x, z, fx, fz) {
    _sigAheadRes.dist = Infinity;
    _sigAheadRes.phase = 'green';
    for (let i = 0; i < sigNodes.length; i++) {
      const n = sigNodes[i];
      const dx = n.x - x, dz = n.z - z;
      if (dx > 44 || dx < -44 || dz > 44 || dz < -44) continue;
      const along = dx * fx + dz * fz;
      if (along <= 5 || along >= 44) continue;
      const lat = Math.abs(dx * fz - dz * fx);
      if (lat > 10) continue;
      const phase = signalPhaseAt(n.id, signalTime, fx, fz);
      if (phase !== 'green' && along < _sigAheadRes.dist) {
        _sigAheadRes.dist = along;
        _sigAheadRes.phase = phase;
      }
    }
    return _sigAheadRes.dist < Infinity ? _sigAheadRes : null;
  }

  updateSignalLights(0);
  if (scene) scene.add(group);

  const adj = new Map();
  const paved = (k) => k !== 'dirt';

  // A40: Bucket paved road spawn candidates by 256 m chunk (cx, cz) once at map build -> O(1) refreshSpawns
  const spawnBuckets = new Map();
  for (let ei = 0; ei < region.roads.edges.length; ei++) {
    const e = region.roads.edges[ei];
    for (const id of [e.a, e.b]) { if (!adj.has(id)) adj.set(id, []); adj.get(id).push(e); }
    if (!paved(e.kind)) continue;
    const pts = e.pts;
    for (let i = 1; i < pts.length; i++) {
      const p = pts[i];
      if (region.terrain.sample(p.x, p.z) < 0.5) continue;
      const prev = pts[i - 1];
      const yaw = Math.atan2(prev.x - p.x, prev.z - p.z);
      const ck = chunkKey(Math.floor(p.x / CHUNK_SIZE), Math.floor(p.z / CHUNK_SIZE));
      let arr = spawnBuckets.get(ck);
      if (!arr) { arr = []; spawnBuckets.set(ck, arr); }
      arr.push({ p, yaw });
    }
  }

  const onRoad = (p, yaw) => ({ x: p.x, y: ground.sampleHeight(p.x, p.z) + 0.85, z: p.z, yaw });

  function respawnPoint(x, z) {
    const p = ground.nearestRoadPoint(x, z, true) || ground.nearestRoadPoint(0, 0, true);
    return onRoad(p, p.yaw);
  }

  function isOutOfBounds(x, y, z) {
    if (Math.abs(x) > BOUND || Math.abs(z) > BOUND) return true;
    if (x < RIDGE || z < RIDGE) return true;
    return region.terrain.sample(x, z) < -1.2 && y < 0.3;
  }

  const aiSpawns = [];
  const targetPath = [];
  let lastRefresh = null;
  let refreshes = 0;

  function buildRoadPath(px, pz, seedOffset) {
    const rng = makeRng((region.seed + ((seedOffset || 0) * 7919)) >>> 0);
    let node = null, nd = Infinity;
    for (const n of region.roads.nodes) {
      const d = hypot2(n.x - px, n.z - pz);
      if (d < nd && (adj.get(n.id) || []).some((e) => paved(e.kind))) { nd = d; node = n; }
    }
    const out = [];
    let len = 0, prevEdge = null, guard = 0;
    while (node && len < 2200 && guard++ < 400) {
      const options = (adj.get(node.id) || []).filter((e) => paved(e.kind) && e !== prevEdge);
      const list = options.length ? options : (adj.get(node.id) || []).filter((e) => paved(e.kind));
      if (!list.length) break;
      const e = list[Math.floor(rng() * list.length)];
      const pts = e.a === node.id ? e.pts : e.pts.slice().reverse();
      for (let i = out.length ? 1 : 0; i < pts.length; i++) {
        const last = out[out.length - 1];
        if (last) len += hypot2(pts[i].x - last.x, pts[i].z - last.z);
        out.push({ x: pts[i].x, z: pts[i].z });
      }
      prevEdge = e;
      node = region.roads.nodes[e.a === node.id ? e.b : e.a];
    }
    return out;
  }

  /** A40: O(1) chunk-indexed refreshSpawns querying only the local 5x5 chunks (< 0.1 ms). */
  function refreshSpawns(px, pz) {
    const quad = [null, null, null, null];
    const score = [Infinity, Infinity, Infinity, Infinity];
    const pcx = Math.floor(px / CHUNK_SIZE);
    const pcz = Math.floor(pz / CHUNK_SIZE);
    for (let dx = -2; dx <= 2; dx++) {
      for (let dz = -2; dz <= 2; dz++) {
        const list = spawnBuckets.get(chunkKey(pcx + dx, pcz + dz));
        if (!list) continue;
        for (let i = 0; i < list.length; i++) {
          const item = list[i];
          const p = item.p;
          const ddx = p.x - px, ddz = p.z - pz;
          const d2 = ddx * ddx + ddz * ddz;
          if (d2 < 180 * 180 || d2 > 380 * 380) continue;
          const d = Math.sqrt(d2);
          const q = (p.x >= px ? 1 : 0) + (p.z >= pz ? 2 : 0);
          const sc = Math.abs(d - 270);
          if (sc < score[q]) { score[q] = sc; quad[q] = item; }
        }
      }
    }
    const found = [];
    for (let q = 0; q < 4; q++) if (quad[q]) found.push(quad[q]);
    aiSpawns.length = 0;
    for (let k = 0; k < 8; k++) {
      const f = found[k % Math.max(1, found.length)];
      if (f) {
        const sp = onRoad(f.p, f.yaw);
        if (k >= found.length && found.length > 0) {
          const shift = Math.floor(k / found.length) * 14;
          sp.x += -Math.sin(sp.yaw) * shift;
          sp.z += -Math.cos(sp.yaw) * shift;
          sp.y = ground.sampleHeight(sp.x, sp.z) + 0.85;
        }
        aiSpawns.push(sp);
      } else {
        aiSpawns.push(respawnPoint(px + 200 * Math.cos(k * 0.785), pz + 200 * Math.sin(k * 0.785)));
      }
    }

    if (targetPath.length === 0) {
      const built = buildRoadPath(px, pz, refreshes);
      for (let i = 0; i < built.length; i++) targetPath.push(built[i]);
    }
    if (!lastRefresh) lastRefresh = { x: px, z: pz };
    else { lastRefresh.x = px; lastRefresh.z = pz; }
    refreshes++;
  }

  const metro = region.roads.settlements.find((s) => s.kind === 'metro') || { x: 0, z: 0 };

  const allSites = [];
  for (const k of region.lots.keys()) {
    for (const s of region.lots.get(...k.split(',').map(Number)).sites) {
      allSites.push({ s, d: hypot2(s.x - metro.x, s.z - metro.z) });
    }
  }
  allSites.sort((a, b) => a.d - b.d);
  const activeSites = [];
  const seenKinds = new Set();
  const SITE_RADIUS = detail === 'low' ? 1100 : 1500;
  for (let i = 0; i < allSites.length; i++) {
    const { s, d } = allSites[i];
    if (d <= SITE_RADIUS || !seenKinds.has(s.kind)) {
      activeSites.push(s);
      seenKinds.add(s.kind);
    }
  }
  const propSpawns = [], gadgetSpawns = [], hazardLayout = [], extrasLayout = [];
  for (let i = 0; i < activeSites.length; i++) {
    const s = activeSites[i];
    const at = (dx, dz) => ({ x: s.x + dx * s.radius, z: s.z + dz * s.radius });
    if (s.kind === 'plaza') {
      gadgetSpawns.push({ kind: 'launcher', ...at(0, 0), yaw: 0 });
      for (const [dx, dz] of [[-0.6, -0.6], [0.6, -0.6], [-0.6, 0.6], [0.6, 0.6]]) extrasLayout.push({ type: 'hydrant', ...at(dx, dz), yaw: 0 });
      propSpawns.push({ kind: 'crate', ...at(0.5, 0) }, { kind: 'crate', ...at(0.55, 0.08) });
    } else if (s.kind === 'construction') {
      gadgetSpawns.push({ kind: 'pendulum', ...at(0, 0), yaw: 0 });
      hazardLayout.push({ type: 'brick', ...at(0, -0.6), yaw: 0 }, { type: 'mud', ...at(0.5, 0.4), hx: 8, hz: 8, depth: 0.48 });
      for (let q = 0; q < 4; q++) propSpawns.push({ kind: 'barrel_explosive', ...at(-0.6 + q * 0.05, 0.5) });
      propSpawns.push({ kind: 'crate', ...at(0.6, -0.3) }, { kind: 'crate', ...at(0.65, -0.25) });
      for (let q = 0; q < 4; q++) extrasLayout.push({ type: 'cone', ...at(-0.6 + q * 0.4, -0.75), yaw: 0 });
      extrasLayout.push({ type: 'spike', ...at(0, 0.6), yaw: 0, len: 6.4 });
    } else if (s.kind === 'yard') {
      gadgetSpawns.push({ kind: 'crusher', ...at(0, 0), yaw: 0 });
      hazardLayout.push({ type: 'glass', ...at(0, -0.5), yaw: 0 }, { type: 'water', ...at(-0.45, 0.45), hx: 9, hz: 9, depth: 0.72 });
      for (let q = 0; q < 3; q++) propSpawns.push({ kind: 'barrel_oil', ...at(0.5, -0.1 + q * 0.06) });
    }
  }
  const player = respawnPoint(metro.x + 6, metro.z + 30);
  lastSigPx = player.x;
  lastSigPz = player.z;
  updateSignalLights(signalTime, lastSigPx, lastSigPz);
  refreshSpawns(player.x, player.z);
  const target = aiSpawns[0];

  let lastNightQ = -1;
  function syncAtmosphere(nightOverride) {
    let night = nightOverride;
    if (night == null) {
      if (scene && scene.fog && scene.fog.color) {
        const fc = scene.fog.color;
        const luma = 0.299 * fc.r + 0.587 * fc.g + 0.114 * fc.b;
        night = Math.max(0, Math.min(1, (0.55 - luma) / 0.42));
      } else {
        night = 0;
      }
    }
    const q = Math.round(night * 20);
    if (q === lastNightQ) return;
    lastNightQ = q;
    const n = q / 20;
    if (mats.glow && mats.glow.color) {
      const boost = 0.72 + n * 0.48;
      mats.glow.color.setRGB(Math.min(1, boost), Math.min(1, 0.94 * boost), Math.min(1, 0.78 * boost));
    }
    if (mats.office && mats.office.emissive) mats.office.emissive.setRGB(0.92 * n, 0.78 * n, 0.46 * n);
    if (mats.urbanMassing && mats.urbanMassing.emissive) mats.urbanMassing.emissive.setRGB(0.78 * n, 0.66 * n, 0.40 * n);
    if (mats.storefront && mats.storefront.emissive) mats.storefront.emissive.setRGB(0.32 * n, 0.25 * n, 0.14 * n);
    if (mats.house && mats.house.emissive) mats.house.emissive.setRGB(0.86 * n, 0.72 * n, 0.40 * n);
    if (mats.glass && mats.glass.emissive) mats.glass.emissive.setRGB(0.55 * n, 0.68 * n, 0.85 * n);
    if (mats.lamp && mats.lamp.emissive) mats.lamp.emissive.setRGB(0.68 * n, 0.54 * n, 0.22 * n);
    if (registry.PSXPipeline && registry.PSXPipeline.setAtmosphereUniforms) {
      registry.PSXPipeline.setAtmosphereUniforms({ nightFactor: n });
    }
  }

  const SEA_TILE_WORLD = SEA_SIZE / SEA_REPEAT;
  let waterDriftX = 0;
  let waterDriftY = 0;
  const _siPlayerPos = new THREE.Vector3();
  const _nearbyDoorsBuf = [];
  if (distantRingUniforms) {
    distantRingUniforms.uCenterXZ.value.set(player.x, player.z);
  }

  function update(px, pz, yaw, dt, frameWorkMs, opts) {
    const safeDt = Math.min(0.05, Math.max(0, dt > 0 ? dt : (1 / 60)));
    streamer.update(px, pz, yaw, frameWorkMs);
    syncDistantChunkMask();
    if (distantRingUniforms) {
      distantRingUniforms.uCenterXZ.value.set(px, pz);
      const effEdge = typeof streamer.getEffectiveLod2Radius === 'function'
        ? Math.max(512, streamer.getEffectiveLod2Radius() - CHUNK_SIZE)
        : guaranteedChunkEdge;
      distantRingUniforms.uInnerRadius.value = effEdge;
    }
    lastSigPx = px;
    lastSigPz = pz;
    if (!signalTimeSynced && dt > 0) signalTime += dt;
    updateSignalLights(signalTime, px, pz);

    // A32 / P75: Snap ocean plane to exact UV-tile multiples (SEA_SIZE / SEA_REPEAT) so zero jump at 3600 m
    const sx = Math.round(px / SEA_TILE_WORLD) * SEA_TILE_WORLD;
    const sz = Math.round(pz / SEA_TILE_WORLD) * SEA_TILE_WORLD;
    sea.position.x = sx;
    sea.position.z = sz;
    if (mats.water && mats.water.map) {
      waterDriftX = (waterDriftX + 0.022 * safeDt) % 1;
      waterDriftY = (waterDriftY + 0.014 * safeDt) % 1;
      const wox = ((waterDriftX % 1) + 1) % 1;
      const woy = ((waterDriftY % 1) + 1) % 1;
      mats.water.map.offset.set(wox, woy);
      if (mats.water.bumpMap) mats.water.bumpMap.offset.set(wox, woy);
      if (mats.water.specularMap) mats.water.specularMap.offset.set(wox, woy);
    }

    // A20: Update 3-tier world-space seamless walk-in interiors with nearby doors
    if (seamlessInteriors && S) {
      _nearbyDoorsBuf.length = 0;
      const pcx = Math.floor(px / CHUNK_SIZE);
      const pcz = Math.floor(pz / CHUNK_SIZE);
      for (let i = -1; i <= 1; i++) {
        for (let j = -1; j <= 1; j++) {
          const chDoors = S.chunk(pcx + i, pcz + j).doors;
          for (let k = 0; k < chDoors.length; k++) {
            const d = chDoors[k];
            if (Math.abs(d.x - px) < 104 && Math.abs(d.z - pz) < 104) _nearbyDoorsBuf.push(d);
          }
        }
      }
      _siPlayerPos.set(px, ground.groundAt(px, pz), pz);
      seamlessInteriors.update(safeDt, _siPlayerPos, yaw || 0, null, _nearbyDoorsBuf, opts || null);
    }

    syncAtmosphere(null);
    if (!lastRefresh || hypot2(px - lastRefresh.x, pz - lastRefresh.z) > SPAWN_REFRESH) refreshSpawns(px, pz);
  }

  return {
    mapId: 'cityCross',
    mapBounds: { minX: -BOUND, maxX: BOUND, minZ: -BOUND, maxZ: BOUND },
    getGroundInfo: ground.getGroundInfo,
    groundLite: ground.groundLite,
    sampleHeight: ground.sampleHeight,
    sampleSurface: ground.sampleSurface,
    colliders: streamer.colliders,
    collidersNear: streamer.collidersNear,
    streamer,
    seamlessInteriors,
    get chunkCount() { return streamer.loadedCount(); },
    getStreamStats: streamer.getStreamStats,
    preloadAround: streamer.preloadAround,
    zones: region.roads.settlements.map((s) => ({ name: s.name.toUpperCase(), x: s.x, z: s.z, radius: s.radius, kind: s.kind })),
    defaultZone: 'COUNTRYSIDE',
    spawns: { player, target, targetParked: target, targetPath, aiSpawns },
    targetPath,
    propSpawns,
    gadgetSpawns,
    hazardLayout,
    extrasLayout,
    group,
    region,
    update,
    setAtmosphere: syncAtmosphere,
    setSignalTime,
    getSignalTime: () => signalTime,
    signalAhead,
    signalPhaseAt,
    buildRoadPath,
    respawnPoint,
    refreshSpawns,
    routeToward: router.routeToward,
    isOutOfBounds,
    mats,
    fogConfig,
    /** Doors of shops, homes and lobbies in the chunks around a point. */
    doorsNear(x, z) {
      const S2 = streetscape(region), cx = Math.floor(x / 256), cz = Math.floor(z / 256), out = [];
      for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const d of S2.chunk(cx + i, cz + j).doors) if (Math.abs(d.x - x) < 40 && Math.abs(d.z - z) < 40) out.push(d);
      return out;
    },
    dispose() {
      if (seamlessInteriors) seamlessInteriors.dispose();
      streamer.dispose();
      if (distantMaskTex) distantMaskTex.dispose();
      if (signalMesh) {
        group.remove(signalMesh);
        signalMesh.geometry.dispose();
        signalMesh.material.dispose();
        signalMesh = null;
      }
      group.remove(distantTerrain);
      distantTerrain.geometry.dispose();
      if (distantTerrain.userData && distantTerrain.userData.ownMaterial && distantTerrain.material) {
        distantTerrain.material.dispose();
      }
      group.remove(sea);
      sea.geometry.dispose();
      if (sea.material !== mats.water) sea.material.dispose();
      mats.dispose();
      if (scene) scene.remove(group);
    },
  };
}
